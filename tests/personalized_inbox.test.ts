import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

process.env.KM_NO_LISTEN = '1';

const { app } = await import('../server.js');
const { sqliteClient } = await import('../src/db/sqliteClient.js');
const { store } = await import('../src/store.js');
const { inventoryService } = await import('../src/services/inventoryService.js');
const { getFirebaseProjectId, setTestFirebaseCerts } = await import(
  '../src/security/firebaseTokenVerifier.js'
);
const { notificationEventService } = await import('../src/notifications/NotificationEventService.js');
const { notificationHistoryService } = await import(
  '../src/notifications/NotificationHistoryService.js'
);
const { notificationPreferenceService } = await import(
  '../src/notifications/NotificationPreferenceService.js'
);
const { notificationScheduler } = await import('../src/notifications/NotificationScheduler.js');

let server: http.Server;
let baseUrl = '';

const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

function mintRs256Jwt(payloadOverrides: Record<string, any> = {}, kid = 'inbox-kid-1'): string {
  const projectId = getFirebaseProjectId() || 'proven-form-mx30v';
  const nowSec = Math.floor(Date.now() / 1000);
  const header = { alg: 'RS256', typ: 'JWT', kid };
  const payload = {
    aud: projectId,
    iss: `https://securetoken.google.com/${projectId}`,
    sub: 'inbox_user_a',
    user_id: 'inbox_user_a',
    email: 'alice.inbox@example.com',
    email_verified: true,
    auth_time: nowSec - 10,
    iat: nowSec - 10,
    exp: nowSec + 3600,
    ...payloadOverrides,
  };
  const b64u = (obj: any) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  const h = b64u(header);
  const p = b64u(payload);
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${h}.${p}`);
  signer.end();
  return `${h}.${p}.${signer.sign(privateKey).toString('base64url')}`;
}

async function signInAs(uid: string, email: string) {
  const idToken = mintRs256Jwt({ sub: uid, user_id: uid, email, name: uid });
  const res = await fetch(`${baseUrl}/api/auth/session`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ idToken }),
  });
  assert.equal(res.status, 200);
  const cookie = (res.headers.get('set-cookie') || '').split(';')[0];
  const json = (await res.json()) as any;
  assert.equal(json.sessionId, `user_${uid}`);
  return { cookie, csrfToken: json.csrfToken as string, idToken, sessionId: `user_${uid}` };
}

async function api(
  route: string,
  method = 'GET',
  body?: any,
  opts: { cookie?: string; csrfToken?: string; bearer?: string } = {}
) {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (opts.cookie) headers['Cookie'] = opts.cookie;
  if (opts.csrfToken) headers['X-CSRFToken'] = opts.csrfToken;
  if (opts.bearer) headers['Authorization'] = `Bearer ${opts.bearer}`;

  const res = await fetch(`${baseUrl}${route}`, {
    method,
    headers,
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

function addDays(dateKey: string, deltaDays: number): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(
    dt.getUTCDate()
  ).padStart(2, '0')}`;
}

