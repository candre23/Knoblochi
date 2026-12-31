import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const HUB_URL = (process.env.KNOBLOCHI_URL || 'http://127.0.0.1:8080').replace(/\/+$/, '');
const ADMIN_TOKEN = process.env.KNOBLOCHI_ADMIN_TOKEN || '';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function hubFetch(endpoint: string, init: RequestInit = {}): Promise<unknown> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(ADMIN_TOKEN ? { Authorization: `Bearer ${ADMIN_TOKEN}` } : {}),
    ...((init.headers as Record<string, string>) || {}),
  };
  const res = await fetch(`${HUB_URL}${endpoint}`, { ...init, headers });
  const text = await res.text();
  let parsed: unknown = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    // non-json response
  }
  if (!res.ok) {
    throw new Error(`Knoblochi API ${res.status}: ${typeof parsed === 'string' ? parsed : JSON.stringify(parsed)}`);
  }
  return parsed;
}

async function resolveAppId(appIdOrSlug: string | number): Promise<number> {
  if (typeof appIdOrSlug === 'number' || /^\d+$/.test(String(appIdOrSlug))) {
    return Number(appIdOrSlug);
  }
  const data = (await hubFetch('/api/apps')) as { apps: Array<{ id: number; slug: string }> };
  const found = data.apps.find((a) => a.slug.toLowerCase() === String(appIdOrSlug).toLowerCase());
  if (!found) {
    throw new Error(`App '${appIdOrSlug}' not found. Available: ${data.apps.map((a) => a.slug).join(', ') || '(none)'}`);
  }
  return found.id;
}

const server = new McpServer({
  name: 'knoblochi',
  version: '0.1.0',
});

server.tool(
  'knoblochi_list_apps',
  'List all web apps managed by Knoblochi with their live status, PIDs, ports, default agent, and pending inbox counts.',
  {},
  async () => {
    const data = await hubFetch('/api/apps');
    return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
  }
);

server.tool(
  'knoblochi_start_app',
  'Start a Knoblochi-managed web app and wait until its local port responds.',
  {
    app: z.union([z.string(), z.number()]).describe('App slug or numeric ID'),
    wait: z.boolean().optional().default(true).describe('Wait for health check readiness before returning'),
  },
  async ({ app, wait }) => {
    const id = await resolveAppId(app);
    const data = await hubFetch(`/api/apps/${id}/start`, {
      method: 'POST',
      body: JSON.stringify({ wait }),
    });
    return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
  }
);

server.tool(
  'knoblochi_stop_app',
  'Stop a running Knoblochi-managed web app cleanly (terminates process tree).',
  {
    app: z.union([z.string(), z.number()]).describe('App slug or numeric ID'),
  },
  async ({ app }) => {
    const id = await resolveAppId(app);
    const data = await hubFetch(`/api/apps/${id}/stop`, { method: 'POST' });
    return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
  }
);

server.tool(
  'knoblochi_restart_app',
  'Restart a Knoblochi-managed web app after editing its code so the user can simply refresh their browser tab.',
  {
    app: z.union([z.string(), z.number()]).describe('App slug or numeric ID'),
    wait: z.boolean().optional().default(true).describe('Wait for health check readiness before returning'),
  },
  async ({ app, wait }) => {
    const id = await resolveAppId(app);
    const data = await hubFetch(`/api/apps/${id}/restart`, {
      method: 'POST',
      body: JSON.stringify({ wait }),
    });
    return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
  }
);

server.tool(
  'knoblochi_get_logs',
  'Read recent stdout/stderr/system log lines for a Knoblochi-managed web app.',
  {
    app: z.union([z.string(), z.number()]).describe('App slug or numeric ID'),
    lines: z.number().optional().default(100).describe('Number of recent lines to fetch'),
  },
  async ({ app, lines }) => {
    const id = await resolveAppId(app);
    const data = (await hubFetch(`/api/apps/${id}/logs?lines=${lines}`)) as {
      logs: Array<{ ts: string; stream: string; text: string }>;
    };
    const formatted = data.logs.map((l) => `[${l.ts}] [${l.stream}] ${l.text}`).join('\n');
    return { content: [{ type: 'text', text: formatted || '(no logs yet)' }] };
  }
);

