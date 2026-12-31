export function getSdkScript(appName: string): string {
  const safeName = JSON.stringify(appName);
  return `(() => {
  if (customElements.get('knoblochi-agent-drawer')) return;

  class KnoblochiAgentDrawer extends HTMLElement {
    constructor() {
      super();
      this.attachShadow({ mode: 'open' });
      this.messages = [];
      this.open = false;
      this.loading = false;
    }

    connectedCallback() {
      this.render();
    }

    async sendMessage(text) {
      if (!text.trim() || this.loading) return;
      this.messages.push({ role: 'user', content: text.trim() });
      this.loading = true;
      this.render();
      try {
        const provider = this.getAttribute('provider') || undefined;
        const system = this.getAttribute('system') || ('You are the embedded Knoblochi assistant for ' + ${safeName} + '.');
        const res = await fetch('/_hub/client-chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            provider,
            messages: [{ role: 'system', content: system }, ...this.messages],
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
        this.messages.push({ role: 'assistant', content: data.content || '(empty response)' });
      } catch (err) {
        this.messages.push({ role: 'assistant', content: 'Error: ' + (err && err.message ? err.message : String(err)) });
      } finally {
        this.loading = false;
        this.render();
      }
    }

    render() {
      const title = this.getAttribute('title') || (${safeName} + ' Assistant');
      this.shadowRoot.innerHTML = \`
        <style>
          :host { position: fixed; bottom: 18px; right: 18px; z-index: 999999; font-family: system-ui, -apple-system, sans-serif; }
          .fab { background: #2563eb; color: #fff; border: none; border-radius: 999px; padding: 10px 16px; font-weight: 600; cursor: pointer; box-shadow: 0 8px 24px rgba(0,0,0,.35); }
          .panel { width: 360px; max-width: calc(100vw - 32px); height: 480px; background: #0f172a; color: #e2e8f0; border: 1px solid #334155; border-radius: 14px; display: flex; flex-direction: column; overflow: hidden; box-shadow: 0 16px 40px rgba(0,0,0,.5); }
          .hdr { padding: 12px 14px; background: #1e293b; display: flex; justify-content: space-between; align-items: center; font-weight: 600; font-size: 14px; }
          .hdr button { background: transparent; border: none; color: #94a3b8; cursor: pointer; font-size: 16px; }
          .msgs { flex: 1; overflow-y: auto; padding: 12px; display: flex; flex-direction: column; gap: 10px; font-size: 13px; }
          .msg { padding: 8px 11px; border-radius: 10px; white-space: pre-wrap; line-height: 1.45; }
          .user { align-self: flex-end; background: #2563eb; color: #fff; max-width: 85%; }
          .assistant { align-self: flex-start; background: #1e293b; border: 1px solid #334155; max-width: 90%; }
          .form { display: flex; gap: 6px; padding: 10px; border-top: 1px solid #334155; background: #1e293b; }
          .form input { flex: 1; background: #0f172a; color: #e2e8f0; border: 1px solid #334155; border-radius: 8px; padding: 8px 10px; font-size: 13px; }
          .form button { background: #2563eb; color: #fff; border: none; border-radius: 8px; padding: 8px 12px; cursor: pointer; font-weight: 600; }
        </style>
        \${this.open ? \`
          <div class="panel">
            <div class="hdr"><span>\${title}</span><button id="close">✕</button></div>
            <div class="msgs" id="msgs">
              \${this.messages.length === 0 ? '<div style="color:#64748b">Ask anything — routed through Knoblochi Agent Gateway.</div>' : ''}
              \${this.messages.map(m => '<div class="msg ' + m.role + '">' + m.content.replace(/[&<>]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;'}[c])) + '</div>').join('')}
              \${this.loading ? '<div class="msg assistant">Thinking...</div>' : ''}
            </div>
            <form class="form" id="form">
              <input id="input" placeholder="Message..." autocomplete="off" />
              <button type="submit">Send</button>
            </form>
          </div>
        \` : '<button class="fab" id="open">✦ AI</button>'}
      \`;

      const openBtn = this.shadowRoot.getElementById('open');
      if (openBtn) openBtn.onclick = () => { this.open = true; this.render(); };
      const closeBtn = this.shadowRoot.getElementById('close');
      if (closeBtn) closeBtn.onclick = () => { this.open = false; this.render(); };
      const form = this.shadowRoot.getElementById('form');
      if (form) {
        form.onsubmit = (e) => {
          e.preventDefault();
          const inp = this.shadowRoot.getElementById('input');
          const val = inp.value;
          inp.value = '';
          this.sendMessage(val);
        };
      }
      const msgs = this.shadowRoot.getElementById('msgs');
      if (msgs) msgs.scrollTop = msgs.scrollHeight;
    }
  }

  customElements.define('knoblochi-agent-drawer', KnoblochiAgentDrawer);
})();`;
}
