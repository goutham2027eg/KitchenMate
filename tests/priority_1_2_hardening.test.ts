import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { after, before, test } from 'node:test';

process.env.KM_NO_LISTEN = '1';
process.env.KM_SQLITE_IN_MEMORY = '1';

const { app } = await import('../server.js');
const { sqliteClient } = await import('../src/db/sqliteClient.js');
const { store } = await import('../src/store.js');
const { validateEnv, getSafeStartupSummary } = await import('../src/security/envValidator.js');
const { registerSessionRecord, revokeSessionRecord, signSessionId, deriveCsrfToken } = await import('../src/security/sessionAuth.js');
const { getFirebaseProjectId, setTestFirebaseCerts } = await import('../src/security/firebaseTokenVerifier.js');
const { inventoryService } = await import('../src/services/inventoryService.js');
const { expiryReminderService } = await import('../src/services/expiryReminderService.js');
const { getLocalDateKey, addDaysToDateKey } = await import('../src/utils/timezone.js');
const { getInternalSecret } = await import('../src/voiceBridge.js');

let server: http.Server;
let baseUrl = '';

function dateOffsetInTz(days: number, timeZone = 'Asia/Kolkata'): string {
  return addDaysToDateKey(getLocalDateKey(new Date(), timeZone), days);
}

function makeCookieForSession(sessionId: string): string {
  return `km_session_id=${encodeURIComponent(signSessionId(sessionId))}`;
}

const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

