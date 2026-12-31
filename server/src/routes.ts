import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import type { KnoblochiConfig } from './config.js';
import type { KnoblochiDB, AppRow, StartupMode, AgentProviderType, TaskActionType, NotificationChannelType, Urgency } from './db.js';
import { ProcessSupervisor } from './processes.js';
import type { ProxyManager } from './proxy.js';
import type { AgentGateway } from './agents.js';
import type { NotificationHub } from './notifications.js';
import type { TaskScheduler } from './scheduler.js';
import {
  SESSION_COOKIE,
  hashPassword,
  verifyPassword,
  requireAuth,
  requireAdmin,
  requireGatewayApp,
} from './auth.js';

export interface RouteDeps {
  config: KnoblochiConfig;
  db: KnoblochiDB;
  supervisor: ProcessSupervisor;
  proxyManager: ProxyManager;
  agents: AgentGateway;
  notifications: NotificationHub;
  scheduler: TaskScheduler;
}

function serializeApp(app: AppRow, deps: RouteDeps, includeSecrets: boolean) {
  const status = deps.supervisor.getStatus(app);
  const pendingCounts = deps.db.getPendingInboxCountsByApp();
  const base = {
    id: app.id,
    slug: app.slug,
    name: app.name,
    icon: app.icon,
    description: app.description,
    internalPort: app.internal_port,
    proxyPort: app.proxy_port,
    externalUrl: app.external_url || '',
    isExternal: Boolean(app.external_url),
    healthPath: app.health_path,
    startupMode: app.startup_mode,
    idleTimeoutMin: app.idle_timeout_min,
    defaultAgentId: app.default_agent_id,
    sortOrder: app.sort_order,
    runtime: status,
    pendingInboxCount: pendingCounts[app.id] ?? 0,
  };
  if (!includeSecrets) return base;
  return {
    ...base,
    cwd: app.cwd,
    command: app.command,
    args: JSON.parse(app.args_json || '[]') as string[],
    env: JSON.parse(app.env_json || '{}') as Record<string, string>,
    appToken: app.app_token,
    allowedUserIds: deps.db.getAppAllowedUserIds(app.id),
  };
}

