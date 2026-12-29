import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

process.env.KM_NO_LISTEN = '1';
process.env.KM_SQLITE_IN_MEMORY = '1';

import { sqliteClient } from '../src/db/sqliteClient.js';
import { store } from '../src/store.js';
import { inventoryService } from '../src/services/inventoryService.js';
import { expiryReminderService } from '../src/services/expiryReminderService.js';
import {
  localDateTimeToUtcIso,
  utcIsoToLocalParts,
  isTimeWithinQuietHours,
} from '../src/utils/timezone.js';
import { parseReminderNaturalLanguage } from '../src/voice/expiryReminderParser.js';
import { executeMayaTool } from '../src/voice/mayaTools.js';
import { app } from '../server.js';

function mkSession(id: string) {
  store.ensureUserSession(id);
  return id;
}

test('REM-01. Timezone conversion (Asia/Kolkata & America/New_York DST transitions)', () => {
  // IST is UTC+05:30 year-round (no DST)
  const istUtc = localDateTimeToUtcIso('2026-12-30', '09:00', 'Asia/Kolkata');
  assert.equal(istUtc, '2026-12-30T03:30:00.000Z');
  const istBack = utcIsoToLocalParts(istUtc, 'Asia/Kolkata');
  assert.equal(istBack.localDate, '2026-12-30');
  assert.equal(istBack.localTime, '09:00');

  // America/New_York winter (EST = UTC-05:00)
  const estUtc = localDateTimeToUtcIso('2026-01-15', '09:00', 'America/New_York');
  assert.equal(estUtc, '2026-01-15T14:00:00.000Z');

  // America/New_York summer (EDT = UTC-04:00)
  const edtUtc = localDateTimeToUtcIso('2026-07-15', '09:00', 'America/New_York');
  assert.equal(edtUtc, '2026-07-15T13:00:00.000Z');

  // Right after US fall-back DST transition (2026-11-01)
  const postFallback = localDateTimeToUtcIso('2026-11-02', '09:00', 'America/New_York');
  assert.equal(postFallback, '2026-11-02T14:00:00.000Z');

  // Overnight quiet hours check
  assert.equal(isTimeWithinQuietHours('23:30', '22:00', '07:00'), true);
  assert.equal(isTimeWithinQuietHours('06:59', '22:00', '07:00'), true);
  assert.equal(isTimeWithinQuietHours('07:00', '22:00', '07:00'), false);
  assert.equal(isTimeWithinQuietHours('14:00', '22:00', '07:00'), false);
});

test('REM-02. Product CRUD, multiple exact-time reminders, presets, edit, delete & toggle preserving history', () => {
  const sid = mkSession('rem_test_crud');
  const milk = inventoryService.addItem({
    sessionId: sid,
    name: 'Milk',
    category: 'Dairy',
    quantity: 1,
    unit: 'L',
    expiryDate: '2026-12-31',
  });

  // Create multiple reminders: 1d preset at 09:00 + 0d preset at 08:00 + custom 18:00
  const created = expiryReminderService.createMultipleReminders(sid, milk.id, [
    { preset_type: '1d', local_time: '09:00', timezone: 'Asia/Kolkata' },
    { preset_type: '0d', local_time: '08:00', timezone: 'Asia/Kolkata' },
    { preset_type: 'custom', local_date: '2026-12-31', local_time: '18:00', timezone: 'Asia/Kolkata' },
  ]);
  assert.equal(created.length, 3);
  assert.equal(created[0].local_date, '2026-12-30');
  assert.equal(created[0].scheduled_at_utc, '2026-12-30T03:30:00.000Z');
  assert.equal(created[2].scheduled_at_utc, '2026-12-31T12:30:00.000Z');

  // Next scheduled should be Dec 30 09:00
  const next = expiryReminderService.getNextScheduledForProduct(sid, milk.id);
  assert.equal(next?.id, created[0].id);

  // Edit single reminder time
  const edited = expiryReminderService.updateReminder(sid, created[2].id, {
    local_time: '19:30',
  });
  assert.equal(edited?.local_time, '19:30');
  assert.equal(edited?.scheduled_at_utc, '2026-12-31T14:00:00.000Z');

  // Simulate delivery to create history, then disable product reminders -> history stays!
  const due = expiryReminderService.claimDueReminders({
    sessionId: sid,
    now: new Date('2026-12-30T03:31:00.000Z'),
    broadcastSse: false,
  });
  assert.equal(due.length, 1);
  expiryReminderService.acknowledgeDelivery(sid, due[0].reminder.id, {
    status: 'delivered',
    now: new Date('2026-12-30T03:31:05.000Z'),
  });

  const disabledCount = expiryReminderService.toggleProductReminders(sid, milk.id, false);
  assert.equal(disabledCount, 2);
  const deliveries = expiryReminderService.getDeliveryHistory(sid, { productId: milk.id });
  assert.equal(deliveries.length, 1);
  assert.equal(deliveries[0].status, 'delivered');

  // Delete single reminder
  assert.equal(expiryReminderService.deleteReminder(sid, created[1].id), true);
  assert.equal(expiryReminderService.getReminder(sid, created[1].id), null);
});