function createSignedFirebaseTokenMock(uid: string, email: string, name = 'Test User'): string {
  const projectId = getFirebaseProjectId() || 'proven-form-mx30v';
  const nowSec = Math.floor(Date.now() / 1000);
  const header = { alg: 'RS256', typ: 'JWT', kid: 'p12-test-kid-1' };
  const payload = {
    aud: projectId,
    iss: `https://securetoken.google.com/${projectId}`,
    sub: uid,
    user_id: uid,
    email,
    email_verified: true,
    name,
    auth_time: nowSec - 10,
    iat: nowSec - 10,
    exp: nowSec + 3600,
  };
  const b64u = (obj: unknown) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  const h = b64u(header);
  const p = b64u(payload);
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${h}.${p}`);
  signer.end();
  return `${h}.${p}.${signer.sign(privateKey).toString('base64url')}`;
}

before(async () => {
  setTestFirebaseCerts({ 'p12-test-kid-1': publicKey });

  await new Promise<void>((resolve) => {
    server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      baseUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
      resolve();
    });
  });
});

after(async () => {
  setTestFirebaseCerts(null);
  server.closeAllConnections?.();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

test('P1-ENV-01. Environment validator enforces strong secrets in production and never leaks secret values', () => {
  const weakProd = validateEnv({ NODE_ENV: 'production', SECRET_KEY: 'replace-with-32-byte-random-secret-key' });
  assert.equal(weakProd.ok, false);
  assert.ok(weakProd.errors.some((e) => e.includes('SECRET_KEY')));

  const missingProd = validateEnv({ NODE_ENV: 'production', SECRET_KEY: '' });
  assert.equal(missingProd.ok, false);

  const realSecret = crypto.randomBytes(32).toString('hex');
  const goodProd = validateEnv({
    NODE_ENV: 'production',
    PORT: '5000',
    SECRET_KEY: realSecret,
    DEFAULT_TIMEZONE: 'Asia/Kolkata',
    VAPID_PUBLIC_KEY: 'pub_only_no_priv',
    EMAIL_PROVIDER: 'gmail_smtp',
  });
  assert.equal(goodProd.ok, true);
  assert.ok(goodProd.warnings.some((w) => w.includes('VAPID')));
  assert.ok(goodProd.warnings.some((w) => w.includes('gmail_smtp')));

  const summaryJson = JSON.stringify(getSafeStartupSummary({
    SECRET_KEY: realSecret,
    VAPID_PRIVATE_KEY: 'super-secret-vapid-priv',
    EMAIL_WEBHOOK_SECRET: 'super-secret-webhook',
    GEMINI_API_KEY: 'super-secret-gemini',
  }));
  assert.equal(summaryJson.includes(realSecret), false);
  assert.equal(summaryJson.includes('super-secret-vapid-priv'), false);
  assert.equal(summaryJson.includes('super-secret-webhook'), false);
  assert.equal(summaryJson.includes('super-secret-gemini'), false);

  const badPort = validateEnv({ PORT: '99999' });
  assert.equal(badPort.ok, false);

  const vercelWarn = validateEnv({ NODE_ENV: 'production', SECRET_KEY: realSecret, VERCEL: '1' });
  assert.equal(vercelWarn.summary.database_mode, 'sqlite_ephemeral_vercel');
  assert.equal(vercelWarn.summary.persistent_db_configured, false);
  assert.ok(vercelWarn.warnings.some((w) => w.includes('/tmp/kitchenmate.db')));

  const groqWarn = validateEnv({ GROQ_API_KEY: 'gsk_placeholder_for_test_only' });
  assert.equal(groqWarn.summary.groq_key_present_unwired, true);
  assert.ok(groqWarn.warnings.some((w) => w.includes('GROQ_API_KEY')));
  assert.equal(JSON.stringify(groqWarn.summary).includes('gsk_placeholder_for_test_only'), false);
});

test('P1-HTTP-01. Sensitive paths are blocked via HTTP and malformed JSON returns clean 400 without stack trace', async () => {
  const blockedPaths = [
    '/.env',
    '/.env.local',
    '/kitchenmate.db',
    '/kitchenmate.db-wal',
    '/kitchenmate.db-shm',
    '/backups/kitchenmate.db',
    '/.git/config',
    '/private.key',
    '/cert.pem',
    '/archive.bak',
    '/cookies.txt',
  ];
  for (const p of blockedPaths) {
    const res = await fetch(`${baseUrl}${p}`);
    assert.equal(res.status, 404, `Expected 404 for ${p}, got ${res.status}`);
  }

  const badJsonRes = await fetch(`${baseUrl}/api/inventory`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{"name": "Broken JSON',
  });
  assert.equal(badJsonRes.status, 400);
  const bodyText = await badJsonRes.text();
  assert.equal(bodyText.toLowerCase().includes('node_modules'), false);
  assert.equal(bodyText.toLowerCase().includes('stack'), false);
  assert.equal(bodyText.toLowerCase().includes('d:\\final'), false);
});

test('P1-AUTH-01. Real Firebase user starts without demo pantry items; expired/revoked/conflicting sessions rejected', async () => {
  const aliceToken = createSignedFirebaseTokenMock('p1_alice_clean', 'alice@example.com', 'Alice');
  const bobToken = createSignedFirebaseTokenMock('p1_bob_clean', 'bob@example.com', 'Bob');
  store.resetSession('user_p1_alice_clean');
  store.resetSession('user_p1_bob_clean');

  // Exchange verified token -> session created
  const authRes = await fetch(`${baseUrl}/api/auth/session`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${aliceToken}` },
    body: JSON.stringify({ idToken: aliceToken }),
  });
  assert.equal(authRes.status, 200);
  const authJson = (await authRes.json()) as any;
  const aliceCookie = (authRes.headers.get('set-cookie') || '').split(';')[0];

  // Zero fake demo items auto-seeded for real Firebase user
  const listRes = await fetch(`${baseUrl}/api/inventory`, { headers: { Cookie: aliceCookie } });
  assert.equal(listRes.status, 200);
  const aliceItems = (await listRes.json()) as any[];
  assert.equal(aliceItems.length, 0, 'Real registered Firebase user must NOT get fake demo items');

  // Conflicting cookie (Alice) + Bearer (Bob) rejected on cloud hydrate
  const conflictRes = await fetch(`${baseUrl}/api/cloud/hydrate`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: aliceCookie,
      'X-CSRFToken': authJson.csrfToken,
      Authorization: `Bearer ${bobToken}`,
    },
    body: JSON.stringify({ profile: { ownerId: 'p1_alice_clean' }, pantryItems: [] }),
  });
  assert.equal(conflictRes.status, 401);

  // Invalid Bearer rejected on /api/auth/session or /api/reminders
  const badBearerRes = await fetch(`${baseUrl}/api/cloud/hydrate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer not_a_valid_firebase_jwt' },
    body: JSON.stringify({ profile: {}, pantryItems: [] }),
  });
  assert.equal(badBearerRes.status, 401);

  // Revoked session cannot hydrate
  revokeSessionRecord('user_p1_alice_clean');
  const afterRevoke = await fetch(`${baseUrl}/api/cloud/hydrate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: aliceCookie },
    body: JSON.stringify({ profile: {}, pantryItems: [] }),
  });
  assert.equal(afterRevoke.status, 401);

  // Expired session cannot hydrate
  const expiredSid = 'user_p1_expired_user';
  registerSessionRecord({ sessionId: expiredSid, kind: 'firebase', ownerUid: 'p1_expired_user', ttlMs: -5000 });
  const expiredCookie = makeCookieForSession(expiredSid);
  const afterExpiry = await fetch(`${baseUrl}/api/cloud/hydrate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: expiredCookie },
    body: JSON.stringify({ profile: {}, pantryItems: [] }),
  });
  assert.equal(afterExpiry.status, 401);
});

test('P1-ISO-01. Cross-user isolation enforced across pantry, cart, notifications, and voice bridge unconsume', async () => {
  const sidA = 'user_iso_owner_a';
  const sidB = 'user_iso_owner_b';
  registerSessionRecord({ sessionId: sidA, kind: 'firebase', ownerUid: 'iso_owner_a' });
  registerSessionRecord({ sessionId: sidB, kind: 'firebase', ownerUid: 'iso_owner_b' });
  store.resetSession(sidA);
  store.resetSession(sidB);
  const cookieA = makeCookieForSession(sidA);
  const cookieB = makeCookieForSession(sidB);
  const csrfA = deriveCsrfToken(sidA);
  const csrfB = deriveCsrfToken(sidB);

  const addA = await fetch(`${baseUrl}/api/inventory`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookieA, 'X-CSRFToken': csrfA },
    body: JSON.stringify({ name: 'Owner A Private Cheese', quantity: 2, unit: 'pack', storage_location: 'Fridge Door' }),
  });
  assert.equal(addA.status, 201);
  const itemA = (await addA.json()) as any;
  assert.equal(itemA.storage_location, 'Fridge Door');

  // Consume item A, then verify User B cannot unconsume via internal voice bridge
  const consumeA = await fetch(`${baseUrl}/api/inventory/${itemA.id}/consume`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookieA, 'X-CSRFToken': csrfA },
  });
  assert.equal(consumeA.status, 200);

  const bridgeAttack = await fetch(`${baseUrl}/internal/km-bridge/inventory/unconsume`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-km-internal-secret': getInternalSecret(),
      'x-km-session-id': sidB,
    },
    body: JSON.stringify({ item_id: itemA.id }),
  });
  assert.equal(bridgeAttack.status, 404);
  const rawItemA = store.inventory.find((i) => i.id === itemA.id);
  assert.equal(rawItemA?.status, 'consumed', 'User B must NOT be able to unconsume User A item');

  // User A can unconsume their own item
  const bridgeOwner = await fetch(`${baseUrl}/internal/km-bridge/inventory/unconsume`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-km-internal-secret': getInternalSecret(),
      'x-km-session-id': sidA,
    },
    body: JSON.stringify({ item_id: itemA.id }),
  });
  assert.equal(bridgeOwner.status, 200);
  assert.equal(store.inventory.find((i) => i.id === itemA.id)?.status, 'active');

  // Cross-user cart & notification mutation denied
  const cartAddA = await fetch(`${baseUrl}/api/cart`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookieA, 'X-CSRFToken': csrfA },
    body: JSON.stringify({ name: 'Owner A Secret Tea', quantity: 1, unit: 'box' }),
  });
  assert.equal(cartAddA.status, 200);
  const cartItemA = (await cartAddA.json()) as any;
  const crossCartDel = await fetch(`${baseUrl}/api/cart/${cartItemA.id}`, {
    method: 'DELETE',
    headers: { Cookie: cookieB, 'X-CSRFToken': csrfB },
  });
  assert.equal(crossCartDel.status, 404);

  const itemForRemA = inventoryService.addItem({
    sessionId: sidA,
    name: 'User A Private Milk',
    category: 'Dairy',
    quantity: 1,
    unit: 'L',
    expiryDate: '2026-12-31',
    silent: true,
  });
  const remA = expiryReminderService.createReminder(sidA, {
    product_id: itemForRemA.id,
    local_date: '2026-12-30',
    local_time: '09:00',
    timezone: 'Asia/Kolkata',
  });
  const crossRemPatch = await fetch(`${baseUrl}/api/reminders/${remA.id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Cookie: cookieB, 'X-CSRFToken': csrfB },
    body: JSON.stringify({ local_time: '18:00' }),
  });
  assert.equal(crossRemPatch.status, 404);
});

