import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import type { KnoblochiDB, AppRow, StartupMode } from './db.js';

export type AppRuntimeStatus = 'stopped' | 'starting' | 'running' | 'error';

export interface LogEntry {
  ts: string;
  stream: 'stdout' | 'stderr' | 'system';
  text: string;
}

export interface RuntimeInfo {
  appId: number;
  slug: string;
  status: AppRuntimeStatus;
  pid: number | null;
  startedAt: string | null;
  lastActivityAt: string | null;
  lastError: string | null;
}

export interface KnoblochiManifest {
  specVersion?: string;
  slug?: string;
  name?: string;
  icon?: string;
  description?: string;
  command?: string;
  args?: string[];
  port?: number;
  healthPath?: string;
  startupMode?: StartupMode;
  idleTimeoutMin?: number;
  defaultAgent?: string;
  env?: Record<string, string>;
  schedules?: Array<{
    name: string;
    cron: string;
    agent?: string;
    actionType?: 'agent_prompt' | 'app_webhook' | 'shell_command';
    prompt?: string;
    payload?: Record<string, unknown>;
    notifyOnComplete?: boolean;
  }>;
}

const MAX_LOG_LINES = 2000;

interface ManagedProcess {
  appId: number;
  slug: string;
  child: ChildProcess | null;
  status: AppRuntimeStatus;
  pid: number | null;
  startedAt: string | null;
  lastActivityAt: number;
  lastError: string | null;
  logs: LogEntry[];
  startingPromise: Promise<void> | null;
}

