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
const { notificationHistoryService } = await import('../src/notifications/NotificationHistoryService.js');
const { notificationPreferenceService } = await import('../src/notifications/NotificationPreferenceService.js');
const { notificationScheduler } = await import('../src/notifications/NotificationScheduler.js');
const { notificationQueue } = await import('../src/notifications/NotificationQueue.js');
const { notificationEventService } = await import('../src/notifications/NotificationEventService.js');
const { notificationDispatcher } = await import('../src/notifications/NotificationDeliveryService.js');
const { getInternalSecret } = await import('../src/voiceBridge.js');

let server: http.Server;
let baseUrl = '';

function dateOffsetInTz(days: number, timeZone = 'Asia/Kolkata'): string {
  const target = new Date(Date.now() + days * 86_400_000);
  return notificationPreferenceService.getLocalClockParts(target, timeZone).dateKey;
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

  // Invalid Bearer rejected on protected notifications endpoint
  const badBearerRes = await fetch(`${baseUrl}/api/notifications`, {
    headers: { Authorization: 'Bearer not_a_valid_firebase_jwt' },
  });
  assert.equal(badBearerRes.status, 401);

  // Revoked session cannot act as Alice
  revokeSessionRecord('user_p1_alice_clean');
  const afterRevoke = await fetch(`${baseUrl}/api/notifications`, {
    headers: { Cookie: aliceCookie },
  });
  assert.equal(afterRevoke.status, 401);

  // Expired session cannot act as Bob
  const expiredSid = 'user_p1_expired_user';
  registerSessionRecord({ sessionId: expiredSid, kind: 'firebase', ownerUid: 'p1_expired_user', ttlMs: -5000 });
  const expiredCookie = makeCookieForSession(expiredSid);
  const afterExpiry = await fetch(`${baseUrl}/api/notifications`, {
    headers: { Cookie: expiredCookie },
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

  const notifA = notificationHistoryService.createNotification({
    sessionId: sidA,
    category: 'inventory',
    eventType: 'inventory.item_added',
    priority: 'normal',
    title: 'User A Private Note',
    message: 'Confidential',
  });
  const crossNotifRead = await fetch(`${baseUrl}/api/notifications/${notifA.id}/read`, {
    method: 'PATCH',
    headers: { Cookie: cookieB, 'X-CSRFToken': csrfB },
  });
  assert.equal(crossNotifRead.status, 404);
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
  const sqli = `'; DROP TABLE notifications; --`;
  const sqliAdd = await fetch(`${baseUrl}/api/inventory`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie, 'X-CSRFToken': csrf },
    body: JSON.stringify({ name: sqli, quantity: 1, unit: 'pcs' }),
  });
  assert.equal(sqliAdd.status, 201);
  const sqliNotif = await fetch(`${baseUrl}/api/notifications?search=${encodeURIComponent(sqli)}`, {
    headers: { Cookie: cookie },
  });
  assert.equal(sqliNotif.status, 200);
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

test('P2-NOTIF-01. Expiry milestones, dedupe, supersede on date change/consume/delete, channel isolation, and job recovery', async () => {
  const sid = 'user_notif_rel_01';
  store.resetSession(sid);
  notificationPreferenceService.updatePreferences(sid, {
    preferred_timezone: 'Asia/Kolkata',
    post_expiry_policy: 'once',
    email: 'rel@example.com',
    email_enabled: true,
    categories: { expiry: { in_app: true, push: false, email: true, maya: false } },
  });

  // Add items covering 7d, 3d, 2d, 1d, 0d, and expired (-2d)
  const addDays = (name: string, days: number) =>
    inventoryService.addItem({
      sessionId: sid,
      name,
      category: 'Dairy',
      quantity: 2,
      unit: 'pack',
      expiryDate: dateOffsetInTz(days, 'Asia/Kolkata'),
      silent: true,
    });

  addDays('Yogurt 7d', 7);
  addDays('Butter 3d', 3);
  const milk2d = addDays('Milk 2d', 2);
  addDays('Bread 1d', 1);
  addDays('Curd 0d', 0);
  addDays('Expired Cheese', -2);

  await notificationScheduler.runKitchenSweep(sid);
  const firstList = notificationHistoryService.listNotifications(sid, { category: 'expiry', limit: 50 });
  const events = new Set(firstList.notifications.map((n) => n.event_type));
  for (const expected of ['expiry.7d', 'expiry.3d', 'expiry.2d', 'expiry.1d', 'expiry.0d', 'expiry.expired']) {
    assert.ok(events.has(expected), `Missing milestone ${expected}; got ${[...events].join(', ')}`);
  }

  // Re-running sweep creates zero duplicates
  const dupSweep = await notificationScheduler.runKitchenSweep(sid);
  assert.equal(dupSweep.emittedCount, 0, 'Duplicate sweep must not re-emit identical milestones');

  // Changing expiry date cancels pending jobs and marks older unread alert superseded
  const milkAlert = firstList.notifications.find((n) => String(n.product_id) === String(milk2d.id));
  assert.ok(milkAlert);
  const futureDate = dateOffsetInTz(14, 'Asia/Kolkata');
  inventoryService.updateItem(sid, milk2d.id, { expiry_date: futureDate });
  const milkAfter = notificationHistoryService.getById(sid, milkAlert.id);
  assert.equal(milkAfter?.metadata?.superseded, true);
  assert.equal(milkAfter?.metadata?.superseded_reason, 'expiry_date_changed');

  // Deleting item cancels pending jobs and marks product_deleted
  const targetForDel = addDays('Del Item 1d', 1);
  const delEmit = await notificationEventService.emitEvent({
    sessionId: sid,
    category: 'expiry',
    eventType: 'expiry.1d',
    priority: 'high',
    title: 'Del Item expires tomorrow',
    message: 'Test',
    dedupeKey: `expiry:${targetForDel.id}:test_del`,
    sourceEntityType: 'inventory',
    sourceEntityId: targetForDel.id,
  });
  assert.equal(delEmit.emitted, true);
  inventoryService.deleteItem(sid, targetForDel.id);
  const afterDelNotif = notificationHistoryService.getById(sid, delEmit.notification!.id);
  assert.equal(afterDelNotif?.metadata?.product_deleted, true);

  // Stale processing job lock is reclaimed on restart recovery
  const recNotif = notificationHistoryService.createNotification({
    sessionId: sid,
    category: 'inventory',
    eventType: 'inventory.item_added',
    priority: 'normal',
    title: 'Restart recovery item',
    message: 'Recover me',
  });
  const recJob = notificationQueue.enqueue({
    sessionId: sid,
    notification: recNotif,
    channel: 'in_app',
    scheduledFor: new Date(Date.now() - 10_000).toISOString(),
  });
  assert.ok(recJob);
  const db = sqliteClient.getDb();
  const staleIso = new Date(Date.now() - 10 * 60_000).toISOString();
  db.prepare(`UPDATE notification_jobs SET status = 'processing', locked_at = ?, locked_by = 'crashed_worker' WHERE id = ?`)
    .run(staleIso, recJob.id);

  const reclaimed = await notificationDispatcher.processDueJobs(20);
  assert.ok(reclaimed.processed >= 1);
  assert.equal(notificationQueue.getJobStatus(recJob.id), 'sent');

  // Channel failure isolation: broken email transport must not prevent in_app delivery
  const isoEmit = await notificationEventService.emitEvent({
    sessionId: sid,
    category: 'expiry',
    eventType: 'expiry.0d',
    priority: 'critical',
    title: 'Channel Isolation Test',
    message: 'In-app must still succeed',
    channelsOverride: ['in_app', 'email'],
    processImmediately: true,
    dedupeKey: `channel_iso:${Date.now()}`,
  });
  assert.equal(isoEmit.emitted, true);
  const inAppDelivery = db
    .prepare(`SELECT status FROM notification_deliveries WHERE notification_id = ? AND channel = 'in_app' LIMIT 1`)
    .get(isoEmit.notification!.id) as { status?: string } | undefined;
  assert.equal(inAppDelivery?.status, 'sent');
});

test('P2-SCHED-01. Scheduler paginates past 200 sessions without dropping session #225', async () => {
  const db = sqliteClient.getDb();
  const totalSessions = 225;
  const targetLastSid = `sched_page_user_${String(totalSessions).padStart(4, '0')}`;
  const soonDate = dateOffsetInTz(1, 'Asia/Kolkata');

  sqliteClient.withTransaction(db, () => {
    for (let i = 1; i <= totalSessions; i += 1) {
      const sid = `sched_page_user_${String(i).padStart(4, '0')}`;
      const snap = {
        user: {
          session_id: sid,
          buddy_name: 'Maya',
          buddy_gender: 'girl',
          theme: 'light',
          language: 'en',
          allergies: [],
          diet_mode: 'all',
          skill_level: 'beginner',
          created_at: '2026-01-01 00:00:00',
        },
        inventory:
          i === totalSessions
            ? [
                {
                  id: 990001,
                  session_id: sid,
                  name: 'Session 225 Milk',
                  category: 'Dairy',
                  quantity: 1,
                  initial_quantity: 1,
                  unit: 'L',
                  expiry_date: soonDate,
                  date_type: 'expiry',
                  expiry_confidence: 'manual',
                  expiry_source: 'manual',
                  status: 'active',
                  cost: 50,
                  purchase_date: null,
                  store_name: null,
                  added_at: '2026-01-01 00:00:00',
                  consumed_at: null,
                  discarded_at: null,
                },
              ]
            : [],
      };
      db.prepare(
        `INSERT OR REPLACE INTO km_session_state (session_id, state_json, updated_at) VALUES (?, ?, ?)`
      ).run(sid, JSON.stringify(snap), new Date().toISOString());
    }
  });

  const sweep = await notificationScheduler.runKitchenSweep(undefined, 50);
  assert.ok(sweep.sessionsSwept >= totalSessions, `Expected >= ${totalSessions} sessions swept, got ${sweep.sessionsSwept}`);

  const lastUserNotifs = notificationHistoryService.listNotifications(targetLastSid, { category: 'expiry' });
  assert.ok(
    lastUserNotifs.notifications.some((n) => n.title.includes('Session 225 Milk')),
    'Session #225 beyond old LIMIT 200 cap must receive its expiry notification'
  );

  // Check scheduler telemetry shape
  const st = notificationScheduler.getStatus();
  assert.equal(typeof st.running, 'boolean');
  assert.equal(typeof st.runs_total, 'number');

  // Clean up bulk synthetic test rows
  sqliteClient.withTransaction(db, () => {
    db.prepare(`DELETE FROM km_session_state WHERE session_id LIKE 'sched_page_user_%'`).run();
    db.prepare(`DELETE FROM notification_preferences WHERE session_id LIKE 'sched_page_user_%'`).run();
  });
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
    notificationPreferenceService.updatePreferences(sid, { preferred_timezone: 'UTC' });
    const notif = notificationHistoryService.createNotification({
      sessionId: sid,
      category: 'inventory',
      eventType: 'inventory.item_added',
      priority: 'normal',
      title: 'Disk Persist Alert',
      message: 'Check read state across restart',
    });
    notificationHistoryService.markRead(sid, notif.id);
    assert.equal(store.persistSessionToDb(sid), true);

    // Simulate restart (close handle + wipe memory)
    sqliteClient.close();
    store.clearMemoryOnly(sid);
    store.ensureUserSession(sid);
    assert.ok(store.inventory.some((i) => i.session_id === sid && i.name === 'Persist Honey'));
    assert.equal(notificationHistoryService.getById(sid, notif.id)?.is_read, true);
    assert.equal(notificationPreferenceService.ensurePreferences(sid).preferred_timezone, 'UTC');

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
