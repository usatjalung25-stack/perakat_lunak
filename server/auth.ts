import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { UserRole } from '../src/shared/types.ts';

export const SESSION_COOKIE_NAME = 'siakad_session';
export const SESSION_DURATION_MS = 10 * 365 * 24 * 60 * 60 * 1000; // Persistent session (no expiry)

const EPHEMERAL_SECRET = crypto.randomBytes(32).toString('hex');
let runtimeSharedSecret: string | null = null;
let runtimeEnvSecret: string | null = null;

export function setRuntimeSessionSecret(secret: string | null): void {
  if (secret && secret.length >= 16) {
    runtimeSharedSecret = secret;
  }
}

function getConsistentRuntimeSecret(): string | null {
  if (runtimeEnvSecret) return runtimeEnvSecret;

  const runtimeMaterial = [
    process.env.VERCEL_PROJECT_ID,
    process.env.VERCEL_ORG_ID,
    process.env.VERCEL_GIT_REPO_ID,
    process.env.ADMIN_PASSCODE,
    process.env.GEMINI_API_KEY,
    process.env.APP_URL,
  ]
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .join('|');

  if (!runtimeMaterial) return null;
  runtimeEnvSecret = crypto
    .createHmac('sha256', 'siakad-runtime-session-v1')
    .update(runtimeMaterial)
    .digest('hex');
  return runtimeEnvSecret;
}

function getSessionSecret(): string {
  if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16) {
    return process.env.SESSION_SECRET;
  }
  if (runtimeSharedSecret) {
    return runtimeSharedSecret;
  }
  return getConsistentRuntimeSecret() || EPHEMERAL_SECRET;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, keyHex] = storedHash.split(':');
  if (!salt || !keyHex) return false;
  const keyBuf = Buffer.from(keyHex, 'hex');
  const derivedBuf = crypto.scryptSync(password, salt, 64);
  if (keyBuf.length !== derivedBuf.length) return false;
  return crypto.timingSafeEqual(keyBuf, derivedBuf);
}

export function isValidPasswordHash(storedHash: unknown): storedHash is string {
  return typeof storedHash === 'string' && /^[0-9a-f]{32}:[0-9a-f]{128}$/i.test(storedHash);
}

export function verifyConstantTimeSecret(candidate: string, expected: string): boolean {
  const a = crypto.createHash('sha256').update(candidate).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

export interface SessionTokenPayload {
  userId: string;
  username: string;
  role: UserRole;
  exp: number;
}

export function signSessionToken(payload: Omit<SessionTokenPayload, 'exp'>): string {
  const fullPayload: SessionTokenPayload = {
    ...payload,
    exp: Date.now() + SESSION_DURATION_MS,
  };
  const data = Buffer.from(JSON.stringify(fullPayload)).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(data)
    .digest('base64url');
  return `${data}.${sig}`;
}

export function verifySessionToken(token: string): SessionTokenPayload | null {
  if (!token || !token.includes('.')) return null;
  const [data, sig] = token.split('.');
  if (!data || !sig) return null;
  const expectedSig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(data)
    .digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length) return null;
  if (!crypto.timingSafeEqual(sigBuf, expectedBuf)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(data, 'base64url').toString('utf8')) as SessionTokenPayload;
    if (!parsed.userId || !parsed.role) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function parseCookieValue(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  const pairs = cookieHeader.split(';');
  for (const pair of pairs) {
    const idx = pair.indexOf('=');
    if (idx <= 0) continue;
    const key = pair.slice(0, idx).trim();
    if (key === name) {
      try {
        return decodeURIComponent(pair.slice(idx + 1).trim());
      } catch {
        return pair.slice(idx + 1).trim();
      }
    }
  }
  return null;
}

function isHttpsRequest(req: Request): boolean {
  const protoHeader = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0]?.trim().toLowerCase();
  return req.secure || protoHeader === 'https';
}

