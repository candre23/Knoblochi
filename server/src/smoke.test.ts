import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'knoblochi-smoke-'));
  const hubPort = 18088;
  const mockHermesPort = 18089;
  const childAppPort = 18090;
  const proxyPortStart = 19100;

  process.env.KNOBLOCHI_PORT = String(hubPort);
  process.env.KNOBLOCHI_HOST = '127.0.0.1';
  process.env.KNOBLOCHI_MDNS = 'false';
  process.env.KNOBLOCHI_DATA_DIR = tmpDir;
  process.env.KNOBLOCHI_PROXY_PORT_START = String(proxyPortStart);
  process.env.KNOBLOCHI_PROXY_PORT_END = String(proxyPortStart + 20);

  // 1. Start mock OpenAI-compatible LLM server
  const mockLlm = http.createServer(async (req, res) => {
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'test-local-model' }] }));
      return;
    }
    if (req.url === '/v1/chat/completions' && req.method === 'POST') {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(Buffer.from(c));
      const body = JSON.parse(Buffer.concat(chunks).toString('utf-8')) as { messages: Array<{ content: string }> };
      const last = body.messages[body.messages.length - 1]?.content ?? '';
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        model: 'test-local-model',
        choices: [{ message: { role: 'assistant', content: `Mock LLM reply: ${last}` } }],
      }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((r) => mockLlm.listen(mockHermesPort, '127.0.0.1', () => r()));

  // 2. Start Knoblochi server
  const { startKnoblochiServer } = await import('./index.js');
  const hub = await startKnoblochiServer();
  const baseUrl = `http://127.0.0.1:${hubPort}`;

  try {
    // Health & needsSetup
    const health = await (await fetch(`${baseUrl}/api/health`)).json() as { ok: boolean; needsSetup: boolean };
    assert.equal(health.ok, true);
    assert.equal(health.needsSetup, true);

    // First-run setup (Admin)
    const setupRes = await fetch(`${baseUrl}/api/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', displayName: 'Admin', password: 'secret-password' }),
    });
    assert.equal(setupRes.status, 200);
    const adminCookie = setupRes.headers.get('set-cookie')!.split(';')[0];

    // Create Member user (Alex)
    const createMemberRes = await fetch(`${baseUrl}/api/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ username: 'alex', displayName: 'Alex', password: 'member-password', role: 'member' }),
    });
    assert.equal(createMemberRes.status, 201);
    const memberUser = ((await createMemberRes.json()) as { user: { id: number } }).user;

    // Login as Alex
    const memberLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'alex', password: 'member-password' }),
    });
    assert.equal(memberLoginRes.status, 200);
    const memberCookie = memberLoginRes.headers.get('set-cookie')!.split(';')[0];

    // Member cannot hit admin routes
    const forbiddenRes = await fetch(`${baseUrl}/api/users`, { headers: { Cookie: memberCookie } });
    assert.equal(forbiddenRes.status, 403);

    // Point default local-llm provider to our mock OpenAI-compatible server
    const agentsRes = await (await fetch(`${baseUrl}/api/agents`, { headers: { Cookie: adminCookie } })).json() as {
      providers: Array<{ id: number; slug: string }>;
    };
    const localLlm = agentsRes.providers.find((p) => p.slug === 'local-llm')!;
    await fetch(`${baseUrl}/api/agents/${localLlm.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ baseUrl: `http://127.0.0.1:${mockHermesPort}/v1` }),
    });

    // Write a tiny local test app script in tmpDir
    const appScriptPath = path.join(tmpDir, 'test-app.mjs');
    fs.writeFileSync(
      appScriptPath,
      `import http from 'node:http';
const port = Number(process.env.PORT);
http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ ok: true, user: req.headers['x-knoblochi-user'], hub: process.env.KNOBLOCHI_HUB_URL }));
}).listen(port, '127.0.0.1', () => console.log('test-app listening on', port));
`
    );

    // Register app (granted to Alex)
    const regRes = await fetch(`${baseUrl}/api/apps`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        slug: 'digest-app',
        name: 'Digest App',
        cwd: tmpDir,
        command: process.execPath,
        args: [appScriptPath],
        internalPort: childAppPort,
        startupMode: 'on-demand',
        defaultAgentId: localLlm.id,
        allowedUserIds: [memberUser.id],
      }),
    });
    assert.equal(regRes.status, 201);
    const createdApp = ((await regRes.json()) as { app: { id: number; proxyPort: number; appToken: string } }).app;

    // Schedule a background agent task WHILE THE APP IS STILL ASLEEP
    const taskRes = await fetch(`${baseUrl}/api/tasks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        name: 'Daily digest scan',
        appId: createdApp.id,
        agentProviderId: localLlm.id,
        cronExpr: '0 7 * * *',
        actionType: 'agent_prompt',
        payload: { prompt: 'Summarize top 2 updates' },
        notifyOnComplete: true,
      }),
    });
    assert.equal(taskRes.status, 201);
    const taskId = ((await taskRes.json()) as { task: { id: number } }).task.id;

    const runTaskRes = await fetch(`${baseUrl}/api/tasks/${taskId}/run`, {
      method: 'POST',
      headers: { Cookie: adminCookie },
    });
    assert.equal(runTaskRes.status, 200);
    const runData = (await runTaskRes.json()) as { ok: boolean; inboxItemId: number };
    assert.equal(runData.ok, true);

    // Verify member got the in-app notification
    const memberNotifs = (await (await fetch(`${baseUrl}/api/notifications`, { headers: { Cookie: memberCookie } })).json()) as {
      notifications: Array<{ title: string }>;
    };
    assert.equal(memberNotifs.notifications.length, 1);
    assert.equal(memberNotifs.notifications[0].title, 'Daily digest scan');

    // Verify app pulls pending inbox item via Gateway API and acks it
    const inboxRes = (await (await fetch(`${baseUrl}/api/gateway/inbox?status=pending`, {
      headers: { Authorization: `Bearer ${createdApp.appToken}` },
    })).json()) as { items: Array<{ id: number; payload: { content: string } }> };
    assert.equal(inboxRes.items.length, 1);
    assert.match(inboxRes.items[0].payload.content, /Mock LLM reply: Summarize top 2 updates/);

    const ackRes = await fetch(`${baseUrl}/api/gateway/inbox/${inboxRes.items[0].id}/ack`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${createdApp.appToken}` },
    });
    assert.equal(ackRes.status, 200);

    // Start app and verify authenticated proxy port
    const startRes = await fetch(`${baseUrl}/api/apps/${createdApp.id}/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ wait: true }),
    });
    assert.equal(startRes.status, 200);

    // Unauthenticated proxy access must be 401
    const unauthProxy = await fetch(`http://127.0.0.1:${createdApp.proxyPort}/`);
    assert.equal(unauthProxy.status, 401);

    // Authenticated member proxy access must succeed with injected identity header
    const memberProxy = await fetch(`http://127.0.0.1:${createdApp.proxyPort}/`, {
      headers: { Cookie: memberCookie },
    });
    assert.equal(memberProxy.status, 200);
    const proxiedJson = (await memberProxy.json()) as { ok: boolean; user: string };
    assert.equal(proxiedJson.ok, true);
    assert.equal(proxiedJson.user, 'alex');

    // Verify drop-in SDK is served on the proxy port
    const sdkRes = await fetch(`http://127.0.0.1:${createdApp.proxyPort}/_hub/sdk.js`, {
      headers: { Cookie: memberCookie },
    });
    assert.equal(sdkRes.status, 200);
    assert.match(await sdkRes.text(), /knoblochi-agent-drawer/);

    // Verify KNOBLOCHI_APP_SPEC.md is served
    const specRes = await fetch(`${baseUrl}/_hub/spec.md`);
    assert.equal(specRes.status, 200);
    assert.match(await specRes.text(), /Knoblochi App Specification/);

    console.log('✅ All Knoblochi smoke tests passed!');
  } finally {
    await hub.shutdown();
    mockLlm.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('❌ Smoke test failed:', err);
  process.exit(1);
});