export function createApiRouter(deps: RouteDeps): Router {
  const router = Router();
  const { db, supervisor, proxyManager, agents, notifications, scheduler, config } = deps;

  // Never allow browsers to cache API responses (especially /auth/status)
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    next();
  });

  // --- Health & Spec ---
  router.get('/health', (_req, res) => {
    res.json({ ok: true, version: '0.1.0', needsSetup: db.getUserCount() === 0 });
  });

  router.get('/spec', (_req, res) => {
    const specPath = path.join(config.rootDir, 'docs', 'KNOBLOCHI_APP_SPEC.md');
    if (!fs.existsSync(specPath)) {
      res.status(404).send('Spec not found');
      return;
    }
    res.type('text/markdown; charset=utf-8').send(fs.readFileSync(specPath, 'utf-8'));
  });

  // --- Auth & First-Run Setup ---
  router.get('/auth/status', (req, res) => {
    const needsSetup = db.getUserCount() === 0;
    if (!req.user) {
      res.json({ needsSetup, authenticated: false, user: null });
      return;
    }
    res.json({
      needsSetup,
      authenticated: true,
      user: {
        id: req.user.id,
        username: req.user.username,
        displayName: req.user.display_name,
        role: req.user.role,
      },
    });
  });

  router.post('/auth/setup', (req, res) => {
    if (db.getUserCount() > 0) {
      res.status(400).json({ error: 'Setup already completed' });
      return;
    }
    const { username, displayName, password } = req.body as { username?: string; displayName?: string; password?: string };
    if (!username || !password || password.length < 4) {
      res.status(400).json({ error: 'Username and password (min 4 chars) required' });
      return;
    }
    const user = db.createUser(username, displayName || username, hashPassword(password), 'admin');
    const token = db.createSession(user.id);
    res.cookie(SESSION_COOKIE, token, { httpOnly: true, sameSite: 'lax', path: '/', maxAge: 30 * 86400_000 });
    res.json({
      user: { id: user.id, username: user.username, displayName: user.display_name, role: user.role },
    });
  });

  router.post('/auth/login', (req, res) => {
    const { username, password } = req.body as { username?: string; password?: string };
    if (!username || !password) {
      res.status(400).json({ error: 'Username and password required' });
      return;
    }
    const user = db.getUserByUsername(username);
    if (!user || !verifyPassword(password, user.password_hash)) {
      res.status(401).json({ error: 'Invalid credentials' });
      return;
    }
    const token = db.createSession(user.id);
    res.cookie(SESSION_COOKIE, token, { httpOnly: true, sameSite: 'lax', path: '/', maxAge: 30 * 86400_000 });
    res.json({
      user: { id: user.id, username: user.username, displayName: user.display_name, role: user.role },
    });
  });

  router.post('/auth/logout', (req, res) => {
    const token = req.cookies?.[SESSION_COOKIE] as string | undefined;
    if (token) db.deleteSession(token);
    res.clearCookie(SESSION_COOKIE, { path: '/' });
    res.json({ ok: true });
  });

  // --- Admin Settings / MCP Token ---
  router.get('/admin/settings', requireAdmin, (_req, res) => {
    res.json({
      adminApiToken: db.getAdminApiToken(),
      port: config.port,
      mdnsEnabled: config.mdnsEnabled,
      mdnsName: config.mdnsName,
      proxyPortRange: [config.proxyPortStart, config.proxyPortEnd],
      mcpEntryPath: path.join(config.rootDir, 'dist', 'mcp', 'src', 'index.js').replace(/\\/g, '/'),
    });
  });

  // --- Apps ---
  router.get('/apps', requireAuth, (req, res) => {
    const isAdmin = req.isAdminApiToken || req.user?.role === 'admin';
    const apps = isAdmin ? db.listApps() : db.listAppsForUser(req.user!);
    res.json({ apps: apps.map((a) => serializeApp(a, deps, isAdmin)) });
  });

  router.post('/apps/inspect-dir', requireAdmin, (req, res) => {
    const { cwd } = req.body as { cwd?: string };
    if (!cwd || !fs.existsSync(cwd)) {
      res.status(400).json({ error: 'Directory does not exist' });
      return;
    }
    const manifest = ProcessSupervisor.readManifestFromDir(cwd);
    res.json({ foundManifest: Boolean(manifest), manifest });
  });

  router.post('/apps', requireAdmin, async (req, res) => {
    try {
      const body = req.body as {
        slug?: string;
        name?: string;
        icon?: string;
        description?: string;
        cwd?: string;
        command?: string;
        args?: string[];
        env?: Record<string, string>;
        internalPort?: number;
        proxyPort?: number;
        externalUrl?: string;
        healthPath?: string;
        startupMode?: StartupMode;
        idleTimeoutMin?: number;
        defaultAgentId?: number | null;
        defaultAgentSlug?: string;
        allowedUserIds?: number[];
        importManifest?: boolean;
      };

      const externalUrl = (body.externalUrl || '').trim();
      const isExternal = Boolean(externalUrl);

      if (!isExternal && !body.cwd) {
        res.status(400).json({ error: 'cwd (or externalUrl for remote apps) is required' });
        return;
      }

      const manifest = !isExternal && body.cwd && body.importManifest !== false ? ProcessSupervisor.readManifestFromDir(body.cwd) : null;
      const slugSource = body.slug || manifest?.slug || body.name || (body.cwd ? path.basename(body.cwd) : 'remote-app');
      const slug = slugSource.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
      const name = body.name || manifest?.name || (body.cwd ? path.basename(body.cwd) : slug);
      const command = isExternal ? '' : (body.command || manifest?.command || '');
      const internalPort = isExternal ? 0 : Number(body.internalPort ?? manifest?.port ?? 0);

      if (!isExternal && (!command || !internalPort)) {
        res.status(400).json({ error: 'command and internalPort are required (or provide knoblochi.json in cwd)' });
        return;
      }

      let defaultAgentId = body.defaultAgentId ?? null;
      const agentSlug = body.defaultAgentSlug || manifest?.defaultAgent;
      if (defaultAgentId === null && agentSlug) {
        defaultAgentId = db.getAgentProviderBySlug(agentSlug)?.id ?? null;
      }

      const proxyPort = body.proxyPort ?? db.allocateProxyPort(config.proxyPortStart, config.proxyPortEnd);
      const app = db.createApp({
        slug,
        name,
        icon: body.icon || manifest?.icon || (isExternal ? 'globe' : 'app-window'),
        description: body.description || manifest?.description || '',
        cwd: body.cwd || '',
        command,
        args: body.args ?? manifest?.args ?? [],
        env: body.env ?? manifest?.env ?? {},
        internal_port: internalPort,
        proxy_port: proxyPort,
        external_url: externalUrl,
        health_path: body.healthPath || manifest?.healthPath || '/',
        startup_mode: isExternal ? 'manual' : (body.startupMode || manifest?.startupMode || 'on-demand'),
        idle_timeout_min: isExternal ? 0 : (body.idleTimeoutMin ?? manifest?.idleTimeoutMin ?? 30),
        default_agent_id: defaultAgentId,
      });

      if (Array.isArray(body.allowedUserIds)) {
        db.setAppAllowedUserIds(app.id, body.allowedUserIds);
      }

      // Import declarative schedules from knoblochi.json if present
      if (manifest?.schedules?.length) {
        for (const s of manifest.schedules) {
          const prov = s.agent ? db.getAgentProviderBySlug(s.agent) : undefined;
          db.createTask({
            name: s.name,
            app_id: app.id,
            agent_provider_id: prov?.id ?? app.default_agent_id,
            cron_expr: s.cron,
            action_type: s.actionType ?? 'agent_prompt',
            payload: s.payload ?? (s.prompt ? { prompt: s.prompt } : {}),
            notify_on_complete: s.notifyOnComplete ?? true,
          });
        }
      }

      await proxyManager.ensureProxy(app);
      if (app.startup_mode === 'auto') {
        void supervisor.startApp(app.id, false);
      }

      res.status(201).json({ app: serializeApp(app, deps, true) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.patch('/apps/:id', requireAdmin, async (req, res) => {
    try {
      const id = Number(req.params.id);
      const body = req.body as Record<string, unknown>;
      const updated = db.updateApp(id, {
        name: body.name as string | undefined,
        icon: body.icon as string | undefined,
        description: body.description as string | undefined,
        cwd: body.cwd as string | undefined,
        command: body.command as string | undefined,
        args: body.args as string[] | undefined,
        env: body.env as Record<string, string> | undefined,
        internal_port: body.internalPort !== undefined ? Number(body.internalPort) : undefined,
        proxy_port: body.proxyPort !== undefined ? Number(body.proxyPort) : undefined,
        external_url: body.externalUrl as string | undefined,
        health_path: body.healthPath as string | undefined,
        startup_mode: body.startupMode as StartupMode | undefined,
        idle_timeout_min: body.idleTimeoutMin !== undefined ? Number(body.idleTimeoutMin) : undefined,
        default_agent_id: body.defaultAgentId !== undefined ? (body.defaultAgentId as number | null) : undefined,
        sort_order: body.sortOrder !== undefined ? Number(body.sortOrder) : undefined,
      });
      if (!updated) {
        res.status(404).json({ error: 'App not found' });
        return;
      }
      if (Array.isArray(body.allowedUserIds)) {
        db.setAppAllowedUserIds(updated.id, body.allowedUserIds.map(Number));
      }
      await proxyManager.ensureProxy(updated);
      res.json({ app: serializeApp(updated, deps, true) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.delete('/apps/:id', requireAdmin, async (req, res) => {
    const id = Number(req.params.id);
    await supervisor.stopApp(id).catch(() => undefined);
    await proxyManager.stopProxy(id).catch(() => undefined);
    db.deleteApp(id);
    res.json({ ok: true });
  });

  router.post('/apps/:id/start', requireAuth, async (req, res) => {
    const id = Number(req.params.id);
    const app = db.getAppById(id);
    if (!app) { res.status(404).json({ error: 'App not found' }); return; }
    if (!req.isAdminApiToken && !db.userCanAccessApp(req.user!, app.id)) {
      res.status(403).json({ error: 'Access denied' });
      return;
    }
    try {
      const wait = req.body?.wait !== false;
      const runtime = await supervisor.startApp(id, wait);
      res.json({ runtime });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/apps/:id/stop', requireAdmin, async (req, res) => {
    const id = Number(req.params.id);
    try {
      const runtime = await supervisor.stopApp(id);
      res.json({ runtime });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/apps/:id/restart', requireAdmin, async (req, res) => {
    const id = Number(req.params.id);
    try {
      const wait = req.body?.wait !== false;
      const runtime = await supervisor.restartApp(id, wait);
      res.json({ runtime });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.get('/apps/:id/logs', requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    const limit = Number(req.query.lines ?? 200);
    res.json({ logs: supervisor.getLogs(id, limit) });
  });

  // --- Users ---
  router.get('/users', requireAdmin, (_req, res) => {
    res.json({
      users: db.listUsers().map((u) => ({
        id: u.id,
        username: u.username,
        displayName: u.display_name,
        role: u.role,
        createdAt: u.created_at,
      })),
    });
  });

  router.post('/users', requireAdmin, (req, res) => {
    try {
      const { username, displayName, password, role } = req.body as {
        username?: string;
        displayName?: string;
        password?: string;
        role?: 'admin' | 'member';
      };
      if (!username || !password || password.length < 4) {
        res.status(400).json({ error: 'username and password (min 4 chars) required' });
        return;
      }
      const user = db.createUser(username, displayName || username, hashPassword(password), role || 'member');
      res.status(201).json({
        user: { id: user.id, username: user.username, displayName: user.display_name, role: user.role },
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.delete('/users/:id', requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    if (req.user?.id === id) {
      res.status(400).json({ error: 'Cannot delete currently signed-in user' });
      return;
    }
    db.deleteUser(id);
    res.json({ ok: true });
  });

  // --- Agent Providers ---
  router.get('/agents', requireAuth, (req, res) => {
    const isAdmin = req.isAdminApiToken || req.user?.role === 'admin';
    res.json({
      providers: db.listAgentProviders().map((p) => ({
        id: p.id,
        slug: p.slug,
        name: p.name,
        type: p.type,
        baseUrl: isAdmin ? p.base_url : undefined,
        model: p.model,
        hasApiKey: Boolean(p.api_key),
        config: isAdmin ? JSON.parse(p.config_json || '{}') : undefined,
        isDefault: Boolean(p.is_default),
      })),
    });
  });

  router.post('/agents', requireAdmin, (req, res) => {
    try {
      const b = req.body as {
        slug: string;
        name: string;
        type: AgentProviderType;
        baseUrl: string;
        model?: string;
        apiKey?: string;
        config?: Record<string, unknown>;
        isDefault?: boolean;
      };
      const created = db.createAgentProvider({
        slug: b.slug,
        name: b.name,
        type: b.type,
        base_url: b.baseUrl ?? '',
        model: b.model,
        api_key: b.apiKey,
        config: b.config,
        is_default: b.isDefault,
      });
      res.status(201).json({ provider: created });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.patch('/agents/:id', requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    const b = req.body as Record<string, unknown>;
    const updated = db.updateAgentProvider(id, {
      name: b.name as string | undefined,
      type: b.type as AgentProviderType | undefined,
      base_url: b.baseUrl as string | undefined,
      model: b.model as string | undefined,
      api_key: b.apiKey as string | undefined,
      config: b.config as Record<string, unknown> | undefined,
      is_default: b.isDefault as boolean | undefined,
    });
    if (!updated) { res.status(404).json({ error: 'Provider not found' }); return; }
    res.json({ provider: updated });
  });

  router.delete('/agents/:id', requireAdmin, (req, res) => {
    db.deleteAgentProvider(Number(req.params.id));
    res.json({ ok: true });
  });

  router.post('/agents/:id/test', requireAdmin, async (req, res) => {
    const prov = db.getAgentProviderById(Number(req.params.id));
    if (!prov) { res.status(404).json({ error: 'Provider not found' }); return; }
    res.json(await agents.testProvider(prov));
  });

  // --- Scheduled Tasks & Inbox (Admin UI) ---
  router.get('/tasks', requireAdmin, (req, res) => {
    const appId = req.query.appId ? Number(req.query.appId) : undefined;
    res.json({
      tasks: db.listTasks(appId).map((t) => ({
        id: t.id,
        name: t.name,
        appId: t.app_id,
        agentProviderId: t.agent_provider_id,
        cronExpr: t.cron_expr,
        actionType: t.action_type,
        payload: JSON.parse(t.payload_json || '{}'),
        notifyOnComplete: Boolean(t.notify_on_complete),
        notifyUsers: JSON.parse(t.notify_users_json || '[]'),
        enabled: Boolean(t.enabled),
        lastRunAt: t.last_run_at,
        lastStatus: t.last_status,
        lastError: t.last_error,
      })),
    });
  });

  router.post('/tasks', requireAdmin, (req, res) => {
    try {
      const b = req.body as {
        name: string;
        appId: number;
        agentProviderId?: number | null;
        cronExpr: string;
        actionType?: TaskActionType;
        payload?: Record<string, unknown>;
        notifyOnComplete?: boolean;
        notifyUsers?: string[];
        enabled?: boolean;
      };
      const task = db.createTask({
        name: b.name,
        app_id: Number(b.appId),
        agent_provider_id: b.agentProviderId ?? null,
        cron_expr: b.cronExpr,
        action_type: b.actionType ?? 'agent_prompt',
        payload: b.payload ?? {},
        notify_on_complete: b.notifyOnComplete,
        notify_users: b.notifyUsers,
        enabled: b.enabled,
      });
      res.status(201).json({ task });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/tasks/:id/run', requireAdmin, async (req, res) => {
    const result = await scheduler.runTask(Number(req.params.id));
    res.status(result.ok ? 200 : 500).json(result);
  });

  router.patch('/tasks/:id', requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    const b = req.body as Record<string, unknown>;
    const updated = db.updateTask(id, {
      name: b.name as string | undefined,
      agent_provider_id: b.agentProviderId !== undefined ? (b.agentProviderId as number | null) : undefined,
      cron_expr: b.cronExpr as string | undefined,
      action_type: b.actionType as TaskActionType | undefined,
      payload: b.payload as Record<string, unknown> | undefined,
      notify_on_complete: b.notifyOnComplete as boolean | undefined,
      notify_users: b.notifyUsers as string[] | undefined,
      enabled: b.enabled as boolean | undefined,
    });
    if (!updated) { res.status(404).json({ error: 'Task not found' }); return; }
    res.json({ task: updated });
  });

  router.delete('/tasks/:id', requireAdmin, (req, res) => {
    db.deleteTask(Number(req.params.id));
    res.json({ ok: true });
  });

  router.get('/inbox', requireAdmin, (req, res) => {
    const appId = req.query.appId ? Number(req.query.appId) : undefined;
    const status = req.query.status as 'pending' | 'acked' | undefined;
    res.json({
      items: db.listInboxItems(appId, status).map((i) => ({
        id: i.id,
        appId: i.app_id,
        taskId: i.task_id,
        source: i.source,
        summary: i.summary,
        payload: JSON.parse(i.payload_json || '{}'),
        status: i.status,
        createdAt: i.created_at,
        ackedAt: i.acked_at,
      })),
    });
  });

  // --- Notifications & Channels (Per-User) ---
  router.get('/notifications', requireAuth, (req, res) => {
    if (!req.user) { res.json({ notifications: [] }); return; }
    res.json({ notifications: db.listNotifications(req.user.id) });
  });

  router.post('/notifications/read', requireAuth, (req, res) => {
    if (!req.user) { res.json({ ok: true }); return; }
    const id = req.body?.id ? Number(req.body.id) : undefined;
    db.markNotificationsRead(req.user.id, id);
    res.json({ ok: true });
  });

  router.get('/notifications/channels', requireAuth, (req, res) => {
    if (!req.user) { res.json({ channels: [] }); return; }
    res.json({
      channels: db.listNotificationChannels(req.user.id).map((c) => ({
        id: c.id,
        type: c.type,
        name: c.name,
        config: JSON.parse(c.config_json || '{}'),
        minUrgency: c.min_urgency,
        enabled: Boolean(c.enabled),
      })),
    });
  });

  router.post('/notifications/channels', requireAuth, (req, res) => {
    if (!req.user) { res.status(401).json({ error: 'User required' }); return; }
    const b = req.body as {
      type: NotificationChannelType;
      name: string;
      config: Record<string, unknown>;
      minUrgency?: Urgency;
      enabled?: boolean;
    };
    const ch = db.createNotificationChannel({
      user_id: req.user.id,
      type: b.type,
      name: b.name,
      config: b.config ?? {},
      min_urgency: b.minUrgency ?? 'low',
      enabled: b.enabled,
    });
    res.status(201).json({ channel: ch });
  });

  router.delete('/notifications/channels/:id', requireAuth, (req, res) => {
    if (!req.user) { res.status(401).json({ error: 'User required' }); return; }
    db.deleteNotificationChannel(Number(req.params.id), req.user.id);
    res.json({ ok: true });
  });

  router.post('/notifications/test', requireAuth, async (req, res) => {
    if (!req.user) { res.status(401).json({ error: 'User required' }); return; }
    const out = await notifications.dispatch({
      title: 'Test Notification',
      body: 'Hello from Knoblochi! Your notification channels are working.',
      urgency: 'normal',
      targetUsers: [req.user.username],
    });
    res.json(out);
  });

  // =========================================================================
  // GATEWAY APIs (Called by Managed Apps with KNOBLOCHI_APP_TOKEN)
  // =========================================================================
  router.get('/gateway/providers', requireGatewayApp, (_req, res) => {
    res.json({
      providers: db.listAgentProviders().map((p) => ({
        slug: p.slug,
        name: p.name,
        type: p.type,
        model: p.model,
        isDefault: Boolean(p.is_default),
      })),
    });
  });

  router.post('/gateway/chat', requireGatewayApp, async (req, res) => {
    try {
      const b = req.body as {
        provider?: string;
        model?: string;
        temperature?: number;
        messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
      };
      if (!Array.isArray(b.messages) || b.messages.length === 0) {
        res.status(400).json({ error: 'messages array is required' });
        return;
      }
      const result = await agents.chat({
        app: req.gatewayApp,
        providerSlug: b.provider,
        model: b.model,
        temperature: b.temperature,
        messages: b.messages,
      });
      res.json(result);
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/gateway/notify', requireGatewayApp, async (req, res) => {
    const b = req.body as {
      title?: string;
      body?: string;
      urgency?: Urgency;
      targetUsers?: string[];
      link?: string;
    };
    if (!b.title || !b.body) {
      res.status(400).json({ error: 'title and body are required' });
      return;
    }
    const out = await notifications.dispatch({
      app: req.gatewayApp,
      title: b.title,
      body: b.body,
      urgency: b.urgency,
      targetUsers: b.targetUsers,
      link: b.link,
    });
    res.json(out);
  });

  router.get('/gateway/inbox', requireGatewayApp, (req, res) => {
    if (!req.gatewayApp) { res.status(400).json({ error: 'App token required' }); return; }
    const status = (req.query.status as 'pending' | 'acked' | undefined) ?? 'pending';
    const items = db.listInboxItems(req.gatewayApp.id, status).map((i) => ({
      id: i.id,
      taskId: i.task_id,
      source: i.source,
      summary: i.summary,
      payload: JSON.parse(i.payload_json || '{}'),
      status: i.status,
      createdAt: i.created_at,
      ackedAt: i.acked_at,
    }));
    res.json({ items });
  });

  router.post('/gateway/inbox/:id/ack', requireGatewayApp, (req, res) => {
    if (!req.gatewayApp) { res.status(400).json({ error: 'App token required' }); return; }
    const ok = db.ackInboxItem(Number(req.params.id), req.gatewayApp.id);
    res.json({ ok });
  });

  router.get('/gateway/tasks', requireGatewayApp, (req, res) => {
    if (!req.gatewayApp) { res.status(400).json({ error: 'App token required' }); return; }
    res.json({ tasks: db.listTasks(req.gatewayApp.id) });
  });

  router.post('/gateway/tasks', requireGatewayApp, (req, res) => {
    if (!req.gatewayApp) { res.status(400).json({ error: 'App token required' }); return; }
    const b = req.body as {
      name: string;
      cronExpr: string;
      agentSlug?: string;
      actionType?: TaskActionType;
      payload?: Record<string, unknown>;
      notifyOnComplete?: boolean;
      notifyUsers?: string[];
    };
    const prov = b.agentSlug ? db.getAgentProviderBySlug(b.agentSlug) : undefined;
    const task = db.createTask({
      name: b.name,
      app_id: req.gatewayApp.id,
      agent_provider_id: prov?.id ?? req.gatewayApp.default_agent_id,
      cron_expr: b.cronExpr,
      action_type: b.actionType ?? 'agent_prompt',
      payload: b.payload ?? {},
      notify_on_complete: b.notifyOnComplete,
      notify_users: b.notifyUsers,
    });
    res.status(201).json({ task });
  });

  return router;
}