test('P1-INPUT-01. Invalid dates, quantities, item IDs, SQL injection, and duplicate idempotency keys handled safely', async () => {
  const sid = 'user_input_val_01';
  registerSessionRecord({ sessionId: sid, kind: 'firebase', ownerUid: 'input_val_01' });
  store.resetSession(sid);
  const cookie = makeCookieForSession(sid);
  const csrf = deriveCsrfToken(sid);

  // Impossible calendar date rejected
  const feb31 = await fetch(`${baseUrl}/api/inventory`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie, 'X-CSRFToken': csrf },
    body: JSON.stringify({ name: 'Bad Date Milk', expiry_date: '2026-02-31' }),
  });
  assert.equal(feb31.status, 400);

  // Negative quantity rejected
  const negQty = await fetch(`${baseUrl}/api/inventory`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie, 'X-CSRFToken': csrf },
    body: JSON.stringify({ name: 'Neg Milk', quantity: -2 }),
  });
  assert.equal(negQty.status, 400);

  // Malformed item ID rejected on PUT / consume / discard / DELETE
  for (const [method, suffix] of [
    ['PUT', '/api/inventory/abc'],
    ['POST', '/api/inventory/notanid/consume'],
    ['POST', '/api/inventory/-5/discard'],
    ['DELETE', '/api/inventory/0'],
  ] as const) {
    const res = await fetch(`${baseUrl}${suffix}`, {
      method,
      headers: { 'Content-Type': 'application/json', Cookie: cookie, 'X-CSRFToken': csrf },
      body: method === 'DELETE' ? undefined : JSON.stringify({ name: 'x' }),
    });
    assert.equal(res.status, 400, `Expected 400 for ${method} ${suffix}, got ${res.status}`);
  }

  // SQL injection string safely parameterized
  const sqli = `'; DROP TABLE expiry_reminders; --`;
  const sqliAdd = await fetch(`${baseUrl}/api/inventory`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie, 'X-CSRFToken': csrf },
    body: JSON.stringify({ name: sqli, quantity: 1, unit: 'pcs' }),
  });
  assert.equal(sqliAdd.status, 201);
  const sqliRem = await fetch(`${baseUrl}/api/reminders?status=${encodeURIComponent(sqli)}`, {
    headers: { Cookie: cookie },
  });
  assert.equal(sqliRem.status, 200);
  const integrity = sqliteClient.checkIntegrity();
  assert.equal(integrity.ok, true);

  // Idempotency key prevents duplicate inventory inserts
  const firstPost = await fetch(`${baseUrl}/api/inventory`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: cookie,
      'X-CSRFToken': csrf,
      'Idempotency-Key': 'idem-pantry-001',
    },
    body: JSON.stringify({ name: 'Idempotent Oats', quantity: 1, unit: 'kg' }),
  });
  assert.equal(firstPost.status, 201);
  const firstJson = (await firstPost.json()) as any;

  const replayPost = await fetch(`${baseUrl}/api/inventory`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: cookie,
      'X-CSRFToken': csrf,
      'Idempotency-Key': 'idem-pantry-001',
    },
    body: JSON.stringify({ name: 'Idempotent Oats', quantity: 1, unit: 'kg' }),
  });
  assert.equal(replayPost.status, 200);
  const replayJson = (await replayPost.json()) as any;
  assert.equal(replayJson.id, firstJson.id);
  assert.equal(replayJson.duplicate_replayed, true);
  assert.equal(store.inventory.filter((i) => i.session_id === sid && i.name === 'Idempotent Oats').length, 1);
});