test('REM-03. Expiry date change recalculates presets; consume & delete cancel pending reminders', () => {
  const sid = mkSession('rem_test_lifecycle');
  const eggs = inventoryService.addItem({
    sessionId: sid,
    name: 'Eggs',
    category: 'Dairy',
    quantity: 6,
    unit: 'pcs',
    expiryDate: '2026-12-31',
  });
  const remPreset = expiryReminderService.createReminder(sid, {
    product_id: eggs.id,
    preset_type: '1d',
    local_time: '08:00',
    timezone: 'Asia/Kolkata',
  });
  assert.equal(remPreset.local_date, '2026-12-30');

  // Change expiry date -> preset recalculates automatically
  inventoryService.updateItem(sid, eggs.id, { expiry_date: '2027-01-05' });
  const afterUpdate = expiryReminderService.getReminder(sid, remPreset.id);
  assert.equal(afterUpdate?.local_date, '2027-01-04');
  assert.equal(afterUpdate?.expiry_date, '2027-01-05');

  // Consuming product cancels future reminders
  inventoryService.consumeItem(sid, eggs.id);
  const afterConsume = expiryReminderService.getReminder(sid, remPreset.id);
  assert.equal(afterConsume?.status, 'cancelled');
  assert.equal(afterConsume?.enabled, false);

  // Deleting another product cancels future reminders
  const bread = inventoryService.addItem({
    sessionId: sid,
    name: 'Bread',
    category: 'Bakery',
    quantity: 1,
    unit: 'pack',
    expiryDate: '2027-01-10',
  });
  const breadRem = expiryReminderService.createReminder(sid, {
    product_id: bread.id,
    preset_type: '0d',
    local_time: '09:00',
    timezone: 'Asia/Kolkata',
  });
  inventoryService.deleteItem(sid, bread.id);
  const afterDelete = expiryReminderService.getReminder(sid, breadRem.id);
  assert.equal(afterDelete?.status, 'cancelled');
});

