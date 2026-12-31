import React, { useEffect, useState } from 'react';
import { X, Play, Square, RotateCw, Trash2, Plus, CheckCircle2, FolderSearch, Copy, Pencil } from 'lucide-react';
import {
  api,
  type AppItem,
  type AgentProvider,
  type User,
  type ScheduledTask,
  type InboxItem,
  type NotificationChannel,
} from './api';

interface AdminModalProps {
  onClose: () => void;
  apps: AppItem[];
  onRefreshApps: () => void;
  isAdmin: boolean;
  initialTab?: 'apps' | 'agents' | 'tasks' | 'users' | 'notifications' | 'mcp';
}

export const AdminModal: React.FC<AdminModalProps> = ({
  onClose,
  apps,
  onRefreshApps,
  isAdmin,
  initialTab,
}) => {
  const [tab, setTab] = useState<'apps' | 'agents' | 'tasks' | 'users' | 'notifications' | 'mcp'>(
    initialTab ?? (isAdmin ? 'apps' : 'notifications')
  );
  const [agents, setAgents] = useState<AgentProvider[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [tasks, setTasks] = useState<ScheduledTask[]>([]);
  const [inbox, setInbox] = useState<InboxItem[]>([]);
  const [channels, setChannels] = useState<NotificationChannel[]>([]);
  const [settings, setSettings] = useState<{ adminApiToken: string; port: number; mcpEntryPath?: string } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  // Add / Edit App form state
  const [editingAppId, setEditingAppId] = useState<number | null>(null);
  const [appForm, setAppForm] = useState({
    isExternal: false,
    externalUrl: '',
    cwd: '',
    slug: '',
    name: '',
    command: '',
    args: '',
    internalPort: '3000',
    healthPath: '/',
    startupMode: 'on-demand' as 'on-demand' | 'auto' | 'manual',
    idleTimeoutMin: '30',
    defaultAgentId: '',
    envText: '',
    allowedUserIds: [] as number[],
  });

  // Add / Edit Agent form state
  const [editingAgentId, setEditingAgentId] = useState<number | null>(null);
  const [agentForm, setAgentForm] = useState({
    slug: '',
    name: '',
    type: 'openai-compat' as 'hermes' | 'openai-compat' | 'antigravity' | 'http-webhook',
    baseUrl: '',
    model: '',
    apiKey: '',
    isDefault: false,
  });

  // Add User form state
  const [userForm, setUserForm] = useState({ username: '', displayName: '', password: '', role: 'member' as 'admin' | 'member' });

  // Add / Edit Task form state
  const [editingTaskId, setEditingTaskId] = useState<number | null>(null);
  const [taskForm, setTaskForm] = useState({
    name: '',
    appId: '',
    agentProviderId: '',
    cronExpr: '0 7 * * *',
    prompt: '',
    notifyOnComplete: true,
  });

  // Add Channel form state
  const [chanForm, setChanForm] = useState({
    type: 'discord' as 'discord' | 'slack' | 'ntfy' | 'webhook' | 'email',
    name: '',
    target: '',
    minUrgency: 'low' as 'low' | 'normal' | 'high',
  });

  const loadData = async () => {
    try {
      const ch = await api<{ channels: NotificationChannel[] }>('/api/notifications/channels');
      setChannels(ch.channels);
      if (isAdmin) {
        const [ag, us, tk, ib, st] = await Promise.all([
          api<{ providers: AgentProvider[] }>('/api/agents'),
          api<{ users: User[] }>('/api/users'),
          api<{ tasks: ScheduledTask[] }>('/api/tasks'),
          api<{ items: InboxItem[] }>('/api/inbox'),
          api<{ adminApiToken: string; port: number; mcpEntryPath?: string }>('/api/admin/settings'),
        ]);
        setAgents(ag.providers);
        setUsers(us.users);
        setTasks(tk.tasks);
        setInbox(ib.items);
        setSettings(st);
      }
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    }
  };

  useEffect(() => {
    void loadData();
  }, [isAdmin]);

  const inspectDir = async () => {
    if (!appForm.cwd.trim()) return;
    try {
      const res = await api<{ foundManifest: boolean; manifest?: Record<string, unknown> }>('/api/apps/inspect-dir', {
        method: 'POST',
        body: JSON.stringify({ cwd: appForm.cwd.trim() }),
      });
      if (res.foundManifest && res.manifest) {
        const m = res.manifest;
        setAppForm((f) => ({
          ...f,
          slug: String(m.slug ?? f.slug),
          name: String(m.name ?? f.name),
          command: String(m.command ?? f.command),
          args: Array.isArray(m.args) ? m.args.join(' ') : f.args,
          internalPort: m.port ? String(m.port) : f.internalPort,
          startupMode: (m.startupMode as 'on-demand' | 'auto' | 'manual') ?? f.startupMode,
        }));
        setMsg('Loaded knoblochi.json manifest!');
      } else {
        setMsg('Directory exists (no knoblochi.json found — fill fields manually).');
      }
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const resetAppForm = () => {
    setEditingAppId(null);
    setAppForm({
      isExternal: false,
      externalUrl: '',
      cwd: '',
      slug: '',
      name: '',
      command: '',
      args: '',
      internalPort: '3000',
      healthPath: '/',
      startupMode: 'on-demand',
      idleTimeoutMin: '30',
      defaultAgentId: '',
      envText: '',
      allowedUserIds: [],
    });
  };

  const startEditApp = (a: AppItem) => {
    setEditingAppId(a.id);
    const envLines = Object.entries(a.env ?? {}).map(([k, v]) => `${k}=${v}`).join('\n');
    setAppForm({
      isExternal: Boolean(a.isExternal || a.externalUrl),
      externalUrl: a.externalUrl ?? '',
      cwd: a.cwd ?? '',
      slug: a.slug,
      name: a.name,
      command: a.command ?? '',
      args: (a.args ?? []).join(' '),
      internalPort: String(a.internalPort),
      healthPath: a.healthPath || '/',
      startupMode: a.startupMode,
      idleTimeoutMin: String(a.idleTimeoutMin),
      defaultAgentId: a.defaultAgentId ? String(a.defaultAgentId) : '',
      envText: envLines,
      allowedUserIds: a.allowedUserIds ?? [],
    });
    setMsg(`Editing "${a.name}" — save changes above.`);
  };

  const parseEnvText = (text: string): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const idx = line.indexOf('=');
      if (idx === -1) continue;
      out[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
    }
    return out;
  };

  const saveApp = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const payload = appForm.isExternal
        ? {
            externalUrl: appForm.externalUrl.trim(),
            slug: appForm.slug.trim() || undefined,
            name: appForm.name.trim() || undefined,
            defaultAgentId: appForm.defaultAgentId ? Number(appForm.defaultAgentId) : null,
            allowedUserIds: appForm.allowedUserIds,
          }
        : {
            externalUrl: '',
            cwd: appForm.cwd.trim(),
            slug: appForm.slug.trim() || undefined,
            name: appForm.name.trim() || undefined,
            command: appForm.command.trim(),
            args: appForm.args.trim() ? appForm.args.trim().split(/\s+/) : [],
            internalPort: Number(appForm.internalPort),
            healthPath: appForm.healthPath.trim() || '/',
            startupMode: appForm.startupMode,
            idleTimeoutMin: Number(appForm.idleTimeoutMin),
            defaultAgentId: appForm.defaultAgentId ? Number(appForm.defaultAgentId) : null,
            env: parseEnvText(appForm.envText),
            allowedUserIds: appForm.allowedUserIds,
          };
      if (editingAppId !== null) {
        await api(`/api/apps/${editingAppId}`, { method: 'PATCH', body: JSON.stringify(payload) });
        setMsg('App updated! Restart the app if it is currently running to apply startup changes.');
      } else {
        await api('/api/apps', { method: 'POST', body: JSON.stringify(payload) });
        setMsg('App registered!');
      }
      resetAppForm();
      onRefreshApps();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const toggleUserAccess = async (app: AppItem, userId: number) => {
    const cur = new Set(app.allowedUserIds ?? []);
    if (cur.has(userId)) cur.delete(userId);
    else cur.add(userId);
    await api(`/api/apps/${app.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ allowedUserIds: Array.from(cur) }),
    });
    onRefreshApps();
  };

  const updateAppAgent = async (app: AppItem, agentId: string) => {
    await api(`/api/apps/${app.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ defaultAgentId: agentId ? Number(agentId) : null }),
    });
    onRefreshApps();
  };

  const resetAgentForm = () => {
    setEditingAgentId(null);
    setAgentForm({ slug: '', name: '', type: 'openai-compat', baseUrl: '', model: '', apiKey: '', isDefault: false });
  };

  const startEditAgent = (p: AgentProvider) => {
    setEditingAgentId(p.id);
    setAgentForm({
      slug: p.slug,
      name: p.name,
      type: p.type,
      baseUrl: p.baseUrl ?? '',
      model: p.model ?? '',
      apiKey: '',
      isDefault: p.isDefault,
    });
    setMsg(`Editing agent "${p.name}" — leave API Key blank to keep existing key.`);
  };

  const saveAgent = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      if (editingAgentId !== null) {
        const patch: Record<string, unknown> = {
          name: agentForm.name,
          type: agentForm.type,
          baseUrl: agentForm.baseUrl,
          model: agentForm.model,
          isDefault: agentForm.isDefault,
        };
        if (agentForm.apiKey.trim()) patch.apiKey = agentForm.apiKey.trim();
        await api(`/api/agents/${editingAgentId}`, { method: 'PATCH', body: JSON.stringify(patch) });
        setMsg('Agent provider updated!');
      } else {
        await api('/api/agents', { method: 'POST', body: JSON.stringify(agentForm) });
        setMsg('Agent provider saved!');
      }
      resetAgentForm();
      await loadData();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const testAgent = async (id: number) => {
    const res = await api<{ ok: boolean; latencyMs: number; detail: string }>(`/api/agents/${id}/test`, { method: 'POST' });
    setMsg(`${res.ok ? '✓' : '✕'} ${res.detail} (${res.latencyMs}ms)`);
  };

  const createUser = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api('/api/users', { method: 'POST', body: JSON.stringify(userForm) });
      setUserForm({ username: '', displayName: '', password: '', role: 'member' });
      setMsg('User created!');
      await loadData();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const resetTaskForm = () => {
    setEditingTaskId(null);
    setTaskForm({ name: '', appId: '', agentProviderId: '', cronExpr: '0 7 * * *', prompt: '', notifyOnComplete: true });
  };

  const startEditTask = (t: ScheduledTask) => {
    setEditingTaskId(t.id);
    setTaskForm({
      name: t.name,
      appId: String(t.appId),
      agentProviderId: t.agentProviderId ? String(t.agentProviderId) : '',
      cronExpr: t.cronExpr,
      prompt: String(t.payload?.prompt ?? ''),
      notifyOnComplete: t.notifyOnComplete,
    });
    setMsg(`Editing task "${t.name}".`);
  };

  const saveTask = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const body = {
        name: taskForm.name,
        appId: Number(taskForm.appId),
        agentProviderId: taskForm.agentProviderId ? Number(taskForm.agentProviderId) : null,
        cronExpr: taskForm.cronExpr,
        actionType: 'agent_prompt',
        payload: { prompt: taskForm.prompt },
        notifyOnComplete: taskForm.notifyOnComplete,
      };
      if (editingTaskId !== null) {
        await api(`/api/tasks/${editingTaskId}`, { method: 'PATCH', body: JSON.stringify(body) });
        setMsg('Scheduled task updated!');
      } else {
        await api('/api/tasks', { method: 'POST', body: JSON.stringify(body) });
        setMsg('Scheduled task created!');
      }
      resetTaskForm();
      await loadData();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const runTaskNow = async (id: number) => {
    setMsg('Running task...');
    try {
      const res = await api<{ ok: boolean; summary?: string; error?: string }>(`/api/tasks/${id}/run`, { method: 'POST' });
      setMsg(res.ok ? `✓ ${res.summary}` : `✕ ${res.error}`);
      await loadData();
      onRefreshApps();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const createChannel = async (e: React.FormEvent) => {
    e.preventDefault();
    const config =
      chanForm.type === 'discord' || chanForm.type === 'slack'
        ? { webhookUrl: chanForm.target }
        : chanForm.type === 'email'
          ? { to: chanForm.target }
          : { url: chanForm.target };
    try {
      await api('/api/notifications/channels', {
        method: 'POST',
        body: JSON.stringify({
          type: chanForm.type,
          name: chanForm.name || chanForm.type,
          config,
          minUrgency: chanForm.minUrgency,
        }),
      });
      setChanForm({ type: 'discord', name: '', target: '', minUrgency: 'low' });
      setMsg('Notification channel added!');
      await loadData();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const mcpSnippet = settings
    ? JSON.stringify(
        {
          mcpServers: {
            knoblochi: {
              command: 'node',
              args: [settings.mcpEntryPath || '/path/to/knoblochi/dist/mcp/src/index.js'],
              env: {
                KNOBLOCHI_URL: `http://127.0.0.1:${settings.port}`,
                KNOBLOCHI_ADMIN_TOKEN: settings.adminApiToken,
              },
            },
          },
        },
        null,
        2
      )
    : '';

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div style={{ fontWeight: 700, fontSize: 16 }}>
            {isAdmin ? 'Knoblochi Control Center' : 'My Notification Settings'}
          </div>
          <button className="icon-btn" onClick={onClose}><X size={16} /></button>
        </div>

        <div className="modal-tabs">
          {isAdmin && (
            <>
              <button className={`icon-btn ${tab === 'apps' ? 'active' : ''}`} onClick={() => setTab('apps')}>Apps ({apps.length})</button>
              <button className={`icon-btn ${tab === 'agents' ? 'active' : ''}`} onClick={() => setTab('agents')}>Agents ({agents.length})</button>
              <button className={`icon-btn ${tab === 'tasks' ? 'active' : ''}`} onClick={() => setTab('tasks')}>Tasks & Inbox</button>
              <button className={`icon-btn ${tab === 'users' ? 'active' : ''}`} onClick={() => setTab('users')}>Users ({users.length})</button>
            </>
          )}
          <button className={`icon-btn ${tab === 'notifications' ? 'active' : ''}`} onClick={() => setTab('notifications')}>Notifications</button>
          {isAdmin && (
            <button className={`icon-btn ${tab === 'mcp' ? 'active' : ''}`} onClick={() => setTab('mcp')}>MCP & App Spec</button>
          )}
        </div>

        <div className="modal-body">
          {msg && (
            <div className="card" style={{ borderColor: 'var(--accent)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>{msg}</span>
              <button className="icon-btn" onClick={() => setMsg(null)}><X size={14} /></button>
            </div>
          )}

          {tab === 'apps' && isAdmin && (
            <>
              <form className="card" onSubmit={saveApp} style={editingAppId !== null ? { borderColor: 'var(--accent)' } : undefined}>
                <div className="card-row" style={{ marginBottom: 10 }}>
                  <div style={{ fontWeight: 600 }}>{editingAppId !== null ? `Edit App: ${appForm.name || appForm.slug}` : 'Register Web App'}</div>
                  {editingAppId !== null && (
                    <button type="button" className="icon-btn" onClick={resetAppForm}>Cancel Edit</button>
                  )}
                </div>
                <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
                  <button
                    type="button"
                    className={`icon-btn ${!appForm.isExternal ? 'active' : ''}`}
                    onClick={() => setAppForm({ ...appForm, isExternal: false })}
                  >
                    Local Managed Process
                  </button>
                  <button
                    type="button"
                    className={`icon-btn ${appForm.isExternal ? 'active' : ''}`}
                    onClick={() => setAppForm({ ...appForm, isExternal: true })}
                  >
                    Remote / External LAN URL
                  </button>
                </div>
                {appForm.isExternal ? (
                  <div className="grid-2">
                    <div className="field">
                      <label>Display Name</label>
                      <input value={appForm.name} onChange={(e) => setAppForm({ ...appForm, name: e.target.value })} placeholder="My Remote App" required />
                    </div>
                    <div className="field">
                      <label>Remote URL</label>
                      <input value={appForm.externalUrl} onChange={(e) => setAppForm({ ...appForm, externalUrl: e.target.value })} placeholder="http://my-server.local:8080" required />
                    </div>
                    <div className="field">
                      <label>Default Agent Provider (optional)</label>
                      <select value={appForm.defaultAgentId} onChange={(e) => setAppForm({ ...appForm, defaultAgentId: e.target.value })}>
                        <option value="">Hub Default</option>
                        {agents.map((a) => <option key={a.id} value={a.id}>{a.name} ({a.slug})</option>)}
                      </select>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="grid-2">
                      <div className="field">
                        <label>Working Directory (cwd)</label>
                        <div style={{ display: 'flex', gap: 6 }}>
                          <input value={appForm.cwd} onChange={(e) => setAppForm({ ...appForm, cwd: e.target.value })} placeholder="/path/to/my-app" required />
                          <button type="button" className="icon-btn" onClick={inspectDir} title="Check for knoblochi.json"><FolderSearch size={15} /></button>
                        </div>
                      </div>
                      <div className="field">
                        <label>Display Name</label>
                        <input value={appForm.name} onChange={(e) => setAppForm({ ...appForm, name: e.target.value })} placeholder="My Web App" required />
                      </div>
                      <div className="field">
                        <label>Command</label>
                        <input value={appForm.command} onChange={(e) => setAppForm({ ...appForm, command: e.target.value })} placeholder="python / node / npm" required />
                      </div>
                      <div className="field">
                        <label>Arguments (space-separated)</label>
                        <input value={appForm.args} onChange={(e) => setAppForm({ ...appForm, args: e.target.value })} placeholder="server.py" />
                      </div>
                      <div className="field">
                        <label>Local Port (app binds to 127.0.0.1)</label>
                        <input type="number" value={appForm.internalPort} onChange={(e) => setAppForm({ ...appForm, internalPort: e.target.value })} required />
                      </div>
                      <div className="field">
                        <label>Startup Mode</label>
                        <select value={appForm.startupMode} onChange={(e) => setAppForm({ ...appForm, startupMode: e.target.value as 'on-demand' | 'auto' | 'manual' })}>
                          <option value="on-demand">On-Demand (wake on tab click, sleep when idle)</option>
                          <option value="auto">Auto-Start with Hub</option>
                          <option value="manual">Manual Only</option>
                        </select>
                      </div>
                      <div className="field">
                        <label>Default Agent Provider</label>
                        <select value={appForm.defaultAgentId} onChange={(e) => setAppForm({ ...appForm, defaultAgentId: e.target.value })}>
                          <option value="">Hub Default</option>
                          {agents.map((a) => <option key={a.id} value={a.id}>{a.name} ({a.slug})</option>)}
                        </select>
                      </div>
                      <div className="field">
                        <label>Idle Sleep Timeout (minutes, 0 = never)</label>
                        <input type="number" value={appForm.idleTimeoutMin} onChange={(e) => setAppForm({ ...appForm, idleTimeoutMin: e.target.value })} />
                      </div>
                    </div>
                    <div className="field">
                      <label>Extra Environment Variables (optional, KEY=VALUE per line)</label>
                      <textarea rows={2} value={appForm.envText} onChange={(e) => setAppForm({ ...appForm, envText: e.target.value })} placeholder="PYTHONUNBUFFERED=1" />
                    </div>
                  </>
                )}
                <div style={{ display: 'flex', gap: 8 }}>
                  <button type="submit" className="icon-btn primary">
                    {editingAppId !== null ? <><Pencil size={14} /> Save Changes</> : <><Plus size={15} /> Register App</>}
                  </button>
                  {editingAppId !== null && (
                    <button type="button" className="icon-btn" onClick={resetAppForm}>Cancel</button>
                  )}
                </div>
              </form>

              {apps.map((a) => (
                <div className="card" key={a.id}>
                  <div className="card-row">
                    <div>
                      <div style={{ fontWeight: 600, display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span className={`dot ${a.runtime.status}`} />
                        {a.name} <span className="muted">({a.slug})</span>
                      </div>
                      <div className="muted" style={{ marginTop: 3 }}>
                        {a.isExternal
                          ? <>remote <code>{a.externalUrl}</code> → proxy :{a.proxyPort}</>
                          : <><code>{a.command} {(a.args ?? []).join(' ')}</code> · local :{a.internalPort} → proxy :{a.proxyPort} · {a.startupMode}</>}
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button className="icon-btn" onClick={() => startEditApp(a)} title="Edit App"><Pencil size={14} /></button>
                      {!a.isExternal && (
                        <>
                          <button className="icon-btn" onClick={() => api(`/api/apps/${a.id}/start`, { method: 'POST' }).then(onRefreshApps)} title="Start"><Play size={14} /></button>
                          <button className="icon-btn" onClick={() => api(`/api/apps/${a.id}/restart`, { method: 'POST' }).then(onRefreshApps)} title="Restart"><RotateCw size={14} /></button>
                          <button className="icon-btn" onClick={() => api(`/api/apps/${a.id}/stop`, { method: 'POST' }).then(onRefreshApps)} title="Stop"><Square size={14} /></button>
                        </>
                      )}
                      <button className="icon-btn danger" onClick={() => api(`/api/apps/${a.id}`, { method: 'DELETE' }).then(onRefreshApps)} title="Delete"><Trash2 size={14} /></button>
                    </div>
                  </div>
                  <div className="card-row" style={{ marginTop: 10, paddingTop: 10, borderTop: '1px solid var(--border)' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                      <span className="muted">Member Access:</span>
                      {users.filter((u) => u.role !== 'admin').map((u) => (
                        <label key={u.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 13, cursor: 'pointer' }}>
                          <input
                            type="checkbox"
                            checked={(a.allowedUserIds ?? []).includes(u.id)}
                            onChange={() => void toggleUserAccess(a, u.id)}
                          />
                          {u.displayName}
                        </label>
                      ))}
                      {users.filter((u) => u.role !== 'admin').length === 0 && <span className="muted">No member accounts yet</span>}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span className="muted">Agent:</span>
                      <select
                        value={a.defaultAgentId ?? ''}
                        onChange={(e) => void updateAppAgent(a, e.target.value)}
                        style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 6, padding: '3px 8px', fontSize: 12.5 }}
                      >
                        <option value="">Hub Default</option>
                        {agents.map((ag) => <option key={ag.id} value={ag.id}>{ag.name}</option>)}
                      </select>
                    </div>
                  </div>
                </div>
              ))}
            </>
          )}

          {tab === 'agents' && isAdmin && (
            <>
              <form className="card" onSubmit={saveAgent} style={editingAgentId !== null ? { borderColor: 'var(--accent)' } : undefined}>
                <div className="card-row" style={{ marginBottom: 10 }}>
                  <div style={{ fontWeight: 600 }}>{editingAgentId !== null ? `Edit Agent Provider: ${agentForm.name}` : 'Add Agent Provider'}</div>
                  {editingAgentId !== null && (
                    <button type="button" className="icon-btn" onClick={resetAgentForm}>Cancel Edit</button>
                  )}
                </div>
                <div className="grid-2">
                  <div className="field">
                    <label>Slug</label>
                    <input value={agentForm.slug} onChange={(e) => setAgentForm({ ...agentForm, slug: e.target.value })} placeholder="local-llm" disabled={editingAgentId !== null} required />
                  </div>
                  <div className="field"><label>Display Name</label><input value={agentForm.name} onChange={(e) => setAgentForm({ ...agentForm, name: e.target.value })} placeholder="Local LLM (Ollama / vLLM / Hermes)" required /></div>
                  <div className="field">
                    <label>Type</label>
                    <select value={agentForm.type} onChange={(e) => setAgentForm({ ...agentForm, type: e.target.value as 'hermes' | 'openai-compat' | 'antigravity' | 'http-webhook' })}>
                      <option value="openai-compat">OpenAI-Compatible (Ollama / vLLM / Cloud)</option>
                      <option value="hermes">Hermes (OpenAI-compatible)</option>
                      <option value="antigravity">Antigravity (auto-detects agy CLI or HTTP)</option>
                      <option value="http-webhook">Custom HTTP Webhook</option>
                    </select>
                  </div>
                  <div className="field">
                    <label>{agentForm.type === 'antigravity' ? 'agy CLI Path or HTTP URL (leave blank to auto-detect)' : 'Base URL'}</label>
                    <input value={agentForm.baseUrl} onChange={(e) => setAgentForm({ ...agentForm, baseUrl: e.target.value })} placeholder={agentForm.type === 'antigravity' ? 'Auto-detect agy CLI' : 'http://127.0.0.1:11434/v1'} required={agentForm.type !== 'antigravity'} />
                  </div>
                  <div className="field"><label>Model</label><input value={agentForm.model} onChange={(e) => setAgentForm({ ...agentForm, model: e.target.value })} placeholder="e.g. llama3.2, gpt-4o-mini" /></div>
                  <div className="field"><label>API Key / Token (optional)</label><input type="password" value={agentForm.apiKey} onChange={(e) => setAgentForm({ ...agentForm, apiKey: e.target.value })} placeholder={editingAgentId !== null ? '(unchanged if blank)' : ''} /></div>
                </div>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13, marginBottom: 12, cursor: 'pointer' }}>
                  <input type="checkbox" checked={agentForm.isDefault} onChange={(e) => setAgentForm({ ...agentForm, isDefault: e.target.checked })} />
                  Set as Hub Default Agent
                </label>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button type="submit" className="icon-btn primary">
                    {editingAgentId !== null ? <><Pencil size={14} /> Save Changes</> : <><Plus size={15} /> Add Provider</>}
                  </button>
                  {editingAgentId !== null && (
                    <button type="button" className="icon-btn" onClick={resetAgentForm}>Cancel</button>
                  )}
                </div>
              </form>

              {agents.map((p) => (
                <div className="card card-row" key={p.id}>
                  <div>
                    <div style={{ fontWeight: 600 }}>{p.name} <span className="muted">({p.slug} · {p.type})</span> {p.isDefault && <span className="badge">Default</span>}</div>
                    <div className="muted">{p.baseUrl || '(auto-detect)'} · model: {p.model || '(default)'}</div>
                  </div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button className="icon-btn" onClick={() => startEditAgent(p)} title="Edit Provider"><Pencil size={14} /></button>
                    <button className="icon-btn" onClick={() => void testAgent(p.id)}><CheckCircle2 size={14} /> Test</button>
                    <button className="icon-btn danger" onClick={() => api(`/api/agents/${p.id}`, { method: 'DELETE' }).then(loadData)}><Trash2 size={14} /></button>
                  </div>
                </div>
              ))}
            </>
          )}

          {tab === 'tasks' && isAdmin && (
            <>
              <form className="card" onSubmit={saveTask} style={editingTaskId !== null ? { borderColor: 'var(--accent)' } : undefined}>
                <div className="card-row" style={{ marginBottom: 10 }}>
                  <div style={{ fontWeight: 600 }}>{editingTaskId !== null ? `Edit Task: ${taskForm.name}` : 'Schedule Background Task (Works While App Sleeps)'}</div>
                  {editingTaskId !== null && (
                    <button type="button" className="icon-btn" onClick={resetTaskForm}>Cancel Edit</button>
                  )}
                </div>
                <div className="grid-2">
                  <div className="field"><label>Task Name</label><input value={taskForm.name} onChange={(e) => setTaskForm({ ...taskForm, name: e.target.value })} placeholder="Daily digest scan" required /></div>
                  <div className="field">
                    <label>Target App</label>
                    <select value={taskForm.appId} onChange={(e) => setTaskForm({ ...taskForm, appId: e.target.value })} disabled={editingTaskId !== null} required>
                      <option value="">Select app...</option>
                      {apps.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                    </select>
                  </div>
                  <div className="field">
                    <label>Agent Provider</label>
                    <select value={taskForm.agentProviderId} onChange={(e) => setTaskForm({ ...taskForm, agentProviderId: e.target.value })}>
                      <option value="">App Default</option>
                      {agents.map((ag) => <option key={ag.id} value={ag.id}>{ag.name}</option>)}
                    </select>
                  </div>
                  <div className="field"><label>Cron Schedule (5-field)</label><input value={taskForm.cronExpr} onChange={(e) => setTaskForm({ ...taskForm, cronExpr: e.target.value })} placeholder="0 7 * * *" required /></div>
                </div>
                <div className="field">
                  <label>Agent Prompt</label>
                  <textarea rows={2} value={taskForm.prompt} onChange={(e) => setTaskForm({ ...taskForm, prompt: e.target.value })} placeholder="Check for new updates and summarize key items..." required />
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button type="submit" className="icon-btn primary">
                    {editingTaskId !== null ? <><Pencil size={14} /> Save Task</> : <><Plus size={15} /> Create Scheduled Task</>}
                  </button>
                  {editingTaskId !== null && (
                    <button type="button" className="icon-btn" onClick={resetTaskForm}>Cancel</button>
                  )}
                </div>
              </form>

              {tasks.map((t) => (
                <div className="card card-row" key={t.id}>
                  <div>
                    <div style={{ fontWeight: 600 }}>{t.name} <span className="muted">({t.cronExpr})</span></div>
                    <div className="muted">Last run: {t.lastRunAt || 'never'} · Status: {t.lastStatus || 'pending'} {t.lastError ? `(${t.lastError})` : ''}</div>
                  </div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button className="icon-btn" onClick={() => startEditTask(t)} title="Edit Task"><Pencil size={14} /></button>
                    <button className="icon-btn" onClick={() => void runTaskNow(t.id)}><Play size={14} /> Run Now</button>
                    <button className="icon-btn danger" onClick={() => api(`/api/tasks/${t.id}`, { method: 'DELETE' }).then(loadData)}><Trash2 size={14} /></button>
                  </div>
                </div>
              ))}

              <div style={{ fontWeight: 600, margin: '16px 0 8px' }}>Held Inbox Items ({inbox.length})</div>
              {inbox.length === 0 && <div className="muted">No held background results yet.</div>}
              {inbox.map((item) => (
                <div className="card" key={item.id}>
                  <div className="card-row">
                    <strong>{item.summary}</strong>
                    <span className="muted">{item.status} · {item.source} · {item.createdAt}</span>
                  </div>
                </div>
              ))}
            </>
          )}

          {tab === 'users' && isAdmin && (
            <>
              <form className="card" onSubmit={createUser}>
                <div style={{ fontWeight: 600, marginBottom: 10 }}>Add Household / Team Member</div>
                <div className="grid-2">
                  <div className="field"><label>Username</label><input value={userForm.username} onChange={(e) => setUserForm({ ...userForm, username: e.target.value })} placeholder="alex" required /></div>
                  <div className="field"><label>Display Name</label><input value={userForm.displayName} onChange={(e) => setUserForm({ ...userForm, displayName: e.target.value })} placeholder="Alex" required /></div>
                  <div className="field"><label>Password</label><input type="password" value={userForm.password} onChange={(e) => setUserForm({ ...userForm, password: e.target.value })} required /></div>
                  <div className="field">
                    <label>Role</label>
                    <select value={userForm.role} onChange={(e) => setUserForm({ ...userForm, role: e.target.value as 'admin' | 'member' })}>
                      <option value="member">Member (Tabbed Dashboard Only)</option>
                      <option value="admin">Admin (Full Control)</option>
                    </select>
                  </div>
                </div>
                <button type="submit" className="icon-btn primary"><Plus size={15} /> Create User</button>
              </form>

              {users.map((u) => (
                <div className="card card-row" key={u.id}>
                  <div><strong>{u.displayName}</strong> <span className="muted">@{u.username} · {u.role}</span></div>
                  <button className="icon-btn danger" onClick={() => api(`/api/users/${u.id}`, { method: 'DELETE' }).then(loadData)}><Trash2 size={14} /></button>
                </div>
              ))}
            </>
          )}

          {tab === 'notifications' && (
            <>
              <form className="card" onSubmit={createChannel}>
                <div style={{ fontWeight: 600, marginBottom: 10 }}>Add Notification Channel</div>
                <div className="grid-2">
                  <div className="field">
                    <label>Channel Type</label>
                    <select value={chanForm.type} onChange={(e) => setChanForm({ ...chanForm, type: e.target.value as NotificationChannel['type'] })}>
                      <option value="discord">Discord Webhook</option>
                      <option value="slack">Slack Webhook</option>
                      <option value="ntfy">ntfy Topic URL</option>
                      <option value="webhook">Generic / Signal-CLI Webhook</option>
                      <option value="email">Email (SMTP)</option>
                    </select>
                  </div>
                  <div className="field"><label>Label</label><input value={chanForm.name} onChange={(e) => setChanForm({ ...chanForm, name: e.target.value })} placeholder="My Discord" required /></div>
                  <div className="field"><label>Webhook URL or Email</label><input value={chanForm.target} onChange={(e) => setChanForm({ ...chanForm, target: e.target.value })} placeholder="https://discord.com/api/webhooks/..." required /></div>
                  <div className="field">
                    <label>Minimum Urgency</label>
                    <select value={chanForm.minUrgency} onChange={(e) => setChanForm({ ...chanForm, minUrgency: e.target.value as 'low' | 'normal' | 'high' })}>
                      <option value="low">All (Low+)</option>
                      <option value="normal">Normal & High</option>
                      <option value="high">High Only</option>
                    </select>
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button type="submit" className="icon-btn primary"><Plus size={15} /> Add Channel</button>
                  <button type="button" className="icon-btn" onClick={() => api('/api/notifications/test', { method: 'POST' }).then(() => setMsg('Test notification dispatched!'))}>Send Test Notification</button>
                </div>
              </form>

              {channels.map((c) => (
                <div className="card card-row" key={c.id}>
                  <div><strong>{c.name}</strong> <span className="muted">({c.type} · min: {c.minUrgency})</span></div>
                  <button className="icon-btn danger" onClick={() => api(`/api/notifications/channels/${c.id}`, { method: 'DELETE' }).then(loadData)}><Trash2 size={14} /></button>
                </div>
              ))}
            </>
          )}

          {tab === 'mcp' && isAdmin && (
            <>
              <div className="card">
                <div className="card-row" style={{ marginBottom: 8 }}>
                  <strong>MCP Server Configuration (Antigravity / Hermes / Cursor)</strong>
                  <button className="icon-btn" onClick={() => { void navigator.clipboard.writeText(mcpSnippet); setMsg('Copied MCP JSON!'); }}>
                    <Copy size={14} /> Copy JSON
                  </button>
                </div>
                <div className="code-block">{mcpSnippet}</div>
              </div>
              <div className="card">
                <div style={{ fontWeight: 600, marginBottom: 6 }}>Knoblochi App Specification</div>
                <p className="muted" style={{ marginTop: 0 }}>
                  Point any AI coding agent to <code>/_hub/spec.md</code> (or let it call the <code>knoblochi_get_app_spec</code> MCP tool) when creating new Knoblochi-native apps.
                </p>
                <a href="/_hub/spec.md" target="_blank" rel="noreferrer" className="icon-btn primary" style={{ textDecoration: 'none', width: 'fit-content' }}>
                  Open KNOBLOCHI_APP_SPEC.md
                </a>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
