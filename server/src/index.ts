import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import express from 'express';
import cookieParser from 'cookie-parser';
import { WebSocketServer, type WebSocket } from 'ws';
import { Bonjour } from 'bonjour-service';
import { loadConfig } from './config.js';
import { KnoblochiDB } from './db.js';
import { attachAuth, parseCookieHeader, SESSION_COOKIE } from './auth.js';
import { ProcessSupervisor, type LogEntry, type RuntimeInfo } from './processes.js';
import { AgentGateway } from './agents.js';
import { NotificationHub } from './notifications.js';
import { TaskScheduler } from './scheduler.js';
import { ProxyManager } from './proxy.js';
import { createApiRouter } from './routes.js';

export async function startKnoblochiServer() {
  const config = loadConfig();
  const hubLocalUrl = `http://127.0.0.1:${config.port}`;

  const db = new KnoblochiDB(config.dataDir);
  const supervisor = new ProcessSupervisor(db, hubLocalUrl);
  const agents = new AgentGateway(db);
  const notifications = new NotificationHub(db);
  const scheduler = new TaskScheduler(db, agents, notifications, supervisor);
  const proxyManager = new ProxyManager(db, supervisor, agents, config.host);

  const app = express();
  app.use(express.json({ limit: '5mb' }));
  app.use(cookieParser());
  app.use(attachAuth(db));

  // API & Spec endpoints
  app.use('/api', createApiRouter({ config, db, supervisor, proxyManager, agents, notifications, scheduler }));
  app.get('/_hub/spec.md', (_req, res) => {
    const specPath = path.join(config.rootDir, 'docs', 'KNOBLOCHI_APP_SPEC.md');
    if (fs.existsSync(specPath)) {
      res.type('text/markdown; charset=utf-8').send(fs.readFileSync(specPath, 'utf-8'));
    } else {
      res.status(404).send('Spec not found');
    }
  });

  // Serve built React frontend in production
  const webDistDir = path.join(config.rootDir, 'web', 'dist');
  if (fs.existsSync(webDistDir)) {
    app.use(express.static(webDistDir));
    app.get(/^(?!\/api|\/_hub|\/ws).*/, (_req, res) => {
      res.sendFile(path.join(webDistDir, 'index.html'));
    });
  } else {
    app.get('/', (_req, res) => {
      res.type('text/html').send(`<h1>Knoblochi API Running</h1><p>Run <code>npm run build:web</code> to build the dashboard UI.</p>`);
    });
  }

  const httpServer = http.createServer(app);

  // WebSocket for live terminal logs & app status updates (Admin only for logs, all authed users for status)
  const wss = new WebSocketServer({ server: httpServer, path: '/ws' });
  const wsClients = new Map<WebSocket, { isAdmin: boolean; userId: number }>();

  wss.on('connection', (ws, req) => {
    const cookies = parseCookieHeader(req.headers.cookie);
    const token = cookies[SESSION_COOKIE];
    const user = token ? db.getSessionUser(token) : undefined;
    if (!user) {
      ws.close(4001, 'Unauthorized');
      return;
    }
    const isAdmin = user.role === 'admin';
    wsClients.set(ws, { isAdmin, userId: user.id });

    ws.on('message', (raw) => {
      if (!isAdmin) return;
      try {
        const msg = JSON.parse(raw.toString('utf-8')) as { type?: string; appId?: number; data?: string };
        if (msg.type === 'stdin' && msg.appId && typeof msg.data === 'string') {
          supervisor.sendInput(msg.appId, msg.data);
        }
      } catch {
        // ignore malformed ws msg
      }
    });

    ws.on('close', () => {
      wsClients.delete(ws);
    });
  });

  supervisor.on('log', (evt: { appId: number; slug: string; entry: LogEntry }) => {
    const payload = JSON.stringify({ type: 'log', ...evt });
    for (const [ws, info] of wsClients) {
      if (info.isAdmin && ws.readyState === ws.OPEN) {
        ws.send(payload);
      }
    }
  });

  supervisor.on('status', (info: RuntimeInfo) => {
    const payload = JSON.stringify({ type: 'status', runtime: info });
    for (const [ws] of wsClients) {
      if (ws.readyState === ws.OPEN) {
        ws.send(payload);
      }
    }
  });

  await proxyManager.syncAll();
  supervisor.startIdleWatcher();
  scheduler.start();
  await supervisor.startAutoApps();

  let bonjour: Bonjour | null = null;
  if (config.mdnsEnabled) {
    try {
      bonjour = new Bonjour();
      bonjour.publish({
        name: config.mdnsName,
        host: `${config.mdnsName}.local`,
        type: 'http',
        port: config.port,
      });
    } catch (err) {
      console.warn('[mdns] Could not publish mDNS service:', err);
    }
  }

  await new Promise<void>((resolve) => {
    httpServer.listen(config.port, config.host, () => resolve());
  });

  const lanIps = getLanIps();
  console.log(`\n🐫 Knoblochi Hub is running!`);
  console.log(`   Local:   http://localhost:${config.port}`);
  if (config.mdnsEnabled) {
    console.log(`   mDNS:    http://${config.mdnsName}.local:${config.port}`);
  }
  for (const ip of lanIps) {
    console.log(`   LAN:     http://${ip}:${config.port}`);
  }
  console.log(`   Data:    ${config.dataDir}\n`);

  const shutdown = async () => {
    console.log('\n[knoblochi] Shutting down...');
    scheduler.stop();
    if (bonjour) {
      try { bonjour.unpublishAll(); bonjour.destroy(); } catch { /* ignore */ }
    }
    await supervisor.stopAll();
    for (const [ws] of wsClients) {
      try { ws.terminate(); } catch { /* ignore */ }
    }
    wsClients.clear();
    wss.close();
    await proxyManager.stopAll();
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, 1500);
      httpServer.close(() => {
        clearTimeout(t);
        resolve();
      });
      httpServer.closeAllConnections?.();
    });
    try { db.close(); } catch { /* ignore */ }
  };

  return { httpServer, db, supervisor, proxyManager, agents, notifications, scheduler, shutdown, config };
}

function getLanIps(): string[] {
  const out: string[] = [];
  const nets = os.networkInterfaces();
  for (const iface of Object.values(nets)) {
    for (const addr of iface ?? []) {
      if (addr.family === 'IPv4' && !addr.internal) out.push(addr.address);
    }
  }
  return out;
}

// Run when executed directly
const isMain = process.argv[1] && (
  process.argv[1].endsWith('index.ts') || process.argv[1].endsWith('index.js')
);

if (isMain) {
  startKnoblochiServer()
    .then(({ shutdown }) => {
      let shuttingDown = false;
      const handleSig = () => {
        if (shuttingDown) {
          process.exit(0);
        }
        shuttingDown = true;
        setTimeout(() => process.exit(0), 4000).unref();
        void shutdown().finally(() => process.exit(0));
      };
      process.on('SIGINT', handleSig);
      process.on('SIGTERM', handleSig);
    })
    .catch((err) => {
      console.error('[knoblochi] Fatal startup error:', err);
      process.exit(1);
    });
}