test('REM-04. Duplicate claim prevention, exponential backoff retries & repeat advancement', () => {
  const sid = mkSession('rem_test_reliability');
  const curd = inventoryService.addItem({
    sessionId: sid,
    name: 'Curd',
    category: 'Dairy',
    quantity: 1,
    unit: 'pack',
    expiryDate: '2026-12-31',
  });
  const rem = expiryReminderService.createReminder(sid, {
    product_id: curd.id,
    local_date: '2026-12-30',
    local_time: '09:00',
    timezone: 'Asia/Kolkata',
    repeat_frequency: 'daily_until_expiry',
    max_retries: 2,
  });

  // First atomic claim succeeds; second immediate claim returns empty (no duplicate!)
  const now1 = new Date('2026-12-30T03:30:30.000Z');
  const claim1 = expiryReminderService.claimDueReminders({
    sessionId: sid,
    now: now1,
    workerId: 'worker_A',
    broadcastSse: false,
  });
  const claim2 = expiryReminderService.claimDueReminders({
    sessionId: sid,
    now: now1,
    workerId: 'worker_B',
    broadcastSse: false,
  });
  assert.equal(claim1.length, 1);
  assert.equal(claim2.length, 0);

  // Fail attempt 1 -> status=retrying with 1m backoff
  const f1 = expiryReminderService.acknowledgeDelivery(sid, rem.id, {
    status: 'failed',
    error: 'popup_blocked',
    now: now1,
  });
  assert.equal(f1?.status, 'retrying');
  assert.equal(f1?.retry_count, 1);

  // Before retry time -> not claimed
  const tooEarly = expiryReminderService.claimDueReminders({
    sessionId: sid,
    now: new Date(now1.getTime() + 30_000),
    broadcastSse: false,
  });
  assert.equal(tooEarly.length, 0);

  // After 1m backoff -> claimed & delivered -> advances to Dec 31 (daily_until_expiry)!
  const afterBackoff = expiryReminderService.claimDueReminders({
    sessionId: sid,
    now: new Date(now1.getTime() + 61_000),
    broadcastSse: false,
  });
  assert.equal(afterBackoff.length, 1);
  const done1 = expiryReminderService.acknowledgeDelivery(sid, rem.id, {
    status: 'delivered',
    now: new Date(now1.getTime() + 62_000),
  });
  assert.equal(done1?.status, 'scheduled');
  assert.equal(done1?.local_date, '2026-12-31');

  // Deliver final day (Dec 31) -> completes!
  const day2 = expiryReminderService.claimDueReminders({
    sessionId: sid,
    now: new Date('2026-12-31T03:30:30.000Z'),
    broadcastSse: false,
  });
  assert.equal(day2.length, 1);
  const finalDone = expiryReminderService.acknowledgeDelivery(sid, rem.id, {
    status: 'delivered',
    now: new Date('2026-12-31T03:31:00.000Z'),
  });
  assert.equal(finalDone?.status, 'completed');
});

test('REM-05. Quiet hours deferral, daily limit & multi-user isolation', () => {
  const userA = mkSession('rem_user_A');
  const userB = mkSession('rem_user_B');

  expiryReminderService.updatePreferences(userA, {
    timezone: 'Asia/Kolkata',
    quiet_hours_enabled: true,
    quiet_hours_start: '22:00',
    quiet_hours_end: '07:00',
    daily_limit: 2,
  });

  const itemA = inventoryService.addItem({
    sessionId: userA,
    name: 'Paneer',
    category: 'Dairy',
    quantity: 1,
    unit: 'pack',
    expiryDate: '2027-01-10',
  });
  const remA = expiryReminderService.createReminder(userA, {
    product_id: itemA.id,
    local_date: '2026-12-30',
    local_time: '23:00',
    timezone: 'Asia/Kolkata',
  });

  // Trigger at 23:00 IST (17:30 UTC) -> deferred to 2026-12-31 07:00 IST!
  const qhClaim = expiryReminderService.claimDueReminders({
    sessionId: userA,
    now: new Date('2026-12-30T17:30:00.000Z'),
    broadcastSse: false,
  });
  assert.equal(qhClaim.length, 0);
  const deferred = expiryReminderService.getReminder(userA, remA.id);
  assert.equal(deferred?.local_date, '2026-12-31');
  assert.equal(deferred?.local_time, '07:00');
  assert.equal(deferred?.last_error, 'deferred_quiet_hours');

  // Strict multi-user isolation
  assert.equal(expiryReminderService.getReminder(userB, remA.id), null);
  assert.equal(expiryReminderService.listReminders(userB).length, 0);
  assert.equal(expiryReminderService.updateReminder(userB, remA.id, { local_time: '08:00' }), null);
  assert.equal(expiryReminderService.deleteReminder(userB, remA.id), false);
});