export function setSessionCookie(req: Request, res: Response, token: string): void {
  const isHttps = isHttpsRequest(req);
  const maxAgeSeconds = Math.floor(SESSION_DURATION_MS / 1000);
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${maxAgeSeconds}`,
    ...(isHttps ? ['Secure', 'SameSite=None', 'Partitioned'] : ['SameSite=Lax']),
  ];
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(req: Request, res: Response): void {
  const isHttps = isHttpsRequest(req);
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'Max-Age=0',
    ...(isHttps ? ['Secure', 'SameSite=None', 'Partitioned'] : ['SameSite=Lax']),
  ];
  res.setHeader('Set-Cookie', parts.join('; '));
}

function verifyCookieCsrf(req: Request): boolean {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return true;
  }
  if (req.headers['x-requested-with'] === 'XMLHttpRequest') {
    return true;
  }
  const host = String(req.headers['x-forwarded-host'] ?? req.headers.host ?? '')
    .split(',')[0]
    ?.trim()
    .toLowerCase();
  const origin = req.headers.origin;
  if (origin && host) {
    try {
      return new URL(origin).host.toLowerCase() === host;
    } catch {
      return false;
    }
  }
  const referer = req.headers.referer;
  if (referer && host) {
    try {
      return new URL(referer).host.toLowerCase() === host;
    } catch {
      return false;
    }
  }
  return false;
}

export interface AuthenticatedRequest extends Request {
  authUser?: SessionTokenPayload;
}

export function requireAuth(...allowedRoles: UserRole[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const header = req.headers.authorization;
    let token: string | null = null;
    let viaCookie = false;

    if (header && header.startsWith('Bearer ')) {
      token = header.slice('Bearer '.length).trim();
    } else {
      token = parseCookieValue(req.headers.cookie, SESSION_COOKIE_NAME);
      viaCookie = Boolean(token);
    }

    if (!token) {
      res.status(401).json({ error: 'Sesi tidak ditemukan. Silakan masuk terlebih dahulu.' });
      return;
    }

    if (viaCookie && !verifyCookieCsrf(req)) {
      res.status(403).json({ error: 'Permintaan tidak terverifikasi (CSRF).' });
      return;
    }

    const payload = verifySessionToken(token);
    if (!payload) {
      clearSessionCookie(req, res);
      res.status(401).json({ error: 'Silakan masuk ke portal terlebih dahulu.' });
      return;
    }
    if (allowedRoles.length > 0 && !allowedRoles.includes(payload.role)) {
      res.status(403).json({ error: 'Anda tidak memiliki hak akses untuk fitur ini.' });
      return;
    }
    req.authUser = payload;
    next();
  };
}

export const LOGIN_MAX_ATTEMPTS = 8;
export const LOGIN_WINDOW_MS = 15 * 60 * 1000;

interface RateLimitEntry {
  failures: number[];
}

export class LoginRateLimiter {
  private entries = new Map<string, RateLimitEntry>();
  private maxAttempts: number;
  private windowMs: number;

  constructor(maxAttempts = LOGIN_MAX_ATTEMPTS, windowMs = LOGIN_WINDOW_MS) {
    this.maxAttempts = maxAttempts;
    this.windowMs = windowMs;
  }

  private prune(key: string, nowMs: number): number[] {
    const existing = this.entries.get(key);
    if (!existing) return [];
    const recent = existing.failures.filter((ts) => nowMs - ts < this.windowMs);
    if (recent.length === 0) {
      this.entries.delete(key);
    } else {
      existing.failures = recent;
    }
    return recent;
  }

  isBlocked(key: string, nowMs: number = Date.now()): { blocked: boolean; retryAfterSeconds: number } {
    const recent = this.prune(key, nowMs);
    if (recent.length < this.maxAttempts) {
      return { blocked: false, retryAfterSeconds: 0 };
    }
    const oldest = recent[0]!;
    const retryAfterSeconds = Math.max(1, Math.ceil((oldest + this.windowMs - nowMs) / 1000));
    return { blocked: true, retryAfterSeconds };
  }

  recordFailure(key: string, nowMs: number = Date.now()): void {
    const recent = this.prune(key, nowMs);
    recent.push(nowMs);
    this.entries.set(key, { failures: recent });
  }

  clear(key: string): void {
    this.entries.delete(key);
  }

  clearAll(): void {
    this.entries.clear();
  }
}
