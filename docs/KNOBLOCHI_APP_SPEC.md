# Knoblochi App Specification (v1.0)

> **For AI Agents & Developers:** When asked to *"build a Knoblochi app"*, follow this specification so the app integrates seamlessly with the Knoblochi hub—getting single-sign-on LAN access, on-demand wake/sleep, unified notifications, scheduled background agent runs with held results, and multi-agent AI access with zero boilerplate.

---

## 1. Core Principles

1. **Bind to `127.0.0.1` only.** Knoblochi handles LAN exposure, authentication, and per-user access control via an authenticated reverse proxy. Your app does **not** need its own login screen.
2. **Assume you own `/`.** Knoblochi proxies each app on its own dedicated proxy port (or subdomain), so root-relative paths (`/api/...`, `/assets/...`) and WebSockets work naturally without path prefixes.
3. **Stay stateless about sleeping.** Knoblochi may start your app on demand when a user clicks its tab and stop it after an idle timeout. Persist app state to disk (SQLite, JSON, etc.) and rely on Knoblochi's **Scheduler + Inbox** for background work while asleep.
4. **Never hardcode LLM keys or notification webhooks.** Use Knoblochi's **Gateway API** so the user controls which agent (e.g., local Hermes vs. Antigravity vs. cloud API) and which notification channels (Discord, Slack, ntfy, webhook, email) are used.

---

## 2. The Manifest (`knoblochi.json`)

Place a `knoblochi.json` file in the root directory of your app. When registered in Knoblochi, the hub automatically imports this configuration.

```json
{
  "specVersion": "1.0",
  "slug": "research-digest",
  "name": "Research Digest",
  "icon": "sparkles",
  "description": "Monitors topics of interest and compiles daily summaries.",
  "command": "python",
  "args": ["server.py"],
  "port": 8012,
  "healthPath": "/health",
  "startupMode": "on-demand",
  "idleTimeoutMin": 30,
  "defaultAgent": "local-llm",
  "env": {
    "PYTHONUNBUFFERED": "1"
  },
  "schedules": [
    {
      "name": "Daily digest scan",
      "cron": "0 7 * * *",
      "agent": "local-llm",
      "actionType": "agent_prompt",
      "prompt": "Check for new updates matching topics.md and return a JSON array of findings.",
      "notifyOnComplete": true
    }
  ]
}
```

### Manifest Fields
| Field | Required | Description |
|---|---|---|
| `specVersion` | Yes | `"1.0"` |
| `slug` | Yes | URL-safe unique ID (`a-z0-9-`) |
| `name` | Yes | Display name shown on the dashboard tab |
| `icon` | No | Lucide icon name (e.g. `briefcase`, `film`, `sparkles`, `terminal`) |
| `command` | Yes | Executable to launch (`py`, `python`, `node`, `npm`, `.venv/Scripts/python.exe`) |
| `args` | No | Array of CLI arguments |
| `port` | Yes | Localhost port the app binds to on `127.0.0.1` (respect `PORT` env var if set) |
| `healthPath` | No | HTTP path polled during startup readiness (default: `"/"`) |
| `startupMode` | No | `"on-demand"` (default), `"auto"`, or `"manual"` |
| `idleTimeoutMin` | No | Minutes of inactivity before sleeping an `on-demand` app (`0` = never sleep) |
| `defaultAgent` | No | Preferred agent provider slug (e.g., `"hermes"`, `"antigravity"`) |
| `schedules` | No | Declarative background tasks that run even while the app is asleep |

---

## 3. Environment Variables Injected by Knoblochi

Every managed app receives these environment variables automatically at launch:

| Variable | Example | Purpose |
|---|---|---|
| `PORT` | `8012` | Port your server should listen on (`127.0.0.1:$PORT`) |
| `KNOBLOCHI_MANAGED` | `1` | Indicates the app is running inside Knoblochi — **do not auto-open a browser tab** |
| `NO_BROWSER` | `1` | Standard flag signaling headless/embedded launch |
| `KNOBLOCHI_HUB_URL` | `http://127.0.0.1:8080` | Base URL for calling Knoblochi Gateway APIs |
| `KNOBLOCHI_APP_SLUG` | `research-digest` | Your app's registered slug |
| `KNOBLOCHI_APP_TOKEN` | `knb_app_...` | Bearer token authenticating your app to `/api/gateway/*` |
| `KNOBLOCHI_DEFAULT_AGENT` | `hermes` | Default agent provider slug assigned in the Hub UI |

