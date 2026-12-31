import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

export type UserRole = 'admin' | 'member';
export type StartupMode = 'manual' | 'auto' | 'on-demand';
export type AgentProviderType = 'hermes' | 'openai-compat' | 'antigravity' | 'http-webhook';
export type TaskActionType = 'agent_prompt' | 'app_webhook' | 'shell_command';
export type NotificationChannelType = 'discord' | 'slack' | 'webhook' | 'ntfy' | 'email';
export type Urgency = 'low' | 'normal' | 'high';

export interface UserRow {
  id: number;
  username: string;
  display_name: string;
  password_hash: string;
  role: UserRole;
  created_at: string;
}

export interface AppRow {
  id: number;
  slug: string;
  name: string;
  icon: string;
  description: string;
  cwd: string;
  command: string;
  args_json: string;
  env_json: string;
  internal_port: number;
  proxy_port: number;
  health_path: string;
  startup_mode: StartupMode;
  idle_timeout_min: number;
  default_agent_id: number | null;
  app_token: string;
  external_url: string;
  sort_order: number;
  created_at: string;
}

export interface AgentProviderRow {
  id: number;
  slug: string;
  name: string;
  type: AgentProviderType;
  base_url: string;
  model: string;
  api_key: string;
  config_json: string;
  is_default: number;
  created_at: string;
}

export interface ScheduledTaskRow {
  id: number;
  name: string;
  app_id: number;
  agent_provider_id: number | null;
  cron_expr: string;
  action_type: TaskActionType;
  payload_json: string;
  notify_on_complete: number;
  notify_users_json: string;
  enabled: number;
  last_run_at: string | null;
  last_status: string | null;
  last_error: string | null;
  created_at: string;
}

export interface InboxItemRow {
  id: number;
  app_id: number;
  task_id: number | null;
  source: string;
  summary: string;
  payload_json: string;
  status: 'pending' | 'acked';
  created_at: string;
  acked_at: string | null;
}

export interface NotificationChannelRow {
  id: number;
  user_id: number;
  type: NotificationChannelType;
  name: string;
  config_json: string;
  min_urgency: Urgency;
  enabled: number;
  created_at: string;
}

export interface NotificationRow {
  id: number;
  user_id: number;
  app_id: number | null;
  title: string;
  body: string;
  urgency: Urgency;
  link: string | null;
  read_at: string | null;
  created_at: string;
}

export class KnoblochiDB {
  public readonly db: DatabaseSync;

  constructor(dataDir: string) {
    fs.mkdirSync(dataDir, { recursive: true });
    const dbPath = path.join(dataDir, 'knoblochi.db');
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.migrate();
    this.ensureDefaults();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT UNIQUE NOT NULL,
        display_name TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL CHECK(role IN ('admin', 'member')),
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS sessions (
        token TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS agent_providers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        slug TEXT UNIQUE NOT NULL,
        name TEXT NOT NULL,
        type TEXT NOT NULL CHECK(type IN ('hermes', 'openai-compat', 'antigravity', 'http-webhook')),
        base_url TEXT NOT NULL DEFAULT '',
        model TEXT NOT NULL DEFAULT '',
        api_key TEXT NOT NULL DEFAULT '',
        config_json TEXT NOT NULL DEFAULT '{}',
        is_default INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS apps (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        slug TEXT UNIQUE NOT NULL,
        name TEXT NOT NULL,
        icon TEXT NOT NULL DEFAULT 'app-window',
        description TEXT NOT NULL DEFAULT '',
        cwd TEXT NOT NULL,
        command TEXT NOT NULL,
        args_json TEXT NOT NULL DEFAULT '[]',
        env_json TEXT NOT NULL DEFAULT '{}',
        internal_port INTEGER NOT NULL,
        proxy_port INTEGER UNIQUE NOT NULL,
        health_path TEXT NOT NULL DEFAULT '/',
        startup_mode TEXT NOT NULL DEFAULT 'on-demand' CHECK(startup_mode IN ('manual', 'auto', 'on-demand')),
        idle_timeout_min INTEGER NOT NULL DEFAULT 30,
        default_agent_id INTEGER REFERENCES agent_providers(id) ON DELETE SET NULL,
        app_token TEXT UNIQUE NOT NULL,
        external_url TEXT NOT NULL DEFAULT '',
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS user_apps (
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        app_id INTEGER NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
        can_restart INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (user_id, app_id)
      );

      CREATE TABLE IF NOT EXISTS scheduled_tasks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        app_id INTEGER NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
        agent_provider_id INTEGER REFERENCES agent_providers(id) ON DELETE SET NULL,
        cron_expr TEXT NOT NULL,
        action_type TEXT NOT NULL DEFAULT 'agent_prompt' CHECK(action_type IN ('agent_prompt', 'app_webhook', 'shell_command')),
        payload_json TEXT NOT NULL DEFAULT '{}',
        notify_on_complete INTEGER NOT NULL DEFAULT 1,
        notify_users_json TEXT NOT NULL DEFAULT '[]',
        enabled INTEGER NOT NULL DEFAULT 1,
        last_run_at TEXT,
        last_status TEXT,
        last_error TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS inbox_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        app_id INTEGER NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
        task_id INTEGER REFERENCES scheduled_tasks(id) ON DELETE SET NULL,
        source TEXT NOT NULL,
        summary TEXT NOT NULL,
        payload_json TEXT NOT NULL DEFAULT '{}',
        status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'acked')),
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        acked_at TEXT
      );

