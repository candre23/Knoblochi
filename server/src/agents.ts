import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { KnoblochiDB, AgentProviderRow, AppRow } from './db.js';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface AgentChatRequest {
  app?: AppRow;
  providerSlug?: string;
  providerId?: number;
  messages: ChatMessage[];
  temperature?: number;
  model?: string;
  callerUser?: string;
}

export interface AgentChatResponse {
  provider: string;
  providerType: string;
  model: string;
  content: string;
  raw?: unknown;
}

export class AgentGateway {
  constructor(private readonly db: KnoblochiDB) {}

  resolveProvider(req: { app?: AppRow; providerSlug?: string; providerId?: number }): AgentProviderRow {
    if (req.providerSlug) {
      const p = this.db.getAgentProviderBySlug(req.providerSlug);
      if (!p) throw new Error(`Agent provider '${req.providerSlug}' not found`);
      return p;
    }
    if (req.providerId) {
      const p = this.db.getAgentProviderById(req.providerId);
      if (!p) throw new Error(`Agent provider #${req.providerId} not found`);
      return p;
    }
    if (req.app?.default_agent_id) {
      const p = this.db.getAgentProviderById(req.app.default_agent_id);
      if (p) return p;
    }
    const def = this.db.getDefaultAgentProvider();
    if (!def) throw new Error('No agent providers configured in Knoblochi');
    return def;
  }

  async chat(req: AgentChatRequest): Promise<AgentChatResponse> {
    const provider = this.resolveProvider(req);
    const model = req.model || provider.model;

    switch (provider.type) {
      case 'hermes':
      case 'openai-compat':
        return this.callOpenAICompat(provider, model, req.messages, req.temperature);

      case 'antigravity':
        return this.callAntigravity(provider, model, req.messages, req.app);

      case 'http-webhook':
        return this.callWebhook(provider, model, req);

      default:
        throw new Error(`Unsupported agent provider type: ${String(provider.type)}`);
    }
  }

  async testProvider(provider: AgentProviderRow): Promise<{ ok: boolean; latencyMs: number; detail: string }> {
    const t0 = Date.now();
    try {
      if (provider.type === 'hermes' || provider.type === 'openai-compat') {
        const base = provider.base_url.replace(/\/+$/, '');
        const headers: Record<string, string> = {};
        if (provider.api_key) headers['Authorization'] = `Bearer ${provider.api_key}`;
        const res = await fetch(`${base}/models`, { headers, signal: AbortSignal.timeout(5000) });
        if (res.ok) {
          return { ok: true, latencyMs: Date.now() - t0, detail: `Connected to ${base} (HTTP ${res.status})` };
        }
        return { ok: false, latencyMs: Date.now() - t0, detail: `HTTP ${res.status}: ${await res.text()}` };
      }

      if (provider.type === 'antigravity') {
        const agyBin = this.detectAgyBinary(provider);
        if (agyBin) {
          const ver = await runExec(agyBin, ['--version'], 10_000);
          return {
            ok: true,
            latencyMs: Date.now() - t0,
            detail: `Antigravity CLI ready (${agyBin}: ${ver.stdout.trim() || 'ok'})`,
          };
        }
        const { address, csrf } = this.getAntigravityConfig(provider);
        if (!address || address.endsWith(':0')) {
          return {
            ok: false,
            latencyMs: Date.now() - t0,
            detail: 'Antigravity CLI (`agy`) not found on PATH and no ConversationService URL configured. Set Base URL to your agy.exe path or an http:// address.',
          };
        }
        const res = await fetch(`${address}/product.v1.ConversationService/ListConversations`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Connect-Protocol-Version': '1',
            ...(csrf ? { 'x-antigravity-csrf-token': csrf } : {}),
          },
          body: JSON.stringify({ pageSize: 1 }),
          signal: AbortSignal.timeout(5000),
        });
        return {
          ok: res.ok,
          latencyMs: Date.now() - t0,
          detail: res.ok ? `Connected to Antigravity (${address})` : `HTTP ${res.status}: ${await res.text()}`,
        };
      }