server.tool(
  'knoblochi_register_app',
  'Register a local web app (auto-imports knoblochi.json if present in cwd) OR a remote/external LAN web app (set externalUrl, no cwd/command needed).',
  {
    cwd: z.string().optional().describe('Absolute working directory of a local app'),
    externalUrl: z.string().optional().describe('Remote/LAN URL for an external web UI (e.g. http://my-server.local:8080)'),
    slug: z.string().optional().describe('URL-safe slug'),
    name: z.string().optional().describe('Display name'),
    command: z.string().optional().describe('Launch command (e.g. py, python, npm, node)'),
    args: z.array(z.string()).optional().describe('Command arguments'),
    internalPort: z.number().optional().describe('Localhost port the app listens on'),
    startupMode: z.enum(['manual', 'auto', 'on-demand']).optional(),
    defaultAgentSlug: z.string().optional().describe('Default agent provider slug (e.g. local-llm, antigravity)'),
    env: z.record(z.string()).optional().describe('Extra environment variables'),
  },
  async (params) => {
    const data = await hubFetch('/api/apps', {
      method: 'POST',
      body: JSON.stringify(params),
    });
    return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
  }
);

server.tool(
  'knoblochi_update_app',
  'Update an existing Knoblochi app configuration (startup args, env, port, startup mode, or default agent).',
  {
    app: z.union([z.string(), z.number()]).describe('App slug or numeric ID'),
    name: z.string().optional(),
    command: z.string().optional(),
    args: z.array(z.string()).optional(),
    env: z.record(z.string()).optional(),
    internalPort: z.number().optional(),
    externalUrl: z.string().optional(),
    startupMode: z.enum(['manual', 'auto', 'on-demand']).optional(),
    idleTimeoutMin: z.number().optional(),
  },
  async ({ app, ...patch }) => {
    const id = await resolveAppId(app);
    const data = await hubFetch(`/api/apps/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
  }
);

server.tool(
  'knoblochi_list_agents',
  'List configured multi-agent providers in Knoblochi (e.g. local LLMs, Hermes, Antigravity, cloud APIs).',
  {},
  async () => {
    const data = await hubFetch('/api/agents');
    return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
  }
);

server.tool(
  'knoblochi_manage_tasks',
  'List, create, or trigger scheduled background tasks (including sleeping-app agent tasks that deposit results into the app Inbox).',
  {
    action: z.enum(['list', 'create', 'run']),
    app: z.union([z.string(), z.number()]).optional().describe('App slug or ID (for list/create)'),
    taskId: z.number().optional().describe('Task ID (for run)'),
    name: z.string().optional().describe('Task name (for create)'),
    cronExpr: z.string().optional().describe('5-field cron expression, e.g. "0 7 * * *" (for create)'),
    actionType: z.enum(['agent_prompt', 'app_webhook', 'shell_command']).optional(),
    prompt: z.string().optional().describe('Prompt for agent_prompt tasks'),
    notifyOnComplete: z.boolean().optional(),
  },
  async (params) => {
    if (params.action === 'list') {
      const q = params.app !== undefined ? `?appId=${await resolveAppId(params.app)}` : '';
      const data = await hubFetch(`/api/tasks${q}`);
      return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
    }
    if (params.action === 'run') {
      if (!params.taskId) throw new Error('taskId is required for action="run"');
      const data = await hubFetch(`/api/tasks/${params.taskId}/run`, { method: 'POST' });
      return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
    }
    if (!params.app || !params.name || !params.cronExpr) {
      throw new Error('app, name, and cronExpr are required for action="create"');
    }
    const appId = await resolveAppId(params.app);
    const data = await hubFetch('/api/tasks', {
      method: 'POST',
      body: JSON.stringify({
        appId,
        name: params.name,
        cronExpr: params.cronExpr,
        actionType: params.actionType ?? 'agent_prompt',
        payload: params.prompt ? { prompt: params.prompt } : {},
        notifyOnComplete: params.notifyOnComplete ?? true,
      }),
    });
    return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
  }
);

server.tool(
  'knoblochi_get_app_spec',
  'Return the Knoblochi App Specification (KNOBLOCHI_APP_SPEC.md) detailing knoblochi.json, env vars, Gateway APIs, notifications, and sleeping-app inbox conventions.',
  {},
  async () => {
    try {
      const res = await fetch(`${HUB_URL}/_hub/spec.md`);
      if (res.ok) {
        return { content: [{ type: 'text', text: await res.text() }] };
      }
    } catch {
      // Fallback to local file if hub isn't running yet
    }
    const candidates = [
      path.resolve(__dirname, '..', '..', 'docs', 'KNOBLOCHI_APP_SPEC.md'),
      path.resolve(__dirname, '..', '..', '..', 'docs', 'KNOBLOCHI_APP_SPEC.md'),
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) {
        return { content: [{ type: 'text', text: fs.readFileSync(c, 'utf-8') }] };
      }
    }
    throw new Error('Could not load KNOBLOCHI_APP_SPEC.md from hub or local disk');
  }
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error('[knoblochi-mcp] Fatal error:', err);
  process.exit(1);
});
