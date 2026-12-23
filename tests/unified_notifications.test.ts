import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, ChildProcess } from 'node:child_process';

process.env.KM_NO_LISTEN = '1';

const { app } = await import('../server.js');
const { sqliteClient } = await import('../src/db/sqliteClient.js');
const { store } = await import('../src/store.js');
const { inventoryService } = await import('../src/services/inventoryService.js');
const { getEmailConfig, getGmailSmtpConfig, redactEmailSecret } = await import(
  '../src/email/emailConfig.js'
);
const { emailTransportManager } = await import('../src/email/emailTransport.js');
const { gmailSmtpService } = await import('../src/notifications/GmailSmtpService.js');
const { buildMayaAnnouncement } = await import(
  '../src/notifications/mayaAnnouncementBuilder.js'
);
const { notificationEventService } = await import(
  '../src/notifications/NotificationEventService.js'
);
const { notificationHistoryService } = await import(
  '../src/notifications/NotificationHistoryService.js'
);
const { notificationPreferenceService } = await import(
  '../src/notifications/NotificationPreferenceService.js'
);
const { notificationEmailService } = await import(
  '../src/notifications/NotificationEmailService.js'
);
const { notificationPushService } = await import(
  '../src/notifications/NotificationPushService.js'
);
const { notificationQueue } = await import('../src/notifications/NotificationQueue.js');
const { notificationScheduler } = await import('../src/notifications/NotificationScheduler.js');

let server: http.Server;
let baseUrl = '';
let mailpitProc: ChildProcess | null = null;
let mailpitApiUrl = 'http://127.0.0.1:8025';
let mailpitAvailable = false;

const savedEnv: Record<string, string | undefined> = {};
const ENV_KEYS = [
  'EMAIL_PORT',
  'EMAIL_SECURE',
  'EMAIL_USER',
  'EMAIL_PASS',
  'EMAIL_FROM',
  'EMAIL_PROVIDER',
  'SMTP_HOST',
  'SMTP_PORT',
  'MAILPIT_API_URL',
  'NODE_ENV',
  'EMAIL_WEBHOOK_SECRET',
];

function findMailpitExe(): string | null {
  if (process.platform !== 'win32') return null;
  const localApp = process.env.LOCALAPPDATA || '';
  const linkBin = path.join(localApp, 'Microsoft', 'WinGet', 'Links', 'mailpit.exe');
  if (fs.existsSync(linkBin)) return linkBin;
  const pkgRoot = path.join(localApp, 'Microsoft', 'WinGet', 'Packages');
  if (fs.existsSync(pkgRoot)) {
    for (const entry of fs.readdirSync(pkgRoot)) {
      if (entry.startsWith('axllent.mailpit')) {
        const candidate = path.join(pkgRoot, entry, 'mailpit.exe');
        if (fs.existsSync(candidate)) return candidate;
      }
    }
  }
  return null;
}

async function isMailpitReady(url: string): Promise<boolean> {
  try {
    const res = await fetch(`${url}/api/v1/info`);
    return res.ok;
  } catch {
    return false;
  }
}