      const res = await fetch(provider.base_url, { method: 'HEAD', signal: AbortSignal.timeout(5000) });
      return { ok: res.ok, latencyMs: Date.now() - t0, detail: `HTTP ${res.status}` };
    } catch (err) {
      return { ok: false, latencyMs: Date.now() - t0, detail: err instanceof Error ? err.message : String(err) };
    }
  }

  private async callOpenAICompat(
    provider: AgentProviderRow,
    model: string,
    messages: ChatMessage[],
    temperature?: number
  ): Promise<AgentChatResponse> {
    const base = provider.base_url.replace(/\/+$/, '');
    const url = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (provider.api_key) {
      headers['Authorization'] = `Bearer ${provider.api_key}`;
    }

    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: model || 'default',
        messages,
        ...(temperature !== undefined ? { temperature } : {}),
      }),
      signal: AbortSignal.timeout(120_000),
    });

    if (!res.ok) {
      const txt = await res.text();
      throw new Error(`${provider.name} error (HTTP ${res.status}): ${txt.slice(0, 400)}`);
    }

    const data = (await res.json()) as {
      model?: string;
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = data.choices?.[0]?.message?.content ?? '';
    return {
      provider: provider.slug,
      providerType: provider.type,
      model: data.model || model,
      content,
      raw: data,
    };
  }

  private detectAgyBinary(provider: AgentProviderRow): string | null {
    const custom = (provider.base_url || '').trim();
    if (custom && !/^https?:\/\//i.test(custom) && fs.existsSync(custom)) {
      return custom;
    }
    const home = os.homedir();
    const localApp = process.env.LOCALAPPDATA || '';
    const candidates = [
      path.join(localApp, 'agy', 'bin', 'agy.exe'),
      path.join(home, '.local', 'bin', 'agy.exe'),
      path.join(home, '.antigravity', 'bin', 'agy.exe'),
      path.join(localApp, 'antigravity-cli', 'agy.exe'),
      path.join(localApp, 'Programs', 'antigravity', 'agy.exe'),
      path.join(home, '.local', 'bin', 'agy'),
      '/usr/local/bin/agy',
    ];
    for (const c of candidates) {
      if (c && fs.existsSync(c)) return c;
    }
    // Check PATH entries
    const pathEntries = (process.env.PATH || '').split(path.delimiter);
    const exeNames = process.platform === 'win32' ? ['agy.exe', 'agy.cmd', 'agy'] : ['agy'];
    for (const dir of pathEntries) {
      for (const exe of exeNames) {
        const full = path.join(dir, exe);
        if (fs.existsSync(full)) return full;
      }
    }
    return null;
  }

  private getAntigravityConfig(provider: AgentProviderRow): { address: string; csrf: string; projectId?: string } {
    const cfg = JSON.parse(provider.config_json || '{}') as { csrfToken?: string; projectId?: string };
    let address = provider.base_url?.trim();
    if ((!address || address.endsWith(':0') || !/^https?:\/\//i.test(address)) && process.env.ANTIGRAVITY_LS_ADDRESS) {
      address = `http://${process.env.ANTIGRAVITY_LS_ADDRESS}`;
    }
    const csrf = provider.api_key || cfg.csrfToken || process.env.ANTIGRAVITY_CSRF_TOKEN || '';
    const projectId = cfg.projectId || process.env.ANTIGRAVITY_PROJECT_ID;
    return { address: /^https?:\/\//i.test(address) ? address.replace(/\/+$/, '') : '', csrf, projectId };
  }

  private async callAntigravity(
    provider: AgentProviderRow,
    model: string,
    messages: ChatMessage[],
    app?: AppRow
  ): Promise<AgentChatResponse> {
    const combinedPrompt = messages
      .map((m) => (m.role === 'system' ? `[System]\n${m.content}` : `[${m.role}]\n${m.content}`))
      .join('\n\n');

    // Primary: Antigravity CLI (`agy -p ... --output-format json`) using the host's signed-in session
    const agyBin = this.detectAgyBinary(provider);
    if (agyBin) {
      const args = ['-p', combinedPrompt, '--output-format', 'json'];
      if (model && model !== 'default') {
        args.push('--model', model);
      }
      const { stdout } = await runExec(agyBin, args, 180_000, app?.cwd);
      let content = stdout.trim();
      let raw: unknown = content;
      try {
        const parsed = JSON.parse(content) as { response?: string; result?: string; text?: string; content?: string };
        raw = parsed;
        content = parsed.response ?? parsed.result ?? parsed.text ?? parsed.content ?? content;
      } catch {
        // plain text output
      }
      return {
        provider: provider.slug,
        providerType: provider.type,
        model: model || 'agy-default',
        content,
        raw,
      };
    }

    // Fallback: Antigravity ConversationService HTTP endpoint
    const { address, csrf, projectId } = this.getAntigravityConfig(provider);
    if (!address || address.endsWith(':0')) {
      throw new Error('Antigravity CLI (`agy`) not found and no ConversationService base_url configured');
    }

    const title = app ? `Knoblochi · ${app.name}` : 'Knoblochi Agent Task';
    const body: Record<string, unknown> = {
      title,
      model: model || 'flash',
      tags: ['knoblochi', ...(app ? [app.slug] : [])],
      prompt: [{ text: combinedPrompt }],
    };
    if (projectId) body.projectId = projectId;

    const res = await fetch(`${address}/product.v1.ConversationService/CreateConversation`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Connect-Protocol-Version': '1',
        ...(csrf ? { 'x-antigravity-csrf-token': csrf } : {}),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });

    if (!res.ok) {
      throw new Error(`Antigravity error (HTTP ${res.status}): ${(await res.text()).slice(0, 400)}`);
    }

    const data = (await res.json()) as { conversation?: { id?: string; state?: { summary?: string; runState?: string } } };
    const convId = data.conversation?.id ?? 'unknown';
    return {
      provider: provider.slug,
      providerType: provider.type,
      model: model || 'flash',
      content: `Dispatched to Antigravity conversation ${convId}.`,
      raw: data,
    };
  }

  private async callWebhook(provider: AgentProviderRow, model: string, req: AgentChatRequest): Promise<AgentChatResponse> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (provider.api_key) headers['Authorization'] = `Bearer ${provider.api_key}`;

    const res = await fetch(provider.base_url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        app: req.app?.slug,
        user: req.callerUser,
        messages: req.messages,
        temperature: req.temperature,
      }),
      signal: AbortSignal.timeout(120_000),
    });

    if (!res.ok) {
      throw new Error(`Webhook agent error (HTTP ${res.status}): ${(await res.text()).slice(0, 400)}`);
    }
    const text = await res.text();
    let content = text;
    let raw: unknown = text;
    try {
      const parsed = JSON.parse(text) as { content?: string; reply?: string; message?: string };
      raw = parsed;
      content = parsed.content ?? parsed.reply ?? parsed.message ?? text;
    } catch {
      // plain text response
    }
    return { provider: provider.slug, providerType: provider.type, model, content, raw };
  }
}

function runExec(bin: string, args: string[], timeoutMs: number, cwd?: string): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { cwd, windowsHide: true, timeout: timeoutMs, maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) return reject(new Error(stderr?.trim() || err.message));
      resolve({ stdout, stderr });
    });
  });
}
