import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

process.env.KM_NO_LISTEN = '1';

const { app } = await import('../server.js');
const { sqliteClient } = await import('../src/db/sqliteClient.js');
const { store } = await import('../src/store.js');
const { registerSessionRecord, signSessionId, deriveCsrfToken, isSessionActiveInDb } = await import(
  '../src/security/sessionAuth.js'
);
const { gmailOAuthService, GMAIL_SEND_SCOPE } = await import(
  '../src/notifications/GmailOAuthService.js'
);
const { notificationEmailService } = await import(
  '../src/notifications/NotificationEmailService.js'
);
const { notificationEventService } = await import(
  '../src/notifications/NotificationEventService.js'
);
const { notificationPreferenceService } = await import(
  '../src/notifications/NotificationPreferenceService.js'
);
const { emailTransportManager } = await import('../src/email/emailTransport.js');

const ENV_KEYS = [
  'GOOGLE_OAUTH_CLIENT_ID',
  'GOOGLE_CLIENT_ID',
  'GOOGLE_OAUTH_CLIENT_SECRET',
  'GOOGLE_CLIENT_SECRET',
  'GOOGLE_OAUTH_REDIRECT_URI',
  'GMAIL_TOKEN_ENCRYPTION_KEY',
  'GMAIL_API_MAX_PER_HOUR',
  'GMAIL_API_MAX_PER_DAY',
  'SECRET_KEY',
];

const savedEnv: Record<string, string | undefined> = {};
let server: http.Server;
let baseUrl = '';

const TEST_SECRET = 'test_oauth_client_secret_9876543210_supersecret';
const TEST_ENC_KEY = 'test_gmail_enc_key_0123456789abcdef_strong';
const TEST_ACCESS_TOKEN = 'ya29.test_access_token_alpha_111222333';
const TEST_ACCESS_TOKEN_2 = 'ya29.test_access_token_beta_444555666';
const TEST_REFRESH_TOKEN = '1//test_refresh_token_secret_777888999';
const TEST_REFRESH_TOKEN_ROTATED = '1//test_refresh_token_rotated_000111222';

const FIREBASE_CFG = JSON.parse(
  fs.readFileSync(path.join(process.cwd(), 'firebase-applet-config.json'), 'utf8')
);
const EXPECTED_CLIENT_ID = String(FIREBASE_CFG.oAuthClientId);

function createSignedUserSession(uid: string, email: string) {
  const sid = `user_${uid}`;
  store.resetSession(sid);
  store.ensureUserSession(sid);
  const profile = store.users.get(sid)!;
  profile.email = email;
  profile.email_verified = true;
  profile.name = `User ${uid}`;
  store.persistSessionToDb(sid);
  registerSessionRecord({ sessionId: sid, kind: 'firebase', ownerUid: uid });
  notificationPreferenceService.syncVerifiedAccountEmail({
    sessionId: sid,
    ownerUid: uid,
    email,
    emailVerified: true,
  });
  return {
    sid,
    cookie: `km_session_id=${signSessionId(sid)}`,
    csrf: deriveCsrfToken(sid),
  };
}

