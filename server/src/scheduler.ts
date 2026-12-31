import { execFile } from 'node:child_process';
import { CronExpressionParser } from 'cron-parser';
import type { KnoblochiDB, ScheduledTaskRow } from './db.js';
import type { AgentGateway } from './agents.js';
import type { NotificationHub } from './notifications.js';
import type { ProcessSupervisor } from './processes.js';

export class TaskScheduler {
  private timer: NodeJS.Timeout | null = null;
  private readonly runningTasks = new Set<number>();
  private readonly lastMinuteKey = new Map<number, string>();

  constructor(
    private readonly db: KnoblochiDB,
    private readonly agents: AgentGateway,
    private readonly notifications: NotificationHub,
    private readonly supervisor: ProcessSupervisor
  ) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, 15_000);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private async tick(): Promise<void> {
    const now = new Date();
    const minuteKey = `${now.getUTCFullYear()}-${now.getUTCMonth()}-${now.getUTCDate()}-${now.getUTCHours()}-${now.getUTCMinutes()}`;

    for (const task of this.db.listTasks()) {
      if (!task.enabled) continue;
      if (this.runningTasks.has(task.id)) continue;
      if (this.lastMinuteKey.get(task.id) === minuteKey) continue;

      if (this.matchesCurrentMinute(task.cron_expr, now)) {
        this.lastMinuteKey.set(task.id, minuteKey);
        void this.runTask(task.id);
      }
    }
  }

  private matchesCurrentMinute(cronExpr: string, now: Date): boolean {
    try {
      // Check if previous occurrence falls within the current minute window
      const endOfMinute = new Date(now);
      endOfMinute.setSeconds(59, 999);
      const expr = CronExpressionParser.parse(cronExpr, { currentDate: endOfMinute });
      const prev = expr.prev().toDate();
      return (
        prev.getFullYear() === now.getFullYear() &&
        prev.getMonth() === now.getMonth() &&
        prev.getDate() === now.getDate() &&
        prev.getHours() === now.getHours() &&
        prev.getMinutes() === now.getMinutes()
      );
    } catch {
      return false;
    }
  }

  async runTask(taskId: number): Promise<{ ok: boolean; inboxItemId?: number; summary?: string; error?: string }> {
    const task = this.db.getTaskById(taskId);
    if (!task) return { ok: false, error: 'Task not found' };
    if (this.runningTasks.has(taskId)) return { ok: false, error: 'Task already running' };

    const app = this.db.getAppById(task.app_id);
    if (!app) return { ok: false, error: 'Associated app not found' };

    this.runningTasks.add(taskId);
    try {
      const payload = JSON.parse(task.payload_json || '{}') as Record<string, unknown>;
      let resultPayload: Record<string, unknown> = {};
      let summary = `${task.name} completed`;
      let source = `scheduler:${task.action_type}`;

      if (task.action_type === 'agent_prompt') {
        const prompt = String(payload.prompt ?? '');
        const system = payload.system ? String(payload.system) : `You are running a scheduled background task "${task.name}" for the Knoblochi app "${app.name}".`;
        const res = await this.agents.chat({
          app,
          providerId: task.agent_provider_id ?? undefined,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: prompt },
          ],
        });
        source = `scheduler:${res.provider}`;
        summary = `${task.name} (${res.provider}): ${res.content.slice(0, 140).replace(/\s+/g, ' ')}`;
        resultPayload = {
          provider: res.provider,
          model: res.model,
          content: res.content,
          taskName: task.name,
        };
      } else if (task.action_type === 'app_webhook') {
        const webhookPath = String(payload.path ?? '/api/task-hook');
        const status = this.supervisor.getStatus(app);
        if (status.status !== 'running') {
          throw new Error(`App '${app.slug}' is not running; use agent_prompt or shell_command for sleeping apps.`);
        }
        const res = await fetch(`http://127.0.0.1:${app.internal_port}${webhookPath}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${app.app_token}` },
          body: JSON.stringify({ taskId: task.id, taskName: task.name, payload }),
          signal: AbortSignal.timeout(60_000),
        });
        const text = await res.text();
        if (!res.ok) throw new Error(`App webhook HTTP ${res.status}: ${text.slice(0, 300)}`);
        summary = `${task.name} webhook OK`;
        resultPayload = { status: res.status, body: text };
      } else if (task.action_type === 'shell_command') {
        const cmd = String(payload.command ?? '');
        const args = Array.isArray(payload.args) ? payload.args.map(String) : [];
        if (!cmd) throw new Error('shell_command task requires payload.command');
        const output = await runCommand(cmd, args, app.cwd);
        summary = `${task.name} finished`;
        resultPayload = { stdout: output.stdout, stderr: output.stderr };
      }

      // Hold the result in the app's Inbox so sleeping apps pick it up when opened
      const inboxItem = this.db.createInboxItem({
        app_id: app.id,
        task_id: task.id,
        source,
        summary,
        payload: resultPayload,
      });

      this.db.recordTaskRun(task.id, 'ok');

      if (task.notify_on_complete) {
        const targetUsers = JSON.parse(task.notify_users_json || '[]') as string[];
        await this.notifications.dispatch({
          app,
          title: task.name,
          body: summary,
          urgency: 'normal',
          targetUsers: targetUsers.length > 0 ? targetUsers : undefined,
        });
      }

      return { ok: true, inboxItemId: inboxItem.id, summary };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.db.recordTaskRun(task.id, 'error', msg);
      return { ok: false, error: msg };
    } finally {
      this.runningTasks.delete(taskId);
    }
  }
}

function runCommand(cmd: string, args: string[], cwd: string): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { cwd, windowsHide: true, timeout: 120_000 }, (err, stdout, stderr) => {
      if (err) return reject(new Error(stderr || err.message));
      resolve({ stdout, stderr });
    });
  });
}