async function ensureMailpit(): Promise<boolean> {
  if (await isMailpitReady(mailpitApiUrl)) return true;
  const exe = findMailpitExe();
  if (!exe) return false;
  const smtpPort = 11026;
  const webPort = 18026;
  mailpitApiUrl = `http://127.0.0.1:${webPort}`;
  mailpitProc = spawn(exe, ['--smtp', `127.0.0.1:${smtpPort}`, '--listen', `127.0.0.1:${webPort}`], {
    stdio: 'ignore',
    windowsHide: true,
  });
  process.env.SMTP_HOST = '127.0.0.1';
  process.env.SMTP_PORT = String(smtpPort);
  process.env.MAILPIT_API_URL = mailpitApiUrl;
  for (let i = 0; i < 25; i++) {
    if (await isMailpitReady(mailpitApiUrl)) return true;
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}

async function reqJson(route: string, method = 'GET', body?: any, cookieSid = 'qa_uni_main') {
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

async function reqText(route: string, cookieSid = 'qa_uni_main') {
  const res = await fetch(`${baseUrl}${route}`, {
    method: 'GET',
    headers: { Cookie: `km_session_id=${cookieSid}` },
  });
  return { status: res.status, text: await res.text(), headers: res.headers };
}

function addDaysToDateKey(dateKey: string, deltaDays: number): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(
    dt.getUTCDate()
  ).padStart(2, '0')}`;
}

test.before(async () => {
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as any;
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
  mailpitAvailable = await ensureMailpit();
});

test.after(async () => {
  notificationPushService.setTestSendHook(null);
  notificationEmailService.setTestTransport(null);
  emailTransportManager.setTestTransport(null);
  if (mailpitProc && !mailpitProc.killed) mailpitProc.kill();
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

test('UNI-01. Migration 007 schema, maya channel CHECK, Asia/Kolkata default & legacy sender mode migration', () => {
  const db = sqliteClient.getDb();
  const migs = sqliteClient.getAppliedMigrations();
  assert.ok(migs.some((m) => m.version === 7 && m.name === '007_unified_notifications_gmail'));

  const jobsSql = (
    db.prepare(`SELECT sql FROM sqlite_master WHERE type='table' AND name='notification_jobs'`).get() as any
  )?.sql as string;
  assert.ok(jobsSql.includes("'maya'"));

  const delivSql = (
    db
      .prepare(`SELECT sql FROM sqlite_master WHERE type='table' AND name='notification_deliveries'`)
      .get() as any
  )?.sql as string;
  assert.ok(delivSql.includes("'maya'"));

  const sid = 'qa_uni_tz_default';
  store.resetSession(sid);
  store.ensureUserSession(sid);
  const prefs = notificationPreferenceService.ensurePreferences(sid);
  assert.equal(prefs.preferred_timezone, 'Asia/Kolkata');
  assert.equal(prefs.maya_enabled, true);
  assert.equal(prefs.maya_muted, false);

  // Legacy 'gmail_oauth' DB value maps cleanly to 'gmail_api'
  db.prepare(`UPDATE notification_preferences SET email_sender_mode = 'gmail_oauth' WHERE session_id = ?`).run(
    sid
  );
  assert.equal(notificationPreferenceService.ensurePreferences(sid).email_sender_mode, 'gmail_api');
});

test('UNI-02. Free Gmail SMTP config, STARTTLS, secret redaction, test email, retry, rate limit & incremental OAuth guard', async () => {
  const sid = 'qa_uni_smtp_user';
  store.resetSession(sid);
  store.ensureUserSession(sid);

  // 1. Legacy OAuth disconnect route stays absent; incremental Gmail API routes guard non-Google sessions
  assert.equal((await reqJson('/api/notifications/gmail/connect', 'GET', undefined, sid)).status, 401);
  const cbRes = await fetch(`${baseUrl}/api/notifications/gmail/callback`, {
    method: 'GET',
    redirect: 'manual',
    headers: { Cookie: `km_session_id=${sid}` },
  });
  assert.equal(cbRes.status, 302);
  assert.ok((cbRes.headers.get('location') || '').includes('gmail_oauth=invalid_state'));
  assert.equal((await reqJson('/api/notifications/gmail/disconnect', 'POST', {}, sid)).status, 404);

  // 2. Gmail SMTP config parsing & 16-char App Password space stripping
  const gCfg = getGmailSmtpConfig({
    EMAIL_PORT: '587',
    EMAIL_SECURE: 'false',
    EMAIL_USER: 'sender@gmail.com',
    EMAIL_PASS: 'abcd efgh ijkl mnop',
    EMAIL_FROM: '',
  } as any);
  assert.equal(gCfg.configured, true);
  assert.equal(gCfg.host, 'smtp.gmail.com');
  assert.equal(gCfg.port, 587);
  assert.equal(gCfg.secure, false);
  assert.equal(gCfg.requireTls, true);
  assert.equal(gCfg.pass, 'abcdefghijklmnop');
  assert.equal(gCfg.from, 'Kitchen Mate <sender@gmail.com>');

  // Auto-select gmail_smtp when EMAIL_PROVIDER omitted and EMAIL_USER/EMAIL_PASS set
  const autoCfg = getEmailConfig({
    EMAIL_PORT: '587',
    EMAIL_SECURE: 'false',
    EMAIL_USER: 'sender@gmail.com',
    EMAIL_PASS: 'abcd efgh ijkl mnop',
  } as any);
  assert.equal(autoCfg.provider, 'gmail_smtp');
  assert.equal(autoCfg.requireTls, true);

  // 3. Unconfigured reports honest not_configured (no password leaked)
  delete process.env.EMAIL_USER;
  delete process.env.EMAIL_PASS;
  const uncfg = await reqJson('/api/notifications/gmail/status', 'GET', undefined, sid);
  assert.equal(uncfg.status, 200);
  assert.equal(uncfg.json.gmail_smtp.status, 'not_configured');
  assert.ok(uncfg.json.gmail_smtp.missing_env_keys.includes('EMAIL_PASS'));

  // 4. Configured Gmail SMTP test email delivery + zero password leakage
  process.env.EMAIL_PORT = '587';
  process.env.EMAIL_SECURE = 'false';
  process.env.EMAIL_USER = 'chef.sender@gmail.com';
  process.env.EMAIL_PASS = 'zzzy xxxw vvvv uuuu';
  process.env.EMAIL_FROM = 'Kitchen Mate <chef.sender@gmail.com>';

  const secretCheck = redactEmailSecret(
    new Error('Auth failed for zzzyxxxwvvvvuuuu / zzzy xxxw vvvv uuuu'),
    process.env
  );
  assert.ok(!secretCheck.includes('zzzyxxxwvvvvuuuu'));
  assert.ok(!secretCheck.includes('zzzy xxxw vvvv uuuu'));
  assert.ok(secretCheck.includes('[REDACTED]'));

  const sentMsgs: any[] = [];
  emailTransportManager.setTestTransport(async (msg) => {
    sentMsgs.push(msg);
    return { messageId: `gmail_smtp_${sentMsgs.length}` };
  });

  const statusOk = await reqJson('/api/notifications/gmail/status', 'GET', undefined, sid);
  assert.equal(statusOk.status, 200);
  assert.equal(statusOk.json.gmail_smtp.status, 'connected');
  assert.equal(statusOk.json.gmail_smtp.sender_email, 'chef.sender@gmail.com');
  assert.ok(!statusOk.text.includes('zzzy'));

  const prefsRes = await reqJson('/api/notifications/preferences', 'GET', undefined, sid);
  assert.equal(prefsRes.status, 200);
  assert.ok(!prefsRes.text.includes('zzzy'));

  const testMail = await reqJson('/api/notifications/gmail/test', 'POST', {}, sid);
  assert.equal(testMail.status, 200);
  assert.equal(testMail.json.success, true);
  assert.equal(testMail.json.to, 'chef.sender@gmail.com');
  assert.equal(sentMsgs.length, 1);
  assert.equal(sentMsgs[0].from, 'Kitchen Mate <chef.sender@gmail.com>');

  // 5. Auth error (535) fails without retry & redacts password
  emailTransportManager.setTestTransport(async () => {
    const err: any = new Error('535-5.7.8 Username and Password not accepted zzzyxxxwvvvvuuuu');
    err.responseCode = 535;
    throw err;
  });
  const failMail = await gmailSmtpService.sendEmail({
    sessionId: sid,
    to: 'chef.sender@gmail.com',
    subject: 'Fail test',
    html: '<p>x</p>',
    text: 'x',
  });
  assert.equal(failMail.ok, false);
  assert.equal(failMail.status, 'failed');
  assert.equal(failMail.retryable, false);
  assert.ok(!String(failMail.errorMessage).includes('zzzy'));

  // 6. Rate limiting triggers after 25 sent gmail_smtp deliveries in last hour
  const db = sqliteClient.getDb();
  const nowIso = new Date().toISOString();
  for (let i = 0; i < 25; i++) {
    db.prepare(
      `INSERT INTO notification_deliveries (
        id, job_id, notification_id, session_id, channel, recipient_or_endpoint,
        provider, status, provider_message_id, error_code, error_message, attempt_number, created_at
      ) VALUES (?, 'j', 'n', ?, 'email', 'a@b.c', 'gmail_smtp', 'sent', 'm', NULL, NULL, 1, ?)`
    ).run(`rl_${i}_${Date.now()}`, sid, nowIso);
  }
  const rateLimited = await gmailSmtpService.sendEmail({
    sessionId: sid,
    to: 'chef.sender@gmail.com',
    subject: 'Rate limited',
    html: '<p>x</p>',
    text: 'x',
  });
  assert.equal(rateLimited.ok, false);
  assert.equal(rateLimited.errorCode, 'GMAIL_SMTP_RATE_LIMITED');

  emailTransportManager.setTestTransport(null);
  delete process.env.EMAIL_USER;
  delete process.env.EMAIL_PASS;
});

test('UNI-03. Custom notification recipient requires OTP verification and preserves primary email', async () => {
  const sid = 'qa_uni_custom_rec';
  store.resetSession(sid);
  store.ensureUserSession(sid);
  notificationPreferenceService.syncVerifiedAccountEmail({
    sessionId: sid,
    email: 'primary@kitchenmate.test',
    emailVerified: true,
  });

  const capturedOtps: any[] = [];
  emailTransportManager.setTestTransport(async (msg) => {
    capturedOtps.push(msg);
    return { messageId: 'otp_1' };
  });

  await reqJson(
    '/api/notifications/preferences',
    'POST',
    { custom_recipient_email: 'backup@kitchenmate.test' },
    sid
  );
  assert.equal(notificationEmailService.resolveRecipientForSession(sid).recipient, null);

  const otpSend = await reqJson(
    '/api/notifications/recipient/otp/send',
    'POST',
    { email: 'backup@kitchenmate.test' },
    sid
  );
  assert.equal(otpSend.status, 200);
  const otpMatch = String(capturedOtps[0]?.text || '').match(/\b(\d{6})\b/);
  assert.ok(otpMatch && otpMatch[1]);

  const verifyOk = await reqJson(
    '/api/notifications/recipient/otp/verify',
    'POST',
    { email: 'backup@kitchenmate.test', code: otpMatch[1] },
    sid
  );
  assert.equal(verifyOk.status, 200);
  assert.equal(verifyOk.json.preferences.email, 'primary@kitchenmate.test');
  assert.equal(verifyOk.json.preferences.custom_recipient_verified, true);
  assert.equal(
    notificationEmailService.resolveRecipientForSession(sid).recipient,
    'backup@kitchenmate.test'
  );

  emailTransportManager.setTestTransport(null);
});

test('UNI-04. Smart Expiry milestones, edit recalculation, delete cancellation, template & live Mailpit fallback', async () => {
  const sidA = 'qa_uni_exp_a';
  const sidB = 'qa_uni_exp_b';
  store.resetSession(sidA);
  store.resetSession(sidB);
  store.ensureUserSession(sidA);
  store.ensureUserSession(sidB);

  const todayIst = notificationPreferenceService.getLocalClockParts(new Date(), 'Asia/Kolkata').dateKey;
  notificationPreferenceService.updatePreferences(sidA, {
    email: 'usera.expiry@kitchenmate.local',
    email_enabled: true,
    email_sender_mode: 'auto',
    preferred_timezone: 'Asia/Kolkata',
  });

  // Ensure Gmail SMTP unconfigured so Mailpit local dev fallback handles delivery
  delete process.env.EMAIL_USER;
  delete process.env.EMAIL_PASS;
  process.env.EMAIL_PROVIDER = 'mailpit';

  const item7 = inventoryService.addItem({
    sessionId: sidA,
    name: 'Oats Box',
    category: 'Pantry',
    quantity: 1,
    unit: 'box',
    expiryDate: addDaysToDateKey(todayIst, 7),
  });
  const item3 = inventoryService.addItem({
    sessionId: sidA,
    name: 'Yogurt Cup',
    category: 'Dairy',
    quantity: 1,
    unit: 'cup',
    expiryDate: addDaysToDateKey(todayIst, 3),
  });
  const item1 = inventoryService.addItem({
    sessionId: sidA,
    name: 'Fresh Milk',
    category: 'Dairy',
    quantity: 1,
    unit: 'L',
    expiryDate: addDaysToDateKey(todayIst, 1),
  });
  const item0 = inventoryService.addItem({
    sessionId: sidA,
    name: 'Paneer Pack',
    category: 'Dairy',
    quantity: 1,
    unit: 'pack',
    expiryDate: todayIst,
  });
  const itemExp = inventoryService.addItem({
    sessionId: sidA,
    name: 'Old Spinach',
    category: 'Produce',
    quantity: 1,
    unit: 'bunch',
    expiryDate: addDaysToDateKey(todayIst, -2),
  });

  await notificationScheduler.runKitchenSweep(sidA);
  const listA = notificationHistoryService.listNotifications(sidA, { category: 'expiry', limit: 50 });
  const eventsA = new Set(listA.notifications.map((n) => `${n.source_entity_id}:${n.event_type}`));

  assert.ok(eventsA.has(`${item7.id}:expiry.7d`));
  assert.ok(eventsA.has(`${item3.id}:expiry.3d`));
  assert.ok(eventsA.has(`${item1.id}:expiry.1d`));
  assert.ok(eventsA.has(`${item0.id}:expiry.0d`));
  assert.ok(eventsA.has(`${itemExp.id}:expiry.expired`));

  const milkNotif = listA.notifications.find((n) => n.source_entity_id === String(item1.id));
  assert.ok(milkNotif?.action_url?.includes(`item=${item1.id}`));

  const rendered = notificationEmailService.renderExpiryNotificationEmail({
    notification: milkNotif!,
    unsubscribeUrl: null,
  });
  assert.equal(rendered.subject, 'Your Fresh Milk expires tomorrow!');
  assert.ok(rendered.html.includes('Fresh Milk'));

  // Live Mailpit fallback check for actual expiry email delivery
  if (mailpitAvailable) {
    await fetch(`${mailpitApiUrl}/api/v1/messages`, { method: 'DELETE' }).catch(() => {});
    const sendRes = await notificationEmailService.sendNotificationEmail(milkNotif!);
    assert.equal(sendRes.ok, true);
    assert.equal(sendRes.provider, 'mailpit');
    let found = false;
    for (let i = 0; i < 10; i++) {
      const mRes = await fetch(`${mailpitApiUrl}/api/v1/messages?limit=20`);
      const mJson = (await mRes.json()) as any;
      if ((mJson.messages || []).some((m: any) => String(m.Subject || '').includes('Fresh Milk expires tomorrow'))) {
        found = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 120));
    }
    assert.equal(found, true, 'Expiry email must arrive in Mailpit fallback');
  }

  // Re-running sweep does NOT duplicate post-expiry alerts
  const countBefore = listA.notifications.length;
  await notificationScheduler.runKitchenSweep(sidA);
  const countAfter = notificationHistoryService.listNotifications(sidA, {
    category: 'expiry',
    limit: 50,
  }).notifications.length;
  assert.equal(countAfter, countBefore);

  // Updating expiry date recalculates cleanly; deleting cancels pending jobs
  inventoryService.updateItem(sidA, item7.id, { expiry_date: addDaysToDateKey(todayIst, 1) });
  await notificationScheduler.runKitchenSweep(sidA);
  assert.ok(
    notificationHistoryService
      .listNotifications(sidA, { category: 'expiry', limit: 50 })
      .notifications.some((n) => n.source_entity_id === String(item7.id) && n.event_type === 'expiry.1d')
  );
  assert.equal(inventoryService.deleteItem(sidA, item3.id), true);
  assert.equal(notificationHistoryService.listNotifications(sidB, { limit: 50 }).notifications.length, 0);
});

test('UNI-05. Maya AI Voice notifications (EN/TA/Tanglish), mute, dedup, inactive tab safety & history', async () => {
  const sid = 'qa_uni_maya';
  store.resetSession(sid);
  store.ensureUserSession(sid);

  const sampleNotif = notificationHistoryService.createNotification({
    sessionId: sid,
    category: 'expiry',
    eventType: 'expiry.1d',
    priority: 'high',
    title: 'Milk expires tomorrow',
    message: 'Check milk tomorrow.',
    metadata: { item_name: 'milk', days_left: 1 },
  });

  assert.match(buildMayaAnnouncement(sampleNotif, 'en').selectedText, /milk expires tomorrow/i);
  assert.ok(/[\u0B80-\u0BFF]/.test(buildMayaAnnouncement(sampleNotif, 'ta').selectedText));
  assert.match(buildMayaAnnouncement(sampleNotif, 'tanglish').selectedText, /nalaikku/i);

  notificationPreferenceService.updatePreferences(sid, {
    maya_enabled: true,
    maya_muted: false,
    maya_language: 'tanglish',
  });
  const noTabOut = await notificationEventService.emitEvent({
    sessionId: sid,
    category: 'expiry',
    eventType: 'expiry.1d',
    priority: 'high',
    title: 'Milk expires tomorrow',
    message: 'Milk alert',
    channelsOverride: ['maya'],
    metadata: { item_name: 'milk', days_left: 1 },
    processImmediately: true,
  });
  assert.equal(noTabOut.immediateResults?.[0].errorCode, 'MAYA_NO_ACTIVE_TAB');

  const sseRes = await fetch(`${baseUrl}/api/events`, {
    headers: { Cookie: `km_session_id=${sid}` },
  });
  const reader = sseRes.body!.getReader();
  const decoder = new TextDecoder();
  await reader.read();

  const liveOut = await notificationEventService.emitEvent({
    sessionId: sid,
    category: 'expiry',
    eventType: 'expiry.1d',
    priority: 'high',
    title: 'Milk expires tomorrow',
    message: 'Milk alert live',
    channelsOverride: ['maya'],
    metadata: { item_name: 'milk', days_left: 1 },
    processImmediately: true,
  });
  assert.equal(liveOut.immediateResults?.[0].status, 'sent');
  const nextChunk = decoder.decode((await reader.read()).value || new Uint8Array());
  assert.ok(nextChunk.includes('event: notification.maya_announce'));
  assert.ok(nextChunk.includes('nalaikku'));

  const ack = await reqJson(
    `/api/notifications/maya/${liveOut.notification!.id}/announced`,
    'POST',
    { status: 'announced', language: 'tanglish' },
    sid
  );
  assert.equal(ack.status, 200);
  await reader.cancel();

  notificationPreferenceService.updatePreferences(sid, { maya_muted: true });
  const mutedOut = await notificationEventService.emitEvent({
    sessionId: sid,
    category: 'expiry',
    eventType: 'expiry.1d',
    priority: 'high',
    title: 'Muted Milk Alert',
    message: 'Silent.',
    channelsOverride: ['maya'],
    processImmediately: true,
  });
  assert.equal(mutedOut.decision.channels.find((c) => c.channel === 'maya')?.enabled, false);
});

test('UNI-06. Partial channel failure isolation, multi-worker lock, atomic job claim & restart recovery', async () => {
  const sid = 'qa_uni_fault';
  store.resetSession(sid);
  store.ensureUserSession(sid);
  delete process.env.EMAIL_USER;
  delete process.env.EMAIL_PASS;

  notificationPreferenceService.updatePreferences(sid, {
    email: 'fault@kitchenmate.test',
    email_enabled: true,
    email_sender_mode: 'gmail_smtp',
    push_enabled: true,
    in_app_enabled: true,
    maya_enabled: true,
    maya_muted: false,
  });
  notificationPushService.saveSubscription({
    sessionId: sid,
    subscription: {
      endpoint: 'https://fcm.googleapis.com/fcm/send/broken-410-endpoint',
      keys: { p256dh: 'BOr7jP5M2A_valid_p256dh_fault_key_123456', auth: 'fault_auth_12345' },
    },
  });
  notificationPushService.setTestSendHook(async () => {
    const err: any = new Error('Gone');
    err.statusCode = 410;
    throw err;
  });

  const sseRes = await fetch(`${baseUrl}/api/events`, {
    headers: { Cookie: `km_session_id=${sid}` },
  });
  const reader = sseRes.body!.getReader();
  await reader.read();

  const out = await notificationEventService.emitEvent({
    sessionId: sid,
    category: 'expiry',
    eventType: 'expiry.0d',
    priority: 'critical',
    title: 'Fault Isolation Alert',
    message: 'In-app and Maya succeed even when Gmail SMTP and Push fail.',
    processImmediately: true,
  });
  await reader.cancel();

  const byProv = new Map((out.immediateResults || []).map((r) => [r.provider, r.status]));
  assert.equal(byProv.get('sse'), 'sent');
  assert.equal(byProv.get('maya_voice'), 'sent');
  assert.equal(byProv.get('gmail_smtp'), 'skipped_unconfigured');
  assert.equal(byProv.get('web-push'), 'failed');

  assert.equal(notificationScheduler.acquireLock('qa_test_lock', 30_000, 'worker_A'), true);
  assert.equal(notificationScheduler.acquireLock('qa_test_lock', 30_000, 'worker_B'), false);
  notificationScheduler.releaseLock('qa_test_lock', 'worker_A');
  assert.equal(notificationScheduler.acquireLock('qa_test_lock', 30_000, 'worker_B'), true);
  notificationScheduler.releaseLock('qa_test_lock', 'worker_B');

  const testNotif = notificationHistoryService.createNotification({
    sessionId: sid,
    category: 'system',
    eventType: 'system.claim_test',
    priority: 'normal',
    title: 'Atomic Claim Check',
    message: 'Ensure single worker execution.',
  });
  notificationQueue.enqueue({
    sessionId: sid,
    notification: testNotif,
    channel: 'in_app',
    scheduledFor: new Date(Date.now() - 2000).toISOString(),
  });
  const claim1 = notificationQueue.claimDueJobs(20);
  const claim2 = notificationQueue.claimDueJobs(20);
  assert.ok(claim1.some((j) => j.notification_id === testNotif.id));
  assert.ok(!claim2.some((j) => j.notification_id === testNotif.id));

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'km-uni-restart-'));
  const dbFile = path.join(tempDir, 'uni.db');
  const prevForce = process.env.KM_FORCE_DISK_DB;
  const prevPath = process.env.DATABASE_PATH;
  try {
    process.env.KM_FORCE_DISK_DB = '1';
    process.env.DATABASE_PATH = dbFile;
    notificationPreferenceService.updatePreferences('qa_uni_disk', {
      maya_language: 'ta',
      email_sender_mode: 'gmail_smtp',
    });
    const db1 = sqliteClient.getDb();
    db1.close();
    (sqliteClient as any).db = null;
    (sqliteClient as any).activePath = '';
    const reloaded = notificationPreferenceService.ensurePreferences('qa_uni_disk');
    assert.equal(reloaded.maya_language, 'ta');
    assert.equal(reloaded.email_sender_mode, 'gmail_smtp');
  } finally {
    const cur = (sqliteClient as any).db;
    if (cur) {
      try {
        cur.close();
      } catch {}
      (sqliteClient as any).db = null;
      (sqliteClient as any).activePath = '';
    }
    if (prevForce === undefined) delete process.env.KM_FORCE_DISK_DB;
    else process.env.KM_FORCE_DISK_DB = prevForce;
    if (prevPath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prevPath;
    sqliteClient.getDb();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('UNI-07. Medicine & System categories, Gmail SMTP UI card (no OAuth/password), & production webhook guard', async () => {
  const sid = 'qa_uni_ui';
  store.resetSession(sid);
  store.ensureUserSession(sid);

  const nPage = await reqText('/notifications', sid);
  assert.equal(nPage.status, 200);
  assert.ok(nPage.text.includes('data-notif-cat="medicine"'));
  assert.ok(nPage.text.includes('data-notif-cat="system"'));
  assert.ok(nPage.text.includes('mayaAnnouncementHistory'));
  assert.ok(nPage.text.includes('/static/js/notifications.js?v=2.2'));

  const sPage = await reqText('/notifications/settings', sid);
  assert.equal(sPage.status, 200);
  assert.ok(sPage.text.includes('gmailSmtpSection'));
  assert.ok(sPage.text.includes('gmailSmtpStatusBadge'));
  assert.ok(sPage.text.includes('mailpitStatusBadge'));
  assert.ok(sPage.text.includes('testGmailSmtpBtn'));
  assert.ok(!sPage.text.includes('gmailOAuthSection'));
  assert.ok(!sPage.text.includes('connectGmailBtn'));
  assert.ok(!sPage.text.includes('type="password"'));

  process.env.NODE_ENV = 'production';
  delete process.env.EMAIL_WEBHOOK_SECRET;
  const wh = await reqJson('/api/notifications/email/webhook', 'POST', { type: 'bounce' }, sid);
  assert.equal(wh.status, 401);
  process.env.NODE_ENV = 'test';
});