Additionally, Knoblochi injects identity headers on every proxied user request:
- `X-Knoblochi-User`: Authenticated username (e.g., `alex`)
- `X-Knoblochi-Display-Name`: User's display name
- `X-Knoblochi-Role`: `admin` or `member`

---

## 4. Gateway APIs (Server-to-Hub)

Include `Authorization: Bearer $KNOBLOCHI_APP_TOKEN` on all requests to `$KNOBLOCHI_HUB_URL/api/gateway/...`.

### A. Multi-Agent AI Chat / Research
```http
POST /api/gateway/chat
Content-Type: application/json
Authorization: Bearer <KNOBLOCHI_APP_TOKEN>

{
  "provider": "local-llm",
  "messages": [
    { "role": "system", "content": "You are a concise research assistant." },
    { "role": "user", "content": "Summarize recent trends in..." }
  ],
  "temperature": 0.4
}
```
- Omit `provider` to automatically use the app's configured `defaultAgent` (allowing the user to swap agent providers from the Hub UI without editing app code).
- Response: `{ "provider": "local-llm", "model": "...", "content": "...", "raw": { ... } }`

### B. Unified Notifications
```http
POST /api/gateway/notify
Content-Type: application/json
Authorization: Bearer <KNOBLOCHI_APP_TOKEN>

{
  "title": "3 new updates found",
  "body": "Your daily digest found 3 matching items.",
  "urgency": "normal",
  "targetUsers": ["alex"],
  "link": "/updates"
}
```
- `urgency`: `"low" | "normal" | "high"`
- `targetUsers`: Optional array of usernames. If omitted, notifies all users who have access to this app.
- Knoblochi delivers to each user's configured channels (Discord, Slack, generic/Signal/ntfy webhook, SMTP email) and updates their in-app notification bell.

### C. Sleeping-App Inbox (Mailbox Pattern)
When a scheduled task runs while your app is asleep, Knoblochi holds the result in your app's Inbox. On startup (or periodically while awake), pull and acknowledge pending items:

```http
GET /api/gateway/inbox?status=pending
Authorization: Bearer <KNOBLOCHI_APP_TOKEN>
```
Response:
```json
{
  "items": [
    {
      "id": 42,
      "taskId": 7,
      "source": "scheduler:local-llm",
      "summary": "Daily digest scan completed",
      "payload": { "content": "..." },
      "status": "pending",
      "createdAt": "2026-12-31T12:00:00.000Z"
    }
  ]
}
```
Once your app has saved/processed an item, mark it consumed:
```http
POST /api/gateway/inbox/42/ack
Authorization: Bearer <KNOBLOCHI_APP_TOKEN>
```

### D. Registering / Listing Scheduled Tasks Dynamically
```http
POST /api/gateway/tasks
Authorization: Bearer <KNOBLOCHI_APP_TOKEN>

{
  "name": "Weekly digest",
  "cronExpr": "0 8 * * 1",
  "agentSlug": "local-llm",
  "actionType": "agent_prompt",
  "payload": { "prompt": "Compile a weekly summary..." },
  "notifyOnComplete": true
}
```

---

## 5. Optional Drop-In AI Drawer (`/_hub/sdk.js`)

Any web app (React, vanilla HTML, Python/Jinja) can embed an instant AI drawer wired to the hub's multi-agent gateway by adding two lines to its HTML:

```html
<script src="/_hub/sdk.js"></script>
<knoblochi-agent-drawer title="Assistant"></knoblochi-agent-drawer>
```

The Hub's reverse proxy automatically serves `/_hub/sdk.js` and proxies `/_hub/client-chat` on behalf of the logged-in user and current app, so no tokens need to be exposed in frontend code.

---

## 6. Graceful Shutdown

When Knoblochi stops or sleeps an app, it sends termination to the process tree. Flush SQLite/files cleanly and avoid binding to `0.0.0.0` unless explicitly needed.
