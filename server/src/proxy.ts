import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { Socket } from 'node:net';
import httpProxy from 'http-proxy';
import type { KnoblochiDB, AppRow, UserRow } from './db.js';
import type { ProcessSupervisor } from './processes.js';
import type { AgentGateway } from './agents.js';
import { SESSION_COOKIE, parseCookieHeader } from './auth.js';
import { getSdkScript } from './sdk.js';

interface AppProxyServer {
  appId: number;
  proxyPort: number;
  server: http.Server;
  proxy: httpProxy;
}

export class ProxyManager {
  private readonly servers = new Map<number, AppProxyServer>();

  constructor(
    private readonly db: KnoblochiDB,
    private readonly supervisor: ProcessSupervisor,
    private readonly agents: AgentGateway,
    private readonly bindHost: string
  ) {}

  async syncAll(): Promise<void> {
    const apps = this.db.listApps();
    const activeIds = new Set(apps.map((a) => a.id));

    for (const [id] of this.servers) {
      if (!activeIds.has(id)) {
        await this.stopProxy(id);
      }
    }

    for (const app of apps) {
      const existing = this.servers.get(app.id);
      if (!existing || existing.proxyPort !== app.proxy_port) {
        if (existing) await this.stopProxy(app.id);
        await this.startProxy(app);
      }
    }
  }

  async ensureProxy(app: AppRow): Promise<void> {
    const existing = this.servers.get(app.id);
    if (existing && existing.proxyPort === app.proxy_port) return;
    if (existing) await this.stopProxy(app.id);
    await this.startProxy(app);
  }

