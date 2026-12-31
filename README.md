<p align="center">
  <img src="web/public/favicon.svg" width="76" height="76" alt="Knoblochi logo" />
</p>

<h1 align="center">Knoblochi</h1>

<p align="center">
  <strong>A local-first web app hub, process supervisor, multi-agent gateway, and MCP server built for agentic (vibeslop) software.</strong>
</p>

---

Named after *Camelus knoblochi* — the extinct giant two-humped Pleistocene camel — **Knoblochi** is built to carry a growing caravan of bespoke local web apps effortlessly, while keeping them tightly connected to the AI coding agents that created them.

## Why Knoblochi?

Agentic IDEs and coding agents make it effortless to spin up custom web apps, personal dashboards, media tools, and research trackers. Within weeks, though, a local machine turns into chaos: a dozen terminal windows cluttering the taskbar, colliding ports, apps left running 24/7 even when used once a week, duplicated LLM keys and webhook configs, and no clean way to access everything from a phone, tablet, or another household member's laptop.

**Knoblochi** solves this by acting as both a **single-roof LAN portal** and a **lightweight application framework** that stays connected to your coding agents via MCP:

```mermaid
flowchart LR
    subgraph LAN["Any Device on Your LAN"]
        U1["Admin"]
        U2["Members"]
    end

    subgraph Hub["Knoblochi Hub"]
        UI["Tabbed Portal + Log Drawer"]
        Auth["Login & Per-User ACL"]
        Proxy["Authenticated Reverse Proxy"]
        Proc["Process Supervisor\n(On-Demand Wake & Idle Sleep)"]
        GW["Multi-Agent Gateway\n+ Cron Scheduler & Inbox"]
    end

    subgraph Apps["Local & Remote Apps"]
        L1["Local App A (127.0.0.1)"]
        L2["Local App B (127.0.0.1)"]
        R1["Remote LAN Web UI"]
    end

    subgraph Agents["AI Agents & IDEs"]
        IDE["Coding Agents via MCP\n(Antigravity, Claude Code, Cursor...)"]
        LLM["Model / Agent Backends\n(Ollama, vLLM, Hermes, Antigravity, APIs)"]
    end

    U1 & U2 --> Auth --> UI --> Proxy --> L1 & L2 & R1
    Proc --> L1 & L2
    L1 & L2 --> GW --> LLM
    IDE -->|MCP Tools| Hub
```

## Key Features

- **Single LAN Portal & Multi-User Tabbed Workspaces:** One login (`http://dashboard.local:8080` or your LAN/Tailscale IP) with per-user app visibility. Admins get full process, log, and configuration controls; household or team members see only a clean tabbed interface of their assigned apps.
- **Zero-Modification App Proxying:** Existing Python, Node, Vite, Flask, FastAPI, Go, or static apps bind strictly to `127.0.0.1` while Knoblochi proxies them over authenticated per-app ports—preserving `/`, WebSockets, and SSE with zero code changes to legacy apps.
- **Remote / External LAN Apps:** Pull web UIs running on other machines on your network into the same tabbed dashboard behind Knoblochi's login and permissions.
- **On-Demand Wake, Idle Sleep & Unified Logs:** Apps stay asleep until someone clicks their tab, automatically spin up with a live loading screen, and go back to sleep after idle timeout. All stdout/stderr streams into one collapsible Admin terminal drawer—no more taskbar clutter.
- **Multi-Agent Gateway:** Configure multiple named agent backends (local OpenAI-compatible servers like Ollama/vLLM/LM Studio/Hermes, Antigravity CLI, or custom webhooks) and assign each app its own default provider—so simple apps use free local models while complex apps use heavier agents.
- **Sleeping-App Scheduler & Result Inbox:** Run cron-scheduled agent tasks *while an app stays completely asleep*. Knoblochi holds the results in the app's **Inbox**, updates the tab badge, sends a notification, and delivers the held results when the app wakes up.
- **Unified Notification Hub:** Each user configures their own notification destinations once (Discord, Slack, ntfy, generic/Signal webhooks, SMTP email, plus in-app bell & badges), and every app can notify users through one standard endpoint.
- **Bidirectional Agent Integration (MCP Server):** Connect Antigravity, Claude Code, Cursor, or any MCP-compatible agent to Knoblochi so your coding agent can register apps, read logs, edit code, restart the app, and verify it booted cleanly—all you do is refresh the tab.
- **Drop-In AI Drawer & App Specification:** Includes [`docs/KNOBLOCHI_APP_SPEC.md`](docs/KNOBLOCHI_APP_SPEC.md) (served live at `/_hub/spec.md` and via MCP) plus a zero-dependency `<knoblochi-agent-drawer>` web component for instant AI chat inside any managed app.