test('P2-REM-01. Exact-time expiry reminders recalculate, cancel, prevent duplicates, and recover stale locks', () => {
  const sid = 'user_notif_rel_01';
  store.resetSession(sid);
  expiryReminderService.updatePreferences(sid, { timezone: 'Asia/Kolkata' });

  const milk2d = inventoryService.addItem({
    sessionId: sid,
    name: 'Milk 2d',
    category: 'Dairy',
    quantity: 2,
    unit: 'pack',
    expiryDate: dateOffsetInTz(2, 'Asia/Kolkata'),
    silent: true,
  });
  const rem = expiryReminderService.createReminder(sid, {
    product_id: milk2d.id,
    preset_type: '1d',
    local_time: '09:00',
    timezone: 'Asia/Kolkata',
  });
  assert.equal(rem.local_date, dateOffsetInTz(1, 'Asia/Kolkata'));

  // Updating expiry date recalculates preset
  const futureDate = dateOffsetInTz(14, 'Asia/Kolkata');
  inventoryService.updateItem(sid, milk2d.id, { expiry_date: futureDate });
  assert.equal(expiryReminderService.getReminder(sid, rem.id)?.local_date, dateOffsetInTz(13, 'Asia/Kolkata'));

  // Deleting cancels pending reminder
  inventoryService.deleteItem(sid, milk2d.id);
  assert.equal(expiryReminderService.getReminder(sid, rem.id)?.status, 'cancelled');

  // Stale processing lock is reclaimed cleanly
  const recItem = inventoryService.addItem({
    sessionId: sid,
    name: 'Recovery Bread',
    category: 'Bakery',
    quantity: 1,
    unit: 'pack',
    expiryDate: dateOffsetInTz(1, 'Asia/Kolkata'),
    silent: true,
  });
  const recRem = expiryReminderService.createReminder(sid, {
    product_id: recItem.id,
    local_date: dateOffsetInTz(0, 'Asia/Kolkata'),
    local_time: '00:01',
    timezone: 'Asia/Kolkata',
  });
  const db = sqliteClient.getDb();
  db.prepare(`UPDATE expiry_reminders SET status = 'processing', locked_by = 'crashed_worker', locked_until = '2020-01-01T00:00:00.000Z' WHERE id = ?`).run(recRem.id);
  const reclaimed = expiryReminderService.claimDueReminders({ sessionId: sid, broadcastSse: false });
  assert.equal(reclaimed.some((r) => r.reminder.id === recRem.id), true);
});

