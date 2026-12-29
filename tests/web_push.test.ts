import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

process.env.KM_NO_LISTEN = '1';
process.env.KM_SQLITE_IN_MEMORY = '1';
process.env.VAPID_PUBLIC_KEY = '';
process.env.VAPID_PRIVATE_KEY = '';
process.env.CRON_SECRET = '';

const { app } = await import('../server.js');
const { sqliteClient } = await import('../src/db/sqliteClient.js');
const { store } = await import('../src/store.js');
const { inventoryService } = await import('../src/services/inventoryService.js');
const { expiryReminderService } = await import('../src/services/expiryReminderService.js');
const { webPushService, signPushAckToken } = await import('../src/services/webPushService.js');

let server: http.Server;
let baseUrl = '';

const FAKE_P256DH = 'B' + 'A'.repeat(86);
const FAKE_AUTH = 'k9sLmN2pQ4rT6vX8yZ0b';

function makeSubPayload(endpoint: string, label?: string) {
  return {
    endpoint,
    keys: {
      p256dh: FAKE_P256DH,
      auth: FAKE_AUTH,
    },
    ...(label ? { device_label: label } : {}),
  };
}

async function reqJson(
  p: string,
  method = 'GET',
  body?: any,
  cookie?: string,
  extraHeaders: Record<string, string> = {}
) {
  const res = await fetch(`${baseUrl}${p}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...extraHeaders,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return {
    status: res.status,
    json,
    text,
    cookie: res.headers.get('set-cookie')?.split(';')[0] || cookie || '',
  };
}

before(async () => {
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as any;
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  webPushService.setPushSenderForTest(null);
  process.env.CRON_SECRET = '';
  process.env.VAPID_PUBLIC_KEY = '';
  process.env.VAPID_PRIVATE_KEY = '';
  server.closeAllConnections?.();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

test('WP-01. Migration 011 schema & zero secret leakage in public config', async () => {
  const migrations = sqliteClient.getAppliedMigrations();
  assert.ok(migrations.some((m) => m.version === 11 && m.name === '011_web_push_production'));
  assert.equal(sqliteClient.verifyForeignKeysEnabled(), true);

  const cfg = await reqJson('/api/push/config');
  assert.equal(cfg.status, 200);
  assert.equal(cfg.json.configured, false);
  assert.equal(cfg.json.vapidPublicKey, null);
  assert.equal(JSON.stringify(cfg.json).includes('PRIVATE'), false);
  assert.deepEqual(cfg.json.deliveryStages, [
    'job_created',
    'provider_accepted',
    'browser_received',
    'notification_displayed',
  ]);
});

test('WP-02. Unconfigured VAPID fails closed (503) without inventing credentials', async () => {
  webPushService.setPushSenderForTest(null);
  const sub = await reqJson(
    '/api/push/subscribe',
    'POST',
    makeSubPayload('https://fcm.googleapis.com/fcm/send/unconfigured-1')
  );
  assert.equal(sub.status, 503);
  const testRes = await reqJson('/api/push/test', 'POST', {}, sub.cookie);
  assert.equal(testRes.status, 503);
});

test('WP-03. Multi-device subscribe, validation guards, masked endpoints & user isolation', async () => {
  webPushService.setPushSenderForTest(async () => ({ statusCode: 201 }));
  const sessA = await reqJson('/api/push/status');
  const cookieA = sessA.cookie;
  const sessB = await reqJson('/api/push/status');
  const cookieB = sessB.cookie;

  // Reject bad keys
  const badKey = await reqJson(
    '/api/push/subscribe',
    'POST',
    { endpoint: 'https://fcm.googleapis.com/fcm/send/bad', keys: { p256dh: 'short', auth: 'x' } },
    cookieA
  );
  assert.equal(badKey.status, 400);

  // Two devices for user A
  const sub1 = await reqJson(
    '/api/push/subscribe',
    'POST',
    makeSubPayload('https://fcm.googleapis.com/fcm/send/device-a-1-secret', 'Pixel 9 Chrome'),
    cookieA
  );
  assert.equal(sub1.status, 201);
  const sub1Id = sub1.json.subscription.id;

  const sub2 = await reqJson(
    '/api/push/subscribe',
    'POST',
    makeSubPayload('https://updates.push.services.mozilla.com/wpush/v2/device-a-2-secret', 'Desktop Firefox'),
    cookieA
  );
  assert.equal(sub2.status, 201);

  // Status never exposes raw endpoint, p256dh, or auth secrets
  const statusA = await reqJson('/api/push/status', 'GET', undefined, cookieA);
  assert.equal(statusA.status, 200);
  assert.equal(statusA.json.active_device_count, 2);
  const serialized = JSON.stringify(statusA.json);
  assert.equal(serialized.includes('device-a-1-secret'), false);
  assert.equal(serialized.includes(FAKE_P256DH), false);
  assert.equal(serialized.includes(FAKE_AUTH), false);

  // User B cannot see or delete User A's subscription
  const statusB = await reqJson('/api/push/status', 'GET', undefined, cookieB);
  assert.equal(statusB.json.active_device_count, 0);
  const crossDel = await reqJson(`/api/push/subscriptions/${sub1Id}`, 'DELETE', undefined, cookieB);
  assert.equal(crossDel.status, 404);

  // Clean unsubscribe by owner
  const ownDel = await reqJson(`/api/push/subscriptions/${sub1Id}`, 'DELETE', undefined, cookieA);
  assert.equal(ownDel.status, 200);
  const afterA = await reqJson('/api/push/status', 'GET', undefined, cookieA);
  assert.equal(afterA.json.active_device_count, 1);
});

test('WP-04. Expiry reminder lifecycle syncs, recalculates, and cancels push jobs', () => {
  const sid = 'wp_lifecycle_user';
  store.resetSession(sid);
  store.ensureUserSession(sid);
  const milk = inventoryService.addItem({
    sessionId: sid,
    name: 'Organic Milk',
    category: 'Dairy',
    quantity: 1,
    unit: 'L',
    expiryDate: '2026-12-31',
  });

  const rem = expiryReminderService.createReminder(sid, {
    product_id: milk.id,
    preset_type: '1d',
    local_time: '09:00',
    timezone: 'Asia/Kolkata',
  });

  const db = sqliteClient.getDb();
  const job1 = db
    .prepare(`SELECT * FROM notification_jobs WHERE source_reminder_id = ? AND status = 'pending'`)
    .get(rem.id) as any;
  assert.ok(job1, 'Creating reminder should enqueue paired push job');

  // Expiry change recalculates preset -> cancels old job & creates new job
  expiryReminderService.onProductUpdated(sid, milk.id, milk.name, '2027-01-05');
  const oldRow = db.prepare('SELECT status FROM notification_jobs WHERE id = ?').get(job1.id) as any;
  assert.equal(oldRow.status, 'cancelled');
  const newJob = db
    .prepare(`SELECT * FROM notification_jobs WHERE source_reminder_id = ? AND status = 'pending'`)
    .get(rem.id) as any;
  assert.ok(newJob && newJob.id !== job1.id);

  // Consuming product cancels remaining push job
  inventoryService.consumeItem(sid, milk.id);
  const cancelled = db.prepare('SELECT status FROM notification_jobs WHERE id = ?').get(newJob.id) as any;
  assert.equal(cancelled.status, 'cancelled');
});

test('WP-05. 4-stage delivery tracking, HMAC ACK security, duplicate prevention & expired cleanup', async () => {
  const sid = 'wp_dispatch_user';
  store.resetSession(sid);
  store.ensureUserSession(sid);
  const activeSub = webPushService.subscribe(
    sid,
    null,
    makeSubPayload('https://fcm.googleapis.com/fcm/send/active-ok', 'Active Chrome'),
    'Chrome/130 Windows'
  );
  const expiredSub = webPushService.subscribe(
    sid,
    null,
    makeSubPayload('https://fcm.googleapis.com/fcm/send/expired-410', 'Old Phone'),
    'Chrome/110 Android'
  );

  const sentEndpoints: string[] = [];
  let capturedData: any = null;
  webPushService.setPushSenderForTest(async (req) => {
    sentEndpoints.push(req.endpoint);
    if (req.endpoint.includes('expired-410')) {
      throw Object.assign(new Error('Gone'), { statusCode: 410 });
    }
    capturedData = JSON.parse(req.payload).data;
    return { statusCode: 201 };
  });

  const { jobId } = webPushService.enqueueCustomJob({
    sessionId: sid,
    category: 'expiry',
    title: 'Milk expires tomorrow',
    body: 'Use Organic Milk before expiry.',
    url: '/use-first',
    idempotencyKey: `wp05:${Date.now()}`,
  });

  const d1 = await webPushService.dispatchDueJobs({ sessionId: sid, jobId });
  assert.equal(d1.accepted, 1);
  assert.equal(d1.expired_cleaned, 1);
  assert.equal(sentEndpoints.length, 2);

  // Expired subscription automatically deactivated
  const remaining = webPushService.listSubscriptions(sid, false);
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].id, activeSub.id);
  const allSubs = webPushService.listSubscriptions(sid, true);
  const expRow = allSubs.find((s) => s.id === expiredSub.id);
  assert.equal(expRow?.is_active, false);
  assert.equal(expRow?.deactivated_reason, 'http_410_expired');

  // Re-dispatching same job is a strict NO-OP (duplicate prevented)
  const d2 = await webPushService.dispatchDueJobs({ sessionId: sid, jobId });
  assert.equal(d2.claimed, 0);

  // Service worker stage ACK requires valid HMAC token
  const forged = await reqJson('/api/push/ack', 'POST', {
    job_id: jobId,
    subscription_id: activeSub.id,
    stage: 'browser_received',
    ack_token: 'forged_bad_token',
  });
  assert.equal(forged.status, 403);

  assert.ok(capturedData?.ack_token, 'Push payload must include HMAC ack_token');
  const ackRecv = await reqJson('/api/push/ack', 'POST', {
    job_id: jobId,
    subscription_id: activeSub.id,
    stage: 'browser_received',
    ack_token: capturedData.ack_token,
  });
  assert.equal(ackRecv.status, 200);

  const ackDisp = await reqJson('/api/push/ack', 'POST', {
    job_id: jobId,
    subscription_id: activeSub.id,
    stage: 'notification_displayed',
    ack_token: signPushAckToken(jobId, activeSub.id, sid),
  });
  assert.equal(ackDisp.status, 200);

  const attempts = webPushService.listDeliveryAttempts(sid, 20).filter((a) => a.job_id === jobId);
  const stages = new Set(attempts.map((a) => a.stage));
  assert.ok(stages.has('job_created'));
  assert.ok(stages.has('provider_accepted'));
  assert.ok(stages.has('expired_subscription'));
  assert.ok(stages.has('browser_received'));
  assert.ok(stages.has('notification_displayed'));
});

test('WP-06. Transient 503 retries with exponential backoff and succeeds; permanent 400 fails immediately', async () => {
  const sid = 'wp_retry_user';
  store.resetSession(sid);
  store.ensureUserSession(sid);
  webPushService.subscribe(
    sid,
    null,
    makeSubPayload('https://fcm.googleapis.com/fcm/send/retry-device', 'Retry Device')
  );

  let callCount = 0;
  webPushService.setPushSenderForTest(async () => {
    callCount += 1;
    if (callCount === 1) throw Object.assign(new Error('Service Unavailable'), { statusCode: 503 });
    return { statusCode: 201 };
  });

  const baseNow = new Date('2026-12-29T10:00:00.000Z');
  const { jobId } = webPushService.enqueueCustomJob({
    sessionId: sid,
    category: 'reminders',
    title: 'Retry test',
    body: 'Body',
    scheduledFor: baseNow.toISOString(),
    idempotencyKey: `wp06_retry:${Date.now()}`,
  });

  const r1 = await webPushService.dispatchDueJobs({ sessionId: sid, jobId, now: baseNow });
  assert.equal(r1.retrying, 1);
  // Before backoff window expires, must not re-fire
  const tooEarly = await webPushService.dispatchDueJobs({
    sessionId: sid,
    jobId,
    now: new Date(baseNow.getTime() + 10_000),
  });
  assert.equal(tooEarly.claimed, 0);
  // After 1-minute backoff expires, retries and succeeds
  const r2 = await webPushService.dispatchDueJobs({
    sessionId: sid,
    jobId,
    now: new Date(baseNow.getTime() + 65_000),
  });
  assert.equal(r2.accepted, 1);

  // Permanent HTTP 400 fails without retrying
  webPushService.setPushSenderForTest(async () => {
    throw Object.assign(new Error('Bad Request'), { statusCode: 400 });
  });
  const perm = webPushService.enqueueCustomJob({
    sessionId: sid,
    category: 'reminders',
    title: 'Permanent fail',
    body: 'Body',
    scheduledFor: baseNow.toISOString(),
    idempotencyKey: `wp06_perm:${Date.now()}`,
  });
  const rp = await webPushService.dispatchDueJobs({ sessionId: sid, jobId: perm.jobId, now: baseNow });
  assert.equal(rp.failed, 1);
  assert.equal(rp.retrying, 0);
});

test('WP-07. Quiet hours deferral, category opt-out & Vercel CRON_SECRET auth', async () => {
  const sid = 'wp_policy_user';
  store.resetSession(sid);
  store.ensureUserSession(sid);
  webPushService.subscribe(
    sid,
    null,
    makeSubPayload('https://fcm.googleapis.com/fcm/send/policy-device', 'Policy Device')
  );
  webPushService.updatePreferences(sid, {
    preferred_timezone: 'Asia/Kolkata',
    quiet_hours_enabled: true,
    quiet_hours_start: '22:00',
    quiet_hours_end: '07:00',
    categories: { price_alerts: false },
  });
  webPushService.setPushSenderForTest(async () => ({ statusCode: 201 }));

  // 2026-12-29T18:00:00Z = 2026-12-29 23:30 IST (inside quiet hours)
  const quietNow = new Date('2026-12-29T18:00:00.000Z');
  const qJob = webPushService.enqueueCustomJob({
    sessionId: sid,
    category: 'reminders',
    title: 'Quiet test',
    body: 'Should defer',
    scheduledFor: quietNow.toISOString(),
    idempotencyKey: `wp07_qh:${Date.now()}`,
  });
  const qr = await webPushService.dispatchDueJobs({ sessionId: sid, jobId: qJob.jobId, now: quietNow });
  assert.equal(qr.deferred, 1);

  // Disabled category suppressed
  const catJob = webPushService.enqueueCustomJob({
    sessionId: sid,
    category: 'price_alerts',
    title: 'Price drop',
    body: 'Suppressed',
    scheduledFor: quietNow.toISOString(),
    idempotencyKey: `wp07_cat:${Date.now()}`,
  });
  const cr = await webPushService.dispatchDueJobs({ sessionId: sid, jobId: catJob.jobId, now: quietNow });
  assert.equal(cr.skipped, 1);

  // Vercel Schedule endpoint fails closed without CRON_SECRET
  process.env.CRON_SECRET = '';
  const noSecret = await reqJson('/api/internal/push-dispatch', 'POST');
  assert.equal(noSecret.status, 503);

  const secret = crypto.randomBytes(24).toString('hex');
  process.env.CRON_SECRET = secret;
  const badAuth = await reqJson('/api/internal/push-dispatch', 'POST', {}, undefined, {
    Authorization: 'Bearer wrong-secret-value',
  });
  assert.equal(badAuth.status, 401);

  const okAuth = await reqJson('/api/internal/push-dispatch', 'POST', {}, undefined, {
    Authorization: `Bearer ${secret}`,
  });
  assert.equal(okAuth.status, 200);
  assert.equal(okAuth.json.success, true);
});

test('WP-08. File-backed SQLite restart preserves push subscriptions, jobs & attempts', () => {
  const prevMem = process.env.KM_SQLITE_IN_MEMORY;
  const prevForce = process.env.KM_FORCE_DISK_DB;
  const prevPath = process.env.DATABASE_PATH;
  const tmpFile = path.join(os.tmpdir(), `km_wp_persist_${Date.now()}.db`);

  try {
    process.env.KM_SQLITE_IN_MEMORY = '0';
    process.env.KM_FORCE_DISK_DB = '1';
    process.env.DATABASE_PATH = tmpFile;
    sqliteClient.close();

    const sid = 'wp_persist_user';
    const sub = webPushService.subscribe(
      sid,
      null,
      makeSubPayload('https://fcm.googleapis.com/fcm/send/persist-endpoint', 'Persist Device')
    );
    const { jobId } = webPushService.enqueueCustomJob({
      sessionId: sid,
      category: 'expiry',
      title: 'Persist test',
      body: 'Should survive DB close/reopen',
      idempotencyKey: 'wp08_persist_job',
    });

    // Simulate full server restart
    sqliteClient.close();

    const subsAfter = webPushService.listSubscriptions(sid, false);
    assert.equal(subsAfter.length, 1);
    assert.equal(subsAfter[0].id, sub.id);
    const attemptsAfter = webPushService.listDeliveryAttempts(sid, 10);
    assert.ok(attemptsAfter.some((a) => a.job_id === jobId && a.stage === 'job_created'));
  } finally {
    sqliteClient.close();
    for (const suf of ['', '-wal', '-shm']) {
      if (fs.existsSync(`${tmpFile}${suf}`)) fs.unlinkSync(`${tmpFile}${suf}`);
    }
    if (prevMem !== undefined) process.env.KM_SQLITE_IN_MEMORY = prevMem;
    else delete process.env.KM_SQLITE_IN_MEMORY;
    if (prevForce !== undefined) process.env.KM_FORCE_DISK_DB = prevForce;
    else delete process.env.KM_FORCE_DISK_DB;
    if (prevPath !== undefined) process.env.DATABASE_PATH = prevPath;
    else delete process.env.DATABASE_PATH;
  }
});
