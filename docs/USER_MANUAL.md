# Knoblochi User Manual

Welcome to **Knoblochi** — a local-first web app framework, multi-user LAN portal, process supervisor, multi-agent gateway, and MCP server designed for agentic ("vibe-coded") web applications.

---

## Table of Contents

1. [Requirements & Installation](#1-requirements--installation)
2. [Configuration & Network Access](#2-configuration--network-access)
3. [First-Run Setup & Multi-User Access](#3-first-run-setup--multi-user-access)
4. [Managing Local Web Apps](#4-managing-local-web-apps)
5. [Adding Remote / External LAN Web Apps](#5-adding-remote--external-lan-web-apps)
6. [Unified Terminal & Live Logs Drawer](#6-unified-terminal--live-logs-drawer)
7. [Multi-Agent Gateway](#7-multi-agent-gateway)
8. [Sleeping-App Scheduler & Result Inbox](#8-sleeping-app-scheduler--result-inbox)
9. [Unified Notification Hub](#9-unified-notification-hub)
10. [MCP Server Integration (Antigravity, Claude Code, Cursor, etc.)](#10-mcp-server-integration)
11. [Building Knoblochi-Native Apps](#11-building-knoblochi-native-apps)
12. [Security & Troubleshooting](#12-security--troubleshooting)

---

## 1. Requirements & Installation

### Prerequisites
- **Node.js 22.13+ or 24+** (uses Node's built-in `node:sqlite` — no C++ compiler or native addons required).
- **OS:** Windows, macOS, or Linux.

### Install & Build
```bash
git clone <your-repo-url> knoblochi
cd knoblochi
npm install
npm --prefix web install
npm run build
```

### Starting Knoblochi
- **Cross-platform:** `npm start`
- **Windows shortcut:** Double-click `Start Knoblochi.bat`
- **Development mode (auto-reload):**
  - Terminal 1: `npm run dev`
  - Terminal 2: `npm run dev:web`

On startup, Knoblochi prints your local, mDNS, and LAN URLs:
```text
🐫 Knoblochi Hub is running!
   Local:   http://localhost:8080
   mDNS:    http://dashboard.local:8080
   LAN:     http://<your-lan-ip>:8080
   Data:    ./data
```

---

## 2. Configuration & Network Access

Knoblochi works with zero configuration out of the box. To customize ports, mDNS, or storage paths, copy `knoblochi.config.example.json` to `knoblochi.config.json`:

```json
{
  "port": 8080,
  "host": "0.0.0.0",
  "mdnsEnabled": true,
  "mdnsName": "dashboard",
  "proxyPortStart": 9100,
  "proxyPortEnd": 9199,
  "dataDir": "./data"
}
```

### Environment Variable Overrides
| Variable | Default | Description |
|---|---|---|
| `KNOBLOCHI_CONFIG` | `./knoblochi.config.json` | Custom path to config JSON |
| `KNOBLOCHI_PORT` | `8080` | Main portal HTTP/WS port |
| `KNOBLOCHI_HOST` | `0.0.0.0` | Network interface to bind |
| `KNOBLOCHI_MDNS` | `true` | Enable/disable mDNS (`<mdnsName>.local`) broadcast |
| `KNOBLOCHI_MDNS_NAME` | `dashboard` | mDNS hostname prefix |
| `KNOBLOCHI_PROXY_PORT_START` | `9100` | Start of per-app proxy port pool |
| `KNOBLOCHI_PROXY_PORT_END` | `9199` | End of per-app proxy port pool |
| `KNOBLOCHI_DATA_DIR` | `./data` | Directory where `knoblochi.db` is stored |

### Accessing from Phones, Tablets & Other Computers
- **mDNS:** Visit `http://dashboard.local:8080` (works natively on macOS, iOS, and modern Windows; some Android devices or routers may require using the host's LAN IP or Tailscale hostname).
- **LAN IP / Tailscale:** Visit `http://<lan-ip>:8080` or `http://<tailscale-host>:8080`.
- **Firewall:** Allow inbound TCP on the main port (`8080`) and your proxy port range (`9100–9199`) on your private/LAN firewall profile.

---

## 3. First-Run Setup & Multi-User Access

1. Open `http://localhost:8080` in your browser.
2. On first launch (when no users exist), Knoblochi shows the **First-Time Setup** form to create your **Admin** account.
3. Click **Manage → Users** to create additional accounts for household or team members:
   - **Admin:** Full access to all apps, startup configuration, embedded terminal logs, agent providers, scheduled tasks, users, and MCP settings.
   - **Member:** Sees a clean, distraction-free tabbed workspace with *only* the apps granted to them, plus their own notification bell and notification channel settings.
4. Under **Manage → Apps**, use the **Member Access** checkboxes on any app card to grant or revoke visibility per user.

### Landing Page Behavior
When you load or refresh Knoblochi, it opens on a **Home landing page** displaying your accessible apps and their current status without automatically waking any `on-demand` apps. Click any tab in the top bar—or any card on the landing page—to open that app. Click the **Knoblochi** logo in the top-left at any time to return to Home.

---

## 4. Managing Local Web Apps

Knoblochi supervises any local web app (Python, Node.js, Vite, Flask, FastAPI, Go, Rust, Ruby, etc.) and proxies it through an authenticated per-app port.

### Registering a Local App
Open **Manage → Apps**, ensure **Local Managed Process** is selected, and fill in:
- **Working Directory (`cwd`):** Absolute path to the project folder. Click the folder-search icon to auto-load a `knoblochi.json` manifest if one exists.
- **Display Name:** Shown in the tab bar.
- **Command & Arguments:** Executable and CLI args (e.g., `python` / `server.py --no-browser`, `npm` / `run dev`, or `.venv/Scripts/python.exe` / `app.py`).
- **Local Port:** The `127.0.0.1` port your app listens on.
- **Startup Mode:**
  - `on-demand` *(recommended for occasional apps)*: Starts automatically when someone clicks the tab, shows a clean wake-up screen until the health check passes, and stops automatically after **Idle Sleep Timeout** minutes of inactivity (`0` = never sleep).
  - `auto`: Starts automatically whenever Knoblochi boots.
  - `manual`: Only starts when you click **Start** (ideal for heavy batch/background tools you want explicit control over).
- **Default Agent Provider:** The AI provider this app uses when calling Knoblochi's Gateway API.
- **Extra Environment Variables:** Optional `KEY=VALUE` lines passed to the child process.

Click the **pencil icon** on any app card at any time to edit its settings without deleting it.

### How Zero-Modification Proxying Works
Each app is assigned an authenticated proxy port (e.g., `9100`, `9101`, ...). Because browsers share session cookies across ports on the same hostname:
- Users sign in **once** on port `8080`.
- Every proxied app sees itself at `/`—so hardcoded `/api/...`, `/assets/...`, WebSockets, and SSE work with **zero code changes** to legacy apps.
- Knoblochi verifies both login and per-user app permissions before forwarding any HTTP or WebSocket request, strips restrictive `X-Frame-Options` headers so apps embed cleanly in tabs, and injects `X-Knoblochi-User`, `X-Knoblochi-Display-Name`, and `X-Knoblochi-Role` headers.
- Your local apps can bind strictly to `127.0.0.1`, keeping them completely unreachable on the LAN except through Knoblochi's login gate.

---

## 5. Adding Remote / External LAN Web Apps

You can also bring web UIs running on **other machines** (home servers, NAS dashboards, media tools, Home Assistant, etc.) into Knoblochi's single tabbed workspace:

1. Open **Manage → Apps** and click **Remote / External LAN URL**.
2. Enter a **Display Name** and the **Remote URL** (e.g., `http://my-server.local:8080`).
3. Click **Register App**.

Knoblochi assigns it an authenticated proxy port, proxies HTTP and WebSockets to the remote machine, strips restrictive iframe headers, and enforces your per-user access controls—without attempting to start or stop any local process.

---

## 6. Unified Terminal & Live Logs Drawer

Admin users can click **Logs** in the top bar to open a collapsible bottom drawer streaming live `stdout`, `stderr`, and system lifecycle events over WebSockets for every managed app (up to 2,000 buffered lines per app). Switch between apps using the tabs inside the drawer—no more taskbar full of individual terminal windows.

---

## 7. Multi-Agent Gateway

Knoblochi lets you configure multiple AI/agent backends in one place and route each app to the right one (for example: routing routine research or summaries to a free local LLM, while reserving a heavier coding/reasoning agent for complex apps).

### Configuring Providers (**Manage → Agents**)
Supported provider types:
- **OpenAI-Compatible (`openai-compat`):** Works with Ollama, vLLM, LM Studio, llama.cpp, OpenRouter, OpenAI, or any `/v1/chat/completions` endpoint (local or on another LAN machine).
- **Hermes (`hermes`):** OpenAI-compatible adapter tailored for Hermes agent endpoints.
- **Antigravity (`antigravity`):** Auto-detects the local Antigravity CLI (`agy`) on PATH or standard install locations (or uses an explicit `agy` binary path or HTTP URL).
- **Custom HTTP Webhook (`http-webhook`):** POSTs `{ model, app, user, messages, temperature }` to any custom endpoint.

Click **Test** on any provider card to verify connectivity and latency, or click the **pencil icon** to edit URLs, models, keys, or the **Hub Default** toggle.

### Calling the Gateway from an App
Every managed app automatically receives `KNOBLOCHI_HUB_URL`, `KNOBLOCHI_APP_TOKEN`, and `KNOBLOCHI_DEFAULT_AGENT` in its environment:

```http
POST $KNOBLOCHI_HUB_URL/api/gateway/chat
Authorization: Bearer $KNOBLOCHI_APP_TOKEN
Content-Type: application/json

{
  "messages": [
    { "role": "user", "content": "Summarize today's updates." }
  ]
}
```
Omit `"provider"` to use the app's configured default agent (so you can swap backends from the Knoblochi UI without editing app code), or pass `"provider": "<slug>"` to target a specific provider per call.

### Drop-In AI Chat Drawer (`/_hub/sdk.js`)
Any proxied web app can embed a floating AI assistant drawer with two lines of HTML:
```html
<script src="/_hub/sdk.js"></script>
<knoblochi-agent-drawer title="Assistant"></knoblochi-agent-drawer>
```
Requests route through `/_hub/client-chat` on the app's authenticated proxy port—no API keys are ever exposed to the browser.

---

## 8. Sleeping-App Scheduler & Result Inbox

On-demand apps stay asleep when unused, saving RAM and CPU—yet some apps still need recurring background work (daily research scans, digest generation, health checks). Knoblochi solves this with the **Mailbox / Inbox Pattern**:

1. **Schedule a Task:** Define schedules declaratively in an app's `knoblochi.json`, via **Manage → Tasks & Inbox**, via `POST /api/gateway/tasks`, or via MCP (`knoblochi_manage_tasks`).
   - Uses standard 5-field cron expressions (e.g., `0 7 * * *` for daily at 7:00 AM, `0 19 * * 0` for Sundays at 7:00 PM).
   - Supports `agent_prompt` (runs against any configured agent provider while the app stays asleep), `shell_command` (runs a one-shot script in the app's directory), or `app_webhook` (POSTs to a running app).
2. **Results Held in Inbox:** When the task finishes, Knoblochi stores the structured output in the app's **Inbox**, increments the unread badge on the app's tab, and optionally fires a notification.
3. **App Consumes on Wake:** When a user opens the tab and Knoblochi wakes the app, the app pulls pending items via:
   - `GET $KNOBLOCHI_HUB_URL/api/gateway/inbox?status=pending`
   - `POST $KNOBLOCHI_HUB_URL/api/gateway/inbox/:id/ack`

Use **Run Now** in **Manage → Tasks & Inbox** to trigger any scheduled task immediately for testing.

---

## 9. Unified Notification Hub

Instead of configuring Discord webhooks or email credentials inside every individual app, each user configures their notification channels **once** in Knoblochi:

1. Click the **Bell icon → Channels** (or **Manage → Notifications**).
2. Add one or more channels:
   - **Discord Webhook**
   - **Slack Webhook**
   - **ntfy** (topic URL + optional bearer token)
   - **Generic / Signal-CLI Webhook** (JSON POST)
   - **Email (SMTP)**
3. Choose a **Minimum Urgency** (`low`, `normal`, or `high`) per channel and click **Send Test Notification** to verify delivery.

Any managed app can then send notifications via `POST $KNOBLOCHI_HUB_URL/api/gateway/notify` (see [`KNOBLOCHI_APP_SPEC.md`](KNOBLOCHI_APP_SPEC.md)), and Knoblochi automatically delivers to each target user's channels plus their in-app notification bell.

---

## 10. MCP Server Integration

Knoblochi ships with a built-in **Model Context Protocol (MCP)** server (`dist/mcp/src/index.js`) so your coding agent (Antigravity, Claude Code, Cursor, Hermes, etc.) can manage, inspect, and restart apps directly.

### Setup
1. Open **Knoblochi → Manage → MCP & App Spec**.
2. Click **Copy JSON** — Knoblochi pre-fills your exact local install path and Admin API Token.
3. Paste the `"knoblochi"` entry into your IDE/agent's MCP configuration file (for example, `~/.gemini/config/mcp_config.json` for Antigravity).

### Available MCP Tools
| Tool | Description |
|---|---|
| `knoblochi_list_apps` | List all managed apps with live status, PIDs, ports, default agent, and pending inbox counts |
| `knoblochi_start_app` | Start a local app and wait until its health check responds |
| `knoblochi_stop_app` | Stop a running app cleanly (terminates process tree) |
| `knoblochi_restart_app` | Restart an app after code edits so the user simply refreshes their browser |
| `knoblochi_get_logs` | Read recent stdout/stderr/system log lines for debugging |
| `knoblochi_register_app` | Register a local app (auto-importing `knoblochi.json`) or a remote LAN app (`externalUrl`) |
| `knoblochi_update_app` | Update startup command, args, env, port, startup mode, or remote URL |
| `knoblochi_list_agents` | List configured multi-agent providers |
| `knoblochi_manage_tasks` | List, create, or trigger scheduled background tasks |
| `knoblochi_get_app_spec` | Return the full `KNOBLOCHI_APP_SPEC.md` so any agent can build Knoblochi-native apps |

---

## 11. Building Knoblochi-Native Apps

Point your AI coding agent to [`docs/KNOBLOCHI_APP_SPEC.md`](KNOBLOCHI_APP_SPEC.md) (also served live at `/_hub/spec.md` and via `knoblochi_get_app_spec`).

Key highlights of a Knoblochi-native app:
- Includes a `knoblochi.json` manifest in its root directory (command, args, port, startup mode, default agent, and declarative `schedules[]`).
- Binds to `127.0.0.1:$PORT` and respects `KNOBLOCHI_MANAGED=1` / `NO_BROWSER=1` so it never pops open extra browser tabs on startup.
- Uses Knoblochi's Gateway APIs for AI chat, notifications, and sleeping-app inbox results.

---

## 12. Security & Troubleshooting

- **LAN-only design:** Knoblochi is designed for trusted local networks or private mesh VPNs (like Tailscale). If you want HTTPS across devices, place Knoblochi behind Caddy/Nginx or use Tailscale.
- **Passwords & Tokens:** User passwords are stored with salted `scrypt` hashes in SQLite (`data/knoblochi.db`). Sessions use `HttpOnly` `SameSite=Lax` cookies. Keep `data/knoblochi.db` private (it is excluded by `.gitignore`).
- **Port already in use:** If a local app fails to start or exits immediately, open the **Logs** drawer to check whether an older standalone copy of the app is still listening on that port.
- **Browser cached login/favicon:** Use a hard refresh (`Ctrl+Shift+R`) after upgrading Knoblochi's frontend build.
- **Clean shutdown:** Press `Ctrl+C` in Knoblochi's terminal to stop all managed child processes and close proxy sockets cleanly.
