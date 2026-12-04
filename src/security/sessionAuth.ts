import crypto from 'crypto';

let ephemeralRuntimeSecret: string | null = null;

function getSigningSecret(): string {
  const envSecret = process.env.SECRET_KEY?.trim();
  if (envSecret && envSecret.length >= 16) return envSecret;
  if (!ephemeralRuntimeSecret) {
    ephemeralRuntimeSecret = crypto.randomBytes(32).toString('hex');
  }
  return ephemeralRuntimeSecret;
}

const VALID_SID_REGEX = /^[a-zA-Z0-9_\-]{3,96}$/;

export function signSessionId(sessionId: string): string {
  const sig = crypto
    .createHmac('sha256', getSigningSecret())
    .update(sessionId)
    .digest('base64url');
  return `${sessionId}.${sig}`;
}

export function verifySignedSessionCookie(rawCookie?: string | null): {
  sessionId: string;
  needsSetCookie: boolean;
  tampered: boolean;
} {
  if (!rawCookie || typeof rawCookie !== 'string') {
    return { sessionId: 'km_default_session', needsSetCookie: true, tampered: false };
  }

  const trimmed = rawCookie.trim();
  const dotIdx = trimmed.indexOf('.');
  if (dotIdx !== -1) {
    const sid = trimmed.slice(0, dotIdx);
    const sig = trimmed.slice(dotIdx + 1);
    if (!VALID_SID_REGEX.test(sid) || !sig) {
      return { sessionId: `km_${crypto.randomBytes(8).toString('hex')}`, needsSetCookie: true, tampered: true };
    }
    const expected = crypto
      .createHmac('sha256', getSigningSecret())
      .update(sid)
      .digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
      return { sessionId: sid, needsSetCookie: false, tampered: false };
    }
    return { sessionId: `km_${crypto.randomBytes(8).toString('hex')}`, needsSetCookie: true, tampered: true };
  }

  // Unsigned session ID guard: reject spoofed user_* accounts unless explicitly in KM_NO_LISTEN test mode
  if (VALID_SID_REGEX.test(trimmed)) {
    const allowUnsignedUser = process.env.KM_NO_LISTEN === '1';
    if (trimmed.startsWith('user_') && !allowUnsignedUser) {
      return { sessionId: `km_${crypto.randomBytes(8).toString('hex')}`, needsSetCookie: true, tampered: true };
    }
    return { sessionId: trimmed, needsSetCookie: false, tampered: false };
  }

  return { sessionId: `km_${crypto.randomBytes(8).toString('hex')}`, needsSetCookie: true, tampered: true };
}
