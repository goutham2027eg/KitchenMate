import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

process.env.KM_NO_LISTEN = '1';

const { app } = await import('../server.js');
const { sqliteClient } = await import('../src/db/sqliteClient.js');
const { store, todayDateStr } = await import('../src/store.js');
const { inventoryService } = await import('../src/services/inventoryService.js');
const { recipeService } = await import('../src/services/recipeService.js');
const { replenishmentService } = await import('../src/services/replenishmentService.js');
const { notificationEventService } = await import('../src/notifications/NotificationEventService.js');
const { notificationHistoryService } = await import('../src/notifications/NotificationHistoryService.js');
const { notificationPreferenceService } = await import('../src/notifications/NotificationPreferenceService.js');
const { notificationPushService } = await import('../src/notifications/NotificationPushService.js');
const { notificationEmailService } = await import('../src/notifications/NotificationEmailService.js');
const { notificationDispatcher } = await import('../src/notifications/NotificationDeliveryService.js');
const { notificationScheduler } = await import('../src/notifications/NotificationScheduler.js');

let server: http.Server;
let baseUrl = '';

async function startTestServer() {
  return new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as any;
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
}

async function reqJson(route: string, method = 'GET', body?: any, cookieSid = 'qa_notif_main') {
  const res = await fetch(`${baseUrl}${route}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Cookie: `km_session_id=${cookieSid}`,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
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

async function reqText(route: string, cookieSid = 'qa_notif_main') {
  const res = await fetch(`${baseUrl}${route}`, {
    method: 'GET',
    headers: { Cookie: `km_session_id=${cookieSid}` },
  });
  const text = await res.text();
  return { status: res.status, text, headers: res.headers };
}

test.before(async () => {
  await startTestServer();
});

test.after(async () => {
  notificationPushService.setTestSendHook(null);
  notificationEmailService.setTestTransport(null);
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

test('NTF-01. Notification Center pages, Bell UI, and /sw.js Service Worker render cleanly', async () => {
  const nPage = await reqText('/notifications');
  assert.equal(nPage.status, 200);
  assert.ok(nPage.text.includes('kmNotificationsPage'));
  assert.ok(nPage.text.includes('kmNotifBellBtn'));
  assert.ok(nPage.text.includes('/static/js/notifications.js'));

  const sPage = await reqText('/notifications/settings');
  assert.equal(sPage.status, 200);
  assert.ok(sPage.text.includes('kmNotificationSettingsPage'));
  assert.ok(sPage.text.includes('enablePushBtn'));

  const sw = await reqText('/sw.js');
  assert.equal(sw.status, 200);
  assert.match(sw.headers.get('content-type') || '', /javascript/);
  assert.equal(sw.headers.get('service-worker-allowed'), '/');
  assert.ok(sw.text.includes('notificationclick'));
});

test('NTF-02. In-App CRUD, filtering, Today/Yesterday/Earlier grouping, and cross-session isolation', async () => {
  const sidA = 'qa_ntf_user_a';
  const sidB = 'qa_ntf_user_b';
  store.resetSession(sidA);
  store.resetSession(sidB);
  store.ensureUserSession(sidA);
  store.ensureUserSession(sidB);

  const out1 = await notificationEventService.emitEvent({
    sessionId: sidA,
    category: 'expiry',
    eventType: 'expiry.1d',
    priority: 'high',
    title: 'Paneer expires tomorrow',
    message: 'Use Paneer in dinner tonight.',
    actionLabel: 'Use First',
    actionUrl: '/use-first',
    processImmediately: true,
  });
  assert.equal(out1.emitted, true);
  assert.ok(out1.notification?.id);

  // Insert an older notification directly with yesterday & 5-days-ago timestamps to verify grouping
  const yest = notificationHistoryService.createNotification({
    sessionId: sidA,
    category: 'shopping',
    eventType: 'shopping.low',
    priority: 'normal',
    title: 'Milk running low',
    message: 'Add Milk to Smart Cart.',
  });
  const old = notificationHistoryService.createNotification({
    sessionId: sidA,
    category: 'recipes',
    eventType: 'recipe.match',
    priority: 'low',
    title: 'Tomato Soup match',
    message: '90% pantry match ready.',
  });

  const db = sqliteClient.getDb();
  const yesterdayIso = new Date(Date.now() - 24 * 3600_000).toISOString();
  const earlierIso = new Date(Date.now() - 5 * 24 * 3600_000).toISOString();
  db.prepare('UPDATE notifications SET created_at = ? WHERE id = ?').run(yesterdayIso, yest.id);
  db.prepare('UPDATE notifications SET created_at = ? WHERE id = ?').run(earlierIso, old.id);

  const listAll = await reqJson('/api/notifications', 'GET', undefined, sidA);
  assert.equal(listAll.status, 200);
  assert.ok(listAll.json.unread_count >= 3);
  assert.ok(listAll.json.groups.today.some((n: any) => n.id === out1.notification!.id));
  assert.ok(listAll.json.groups.yesterday.some((n: any) => n.id === yest.id));
  assert.ok(listAll.json.groups.earlier.some((n: any) => n.id === old.id));

  const listExpiry = await reqJson('/api/notifications?category=expiry', 'GET', undefined, sidA);
  assert.equal(listExpiry.status, 200);
  assert.ok(listExpiry.json.notifications.every((n: any) => n.category === 'expiry'));

  // Cross-session isolation: User B cannot read/mark/delete User A's notification
  const crossRead = await reqJson(`/api/notifications/${out1.notification!.id}/read`, 'POST', {}, sidB);
  assert.equal(crossRead.status, 404);
  const crossDel = await reqJson(`/api/notifications/${out1.notification!.id}`, 'DELETE', undefined, sidB);
  assert.equal(crossDel.status, 404);

  // User A marks read, marks all read, and deletes
  const markOne = await reqJson(`/api/notifications/${out1.notification!.id}/read`, 'POST', {}, sidA);
  assert.equal(markOne.status, 200);
  assert.equal(markOne.json.notification.is_read, true);

  const unreadList = await reqJson('/api/notifications?unread_only=1', 'GET', undefined, sidA);
  assert.ok(!unreadList.json.notifications.some((n: any) => n.id === out1.notification!.id));

  const markAll = await reqJson('/api/notifications/read-all', 'POST', {}, sidA);
  assert.equal(markAll.status, 200);
  assert.equal(markAll.json.unread_count, 0);

  const delOne = await reqJson(`/api/notifications/${old.id}`, 'DELETE', undefined, sidA);
  assert.equal(delOne.status, 200);
  const afterDel = await reqJson('/api/notifications', 'GET', undefined, sidA);
  assert.ok(!afterDel.json.notifications.some((n: any) => n.id === old.id));
});

test('NTF-03. Real-time SSE stream emits notification.unread_count and live notification.new', async () => {
  const sid = 'qa_ntf_sse';
  store.ensureUserSession(sid);

  const res = await fetch(`${baseUrl}/api/events`, {
    headers: { Cookie: `km_session_id=${sid}` },
  });
  assert.equal(res.status, 200);
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();

  let buffer = '';
  const firstChunk = await reader.read();
  buffer += decoder.decode(firstChunk.value || new Uint8Array());
  assert.ok(buffer.includes('event: connected'));
  assert.ok(buffer.includes('event: notification.unread_count'));

  await notificationEventService.emitEvent({
    sessionId: sid,
    category: 'maya',
    eventType: 'maya.sse_test',
    priority: 'high',
    title: 'Live SSE Alert',
    message: 'Real-time push check.',
    processImmediately: true,
  });

  const nextChunk = await reader.read();
  buffer += decoder.decode(nextChunk.value || new Uint8Array());
  assert.ok(buffer.includes('event: notification.new'));
  assert.ok(buffer.includes('Live SSE Alert'));
  await reader.cancel();
});

test('NTF-04. Web Push multi-device CRUD, key redaction, payload sanitization, and 410 expired cleanup', async () => {
  const sid = 'qa_ntf_push';
  const sidOther = 'qa_ntf_push_other';
  store.ensureUserSession(sid);
  store.ensureUserSession(sidOther);

  // Reject insecure HTTP non-local push endpoint
  const badSub = await reqJson(
    '/api/notifications/push/subscribe',
    'POST',
    {
      endpoint: 'http://insecure.example.com/push/123',
      keys: { p256dh: 'BOr7jP5M2A_valid_p256dh_key_value_123456', auth: 'auth_secret_123456' },
    },
    sid
  );
  assert.equal(badSub.status, 400);

  // Register 2 devices for same session
  const sub1 = await reqJson(
    '/api/notifications/push/subscribe',
    'POST',
    {
      endpoint: 'https://fcm.googleapis.com/fcm/send/device-alpha-token',
      keys: { p256dh: 'BOr7jP5M2A_valid_p256dh_key_alpha_123456', auth: 'alpha_auth_12345' },
      device_label: 'Laptop Chrome',
    },
    sid
  );
  assert.equal(sub1.status, 201);
  assert.equal(sub1.json.subscription.device_label, 'Laptop Chrome');
  // Secrets must NOT be echoed back
  assert.equal(sub1.json.subscription.p256dh, undefined);
  assert.equal(sub1.json.subscription.auth, undefined);

  const sub2 = await reqJson(
    '/api/notifications/push/subscribe',
    'POST',
    {
      endpoint: 'https://updates.push.services.mozilla.com/wpush/v2/device-beta-token',
      keys: { p256dh: 'BOr7jP5M2A_valid_p256dh_key_beta_123456', auth: 'beta_auth_12345' },
      device_label: 'Phone Firefox',
    },
    sid
  );
  assert.equal(sub2.status, 201);

  // Cross-user delete must fail
  const crossDel = await reqJson(
    '/api/notifications/push/subscribe',
    'DELETE',
    { id: sub1.json.subscription.id },
    sidOther
  );
  assert.equal(crossDel.status, 404);

  // Hook Web Push send: device-alpha succeeds, device-beta returns 410 Gone (expired)
  const sentPayloads: Array<{ endpoint: string; payload: any }> = [];
  notificationPushService.setTestSendHook(async (subscription, payloadStr) => {
    const parsed = JSON.parse(payloadStr);
    sentPayloads.push({ endpoint: subscription.endpoint, payload: parsed });
    if (subscription.endpoint.includes('device-beta-token')) {
      const err: any = new Error('Subscription expired');
      err.statusCode = 410;
      throw err;
    }
    return { statusCode: 201 };
  });

  const testOut = await reqJson('/api/notifications/test', 'POST', { channel: 'push' }, sid);
  assert.equal(testOut.status, 200);
  assert.equal(testOut.json.success, true);
  assert.equal(sentPayloads.length, 2);
  assert.ok(!JSON.stringify(sentPayloads).includes('alpha_auth_12345'));

  // Device beta (410) must be automatically removed while device alpha stays active
  const listAfter = await reqJson('/api/notifications/push/subscriptions', 'GET', undefined, sid);
  assert.equal(listAfter.status, 200);
  assert.equal(listAfter.json.subscriptions.length, 1);
  assert.equal(listAfter.json.subscriptions[0].device_label, 'Laptop Chrome');

  notificationPushService.setTestSendHook(null);
});

test('NTF-05. Email unconfigured honesty, validation, retry on failure, HTML escaping, and signed unsubscribe security policy', async () => {
  const sid = 'qa_ntf_email';
  store.ensureUserSession(sid);

  // Invalid email rejected
  const badEmail = await reqJson(
    '/api/notifications/preferences',
    'POST',
    { email: 'not-an-email' },
    sid
  );
  assert.equal(badEmail.status, 400);

  // Valid email saved
  const okEmail = await reqJson(
    '/api/notifications/preferences',
    'POST',
    { email: 'chef@kitchenmate.test', email_enabled: true },
    sid
  );
  assert.equal(okEmail.status, 200);

  // When unconfigured, test email reports skipped_unconfigured (never fakes sent!)
  const prevEmailProvider = process.env.EMAIL_PROVIDER;
  process.env.EMAIL_PROVIDER = 'none';
  try {
    notificationEmailService.setTestTransport(null);
    const uncfgTest = await reqJson('/api/notifications/test', 'POST', { channel: 'email' }, sid);
    assert.equal(uncfgTest.status, 200);
    assert.equal(uncfgTest.json.delivery_results[0].status, 'skipped_unconfigured');
  } finally {
    if (prevEmailProvider === undefined) delete process.env.EMAIL_PROVIDER;
    else process.env.EMAIL_PROVIDER = prevEmailProvider;
  }

  // Inject transport that fails transiently once, then succeeds on retry
  let calls = 0;
  const deliveredMessages: any[] = [];
  notificationEmailService.setTestTransport(async (msg) => {
    calls += 1;
    if (calls === 1) {
      const err: any = new Error('Temporary SMTP 421 rate limit');
      err.responseCode = 421;
      throw err;
    }
    deliveredMessages.push(msg);
    return { messageId: `msg_${calls}` };
  });

  const emitXssTest = await notificationEventService.emitEvent({
    sessionId: sid,
    category: 'expiry',
    eventType: 'expiry.0d',
    priority: 'critical',
    title: '<script>alert(1)</script> Milk expires today',
    message: 'Cook <img src=x onerror=alert(1)> Milk immediately.',
    channelsOverride: ['email'],
    processImmediately: true,
  });
  assert.equal(emitXssTest.immediateResults?.[0].status, 'retrying');

  // Force next_retry_at into the past and process due retry job
  const db = sqliteClient.getDb();
  db.prepare(
    `UPDATE notification_jobs SET next_retry_at = ? WHERE notification_id = ? AND channel = 'email'`
  ).run(new Date(Date.now() - 1000).toISOString(), emitXssTest.notification!.id);

  const retryRun = await notificationDispatcher.processDueJobs(20);
  assert.equal(retryRun.sent, 1);
  assert.equal(deliveredMessages.length, 1);
  assert.ok(!deliveredMessages[0].html.includes('<script>'));
  assert.ok(deliveredMessages[0].html.includes('&lt;script&gt;'));
  assert.ok(deliveredMessages[0].headers['List-Unsubscribe']);

  // Tampered unsubscribe token rejected
  const badUnsub = await reqJson('/api/notifications/unsubscribe?token=tampered.token', 'GET', undefined, sid);
  assert.equal(badUnsub.status, 400);

  // Extract signed unsubscribe token and apply it
  const unsubHeader = String(deliveredMessages[0].headers['List-Unsubscribe']);
  const match = unsubHeader.match(/token=([^>&\s]+)/);
  assert.ok(match && match[1]);
  const token = decodeURIComponent(match[1]);

  const okUnsub = await reqJson(`/api/notifications/unsubscribe?token=${encodeURIComponent(token)}`, 'GET', undefined, sid);
  assert.equal(okUnsub.status, 200);
  assert.equal(okUnsub.json.ok, true);

  // Non-security email must now be suppressed for expiry category
  const suppressedExpiry = await notificationEventService.emitEvent({
    sessionId: sid,
    category: 'expiry',
    eventType: 'expiry.3d',
    priority: 'high',
    title: 'Yogurt expiring soon',
    message: 'Expires in 3 days',
    channelsOverride: ['email'],
    processImmediately: true,
  });
  assert.equal(suppressedExpiry.decision.channels.find((c) => c.channel === 'email')?.enabled, false);

  // Mandatory security email still delivers even after category unsubscribe
  const secEmail = await notificationEventService.emitEvent({
    sessionId: sid,
    category: 'security',
    eventType: 'security.password_change',
    priority: 'critical',
    title: 'Security Alert: New Sign-In',
    message: 'New session detected on Kitchen Mate.',
    channelsOverride: ['email'],
    processImmediately: true,
  });
  assert.equal(secEmail.immediateResults?.[0].status, 'sent');
  assert.equal(deliveredMessages.length, 2);

  notificationEmailService.setTestTransport(null);
});

test('NTF-06. Daily Digest bundling, Quiet Hours deferral, Deduplication & Kitchen Feature Integration + Suppression', async () => {
  const sid = 'qa_ntf_integration';
  store.resetSession(sid);
  store.ensureUserSession(sid);

  // Configure Daily Digest + Quiet Hours spanning full 24h window via start=00:00 end=23:59
  const sentDigests: any[] = [];
  notificationEmailService.setTestTransport(async (msg) => {
    sentDigests.push(msg);
    return { messageId: `digest_${sentDigests.length}` };
  });

  await reqJson(
    '/api/notifications/preferences',
    'POST',
    {
      email: 'digest@kitchenmate.test',
      email_enabled: true,
      frequency_mode: 'daily_digest',
      preferred_timezone: 'UTC',
      quiet_hours_enabled: true,
      quiet_hours_start: '00:00',
      quiet_hours_end: '23:59',
    },
    sid
  );

  // Normal alert inside quiet hours + daily digest must NOT send email immediately
  const normalOut = await notificationEventService.emitEvent({
    sessionId: sid,
    category: 'recipes',
    eventType: 'recipe.suggestion',
    priority: 'normal',
    title: 'Digest Item 1: Dal Tadka',
    message: 'Uses expiring tomatoes.',
    dedupeKey: 'digest_test_1',
    processImmediately: true,
  });
  assert.equal(normalOut.emitted, true);
  assert.equal(sentDigests.length, 0);

  // Duplicate dedupeKey suppressed
  const dupOut = await notificationEventService.emitEvent({
    sessionId: sid,
    category: 'recipes',
    eventType: 'recipe.suggestion',
    priority: 'normal',
    title: 'Digest Item 1: Dal Tadka',
    message: 'Duplicate check.',
    dedupeKey: 'digest_test_1',
  });
  assert.equal(dupOut.emitted, false);

  await notificationEventService.emitEvent({
    sessionId: sid,
    category: 'shopping',
    eventType: 'shopping.suggestion',
    priority: 'normal',
    title: 'Digest Item 2: Oats Low Stock',
    message: 'Add Oats to Smart Cart.',
    processImmediately: true,
  });

  // Simulate digest delivery window arriving
  const db = sqliteClient.getDb();
  db.prepare(`UPDATE notification_jobs SET scheduled_for = ? WHERE session_id = ? AND channel = 'email'`).run(
    new Date(Date.now() - 1000).toISOString(),
    sid
  );
  const digestRun = await notificationDispatcher.processDueJobs(20);
  assert.ok(digestRun.sent >= 1);
  assert.equal(sentDigests.length, 1);
  assert.ok(sentDigests[0].subject.includes('Daily Kitchen Digest'));
  assert.ok(sentDigests[0].html.includes('Digest Item 1') && sentDigests[0].html.includes('Digest Item 2'));

  // Kitchen Inventory + Expiry (7d, 3d, 1d, 0d) + Consume suppression
  const tom = inventoryService.addItem({
    sessionId: sid,
    name: 'QA Fresh Tomatoes',
    category: 'Produce',
    quantity: 2,
    unit: 'pcs',
    expiryDate: todayDateStr(3),
  });
  const sweep1 = await notificationScheduler.runKitchenSweep(sid);
  assert.ok(sweep1.emittedCount >= 1);

  // Consuming the item immediately cancels pending jobs for that entity
  const consumed = inventoryService.consumeItem(sid, tom.id);
  assert.equal(consumed.success, true);

  // Test recipe rescue + auto-replenishment integration
  inventoryService.addItem({
    sessionId: sid,
    name: 'Spinach',
    category: 'Produce',
    quantity: 1,
    unit: 'bunch',
    expiryDate: todayDateStr(0),
  });
  await recipeService.generatePantryRescueRecipe(sid);
  replenishmentService.checkAndAddExpiryReplacements(sid);

  const history = await reqJson('/api/notifications', 'GET', undefined, sid);
  assert.ok(history.json.notifications.some((n: any) => n.category === 'recipes'));
  assert.ok(history.json.notifications.some((n: any) => n.category === 'expiry'));

  notificationEmailService.setTestTransport(null);
});

test('NTF-07. Durable persistence across SQLite file-backed reopen/restart', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'km-notif-restart-'));
  const dbFile = path.join(tempDir, 'restart_test.db');
  const prevForce = process.env.KM_FORCE_DISK_DB;
  const prevDbPath = process.env.DATABASE_PATH;

  try {
    process.env.KM_FORCE_DISK_DB = '1';
    process.env.DATABASE_PATH = dbFile;

    const sid = 'qa_ntf_restart';
    store.ensureUserSession(sid);
    notificationPreferenceService.updatePreferences(sid, {
      email: 'persist@kitchenmate.test',
      email_enabled: true,
    });

    const n = notificationHistoryService.createNotification({
      sessionId: sid,
      category: 'expiry',
      eventType: 'expiry.1d',
      priority: 'high',
      title: 'Restart Survival Milk',
      message: 'Queued before simulated restart.',
    });

    const db = sqliteClient.getDb();
    db.prepare(
      `INSERT INTO notification_jobs (
        id, session_id, notification_id, channel, status, idempotency_key,
        scheduled_for, attempts, max_attempts, payload_json, created_at, updated_at
      ) VALUES (?, ?, ?, 'email', 'pending', ?, ?, 0, 3, '{}', ?, ?)`
    ).run(
      'job_restart_1',
      sid,
      n.id,
      `restart:${n.id}`,
      new Date(Date.now() - 2000).toISOString(),
      new Date().toISOString(),
      new Date().toISOString()
    );

    // Force DB close & re-open from disk (simulates server process restart)
    db.close();
    (sqliteClient as any).db = null;
    (sqliteClient as any).activePath = '';

    let deliveredAfterRestart = false;
    notificationEmailService.setTestTransport(async (msg) => {
      if (msg.subject.includes('Restart Survival Milk')) deliveredAfterRestart = true;
      return { messageId: 'restart_ok' };
    });

    const loaded = notificationHistoryService.getById(sid, n.id);
    assert.ok(loaded);
    assert.equal(loaded!.title, 'Restart Survival Milk');

    const processed = await notificationDispatcher.processDueJobs(10);
    assert.ok(processed.sent >= 1);
    assert.equal(deliveredAfterRestart, true);
  } finally {
    notificationEmailService.setTestTransport(null);
    const curDb = (sqliteClient as any).db;
    if (curDb) {
      try {
        curDb.close();
      } catch {}
      (sqliteClient as any).db = null;
      (sqliteClient as any).activePath = '';
    }
    if (prevForce === undefined) delete process.env.KM_FORCE_DISK_DB;
    else process.env.KM_FORCE_DISK_DB = prevForce;
    if (prevDbPath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prevDbPath;
    sqliteClient.getDb();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
