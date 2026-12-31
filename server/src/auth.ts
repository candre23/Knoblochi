import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import type { KnoblochiDB, UserRow, AppRow } from './db.js';

export const SESSION_COOKIE = 'knoblochi_session';

declare global {
  namespace Express {
    interface Request {
      user?: UserRow;
      isAdminApiToken?: boolean;
      gatewayApp?: AppRow;
    }
  }
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, keyHex] = stored.split(':');
  if (!salt || !keyHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const keyBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

export function parseCookieHeader(cookieHeader?: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = decodeURIComponent(part.slice(idx + 1).trim());
    out[k] = v;
  }
  return out;
}

export function extractBearer(req: Request): string | undefined {
  const auth = req.headers.authorization;
  if (!auth) return undefined;
  const m = auth.match(/^Bearer\s+(.+)$/i);
  return m?.[1]?.trim();
}

export function attachAuth(db: KnoblochiDB) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const bearer = extractBearer(req);
    if (bearer) {
      if (bearer === db.getAdminApiToken()) {
        req.isAdminApiToken = true;
        // Synthesize an admin user context for MCP/CLI calls
        const firstAdmin = db.listUsers().find((u) => u.role === 'admin');
        if (firstAdmin) {
          req.user = db.getUserById(firstAdmin.id);
        }
        next();
        return;
      }
      const app = db.getAppByToken(bearer);
      if (app) {
        req.gatewayApp = app;
        next();
        return;
      }
    }

    const token = req.cookies?.[SESSION_COOKIE] as string | undefined;
    if (token) {
      const user = db.getSessionUser(token);
      if (user) {
        req.user = user;
      }
    }
    next();
  };
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  if (!req.user && !req.isAdminApiToken) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  next();
}

export function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  if (req.isAdminApiToken || req.user?.role === 'admin') {
    next();
    return;
  }
  res.status(403).json({ error: 'Admin privileges required' });
}

export function requireGatewayApp(req: Request, res: Response, next: NextFunction): void {
  if (req.gatewayApp || req.isAdminApiToken) {
    next();
    return;
  }
  res.status(401).json({ error: 'Valid app bearer token required (KNOBLOCHI_APP_TOKEN)' });
}
