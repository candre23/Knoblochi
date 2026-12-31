export interface User {
  id: number;
  username: string;
  displayName: string;
  role: 'admin' | 'member';
}

export interface RuntimeInfo {
  appId: number;
  slug: string;
  status: 'stopped' | 'starting' | 'running' | 'error';
  pid: number | null;
  startedAt: string | null;
  lastActivityAt: string | null;
  lastError: string | null;
}

export interface AppItem {
  id: number;
  slug: string;
  name: string;
  icon: string;
  description: string;
  internalPort: number;
  proxyPort: number;
  externalUrl?: string;
  isExternal?: boolean;
  healthPath: string;
  startupMode: 'manual' | 'auto' | 'on-demand';
  idleTimeoutMin: number;
  defaultAgentId: number | null;
  sortOrder: number;
  runtime: RuntimeInfo;
  pendingInboxCount: number;
  cwd?: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  appToken?: string;
  allowedUserIds?: number[];
}

export interface AgentProvider {
  id: number;
  slug: string;
  name: string;
  type: 'hermes' | 'openai-compat' | 'antigravity' | 'http-webhook';
  baseUrl?: string;
  model: string;
  hasApiKey: boolean;
  isDefault: boolean;
}

export interface ScheduledTask {
  id: number;
  name: string;
  appId: number;
  agentProviderId: number | null;
  cronExpr: string;
  actionType: 'agent_prompt' | 'app_webhook' | 'shell_command';
  payload: Record<string, unknown>;
  notifyOnComplete: boolean;
  enabled: boolean;
  lastRunAt: string | null;
  lastStatus: string | null;
  lastError: string | null;
}

export interface InboxItem {
  id: number;
  appId: number;
  taskId: number | null;
  source: string;
  summary: string;
  payload: Record<string, unknown>;
  status: 'pending' | 'acked';
  createdAt: string;
}

export interface NotificationItem {
  id: number;
  app_id: number | null;
  title: string;
  body: string;
  urgency: 'low' | 'normal' | 'high';
  read_at: string | null;
  created_at: string;
}

export interface NotificationChannel {
  id: number;
  type: 'discord' | 'slack' | 'webhook' | 'ntfy' | 'email';
  name: string;
  config: Record<string, string>;
  minUrgency: 'low' | 'normal' | 'high';
  enabled: boolean;
}

export interface LogEntry {
  ts: string;
  stream: 'stdout' | 'stderr' | 'system';
  text: string;
}

export async function api<T = unknown>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    credentials: 'include',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json', ...(init.headers || {}) },
    ...init,
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : {};
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data as T;
}
