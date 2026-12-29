import crypto from 'crypto';
import { sqliteClient } from '../db/sqliteClient.js';
import { isPlaceholderSecret } from './envValidator.js';

let ephemeralRuntimeSecret: string | null = null;

function getSigningSecret(): string {
  const envSecret = process.env.SECRET_KEY?.trim();
  const isProduction = String(process.env.NODE_ENV || '').trim().toLowerCase() === 'production';
  const minLength = isProduction && process.env.KM_NO_LISTEN !== '1' ? 32 : 16;
  if (envSecret && envSecret.length >= minLength && !isPlaceholderSecret(envSecret)) {
    return envSecret;
  }
  if (isProduction && process.env.KM_NO_LISTEN !== '1') {
    throw new Error('SECRET_KEY must be configured with at least 32 non-placeholder characters in production.');
  }
  if (!ephemeralRuntimeSecret) {
    ephemeralRuntimeSecret = crypto.randomBytes(32).toString('hex');
  }
  return ephemeralRuntimeSecret;
}

const VALID_SID_REGEX = /^[a-zA-Z0-9_\-]{3,96}$/;
export const GUEST_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const AUTH_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export function generateGuestSessionId(): string {
  return `guest_${crypto.randomBytes(16).toString('hex')}`;
}

export function registerSessionRecord(params: {
  sessionId: string;
  kind: 'guest' | 'firebase';
  ownerUid?: string | null;
  ttlMs?: number;
}) {
  const db = sqliteClient.getDb();
  const now = new Date();
  const expires = new Date(now.getTime() + (params.ttlMs || (params.kind === 'firebase' ? AUTH_SESSION_TTL_MS : GUEST_SESSION_TTL_MS)));
  db.prepare(
    `INSERT INTO km_sessions (session_id, kind, owner_uid, created_at, expires_at, revoked)
     VALUES (?, ?, ?, ?, ?, 0)
     ON CONFLICT(session_id)
     DO UPDATE SET kind = excluded.kind, owner_uid = excluded.owner_uid, expires_at = excluded.expires_at, revoked = 0`
  ).run(params.sessionId, params.kind, params.ownerUid ?? null, now.toISOString(), expires.toISOString());
}

export function isSessionActiveInDb(sessionId: string): { exists: boolean; active: boolean; kind?: string; ownerUid?: string | null } {
  const db = sqliteClient.getDb();
  const row = db
    .prepare('SELECT kind, owner_uid, expires_at, revoked FROM km_sessions WHERE session_id = ?')
    .get(sessionId) as { kind: string; owner_uid: string | null; expires_at: string; revoked: number } | undefined;
  if (!row) return { exists: false, active: true };
  if (row.revoked === 1) return { exists: true, active: false, kind: row.kind, ownerUid: row.owner_uid };
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    return { exists: true, active: false, kind: row.kind, ownerUid: row.owner_uid };
  }
  return { exists: true, active: true, kind: row.kind, ownerUid: row.owner_uid };
}

export function revokeSessionRecord(sessionId: string) {
  if (!sessionId) return;
  const db = sqliteClient.getDb();
  db.prepare('UPDATE km_sessions SET revoked = 1 WHERE session_id = ?').run(sessionId);
}

export function signSessionId(sessionId: string): string {
  const sig = crypto
    .createHmac('sha256', getSigningSecret())
    .update(sessionId)
    .digest('base64url');
  return `${sessionId}.${sig}`;
}

/**
 * Derives a stable, unforgeable per-session CSRF token using a dedicated HMAC domain.
 * Survives server restarts and stays synchronized across tabs for the same session,
 * while still rotating whenever sessionId changes (guest -> Firebase user -> logout).
 */
export function deriveCsrfToken(sessionId: string): string {
  return crypto
    .createHmac('sha256', getSigningSecret())
    .update(`km-csrf:${sessionId}`)
    .digest('hex')
    .slice(0, 32);
}

export function verifySignedSessionCookie(rawCookie?: string | null): {
  sessionId: string;
  needsSetCookie: boolean;
  tampered: boolean;
  expiredOrRevoked?: boolean;
} {
  if (!rawCookie || typeof rawCookie !== 'string') {
    const freshGuest = generateGuestSessionId();
    registerSessionRecord({ sessionId: freshGuest, kind: 'guest' });
    return { sessionId: freshGuest, needsSetCookie: true, tampered: false };
  }

  const trimmed = rawCookie.trim();
  const dotIdx = trimmed.indexOf('.');
  if (dotIdx !== -1) {
    const sid = trimmed.slice(0, dotIdx);
    const sig = trimmed.slice(dotIdx + 1);
    if (!VALID_SID_REGEX.test(sid) || !sig) {
      const freshGuest = generateGuestSessionId();
      registerSessionRecord({ sessionId: freshGuest, kind: 'guest' });
      return { sessionId: freshGuest, needsSetCookie: true, tampered: true };
    }
    const expected = crypto
      .createHmac('sha256', getSigningSecret())
      .update(sid)
      .digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
      const dbStatus = isSessionActiveInDb(sid);
      if (dbStatus.exists && !dbStatus.active) {
        const freshGuest = generateGuestSessionId();
        registerSessionRecord({ sessionId: freshGuest, kind: 'guest' });
        return { sessionId: freshGuest, needsSetCookie: true, tampered: false, expiredOrRevoked: true };
      }
      if (!dbStatus.exists) {
        registerSessionRecord({ sessionId: sid, kind: sid.startsWith('user_') ? 'firebase' : 'guest', ownerUid: sid.startsWith('user_') ? sid.slice(5) : null });
      }
      return { sessionId: sid, needsSetCookie: false, tampered: false };
    }
    const freshGuest = generateGuestSessionId();
    registerSessionRecord({ sessionId: freshGuest, kind: 'guest' });
    return { sessionId: freshGuest, needsSetCookie: true, tampered: true };
  }

  // Unsigned session cookies are NEVER accepted in live mode, and NEVER for user_*/guest_* in test mode
  if (VALID_SID_REGEX.test(trimmed)) {
    const allowUnsignedFixture = process.env.KM_NO_LISTEN === '1' && !trimmed.startsWith('user_') && !trimmed.startsWith('guest_');
    if (allowUnsignedFixture) {
      const dbStatus = isSessionActiveInDb(trimmed);
      if (dbStatus.exists && !dbStatus.active) {
        const freshGuest = generateGuestSessionId();
        registerSessionRecord({ sessionId: freshGuest, kind: 'guest' });
        return { sessionId: freshGuest, needsSetCookie: true, tampered: false, expiredOrRevoked: true };
      }
      return { sessionId: trimmed, needsSetCookie: false, tampered: false };
    }
  }

  const freshGuest = generateGuestSessionId();
  registerSessionRecord({ sessionId: freshGuest, kind: 'guest' });
  return { sessionId: freshGuest, needsSetCookie: true, tampered: true };
}