export class ProcessSupervisor extends EventEmitter {
  private readonly procs = new Map<number, ManagedProcess>();
  private idleTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly db: KnoblochiDB,
    private readonly hubBaseUrl: string
  ) {
    super();
  }

  startIdleWatcher(): void {
    if (this.idleTimer) return;
    this.idleTimer = setInterval(() => {
      const now = Date.now();
      for (const app of this.db.listApps()) {
        if (app.startup_mode !== 'on-demand' || app.idle_timeout_min <= 0) continue;
        const entry = this.procs.get(app.id);
        if (!entry || entry.status !== 'running') continue;
        const idleMs = now - entry.lastActivityAt;
        if (idleMs >= app.idle_timeout_min * 60_000) {
          this.appendLog(app.id, 'system', `Idle for ${app.idle_timeout_min}m — putting ${app.name} to sleep.`);
          void this.stopApp(app.id);
        }
      }
    }, 30_000);
  }

  async startAutoApps(): Promise<void> {
    for (const app of this.db.listApps()) {
      if (app.external_url) continue;
      if (app.startup_mode === 'auto') {
        void this.startApp(app.id).catch((err) => {
          console.error(`[supervisor] Failed auto-starting ${app.slug}:`, err);
        });
      }
    }
  }

  private getOrCreate(app: AppRow): ManagedProcess {
    let entry = this.procs.get(app.id);
    if (!entry) {
      entry = {
        appId: app.id,
        slug: app.slug,
        child: null,
        status: 'stopped',
        pid: null,
        startedAt: null,
        lastActivityAt: Date.now(),
        lastError: null,
        logs: [],
        startingPromise: null,
      };
      this.procs.set(app.id, entry);
    }
    return entry;
  }

  getStatus(app: AppRow): RuntimeInfo {
    if (app.external_url) {
      return {
        appId: app.id,
        slug: app.slug,
        status: 'running',
        pid: null,
        startedAt: null,
        lastActivityAt: null,
        lastError: null,
      };
    }
    const entry = this.procs.get(app.id);
    if (!entry) {
      return {
        appId: app.id,
        slug: app.slug,
        status: 'stopped',
        pid: null,
        startedAt: null,
        lastActivityAt: null,
        lastError: null,
      };
    }
    return {
      appId: entry.appId,
      slug: entry.slug,
      status: entry.status,
      pid: entry.pid,
      startedAt: entry.startedAt,
      lastActivityAt: new Date(entry.lastActivityAt).toISOString(),
      lastError: entry.lastError,
    };
  }

  touchActivity(appId: number): void {
    const entry = this.procs.get(appId);
    if (entry) entry.lastActivityAt = Date.now();
  }

  getLogs(appId: number, limit = 200): LogEntry[] {
    const entry = this.procs.get(appId);
    if (!entry) return [];
    return entry.logs.slice(-Math.min(limit, MAX_LOG_LINES));
  }

  private appendLog(appId: number, stream: LogEntry['stream'], rawText: string): void {
    const app = this.db.getAppById(appId);
    if (!app) return;
    const entry = this.getOrCreate(app);
    const lines = rawText.replace(/\r\n/g, '\n').split('\n');
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (i === lines.length - 1 && line === '') continue;
      const log: LogEntry = { ts: new Date().toISOString(), stream, text: line };
      entry.logs.push(log);
      if (entry.logs.length > MAX_LOG_LINES) entry.logs.shift();
      this.emit('log', { appId, slug: app.slug, entry: log });
    }
  }

  private emitStatus(app: AppRow): void {
    this.emit('status', this.getStatus(app));
  }

  async startApp(appId: number, waitForReady = true, timeoutMs = 20_000): Promise<RuntimeInfo> {
    const app = this.db.getAppById(appId);
    if (!app) throw new Error(`App ${appId} not found`);
    if (app.external_url) return this.getStatus(app);

    const entry = this.getOrCreate(app);
    if (entry.status === 'running') {
      entry.lastActivityAt = Date.now();
      return this.getStatus(app);
    }
    if (entry.startingPromise) {
      await entry.startingPromise;
      return this.getStatus(app);
    }

    const args: string[] = JSON.parse(app.args_json || '[]');
    const customEnv: Record<string, string> = JSON.parse(app.env_json || '{}');
    const defaultAgent = app.default_agent_id
      ? this.db.getAgentProviderById(app.default_agent_id)?.slug ?? ''
      : this.db.getDefaultAgentProvider()?.slug ?? '';

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PORT: String(app.internal_port),
      KNOBLOCHI_MANAGED: '1',
      NO_BROWSER: '1',
      KNOBLOCHI_HUB_URL: this.hubBaseUrl,
      KNOBLOCHI_APP_SLUG: app.slug,
      KNOBLOCHI_APP_TOKEN: app.app_token,
      KNOBLOCHI_DEFAULT_AGENT: defaultAgent,
      ...customEnv,
    };

    entry.status = 'starting';
    entry.lastError = null;
    entry.lastActivityAt = Date.now();
    this.appendLog(app.id, 'system', `Starting: ${app.command} ${args.join(' ')} (cwd: ${app.cwd}, port: ${app.internal_port})`);
    this.emitStatus(app);

    const doStart = async () => {
      if (!fs.existsSync(app.cwd)) {
        entry.status = 'error';
        entry.lastError = `Working directory does not exist: ${app.cwd}`;
        this.appendLog(app.id, 'stderr', entry.lastError);
        this.emitStatus(app);
        throw new Error(entry.lastError);
      }

      const child = spawn(app.command, args, {
        cwd: app.cwd,
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        shell: process.platform === 'win32' && /\.(bat|cmd)$/i.test(app.command),
      });

      entry.child = child;
      entry.pid = child.pid ?? null;
      entry.startedAt = new Date().toISOString();

      child.stdout?.on('data', (buf: Buffer) => this.appendLog(app.id, 'stdout', buf.toString('utf-8')));
      child.stderr?.on('data', (buf: Buffer) => this.appendLog(app.id, 'stderr', buf.toString('utf-8')));

      child.on('error', (err) => {
        entry.status = 'error';
        entry.lastError = err.message;
        entry.child = null;
        entry.pid = null;
        this.appendLog(app.id, 'stderr', `Process error: ${err.message}`);
        this.emitStatus(app);
      });

      child.on('exit', (code, signal) => {
        if (entry.child === child) {
          const wasStopping = entry.status === 'stopped';
          entry.child = null;
          entry.pid = null;
          if (!wasStopping) {
            entry.status = code === 0 ? 'stopped' : 'error';
            if (code !== 0) {
              entry.lastError = `Exited with code ${code ?? 'null'} (signal ${signal ?? 'none'})`;
            }
          }
          this.appendLog(app.id, 'system', `Process exited (code=${code ?? 'null'}, signal=${signal ?? 'none'})`);
          this.emitStatus(app);
        }
      });

      if (waitForReady) {
        const ok = await this.waitForPort(app.internal_port, app.health_path || '/', timeoutMs, () => entry.child === child);
        if (entry.child === child) {
          if (ok) {
            entry.status = 'running';
            this.appendLog(app.id, 'system', `Ready on http://127.0.0.1:${app.internal_port}${app.health_path || '/'}`);
            this.emitStatus(app);
          } else {
            // Process is still alive even if health probe didn't respond yet
            entry.status = 'running';
            this.appendLog(app.id, 'system', `Started (health check timed out after ${timeoutMs}ms, process still running)`);
            this.emitStatus(app);
          }
        }
      } else {
        entry.status = 'running';
        this.emitStatus(app);
      }
    };

    entry.startingPromise = doStart().finally(() => {
      entry.startingPromise = null;
    });

    await entry.startingPromise;
    return this.getStatus(app);
  }

  private async waitForPort(port: number, healthPath: string, timeoutMs: number, stillAlive: () => boolean): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    const url = `http://127.0.0.1:${port}${healthPath.startsWith('/') ? healthPath : `/${healthPath}`}`;
    while (Date.now() < deadline && stillAlive()) {
      try {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 1000);
        const res = await fetch(url, { signal: ctrl.signal });
        clearTimeout(t);
        if (res.status < 500) return true;
      } catch {
        // Not listening yet
      }
      await new Promise((r) => setTimeout(r, 350));
    }
    return false;
  }

  async stopApp(appId: number): Promise<RuntimeInfo> {
    const app = this.db.getAppById(appId);
    if (!app) throw new Error(`App ${appId} not found`);
    const entry = this.getOrCreate(app);
    const child = entry.child;
    const pid = entry.pid;

    entry.status = 'stopped';
    entry.lastError = null;

    if (child && pid) {
      this.appendLog(app.id, 'system', `Stopping PID ${pid}...`);
      await this.killTree(pid, child);
      entry.child = null;
      entry.pid = null;
    }

    this.emitStatus(app);
    return this.getStatus(app);
  }

  async restartApp(appId: number, waitForReady = true): Promise<RuntimeInfo> {
    await this.stopApp(appId);
    await new Promise((r) => setTimeout(r, 300));
    return this.startApp(appId, waitForReady);
  }

  sendInput(appId: number, data: string): boolean {
    const entry = this.procs.get(appId);
    if (!entry?.child?.stdin?.writable) return false;
    entry.child.stdin.write(data);
    return true;
  }

  async stopAll(): Promise<void> {
    if (this.idleTimer) {
      clearInterval(this.idleTimer);
      this.idleTimer = null;
    }
    const ids = Array.from(this.procs.keys());
    await Promise.all(ids.map((id) => this.stopApp(id).catch(() => undefined)));
  }

  private killTree(pid: number, child: ChildProcess): Promise<void> {
    return new Promise((resolve) => {
      if (process.platform === 'win32') {
        execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {
          resolve();
        });
      } else {
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore
        }
        const timer = setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {
            // ignore
          }
          resolve();
        }, 3000);
        child.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      }
    });
  }

  static readManifestFromDir(dirPath: string): KnoblochiManifest | null {
    const manifestPath = path.join(dirPath, 'knoblochi.json');
    if (!fs.existsSync(manifestPath)) return null;
    try {
      return JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as KnoblochiManifest;
    } catch {
      return null;
    }
  }
}
