import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

export interface VerifiedFirebaseUser {
  uid: string;
  email?: string;
  emailVerified: boolean;
  name?: string;
  picture?: string;
  authTime: number;
  exp: number;
}

const FIREBASE_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';
const VALID_UID_RX = /^[a-zA-Z0-9_\-]{3,128}$/;

let cachedProjectId: string | null = null;
let cachedCerts: { certs: Record<string, string>; expiresAt: number } | null = null;
let testCertOverrides: Record<string, string> | null = null;

export function getFirebaseProjectId(): string {
  const envId = process.env.FIREBASE_PROJECT_ID?.trim();
  if (envId) return envId;
  if (cachedProjectId) return cachedProjectId;
  try {
    const cfgPath = path.join(process.cwd(), 'firebase-applet-config.json');
    const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'));
    cachedProjectId = String(raw.projectId || '').trim();
  } catch {
    cachedProjectId = '';
  }
  return cachedProjectId || '';
}

/**
 * Registers public X.509 certificate(s) strictly for automated test verification
 * when KM_NO_LISTEN === '1'. Never active in live production server runs.
 */
export function setTestFirebaseCerts(certs: Record<string, string> | null) {
  if (process.env.KM_NO_LISTEN !== '1') {
    throw new Error('Test certificates cannot be set outside KM_NO_LISTEN test mode');
  }
  testCertOverrides = certs;
}

async function fetchGooglePublicCerts(): Promise<Record<string, string>> {
  if (testCertOverrides) {
    return testCertOverrides;
  }

  const now = Date.now();
  if (cachedCerts && now < cachedCerts.expiresAt) {
    return cachedCerts.certs;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(FIREBASE_CERTS_URL, { signal: controller.signal });
    if (!res.ok) {
      throw new Error(`Unable to fetch Firebase public keys (HTTP ${res.status})`);
    }
    const certs = (await res.json()) as Record<string, string>;
    const cc = res.headers.get('cache-control') || '';
    const maxAgeM = cc.match(/max-age=(\d+)/i);
    const maxAgeMs = maxAgeM ? Math.min(86_400_000, Number(maxAgeM[1]) * 1000) : 3_600_000;
    cachedCerts = { certs, expiresAt: now + maxAgeMs };
    return certs;
  } finally {
    clearTimeout(timer);
  }
}

function decodeBase64UrlJson(segment: string): Record<string, any> {
  const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const raw = Buffer.from(padded, 'base64').toString('utf-8');
  return JSON.parse(raw);
}

/**
 * Cryptographically verifies a Firebase Auth ID Token (RS256 JWT + strict claim validation).
 * Derives UID solely from the verified token payload (`sub` / `user_id`).
 */
export async function verifyFirebaseIdToken(idToken: string): Promise<VerifiedFirebaseUser> {
  const token = String(idToken || '').trim();
  if (!token || token.length > 16_384) {
    throw new Error('Missing or oversized Firebase ID token');
  }

  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed JWT structure');
  }

  const [headerSeg, payloadSeg, sigSeg] = parts;
  let header: Record<string, any>;
  let payload: Record<string, any>;
  try {
    header = decodeBase64UrlJson(headerSeg);
    payload = decodeBase64UrlJson(payloadSeg);
  } catch {
    throw new Error('Invalid base64url JWT encoding');
  }

  if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) {
    throw new Error('Unsupported Firebase token algorithm or missing key ID');
  }

  const certs = await fetchGooglePublicCerts();
  let certPem = certs[header.kid];
  if (!certPem && !testCertOverrides) {
    cachedCerts = null;
    const fresh = await fetchGooglePublicCerts();
    certPem = fresh[header.kid];
  }
  if (!certPem) {
    throw new Error('Unknown or rotated Firebase signing certificate');
  }

  const sigBuf = Buffer.from(sigSeg.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${headerSeg}.${payloadSeg}`);
  verifier.end();

  if (!verifier.verify(certPem, sigBuf)) {
    throw new Error('Invalid Firebase ID token signature');
  }

  const projectId = getFirebaseProjectId();
  if (!projectId) {
    throw new Error('Server Firebase project ID is not configured');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (payload.aud !== projectId) {
    throw new Error('Firebase token audience mismatch');
  }
  if (payload.iss !== `https://securetoken.google.com/${projectId}`) {
    throw new Error('Firebase token issuer mismatch');
  }
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec) {
    throw new Error('Firebase ID token has expired');
  }
  if (typeof payload.iat !== 'number' || payload.iat > nowSec + 300) {
    throw new Error('Firebase token issued-at timestamp invalid');
  }
  if (typeof payload.auth_time !== 'number' || payload.auth_time > nowSec + 300) {
    throw new Error('Firebase token auth_time invalid');
  }

  const uid = String(payload.sub || payload.user_id || '').trim();
  if (!uid || !VALID_UID_RX.test(uid)) {
    throw new Error('Invalid Firebase user subject claim');
  }

  return {
    uid,
    email: typeof payload.email === 'string' ? payload.email : undefined,
    emailVerified: Boolean(payload.email_verified),
    name: typeof payload.name === 'string' ? payload.name : undefined,
    picture: typeof payload.picture === 'string' ? payload.picture : undefined,
    authTime: payload.auth_time,
    exp: payload.exp,
  };
}