test.before(async () => {
  setTestFirebaseCerts({ 'inbox-kid-1': publicKey });
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as any;
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

test.after(async () => {
  setTestFirebaseCerts(null);
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

test('INBOX-01. Migration 008 schema columns, indexes, and unique dedupe constraint exist', () => {
  const db = sqliteClient.getDb();
  const migs = sqliteClient.getAppliedMigrations();
  assert.ok(migs.some((m) => m.version === 8 && m.name === '008_personalized_notification_inbox'));

  const ntfCols = (db.prepare('PRAGMA table_info(notifications)').all() as Array<{ name: string }>).map(
    (c) => c.name
  );
  assert.ok(ntfCols.includes('user_id'));
  assert.ok(ntfCols.includes('product_id'));
  assert.ok(ntfCols.includes('updated_at'));

  const prefCols = (
    db.prepare('PRAGMA table_info(notification_preferences)').all() as Array<{ name: string }>
  ).map((c) => c.name);
  assert.ok(prefCols.includes('important_categories_json'));
  assert.ok(prefCols.includes('post_expiry_policy'));

  const idxs = (db.prepare('PRAGMA index_list(notifications)').all() as Array<{ name: string }>).map(
    (i) => i.name
  );
  assert.ok(idxs.includes('idx_ntf_user_list'));
  assert.ok(idxs.includes('idx_ntf_user_priority'));
  assert.ok(idxs.includes('idx_ntf_user_category'));
  assert.ok(idxs.includes('idx_ntf_user_product'));
  assert.ok(idxs.includes('idx_ntf_unread_partial'));
  assert.ok(idxs.includes('idx_ntf_unique_dedupe'));
});

test('INBOX-02. New user receives empty inbox and unauthorized/tampered/invalid IDs are rejected', async () => {
  // Unauthenticated (no cookie, no token) rejected with 401
  assert.equal((await api('/api/notifications')).status, 401);
  assert.equal((await api('/api/notifications/unread-count')).status, 401);
  assert.equal((await api('/api/notifications/read-all', 'PATCH', {})).status, 401);
  assert.equal((await api('/api/notifications/read', 'DELETE')).status, 401);

  // Tampered cookie rejected with 401
  assert.equal(
    (await api('/api/notifications', 'GET', undefined, { cookie: 'km_session_id=user_victim.forgedsig' }))
      .status,
    401
  );

  // Invalid Bearer token rejected with 401
  assert.equal(
    (await api('/api/notifications', 'GET', undefined, { bearer: 'not.a.validjwt' })).status,
    401
  );

  // First visit to /api/inventory creates an established guest cookie, starter demo items stay silent -> empty inbox
  const invRes = await api('/api/inventory');
  assert.equal(invRes.status, 200);
  const newCookie = (invRes.headers.get('set-cookie') || '').split(';')[0];
  assert.ok(newCookie.startsWith('km_session_id=guest_'));

  const emptyInbox = await api('/api/notifications', 'GET', undefined, { cookie: newCookie });
  assert.equal(emptyInbox.status, 200);
  assert.equal(emptyInbox.json.total, 0);
  assert.equal(emptyInbox.json.unread_count, 0);
  assert.equal(emptyInbox.json.notifications.length, 0);

  // Malformed notification ID returns 400
  const badId = await api('/api/notifications/bad!id$here', 'GET', undefined, { cookie: newCookie });
  assert.equal(badId.status, 400);
  const badPatch = await api('/api/notifications/../../etc/read', 'PATCH', {}, { cookie: newCookie });
  assert.ok([400, 404].includes(badPatch.status));
});

test('INBOX-03. Strict User A / User B isolation, ignored client user_id, and full auth persistence', async () => {
  const userA = await signInAs('inbox_iso_alice', 'alice@kitchenmate.test');
  const userB = await signInAs('inbox_iso_bob', 'bob@kitchenmate.test');

  const nA = await notificationEventService.emitEvent({
    sessionId: userA.sessionId,
    ownerUid: 'inbox_iso_alice',
    category: 'inventory',
    eventType: 'inventory.item_added',
    priority: 'normal',
    title: 'Alice Private Pantry Alert',
    message: 'Only Alice should see this.',
  });
  assert.equal(nA.emitted, true);

  const nB = await notificationEventService.emitEvent({
    sessionId: userB.sessionId,
    ownerUid: 'inbox_iso_bob',
    category: 'order',
    eventType: 'order.restocked',
    priority: 'normal',
    title: 'Bob Private Order Alert',
    message: 'Only Bob should see this.',
  });
  assert.equal(nB.emitted, true);

  // User B trying to spoof user_id=user_inbox_iso_alice in query string gets only Bob's inbox
  const bobList = await api(
    `/api/notifications?user_id=${encodeURIComponent(userA.sessionId)}`,
    'GET',
    undefined,
    userB
  );
  assert.equal(bobList.status, 200);
  assert.ok(bobList.json.notifications.every((n: any) => n.user_id === userB.sessionId));
  assert.ok(!bobList.json.notifications.some((n: any) => n.id === nA.notification!.id));

  // Cross-user GET, PATCH read, PATCH unread, DELETE all return 404
  assert.equal((await api(`/api/notifications/${nA.notification!.id}`, 'GET', undefined, userB)).status, 404);
  assert.equal((await api(`/api/notifications/${nA.notification!.id}/read`, 'PATCH', {}, userB)).status, 404);
  assert.equal((await api(`/api/notifications/${nA.notification!.id}/unread`, 'PATCH', {}, userB)).status, 404);
  assert.equal((await api(`/api/notifications/${nA.notification!.id}`, 'DELETE', undefined, userB)).status, 404);

  // User A logs out, then logs back in -> history persists
  const logoutRes = await api('/api/auth/logout', 'POST', {}, userA);
  assert.equal(logoutRes.status, 200);

  const userARelogin = await signInAs('inbox_iso_alice', 'alice@kitchenmate.test');
  const aliceAfterRelogin = await api('/api/notifications', 'GET', undefined, userARelogin);
  assert.equal(aliceAfterRelogin.status, 200);
  assert.ok(aliceAfterRelogin.json.notifications.some((n: any) => n.id === nA.notification!.id));
  assert.ok(!aliceAfterRelogin.json.notifications.some((n: any) => n.id === nB.notification!.id));
});

test('INBOX-04. Food expiry 2d/1d/0d/expired, post-expiry policy, dedupe, changed dates & deleted products', async () => {
  const sid = 'user_inbox_expiry_test';
  store.resetSession(sid);
  store.ensureUserSession(sid);
  const todayIst = notificationPreferenceService.getLocalClockParts(new Date(), 'Asia/Kolkata').dateKey;

  const milk = inventoryService.addItem({
    sessionId: sid,
    name: 'Milk',
    category: 'Dairy',
    quantity: 2,
    unit: 'L',
    expiryDate: addDays(todayIst, 2),
  });

  // Trigger concurrent duplicate sweeps to verify DB-level uniqueness & zero duplicates
  await Promise.all([
    notificationScheduler.runKitchenSweep(sid),
    notificationScheduler.runKitchenSweep(sid),
    notificationScheduler.runKitchenSweep(sid),
  ]);

  const milkAlerts = notificationHistoryService
    .listNotifications(sid, { category: 'expiry', limit: 50 })
    .notifications.filter((n) => n.product_id === String(milk.id));

  assert.equal(milkAlerts.length, 1);
  assert.equal(milkAlerts[0].event_type, 'expiry.2d');
  assert.match(milkAlerts[0].title, /Milk expires in 2 days/i);
  assert.match(milkAlerts[0].message, /approaching its expiry date/i);

  // Deleting the 2d notification and re-sweeping must NOT re-emit the same product+expiry_date+stage
  assert.equal(notificationHistoryService.deleteNotification(sid, milkAlerts[0].id), true);
  await notificationScheduler.runKitchenSweep(sid);
  const afterDeleteResweep = notificationHistoryService
    .listNotifications(sid, { category: 'expiry', limit: 50 })
    .notifications.filter((n) => n.product_id === String(milk.id) && n.event_type === 'expiry.2d');
  assert.equal(afterDeleteResweep.length, 0);

  // Changing expiry date to 1 day from now cleanly creates the new stage reminder
  inventoryService.updateItem(sid, milk.id, { expiry_date: addDays(todayIst, 1) });
  await notificationScheduler.runKitchenSweep(sid);
  const updatedAlerts = notificationHistoryService
    .listNotifications(sid, { category: 'expiry', limit: 50 })
    .notifications.filter((n) => n.product_id === String(milk.id));
  assert.ok(updatedAlerts.some((n) => n.event_type === 'expiry.1d'));

  // Deleting the product preserves historical notification & flags product_deleted=true
  assert.equal(inventoryService.deleteItem(sid, milk.id), true);
  const afterProdDel = notificationHistoryService
    .listNotifications(sid, { category: 'expiry', limit: 50 })
    .notifications.find((n) => n.product_id === String(milk.id) && n.event_type === 'expiry.1d');
  assert.ok(afterProdDel);
  assert.equal(afterProdDel!.metadata.product_deleted, true);

  // Expired item + post_expiry_policy='off' suppresses post-expiry reminders
  notificationPreferenceService.updatePreferences(sid, { post_expiry_policy: 'off' });
  const stale = inventoryService.addItem({
    sessionId: sid,
    name: 'Stale Curd',
    category: 'Dairy',
    quantity: 1,
    unit: 'cup',
    expiryDate: addDays(todayIst, -3),
  });
  await notificationScheduler.runKitchenSweep(sid);
  assert.equal(
    notificationHistoryService
      .listNotifications(sid, { category: 'expired', limit: 50 })
      .notifications.filter((n) => n.product_id === String(stale.id)).length,
    0
  );

  // Switching policy to 'once' emits post-expiry alert exactly once
  notificationPreferenceService.updatePreferences(sid, { post_expiry_policy: 'once' });
  await notificationScheduler.runKitchenSweep(sid);
  await notificationScheduler.runKitchenSweep(sid);
  const expiredMatches = notificationHistoryService
    .listNotifications(sid, { category: 'expired', limit: 50 })
    .notifications.filter((n) => n.product_id === String(stale.id));
  assert.equal(expiredMatches.length, 1);
  assert.equal(expiredMatches[0].type, 'expired');
});

test('INBOX-05. Read/unread, mark all read, clear all read, tabs, search, pagination & order event', async () => {
  const user = await signInAs('inbox_ops_user', 'ops@kitchenmate.test');

  // Create 18 distinct notifications across categories & priorities
  for (let i = 1; i <= 18; i++) {
    await notificationEventService.emitEvent({
      sessionId: user.sessionId,
      ownerUid: 'inbox_ops_user',
      category: i % 3 === 0 ? 'announcement' : i % 2 === 0 ? 'low_stock' : 'shopping',
      eventType: i % 2 === 0 ? 'inventory.low_stock' : 'test.item',
      priority: i <= 3 ? 'high' : 'normal',
      title: `Alert Item ${i}`,
      message: `Notification detail ${i}`,
      dedupeKey: `ops_item_${i}`,
    });
  }

  // Test order notification generated by checkout-to-pantry
  await api('/api/cart', 'POST', { name: 'Olive Oil', quantity: 1, unit: 'bottle', force: true }, user);
  const checkout = await api(
    '/api/cart/checkout-to-pantry',
    'POST',
    { default_expiry_days: 30, store_name: 'Fresh Mart' },
    user
  );
  assert.equal(checkout.status, 201);

  // Pagination page 1 & page 2 must be non-overlapping
  const p1 = await api('/api/notifications?page=1&page_size=10', 'GET', undefined, user);
  const p2 = await api('/api/notifications?page=2&page_size=10', 'GET', undefined, user);
  assert.equal(p1.status, 200);
  assert.equal(p2.status, 200);
  assert.equal(p1.json.notifications.length, 10);
  assert.ok(p1.json.has_more);
  assert.ok(p2.json.notifications.length >= 9);
  const p1Ids = new Set(p1.json.notifications.map((n: any) => n.id));
  assert.ok(p2.json.notifications.every((n: any) => !p1Ids.has(n.id)));

  // Search works safely (including LIKE wildcard characters)
  const searchRes = await api('/api/notifications?q=Alert%20Item%2018', 'GET', undefined, user);
  assert.equal(searchRes.status, 200);
  assert.equal(searchRes.json.notifications.length, 1);
  const wildcardSearch = await api('/api/notifications?q=%25_nope_%25', 'GET', undefined, user);
  assert.equal(wildcardSearch.json.notifications.length, 0);

  // Order category filter returns checkout notification
  const orderList = await api('/api/notifications?category=order', 'GET', undefined, user);
  assert.ok(orderList.json.notifications.length >= 1);
  assert.equal(orderList.json.notifications[0].category, 'order');

  // Single GET, PATCH read, PATCH unread, verify unread_count updates accurately
  const targetId = p1.json.notifications[0].id;
  const countBefore = (await api('/api/notifications/unread-count', 'GET', undefined, user)).json.unread_count;

  const single = await api(`/api/notifications/${targetId}`, 'GET', undefined, user);
  assert.equal(single.status, 200);
  assert.equal(single.json.notification.id, targetId);

  const readRes = await api(`/api/notifications/${targetId}/read`, 'PATCH', {}, user);
  assert.equal(readRes.status, 200);
  assert.equal(readRes.json.notification.is_read, true);
  assert.ok(readRes.json.notification.read_at);
  assert.equal(readRes.json.unread_count, countBefore - 1);

  const unreadRes = await api(`/api/notifications/${targetId}/unread`, 'PATCH', {}, user);
  assert.equal(unreadRes.status, 200);
  assert.equal(unreadRes.json.notification.is_read, false);
  assert.equal(unreadRes.json.notification.read_at, null);
  assert.equal(unreadRes.json.unread_count, countBefore);

  // Mark one read, then DELETE /api/notifications/read clears ONLY read notifications
  await api(`/api/notifications/${targetId}/read`, 'PATCH', {}, user);
  const readTabBefore = await api('/api/notifications?tab=read', 'GET', undefined, user);
  assert.equal(readTabBefore.json.total, 1);

  const clearRead = await api('/api/notifications/read', 'DELETE', undefined, user);
  assert.equal(clearRead.status, 200);
  assert.equal(clearRead.json.deleted_count, 1);
  assert.equal(clearRead.json.read_count, 0);
  assert.equal(clearRead.json.unread_count, countBefore - 1);

  // Mark all read
  const markAll = await api('/api/notifications/read-all', 'PATCH', {}, user);
  assert.equal(markAll.status, 200);
  assert.equal(markAll.json.unread_count, 0);
  assert.ok(markAll.json.read_count >= 18);

  // Important tab returns high/critical/important-category items
  const importantTab = await api('/api/notifications?tab=important', 'GET', undefined, user);
  assert.equal(importantTab.status, 200);
  assert.ok(importantTab.json.notifications.every((n: any) => n.is_important));
});

test('INBOX-06. Preferences enforcement never suppresses critical security notifications & survives restart', async () => {
  const user = await signInAs('inbox_prefs_user', 'prefs@kitchenmate.test');

  // Disable general notifications, expiry reminders, low-stock alerts, and inventory updates
  const saveRes = await api(
    '/api/notifications/preferences',
    'PATCH',
    {
      general_enabled: false,
      expiry_reminders_enabled: false,
      low_stock_alerts_enabled: false,
      inventory_notifications_enabled: false,
      important_categories: ['maya'],
      post_expiry_policy: 'daily',
      user_id: 'attacker_spoof',
    },
    user
  );
  assert.equal(saveRes.status, 200);
  assert.equal(saveRes.json.preferences.in_app_enabled, false);
  assert.equal(saveRes.json.preferences.low_stock_alerts_enabled, false);
  assert.equal(saveRes.json.preferences.expiry_reminders_enabled, false);
  assert.equal(saveRes.json.preferences.inventory_notifications_enabled, false);
  assert.equal(saveRes.json.preferences.post_expiry_policy, 'daily');
  // Security must remain locked in important_categories
  assert.ok(saveRes.json.preferences.important_categories.includes('security'));
  assert.ok(saveRes.json.preferences.important_categories.includes('maya'));

  // Low-stock notification must be suppressed
  const suppressedLow = await notificationEventService.emitEvent({
    sessionId: user.sessionId,
    category: 'low_stock',
    eventType: 'inventory.low_stock',
    priority: 'normal',
    title: 'Suppressed Low Stock',
    message: 'Should be blocked by prefs.',
  });
  assert.equal(suppressedLow.emitted, false);

  // Inventory notification must be suppressed
  const suppressedInv = await notificationEventService.emitEvent({
    sessionId: user.sessionId,
    category: 'inventory',
    eventType: 'inventory.item_added',
    priority: 'low',
    title: 'Suppressed Inventory Update',
    message: 'Should be blocked by prefs.',
  });
  assert.equal(suppressedInv.emitted, false);

  // Critical security alert MUST still emit & be delivered in-app!
  const secAlert = await notificationEventService.emitEvent({
    sessionId: user.sessionId,
    category: 'security',
    eventType: 'security.password_changed',
    priority: 'critical',
    title: 'Password Changed Alert',
    message: 'Critical security notifications cannot be suppressed.',
  });
  assert.equal(secAlert.emitted, true);
  assert.equal(secAlert.decision.channels.find((c) => c.channel === 'in_app')?.enabled, true);

  // Disk restart durability test for read/unread state & preferences
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'km-inbox-disk-'));
  const dbFile = path.join(tempDir, 'inbox.db');
  const prevForce = process.env.KM_FORCE_DISK_DB;
  const prevDbPath = process.env.DATABASE_PATH;
  try {
    process.env.KM_FORCE_DISK_DB = '1';
    process.env.DATABASE_PATH = dbFile;
    const diskSid = 'user_disk_persist_1';
    notificationPreferenceService.updatePreferences(diskSid, {
      low_stock_alerts_enabled: false,
      post_expiry_policy: 'daily',
      important_categories: ['expiry', 'maya'],
    });
    const created = notificationHistoryService.createNotification({
      sessionId: diskSid,
      category: 'announcement',
      eventType: 'app.announcement',
      priority: 'normal',
      title: 'Welcome to v2',
      message: 'Inbox persisted cleanly.',
    });
    notificationHistoryService.markRead(diskSid, created.id);

    const db1 = sqliteClient.getDb();
    db1.close();
    (sqliteClient as any).db = null;
    (sqliteClient as any).activePath = '';

    const reloaded = notificationHistoryService.getById(diskSid, created.id);
    assert.ok(reloaded);
    assert.equal(reloaded!.is_read, true);
    const reloadedPrefs = notificationPreferenceService.ensurePreferences(diskSid);
    assert.equal(reloadedPrefs.low_stock_alerts_enabled, false);
    assert.equal(reloadedPrefs.post_expiry_policy, 'daily');
    assert.ok(reloadedPrefs.important_categories.includes('security'));
  } finally {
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

test('INBOX-07. Dedicated UI renders tabs, clear-read, pagination, bell dropdown & inbox preferences', async () => {
  const user = await signInAs('inbox_ui_user', 'ui@kitchenmate.test');
  const pageRes = await fetch(`${baseUrl}/notifications`, { headers: { Cookie: user.cookie } });
  assert.equal(pageRes.status, 200);
  const html = await pageRes.text();

  assert.ok(html.includes('kmNotificationsPage'));
  assert.ok(html.includes('data-notif-tab="all"'));
  assert.ok(html.includes('data-notif-tab="unread"'));
  assert.ok(html.includes('data-notif-tab="read"'));
  assert.ok(html.includes('data-notif-tab="important"'));
  assert.ok(html.includes('kmNotifClearReadBtn'));
  assert.ok(html.includes('kmNotifPagination'));
  assert.ok(html.includes('data-notif-cat="expired"'));
  assert.ok(html.includes('data-notif-cat="low_stock"'));
  assert.ok(html.includes('data-notif-cat="order"'));
  assert.ok(html.includes('data-notif-cat="announcement"'));
  assert.ok(html.includes('data-notif-cat="maya"'));
  assert.ok(html.includes('kmNotifBellBtn'));
  assert.ok(html.includes('kmNotifDropdown'));
  assert.ok(html.includes('View All Notifications'));

  const settingsRes = await fetch(`${baseUrl}/notifications/settings`, {
    headers: { Cookie: user.cookie },
  });
  assert.equal(settingsRes.status, 200);
  const sHtml = await settingsRes.text();
  assert.ok(sHtml.includes('inboxPoliciesSection'));
  assert.ok(sHtml.includes('prefGeneralEnabled'));
  assert.ok(sHtml.includes('prefExpiryRemindersEnabled'));
  assert.ok(sHtml.includes('prefLowStockAlertsEnabled'));
  assert.ok(sHtml.includes('prefInventoryNotificationsEnabled'));
  assert.ok(sHtml.includes('prefPostExpiryPolicy'));
  assert.ok(sHtml.includes('prefImportantCategories'));
});
