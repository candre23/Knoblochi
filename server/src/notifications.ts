import nodemailer from 'nodemailer';
import type { KnoblochiDB, AppRow, NotificationChannelRow, Urgency } from './db.js';

const URGENCY_RANK: Record<Urgency, number> = { low: 0, normal: 1, high: 2 };

export interface DispatchNotificationInput {
  app?: AppRow;
  title: string;
  body: string;
  urgency?: Urgency;
  targetUsers?: string[]; // usernames; if omitted, all users with access to app (or admins)
  link?: string;
}

export class NotificationHub {
  constructor(private readonly db: KnoblochiDB) {}

  async dispatch(input: DispatchNotificationInput): Promise<{ deliveredUsers: number; channelDeliveries: number; errors: string[] }> {
    const urgency: Urgency = input.urgency ?? 'normal';
    const userIds = this.resolveTargetUserIds(input.app, input.targetUsers);
    let channelDeliveries = 0;
    const errors: string[] = [];

    for (const userId of userIds) {
      // Always store in-app notification
      this.db.createNotification({
        user_id: userId,
        app_id: input.app?.id ?? null,
        title: input.title,
        body: input.body,
        urgency,
        link: input.link ?? null,
      });

      const channels = this.db.listNotificationChannels(userId);
      for (const ch of channels) {
        if (!ch.enabled) continue;
        if (URGENCY_RANK[urgency] < URGENCY_RANK[ch.min_urgency]) continue;
        try {
          await this.sendToChannel(ch, input, urgency);
          channelDeliveries++;
        } catch (err) {
          errors.push(`[${ch.name}/${ch.type}] ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }

    return { deliveredUsers: userIds.length, channelDeliveries, errors };
  }

  private resolveTargetUserIds(app?: AppRow, targetUsernames?: string[]): number[] {
    if (targetUsernames && targetUsernames.length > 0) {
      const ids: number[] = [];
      for (const uname of targetUsernames) {
        const u = this.db.getUserByUsername(uname);
        if (u) ids.push(u.id);
      }
      return ids;
    }

    if (app) {
      const allowed = new Set(this.db.getAppAllowedUserIds(app.id));
      for (const u of this.db.listUsers()) {
        if (u.role === 'admin') allowed.add(u.id);
      }
      return Array.from(allowed);
    }

    return this.db.listUsers().filter((u) => u.role === 'admin').map((u) => u.id);
  }

  private async sendToChannel(ch: NotificationChannelRow, input: DispatchNotificationInput, urgency: Urgency): Promise<void> {
    const cfg = JSON.parse(ch.config_json || '{}') as Record<string, string>;
    const prefix = input.app ? `[${input.app.name}] ` : '[Knoblochi] ';
    const fullTitle = `${prefix}${input.title}`;

    switch (ch.type) {
      case 'discord': {
        if (!cfg.webhookUrl) throw new Error('Missing webhookUrl');
        const color = urgency === 'high' ? 0xe74c3c : urgency === 'low' ? 0x95a5a6 : 0x58a6ff;
        const res = await fetch(cfg.webhookUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            embeds: [{ title: fullTitle, description: input.body, color, timestamp: new Date().toISOString() }],
          }),
          signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) throw new Error(`Discord HTTP ${res.status}`);
        break;
      }

      case 'slack': {
        if (!cfg.webhookUrl) throw new Error('Missing webhookUrl');
        const res = await fetch(cfg.webhookUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: `*${fullTitle}*\n${input.body}` }),
          signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) throw new Error(`Slack HTTP ${res.status}`);
        break;
      }

      case 'ntfy': {
        if (!cfg.url) throw new Error('Missing ntfy topic URL');
        const priority = urgency === 'high' ? 'high' : urgency === 'low' ? 'low' : 'default';
        const headers: Record<string, string> = { Title: fullTitle, Priority: priority };
        if (cfg.token) headers['Authorization'] = `Bearer ${cfg.token}`;
        const res = await fetch(cfg.url, {
          method: 'POST',
          headers,
          body: input.body,
          signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) throw new Error(`ntfy HTTP ${res.status}`);
        break;
      }

      case 'webhook': {
        if (!cfg.url) throw new Error('Missing webhook url');
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (cfg.authHeader) headers['Authorization'] = cfg.authHeader;
        const res = await fetch(cfg.url, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            app: input.app?.slug ?? null,
            appName: input.app?.name ?? 'Knoblochi',
            title: input.title,
            body: input.body,
            urgency,
            link: input.link ?? null,
            timestamp: new Date().toISOString(),
          }),
          signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) throw new Error(`Webhook HTTP ${res.status}`);
        break;
      }

      case 'email': {
        if (!cfg.host || !cfg.to) throw new Error('Missing SMTP host or recipient "to"');
        const transporter = nodemailer.createTransport({
          host: cfg.host,
          port: Number(cfg.port || 587),
          secure: cfg.secure === 'true',
          auth: cfg.user ? { user: cfg.user, pass: cfg.pass } : undefined,
        });
        await transporter.sendMail({
          from: cfg.from || cfg.user || 'knoblochi@localhost',
          to: cfg.to,
          subject: fullTitle,
          text: input.body,
        });
        break;
      }
    }
  }
}