test('P2-SYNC-01. Merge-safe cloud hydration preserves local offline writes and rejects cross-user payloads atomically', async () => {
  const sid = 'user_sync_merge_01';
  registerSessionRecord({ sessionId: sid, kind: 'firebase', ownerUid: 'sync_merge_01' });
  store.resetSession(sid);
  const cookie = makeCookieForSession(sid);
  const csrf = deriveCsrfToken(sid);

  // Local item saved while cloud is unavailable
  const localAdd = await fetch(`${baseUrl}/api/inventory`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie, 'X-CSRFToken': csrf },
    body: JSON.stringify({ name: 'Local Offline Dal', quantity: 1, unit: 'kg' }),
  });
  assert.equal(localAdd.status, 201);
  const localItem = (await localAdd.json()) as any;

  // Cross-user item inside cloud payload rejected and local state preserved
  const badCloud = await fetch(`${baseUrl}/api/cloud/hydrate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie, 'X-CSRFToken': csrf },
    body: JSON.stringify({
      profile: { ownerId: 'sync_merge_01' },
      pantryItems: [{ legacyId: 777, ownerId: 'attacker_uid', name: 'Poison Item' }],
    }),
  });
  assert.equal(badCloud.status, 403);
  assert.ok(store.inventory.some((i) => i.session_id === sid && i.id === localItem.id));

  // Merge-mode hydration adds remote item without deleting local offline item
  const mergeRes = await fetch(`${baseUrl}/api/cloud/hydrate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie, 'X-CSRFToken': csrf },
    body: JSON.stringify({
      mode: 'merge',
      profile: { ownerId: 'sync_merge_01' },
      pantryItems: [{ legacyId: 888, ownerId: 'sync_merge_01', name: 'Cloud Synced Rice', quantity: 3, unit: 'kg' }],
    }),
  });
  assert.equal(mergeRes.status, 200);
  const listAfter = store.inventory.filter((i) => i.session_id === sid);
  assert.ok(listAfter.some((i) => i.name === 'Local Offline Dal'), 'Local offline write must survive merge');
  assert.ok(listAfter.some((i) => i.name === 'Cloud Synced Rice'), 'Cloud item must be merged');
  assert.equal(listAfter.length, 2);

  // Re-running hydrate with identical legacyId is idempotent (no duplicate)
  const repeatRes = await fetch(`${baseUrl}/api/cloud/hydrate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie, 'X-CSRFToken': csrf },
    body: JSON.stringify({
      mode: 'merge',
      profile: { ownerId: 'sync_merge_01' },
      pantryItems: [{ legacyId: 888, ownerId: 'sync_merge_01', name: 'Cloud Synced Rice', quantity: 3, unit: 'kg' }],
    }),
  });
  assert.equal(repeatRes.status, 200);
  assert.equal(store.inventory.filter((i) => i.session_id === sid && i.id === 888).length, 1);
});

test('P2-PERSIST-01 & P2-BACKUP-01. Disk SQLite CRUD survives close/reopen, transactions roll back, and backup/restore verify ok', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'km-p12-'));
  const diskDb = path.join(tmpDir, 'test_disk.db');
  const backupOut = path.join(tmpDir, 'backups');
  const restoreTarget = path.join(tmpDir, 'restored.db');
  const staticForbidden = path.join(tmpDir, 'static', 'backups');

  const prevInMem = process.env.KM_SQLITE_IN_MEMORY;
  const prevForceDisk = process.env.KM_FORCE_DISK_DB;
  const prevDbPath = process.env.DATABASE_PATH;

  try {
    process.env.KM_SQLITE_IN_MEMORY = '0';
    process.env.KM_FORCE_DISK_DB = '1';
    process.env.DATABASE_PATH = diskDb;
    sqliteClient.close();

    assert.equal(sqliteClient.verifyForeignKeysEnabled(), true);
    const sid = 'user_disk_persist_01';
    store.clearMemoryOnly(sid);
    store.ensureUserSession(sid);
    const item = inventoryService.addItem({ sessionId: sid, name: 'Persist Honey', quantity: 2, unit: 'jar', silent: true });
    expiryReminderService.updatePreferences(sid, { timezone: 'UTC' });
    const rem = expiryReminderService.createReminder(sid, {
      product_id: item.id,
      local_date: '2027-01-05',
      local_time: '09:00',
      timezone: 'UTC',
    });
    assert.equal(store.persistSessionToDb(sid), true);

    // Simulate restart (close handle + wipe memory)
    sqliteClient.close();
    store.clearMemoryOnly(sid);
    store.ensureUserSession(sid);
    assert.ok(store.inventory.some((i) => i.session_id === sid && i.name === 'Persist Honey'));
    assert.equal(expiryReminderService.getReminder(sid, rem.id)?.local_time, '09:00');
    assert.equal(expiryReminderService.getPreferences(sid).timezone, 'UTC');

    // Update -> close/reopen -> verify
    inventoryService.updateItem(sid, item.id, { quantity: 5, storage_location: 'Top Shelf' });
    assert.equal(store.persistSessionToDb(sid), true);
    sqliteClient.close();
    store.clearMemoryOnly(sid);
    store.ensureUserSession(sid);
    const reloaded = store.inventory.find((i) => i.session_id === sid && i.id === item.id);
    assert.equal(reloaded?.quantity, 5);
    assert.equal(reloaded?.storage_location, 'Top Shelf');

    // Delete -> close/reopen -> verify
    inventoryService.deleteItem(sid, item.id);
    assert.equal(store.persistSessionToDb(sid), true);
    sqliteClient.close();
    store.clearMemoryOnly(sid);
    store.ensureUserSession(sid);
    assert.equal(store.inventory.some((i) => i.session_id === sid && i.id === item.id), false);

    // Transaction rollback leaves DB unchanged
    const db = sqliteClient.getDb();
    assert.throws(() => {
      sqliteClient.withTransaction(db, () => {
        db.prepare(`INSERT INTO km_session_state (session_id, state_json, updated_at) VALUES ('tx_rollback_test', '{}', ?)`).run(new Date().toISOString());
        throw new Error('Forced rollback');
      });
    }, /Forced rollback/);
    const rolledRow = db.prepare(`SELECT session_id FROM km_session_state WHERE session_id = 'tx_rollback_test'`).get();
    assert.equal(rolledRow, undefined);
    sqliteClient.close();

    // Backup CLI refuses static directory
    const scriptPath = path.resolve(process.cwd(), 'scripts', 'backup_sqlite.mjs');
    assert.throws(() => {
      execFileSync(process.execPath, [scriptPath, 'backup', '--db', diskDb, '--out', staticForbidden], { stdio: 'pipe' });
    });

    // Backup CLI produces verified snapshot + manifest
    const backupStdout = execFileSync(
      process.execPath,
      [scriptPath, 'backup', '--db', diskDb, '--out', backupOut],
      { encoding: 'utf-8' }
    );
    const backupJson = JSON.parse(backupStdout);
    assert.equal(backupJson.ok, true);
    assert.equal(backupJson.manifest.integrity_check.toLowerCase(), 'ok');
    assert.ok(fs.existsSync(backupJson.backup_path));
    assert.ok(fs.existsSync(backupJson.manifest_path));

    // Verify CLI succeeds
    const verifyStdout = execFileSync(
      process.execPath,
      [scriptPath, 'verify', '--db', backupJson.backup_path],
      { encoding: 'utf-8' }
    );
    assert.equal(JSON.parse(verifyStdout).ok, true);

    // Restore CLI succeeds on new target
    const restoreStdout = execFileSync(
      process.execPath,
      [scriptPath, 'restore', '--from', backupJson.backup_path, '--to', restoreTarget],
      { encoding: 'utf-8' }
    );
    assert.equal(JSON.parse(restoreStdout).ok, true);

    // Restore CLI refuses overwrite without --confirm
    assert.throws(() => {
      execFileSync(
        process.execPath,
        [scriptPath, 'restore', '--from', backupJson.backup_path, '--to', restoreTarget],
        { stdio: 'pipe' }
      );
    });
  } finally {
    sqliteClient.close();
    if (prevInMem === undefined) delete process.env.KM_SQLITE_IN_MEMORY;
    else process.env.KM_SQLITE_IN_MEMORY = prevInMem;
    if (prevForceDisk === undefined) delete process.env.KM_FORCE_DISK_DB;
    else process.env.KM_FORCE_DISK_DB = prevForceDisk;
    if (prevDbPath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prevDbPath;
    sqliteClient.getDb();
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // Ignore temp cleanup failure on Windows handle lag
    }
  }
});
