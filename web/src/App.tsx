import React, { useEffect, useRef, useState } from 'react';
import {
  Bell,
  ExternalLink,
  LogOut,
  Play,
  RotateCw,
  Settings,
  Square,
  Terminal,
  X,
} from 'lucide-react';
import { api, type AppItem, type LogEntry, type NotificationItem, type User } from './api';
import { AdminModal } from './AdminModal';
import { KnoblochiLogo } from './KnoblochiLogo';

export default function App() {
  const [authChecked, setAuthChecked] = useState(false);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [user, setUser] = useState<User | null>(null);

  // Login / Setup form
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);

  // Dashboard state
  const [apps, setApps] = useState<AppItem[]>([]);
  const [activeAppId, setActiveAppId] = useState<number | null>(null);
  const [iframeKey, setIframeKey] = useState(0);
  const [showAdmin, setShowAdmin] = useState(false);
  const [adminInitialTab, setAdminInitialTab] = useState<'apps' | 'notifications' | undefined>(undefined);
  const [showLogs, setShowLogs] = useState(false);
  const [logAppId, setLogAppId] = useState<number | null>(null);
  const [logsByApp, setLogsByApp] = useState<Record<number, LogEntry[]>>({});
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [showBell, setShowBell] = useState(false);

  const logEndRef = useRef<HTMLDivElement | null>(null);

  const checkAuth = async () => {
    const st = await api<{ needsSetup: boolean; authenticated: boolean; user: User | null }>('/api/auth/status');
    setNeedsSetup(st.needsSetup);
    setUser(st.user);
    setAuthChecked(true);
  };

  const loadApps = async () => {
    const data = await api<{ apps: AppItem[] }>('/api/apps');
    setApps(data.apps);
    setActiveAppId((cur) => (cur && data.apps.some((a) => a.id === cur) ? cur : null));
    setLogAppId((cur) => cur ?? data.apps[0]?.id ?? null);
  };

  const loadNotifications = async () => {
    const data = await api<{ notifications: NotificationItem[] }>('/api/notifications');
    setNotifications(data.notifications);
  };

  useEffect(() => {
    void checkAuth();
  }, []);

  useEffect(() => {
    if (!user) return;
    void loadApps();
    void loadNotifications();

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${window.location.host}/ws`);

    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data) as
          | { type: 'status'; runtime: AppItem['runtime'] }
          | { type: 'log'; appId: number; entry: LogEntry };
        if (msg.type === 'status') {
          setApps((prev) =>
            prev.map((a) => (a.id === msg.runtime.appId ? { ...a, runtime: msg.runtime } : a))
          );
        } else if (msg.type === 'log') {
          setLogsByApp((prev) => {
            const list = prev[msg.appId] ? [...prev[msg.appId], msg.entry] : [msg.entry];
            if (list.length > 1000) list.shift();
            return { ...prev, [msg.appId]: list };
          });
        }
      } catch {
        // ignore
      }
    };

    const poll = setInterval(() => {
      void loadNotifications();
    }, 30_000);

    return () => {
      clearInterval(poll);
      ws.close();
    };
  }, [user?.id]);

  // Load initial log backlog when switching log tab
  useEffect(() => {
    if (!showLogs || !logAppId || user?.role !== 'admin') return;
    void api<{ logs: LogEntry[] }>(`/api/apps/${logAppId}/logs?lines=250`).then((res) => {
      setLogsByApp((prev) => ({ ...prev, [logAppId]: res.logs }));
    });
  }, [showLogs, logAppId, user?.role]);

  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: 'auto' });
  }, [logsByApp, logAppId, showLogs]);

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    try {
      const endpoint = needsSetup ? '/api/auth/setup' : '/api/auth/login';
      const body = needsSetup ? { username, displayName: displayName || username, password } : { username, password };
      const res = await api<{ user: User }>(endpoint, { method: 'POST', body: JSON.stringify(body) });
      setNeedsSetup(false);
      setUser(res.user);
      setPassword('');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : String(err));
    }
  };

  const logout = async () => {
    await api('/api/auth/logout', { method: 'POST' });
    setUser(null);
    setApps([]);
    setActiveAppId(null);
  };

  if (!authChecked) {
    return <div className="auth-screen"><div className="muted">Loading Knoblochi...</div></div>;
  }

  if (!user) {
    return (
      <div className="auth-screen">
        <form className="auth-card" onSubmit={handleAuthSubmit}>
          <h1><KnoblochiLogo size={32} /> Knoblochi</h1>
          <p>
            {needsSetup
              ? 'First-time setup: create your Admin account to start managing apps.'
              : 'Sign in to open your personal workspace.'}
          </p>
          {authError && <div className="error-banner">{authError}</div>}
          <div className="field">
            <label>Username</label>
            <input value={username} onChange={(e) => setUsername(e.target.value)} autoFocus required />
          </div>
          {needsSetup && (
            <div className="field">
              <label>Display Name</label>
              <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder="e.g. Alex" />
            </div>
          )}
          <div className="field">
            <label>Password</label>
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required />
          </div>
          <button type="submit" className="icon-btn primary" style={{ width: '100%', height: 38 }}>
            {needsSetup ? 'Create Admin Account' : 'Sign In'}
          </button>
        </form>
      </div>
    );
  }

  const isAdmin = user.role === 'admin';
  const activeApp = apps.find((a) => a.id === activeAppId) ?? null;
  const activeAppUrl = activeApp
    ? `${window.location.protocol}//${window.location.hostname}:${activeApp.proxyPort}/`
    : null;
  const unreadNotifs = notifications.filter((n) => !n.read_at).length;

  return (
    <div className="app-shell">
      <header className="topbar">
        <button
          className="brand"
          onClick={() => setActiveAppId(null)}
          style={{ background: 'transparent', borderTop: 'none', borderBottom: 'none', borderLeft: 'none', cursor: 'pointer' }}
          title="Return to Home"
        >
          <KnoblochiLogo size={24} />
          <span>Knoblochi</span>
        </button>

        <nav className="tabs-scroll" aria-label="Managed Apps">
          {apps.map((app) => (
            <button
              key={app.id}
              className={`app-tab ${app.id === activeAppId ? 'active' : ''}`}
              onClick={() => {
                setActiveAppId(app.id);
                if (isAdmin) setLogAppId(app.id);
              }}
            >
              <span className={`dot ${app.runtime.status}`} />
              <span>{app.name}</span>
              {app.pendingInboxCount > 0 && <span className="badge">{app.pendingInboxCount}</span>}
            </button>
          ))}
        </nav>

        <div className="topbar-actions">
          <button
            className={`icon-btn ${showBell ? 'active' : ''}`}
            onClick={() => {
              setShowBell((v) => !v);
              if (!showBell && unreadNotifs > 0) {
                void api('/api/notifications/read', { method: 'POST' }).then(loadNotifications);
              }
            }}
            title="Notifications"
          >
            <Bell size={15} />
            {unreadNotifs > 0 && <span className="badge">{unreadNotifs}</span>}
          </button>

          {isAdmin && (
            <button
              className={`icon-btn ${showLogs ? 'active' : ''}`}
              onClick={() => setShowLogs((v) => !v)}
              title="Unified Terminal & Logs"
            >
              <Terminal size={15} />
              <span>Logs</span>
            </button>
          )}

          <button
            className="icon-btn"
            onClick={() => {
              setAdminInitialTab(isAdmin ? 'apps' : 'notifications');
              setShowAdmin(true);
            }}
            title={isAdmin ? 'Control Center' : 'Notification Settings'}
          >
            <Settings size={15} />
            <span>{isAdmin ? 'Manage' : user.displayName}</span>
          </button>

          <button className="icon-btn" onClick={logout} title={`Sign out (${user.displayName})`}>
            <LogOut size={15} />
          </button>
        </div>
      </header>

      {showBell && (
        <div className="popover">
          <div className="modal-header" style={{ padding: '10px 14px' }}>
            <strong style={{ fontSize: 13.5 }}>Notifications</strong>
            <div style={{ display: 'flex', gap: 6 }}>
              <button
                className="icon-btn"
                style={{ height: 26, fontSize: 11.5 }}
                onClick={() => {
                  setShowBell(false);
                  setAdminInitialTab('notifications');
                  setShowAdmin(true);
                }}
              >
                Channels
              </button>
              <button className="icon-btn" style={{ height: 26 }} onClick={() => setShowBell(false)}><X size={13} /></button>
            </div>
          </div>
          <div style={{ overflowY: 'auto', padding: 10 }}>
            {notifications.length === 0 && <div className="muted" style={{ padding: 12, textAlign: 'center' }}>All caught up!</div>}
            {notifications.map((n) => (
              <div className="card" key={n.id} style={{ padding: 10, marginBottom: 8 }}>
                <div style={{ fontWeight: 600, fontSize: 13 }}>{n.title}</div>
                <div className="muted" style={{ marginTop: 3 }}>{n.body}</div>
                <div className="muted" style={{ fontSize: 11, marginTop: 5 }}>{n.created_at}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      <main className="workspace">
        {activeApp && activeAppUrl ? (
          <>
            <div className="app-toolbar">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span className={`dot ${activeApp.runtime.status}`} />
                <strong style={{ color: 'var(--text)' }}>{activeApp.name}</strong>
                <span>· {activeApp.isExternal ? 'remote' : activeApp.runtime.status}</span>
                {isAdmin && (
                  <span>
                    · {activeApp.isExternal ? `${activeApp.externalUrl} → :${activeApp.proxyPort}` : `:${activeApp.internalPort} → :${activeApp.proxyPort}`}
                  </span>
                )}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                {isAdmin && !activeApp.isExternal && (
                  <>
                    {activeApp.runtime.status !== 'running' ? (
                      <button
                        className="icon-btn"
                        style={{ height: 24, fontSize: 11.5 }}
                        onClick={() => void api(`/api/apps/${activeApp.id}/start`, { method: 'POST' }).then(() => { void loadApps(); setIframeKey((k) => k + 1); })}
                      >
                        <Play size={12} /> Start
                      </button>
                    ) : (
                      <>
                        <button
                          className="icon-btn"
                          style={{ height: 24, fontSize: 11.5 }}
                          onClick={() => void api(`/api/apps/${activeApp.id}/restart`, { method: 'POST' }).then(() => { void loadApps(); setIframeKey((k) => k + 1); })}
                        >
                          <RotateCw size={12} /> Restart
                        </button>
                        <button
                          className="icon-btn"
                          style={{ height: 24, fontSize: 11.5 }}
                          onClick={() => void api(`/api/apps/${activeApp.id}/stop`, { method: 'POST' }).then(loadApps)}
                        >
                          <Square size={12} /> Stop
                        </button>
                      </>
                    )}
                  </>
                )}
                <button className="icon-btn" style={{ height: 24, fontSize: 11.5 }} onClick={() => setIframeKey((k) => k + 1)} title="Reload Tab">
                  <RotateCw size={12} />
                </button>
                <a className="icon-btn" style={{ height: 24, fontSize: 11.5, textDecoration: 'none' }} href={activeAppUrl} target="_blank" rel="noreferrer" title="Open in New Tab">
                  <ExternalLink size={12} />
                </a>
              </div>
            </div>
            <div className="iframe-wrap">
              <iframe key={`${activeApp.id}-${iframeKey}`} className="app-iframe" src={activeAppUrl} title={activeApp.name} />
            </div>
          </>
        ) : (
          <div className="empty-state">
            <div className="empty-card" style={{ maxWidth: 680, width: '100%' }}>
              <h2>Welcome back, {user.displayName}</h2>
              {apps.length > 0 ? (
                <>
                  <p>Select a tab above or choose an app below to open it. On-demand apps stay asleep until selected.</p>
                  <div className="grid-2" style={{ textAlign: 'left', marginTop: 14 }}>
                    {apps.map((app) => (
                      <button
                        key={app.id}
                        className="card"
                        onClick={() => {
                          setActiveAppId(app.id);
                          if (isAdmin) setLogAppId(app.id);
                        }}
                        style={{
                          marginBottom: 0,
                          cursor: 'pointer',
                          textAlign: 'left',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 6,
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                          <span style={{ fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                            <span className={`dot ${app.runtime.status}`} />
                            {app.name}
                          </span>
                          {app.pendingInboxCount > 0 && <span className="badge">{app.pendingInboxCount}</span>}
                        </div>
                        <span className="muted">
                          {app.isExternal ? 'Remote web app' : `${app.runtime.status} · ${app.startupMode}`}
                        </span>
                      </button>
                    ))}
                  </div>
                </>
              ) : (
                <>
                  <p>
                    {isAdmin
                      ? 'No web apps are registered yet. Open Manage to add local or remote web apps, configure AI agent providers, or create user accounts.'
                      : 'No apps have been assigned to your account yet. Ask your administrator to grant access.'}
                  </p>
                  {isAdmin && (
                    <button className="icon-btn primary" onClick={() => { setAdminInitialTab('apps'); setShowAdmin(true); }}>
                      <Settings size={15} /> Open Control Center
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        )}
      </main>

      {isAdmin && showLogs && (
        <section className="log-drawer">
          <div className="log-header">
            <div className="log-tabs">
              {apps.map((a) => (
                <button
                  key={a.id}
                  className={`icon-btn ${logAppId === a.id ? 'active' : ''}`}
                  style={{ height: 26, fontSize: 12 }}
                  onClick={() => setLogAppId(a.id)}
                >
                  <span className={`dot ${a.runtime.status}`} />
                  {a.name}
                </button>
              ))}
            </div>
            <button className="icon-btn" style={{ height: 26 }} onClick={() => setShowLogs(false)}><X size={14} /></button>
          </div>
          <div className="log-body">
            {(logAppId ? logsByApp[logAppId] ?? [] : []).map((l, idx) => (
              <div key={idx} className={`log-line ${l.stream}`}>
                <span className="ts">{l.ts.slice(11, 19)}</span>
                <span>{l.text}</span>
              </div>
            ))}
            {(!logAppId || (logsByApp[logAppId]?.length ?? 0) === 0) && (
              <div className="muted">No log output yet for this app.</div>
            )}
            <div ref={logEndRef} />
          </div>
        </section>
      )}

      {showAdmin && (
        <AdminModal
          onClose={() => setShowAdmin(false)}
          apps={apps}
          onRefreshApps={() => void loadApps()}
          isAdmin={isAdmin}
          initialTab={adminInitialTab}
        />
      )}
    </div>
  );
}