<img width="1303" height="674" alt="knob1" src="https://github.com/user-attachments/assets/43ee6959-7713-4d49-9be1-f513ebb64d6c" />

<img width="1054" height="724" alt="knob2" src="https://github.com/user-attachments/assets/d889e327-dda8-47ac-88a1-f23290523c7d" />

## Quick Start

**Requires:** Node.js 22.13+ or 24+ (uses built-in `node:sqlite`, zero native compilation required).

```bash
git clone <repo-url> knoblochi
cd knoblochi
npm install
npm --prefix web install
npm run build
npm start
```

*(On Windows, you can also double-click `Start Knoblochi.bat` after building.)*

1. Open **`http://localhost:8080`** (or `http://dashboard.local:8080`) and create your Admin account.
2. Click **Manage** to register local or remote apps, configure your AI agent providers, add users, and set up notification channels.
3. Open **Manage → MCP & App Spec** and copy the pre-filled MCP JSON block into your coding agent's MCP configuration.

## Connecting Your Coding Agent (MCP)

Knoblochi generates a ready-to-paste MCP configuration inside **Manage → MCP & App Spec**:

```json
{
  "mcpServers": {
    "knoblochi": {
      "command": "node",
      "args": ["/path/to/knoblochi/dist/mcp/src/index.js"],
      "env": {
        "KNOBLOCHI_URL": "http://127.0.0.1:8080",
        "KNOBLOCHI_ADMIN_TOKEN": "<generated-on-first-run>"
      }
    }
  }
}
```

Once connected, you can tell your agent things like:
- *"Build a Knoblochi app for tracking my reading list."* (The agent reads `knoblochi_get_app_spec`, writes `knoblochi.json`, and registers it.)
- *"I updated the API—restart the app and check its logs."*
- *"Add a daily 7 AM background scan task using my local LLM provider."*

## Documentation

- **[User Manual](docs/USER_MANUAL.md):** Complete guide to installation, configuration, multi-user setup, local & remote apps, multi-agent routing, sleeping-app scheduling, notifications, and MCP integration.
- **[Knoblochi App Specification](docs/KNOBLOCHI_APP_SPEC.md):** The `knoblochi.json` manifest schema, injected environment variables, Gateway APIs, and `<knoblochi-agent-drawer>` SDK for building Knoblochi-native apps.

## Running Tests

```bash
npm run test:smoke
```

## AI \& Safety Disclaimer

The code and documentation included in this project is primarily vibeslop. The human writing this sentence in particular can 
barely code and doesn't really understand how any of this works. It Works On My Machine and hasn't caused my genitals to explode, 
but your mileage may vary. 

Knoblochi is intended for local LAN use only.  User accounts and credentials are for solely for convenience and this software is 
not tested for or hardened against determined intrusion. Exposing Knoblochi to the open internet would be catastrophically stupid.  
Don't do that.

I make absolutely no guarantee as to the safety or security of the contents of this project. Use at your own risk. Or don't.

## License

Knoblochi is released into the public domain under the [Unlicense](https://github.com/candre23/GenBrowser/blob/main/LICENSE).   

Copyleft 2026 ★ No Rights Reserved
