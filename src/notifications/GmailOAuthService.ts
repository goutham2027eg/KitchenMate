import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { sqliteClient } from '../db/sqliteClient.js';
import { getEmailConfig, sanitizeEmailHeader } from '../email/emailConfig.js';
import { store } from '../store.js';
import type { GmailOAuthPublicStatus, GmailOAuthStatus } from './types.js';

export const GMAIL_SEND_SCOPE = 'https://www.googleapis.com/auth/gmail.send';
const OAUTH_SCOPES = `openid email ${GMAIL_SEND_SCOPE}`;

const GOOGLE_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const GOOGLE_REVOKE_ENDPOINT = 'https://oauth2.googleapis.com/revoke';
const GOOGLE_USERINFO_ENDPOINT = 'https://www.googleapis.com/oauth2/v3/userinfo';
const GMAIL_SEND_ENDPOINT = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';

const STATE_TTL_MS = 10 * 60 * 1000;
const TOKEN_REFRESH_BUFFER_MS = 90 * 1000;
const DEFAULT_MAX_PER_HOUR = 20;
const DEFAULT_MAX_PER_DAY = 100;

export interface GmailOAuthSendInput {
  sessionId: string;
  to: string;
  subject: string;
  html: string;
  text: string;
  headers?: Record<string, string>;
}

export interface GmailOAuthSendResult {
  ok: boolean;
  status: 'sent' | 'failed' | 'retrying' | 'skipped_unconfigured';
  provider: 'gmail_api';
  fromEmail?: string;
  messageId?: string | null;
  errorCode?: string;
  errorMessage?: string;
  retryable: boolean;
}

export interface GmailOAuthCallbackResult {
  ok: boolean;
  outcome: 'connected' | 'denied' | 'mismatch' | 'invalid_state' | 'missing_scope' | 'error';
  gmailEmail?: string | null;
  returnTo: string;
  errorCode?: string;
  errorMessage?: string;
}

type FetchLike = typeof fetch;

let cachedFirebaseClientId: string | null | undefined;
let ephemeralEncKey: Buffer | null = null;

function readExistingGoogleOAuthClientId(): { clientId: string; reusedFirebaseConfig: boolean } {
  const fromEnv = String(process.env.GOOGLE_OAUTH_CLIENT_ID || process.env.GOOGLE_CLIENT_ID || '').trim();
  if (fromEnv) {
    return { clientId: fromEnv, reusedFirebaseConfig: false };
  }
  if (cachedFirebaseClientId === undefined) {
    try {
      const cfgPath = path.join(process.cwd(), 'firebase-applet-config.json');
      const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      const val = String(raw?.oAuthClientId || '').trim();
      cachedFirebaseClientId = val || null;
    } catch {
      cachedFirebaseClientId = null;
    }
  }
  return { clientId: cachedFirebaseClientId || '', reusedFirebaseConfig: Boolean(cachedFirebaseClientId) };
}

function getClientSecret(): string {
  return String(process.env.GOOGLE_OAUTH_CLIENT_SECRET || process.env.GOOGLE_CLIENT_SECRET || '').trim();
}

function getEncryptionKey(): Buffer {
  const raw = String(process.env.GMAIL_TOKEN_ENCRYPTION_KEY || process.env.SECRET_KEY || '').trim();
  if (raw && raw.length >= 16) {
    return crypto.createHash('sha256').update(`km-gmail-oauth-enc-v1:${raw}`).digest();
  }
  const isProd = String(process.env.NODE_ENV || '').trim().toLowerCase() === 'production';
  if (isProd && process.env.KM_NO_LISTEN !== '1') {
    throw new Error('GMAIL_TOKEN_ENCRYPTION_KEY or SECRET_KEY (16+ chars) is required to encrypt Gmail tokens.');
  }
  if (!ephemeralEncKey) {
    ephemeralEncKey = crypto.randomBytes(32);
  }
  return ephemeralEncKey;
}