      CREATE TABLE IF NOT EXISTS notification_channels (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        type TEXT NOT NULL CHECK(type IN ('discord', 'slack', 'webhook', 'ntfy', 'email')),
        name TEXT NOT NULL,
        config_json TEXT NOT NULL DEFAULT '{}',
        min_urgency TEXT NOT NULL DEFAULT 'low' CHECK(min_urgency IN ('low', 'normal', 'high')),
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS notifications (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        app_id INTEGER REFERENCES apps(id) ON DELETE SET NULL,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        urgency TEXT NOT NULL DEFAULT 'normal' CHECK(urgency IN ('low', 'normal', 'high')),
        link TEXT,
        read_at TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);

    // Non-destructive column migrations for existing databases
    const appCols = this.db.prepare('PRAGMA table_info(apps)').all() as unknown as Array<{ name: string }>;
    if (!appCols.some((c) => c.name === 'external_url')) {
      this.db.exec(`ALTER TABLE apps ADD COLUMN external_url TEXT NOT NULL DEFAULT ''`);
    }
  }

  private ensureDefaults(): void {
    const existingToken = this.getSetting('admin_api_token');
    if (!existingToken) {
      this.setSetting('admin_api_token', `knb_admin_${crypto.randomBytes(24).toString('hex')}`);
    }

    // Seed generic starter agent provider templates if none exist yet
    const countRow = this.db.prepare('SELECT COUNT(*) as c FROM agent_providers').get() as { c: number };
    if (countRow.c === 0) {
      this.db.prepare(`
        INSERT INTO agent_providers (slug, name, type, base_url, model, api_key, config_json, is_default)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        'local-llm',
        'Local LLM (OpenAI-Compatible)',
        'openai-compat',
        'http://127.0.0.1:11434/v1',
        '',
        '',
        JSON.stringify({ notes: 'Any OpenAI-compatible local or LAN endpoint (Ollama, vLLM, LM Studio, Hermes, etc.).' }),
        1
      );

      this.db.prepare(`
        INSERT INTO agent_providers (slug, name, type, base_url, model, api_key, config_json, is_default)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        'antigravity',
        'Antigravity Agent',
        'antigravity',
        '',
        'flash',
        '',
        JSON.stringify({ notes: 'Auto-detects Antigravity CLI (agy) on this machine, or uses an explicit HTTP URL.' }),
        0
      );
    }
  }

  getSetting(key: string): string | undefined {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
    return row?.value;
  }