  async stopProxy(appId: number): Promise<void> {
    const entry = this.servers.get(appId);
    if (!entry) return;
    this.servers.delete(appId);
    entry.proxy.close();
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, 1500);
      entry.server.close(() => {
        clearTimeout(t);
        resolve();
      });
      entry.server.closeAllConnections?.();
    });
  }

  async stopAll(): Promise<void> {
    await Promise.all(Array.from(this.servers.keys()).map((id) => this.stopProxy(id)));
  }

  private authenticateRequest(req: IncomingMessage, appId: number): UserRow | null {
    const cookies = parseCookieHeader(req.headers.cookie);
    const token = cookies[SESSION_COOKIE];
    if (!token) return null;
    const user = this.db.getSessionUser(token);
    if (!user) return null;
    if (!this.db.userCanAccessApp(user, appId)) return null;
    return user;
  }

  private startProxy(app: AppRow): Promise<void> {
    const proxy = httpProxy.createProxyServer({
      ws: true,
      changeOrigin: false,
      xfwd: true,
    });

    proxy.on('proxyRes', (proxyRes) => {
      // Allow embedding inside Knoblochi's dashboard iframe
      delete proxyRes.headers['x-frame-options'];
      const csp = proxyRes.headers['content-security-policy'];
      if (typeof csp === 'string') {
        proxyRes.headers['content-security-policy'] = csp.replace(/frame-ancestors[^;]*(;|$)/gi, '');
      }
    });

    proxy.on('error', (err, _req, res) => {
      if (res && 'writeHead' in res && !res.headersSent) {
        const sr = res as ServerResponse;
        const targetLabel = app.external_url ? app.external_url : `local port ${app.internal_port}`;
        sr.writeHead(502, { 'Content-Type': 'text/html; charset=utf-8' });
        sr.end(renderStatusPage(app.name, 'App Unavailable', `Could not connect to ${targetLabel}: ${err.message}`, !app.external_url));
      }
    });

    const server = http.createServer(async (req, res) => {
      const freshApp = this.db.getAppById(app.id);
      if (!freshApp) {
        res.writeHead(404);
        res.end('App removed');
        return;
      }

      const user = this.authenticateRequest(req, freshApp.id);
      if (!user) {
        res.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(renderStatusPage(freshApp.name, 'Sign In Required', 'Please sign in to your Knoblochi dashboard to access this app.', false));
        return;
      }

      // Built-in Knoblochi SDK & client-chat endpoints on every proxied app
      if (req.url === '/_hub/sdk.js' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-cache' });
        res.end(getSdkScript(freshApp.name));
        return;
      }

      if (req.url === '/_hub/client-chat' && req.method === 'POST') {
        await this.handleClientChat(req, res, freshApp, user);
        return;
      }

      const isExternal = Boolean(freshApp.external_url);
      const target = isExternal ? freshApp.external_url.replace(/\/+$/, '') : `http://127.0.0.1:${freshApp.internal_port}`;

      if (!isExternal) {
        this.supervisor.touchActivity(freshApp.id);

        // Handle on-demand wake if stopped
        const status = this.supervisor.getStatus(freshApp);
        if (status.status === 'stopped' && freshApp.startup_mode === 'on-demand') {
          void this.supervisor.startApp(freshApp.id, true).catch(() => undefined);
          res.writeHead(202, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(renderStatusPage(freshApp.name, `Waking up ${freshApp.name}...`, 'Knoblochi is starting this app on demand. This page will refresh automatically.', true));
          return;
        }

        if (status.status === 'starting') {
          res.writeHead(202, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(renderStatusPage(freshApp.name, `Starting ${freshApp.name}...`, 'Waiting for the local server to become ready...', true));
          return;
        }

        if (status.status !== 'running') {
          res.writeHead(503, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(renderStatusPage(freshApp.name, `${freshApp.name} is Stopped`, status.lastError || 'Start this app from the Knoblochi dashboard.', false));
          return;
        }
      }

      req.headers['x-knoblochi-user'] = user.username;
      req.headers['x-knoblochi-display-name'] = user.display_name;
      req.headers['x-knoblochi-role'] = user.role;

      proxy.web(req, res, { target, changeOrigin: isExternal });
    });

    server.on('upgrade', (req: IncomingMessage, socket: Socket, head: Buffer) => {
      const freshApp = this.db.getAppById(app.id);
      if (!freshApp) {
        socket.destroy();
        return;
      }
      const user = this.authenticateRequest(req, freshApp.id);
      if (!user) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }
      const isExternal = Boolean(freshApp.external_url);
      const target = isExternal ? freshApp.external_url.replace(/\/+$/, '') : `http://127.0.0.1:${freshApp.internal_port}`;
      if (!isExternal) this.supervisor.touchActivity(freshApp.id);
      req.headers['x-knoblochi-user'] = user.username;
      req.headers['x-knoblochi-role'] = user.role;
      proxy.ws(req, socket, head, { target, changeOrigin: isExternal });
    });

    return new Promise((resolve, reject) => {
      server.once('error', (err) => {
        console.error(`[proxy] Failed to bind proxy port ${app.proxy_port} for ${app.slug}:`, err);
        reject(err);
      });
      server.listen(app.proxy_port, this.bindHost, () => {
        this.servers.set(app.id, { appId: app.id, proxyPort: app.proxy_port, server, proxy });
        resolve();
      });
    });
  }

  private async handleClientChat(req: IncomingMessage, res: ServerResponse, app: AppRow, user: UserRow): Promise<void> {
    try {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
      const body = JSON.parse(Buffer.concat(chunks).toString('utf-8')) as {
        provider?: string;
        messages?: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
        temperature?: number;
      };
      if (!Array.isArray(body.messages) || body.messages.length === 0) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'messages array is required' }));
        return;
      }
      const result = await this.agents.chat({
        app,
        providerSlug: body.provider,
        messages: body.messages,
        temperature: body.temperature,
        callerUser: user.username,
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(result));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
    }
  }
}

function renderStatusPage(appName: string, title: string, subtitle: string, autoReload: boolean): string {
  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(title)}</title>
  ${autoReload ? '<meta http-equiv="refresh" content="2" />' : ''}
  <style>
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: #0d1117; color: #e6edf3; display: grid; place-items: center; min-height: 100vh; }
    .card { background: #161b22; border: 1px solid #30363d; border-radius: 14px; padding: 28px 34px; max-width: 440px; text-align: center; box-shadow: 0 12px 32px rgba(0,0,0,.35); }
    h2 { margin: 0 0 8px; font-size: 1.25rem; }
    p { margin: 0; color: #8b949e; font-size: 0.95rem; line-height: 1.5; }
    .spinner { width: 28px; height: 28px; border: 3px solid #30363d; border-top-color: #58a6ff; border-radius: 50%; animation: spin 0.9s linear infinite; margin: 0 auto 16px; }
    @keyframes spin { to { transform: rotate(360deg); } }
    .tag { display: inline-block; margin-bottom: 12px; font-size: 11px; text-transform: uppercase; letter-spacing: .08em; color: #58a6ff; }
  </style>
</head>
<body>
  <div class="card">
    <div class="tag">Knoblochi · ${escapeHtml(appName)}</div>
    ${autoReload ? '<div class="spinner"></div>' : ''}
    <h2>${escapeHtml(title)}</h2>
    <p>${escapeHtml(subtitle)}</p>
  </div>
</body>
</html>`;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}