function encryptToken(plain: string): string {
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

function decryptToken(payload: string | null | undefined): string | null {
  if (!payload || typeof payload !== 'string') return null;
  const parts = payload.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') return null;
  try {
    const key = getEncryptionKey();
    const iv = Buffer.from(parts[1], 'base64');
    const tag = Buffer.from(parts[2], 'base64');
    const data = Buffer.from(parts[3], 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

function hashState(rawState: string): string {
  return crypto.createHash('sha256').update(rawState).digest('hex');
}

function base64Url(input: Buffer | string): string {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input, 'utf8');
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function encodeMimeSubject(subject: string): string {
  const clean = sanitizeEmailHeader(subject, 180);
  if (/^[\x20-\x7E]*$/.test(clean)) return clean;
  return `=?UTF-8?B?${Buffer.from(clean, 'utf8').toString('base64')}?=`;
}

function redactOAuthSecret(raw: unknown, extraSecrets: string[] = []): string {
  let msg = String((raw as any)?.message || raw || 'OAuth error');
  const secrets = [
    getClientSecret(),
    process.env.SECRET_KEY || '',
    process.env.GMAIL_TOKEN_ENCRYPTION_KEY || '',
    ...extraSecrets,
  ]
    .map((s) => String(s || '').trim())
    .filter((s) => s.length >= 6);
  for (const s of secrets) {
    msg = msg.split(s).join('[REDACTED]');
  }
  msg = msg
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
    .replace(/ya29\.[A-Za-z0-9\-._]+/g, '[REDACTED_TOKEN]')
    .replace(/1\/\/[A-Za-z0-9\-._]+/g, '[REDACTED_REFRESH]');
  return sanitizeEmailHeader(msg, 240);
}

function getRateLimits(): { hourlyLimit: number; dailyLimit: number } {
  const h = Number(process.env.GMAIL_API_MAX_PER_HOUR || DEFAULT_MAX_PER_HOUR);
  const d = Number(process.env.GMAIL_API_MAX_PER_DAY || DEFAULT_MAX_PER_DAY);
  return {
    hourlyLimit: Number.isFinite(h) && h > 0 ? Math.min(100, Math.round(h)) : DEFAULT_MAX_PER_HOUR,
    // Keep safely below Google's free personal Gmail sending cap (500/day)
    dailyLimit: Number.isFinite(d) && d > 0 ? Math.min(450, Math.round(d)) : DEFAULT_MAX_PER_DAY,
  };
}

function hasSendScope(scopeStr: string | null | undefined): boolean {
  if (!scopeStr) return false;
  return scopeStr
    .split(/\s+/)
    .map((s) => s.trim())
    .includes(GMAIL_SEND_SCOPE);
}

function sanitizeReturnTo(raw: unknown): string {
  const val = String(raw || '').trim();
  if (val.startsWith('/') && !val.startsWith('//') && !val.includes('\\')) {
    return val.slice(0, 200);
  }
  return '/notifications/settings';
}

function clientIdHint(clientId: string): string | null {
  if (!clientId) return null;
  if (clientId.length <= 24) return `${clientId.slice(0, 6)}...`;
  return `${clientId.slice(0, 12)}...${clientId.slice(-18)}`;
}

function isGoogleSignedInSession(sessionId: string): boolean {
  return Boolean(sessionId && sessionId.startsWith('user_'));
}

function buildMimeMessage(input: {
  from: string;
  to: string;
  subject: string;
  text: string;
  html: string;
  headers?: Record<string, string>;
}): string {
  const boundary = `km_alt_${crypto.randomBytes(12).toString('hex')}`;
  const lines: string[] = [
    `From: ${sanitizeEmailHeader(input.from, 200)}`,
    `To: ${sanitizeEmailHeader(input.to, 200)}`,
    `Subject: ${encodeMimeSubject(input.subject)}`,
    `Date: ${new Date().toUTCString()}`,
    'MIME-Version: 1.0',
  ];

  if (input.headers) {
    for (const [k, v] of Object.entries(input.headers)) {
      const safeKey = String(k || '').replace(/[^a-zA-Z0-9-]/g, '');
      if (!safeKey || /^(from|to|subject|date|mime-version|content-type)$/i.test(safeKey)) continue;
      lines.push(`${safeKey}: ${sanitizeEmailHeader(v, 300)}`);
    }
  }

  const textB64 = Buffer.from(input.text || '', 'utf8').toString('base64').replace(/.{76}/g, '$&\r\n');
  const htmlB64 = Buffer.from(input.html || '', 'utf8').toString('base64').replace(/.{76}/g, '$&\r\n');

  lines.push(
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    textB64,
    '',
    `--${boundary}`,
    'Content-Type: text/html; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    htmlB64,
    '',
    `--${boundary}--`,
    ''
  );

  return base64Url(lines.join('\r\n'));
}

class GmailOAuthService {
  private fetchImpl: FetchLike = fetch;
  private refreshLocks = new Map<string, Promise<{ ok: boolean; accessToken?: string; errorCode?: string; errorMessage?: string }>>();

  setFetchImpl(fn: FetchLike | null) {
    this.fetchImpl = fn || fetch;
  }

  resolveRedirectUri(requestOrigin?: string | null): string {
    const explicit = String(process.env.GOOGLE_OAUTH_REDIRECT_URI || '').trim();
    if (explicit) return explicit;
    if (requestOrigin && /^https?:\/\/[a-zA-Z0-9.\-:[\]]+$/.test(requestOrigin.trim())) {
      return `${requestOrigin.trim().replace(/\/+$/, '')}/api/notifications/gmail/callback`;
    }
    const base = getEmailConfig().appBaseUrl.replace(/\/+$/, '');
    return `${base}/api/notifications/gmail/callback`;
  }

  getConfigSummary(requestOrigin?: string | null) {
    const { clientId, reusedFirebaseConfig } = readExistingGoogleOAuthClientId();
    const clientSecret = getClientSecret();
    const missingEnvKeys: string[] = [];
    if (!clientId) missingEnvKeys.push('GOOGLE_OAUTH_CLIENT_ID');
    if (!clientSecret) missingEnvKeys.push('GOOGLE_OAUTH_CLIENT_SECRET');
    return {
      configured: Boolean(clientId && clientSecret),
      clientId,
      clientSecretConfigured: Boolean(clientSecret),
      reusedFirebaseConfig,
      redirectUri: this.resolveRedirectUri(requestOrigin),
      missingEnvKeys,
    };
  }

  private getConnectionRow(sessionId: string): Record<string, any> | undefined {
    const db = sqliteClient.getDb();
    return db
      .prepare('SELECT * FROM gmail_oauth_connections WHERE session_id = ?')
      .get(sessionId) as Record<string, any> | undefined;
  }

  private getQuotaUsage(sessionId: string): {
    sent_today: number;
    daily_limit: number;
    remaining_today: number;
    sent_hour: number;
    hourly_limit: number;
  } {
    const db = sqliteClient.getDb();
    const { hourlyLimit, dailyLimit } = getRateLimits();
    const hourAgo = new Date(Date.now() - 3_600_000).toISOString();
    const dayAgo = new Date(Date.now() - 86_400_000).toISOString();

    const hRow = db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM notification_deliveries
         WHERE session_id = ? AND provider = 'gmail_api' AND status = 'sent' AND created_at >= ?`
      )
      .get(sessionId, hourAgo) as { cnt?: number } | undefined;
    const dRow = db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM notification_deliveries
         WHERE session_id = ? AND provider = 'gmail_api' AND status = 'sent' AND created_at >= ?`
      )
      .get(sessionId, dayAgo) as { cnt?: number } | undefined;

    const sentHour = Number(hRow?.cnt || 0);
    const sentToday = Number(dRow?.cnt || 0);
    return {
      sent_today: sentToday,
      daily_limit: dailyLimit,
      remaining_today: Math.max(0, dailyLimit - sentToday),
      sent_hour: sentHour,
      hourly_limit: hourlyLimit,
    };
  }

  isConnected(sessionId: string): boolean {
    if (!isGoogleSignedInSession(sessionId)) return false;
    const row = this.getConnectionRow(sessionId);
    return Boolean(
      row &&
        row.status === 'connected' &&
        (row.refresh_token_enc || row.access_token_enc) &&
        hasSendScope(row.scope)
    );
  }

  getConnectedEmail(sessionId: string): string | null {
    const row = this.getConnectionRow(sessionId);
    if (!row || row.status !== 'connected' || !row.gmail_email) return null;
    return String(row.gmail_email);
  }

  getPublicStatus(sessionId: string, requestOrigin?: string | null): GmailOAuthPublicStatus {
    const cfg = this.getConfigSummary(requestOrigin);
    const row = this.getConnectionRow(sessionId);
    const authRequired = !isGoogleSignedInSession(sessionId);
    const quota = this.getQuotaUsage(sessionId);

    let status: GmailOAuthStatus = 'not_configured';
    if (cfg.configured) {
      status = row?.status ? (String(row.status) as GmailOAuthStatus) : 'disconnected';
    } else if (row?.status && row.status !== 'disconnected') {
      status = String(row.status) as GmailOAuthStatus;
    }

    return {
      configured: cfg.configured,
      auth_required: authRequired,
      status,
      client_id_hint: clientIdHint(cfg.clientId),
      reuses_google_signin_client: cfg.reusedFirebaseConfig,
      redirect_uri: cfg.redirectUri,
      gmail_email: row?.gmail_email ? String(row.gmail_email) : null,
      has_refresh_token: Boolean(row?.refresh_token_enc),
      has_send_scope: hasSendScope(row?.scope),
      scope: row?.scope ? String(row.scope) : null,
      token_expiry: row?.token_expiry ? String(row.token_expiry) : null,
      connected_at: row?.connected_at ? String(row.connected_at) : null,
      last_verified_at: row?.last_verified_at ? String(row.last_verified_at) : null,
      last_error: row?.last_error ? String(row.last_error) : null,
      last_error_code: row?.last_error_code ? String(row.last_error_code) : null,
      missing_env_keys: cfg.missingEnvKeys,
      quota,
    };
  }

  createAuthorizationUrl(params: {
    sessionId: string;
    requestOrigin?: string | null;
    returnTo?: string;
  }): { ok: boolean; authUrl?: string; redirectUri?: string; error?: string; code?: string; status?: number } {
    if (!isGoogleSignedInSession(params.sessionId)) {
      return {
        ok: false,
        status: 401,
        code: 'GOOGLE_SIGNIN_REQUIRED',
        error: 'Sign in with Google first using the existing Sign in with Google button, then connect Gmail.',
      };
    }

    const cfg = this.getConfigSummary(params.requestOrigin);
    if (!cfg.configured) {
      return {
        ok: false,
        status: 503,
        code: 'GMAIL_OAUTH_NOT_CONFIGURED',
        error: `Gmail API OAuth is missing server environment variable(s): ${cfg.missingEnvKeys.join(', ')}.`,
      };
    }

    const db = sqliteClient.getDb();
    const rawState = crypto.randomBytes(32).toString('base64url');
    const stateHash = hashState(rawState);
    const codeVerifier = crypto.randomBytes(48).toString('base64url');
    const codeChallenge = base64Url(crypto.createHash('sha256').update(codeVerifier).digest());
    const ownerUid = params.sessionId.slice(5);
    const now = new Date();
    const expires = new Date(now.getTime() + STATE_TTL_MS);
    const returnTo = sanitizeReturnTo(params.returnTo);

    // Opportunistically clean expired state rows for this session
    db.prepare('DELETE FROM oauth_states WHERE session_id = ? AND expires_at < ?').run(
      params.sessionId,
      now.toISOString()
    );

    db.prepare(
      `INSERT INTO oauth_states (
        state_hash, session_id, owner_uid, redirect_uri, purpose, code_verifier_enc, return_to, expires_at, consumed_at, created_at
      ) VALUES (?, ?, ?, ?, 'gmail_send', ?, ?, ?, NULL, ?)`
    ).run(
      stateHash,
      params.sessionId,
      ownerUid,
      cfg.redirectUri,
      encryptToken(codeVerifier),
      returnTo,
      expires.toISOString(),
      now.toISOString()
    );

    const user = store.users.get(params.sessionId);
    const authUrl = new URL(GOOGLE_AUTH_ENDPOINT);
    authUrl.searchParams.set('client_id', cfg.clientId);
    authUrl.searchParams.set('redirect_uri', cfg.redirectUri);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('scope', OAUTH_SCOPES);
    // Incremental authorization: reuse existing Google account without forcing re-login
    authUrl.searchParams.set('include_granted_scopes', 'true');
    authUrl.searchParams.set('access_type', 'offline');
    authUrl.searchParams.set('prompt', 'consent');
    authUrl.searchParams.set('state', rawState);
    authUrl.searchParams.set('code_challenge', codeChallenge);
    authUrl.searchParams.set('code_challenge_method', 'S256');
    if (user?.email) {
      authUrl.searchParams.set('login_hint', user.email);
    }

    return { ok: true, authUrl: authUrl.toString(), redirectUri: cfg.redirectUri };
  }

  private recordConnectionError(
    sessionId: string,
    status: 'revoked' | 'expired' | 'error' | 'disconnected',
    errorCode: string,
    errorMessage: string,
    clearTokens = false
  ) {
    const db = sqliteClient.getDb();
    const now = new Date().toISOString();
    const ownerUid = sessionId.startsWith('user_') ? sessionId.slice(5) : null;
    const safeMsg = redactOAuthSecret(errorMessage);
    const existing = this.getConnectionRow(sessionId);

    if (!existing) {
      db.prepare(
        `INSERT INTO gmail_oauth_connections (
          session_id, owner_uid, gmail_email, access_token_enc, refresh_token_enc,
          scope, token_expiry, status, last_error, last_error_code, last_verified_at, connected_at, updated_at
        ) VALUES (?, ?, NULL, NULL, NULL, NULL, NULL, ?, ?, ?, NULL, NULL, ?)`
      ).run(sessionId, ownerUid, status, safeMsg, errorCode, now);
      return;
    }

    if (clearTokens) {
      db.prepare(
        `UPDATE gmail_oauth_connections
         SET access_token_enc = NULL, refresh_token_enc = NULL, scope = NULL, token_expiry = NULL,
             status = ?, last_error = ?, last_error_code = ?, updated_at = ?
         WHERE session_id = ?`
      ).run(status, safeMsg, errorCode, now, sessionId);
    } else {
      db.prepare(
        `UPDATE gmail_oauth_connections
         SET status = ?, last_error = ?, last_error_code = ?, updated_at = ?
         WHERE session_id = ?`
      ).run(status, safeMsg, errorCode, now, sessionId);
    }
  }

  async handleCallback(params: {
    sessionId: string;
    code?: string | null;
    state?: string | null;
    error?: string | null;
    errorDescription?: string | null;
  }): Promise<GmailOAuthCallbackResult> {
    const defaultReturn = '/notifications/settings';
    const rawState = String(params.state || '').trim();
    if (!rawState) {
      return {
        ok: false,
        outcome: 'invalid_state',
        returnTo: defaultReturn,
        errorCode: 'MISSING_OAUTH_STATE',
        errorMessage: 'Missing OAuth state parameter. Please try connecting Gmail again.',
      };
    }

    const db = sqliteClient.getDb();
    const stateRow = db
      .prepare('SELECT * FROM oauth_states WHERE state_hash = ?')
      .get(hashState(rawState)) as Record<string, any> | undefined;

    if (!stateRow || stateRow.purpose !== 'gmail_send') {
      return {
        ok: false,
        outcome: 'invalid_state',
        returnTo: defaultReturn,
        errorCode: 'INVALID_OAUTH_STATE',
        errorMessage: 'Invalid OAuth state. Please restart Gmail connection from Notification Settings.',
      };
    }

    const returnTo = sanitizeReturnTo(stateRow.return_to);
    const nowIso = new Date().toISOString();

    if (stateRow.consumed_at) {
      return {
        ok: false,
        outcome: 'invalid_state',
        returnTo,
        errorCode: 'REPLAYED_OAUTH_STATE',
        errorMessage: 'This Gmail authorization link has already been used.',
      };
    }

    if (new Date(String(stateRow.expires_at)).getTime() <= Date.now()) {
      return {
        ok: false,
        outcome: 'invalid_state',
        returnTo,
        errorCode: 'EXPIRED_OAUTH_STATE',
        errorMessage: 'Gmail authorization timed out. Please try connecting again.',
      };
    }

    // Bind callback strictly to the same signed-in user session
    if (
      !isGoogleSignedInSession(params.sessionId) ||
      stateRow.session_id !== params.sessionId ||
      stateRow.owner_uid !== params.sessionId.slice(5)
    ) {
      return {
        ok: false,
        outcome: 'invalid_state',
        returnTo,
        errorCode: 'OAUTH_SESSION_MISMATCH',
        errorMessage: 'Gmail authorization must complete in the same signed-in Kitchen Mate session.',
      };
    }

    // Consume state atomically to prevent replay
    const upd = db
      .prepare('UPDATE oauth_states SET consumed_at = ? WHERE state_hash = ? AND consumed_at IS NULL')
      .run(nowIso, stateRow.state_hash);
    if (!upd.changes) {
      return {
        ok: false,
        outcome: 'invalid_state',
        returnTo,
        errorCode: 'REPLAYED_OAUTH_STATE',
        errorMessage: 'This Gmail authorization link has already been used.',
      };
    }

    // Handle user denying Gmail permission cleanly (login remains unaffected)
    if (params.error) {
      const code = String(params.error).trim();
      const msg =
        code === 'access_denied'
          ? 'Gmail send permission was declined. Your Google Sign-In remains active.'
          : redactOAuthSecret(params.errorDescription || `Google authorization failed (${code}).`);
      this.recordConnectionError(params.sessionId, 'error', 'GMAIL_PERMISSION_DENIED', msg, false);
      return {
        ok: false,
        outcome: 'denied',
        returnTo,
        errorCode: 'GMAIL_PERMISSION_DENIED',
        errorMessage: msg,
      };
    }

    const code = String(params.code || '').trim();
    if (!code) {
      const msg = 'Missing authorization code from Google.';
      this.recordConnectionError(params.sessionId, 'error', 'MISSING_AUTH_CODE', msg, false);
      return { ok: false, outcome: 'error', returnTo, errorCode: 'MISSING_AUTH_CODE', errorMessage: msg };
    }

    const cfg = this.getConfigSummary();
    if (!cfg.configured) {
      const msg = `Server missing OAuth config: ${cfg.missingEnvKeys.join(', ')}.`;
      return { ok: false, outcome: 'error', returnTo, errorCode: 'GMAIL_OAUTH_NOT_CONFIGURED', errorMessage: msg };
    }

    const codeVerifier = decryptToken(stateRow.code_verifier_enc);
    const body = new URLSearchParams({
      code,
      client_id: cfg.clientId,
      client_secret: getClientSecret(),
      redirect_uri: String(stateRow.redirect_uri),
      grant_type: 'authorization_code',
    });
    if (codeVerifier) {
      body.set('code_verifier', codeVerifier);
    }

    let tokenData: any;
    try {
      const tokenRes = await this.fetchImpl(GOOGLE_TOKEN_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      });
      tokenData = await tokenRes.json().catch(() => ({}));
      if (!tokenRes.ok || !tokenData?.access_token) {
        const errCode = String(tokenData?.error || `HTTP_${tokenRes.status}`);
        const msg = redactOAuthSecret(
          tokenData?.error_description || `Token exchange failed (${errCode}).`
        );
        this.recordConnectionError(params.sessionId, 'error', 'TOKEN_EXCHANGE_FAILED', msg, false);
        return { ok: false, outcome: 'error', returnTo, errorCode: 'TOKEN_EXCHANGE_FAILED', errorMessage: msg };
      }
    } catch (err: any) {
      const msg = redactOAuthSecret(err);
      this.recordConnectionError(params.sessionId, 'error', 'TOKEN_EXCHANGE_NETWORK', msg, false);
      return { ok: false, outcome: 'error', returnTo, errorCode: 'TOKEN_EXCHANGE_NETWORK', errorMessage: msg };
    }

    const grantedScope = String(tokenData.scope || '');
    if (!hasSendScope(grantedScope)) {
      const msg = 'Gmail send permission was not granted. Please allow "Send email on your behalf" to enable Gmail alerts.';
      this.recordConnectionError(params.sessionId, 'error', 'MISSING_GMAIL_SEND_SCOPE', msg, false);
      return { ok: false, outcome: 'missing_scope', returnTo, errorCode: 'MISSING_GMAIL_SEND_SCOPE', errorMessage: msg };
    }

    // Fetch authorized Google email using the OAuth ACCESS token (never the Firebase ID token)
    let authorizedEmail: string | null = null;
    try {
      const uiRes = await this.fetchImpl(GOOGLE_USERINFO_ENDPOINT, {
        headers: { Authorization: `Bearer ${tokenData.access_token}` },
      });
      if (uiRes.ok) {
        const info: any = await uiRes.json().catch(() => ({}));
        if (info?.email && typeof info.email === 'string' && info.email_verified !== false) {
          authorizedEmail = info.email.trim().toLowerCase();
        }
      }
    } catch {
      // Non-fatal; fallback to checking existing user profile below if Google userinfo temporarily fails
    }

    const user = store.users.get(params.sessionId);
    const signedInEmail = user?.email ? user.email.trim().toLowerCase() : null;
    if (authorizedEmail && signedInEmail && authorizedEmail !== signedInEmail) {
      // Revoke the mismatched token so we never hold authorization for a different Google account
      void this.revokeTokenBestEffort(String(tokenData.refresh_token || tokenData.access_token));
      const msg = `Please authorize the same Google account you are signed in with (${signedInEmail}).`;
      this.recordConnectionError(params.sessionId, 'error', 'GMAIL_ACCOUNT_MISMATCH', msg, false);
      return { ok: false, outcome: 'mismatch', returnTo, errorCode: 'GMAIL_ACCOUNT_MISMATCH', errorMessage: msg };
    }

    const existing = this.getConnectionRow(params.sessionId);
    const accessTokenEnc = encryptToken(String(tokenData.access_token));
    const refreshTokenEnc = tokenData.refresh_token
      ? encryptToken(String(tokenData.refresh_token))
      : existing?.refresh_token_enc
      ? String(existing.refresh_token_enc)
      : null;

    if (!refreshTokenEnc) {
      const msg = 'Google did not return a refresh token. Please remove Kitchen Mate from your Google Account permissions and reconnect.';
      this.recordConnectionError(params.sessionId, 'error', 'MISSING_REFRESH_TOKEN', msg, false);
      return { ok: false, outcome: 'error', returnTo, errorCode: 'MISSING_REFRESH_TOKEN', errorMessage: msg };
    }

    const expiresInSec = Number(tokenData.expires_in || 3600);
    const tokenExpiryIso = new Date(Date.now() + Math.max(60, expiresInSec) * 1000).toISOString();
    const gmailEmail = authorizedEmail || signedInEmail || existing?.gmail_email || null;
    const ownerUid = params.sessionId.slice(5);
    const { dailyLimit } = getRateLimits();

    db.prepare(
      `INSERT INTO gmail_oauth_connections (
        session_id, owner_uid, gmail_email, access_token_enc, refresh_token_enc,
        scope, token_expiry, status, last_error, last_error_code, daily_quota_limit,
        last_verified_at, connected_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'connected', NULL, NULL, ?, ?, ?, ?)
      ON CONFLICT(session_id) DO UPDATE SET
        owner_uid = excluded.owner_uid,
        gmail_email = excluded.gmail_email,
        access_token_enc = excluded.access_token_enc,
        refresh_token_enc = excluded.refresh_token_enc,
        scope = excluded.scope,
        token_expiry = excluded.token_expiry,
        status = 'connected',
        last_error = NULL,
        last_error_code = NULL,
        daily_quota_limit = excluded.daily_quota_limit,
        last_verified_at = excluded.last_verified_at,
        connected_at = excluded.connected_at,
        updated_at = excluded.updated_at`
    ).run(
      params.sessionId,
      ownerUid,
      gmailEmail,
      accessTokenEnc,
      refreshTokenEnc,
      grantedScope,
      tokenExpiryIso,
      dailyLimit,
      nowIso,
      nowIso,
      nowIso
    );

    return { ok: true, outcome: 'connected', gmailEmail, returnTo };
  }

  private async refreshAccessTokenLocked(
    sessionId: string
  ): Promise<{ ok: boolean; accessToken?: string; errorCode?: string; errorMessage?: string }> {
    const row = this.getConnectionRow(sessionId);
    if (!row || row.status === 'disconnected') {
      return { ok: false, errorCode: 'GMAIL_NOT_CONNECTED', errorMessage: 'Gmail notifications are not connected.' };
    }
    const refreshToken = decryptToken(row.refresh_token_enc);
    if (!refreshToken) {
      this.recordConnectionError(
        sessionId,
        'expired',
        'MISSING_REFRESH_TOKEN',
        'Gmail authorization expired. Please reconnect Gmail in Notification Settings.',
        true
      );
      return {
        ok: false,
        errorCode: 'MISSING_REFRESH_TOKEN',
        errorMessage: 'Gmail authorization expired. Please reconnect Gmail.',
      };
    }

    const cfg = this.getConfigSummary();
    if (!cfg.configured) {
      return {
        ok: false,
        errorCode: 'GMAIL_OAUTH_NOT_CONFIGURED',
        errorMessage: `Missing server config: ${cfg.missingEnvKeys.join(', ')}.`,
      };
    }

    const body = new URLSearchParams({
      client_id: cfg.clientId,
      client_secret: getClientSecret(),
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    });

    try {
      const res = await this.fetchImpl(GOOGLE_TOKEN_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      });
      const data: any = await res.json().catch(() => ({}));
      if (!res.ok || !data?.access_token) {
        const errType = String(data?.error || `HTTP_${res.status}`);
        if (errType === 'invalid_grant' || res.status === 400 || res.status === 401) {
          const msg = 'Gmail permission was revoked or expired. Please reconnect Gmail in Notification Settings.';
          this.recordConnectionError(sessionId, 'revoked', 'GMAIL_TOKEN_REVOKED', msg, true);
          return { ok: false, errorCode: 'GMAIL_TOKEN_REVOKED', errorMessage: msg };
        }
        const msg = redactOAuthSecret(data?.error_description || `Token refresh failed (${errType}).`, [refreshToken]);
        this.recordConnectionError(sessionId, 'error', 'GMAIL_REFRESH_FAILED', msg, false);
        return { ok: false, errorCode: 'GMAIL_REFRESH_FAILED', errorMessage: msg };
      }

      const db = sqliteClient.getDb();
      const nowIso = new Date().toISOString();
      const expiresInSec = Number(data.expires_in || 3600);
      const nextExpiry = new Date(Date.now() + Math.max(60, expiresInSec) * 1000).toISOString();
      const nextAccessEnc = encryptToken(String(data.access_token));
      const nextRefreshEnc = data.refresh_token ? encryptToken(String(data.refresh_token)) : row.refresh_token_enc;
      const nextScope = data.scope ? String(data.scope) : row.scope;

      db.prepare(
        `UPDATE gmail_oauth_connections
         SET access_token_enc = ?, refresh_token_enc = ?, scope = ?, token_expiry = ?,
             status = 'connected', last_error = NULL, last_error_code = NULL, updated_at = ?
         WHERE session_id = ?`
      ).run(nextAccessEnc, nextRefreshEnc, nextScope, nextExpiry, nowIso, sessionId);

      return { ok: true, accessToken: String(data.access_token) };
    } catch (err: any) {
      const msg = redactOAuthSecret(err, [refreshToken]);
      return { ok: false, errorCode: 'GMAIL_REFRESH_NETWORK', errorMessage: msg };
    }
  }

  async getValidAccessToken(
    sessionId: string,
    forceRefresh = false
  ): Promise<{ ok: boolean; accessToken?: string; errorCode?: string; errorMessage?: string }> {
    const row = this.getConnectionRow(sessionId);
    if (!row || row.status === 'disconnected') {
      return { ok: false, errorCode: 'GMAIL_NOT_CONNECTED', errorMessage: 'Gmail notifications are not connected.' };
    }
    if (row.status === 'revoked') {
      return {
        ok: false,
        errorCode: 'GMAIL_TOKEN_REVOKED',
        errorMessage: 'Gmail access was revoked. Please reconnect Gmail in Notification Settings.',
      };
    }

    if (!forceRefresh && row.access_token_enc && row.token_expiry) {
      const expiresMs = new Date(String(row.token_expiry)).getTime();
      if (Number.isFinite(expiresMs) && expiresMs > Date.now() + TOKEN_REFRESH_BUFFER_MS) {
        const cached = decryptToken(row.access_token_enc);
        if (cached) return { ok: true, accessToken: cached };
      }
    }

    // Single-flight lock prevents duplicate concurrent refresh requests
    const inflight = this.refreshLocks.get(sessionId);
    if (inflight) return inflight;

    const promise = this.refreshAccessTokenLocked(sessionId).finally(() => {
      this.refreshLocks.delete(sessionId);
    });
    this.refreshLocks.set(sessionId, promise);
    return promise;
  }

  private async revokeTokenBestEffort(token: string): Promise<void> {
    if (!token) return;
    try {
      await this.fetchImpl(GOOGLE_REVOKE_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token }).toString(),
      });
    } catch {
      // Best-effort revocation; local tokens are still wiped securely
    }
  }

  async disconnect(sessionId: string): Promise<{ ok: boolean; revokedRemote: boolean }> {
    const row = this.getConnectionRow(sessionId);
    let revokedRemote = false;

    if (row) {
      const tokenToRevoke = decryptToken(row.refresh_token_enc) || decryptToken(row.access_token_enc);
      if (tokenToRevoke) {
        try {
          const res = await this.fetchImpl(GOOGLE_REVOKE_ENDPOINT, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ token: tokenToRevoke }).toString(),
          });
          revokedRemote = res.ok;
        } catch {
          revokedRemote = false;
        }
      }

      const db = sqliteClient.getDb();
      db.prepare(
        `UPDATE gmail_oauth_connections
         SET access_token_enc = NULL, refresh_token_enc = NULL, scope = NULL, token_expiry = NULL,
             status = 'disconnected', last_error = NULL, last_error_code = NULL, updated_at = ?
         WHERE session_id = ?`
      ).run(new Date().toISOString(), sessionId);
    }

    // Leave Google Sign-In session completely intact; only reset sender mode if it forced gmail_api
    const db = sqliteClient.getDb();
    db.prepare(
      `UPDATE notification_preferences SET email_sender_mode = 'auto', updated_at = ?
       WHERE session_id = ? AND email_sender_mode = 'gmail_api'`
    ).run(new Date().toISOString(), sessionId);

    return { ok: true, revokedRemote };
  }

  async sendEmail(input: GmailOAuthSendInput): Promise<GmailOAuthSendResult> {
    if (!isGoogleSignedInSession(input.sessionId)) {
      return {
        ok: false,
        status: 'skipped_unconfigured',
        provider: 'gmail_api',
        errorCode: 'GOOGLE_SIGNIN_REQUIRED',
        errorMessage: 'Sign in with Google and connect Gmail to send via Gmail API.',
        retryable: false,
      };
    }

    const row = this.getConnectionRow(input.sessionId);
    if (!row || row.status === 'disconnected') {
      return {
        ok: false,
        status: 'skipped_unconfigured',
        provider: 'gmail_api',
        errorCode: 'GMAIL_NOT_CONNECTED',
        errorMessage: 'Gmail notifications are not connected.',
        retryable: false,
      };
    }

    if (!hasSendScope(row.scope)) {
      return {
        ok: false,
        status: 'failed',
        provider: 'gmail_api',
        errorCode: 'GMAIL_PERMISSION_DENIED',
        errorMessage: 'Missing gmail.send permission. Please reconnect Gmail.',
        retryable: false,
      };
    }

    // Respect free personal Gmail sending caps
    const quota = this.getQuotaUsage(input.sessionId);
    if (quota.sent_hour >= quota.hourly_limit) {
      return {
        ok: false,
        status: 'retrying',
        provider: 'gmail_api',
        errorCode: 'GMAIL_HOURLY_LIMIT',
        errorMessage: `Hourly Gmail sending limit reached (${quota.sent_hour}/${quota.hourly_limit}). Will retry automatically.`,
        retryable: true,
      };
    }
    if (quota.sent_today >= quota.daily_limit) {
      return {
        ok: false,
        status: 'failed',
        provider: 'gmail_api',
        errorCode: 'GMAIL_DAILY_QUOTA_EXCEEDED',
        errorMessage: `Daily Gmail sending limit reached (${quota.sent_today}/${quota.daily_limit}) to respect free Gmail limits.`,
        retryable: false,
      };
    }

    const fromEmail = String(row.gmail_email || store.users.get(input.sessionId)?.email || '');
    const fromHeader = fromEmail ? `Kitchen Mate <${fromEmail}>` : 'Kitchen Mate <me>';
    const raw = buildMimeMessage({
      from: fromHeader,
      to: input.to,
      subject: input.subject,
      text: input.text,
      html: input.html,
      headers: input.headers,
    });

    const attemptSend = async (accessToken: string) => {
      const res = await this.fetchImpl(GMAIL_SEND_ENDPOINT, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ raw }),
      });
      const data: any = await res.json().catch(() => ({}));
      return { res, data };
    };

    let tokenRes = await this.getValidAccessToken(input.sessionId, false);
    if (!tokenRes.ok || !tokenRes.accessToken) {
      const retryable = tokenRes.errorCode === 'GMAIL_REFRESH_NETWORK';
      return {
        ok: false,
        status: retryable ? 'retrying' : 'failed',
        provider: 'gmail_api',
        fromEmail: fromEmail || undefined,
        errorCode: tokenRes.errorCode || 'GMAIL_TOKEN_ERROR',
        errorMessage: tokenRes.errorMessage || 'Unable to obtain Gmail access token.',
        retryable,
      };
    }

    try {
      let { res, data } = await attemptSend(tokenRes.accessToken);
      // Retry once after force-refreshing token if Google rejected it with 401
      if (res.status === 401) {
        tokenRes = await this.getValidAccessToken(input.sessionId, true);
        if (!tokenRes.ok || !tokenRes.accessToken) {
          return {
            ok: false,
            status: 'failed',
            provider: 'gmail_api',
            fromEmail: fromEmail || undefined,
            errorCode: tokenRes.errorCode || 'GMAIL_TOKEN_EXPIRED',
            errorMessage: tokenRes.errorMessage || 'Gmail access token expired. Please reconnect Gmail.',
            retryable: false,
          };
        }
        ({ res, data } = await attemptSend(tokenRes.accessToken));
      }

      if (res.ok) {
        const db = sqliteClient.getDb();
        db.prepare(
          `UPDATE gmail_oauth_connections
           SET status = 'connected', last_error = NULL, last_error_code = NULL, last_verified_at = ?, updated_at = ?
           WHERE session_id = ?`
        ).run(new Date().toISOString(), new Date().toISOString(), input.sessionId);

        return {
          ok: true,
          status: 'sent',
          provider: 'gmail_api',
          fromEmail: fromEmail || undefined,
          messageId: data?.id ? String(data.id) : null,
          retryable: false,
        };
      }

      const reason = String(data?.error?.errors?.[0]?.reason || data?.error?.status || '');
      const rawMsg = redactOAuthSecret(data?.error?.message || `Gmail API HTTP ${res.status}`, [
        tokenRes.accessToken,
      ]);

      if (res.status === 401) {
        this.recordConnectionError(
          input.sessionId,
          'expired',
          'GMAIL_TOKEN_EXPIRED',
          'Gmail authorization expired. Please reconnect Gmail.',
          true
        );
        return {
          ok: false,
          status: 'failed',
          provider: 'gmail_api',
          fromEmail: fromEmail || undefined,
          errorCode: 'GMAIL_TOKEN_EXPIRED',
          errorMessage: 'Gmail authorization expired. Please reconnect Gmail.',
          retryable: false,
        };
      }

      if (res.status === 403 && /insufficientPermissions|PERMISSION_DENIED|ACCESS_TOKEN_SCOPE/i.test(`${reason} ${rawMsg}`)) {
        this.recordConnectionError(
          input.sessionId,
          'error',
          'GMAIL_PERMISSION_DENIED',
          'Gmail send permission missing or revoked. Please reconnect Gmail.',
          false
        );
        return {
          ok: false,
          status: 'failed',
          provider: 'gmail_api',
          fromEmail: fromEmail || undefined,
          errorCode: 'GMAIL_PERMISSION_DENIED',
          errorMessage: 'Gmail send permission missing or revoked. Please reconnect Gmail.',
          retryable: false,
        };
      }

      if (res.status === 403 && /dailyLimitExceeded|quotaExceeded/i.test(`${reason} ${rawMsg}`)) {
        this.recordConnectionError(input.sessionId, 'error', 'GMAIL_QUOTA_EXCEEDED', rawMsg, false);
        return {
          ok: false,
          status: 'failed',
          provider: 'gmail_api',
          fromEmail: fromEmail || undefined,
          errorCode: 'GMAIL_QUOTA_EXCEEDED',
          errorMessage: 'Google Gmail daily sending quota exceeded. Try again tomorrow.',
          retryable: false,
        };
      }

      if (res.status === 429 || /rateLimitExceeded|userRateLimitExceeded/i.test(reason)) {
        return {
          ok: false,
          status: 'retrying',
          provider: 'gmail_api',
          fromEmail: fromEmail || undefined,
          errorCode: 'GMAIL_RATE_LIMITED',
          errorMessage: 'Gmail API rate limit reached; retrying automatically.',
          retryable: true,
        };
      }

      const retryable = res.status >= 500;
      return {
        ok: false,
        status: retryable ? 'retrying' : 'failed',
        provider: 'gmail_api',
        fromEmail: fromEmail || undefined,
        errorCode: reason || `GMAIL_HTTP_${res.status}`,
        errorMessage: rawMsg,
        retryable,
      };
    } catch (err: any) {
      return {
        ok: false,
        status: 'retrying',
        provider: 'gmail_api',
        fromEmail: fromEmail || undefined,
        errorCode: 'GMAIL_NETWORK_ERROR',
        errorMessage: redactOAuthSecret(err, [tokenRes.accessToken]),
        retryable: true,
      };
    }
  }
}

export const gmailOAuthService = new GmailOAuthService();