  setSetting(key: string, value: string): void {
    this.db.prepare(`
      INSERT INTO settings (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(key, value);
  }

  getAdminApiToken(): string {
    return this.getSetting('admin_api_token')!;
  }

  // --- Users ---
  getUserCount(): number {
    const row = this.db.prepare('SELECT COUNT(*) as c FROM users').get() as { c: number };
    return row.c;
  }

  listUsers(): Omit<UserRow, 'password_hash'>[] {
    return this.db.prepare('SELECT id, username, display_name, role, created_at FROM users ORDER BY id ASC').all() as unknown as Omit<UserRow, 'password_hash'>[];
  }

  getUserById(id: number): UserRow | undefined {
    return this.db.prepare('SELECT * FROM users WHERE id = ?').get(id) as unknown as UserRow | undefined;
  }

  getUserByUsername(username: string): UserRow | undefined {
    return this.db.prepare('SELECT * FROM users WHERE LOWER(username) = LOWER(?)').get(username) as unknown as UserRow | undefined;
  }

  createUser(username: string, displayName: string, passwordHash: string, role: UserRole): UserRow {
    const res = this.db.prepare(
      'INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, ?, ?)'
    ).run(username.trim().toLowerCase(), displayName.trim(), passwordHash, role);
    return this.getUserById(Number(res.lastInsertRowid))!;
  }

  updateUser(id: number, patch: { display_name?: string; role?: UserRole; password_hash?: string }): UserRow | undefined {
    const existing = this.getUserById(id);
    if (!existing) return undefined;
    this.db.prepare(`
      UPDATE users SET display_name = ?, role = ?, password_hash = ? WHERE id = ?
    `).run(
      patch.display_name ?? existing.display_name,
      patch.role ?? existing.role,
      patch.password_hash ?? existing.password_hash,
      id
    );
    return this.getUserById(id);
  }

  deleteUser(id: number): void {
    this.db.prepare('DELETE FROM users WHERE id = ?').run(id);
  }

  // --- Sessions ---
  createSession(userId: number, ttlDays = 30): string {
    const token = crypto.randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + ttlDays * 86400_000).toISOString();
    this.db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)').run(token, userId, expiresAt);
    return token;
  }

  getSessionUser(token: string): UserRow | undefined {
    const row = this.db.prepare(`
      SELECT u.* FROM sessions s
      JOIN users u ON u.id = s.user_id
      WHERE s.token = ? AND s.expires_at > datetime('now')
    `).get(token) as unknown as UserRow | undefined;
    return row;
  }

  deleteSession(token: string): void {
    this.db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
  }

  // --- Apps ---
  listApps(): AppRow[] {
    return this.db.prepare('SELECT * FROM apps ORDER BY sort_order ASC, id ASC').all() as unknown as AppRow[];
  }

  listAppsForUser(user: UserRow): AppRow[] {
    if (user.role === 'admin') {
      return this.listApps();
    }
    return this.db.prepare(`
      SELECT a.* FROM apps a
      JOIN user_apps ua ON ua.app_id = a.id
      WHERE ua.user_id = ?
      ORDER BY a.sort_order ASC, a.id ASC
    `).all(user.id) as unknown as AppRow[];
  }

  getAppById(id: number): AppRow | undefined {
    return this.db.prepare('SELECT * FROM apps WHERE id = ?').get(id) as unknown as AppRow | undefined;
  }

  getAppBySlug(slug: string): AppRow | undefined {
    return this.db.prepare('SELECT * FROM apps WHERE slug = ?').get(slug) as unknown as AppRow | undefined;
  }

  getAppByToken(token: string): AppRow | undefined {
    return this.db.prepare('SELECT * FROM apps WHERE app_token = ?').get(token) as unknown as AppRow | undefined;
  }

  userCanAccessApp(user: UserRow, appId: number): boolean {
    if (user.role === 'admin') return true;
    const row = this.db.prepare('SELECT 1 FROM user_apps WHERE user_id = ? AND app_id = ?').get(user.id, appId);
    return Boolean(row);
  }

  getAppAllowedUserIds(appId: number): number[] {
    const rows = this.db.prepare('SELECT user_id FROM user_apps WHERE app_id = ?').all(appId) as unknown as { user_id: number }[];
    return rows.map((r) => r.user_id);
  }

  setAppAllowedUserIds(appId: number, userIds: number[]): void {
    this.db.prepare('DELETE FROM user_apps WHERE app_id = ?').run(appId);
    const stmt = this.db.prepare('INSERT OR IGNORE INTO user_apps (user_id, app_id, can_restart) VALUES (?, ?, 1)');
    for (const uid of userIds) {
      stmt.run(uid, appId);
    }
  }

  allocateProxyPort(start: number, end: number): number {
    const used = new Set(
      (this.db.prepare('SELECT proxy_port FROM apps').all() as unknown as { proxy_port: number }[]).map((r) => r.proxy_port)
    );
    for (let p = start; p <= end; p++) {
      if (!used.has(p)) return p;
    }
    throw new Error(`No free proxy ports left in range ${start}-${end}`);
  }

  createApp(input: {
    slug: string;
    name: string;
    icon?: string;
    description?: string;
    cwd: string;
    command: string;
    args?: string[];
    env?: Record<string, string>;
    internal_port: number;
    proxy_port: number;
    health_path?: string;
    startup_mode?: StartupMode;
    idle_timeout_min?: number;
    default_agent_id?: number | null;
    external_url?: string;
    sort_order?: number;
  }): AppRow {
    const appToken = `knb_app_${crypto.randomBytes(20).toString('hex')}`;
    const res = this.db.prepare(`
      INSERT INTO apps (
        slug, name, icon, description, cwd, command, args_json, env_json,
        internal_port, proxy_port, health_path, startup_mode, idle_timeout_min,
        default_agent_id, app_token, external_url, sort_order
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      input.slug.trim().toLowerCase(),
      input.name.trim(),
      input.icon ?? 'app-window',
      input.description ?? '',
      input.cwd,
      input.command,
      JSON.stringify(input.args ?? []),
      JSON.stringify(input.env ?? {}),
      input.internal_port,
      input.proxy_port,
      input.health_path ?? '/',
      input.startup_mode ?? 'on-demand',
      input.idle_timeout_min ?? 30,
      input.default_agent_id ?? null,
      appToken,
      (input.external_url ?? '').trim(),
      input.sort_order ?? 0
    );
    return this.getAppById(Number(res.lastInsertRowid))!;
  }

  updateApp(id: number, patch: Partial<{
    name: string;
    icon: string;
    description: string;
    cwd: string;
    command: string;
    args: string[];
    env: Record<string, string>;
    internal_port: number;
    proxy_port: number;
    health_path: string;
    startup_mode: StartupMode;
    idle_timeout_min: number;
    default_agent_id: number | null;
    external_url: string;
    sort_order: number;
  }>): AppRow | undefined {
    const cur = this.getAppById(id);
    if (!cur) return undefined;
    this.db.prepare(`
      UPDATE apps SET
        name = ?, icon = ?, description = ?, cwd = ?, command = ?,
        args_json = ?, env_json = ?, internal_port = ?, proxy_port = ?,
        health_path = ?, startup_mode = ?, idle_timeout_min = ?,
        default_agent_id = ?, external_url = ?, sort_order = ?
      WHERE id = ?
    `).run(
      patch.name ?? cur.name,
      patch.icon ?? cur.icon,
      patch.description ?? cur.description,
      patch.cwd ?? cur.cwd,
      patch.command ?? cur.command,
      patch.args !== undefined ? JSON.stringify(patch.args) : cur.args_json,
      patch.env !== undefined ? JSON.stringify(patch.env) : cur.env_json,
      patch.internal_port ?? cur.internal_port,
      patch.proxy_port ?? cur.proxy_port,
      patch.health_path ?? cur.health_path,
      patch.startup_mode ?? cur.startup_mode,
      patch.idle_timeout_min ?? cur.idle_timeout_min,
      patch.default_agent_id !== undefined ? patch.default_agent_id : cur.default_agent_id,
      patch.external_url !== undefined ? patch.external_url.trim() : cur.external_url,
      patch.sort_order ?? cur.sort_order,
      id
    );
    return this.getAppById(id);
  }

  deleteApp(id: number): void {
    this.db.prepare('DELETE FROM apps WHERE id = ?').run(id);
  }

  // --- Agent Providers ---
  listAgentProviders(): AgentProviderRow[] {
    return this.db.prepare('SELECT * FROM agent_providers ORDER BY is_default DESC, id ASC').all() as unknown as AgentProviderRow[];
  }

  getAgentProviderById(id: number): AgentProviderRow | undefined {
    return this.db.prepare('SELECT * FROM agent_providers WHERE id = ?').get(id) as unknown as AgentProviderRow | undefined;
  }

  getAgentProviderBySlug(slug: string): AgentProviderRow | undefined {
    return this.db.prepare('SELECT * FROM agent_providers WHERE slug = ?').get(slug) as unknown as AgentProviderRow | undefined;
  }

  getDefaultAgentProvider(): AgentProviderRow | undefined {
    return (
      (this.db.prepare('SELECT * FROM agent_providers WHERE is_default = 1 LIMIT 1').get() as unknown as AgentProviderRow | undefined) ??
      (this.db.prepare('SELECT * FROM agent_providers ORDER BY id ASC LIMIT 1').get() as unknown as AgentProviderRow | undefined)
    );
  }

  createAgentProvider(input: {
    slug: string;
    name: string;
    type: AgentProviderType;
    base_url: string;
    model?: string;
    api_key?: string;
    config?: Record<string, unknown>;
    is_default?: boolean;
  }): AgentProviderRow {
    if (input.is_default) {
      this.db.prepare('UPDATE agent_providers SET is_default = 0').run();
    }
    const res = this.db.prepare(`
      INSERT INTO agent_providers (slug, name, type, base_url, model, api_key, config_json, is_default)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      input.slug.trim().toLowerCase(),
      input.name.trim(),
      input.type,
      input.base_url.trim(),
      input.model ?? '',
      input.api_key ?? '',
      JSON.stringify(input.config ?? {}),
      input.is_default ? 1 : 0
    );
    return this.getAgentProviderById(Number(res.lastInsertRowid))!;
  }

  updateAgentProvider(id: number, patch: Partial<{
    name: string;
    type: AgentProviderType;
    base_url: string;
    model: string;
    api_key: string;
    config: Record<string, unknown>;
    is_default: boolean;
  }>): AgentProviderRow | undefined {
    const cur = this.getAgentProviderById(id);
    if (!cur) return undefined;
    if (patch.is_default) {
      this.db.prepare('UPDATE agent_providers SET is_default = 0').run();
    }
    this.db.prepare(`
      UPDATE agent_providers SET
        name = ?, type = ?, base_url = ?, model = ?, api_key = ?, config_json = ?, is_default = ?
      WHERE id = ?
    `).run(
      patch.name ?? cur.name,
      patch.type ?? cur.type,
      patch.base_url ?? cur.base_url,
      patch.model ?? cur.model,
      patch.api_key !== undefined ? patch.api_key : cur.api_key,
      patch.config !== undefined ? JSON.stringify(patch.config) : cur.config_json,
      patch.is_default !== undefined ? (patch.is_default ? 1 : 0) : cur.is_default,
      id
    );
    return this.getAgentProviderById(id);
  }

  deleteAgentProvider(id: number): void {
    this.db.prepare('DELETE FROM agent_providers WHERE id = ?').run(id);
  }

  // --- Scheduled Tasks ---
  listTasks(appId?: number): ScheduledTaskRow[] {
    if (appId !== undefined) {
      return this.db.prepare('SELECT * FROM scheduled_tasks WHERE app_id = ? ORDER BY id ASC').all(appId) as unknown as ScheduledTaskRow[];
    }
    return this.db.prepare('SELECT * FROM scheduled_tasks ORDER BY id ASC').all() as unknown as ScheduledTaskRow[];
  }

  getTaskById(id: number): ScheduledTaskRow | undefined {
    return this.db.prepare('SELECT * FROM scheduled_tasks WHERE id = ?').get(id) as unknown as ScheduledTaskRow | undefined;
  }

  createTask(input: {
    name: string;
    app_id: number;
    agent_provider_id?: number | null;
    cron_expr: string;
    action_type?: TaskActionType;
    payload?: Record<string, unknown>;
    notify_on_complete?: boolean;
    notify_users?: string[];
    enabled?: boolean;
  }): ScheduledTaskRow {
    const res = this.db.prepare(`
      INSERT INTO scheduled_tasks (
        name, app_id, agent_provider_id, cron_expr, action_type, payload_json,
        notify_on_complete, notify_users_json, enabled
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      input.name.trim(),
      input.app_id,
      input.agent_provider_id ?? null,
      input.cron_expr.trim(),
      input.action_type ?? 'agent_prompt',
      JSON.stringify(input.payload ?? {}),
      input.notify_on_complete === false ? 0 : 1,
      JSON.stringify(input.notify_users ?? []),
      input.enabled === false ? 0 : 1
    );
    return this.getTaskById(Number(res.lastInsertRowid))!;
  }

  updateTask(id: number, patch: Partial<{
    name: string;
    agent_provider_id: number | null;
    cron_expr: string;
    action_type: TaskActionType;
    payload: Record<string, unknown>;
    notify_on_complete: boolean;
    notify_users: string[];
    enabled: boolean;
  }>): ScheduledTaskRow | undefined {
    const cur = this.getTaskById(id);
    if (!cur) return undefined;
    this.db.prepare(`
      UPDATE scheduled_tasks SET
        name = ?, agent_provider_id = ?, cron_expr = ?, action_type = ?,
        payload_json = ?, notify_on_complete = ?, notify_users_json = ?, enabled = ?
      WHERE id = ?
    `).run(
      patch.name ?? cur.name,
      patch.agent_provider_id !== undefined ? patch.agent_provider_id : cur.agent_provider_id,
      patch.cron_expr ?? cur.cron_expr,
      patch.action_type ?? cur.action_type,
      patch.payload !== undefined ? JSON.stringify(patch.payload) : cur.payload_json,
      patch.notify_on_complete !== undefined ? (patch.notify_on_complete ? 1 : 0) : cur.notify_on_complete,
      patch.notify_users !== undefined ? JSON.stringify(patch.notify_users) : cur.notify_users_json,
      patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : cur.enabled,
      id
    );
    return this.getTaskById(id);
  }

  recordTaskRun(id: number, status: 'ok' | 'error', errorMsg?: string): void {
    this.db.prepare(`
      UPDATE scheduled_tasks SET last_run_at = datetime('now'), last_status = ?, last_error = ? WHERE id = ?
    `).run(status, errorMsg ?? null, id);
  }

  deleteTask(id: number): void {
    this.db.prepare('DELETE FROM scheduled_tasks WHERE id = ?').run(id);
  }

  // --- Inbox (Mailbox for Sleeping Apps) ---
  createInboxItem(input: {
    app_id: number;
    task_id?: number | null;
    source: string;
    summary: string;
    payload: Record<string, unknown>;
  }): InboxItemRow {
    const res = this.db.prepare(`
      INSERT INTO inbox_items (app_id, task_id, source, summary, payload_json)
      VALUES (?, ?, ?, ?, ?)
    `).run(input.app_id, input.task_id ?? null, input.source, input.summary, JSON.stringify(input.payload));
    return this.db.prepare('SELECT * FROM inbox_items WHERE id = ?').get(Number(res.lastInsertRowid)) as unknown as InboxItemRow;
  }

  listInboxItems(appId?: number, status?: 'pending' | 'acked'): InboxItemRow[] {
    if (appId !== undefined && status) {
      return this.db.prepare('SELECT * FROM inbox_items WHERE app_id = ? AND status = ? ORDER BY id DESC LIMIT 200').all(appId, status) as unknown as InboxItemRow[];
    }
    if (appId !== undefined) {
      return this.db.prepare('SELECT * FROM inbox_items WHERE app_id = ? ORDER BY id DESC LIMIT 200').all(appId) as unknown as InboxItemRow[];
    }
    if (status) {
      return this.db.prepare('SELECT * FROM inbox_items WHERE status = ? ORDER BY id DESC LIMIT 200').all(status) as unknown as InboxItemRow[];
    }
    return this.db.prepare('SELECT * FROM inbox_items ORDER BY id DESC LIMIT 200').all() as unknown as InboxItemRow[];
  }

  getPendingInboxCountsByApp(): Record<number, number> {
    const rows = this.db.prepare(`
      SELECT app_id, COUNT(*) as c FROM inbox_items WHERE status = 'pending' GROUP BY app_id
    `).all() as unknown as { app_id: number; c: number }[];
    const out: Record<number, number> = {};
    for (const r of rows) out[r.app_id] = r.c;
    return out;
  }

  ackInboxItem(id: number, appId?: number): boolean {
    const res = appId !== undefined
      ? this.db.prepare(`UPDATE inbox_items SET status = 'acked', acked_at = datetime('now') WHERE id = ? AND app_id = ?`).run(id, appId)
      : this.db.prepare(`UPDATE inbox_items SET status = 'acked', acked_at = datetime('now') WHERE id = ?`).run(id);
    return Number(res.changes) > 0;
  }

  // --- Notification Channels & Notifications ---
  listNotificationChannels(userId: number): NotificationChannelRow[] {
    return this.db.prepare('SELECT * FROM notification_channels WHERE user_id = ? ORDER BY id ASC').all(userId) as unknown as NotificationChannelRow[];
  }

  createNotificationChannel(input: {
    user_id: number;
    type: NotificationChannelType;
    name: string;
    config: Record<string, unknown>;
    min_urgency?: Urgency;
    enabled?: boolean;
  }): NotificationChannelRow {
    const res = this.db.prepare(`
      INSERT INTO notification_channels (user_id, type, name, config_json, min_urgency, enabled)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      input.user_id,
      input.type,
      input.name.trim(),
      JSON.stringify(input.config),
      input.min_urgency ?? 'low',
      input.enabled === false ? 0 : 1
    );
    return this.db.prepare('SELECT * FROM notification_channels WHERE id = ?').get(Number(res.lastInsertRowid)) as unknown as NotificationChannelRow;
  }

  deleteNotificationChannel(id: number, userId?: number): void {
    if (userId !== undefined) {
      this.db.prepare('DELETE FROM notification_channels WHERE id = ? AND user_id = ?').run(id, userId);
    } else {
      this.db.prepare('DELETE FROM notification_channels WHERE id = ?').run(id);
    }
  }

  createNotification(input: {
    user_id: number;
    app_id?: number | null;
    title: string;
    body: string;
    urgency?: Urgency;
    link?: string | null;
  }): NotificationRow {
    const res = this.db.prepare(`
      INSERT INTO notifications (user_id, app_id, title, body, urgency, link)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(input.user_id, input.app_id ?? null, input.title, input.body, input.urgency ?? 'normal', input.link ?? null);
    return this.db.prepare('SELECT * FROM notifications WHERE id = ?').get(Number(res.lastInsertRowid)) as unknown as NotificationRow;
  }

  listNotifications(userId: number, limit = 50): NotificationRow[] {
    return this.db.prepare('SELECT * FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT ?').all(userId, limit) as unknown as NotificationRow[];
  }

  markNotificationsRead(userId: number, notificationId?: number): void {
    if (notificationId !== undefined) {
      this.db.prepare(`UPDATE notifications SET read_at = datetime('now') WHERE id = ? AND user_id = ?`).run(notificationId, userId);
    } else {
      this.db.prepare(`UPDATE notifications SET read_at = datetime('now') WHERE user_id = ? AND read_at IS NULL`).run(userId);
    }
  }

  close(): void {
    this.db.close();
  }
}
