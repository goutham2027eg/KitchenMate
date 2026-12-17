import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, ChildProcess } from 'node:child_process';

process.env.KM_NO_LISTEN = '1';

const { app } = await import('../server.js');
const { sqliteClient } = await import('../src/db/sqliteClient.js');
const { store, todayDateStr } = await import('../src/store.js');
const { inventoryService } = await import('../src/services/inventoryService.js');
const { getEmailConfig, getPublicEmailConfigView } = await import('../src/email/emailConfig.js');
const { emailTransportManager, NodemailerSmtpTransport } = await import('../src/email/emailTransport.js');
const { emailQueue } = await import('../src/email/emailQueue.js');
const { emailService } = await import('../src/email/emailService.js');
const { notificationPreferenceService } = await import('../src/notifications/NotificationPreferenceService.js');
const { notificationEmailService } = await import('../src/notifications/NotificationEmailService.js');

let server: http.Server;
let baseUrl = '';
let mailpitProc: ChildProcess | null = null;
let mailpitApiUrl = 'http://127.0.0.1:8025';
let mailpitAvailable = false;

const savedEnv: Record<string, string | undefined> = {};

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

async function ensureMailpitRunningForTest(): Promise<boolean> {
  if (await isMailpitReady(mailpitApiUrl)) {
    return true;
  }
  const exe = findMailpitExe();
  if (!exe) return false;

  const smtpPort = 11025;
  const webPort = 18025;
  mailpitApiUrl = `http://127.0.0.1:${webPort}`;
  mailpitProc = spawn(exe, ['--smtp', `127.0.0.1:${smtpPort}`, '--listen', `127.0.0.1:${webPort}`], {
    stdio: 'ignore',
    windowsHide: true,
  });

  process.env.SMTP_PORT = String(smtpPort);
  process.env.MAILPIT_API_URL = mailpitApiUrl;

  for (let i = 0; i < 25; i++) {
    if (await isMailpitReady(mailpitApiUrl)) {
      return true;
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}

async function clearMailpitMessages() {
  if (!mailpitAvailable) return;
  await fetch(`${mailpitApiUrl}/api/v1/messages`, { method: 'DELETE' }).catch(() => {});
}

async function getLatestMailpitMessageFor(
  recipient: string,
  subjectPattern?: RegExp
): Promise<{
  id: string;
  subject: string;
  text: string;
  html: string;
} | null> {
  for (let attempt = 0; attempt < 15; attempt++) {
    const listRes = await fetch(`${mailpitApiUrl}/api/v1/messages?limit=50`);
    const listJson = (await listRes.json()) as any;
    const msgs: any[] = Array.isArray(listJson?.messages) ? listJson.messages : [];
    const hit = msgs.find(
      (m) =>
        Array.isArray(m.To) &&
        m.To.some((t: any) => String(t?.Address || '').toLowerCase() === recipient.toLowerCase()) &&
        (!subjectPattern || subjectPattern.test(String(m.Subject || '')))
    );
    if (hit?.ID) {
      const detailRes = await fetch(`${mailpitApiUrl}/api/v1/message/${encodeURIComponent(hit.ID)}`);
      const detail = (await detailRes.json()) as any;
      return {
        id: String(hit.ID),
        subject: String(detail.Subject || hit.Subject || ''),
        text: String(detail.Text || ''),
        html: String(detail.HTML || ''),
      };
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  return null;
}

async function reqJson(
  route: string,
  method = 'GET',
  body?: any,
  cookieSid = 'qa_email_infra',
  extraHeaders: Record<string, string> = {}
) {
  const res = await fetch(`${baseUrl}${route}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Cookie: `km_session_id=${cookieSid}`,
      ...extraHeaders,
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

test.before(async () => {
  for (const k of [
    'EMAIL_PROVIDER',
    'SMTP_HOST',
    'SMTP_PORT',
    'SMTP_SECURE',
    'SMTP_USER',
    'SMTP_PASS',
    'EMAIL_FROM',
    'MAILPIT_API_URL',
  ]) {
    savedEnv[k] = process.env[k];
  }

  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as any;
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });

  process.env.EMAIL_PROVIDER = 'mailpit';
  process.env.SMTP_HOST = '127.0.0.1';
  process.env.SMTP_PORT = '1025';
  process.env.SMTP_SECURE = 'false';
  process.env.SMTP_USER = '';
  process.env.SMTP_PASS = '';
  process.env.EMAIL_FROM = 'Kitchen Mate <noreply@kitchenmate.local>';
  process.env.MAILPIT_API_URL = 'http://127.0.0.1:8025';

  mailpitAvailable = await ensureMailpitRunningForTest();
  await clearMailpitMessages();
});

test.after(async () => {
  emailTransportManager.setTestTransport(null);
  notificationEmailService.setTestTransport(null);
  if (mailpitProc && !mailpitProc.killed) {
    mailpitProc.kill();
  }
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

test('EMAIL-01. Transport abstraction supports Mailpit, Postfix, and hides sensitive SMTP secrets', async () => {
  // Postfix transport configuration abstraction check
  const postfixCfg = getEmailConfig({
    EMAIL_PROVIDER: 'postfix',
    SMTP_HOST: '127.0.0.1',
    SMTP_PORT: '25',
    SMTP_SECURE: 'false',
    SMTP_USER: 'relay_user',
    SMTP_PASS: 'super-secret-password-do-not-leak',
    EMAIL_FROM: 'Kitchen Mate <noreply@kitchenmate.local>',
  } as any);
  assert.equal(postfixCfg.configured, true);
  assert.equal(postfixCfg.provider, 'postfix');
  assert.equal(postfixCfg.smtpPort, 25);

  const postfixTransport = new NodemailerSmtpTransport(postfixCfg);
  assert.equal(postfixTransport.providerType, 'postfix');
  assert.equal(postfixTransport.name, 'nodemailer-postfix');

  const publicView = getPublicEmailConfigView(postfixCfg, false);
  assert.equal(publicView.auth_configured, true);
  assert.ok(!JSON.stringify(publicView).includes('super-secret-password-do-not-leak'));
  assert.ok(!JSON.stringify(publicView).includes('relay_user'));

  // Public proxy access to protected /api/email/* endpoints must be rejected
  const blockedHealth = await reqJson('/api/email/health', 'GET', undefined, 'qa_email_sec', {
    'X-Forwarded-For': '203.0.113.10',
    'X-Forwarded-Host': 'public.example.com',
  });
  assert.equal(blockedHealth.status, 403);

  const blockedTest = await reqJson(
    '/api/email/test',
    'POST',
    { to: 'a@b.test', template: 'welcome' },
    'qa_email_sec',
    { 'X-Forwarded-Host': 'public.example.com' }
  );
  assert.equal(blockedTest.status, 403);
});

test('EMAIL-02. Live Mailpit SMTP connection + Welcome, OTP, Password Reset, Order & Food Rescue delivery', async () => {
  assert.ok(mailpitAvailable, 'Mailpit local SMTP server must be installed and running for live SMTP verification');
  await clearMailpitMessages();

  // 1. Live SMTP health verification
  const healthRes = await reqJson('/api/email/health', 'GET', undefined, 'qa_email_live');
  assert.equal(healthRes.status, 200);
  assert.equal(healthRes.json.status, 'ok');
  assert.equal(healthRes.json.smtp.ok, true);
  assert.equal(healthRes.json.config.provider, 'mailpit');
  assert.equal(healthRes.json.config.local_dev_only, true);

  // 2. Welcome email via protected test endpoint
  const welcomeRecipient = 'welcome.chef@kitchenmate.local';
  const welcomeTest = await reqJson(
    '/api/email/test',
    'POST',
    { to: welcomeRecipient, template: 'welcome' },
    'qa_email_live'
  );
  assert.equal(welcomeTest.status, 200);
  assert.equal(welcomeTest.json.success, true);

  const welcomeMsg = await getLatestMailpitMessageFor(welcomeRecipient);
  assert.ok(welcomeMsg, 'Welcome email must appear in Mailpit');
  assert.match(welcomeMsg.subject, /Welcome to your Smart Kitchen/i);
  assert.ok(welcomeMsg.html.includes('Kitchen Mate'));

  // 3. OTP generation + verification (code never leaked in API response, delivered via Mailpit)
  const otpSid = 'qa_email_otp_flow';
  store.resetSession(otpSid);
  store.ensureUserSession(otpSid);
  const otpRecipient = 'otp.user@kitchenmate.local';

  const sendOtp = await reqJson('/api/auth/email/otp/send', 'POST', { email: otpRecipient }, otpSid);
  assert.equal(sendOtp.status, 200);
  assert.equal(sendOtp.json.success, true);
  assert.equal(sendOtp.json.delivery_status, 'sent');
  assert.equal(sendOtp.json.code, undefined);

  const otpMail = await getLatestMailpitMessageFor(otpRecipient);
  assert.ok(otpMail, 'OTP email must appear in Mailpit');
  const otpMatch = otpMail.text.match(/\b(\d{6})\b/);
  assert.ok(otpMatch && otpMatch[1], '6-digit OTP code must be present in Mailpit email');

  const wrongOtp = await reqJson(
    '/api/auth/email/otp/verify',
    'POST',
    { email: otpRecipient, code: '000000' },
    otpSid
  );
  assert.equal(wrongOtp.status, 400);

  const goodOtp = await reqJson(
    '/api/auth/email/otp/verify',
    'POST',
    { email: otpRecipient, code: otpMatch[1] },
    otpSid
  );
  assert.equal(goodOtp.status, 200);
  assert.equal(goodOtp.json.verified, true);
  assert.equal(notificationPreferenceService.ensurePreferences(otpSid).email_verified, true);

  // Reuse of already-consumed OTP must fail
  const replayOtp = await reqJson(
    '/api/auth/email/otp/verify',
    'POST',
    { email: otpRecipient, code: otpMatch[1] },
    otpSid
  );
  assert.equal(replayOtp.status, 400);

  // 4. Password reset request + verification + security notification
  const resetRecipient = 'reset.user@kitchenmate.local';
  const resetReq = await reqJson(
    '/api/auth/email/password-reset/request',
    'POST',
    { email: resetRecipient },
    otpSid
  );
  assert.equal(resetReq.status, 200);
  assert.equal(resetReq.json.delivery_status, 'sent');
  assert.equal(resetReq.json.code, undefined);

  const resetMail = await getLatestMailpitMessageFor(resetRecipient);
  assert.ok(resetMail, 'Password reset email must appear in Mailpit');
  const resetCodeMatch = resetMail.text.match(/verification code[^:]*:\s*([A-F0-9]{8})/i);
  assert.ok(resetCodeMatch && resetCodeMatch[1], '8-char reset code must be present in Mailpit email');

  const resetVerify = await reqJson(
    '/api/auth/email/password-reset/verify',
    'POST',
    { email: resetRecipient, code: resetCodeMatch[1] },
    otpSid
  );
  assert.equal(resetVerify.status, 200);
  assert.equal(resetVerify.json.reset_verified, true);

  // Security confirmation email should also arrive in Mailpit for resetRecipient
  await new Promise((r) => setTimeout(r, 150));
  const logsRes = await reqJson('/api/email/logs', 'GET', undefined, otpSid);
  assert.equal(logsRes.status, 200);
  assert.ok(logsRes.json.logs.some((l: any) => l.template_type === 'security' && l.status === 'sent'));

  // 5. Order confirmation email via real Smart Cart checkout-to-pantry flow
  const orderSid = 'qa_email_order_rescue';
  store.resetSession(orderSid);
  store.ensureUserSession(orderSid);
  const orderRecipient = 'orders.chef@kitchenmate.local';
  await reqJson(
    '/api/notifications/preferences',
    'POST',
    { email: orderRecipient, email_enabled: true },
    orderSid
  );

  const addCartRes = await reqJson(
    '/api/cart',
    'POST',
    { name: 'Farm Eggs', quantity: 12, unit: 'pcs', estimated_price: 9 },
    orderSid
  );
  assert.equal(addCartRes.status, 201);

  const checkoutRes = await reqJson(
    '/api/cart/checkout-to-pantry',
    'POST',
    { store_name: 'Fresh Mart' },
    orderSid
  );
  assert.equal(checkoutRes.status, 201);

  const orderMail = await getLatestMailpitMessageFor(orderRecipient);
  assert.ok(orderMail, 'Order confirmation email must be delivered to Mailpit after checkout');
  assert.match(orderMail.subject, /Pantry Restock Confirmation/i);
  assert.ok(orderMail.text.includes('Farm Eggs'));

  // 6. Food rescue email via real /api/food-rescue/rescue flow
  const rescueRecipient = 'rescue.chef@kitchenmate.local';
  await reqJson(
    '/api/notifications/preferences',
    'POST',
    { email: rescueRecipient, email_enabled: true },
    orderSid
  );
  const tom = inventoryService.addItem({
    sessionId: orderSid,
    name: 'Organic Paneer',
    category: 'Dairy',
    quantity: 1,
    unit: 'pack',
    expiryDate: todayDateStr(1),
  });
  const rescueRes = await reqJson(
    '/api/food-rescue/rescue',
    'POST',
    { item_id: tom.id, rescue_type: 'donated' },
    orderSid
  );
  assert.equal(rescueRes.status, 200);

  const rescueMail = await getLatestMailpitMessageFor(rescueRecipient, /Food Rescue Recorded/i);
  assert.ok(rescueMail, 'Food rescue confirmation email must be delivered to Mailpit');
  assert.match(rescueMail.subject, /Food Rescue Recorded/i);
  assert.ok(rescueMail.text.includes('Organic Paneer'));
});

test('EMAIL-03. Retry after transient failure + permanent 5xx stop + duplicate prevention', async () => {
  const sid = 'qa_email_retry_dup';
  store.resetSession(sid);
  store.ensureUserSession(sid);

  let attempts = 0;
  const captured: any[] = [];
  emailTransportManager.setTestTransport(async (msg) => {
    attempts += 1;
    if (attempts === 1) {
      const err: any = new Error('SMTP 421 temporary mailbox busy');
      err.responseCode = 421;
      throw err;
    }
    captured.push(msg);
    return { messageId: `retry_ok_${attempts}` };
  });

  try {
    // 1. Duplicate prevention within dedupe window
    const first = await emailService.sendFoodRescueEmail({
      sessionId: sid,
      email: 'retry.chef@kitchenmate.test',
      itemName: 'Spinach',
      quantity: 2,
      unit: 'bunch',
      rescueType: 'cooked',
      dedupeKey: 'dup-check-spinach',
      immediate: true,
    });
    assert.equal(first.queued, true);
    assert.equal(first.delivery?.status, 'retrying');

    const dup = await emailService.sendFoodRescueEmail({
      sessionId: sid,
      email: 'retry.chef@kitchenmate.test',
      itemName: 'Spinach',
      quantity: 2,
      unit: 'bunch',
      rescueType: 'cooked',
      dedupeKey: 'dup-check-spinach',
      immediate: true,
    });
    assert.equal(dup.queued, false);
    assert.equal(dup.duplicate, true);
    assert.equal(dup.queueId, first.queueId);

    // 2. Retry succeeds when next_retry_at becomes due
    const db = sqliteClient.getDb();
    db.prepare(`UPDATE email_queue SET next_retry_at = ? WHERE id = ?`).run(
      new Date(Date.now() - 1000).toISOString(),
      first.queueId
    );
    const dueRes = await emailQueue.processDueJobs(10);
    assert.equal(dueRes.sent, 1);
    assert.equal(captured.length, 1);

    // 3. Permanent 550 rejection marks failed immediately without retrying
    emailTransportManager.setTestTransport(async () => {
      const err: any = new Error('550 5.1.1 User unknown');
      err.responseCode = 550;
      throw err;
    });
    const perm = await emailService.sendSecurityAlertEmail({
      sessionId: sid,
      email: 'missing@kitchenmate.test',
      eventTitle: 'Permanent Bounce Check',
      detail: 'Should fail without retry',
      immediate: true,
    });
    assert.equal(perm.delivery?.status, 'failed');
    assert.equal(perm.delivery?.retryable, false);
  } finally {
    emailTransportManager.setTestTransport(null);
  }
});