function makeMockJsonResponse(status: number, body: Record<string, any>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

async function reqApi(
  route: string,
  options: {
    method?: string;
    body?: any;
    cookie?: string;
    csrf?: string;
    headers?: Record<string, string>;
    redirect?: 'manual' | 'follow';
  } = {}
) {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(options.headers || {}),
  };
  if (options.cookie) headers.Cookie = options.cookie;
  if (options.csrf) headers['x-csrf-token'] = options.csrf;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${route}`, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    redirect: options.redirect || 'follow',
  });
  const text = await res.text();
  let json: any = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json, text, headers: res.headers };
}

test.before(async () => {
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
  process.env.SECRET_KEY = 'test_server_secret_key_for_hmac_1234567890';
  process.env.GMAIL_TOKEN_ENCRYPTION_KEY = TEST_ENC_KEY;
  delete process.env.GOOGLE_OAUTH_CLIENT_ID;
  delete process.env.GOOGLE_CLIENT_ID;
  delete process.env.GOOGLE_OAUTH_REDIRECT_URI;
  delete process.env.GMAIL_API_MAX_PER_HOUR;
  delete process.env.GMAIL_API_MAX_PER_DAY;
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as any;
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

test.after(async () => {
  gmailOAuthService.setFetchImpl(null);
  emailTransportManager.setTestTransport(null);
  notificationEmailService.setTestTransport(null);
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

test('OAUTH-01. Migration 009 registers PKCE, return_to, error_code & daily_quota_limit columns', () => {
  const migs = sqliteClient.getAppliedMigrations();
  assert.ok(migs.some((m) => m.version === 9 && m.name === '009_gmail_api_oauth'));

  const db = sqliteClient.getDb();
  const stateCols = (db.prepare(`PRAGMA table_info(oauth_states)`).all() as any[]).map((c) => c.name);
  assert.ok(stateCols.includes('code_verifier_enc'));
  assert.ok(stateCols.includes('return_to'));

  const connCols = (db.prepare(`PRAGMA table_info(gmail_oauth_connections)`).all() as any[]).map(
    (c) => c.name
  );
  assert.ok(connCols.includes('last_error_code'));
  assert.ok(connCols.includes('daily_quota_limit'));
});

test('OAUTH-02. Reuses existing Firebase OAuth Client ID and keeps Google login free of Gmail scopes', async () => {
  delete process.env.GOOGLE_OAUTH_CLIENT_SECRET;
  delete process.env.GOOGLE_CLIENT_SECRET;

  const user = createSignedUserSession('oauth_reuse_1', 'alice@example.com');
  const st = await reqApi('/api/notifications/gmail/oauth/status', { cookie: user.cookie });
  assert.equal(st.status, 200);
  assert.equal(st.json.gmail_api.configured, false);
  assert.equal(st.json.gmail_api.status, 'not_configured');
  assert.equal(st.json.gmail_api.reuses_google_signin_client, true);
  assert.ok(st.json.gmail_api.missing_env_keys.includes('GOOGLE_OAUTH_CLIENT_SECRET'));
  assert.ok(st.json.gmail_api.client_id_hint.startsWith(EXPECTED_CLIENT_ID.slice(0, 10)));

  // Connect returns 503 honestly until server secret is configured
  const conn = await reqApi('/api/notifications/gmail/connect?json=1', { cookie: user.cookie });
  assert.equal(conn.status, 503);
  assert.equal(conn.json.code, 'GMAIL_OAUTH_NOT_CONFIGURED');

  // Login module stays strictly separate from Gmail API send scope
  const firebaseClientSrc = fs.readFileSync(
    path.join(process.cwd(), 'src', 'client', 'firebaseClient.ts'),
    'utf8'
  );
  assert.ok(!firebaseClientSrc.includes('gmail.send'));
  assert.ok(!firebaseClientSrc.includes('GMAIL_SEND_SCOPE'));
});

test('OAUTH-03. Blocks guest sessions and generates incremental PKCE S256 OAuth URL with hashed state', async () => {
  process.env.GOOGLE_OAUTH_CLIENT_SECRET = TEST_SECRET;

  const guestRes = await reqApi('/api/notifications/gmail/connect?json=1', {
    cookie: `km_session_id=${signSessionId('guest_unauth_01')}`,
  });
  assert.equal(guestRes.status, 401);
  assert.equal(guestRes.json.code, 'GOOGLE_SIGNIN_REQUIRED');

  const user = createSignedUserSession('oauth_pkce_1', 'alice.pkce@gmail.com');
  const res = await reqApi('/api/notifications/gmail/connect?json=1', { cookie: user.cookie });
  assert.equal(res.status, 200);
  assert.equal(res.json.success, true);

  const authUrl = new URL(res.json.auth_url);
  assert.equal(authUrl.origin, 'https://accounts.google.com');
  assert.equal(authUrl.searchParams.get('client_id'), EXPECTED_CLIENT_ID);
  assert.equal(authUrl.searchParams.get('include_granted_scopes'), 'true');
  assert.equal(authUrl.searchParams.get('access_type'), 'offline');
  assert.equal(authUrl.searchParams.get('prompt'), 'consent');
  assert.equal(authUrl.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(authUrl.searchParams.get('login_hint'), 'alice.pkce@gmail.com');
  assert.ok((authUrl.searchParams.get('scope') || '').includes(GMAIL_SEND_SCOPE));

  const rawState = authUrl.searchParams.get('state') || '';
  assert.ok(rawState.length >= 20);
  const db = sqliteClient.getDb();
  const rawMatch = db.prepare(`SELECT * FROM oauth_states WHERE state_hash = ?`).get(rawState);
  assert.equal(rawMatch, undefined, 'Raw state must never be stored in SQLite');

  const hashedState = crypto.createHash('sha256').update(rawState).digest('hex');
  const row = db.prepare(`SELECT * FROM oauth_states WHERE state_hash = ?`).get(hashedState) as any;
  assert.ok(row);
  assert.equal(row.session_id, user.sid);
  assert.equal(row.owner_uid, 'oauth_pkce_1');
  assert.ok(String(row.code_verifier_enc).startsWith('v1:'), 'PKCE verifier must be AES-256-GCM encrypted');
});

test('OAUTH-04. Callback validates state, expiry, replay, session mismatch, denial, scope & account match', async () => {
  process.env.GOOGLE_OAUTH_CLIENT_SECRET = TEST_SECRET;
  const alice = createSignedUserSession('oauth_cb_alice', 'alice@gmail.com');
  const bob = createSignedUserSession('oauth_cb_bob', 'bob@gmail.com');

  // 1. Missing state
  const missing = await reqApi('/api/notifications/gmail/callback', {
    cookie: alice.cookie,
    redirect: 'manual',
  });
  assert.equal(missing.status, 302);
  assert.ok((missing.headers.get('location') || '').includes('gmail_oauth=invalid_state'));

  // 2. Session mismatch (Bob replays Alice's state)
  const start1 = await reqApi('/api/notifications/gmail/connect?json=1', { cookie: alice.cookie });
  const state1 = new URL(start1.json.auth_url).searchParams.get('state')!;
  const mismatchSid = await reqApi(`/api/notifications/gmail/callback?state=${encodeURIComponent(state1)}&code=abc`, {
    cookie: bob.cookie,
    redirect: 'manual',
  });
  assert.equal(mismatchSid.status, 302);
  assert.ok((mismatchSid.headers.get('location') || '').includes('gmail_oauth=invalid_state'));

  // 3. Expired state
  const expiredHash = crypto.createHash('sha256').update(state1).digest('hex');
  sqliteClient
    .getDb()
    .prepare(`UPDATE oauth_states SET expires_at = ? WHERE state_hash = ?`)
    .run(new Date(Date.now() - 60_000).toISOString(), expiredHash);
  const expRes = await reqApi(`/api/notifications/gmail/callback?state=${encodeURIComponent(state1)}&code=abc`, {
    cookie: alice.cookie,
    redirect: 'manual',
  });
  assert.ok((expRes.headers.get('location') || '').includes('timed+out') || (expRes.headers.get('location') || '').includes('invalid_state'));

  // 4. User denial leaves Google Sign-In active
  const start2 = await reqApi('/api/notifications/gmail/connect?json=1', { cookie: alice.cookie });
  const state2 = new URL(start2.json.auth_url).searchParams.get('state')!;
  const denied = await reqApi(
    `/api/notifications/gmail/callback?state=${encodeURIComponent(state2)}&error=access_denied`,
    { cookie: alice.cookie, redirect: 'manual' }
  );
  assert.equal(denied.status, 302);
  assert.ok((denied.headers.get('location') || '').includes('gmail_oauth=denied'));
  assert.equal(isSessionActiveInDb(alice.sid).active, true);

  // 5. Replayed state rejected
  const replay = await reqApi(
    `/api/notifications/gmail/callback?state=${encodeURIComponent(state2)}&code=late`,
    { cookie: alice.cookie, redirect: 'manual' }
  );
  assert.ok((replay.headers.get('location') || '').includes('gmail_oauth=invalid_state'));

  // 6. Missing gmail.send scope rejected
  gmailOAuthService.setFetchImpl(async (input) => {
    const url = String(input);
    if (url.includes('oauth2.googleapis.com/token')) {
      return makeMockJsonResponse(200, {
        access_token: TEST_ACCESS_TOKEN,
        refresh_token: TEST_REFRESH_TOKEN,
        expires_in: 3600,
        scope: 'openid email',
      });
    }
    return makeMockJsonResponse(404, {});
  });
  const start3 = await reqApi('/api/notifications/gmail/connect?json=1', { cookie: alice.cookie });
  const state3 = new URL(start3.json.auth_url).searchParams.get('state')!;
  const noScope = await reqApi(
    `/api/notifications/gmail/callback?state=${encodeURIComponent(state3)}&code=no_scope`,
    { cookie: alice.cookie, redirect: 'manual' }
  );
  assert.ok((noScope.headers.get('location') || '').includes('gmail_oauth=missing_scope'));

  // 7. Account mismatch triggers remote revoke and rejects connection
  let revokedTokenSeen = '';
  gmailOAuthService.setFetchImpl(async (input, init) => {
    const url = String(input);
    if (url.includes('oauth2.googleapis.com/token')) {
      return makeMockJsonResponse(200, {
        access_token: TEST_ACCESS_TOKEN,
        refresh_token: TEST_REFRESH_TOKEN,
        expires_in: 3600,
        scope: `openid email ${GMAIL_SEND_SCOPE}`,
      });
    }
    if (url.includes('userinfo')) {
      return makeMockJsonResponse(200, { email: 'stranger@gmail.com', email_verified: true });
    }
    if (url.includes('oauth2.googleapis.com/revoke')) {
      revokedTokenSeen = String(init?.body || '');
      return makeMockJsonResponse(200, {});
    }
    return makeMockJsonResponse(404, {});
  });
  const start4 = await reqApi('/api/notifications/gmail/connect?json=1', { cookie: alice.cookie });
  const state4 = new URL(start4.json.auth_url).searchParams.get('state')!;
  const mismatchEmail = await reqApi(
    `/api/notifications/gmail/callback?state=${encodeURIComponent(state4)}&code=wrong_acct`,
    { cookie: alice.cookie, redirect: 'manual' }
  );
  assert.ok((mismatchEmail.headers.get('location') || '').includes('gmail_oauth=mismatch'));
  assert.ok(revokedTokenSeen.includes(encodeURIComponent(TEST_REFRESH_TOKEN)));
});

test('OAUTH-05. Encrypts tokens at rest, hides secrets from APIs, sends test email & tracks quota', async () => {
  process.env.GOOGLE_OAUTH_CLIENT_SECRET = TEST_SECRET;
  const user = createSignedUserSession('oauth_happy_1', 'chef.alice@gmail.com');

  let sentRawMime = '';
  let sentAuthHeader = '';
  let capturedCodeVerifier = '';

  gmailOAuthService.setFetchImpl(async (input, init) => {
    const url = String(input);
    if (url.includes('oauth2.googleapis.com/token')) {
      const form = new URLSearchParams(String(init?.body || ''));
      capturedCodeVerifier = form.get('code_verifier') || '';
      assert.equal(form.get('client_id'), EXPECTED_CLIENT_ID);
      assert.equal(form.get('client_secret'), TEST_SECRET);
      return makeMockJsonResponse(200, {
        access_token: TEST_ACCESS_TOKEN,
        refresh_token: TEST_REFRESH_TOKEN,
        expires_in: 3600,
        scope: `openid email ${GMAIL_SEND_SCOPE}`,
      });
    }
    if (url.includes('userinfo')) {
      return makeMockJsonResponse(200, { email: 'chef.alice@gmail.com', email_verified: true });
    }
    if (url.includes('gmail.googleapis.com/gmail/v1/users/me/messages/send')) {
      sentAuthHeader = String((init?.headers as any)?.Authorization || '');
      const parsed = JSON.parse(String(init?.body || '{}'));
      sentRawMime = Buffer.from(parsed.raw, 'base64url').toString('utf8');
      return makeMockJsonResponse(200, { id: 'gmail_msg_001' });
    }
    return makeMockJsonResponse(404, {});
  });

  const start = await reqApi('/api/notifications/gmail/connect?json=1', { cookie: user.cookie });
  const state = new URL(start.json.auth_url).searchParams.get('state')!;
  const cb = await reqApi(
    `/api/notifications/gmail/callback?state=${encodeURIComponent(state)}&code=valid_code_123`,
    { cookie: user.cookie, redirect: 'manual' }
  );
  assert.equal(cb.status, 302);
  assert.ok((cb.headers.get('location') || '').includes('gmail_oauth=connected'));
  assert.ok(capturedCodeVerifier.length >= 20, 'PKCE code_verifier must be sent to Google token endpoint');

  // Verify encrypted at rest in SQLite
  const row = sqliteClient
    .getDb()
    .prepare(`SELECT * FROM gmail_oauth_connections WHERE session_id = ?`)
    .get(user.sid) as any;
  assert.equal(row.status, 'connected');
  assert.equal(row.gmail_email, 'chef.alice@gmail.com');
  assert.ok(String(row.access_token_enc).startsWith('v1:'));
  assert.ok(String(row.refresh_token_enc).startsWith('v1:'));
  assert.ok(!JSON.stringify(row).includes(TEST_ACCESS_TOKEN));
  assert.ok(!JSON.stringify(row).includes(TEST_REFRESH_TOKEN));

  // Verify zero token/secret leak in public API responses
  for (const route of [
    '/api/notifications/preferences',
    '/api/notifications/gmail/status',
    '/api/notifications/gmail/oauth/status',
  ]) {
    const r = await reqApi(route, { cookie: user.cookie });
    assert.equal(r.status, 200);
    assert.ok(!r.text.includes(TEST_ACCESS_TOKEN));
    assert.ok(!r.text.includes(TEST_REFRESH_TOKEN));
    assert.ok(!r.text.includes(TEST_SECRET));
    assert.equal(r.json.gmail_api?.status || r.json.providers?.gmail_api?.status, 'connected');
  }

  // Send Test Email via Gmail API
  const testRes = await reqApi('/api/notifications/gmail/oauth/test', {
    method: 'POST',
    cookie: user.cookie,
    csrf: user.csrf,
  });
  assert.equal(testRes.status, 200);
  assert.equal(testRes.json.success, true);
  assert.equal(testRes.json.provider, 'gmail_api');
  assert.equal(testRes.json.message_id, 'gmail_msg_001');
  assert.equal(testRes.json.gmail_api.quota.sent_today, 1);
  assert.equal(sentAuthHeader, `Bearer ${TEST_ACCESS_TOKEN}`);
  assert.ok(sentRawMime.includes('To: chef.alice@gmail.com'));
  assert.ok(sentRawMime.includes('Kitchen Mate Gmail API Test'));
});

test('OAUTH-06. Single-flight refresh, rotation, 401 retry-once, and invalid_grant revocation', async () => {
  process.env.GOOGLE_OAUTH_CLIENT_SECRET = TEST_SECRET;
  const user = createSignedUserSession('oauth_ref_1', 'ref@gmail.com');

  let refreshCalls = 0;
  let sendCalls = 0;

  gmailOAuthService.setFetchImpl(async (input, init) => {
    const url = String(input);
    if (url.includes('oauth2.googleapis.com/token')) {
      const form = new URLSearchParams(String(init?.body || ''));
      if (form.get('grant_type') === 'authorization_code') {
        return makeMockJsonResponse(200, {
          access_token: TEST_ACCESS_TOKEN,
          refresh_token: TEST_REFRESH_TOKEN,
          expires_in: 3600,
          scope: `openid email ${GMAIL_SEND_SCOPE}`,
        });
      }
      refreshCalls += 1;
      await new Promise((r) => setTimeout(r, 20));
      return makeMockJsonResponse(200, {
        access_token: TEST_ACCESS_TOKEN_2,
        refresh_token: TEST_REFRESH_TOKEN_ROTATED,
        expires_in: 3600,
      });
    }
    if (url.includes('userinfo')) {
      return makeMockJsonResponse(200, { email: 'ref@gmail.com', email_verified: true });
    }
    if (url.includes('gmail.googleapis.com/gmail/v1/users/me/messages/send')) {
      sendCalls += 1;
      const auth = String((init?.headers as any)?.Authorization || '');
      if (sendCalls === 1) {
        return makeMockJsonResponse(401, { error: { message: 'Invalid Credentials' } });
      }
      assert.equal(auth, `Bearer ${TEST_ACCESS_TOKEN_2}`);
      return makeMockJsonResponse(200, { id: 'gmail_retry_ok' });
    }
    return makeMockJsonResponse(404, {});
  });

  const start = await reqApi('/api/notifications/gmail/connect?json=1', { cookie: user.cookie });
  const state = new URL(start.json.auth_url).searchParams.get('state')!;
  await reqApi(`/api/notifications/gmail/callback?state=${encodeURIComponent(state)}&code=c1`, {
    cookie: user.cookie,
    redirect: 'manual',
  });

  // Expire cached access token & fire 3 concurrent token requests -> single refresh call
  sqliteClient
    .getDb()
    .prepare(`UPDATE gmail_oauth_connections SET token_expiry = ? WHERE session_id = ?`)
    .run(new Date(Date.now() - 60_000).toISOString(), user.sid);

  const [t1, t2, t3] = await Promise.all([
    gmailOAuthService.getValidAccessToken(user.sid),
    gmailOAuthService.getValidAccessToken(user.sid),
    gmailOAuthService.getValidAccessToken(user.sid),
  ]);
  assert.equal(refreshCalls, 1);
  assert.equal(t1.accessToken, TEST_ACCESS_TOKEN_2);
  assert.equal(t2.accessToken, TEST_ACCESS_TOKEN_2);
  assert.equal(t3.accessToken, TEST_ACCESS_TOKEN_2);

  // 401 on send triggers force-refresh and retries once
  const sendOut = await gmailOAuthService.sendEmail({
    sessionId: user.sid,
    to: 'ref@gmail.com',
    subject: 'Retry test',
    html: '<p>Hello</p>',
    text: 'Hello',
  });
  assert.equal(sendOut.ok, true);
  assert.equal(sendCalls, 2);
  assert.equal(refreshCalls, 2);

  // invalid_grant marks revoked & wipes tokens without touching Google Sign-In session
  gmailOAuthService.setFetchImpl(async (input) => {
    if (String(input).includes('oauth2.googleapis.com/token')) {
      return makeMockJsonResponse(400, { error: 'invalid_grant', error_description: 'Token has been revoked.' });
    }
    return makeMockJsonResponse(404, {});
  });
  const revokedOut = await gmailOAuthService.getValidAccessToken(user.sid, true);
  assert.equal(revokedOut.ok, false);
  assert.equal(revokedOut.errorCode, 'GMAIL_TOKEN_REVOKED');
  const row = sqliteClient
    .getDb()
    .prepare(`SELECT status, access_token_enc, refresh_token_enc FROM gmail_oauth_connections WHERE session_id = ?`)
    .get(user.sid) as any;
  assert.equal(row.status, 'revoked');
  assert.equal(row.access_token_enc, null);
  assert.equal(row.refresh_token_enc, null);
  assert.equal(isSessionActiveInDb(user.sid).active, true);
});

test('OAUTH-07. Classifies 403 permission denied, 403 quota exceeded, 429 rate limit & free-tier caps', async () => {
  process.env.GOOGLE_OAUTH_CLIENT_SECRET = TEST_SECRET;
  const user = createSignedUserSession('oauth_err_1', 'err@gmail.com');

  let mockSendStatus = 200;
  let mockSendBody: any = { id: 'ok' };
  gmailOAuthService.setFetchImpl(async (input) => {
    const url = String(input);
    if (url.includes('oauth2.googleapis.com/token')) {
      return makeMockJsonResponse(200, {
        access_token: TEST_ACCESS_TOKEN,
        refresh_token: TEST_REFRESH_TOKEN,
        expires_in: 3600,
        scope: `openid email ${GMAIL_SEND_SCOPE}`,
      });
    }
    if (url.includes('userinfo')) {
      return makeMockJsonResponse(200, { email: 'err@gmail.com', email_verified: true });
    }
    return makeMockJsonResponse(mockSendStatus, mockSendBody);
  });

  const start = await reqApi('/api/notifications/gmail/connect?json=1', { cookie: user.cookie });
  const state = new URL(start.json.auth_url).searchParams.get('state')!;
  await reqApi(`/api/notifications/gmail/callback?state=${encodeURIComponent(state)}&code=c2`, {
    cookie: user.cookie,
    redirect: 'manual',
  });

  mockSendStatus = 403;
  mockSendBody = { error: { message: 'Insufficient Permission', errors: [{ reason: 'insufficientPermissions' }] } };
  const perm = await gmailOAuthService.sendEmail({
    sessionId: user.sid,
    to: 'err@gmail.com',
    subject: 'S',
    html: '<p>x</p>',
    text: 'x',
  });
  assert.equal(perm.ok, false);
  assert.equal(perm.errorCode, 'GMAIL_PERMISSION_DENIED');
  assert.equal(perm.retryable, false);

  mockSendStatus = 403;
  mockSendBody = { error: { message: 'Daily Limit Exceeded', errors: [{ reason: 'dailyLimitExceeded' }] } };
  const quota = await gmailOAuthService.sendEmail({
    sessionId: user.sid,
    to: 'err@gmail.com',
    subject: 'S',
    html: '<p>x</p>',
    text: 'x',
  });
  assert.equal(quota.ok, false);
  assert.equal(quota.errorCode, 'GMAIL_QUOTA_EXCEEDED');
  assert.equal(quota.retryable, false);

  mockSendStatus = 429;
  mockSendBody = { error: { message: 'Too many requests', errors: [{ reason: 'rateLimitExceeded' }] } };
  const rl = await gmailOAuthService.sendEmail({
    sessionId: user.sid,
    to: 'err@gmail.com',
    subject: 'S',
    html: '<p>x</p>',
    text: 'x',
  });
  assert.equal(rl.ok, false);
  assert.equal(rl.errorCode, 'GMAIL_RATE_LIMITED');
  assert.equal(rl.retryable, true);

  // Local hourly & daily cap guards
  sqliteClient
    .getDb()
    .prepare(
      `INSERT INTO notification_deliveries (
        id, job_id, notification_id, session_id, channel, recipient_or_endpoint,
        provider, status, attempt_number, created_at
      ) VALUES (?, 'j1', 'n1', ?, 'email', 'err@gmail.com', 'gmail_api', 'sent', 1, ?)`
    )
    .run(`ndlv_cap_${Date.now()}`, user.sid, new Date().toISOString());

  process.env.GMAIL_API_MAX_PER_HOUR = '1';
  const hourly = await gmailOAuthService.sendEmail({
    sessionId: user.sid,
    to: 'err@gmail.com',
    subject: 'S',
    html: '<p>x</p>',
    text: 'x',
  });
  assert.equal(hourly.errorCode, 'GMAIL_HOURLY_LIMIT');
  assert.equal(hourly.retryable, true);

  process.env.GMAIL_API_MAX_PER_HOUR = '20';
  process.env.GMAIL_API_MAX_PER_DAY = '1';
  const daily = await gmailOAuthService.sendEmail({
    sessionId: user.sid,
    to: 'err@gmail.com',
    subject: 'S',
    html: '<p>x</p>',
    text: 'x',
  });
  assert.equal(daily.errorCode, 'GMAIL_DAILY_QUOTA_EXCEEDED');
  assert.equal(daily.retryable, false);

  delete process.env.GMAIL_API_MAX_PER_HOUR;
  delete process.env.GMAIL_API_MAX_PER_DAY;
});

test('OAUTH-08. Inventory, Expiry Tracking & Maya AI notifications route via Gmail API', async () => {
  process.env.GOOGLE_OAUTH_CLIENT_SECRET = TEST_SECRET;
  emailTransportManager.setTestTransport(null);
  notificationEmailService.setTestTransport(null);

  const user = createSignedUserSession('oauth_pipe_1', 'pipe@gmail.com');
  const sentSubjects: string[] = [];

  gmailOAuthService.setFetchImpl(async (input, init) => {
    const url = String(input);
    if (url.includes('oauth2.googleapis.com/token')) {
      return makeMockJsonResponse(200, {
        access_token: TEST_ACCESS_TOKEN,
        refresh_token: TEST_REFRESH_TOKEN,
        expires_in: 3600,
        scope: `openid email ${GMAIL_SEND_SCOPE}`,
      });
    }
    if (url.includes('userinfo')) {
      return makeMockJsonResponse(200, { email: 'pipe@gmail.com', email_verified: true });
    }
    if (url.includes('gmail.googleapis.com/gmail/v1/users/me/messages/send')) {
      const parsed = JSON.parse(String(init?.body || '{}'));
      const mime = Buffer.from(parsed.raw, 'base64url').toString('utf8');
      const m = mime.match(/^Subject:\s*(.+)$/m);
      sentSubjects.push(m ? m[1].trim() : '');
      return makeMockJsonResponse(200, { id: `gmail_pipe_${sentSubjects.length}` });
    }
    return makeMockJsonResponse(404, {});
  });

  const start = await reqApi('/api/notifications/gmail/connect?json=1', { cookie: user.cookie });
  const state = new URL(start.json.auth_url).searchParams.get('state')!;
  await reqApi(`/api/notifications/gmail/callback?state=${encodeURIComponent(state)}&code=pipe`, {
    cookie: user.cookie,
    redirect: 'manual',
  });

  notificationPreferenceService.updatePreferences(user.sid, {
    email_enabled: true,
    quiet_hours_enabled: false,
    categories: {
      inventory: { in_app: true, email: true },
      expiry: { in_app: true, email: true },
      maya: { in_app: true, email: true },
    },
  });

  const invOut = await notificationEventService.emitEvent({
    sessionId: user.sid,
    category: 'inventory',
    eventType: 'inventory.added',
    priority: 'normal',
    title: 'Fridge Stock Added: Fresh Milk',
    message: 'Added Fresh Milk (1L) to Fridge.',
    dedupeKey: `pipe_inv_${Date.now()}`,
    processImmediately: true,
  });
  const expOut = await notificationEventService.emitEvent({
    sessionId: user.sid,
    category: 'expiry',
    eventType: 'expiry.soon',
    priority: 'high',
    title: 'Paneer expiring tomorrow',
    message: 'Use Paneer from Fridge soon.',
    metadata: { item_name: 'Paneer', expiry_date: '2026-12-24', days_left: 1 },
    dedupeKey: `pipe_exp_${Date.now()}`,
    processImmediately: true,
  });
  const mayaOut = await notificationEventService.emitEvent({
    sessionId: user.sid,
    category: 'maya',
    eventType: 'maya.alert',
    priority: 'normal',
    title: 'Maya AI Pantry Tip',
    message: 'Cook tomato curry tonight using expiring tomatoes.',
    dedupeKey: `pipe_maya_${Date.now()}`,
    processImmediately: true,
  });

  assert.equal(invOut.immediateResults?.some((r) => r.provider === 'gmail_api' && r.ok), true);
  assert.equal(expOut.immediateResults?.some((r) => r.provider === 'gmail_api' && r.ok), true);
  assert.equal(mayaOut.immediateResults?.some((r) => r.provider === 'gmail_api' && r.ok), true);
  assert.equal(sentSubjects.length, 3);
  assert.ok(sentSubjects.some((s) => s.includes('Fresh Milk')));
  assert.ok(sentSubjects.some((s) => s.includes('Paneer')));
  assert.ok(sentSubjects.some((s) => s.includes('Maya AI Pantry Tip')));
});

test('OAUTH-09. Disconnect preserves Google Sign-In, HTTPS proxy origin works & UI renders cleanly', async () => {
  process.env.GOOGLE_OAUTH_CLIENT_SECRET = TEST_SECRET;
  const user = createSignedUserSession('oauth_disc_1', 'disc@gmail.com');

  let revokedCalled = false;
  gmailOAuthService.setFetchImpl(async (input) => {
    const url = String(input);
    if (url.includes('oauth2.googleapis.com/token')) {
      return makeMockJsonResponse(200, {
        access_token: TEST_ACCESS_TOKEN,
        refresh_token: TEST_REFRESH_TOKEN,
        expires_in: 3600,
        scope: `openid email ${GMAIL_SEND_SCOPE}`,
      });
    }
    if (url.includes('userinfo')) {
      return makeMockJsonResponse(200, { email: 'disc@gmail.com', email_verified: true });
    }
    if (url.includes('oauth2.googleapis.com/revoke')) {
      revokedCalled = true;
      return makeMockJsonResponse(200, {});
    }
    return makeMockJsonResponse(404, {});
  });

  const start = await reqApi('/api/notifications/gmail/connect?json=1', { cookie: user.cookie });
  const state = new URL(start.json.auth_url).searchParams.get('state')!;
  await reqApi(`/api/notifications/gmail/callback?state=${encodeURIComponent(state)}&code=disc`, {
    cookie: user.cookie,
    redirect: 'manual',
  });

  const disc = await reqApi('/api/notifications/gmail/oauth/disconnect', {
    method: 'POST',
    cookie: user.cookie,
    csrf: user.csrf,
  });
  assert.equal(disc.status, 200);
  assert.equal(disc.json.success, true);
  assert.equal(disc.json.gmail_api.status, 'disconnected');
  assert.equal(disc.json.preferences.email_sender_mode, 'auto');
  assert.equal(revokedCalled, true);

  // Google Sign-In session stays completely intact
  assert.equal(isSessionActiveInDb(user.sid).active, true);
  assert.equal(store.users.get(user.sid)?.email, 'disc@gmail.com');

  // Reverse-proxy HTTPS origin resolution
  const proxyRes = await reqApi('/api/notifications/gmail/oauth/status', {
    cookie: user.cookie,
    headers: {
      'x-forwarded-proto': 'https',
      'x-forwarded-host': 'kitchen-mate-seven.vercel.app',
    },
  });
  assert.equal(
    proxyRes.json.gmail_api.redirect_uri,
    'https://kitchen-mate-seven.vercel.app/api/notifications/gmail/callback'
  );

  // UI renders Gmail API controls without a second login system or password field
  const pageRes = await reqApi('/notifications/settings', {
    cookie: user.cookie,
    headers: { Accept: 'text/html' },
  });
  assert.equal(pageRes.status, 200);
  assert.ok(pageRes.text.includes('id="gmailApiSection"'));
  assert.ok(pageRes.text.includes('id="connectGmailApiBtn"'));
  assert.ok(pageRes.text.includes('id="testGmailApiBtn"'));
  assert.ok(pageRes.text.includes('id="disconnectGmailApiBtn"'));
  assert.ok(pageRes.text.includes('id="gmailApiQuickEnableToggle"'));
  assert.ok(pageRes.text.includes('value="gmail_api"'));
  assert.ok(!pageRes.text.includes('type="password"'));
});