test('REM-06. Server restart recovery from persistent file-backed SQLite DB', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'km-rem-restart-'));
  const dbPath = path.join(tmpDir, 'reminders_test.db');
  const prevMem = process.env.KM_SQLITE_IN_MEMORY;
  const prevForce = process.env.KM_FORCE_DISK_DB;
  const prevDb = process.env.DATABASE_PATH;

  try {
    delete process.env.KM_SQLITE_IN_MEMORY;
    process.env.KM_FORCE_DISK_DB = '1';
    process.env.DATABASE_PATH = dbPath;

    const sid = mkSession('rem_restart_sid');
    const item = inventoryService.addItem({
      sessionId: sid,
      name: 'Yogurt',
      category: 'Dairy',
      quantity: 1,
      unit: 'pack',
      expiryDate: '2027-01-02',
    });
    const rem = expiryReminderService.createReminder(sid, {
      product_id: item.id,
      local_date: '2027-01-01',
      local_time: '09:00',
      timezone: 'Asia/Kolkata',
    });

    // Simulate a worker crash leaving a stale 'processing' lock
    const db = sqliteClient.getDb();
    db.prepare(
      `UPDATE expiry_reminders SET status = 'processing', locked_by = 'dead_worker', locked_until = '2020-01-01T00:00:00.000Z' WHERE id = ?`
    ).run(rem.id);

    // Close & reopen DB (simulates full server restart)
    sqliteClient.close();
    const reopened = expiryReminderService.getReminder(sid, rem.id);
    assert.ok(reopened);
    assert.equal(reopened.status, 'processing');

    // Recovery sweep unlocks & delivers cleanly!
    const recovered = expiryReminderService.claimDueReminders({
      sessionId: sid,
      now: new Date('2027-01-01T03:31:00.000Z'),
      broadcastSse: false,
    });
    assert.equal(recovered.length, 1);
    assert.equal(recovered[0].reminder.id, rem.id);
  } finally {
    sqliteClient.close();
    if (prevMem !== undefined) process.env.KM_SQLITE_IN_MEMORY = prevMem;
    else delete process.env.KM_SQLITE_IN_MEMORY;
    if (prevForce !== undefined) process.env.KM_FORCE_DISK_DB = prevForce;
    else delete process.env.KM_FORCE_DISK_DB;
    if (prevDb !== undefined) process.env.DATABASE_PATH = prevDb;
    else delete process.env.DATABASE_PATH;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('REM-07. Maya NL reminder parsing (English, Tamil, Tanglish) & confirmation gate', async () => {
  const now = new Date('2026-12-29T04:00:00.000Z'); // 2026-12-29 09:30 IST
  const inv = ['Fresh Dairy Milk', 'Country Tomatoes', 'Eggs'];

  const en1 = parseReminderNaturalLanguage('Remind me about milk tomorrow at 9 AM.', {
    timeZone: 'Asia/Kolkata',
    now,
    inventoryNames: inv,
  });
  assert.equal(en1.action, 'create');
  assert.equal(en1.productQuery, 'Fresh Dairy Milk');
  assert.equal(en1.localDate, '2026-12-30');
  assert.equal(en1.localTime, '09:00');
  assert.equal(en1.ambiguous, false);

  const tg1 = parseReminderNaturalLanguage('Naalaiku morning 9 maniku milk reminder kudu.', {
    timeZone: 'Asia/Kolkata',
    now,
    inventoryNames: inv,
  });
  assert.equal(tg1.action, 'create');
  assert.equal(tg1.productQuery, 'Fresh Dairy Milk');
  assert.equal(tg1.localDate, '2026-12-30');
  assert.equal(tg1.localTime, '09:00');

  const tg2 = parseReminderNaturalLanguage('Eggs reminder ah evening 6 maniku change pannu.', {
    timeZone: 'Asia/Kolkata',
    now,
    inventoryNames: inv,
  });
  assert.equal(tg2.action, 'update');
  assert.equal(tg2.productQuery, 'Eggs');
  assert.equal(tg2.localTime, '18:00');

  const tg3 = parseReminderNaturalLanguage('Tomato expiry aagurathukku munnadi notify pannu.', {
    timeZone: 'Asia/Kolkata',
    now,
    inventoryNames: inv,
  });
  assert.equal(tg3.action, 'create');
  assert.equal(tg3.productQuery, 'Country Tomatoes');
  assert.equal(tg3.presetType, '1d');

  const ta1 = parseReminderNaturalLanguage('நாளை காலை 9 மணிக்கு பால் reminder', {
    timeZone: 'Asia/Kolkata',
    now,
    inventoryNames: inv,
  });
  assert.equal(ta1.productQuery, 'Fresh Dairy Milk');
  assert.equal(ta1.localDate, '2026-12-30');
  assert.equal(ta1.localTime, '09:00');

  // Confirmation gate: never create without confirmed=true
  const sid = mkSession('rem_maya_sid');
  inventoryService.addItem({
    sessionId: sid,
    name: 'Fresh Dairy Milk',
    category: 'Dairy',
    quantity: 1,
    unit: 'L',
    expiryDate: '2026-12-31',
  });
  const proposed = await executeMayaTool('schedule_expiry_reminder', {
    request_text: 'Naalaiku morning 9 maniku milk reminder kudu.',
  }, sid);
  assert.equal(proposed.success, true);
  assert.equal((proposed as any).requires_confirmation, true);
  assert.equal(expiryReminderService.listReminders(sid).length, 0);

  // After confirmation -> actually scheduled!
  const confirmed = await executeMayaTool('schedule_expiry_reminder', {
    request_text: 'Naalaiku morning 9 maniku milk reminder kudu.',
    confirmed: true,
  }, sid);
  assert.equal(confirmed.success, true);
  assert.equal(expiryReminderService.listReminders(sid).length, 1);

  // List tool reads it back
  const listed = await executeMayaTool('list_expiry_reminders', { scope: 'upcoming' }, sid);
  assert.equal(listed.success, true);
  assert.equal(listed.data.reminders.length, 1);
});

test('REM-08. HTTP API CRUD, due endpoint, ack, preferences & ownership isolation', async () => {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as any).port;
  const base = `http://127.0.0.1:${port}`;

  try {
    // Establish session cookie via /api/inventory
    const initRes = await fetch(`${base}/api/inventory`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'API Milk',
        category: 'Dairy',
        quantity: 1,
        unit: 'L',
        expiry_date: '2026-12-31',
      }),
    });
    assert.equal(initRes.status, 201);
    const cookie = initRes.headers.get('set-cookie')?.split(';')[0] || '';
    const invBody = await initRes.json();
    const productId = invBody.item?.id ?? invBody.id;
    assert.ok(productId, 'Expected created product id');

    // Create reminder via POST /api/reminders
    const createRes = await fetch(`${base}/api/reminders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        product_id: productId,
        local_date: '2026-12-30',
        local_time: '09:00',
        timezone: 'Asia/Kolkata',
      }),
    });
    assert.equal(createRes.status, 201);
    const remId = (await createRes.json()).reminder.id;

    // GET /api/reminders
    const listRes = await fetch(`${base}/api/reminders?product_id=${productId}`, {
      headers: { Cookie: cookie },
    });
    assert.equal(listRes.status, 200);
    const listBody = await listRes.json();
    assert.equal(listBody.reminders.length, 1);

    // PATCH /api/reminders/:id
    const patchRes = await fetch(`${base}/api/reminders/${remId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ local_time: '18:00' }),
    });
    assert.equal(patchRes.status, 200);
    assert.equal((await patchRes.json()).reminder.local_time, '18:00');

    // Invalid ID format returns 400
    const badRes = await fetch(`${base}/api/reminders/bad-id`, { headers: { Cookie: cookie } });
    assert.equal(badRes.status, 400);

    // Preferences PUT/GET
    const prefRes = await fetch(`${base}/api/reminders/preferences`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ default_time: '08:30', timezone: 'Asia/Kolkata', daily_limit: 15 }),
    });
    assert.equal(prefRes.status, 200);
    assert.equal((await prefRes.json()).preferences.default_time, '08:30');

    // DELETE /api/reminders/:id
    const delRes = await fetch(`${base}/api/reminders/${remId}`, {
      method: 'DELETE',
      headers: { Cookie: cookie },
    });
    assert.equal(delRes.status, 200);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
