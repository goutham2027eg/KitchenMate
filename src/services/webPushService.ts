import crypto from 'crypto';
import * as webpush from 'web-push';
import { sqliteClient } from '../db/sqliteClient.js';
import { isPlaceholderSecret } from '../security/envValidator.js';
import {
  addDaysToDateKey,
  compareDateKeys,
  computeQuietHoursEndUtcIso,
  DEFAULT_REMINDER_TIMEZONE,
  getLocalDateKey,
  isTimeWithinQuietHours,
  isValidLocalTime,
  isValidTimeZone,
  localDateTimeToUtcIso,
  resolveTimeZone,
  utcIsoToLocalParts,
} from '../utils/timezone.js';

export type NotificationCategory =
  | 'expiry'
  | 'reminders'
  | 'meal_planner'
  | 'smart_cart'
  | 'price_alerts';

export type PushAttemptStage =
  | 'job_created'
  | 'provider_accepted'
  | 'browser_received'
  | 'notification_displayed'
  | 'retrying'
  | 'failed'
  | 'expired_subscription'
  | 'deferred_quiet_hours'
  | 'skipped_limit'
  | 'skipped_disabled'
  | 'cancelled';

export interface PushCategoriesConfig {
  expiry: boolean;
  reminders: boolean;
  meal_planner: boolean;
  smart_cart: boolean;
  price_alerts: boolean;
}

export interface PushPreferences {
  session_id: string;
  push_enabled: boolean;
  preferred_timezone: string;
  default_reminder_time: string;
  daily_push_limit: number;
  sound_enabled: boolean;
  quiet_hours_enabled: boolean;
  quiet_hours_start: string;
  quiet_hours_end: string;
  categories: PushCategoriesConfig;
  updated_at: string;
}

export interface SafePushSubscriptionView {
  id: string;
  device_label: string;
  provider_host: string;
  endpoint_preview: string;
  permission_state: string;
  is_active: boolean;
  fail_count: number;
  last_error: string | null;
  deactivated_reason: string | null;
  expires_at: string | null;
  last_used_at: string | null;
  last_success_at: string | null;
  created_at: string;
}

export interface PushDeliveryAttemptView {
  id: string;
  job_id: string;
  reminder_id: string | null;
  subscription_id: string | null;
  stage: PushAttemptStage;
  attempt_number: number;
  http_status: number | null;
  provider_host: string | null;
  error_code: string | null;
  error_message: string | null;
  created_at: string;
}

export interface PushSendRequest {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  payload: string;
  ttlSeconds?: number;
  urgency?: 'very-low' | 'low' | 'normal' | 'high';
  topic?: string;
}

export interface PushSendResponse {
  statusCode: number;
  headers?: Record<string, string>;
}

export type PushSenderFn = (req: PushSendRequest) => Promise<PushSendResponse>;

const DEFAULT_CATEGORIES: PushCategoriesConfig = {
  expiry: true,
  reminders: true,
  meal_planner: true,
  smart_cart: true,
  price_alerts: false,
};

const MAX_ACTIVE_SUBS_PER_USER = 10;
const LOCK_TTL_MS = 60_000;
const BACKOFF_MS = [60_000, 5 * 60_000, 15 * 60_000];
const BASE64URL_RX = /^[A-Za-z0-9\-_+=]+$/;
const PRIVATE_HOST_RX =
  /^(localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[0-1])\.|::1$|\[::1\]$)/i;

let ephemeralAckSecret: string | null = null;
let configuredVapidKeypairFingerprint = '';

function makeId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
}

function hashEndpoint(endpoint: string): string {
  return crypto.createHash('sha256').update(endpoint).digest('hex').slice(0, 32);
}

function getProviderHost(endpoint: string): string {
  try {
    return new URL(endpoint).host || 'unknown';
  } catch {
    return 'unknown';
  }
}

function maskEndpoint(endpoint: string): string {
  try {
    const u = new URL(endpoint);
    const tail = endpoint.slice(-8);
    return `${u.protocol}//${u.host}/…${tail}`;
  } catch {
    return 'invalid-endpoint';
  }
}

function safeRelativeUrl(raw: unknown): string {
  const s = String(raw || '').trim();
  if (s.startsWith('/') && !s.startsWith('//') && !s.includes('\\') && !s.includes('\0')) {
    return s.slice(0, 200);
  }
  return '/use-first';
}

function getAckSecret(): string {
  const envSecret = String(process.env.SECRET_KEY || '').trim();
  if (envSecret && envSecret.length >= 16 && !isPlaceholderSecret(envSecret)) {
    return envSecret;
  }
  if (!ephemeralAckSecret) {
    ephemeralAckSecret = crypto.randomBytes(32).toString('hex');
  }
  return ephemeralAckSecret;
}

export function signPushAckToken(jobId: string, subscriptionId: string, sessionId: string): string {
  return crypto
    .createHmac('sha256', getAckSecret())
    .update(`km-push-ack:${jobId}:${subscriptionId}:${sessionId}`)
    .digest('base64url')
    .slice(0, 32);
}

export function verifyPushAckToken(
  token: string,
  jobId: string,
  subscriptionId: string,
  sessionId: string
): boolean {
  const provided = String(token || '').trim();
  if (!provided) return false;
  const expected = signPushAckToken(jobId, subscriptionId, sessionId);
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function parseCategories(raw: unknown): PushCategoriesConfig {
  try {
    const obj = JSON.parse(String(raw || '{}'));
    if (!obj || typeof obj !== 'object') return { ...DEFAULT_CATEGORIES };
    return {
      expiry: obj.expiry !== undefined ? Boolean(obj.expiry) : DEFAULT_CATEGORIES.expiry,
      reminders: obj.reminders !== undefined ? Boolean(obj.reminders) : DEFAULT_CATEGORIES.reminders,
      meal_planner: obj.meal_planner !== undefined ? Boolean(obj.meal_planner) : DEFAULT_CATEGORIES.meal_planner,
      smart_cart: obj.smart_cart !== undefined ? Boolean(obj.smart_cart) : DEFAULT_CATEGORIES.smart_cart,
      price_alerts: obj.price_alerts !== undefined ? Boolean(obj.price_alerts) : DEFAULT_CATEGORIES.price_alerts,
    };
  } catch {
    return { ...DEFAULT_CATEGORIES };
  }
}

function deriveDeviceLabel(userAgent?: string | null, explicit?: string | null): string {
  const cleanExplicit = String(explicit || '').trim().slice(0, 64);
  if (cleanExplicit) return cleanExplicit;
  const ua = String(userAgent || '');
  const os = /Android/i.test(ua)
    ? 'Android'
    : /iPhone|iPad/i.test(ua)
    ? 'iOS'
    : /Windows/i.test(ua)
    ? 'Windows'
    : /Mac OS/i.test(ua)
    ? 'macOS'
    : /Linux/i.test(ua)
    ? 'Linux'
    : 'Browser';
  const browser = /Edg\//i.test(ua)
    ? 'Edge'
    : /Chrome\//i.test(ua)
    ? 'Chrome'
    : /Firefox\//i.test(ua)
    ? 'Firefox'
    : /Safari\//i.test(ua)
    ? 'Safari'
    : 'Device';
  return `${browser} on ${os}`;
}

export function validatePushSubscriptionInput(raw: any): {
  endpoint: string;
  p256dh: string;
  auth: string;
  expiresAt: string | null;
  deviceLabel?: string;
  permissionState: string;
} {
  const endpoint = String(raw?.endpoint || '').trim();
  const p256dh = String(raw?.keys?.p256dh || raw?.p256dh || '').trim();
  const auth = String(raw?.keys?.auth || raw?.auth || '').trim();

  if (!endpoint || endpoint.length > 2048) {
    throw new Error('Valid push subscription endpoint is required.');
  }

  let parsed: URL;
  try {
    parsed = new URL(endpoint);
  } catch {
    throw new Error('Push subscription endpoint must be a valid URL.');
  }

  const isTestMode = process.env.KM_NO_LISTEN === '1';
  if (parsed.protocol !== 'https:' && !(isTestMode && parsed.protocol === 'http:')) {
    throw new Error('Push subscription endpoint must use HTTPS.');
  }
  if (!isTestMode && PRIVATE_HOST_RX.test(parsed.hostname)) {
    throw new Error('Push subscription endpoint host is not permitted.');
  }

  if (!p256dh || p256dh.length < 40 || p256dh.length > 256 || !BASE64URL_RX.test(p256dh)) {
    throw new Error('Invalid push subscription p256dh key.');
  }
  if (!auth || auth.length < 12 || auth.length > 128 || !BASE64URL_RX.test(auth)) {
    throw new Error('Invalid push subscription auth secret.');
  }

  let expiresAt: string | null = null;
  if (raw?.expirationTime !== undefined && raw?.expirationTime !== null) {
    const expMs = Number(raw.expirationTime);
    if (Number.isFinite(expMs) && expMs > 0) {
      expiresAt = new Date(expMs).toISOString();
    }
  }

  const deviceLabel = raw?.device_label ? String(raw.device_label).trim().slice(0, 64) : undefined;
  const rawPerm = String(raw?.permission_state || 'granted').trim().toLowerCase();
  const permissionState = ['granted', 'denied', 'default'].includes(rawPerm) ? rawPerm : 'granted';

  return { endpoint, p256dh, auth, expiresAt, deviceLabel, permissionState };
}

class WebPushService {
  private readonly workerId = `wpush_${process.pid}_${crypto.randomBytes(4).toString('hex')}`;
  private timer: ReturnType<typeof setInterval> | null = null;
  private isSweeping = false;
  private testSender: PushSenderFn | null = null;

  /**
   * Registers a mock push sender strictly during automated tests (KM_NO_LISTEN === '1').
   * Never active in live production server runs.
   */
  setPushSenderForTest(fn: PushSenderFn | null): void {
    if (process.env.KM_NO_LISTEN !== '1') {
      throw new Error('Mock push sender cannot be set outside KM_NO_LISTEN test mode.');
    }
    this.testSender = fn;
  }

  getVapidConfig(): {
    configured: boolean;
    publicKey: string | null;
    subject: string;
    hasPrivateKey: boolean;
  } {
    const pub = String(process.env.VAPID_PUBLIC_KEY || '').trim();
    const priv = String(process.env.VAPID_PRIVATE_KEY || '').trim();
    const subject = String(process.env.VAPID_SUBJECT || 'mailto:notifications@kitchenmate.local').trim();
    const valid =
      Boolean(pub && priv) &&
      !isPlaceholderSecret(pub) &&
      !isPlaceholderSecret(priv) &&
      pub.length >= 60 &&
      priv.length >= 30;
    return {
      configured: valid || Boolean(this.testSender),
      publicKey: valid ? pub : this.testSender ? pub || 'TEST_VAPID_PUBLIC_KEY_ONLY' : null,
      subject: /^mailto:|^https:\/\//i.test(subject) ? subject : 'mailto:notifications@kitchenmate.local',
      hasPrivateKey: Boolean(priv) && !isPlaceholderSecret(priv),
    };
  }

  private ensureVapidConfigured(): void {
    const pub = String(process.env.VAPID_PUBLIC_KEY || '').trim();
    const priv = String(process.env.VAPID_PRIVATE_KEY || '').trim();
    const subject = String(process.env.VAPID_SUBJECT || 'mailto:notifications@kitchenmate.local').trim();
    const fp = `${pub.slice(0, 12)}:${priv.length}:${subject}`;
    if (configuredVapidKeypairFingerprint === fp) return;
    webpush.setVapidDetails(
      /^mailto:|^https:\/\//i.test(subject) ? subject : 'mailto:notifications@kitchenmate.local',
      pub,
      priv
    );
    configuredVapidKeypairFingerprint = fp;
  }

  isConfigured(): boolean {
    return this.getVapidConfig().configured;
  }

  getPublicConfig() {
    const cfg = this.getVapidConfig();
    return {
      configured: cfg.configured,
      vapidPublicKey: cfg.publicKey,
      schedulerMode: process.env.VERCEL ? 'vercel_schedule' : 'local_background_worker',
      notificationMode: cfg.configured ? 'web_push_and_browser_popup' : 'browser_popup_only',
      deliveryStages: ['job_created', 'provider_accepted', 'browser_received', 'notification_displayed'],
    };
  }

  // ------------------------------------------------------------------
  // Preferences
  // ------------------------------------------------------------------
  getPreferences(sessionId: string): PushPreferences {
    const db = sqliteClient.getDb();
    let row = db
      .prepare('SELECT * FROM notification_preferences WHERE session_id = ?')
      .get(sessionId) as any;

    if (!row) {
      const now = new Date().toISOString();
      const tz = resolveTimeZone(DEFAULT_REMINDER_TIMEZONE);
      db.prepare(
        `INSERT OR IGNORE INTO notification_preferences (
          session_id, owner_uid, push_enabled, preferred_timezone,
          default_reminder_time, daily_push_limit, sound_enabled,
          quiet_hours_enabled, quiet_hours_start, quiet_hours_end,
          categories_json, updated_at
        ) VALUES (?, NULL, 0, ?, '09:00', 20, 1, 0, '22:00', '07:00', ?, ?)`
      ).run(sessionId, tz, JSON.stringify(DEFAULT_CATEGORIES), now);
      row = db
        .prepare('SELECT * FROM notification_preferences WHERE session_id = ?')
        .get(sessionId) as any;
    }

    return {
      session_id: String(row.session_id),
      push_enabled: Number(row.push_enabled) === 1,
      preferred_timezone: resolveTimeZone(row.preferred_timezone),
      default_reminder_time: isValidLocalTime(row.default_reminder_time)
        ? String(row.default_reminder_time)
        : '09:00',
      daily_push_limit: Math.max(1, Math.min(200, Number(row.daily_push_limit || 20))),
      sound_enabled: Number(row.sound_enabled ?? 1) === 1,
      quiet_hours_enabled: Number(row.quiet_hours_enabled) === 1,
      quiet_hours_start: isValidLocalTime(row.quiet_hours_start) ? String(row.quiet_hours_start) : '22:00',
      quiet_hours_end: isValidLocalTime(row.quiet_hours_end) ? String(row.quiet_hours_end) : '07:00',
      categories: parseCategories(row.categories_json),
      updated_at: String(row.updated_at),
    };
  }

  updatePreferences(
    sessionId: string,
    patch: Partial<{
      push_enabled: boolean;
      preferred_timezone: string;
      default_reminder_time: string;
      daily_push_limit: number;
      sound_enabled: boolean;
      quiet_hours_enabled: boolean;
      quiet_hours_start: string;
      quiet_hours_end: string;
      categories: Partial<PushCategoriesConfig>;
    }>
  ): PushPreferences {
    const cur = this.getPreferences(sessionId);
    const timezone =
      patch.preferred_timezone !== undefined
        ? (() => {
            if (!isValidTimeZone(patch.preferred_timezone)) throw new Error('Invalid IANA timezone.');
            return patch.preferred_timezone.trim();
          })()
        : cur.preferred_timezone;
    const defaultTime =
      patch.default_reminder_time !== undefined
        ? (() => {
            if (!isValidLocalTime(patch.default_reminder_time)) {
              throw new Error('Invalid default_reminder_time (expected HH:mm).');
            }
            return patch.default_reminder_time.trim();
          })()
        : cur.default_reminder_time;
    const quietStart =
      patch.quiet_hours_start !== undefined
        ? (() => {
            if (!isValidLocalTime(patch.quiet_hours_start)) {
              throw new Error('Invalid quiet_hours_start (expected HH:mm).');
            }
            return patch.quiet_hours_start.trim();
          })()
        : cur.quiet_hours_start;
    const quietEnd =
      patch.quiet_hours_end !== undefined
        ? (() => {
            if (!isValidLocalTime(patch.quiet_hours_end)) {
              throw new Error('Invalid quiet_hours_end (expected HH:mm).');
            }
            return patch.quiet_hours_end.trim();
          })()
        : cur.quiet_hours_end;

    const pushEnabled =
      patch.push_enabled !== undefined ? Boolean(patch.push_enabled) : cur.push_enabled;
    const soundEnabled =
      patch.sound_enabled !== undefined ? Boolean(patch.sound_enabled) : cur.sound_enabled;
    const quietEnabled =
      patch.quiet_hours_enabled !== undefined
        ? Boolean(patch.quiet_hours_enabled)
        : cur.quiet_hours_enabled;
    const dailyLimit =
      patch.daily_push_limit !== undefined
        ? Math.max(1, Math.min(200, Math.floor(Number(patch.daily_push_limit) || 20)))
        : cur.daily_push_limit;

    const categories: PushCategoriesConfig = {
      expiry:
        patch.categories?.expiry !== undefined ? Boolean(patch.categories.expiry) : cur.categories.expiry,
      reminders:
        patch.categories?.reminders !== undefined
          ? Boolean(patch.categories.reminders)
          : cur.categories.reminders,
      meal_planner:
        patch.categories?.meal_planner !== undefined
          ? Boolean(patch.categories.meal_planner)
          : cur.categories.meal_planner,
      smart_cart:
        patch.categories?.smart_cart !== undefined
          ? Boolean(patch.categories.smart_cart)
          : cur.categories.smart_cart,
      price_alerts:
        patch.categories?.price_alerts !== undefined
          ? Boolean(patch.categories.price_alerts)
          : cur.categories.price_alerts,
    };

    const now = new Date().toISOString();
    const db = sqliteClient.getDb();
    db.prepare(
      `UPDATE notification_preferences
       SET push_enabled = ?, preferred_timezone = ?, default_reminder_time = ?,
           daily_push_limit = ?, sound_enabled = ?, quiet_hours_enabled = ?,
           quiet_hours_start = ?, quiet_hours_end = ?, categories_json = ?, updated_at = ?
       WHERE session_id = ?`
    ).run(
      pushEnabled ? 1 : 0,
      timezone,
      defaultTime,
      dailyLimit,
      soundEnabled ? 1 : 0,
      quietEnabled ? 1 : 0,
      quietStart,
      quietEnd,
      JSON.stringify(categories),
      now,
      sessionId
    );
    return this.getPreferences(sessionId);
  }

  // ------------------------------------------------------------------
  // Subscriptions (Strict Ownership & Zero Secret Exposure)
  // ------------------------------------------------------------------
  subscribe(
    sessionId: string,
    ownerUid: string | null,
    rawSub: any,
    userAgent?: string | null
  ): SafePushSubscriptionView {
    const validated = validatePushSubscriptionInput(rawSub);
    const db = sqliteClient.getDb();
    const now = new Date().toISOString();
    const endpointHash = hashEndpoint(validated.endpoint);
    const deviceLabel = deriveDeviceLabel(userAgent, validated.deviceLabel);

    const existing = db
      .prepare('SELECT id FROM push_subscriptions WHERE session_id = ? AND endpoint = ?')
      .get(sessionId, validated.endpoint) as { id?: string } | undefined;

    let subId: string;
    if (existing?.id) {
      subId = existing.id;
      db.prepare(
        `UPDATE push_subscriptions
         SET owner_uid = ?, endpoint_hash = ?, p256dh = ?, auth = ?,
             user_agent = ?, device_label = ?, permission_state = ?,
             is_active = 1, fail_count = 0, last_error = NULL,
             deactivated_reason = NULL, expires_at = ?, updated_at = ?
         WHERE id = ? AND session_id = ?`
      ).run(
        ownerUid,
        endpointHash,
        validated.p256dh,
        validated.auth,
        userAgent ? String(userAgent).slice(0, 240) : null,
        deviceLabel,
        validated.permissionState,
        validated.expiresAt,
        now,
        subId,
        sessionId
      );
    } else {
      // Cap active devices per session/user (deactivate oldest excess record safely)
      const activeCount = db
        .prepare('SELECT COUNT(*) AS cnt FROM push_subscriptions WHERE session_id = ? AND is_active = 1')
        .get(sessionId) as { cnt?: number };
      if (Number(activeCount?.cnt || 0) >= MAX_ACTIVE_SUBS_PER_USER) {
        const oldest = db
          .prepare(
            `SELECT id FROM push_subscriptions
             WHERE session_id = ? AND is_active = 1
             ORDER BY updated_at ASC LIMIT 1`
          )
          .get(sessionId) as { id?: string } | undefined;
        if (oldest?.id) {
          db.prepare(
            `UPDATE push_subscriptions
             SET is_active = 0, deactivated_reason = 'max_devices_exceeded', updated_at = ?
             WHERE id = ? AND session_id = ?`
          ).run(now, oldest.id, sessionId);
        }
      }

      subId = makeId('psub');
      db.prepare(
        `INSERT INTO push_subscriptions (
          id, session_id, owner_uid, endpoint, endpoint_hash, p256dh, auth,
          user_agent, device_label, permission_state, is_active, fail_count,
          last_error, deactivated_reason, expires_at, last_used_at,
          last_success_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, NULL, NULL, ?, NULL, NULL, ?, ?)`
      ).run(
        subId,
        sessionId,
        ownerUid,
        validated.endpoint,
        endpointHash,
        validated.p256dh,
        validated.auth,
        userAgent ? String(userAgent).slice(0, 240) : null,
        deviceLabel,
        validated.permissionState,
        validated.expiresAt,
        now,
        now
      );
    }

    // Automatically mark push_enabled=true once user explicitly subscribes
    this.updatePreferences(sessionId, { push_enabled: true });

    const row = db
      .prepare('SELECT * FROM push_subscriptions WHERE id = ? AND session_id = ?')
      .get(subId, sessionId);
    return this.toSafeSubscription(row);
  }

  unsubscribe(sessionId: string, opts?: { endpoint?: string; subscriptionId?: string }): number {
    const db = sqliteClient.getDb();
    const now = new Date().toISOString();
    let res;
    if (opts?.subscriptionId) {
      res = db
        .prepare(
          `UPDATE push_subscriptions
           SET is_active = 0, deactivated_reason = 'user_unsubscribed', updated_at = ?
           WHERE id = ? AND session_id = ? AND is_active = 1`
        )
        .run(now, opts.subscriptionId, sessionId);
    } else if (opts?.endpoint) {
      res = db
        .prepare(
          `UPDATE push_subscriptions
           SET is_active = 0, deactivated_reason = 'user_unsubscribed', updated_at = ?
           WHERE endpoint = ? AND session_id = ? AND is_active = 1`
        )
        .run(now, opts.endpoint.trim(), sessionId);
    } else {
      res = db
        .prepare(
          `UPDATE push_subscriptions
           SET is_active = 0, deactivated_reason = 'user_disabled_all', updated_at = ?
           WHERE session_id = ? AND is_active = 1`
        )
        .run(now, sessionId);
    }

    const remaining = db
      .prepare('SELECT COUNT(*) AS cnt FROM push_subscriptions WHERE session_id = ? AND is_active = 1')
      .get(sessionId) as { cnt?: number };
    if (Number(remaining?.cnt || 0) === 0) {
      this.updatePreferences(sessionId, { push_enabled: false });
    }
    return Number(res.changes || 0);
  }

  listSubscriptions(sessionId: string, includeInactive = false): SafePushSubscriptionView[] {
    const db = sqliteClient.getDb();
    const rows = includeInactive
      ? db
          .prepare('SELECT * FROM push_subscriptions WHERE session_id = ? ORDER BY updated_at DESC LIMIT 25')
          .all(sessionId)
      : db
          .prepare(
            'SELECT * FROM push_subscriptions WHERE session_id = ? AND is_active = 1 ORDER BY updated_at DESC LIMIT 25'
          )
          .all(sessionId);
    return rows.map((r) => this.toSafeSubscription(r));
  }

  getStatus(sessionId: string) {
    const config = this.getPublicConfig();
    const prefs = this.getPreferences(sessionId);
    const subscriptions = this.listSubscriptions(sessionId, false);
    const attempts = this.listDeliveryAttempts(sessionId, 10);
    return {
      ...config,
      push_enabled: prefs.push_enabled,
      active_device_count: subscriptions.length,
      subscriptions,
      preferences: prefs,
      recent_attempts: attempts,
    };
  }

  private toSafeSubscription(row: any): SafePushSubscriptionView {
    const endpoint = String(row.endpoint || '');
    return {
      id: String(row.id),
      device_label: String(row.device_label || 'Browser Device'),
      provider_host: getProviderHost(endpoint),
      endpoint_preview: maskEndpoint(endpoint),
      permission_state: String(row.permission_state || 'granted'),
      is_active: Number(row.is_active) === 1,
      fail_count: Number(row.fail_count || 0),
      last_error: row.last_error ? String(row.last_error) : null,
      deactivated_reason: row.deactivated_reason ? String(row.deactivated_reason) : null,
      expires_at: row.expires_at ? String(row.expires_at) : null,
      last_used_at: row.last_used_at ? String(row.last_used_at) : null,
      last_success_at: row.last_success_at ? String(row.last_success_at) : null,
      created_at: String(row.created_at),
    };
  }

  // ------------------------------------------------------------------
  // Delivery Attempt Telemetry (4 Distinct Stages)
  // ------------------------------------------------------------------
  private recordAttempt(input: {
    jobId: string;
    reminderId?: string | null;
    subscriptionId?: string | null;
    sessionId: string;
    channel?: 'push' | 'browser_popup';
    stage: PushAttemptStage;
    attemptNumber?: number;
    httpStatus?: number | null;
    providerHost?: string | null;
    errorCode?: string | null;
    errorMessage?: string | null;
    idempotencyKey: string;
    metadata?: Record<string, any>;
  }): string {
    const db = sqliteClient.getDb();
    const existing = db
      .prepare('SELECT id FROM notification_delivery_attempts WHERE idempotency_key = ?')
      .get(input.idempotencyKey) as { id?: string } | undefined;
    if (existing?.id) return existing.id;

    const id = makeId('att');
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO notification_delivery_attempts (
        id, job_id, reminder_id, subscription_id, session_id, channel, stage,
        attempt_number, http_status, provider_host, error_code, error_message,
        idempotency_key, metadata_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      input.jobId,
      input.reminderId ?? null,
      input.subscriptionId ?? null,
      input.sessionId,
      input.channel || 'push',
      input.stage,
      Number(input.attemptNumber || 1),
      input.httpStatus ?? null,
      input.providerHost ?? null,
      input.errorCode ?? null,
      input.errorMessage ? String(input.errorMessage).slice(0, 240) : null,
      input.idempotencyKey,
      JSON.stringify(input.metadata || {}),
      now
    );
    return id;
  }

  listDeliveryAttempts(sessionId: string, limit = 25): PushDeliveryAttemptView[] {
    const db = sqliteClient.getDb();
    const rows = db
      .prepare(
        `SELECT id, job_id, reminder_id, subscription_id, stage, attempt_number,
                http_status, provider_host, error_code, error_message, created_at
         FROM notification_delivery_attempts
         WHERE session_id = ?
         ORDER BY created_at DESC
         LIMIT ?`
      )
      .all(sessionId, Math.max(1, Math.min(100, limit))) as any[];
    return rows.map((r) => ({
      id: String(r.id),
      job_id: String(r.job_id),
      reminder_id: r.reminder_id ? String(r.reminder_id) : null,
      subscription_id: r.subscription_id ? String(r.subscription_id) : null,
      stage: r.stage as PushAttemptStage,
      attempt_number: Number(r.attempt_number || 1),
      http_status: r.http_status !== null ? Number(r.http_status) : null,
      provider_host: r.provider_host ? String(r.provider_host) : null,
      error_code: r.error_code ? String(r.error_code) : null,
      error_message: r.error_message ? String(r.error_message) : null,
      created_at: String(r.created_at),
    }));
  }

  acknowledgeClientStage(params: {
    jobId: string;
    subscriptionId: string;
    stage: 'browser_received' | 'notification_displayed';
    ackToken: string;
    errorMessage?: string | null;
  }): { ok: boolean; error?: string } {
    const db = sqliteClient.getDb();
    const job = db
      .prepare('SELECT id, session_id, source_reminder_id, attempts FROM notification_jobs WHERE id = ?')
      .get(params.jobId) as any;
    if (!job) return { ok: false, error: 'Job not found.' };

    const valid = verifyPushAckToken(
      params.ackToken,
      params.jobId,
      params.subscriptionId,
      String(job.session_id)
    );
    if (!valid) return { ok: false, error: 'Invalid acknowledgement token.' };

    const idemKey = `ack:${params.jobId}:${params.subscriptionId}:${params.stage}`;
    this.recordAttempt({
      jobId: params.jobId,
      reminderId: job.source_reminder_id ? String(job.source_reminder_id) : null,
      subscriptionId: params.subscriptionId,
      sessionId: String(job.session_id),
      channel: 'push',
      stage: params.stage,
      attemptNumber: Math.max(1, Number(job.attempts || 1)),
      errorMessage: params.errorMessage || null,
      idempotencyKey: idemKey,
    });
    return { ok: true };
  }

  // ------------------------------------------------------------------
  // Job Lifecycle Sync with Single Source of Truth (`expiry_reminders`)
  // ------------------------------------------------------------------
  syncReminderPushJob(reminder: {
    id: string;
    session_id: string;
    product_id: number;
    product_name: string;
    expiry_date: string | null;
    scheduled_at_utc: string;
    local_date: string;
    local_time: string;
    timezone: string;
    enabled: boolean;
    status: string;
    notes?: string | null;
  }): string | null {
    const db = sqliteClient.getDb();
    const now = new Date().toISOString();

    if (!reminder.enabled || ['cancelled', 'completed', 'failed'].includes(reminder.status)) {
      this.cancelReminderPushJobs(reminder.session_id, reminder.id, undefined, `reminder_${reminder.status}`);
      return null;
    }

    // Cancel any obsolete pending/retrying jobs for this reminder with a different scheduled time
    const idempotencyKey = `push_rem:${reminder.id}:${reminder.scheduled_at_utc}`;
    db.prepare(
      `UPDATE notification_jobs
       SET status = 'cancelled', last_error = 'rescheduled', locked_by = NULL, locked_at = NULL, updated_at = ?
       WHERE session_id = ? AND source_reminder_id = ? AND channel = 'push'
         AND status IN ('pending', 'retrying') AND idempotency_key != ?`
    ).run(now, reminder.session_id, reminder.id, idempotencyKey);

    const existing = db
      .prepare('SELECT id FROM notification_jobs WHERE idempotency_key = ?')
      .get(idempotencyKey) as { id?: string } | undefined;
    if (existing?.id) return existing.id;

    const jobId = makeId('pjob');
    const title = reminder.expiry_date
      ? `Reminder: ${reminder.product_name} (Exp ${reminder.expiry_date})`
      : `Reminder: ${reminder.product_name}`;
    const body =
      reminder.notes ||
      `Scheduled expiry reminder for ${reminder.product_name} (${reminder.local_date} ${reminder.local_time} ${reminder.timezone}).`;
    const payload = {
      category: 'reminders' as NotificationCategory,
      title,
      body,
      url: '/use-first',
      tag: `km-rem-${reminder.id}-${reminder.local_date}-${reminder.local_time}`,
      product_id: reminder.product_id,
      product_name: reminder.product_name,
      expiry_date: reminder.expiry_date,
      reminder_id: reminder.id,
      requireInteraction: Boolean(
        reminder.expiry_date && compareDateKeys(reminder.expiry_date, reminder.local_date) <= 0
      ),
    };

    db.prepare(
      `INSERT INTO notification_jobs (
        id, session_id, notification_id, source_reminder_id, channel, status,
        idempotency_key, scheduled_for, attempts, max_attempts, next_retry_at,
        locked_at, locked_by, payload_json, last_error, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'push', 'pending', ?, ?, 0, 3, NULL, NULL, NULL, ?, NULL, ?, ?)`
    ).run(
      jobId,
      reminder.session_id,
      reminder.id,
      reminder.id,
      idempotencyKey,
      reminder.scheduled_at_utc,
      JSON.stringify(payload),
      now,
      now
    );

    this.recordAttempt({
      jobId,
      reminderId: reminder.id,
      sessionId: reminder.session_id,
      stage: 'job_created',
      attemptNumber: 0,
      idempotencyKey: `created:${jobId}`,
      metadata: { scheduled_for: reminder.scheduled_at_utc },
    });

    return jobId;
  }

  cancelReminderPushJobs(
    sessionId: string,
    reminderId?: string,
    productId?: number,
    reason = 'cancelled'
  ): number {
    const db = sqliteClient.getDb();
    const now = new Date().toISOString();
    let res;
    if (reminderId) {
      res = db
        .prepare(
          `UPDATE notification_jobs
           SET status = 'cancelled', last_error = ?, locked_by = NULL, locked_at = NULL, updated_at = ?
           WHERE session_id = ? AND source_reminder_id = ? AND channel = 'push'
             AND status IN ('pending', 'retrying', 'processing')`
        )
        .run(reason, now, sessionId, reminderId);
    } else if (productId !== undefined) {
      res = db
        .prepare(
          `UPDATE notification_jobs
           SET status = 'cancelled', last_error = ?, locked_by = NULL, locked_at = NULL, updated_at = ?
           WHERE session_id = ? AND channel = 'push'
             AND status IN ('pending', 'retrying', 'processing')
             AND source_reminder_id IN (
               SELECT id FROM expiry_reminders WHERE session_id = ? AND product_id = ?
             )`
        )
        .run(reason, now, sessionId, sessionId, Number(productId));
    } else {
      return 0;
    }
    return Number(res.changes || 0);
  }

  enqueueCustomJob(input: {
    sessionId: string;
    category: NotificationCategory;
    title: string;
    body: string;
    url?: string;
    tag?: string;
    idempotencyKey: string;
    scheduledFor?: string;
    reminderId?: string | null;
    productId?: number | null;
    productName?: string | null;
  }): { jobId: string; created: boolean } {
    const db = sqliteClient.getDb();
    const existing = db
      .prepare('SELECT id FROM notification_jobs WHERE idempotency_key = ?')
      .get(input.idempotencyKey) as { id?: string } | undefined;
    if (existing?.id) return { jobId: existing.id, created: false };

    const jobId = makeId('pjob');
    const now = new Date().toISOString();
    const scheduledFor = input.scheduledFor || now;
    const payload = {
      category: input.category,
      title: String(input.title || 'Kitchen Mate').slice(0, 120),
      body: String(input.body || '').slice(0, 260),
      url: safeRelativeUrl(input.url || '/kitchen'),
      tag: String(input.tag || `km-${jobId}`).slice(0, 64),
      reminder_id: input.reminderId || null,
      product_id: input.productId || null,
      product_name: input.productName || null,
    };

    db.prepare(
      `INSERT INTO notification_jobs (
        id, session_id, notification_id, source_reminder_id, channel, status,
        idempotency_key, scheduled_for, attempts, max_attempts, next_retry_at,
        locked_at, locked_by, payload_json, last_error, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'push', 'pending', ?, ?, 0, 3, NULL, NULL, NULL, ?, NULL, ?, ?)`
    ).run(
      jobId,
      input.sessionId,
      input.reminderId || jobId,
      input.reminderId || null,
      input.idempotencyKey,
      scheduledFor,
      JSON.stringify(payload),
      now,
      now
    );

    this.recordAttempt({
      jobId,
      reminderId: input.reminderId || null,
      sessionId: input.sessionId,
      stage: 'job_created',
      attemptNumber: 0,
      idempotencyKey: `created:${jobId}`,
      metadata: { scheduled_for: scheduledFor, category: input.category },
    });
    return { jobId, created: true };
  }

  // ------------------------------------------------------------------
  // Delivery Execution Engine (Atomic Claim, Retries, Expired Cleanup)
  // ------------------------------------------------------------------
  private countAcceptedToday(sessionId: string, timeZone: string, nowDate: Date): number {
    const db = sqliteClient.getDb();
    const todayKey = getLocalDateKey(nowDate, timeZone);
    const startUtc = localDateTimeToUtcIso(todayKey, '00:00', timeZone);
    const endUtc = localDateTimeToUtcIso(addDaysToDateKey(todayKey, 1), '00:00', timeZone);
    const row = db
      .prepare(
        `SELECT COUNT(DISTINCT job_id) AS cnt FROM notification_delivery_attempts
         WHERE session_id = ? AND stage = 'provider_accepted'
           AND created_at >= ? AND created_at < ?`
      )
      .get(sessionId, startUtc, endUtc) as { cnt?: number } | undefined;
    return Number(row?.cnt || 0);
  }

  private async sendOne(req: PushSendRequest): Promise<PushSendResponse> {
    if (this.testSender) {
      return this.testSender(req);
    }
    this.ensureVapidConfigured();
    const result = await webpush.sendNotification(
      {
        endpoint: req.endpoint,
        keys: req.keys,
      },
      req.payload,
      {
        TTL: req.ttlSeconds ?? 3600,
        urgency: req.urgency ?? 'high',
        topic: req.topic,
        timeout: 10_000,
      }
    );
    return {
      statusCode: Number(result?.statusCode || 201),
      headers: result?.headers as Record<string, string> | undefined,
    };
  }

  async dispatchDueJobs(opts?: {
    sessionId?: string;
    now?: Date;
    limit?: number;
    workerId?: string;
    bypassQuietHours?: boolean;
    jobId?: string;
  }): Promise<{
    claimed: number;
    accepted: number;
    retrying: number;
    failed: number;
    expired_cleaned: number;
    deferred: number;
    skipped: number;
  }> {
    const summary = {
      claimed: 0,
      accepted: 0,
      retrying: 0,
      failed: 0,
      expired_cleaned: 0,
      deferred: 0,
      skipped: 0,
    };

    if (!this.isConfigured()) {
      return summary;
    }

    const db = sqliteClient.getDb();
    const nowDate = opts?.now || new Date();
    const nowIso = nowDate.toISOString();
    const staleBeforeIso = new Date(nowDate.getTime() - LOCK_TTL_MS).toISOString();
    const workerId = opts?.workerId || this.workerId;
    const limit = Math.max(1, Math.min(100, Number(opts?.limit || 30)));

    // 1. Recover stale processing locks (e.g., crashed serverless invocation)
    db.prepare(
      `UPDATE notification_jobs
       SET status = 'retrying', locked_by = NULL, locked_at = NULL, updated_at = ?
       WHERE channel = 'push' AND status = 'processing' AND locked_at IS NOT NULL AND locked_at <= ?`
    ).run(nowIso, staleBeforeIso);

    // 2. Select due candidate jobs
    const clauses: string[] = [
      `channel = 'push'`,
      `status IN ('pending', 'retrying')`,
      `((status = 'pending' AND scheduled_for <= ?) OR (status = 'retrying' AND (next_retry_at IS NULL OR next_retry_at <= ?)))`,
    ];
    const params: any[] = [nowIso, nowIso];
    if (opts?.sessionId) {
      clauses.push('session_id = ?');
      params.push(opts.sessionId);
    }
    if (opts?.jobId) {
      clauses.push('id = ?');
      params.push(opts.jobId);
    }
    params.push(limit);

    const candidates = db
      .prepare(
        `SELECT * FROM notification_jobs
         WHERE ${clauses.join(' AND ')}
         ORDER BY scheduled_for ASC
         LIMIT ?`
      )
      .all(...params) as any[];

    for (const row of candidates) {
      const claimRes = db
        .prepare(
          `UPDATE notification_jobs
           SET status = 'processing', locked_by = ?, locked_at = ?, updated_at = ?
           WHERE id = ? AND status IN ('pending', 'retrying')`
        )
        .run(workerId, nowIso, nowIso, row.id);
      if (Number(claimRes.changes || 0) !== 1) continue;
      summary.claimed += 1;

      const jobId = String(row.id);
      const sessionId = String(row.session_id);
      const reminderId = row.source_reminder_id ? String(row.source_reminder_id) : null;
      const attemptNum = Number(row.attempts || 0) + 1;
      const maxAttempts = Math.max(1, Number(row.max_attempts || 3));
      let payloadObj: Record<string, any> = {};
      try {
        payloadObj = JSON.parse(String(row.payload_json || '{}'));
      } catch {
        payloadObj = {};
      }
      const category = (payloadObj.category || 'reminders') as NotificationCategory;

      // Cross-check source reminder state (never fire cancelled/completed/disabled reminders)
      if (reminderId) {
        const remRow = db
          .prepare('SELECT enabled, status, expiry_date FROM expiry_reminders WHERE id = ? AND session_id = ?')
          .get(reminderId, sessionId) as any;
        if (!remRow || Number(remRow.enabled) !== 1 || ['cancelled', 'completed'].includes(remRow.status)) {
          db.prepare(
            `UPDATE notification_jobs
             SET status = 'cancelled', last_error = 'source_reminder_inactive', locked_by = NULL, locked_at = NULL, updated_at = ?
             WHERE id = ?`
          ).run(nowIso, jobId);
          this.recordAttempt({
            jobId,
            reminderId,
            sessionId,
            stage: 'cancelled',
            attemptNumber: attemptNum,
            errorMessage: 'Source reminder was cancelled, disabled, or completed.',
            idempotencyKey: `cancel:${jobId}:${attemptNum}`,
          });
          summary.skipped += 1;
          continue;
        }
      }

      const prefs = this.getPreferences(sessionId);
      if (!prefs.push_enabled || prefs.categories[category] === false) {
        db.prepare(
          `UPDATE notification_jobs
           SET status = 'suppressed', last_error = 'push_or_category_disabled', locked_by = NULL, locked_at = NULL, updated_at = ?
           WHERE id = ?`
        ).run(nowIso, jobId);
        this.recordAttempt({
          jobId,
          reminderId,
          sessionId,
          stage: 'skipped_disabled',
          attemptNumber: attemptNum,
          errorMessage: !prefs.push_enabled
            ? 'Web Push disabled in user preferences.'
            : `Category "${category}" disabled in user preferences.`,
          idempotencyKey: `disabled:${jobId}:${attemptNum}`,
        });
        summary.skipped += 1;
        continue;
      }

      // Quiet hours check (bypass for explicit test push or already-expired products)
      const nowLocal = utcIsoToLocalParts(nowIso, prefs.preferred_timezone);
      const isAlreadyExpired =
        Boolean(payloadObj.expiry_date) &&
        compareDateKeys(String(payloadObj.expiry_date), nowLocal.localDate) <= 0;
      if (
        !opts?.bypassQuietHours &&
        prefs.quiet_hours_enabled &&
        !isAlreadyExpired &&
        isTimeWithinQuietHours(nowLocal.localTime, prefs.quiet_hours_start, prefs.quiet_hours_end)
      ) {
        const deferredUtc = computeQuietHoursEndUtcIso(
          nowIso,
          prefs.quiet_hours_start,
          prefs.quiet_hours_end,
          prefs.preferred_timezone
        );
        db.prepare(
          `UPDATE notification_jobs
           SET status = 'pending', scheduled_for = ?, last_error = 'deferred_quiet_hours',
               locked_by = NULL, locked_at = NULL, updated_at = ?
           WHERE id = ?`
        ).run(deferredUtc, nowIso, jobId);
        this.recordAttempt({
          jobId,
          reminderId,
          sessionId,
          stage: 'deferred_quiet_hours',
          attemptNumber: attemptNum,
          errorMessage: `Deferred until ${deferredUtc}`,
          idempotencyKey: `qh:${jobId}:${nowLocal.localDate}`,
        });
        summary.deferred += 1;
        continue;
      }

      // Daily limit check (bypass for explicit user-triggered test push)
      if (!opts?.bypassQuietHours) {
        const sentToday = this.countAcceptedToday(sessionId, prefs.preferred_timezone, nowDate);
        if (sentToday >= prefs.daily_push_limit) {
          const tomorrow = addDaysToDateKey(nowLocal.localDate, 1);
          const nextUtc = localDateTimeToUtcIso(
            tomorrow,
            prefs.default_reminder_time,
            prefs.preferred_timezone
          );
          db.prepare(
            `UPDATE notification_jobs
             SET status = 'pending', scheduled_for = ?, last_error = 'skipped_daily_limit',
                 locked_by = NULL, locked_at = NULL, updated_at = ?
             WHERE id = ?`
          ).run(nextUtc, nowIso, jobId);
          this.recordAttempt({
            jobId,
            reminderId,
            sessionId,
            stage: 'skipped_limit',
            attemptNumber: attemptNum,
            errorMessage: `Daily push limit (${prefs.daily_push_limit}) reached.`,
            idempotencyKey: `limit:${jobId}:${nowLocal.localDate}`,
          });
          summary.deferred += 1;
          continue;
        }
      }

      // Fetch active, non-expired subscriptions for this user/session
      const subs = db
        .prepare(
          `SELECT * FROM push_subscriptions
           WHERE session_id = ? AND is_active = 1
             AND (expires_at IS NULL OR expires_at > ?)
           ORDER BY updated_at DESC`
        )
        .all(sessionId, nowIso) as any[];

      if (subs.length === 0) {
        db.prepare(
          `UPDATE notification_jobs
           SET status = 'suppressed', last_error = 'no_active_subscriptions',
               locked_by = NULL, locked_at = NULL, updated_at = ?
           WHERE id = ?`
        ).run(nowIso, jobId);
        this.recordAttempt({
          jobId,
          reminderId,
          sessionId,
          stage: 'skipped_disabled',
          attemptNumber: attemptNum,
          errorMessage: 'No active push subscriptions registered for this user.',
          idempotencyKey: `nosub:${jobId}:${attemptNum}`,
        });
        summary.skipped += 1;
        continue;
      }

      let anyAccepted = false;
      let anyTransientError = false;
      let lastErrorText = '';

      for (const sub of subs) {
        const subId = String(sub.id);
        const endpoint = String(sub.endpoint);
        const providerHost = getProviderHost(endpoint);
        const ackToken = signPushAckToken(jobId, subId, sessionId);
        const pushPayload = JSON.stringify({
          title: String(payloadObj.title || 'Kitchen Mate'),
          body: String(payloadObj.body || ''),
          icon: '/static/img/icon-192.png',
          badge: '/static/img/icon-192.png',
          tag: String(payloadObj.tag || `km-${jobId}`),
          requireInteraction: Boolean(payloadObj.requireInteraction),
          data: {
            url: safeRelativeUrl(payloadObj.url || '/use-first'),
            job_id: jobId,
            subscription_id: subId,
            reminder_id: reminderId,
            product_id: payloadObj.product_id || null,
            ack_token: ackToken,
            category,
          },
        });

        // Skip duplicate provider send to same (job, subscription) if already accepted
        const prevAccepted = db
          .prepare(
            `SELECT id FROM notification_delivery_attempts
             WHERE idempotency_key = ?`
          )
          .get(`accept:${jobId}:${subId}`);
        if (prevAccepted) {
          anyAccepted = true;
          continue;
        }

        try {
          const resp = await this.sendOne({
            endpoint,
            keys: { p256dh: String(sub.p256dh), auth: String(sub.auth) },
            payload: pushPayload,
            ttlSeconds: 3600,
            urgency: category === 'expiry' || category === 'reminders' ? 'high' : 'normal',
          });
          const status = Number(resp?.statusCode || 201);
          if (status >= 200 && status < 300) {
            anyAccepted = true;
            db.prepare(
              `UPDATE push_subscriptions
               SET fail_count = 0, last_error = NULL, last_used_at = ?, last_success_at = ?, updated_at = ?
               WHERE id = ?`
            ).run(nowIso, nowIso, nowIso, subId);
            this.recordAttempt({
              jobId,
              reminderId,
              subscriptionId: subId,
              sessionId,
              stage: 'provider_accepted',
              attemptNumber: attemptNum,
              httpStatus: status,
              providerHost,
              idempotencyKey: `accept:${jobId}:${subId}`,
            });
          } else {
            throw Object.assign(new Error(`Push provider HTTP ${status}`), { statusCode: status });
          }
        } catch (err: any) {
          const status = Number(err?.statusCode || 0) || null;
          const msg = String(err?.message || 'Push send failed').slice(0, 240);
          lastErrorText = msg;

          if (status === 404 || status === 410) {
            // Subscription expired / unsubscribed at push service -> deactivate immediately
            db.prepare(
              `UPDATE push_subscriptions
               SET is_active = 0, deactivated_reason = ?, fail_count = fail_count + 1,
                   last_error = ?, last_used_at = ?, updated_at = ?
               WHERE id = ?`
            ).run(`http_${status}_expired`, msg, nowIso, nowIso, subId);
            this.recordAttempt({
              jobId,
              reminderId,
              subscriptionId: subId,
              sessionId,
              stage: 'expired_subscription',
              attemptNumber: attemptNum,
              httpStatus: status,
              providerHost,
              errorCode: `HTTP_${status}`,
              errorMessage: msg,
              idempotencyKey: `expired:${jobId}:${subId}:${attemptNum}`,
            });
            summary.expired_cleaned += 1;
          } else if (status === 429 || (status !== null && status >= 500) || status === null) {
            // Transient network / throttling / push service 5xx -> retry with backoff
            anyTransientError = true;
            db.prepare(
              `UPDATE push_subscriptions
               SET fail_count = fail_count + 1, last_error = ?, last_used_at = ?, updated_at = ?
               WHERE id = ?`
            ).run(msg, nowIso, nowIso, subId);
            this.recordAttempt({
              jobId,
              reminderId,
              subscriptionId: subId,
              sessionId,
              stage: attemptNum < maxAttempts ? 'retrying' : 'failed',
              attemptNumber: attemptNum,
              httpStatus: status,
              providerHost,
              errorCode: status ? `HTTP_${status}` : 'NETWORK_ERROR',
              errorMessage: msg,
              idempotencyKey: `err:${jobId}:${subId}:${attemptNum}`,
            });
          } else {
            // Permanent client/VAPID error (e.g., 400, 401, 403) -> do not loop endlessly
            db.prepare(
              `UPDATE push_subscriptions
               SET fail_count = fail_count + 1, last_error = ?, last_used_at = ?, updated_at = ?
               WHERE id = ?`
            ).run(msg, nowIso, nowIso, subId);
            this.recordAttempt({
              jobId,
              reminderId,
              subscriptionId: subId,
              sessionId,
              stage: 'failed',
              attemptNumber: attemptNum,
              httpStatus: status,
              providerHost,
              errorCode: `HTTP_${status}`,
              errorMessage: msg,
              idempotencyKey: `perm:${jobId}:${subId}:${attemptNum}`,
            });
          }
        }
      }

      if (anyAccepted) {
        db.prepare(
          `UPDATE notification_jobs
           SET status = 'sent', attempts = ?, next_retry_at = NULL, last_error = NULL,
               locked_by = NULL, locked_at = NULL, updated_at = ?
           WHERE id = ?`
        ).run(attemptNum, nowIso, jobId);
        summary.accepted += 1;
      } else if (anyTransientError && attemptNum < maxAttempts) {
        const delayMs = BACKOFF_MS[Math.min(attemptNum - 1, BACKOFF_MS.length - 1)];
        const nextRetryIso = new Date(nowDate.getTime() + delayMs).toISOString();
        db.prepare(
          `UPDATE notification_jobs
           SET status = 'retrying', attempts = ?, next_retry_at = ?, last_error = ?,
               locked_by = NULL, locked_at = NULL, updated_at = ?
           WHERE id = ?`
        ).run(attemptNum, nextRetryIso, lastErrorText || 'Transient push failure', nowIso, jobId);
        summary.retrying += 1;
      } else {
        db.prepare(
          `UPDATE notification_jobs
           SET status = 'failed', attempts = ?, next_retry_at = NULL, last_error = ?,
               locked_by = NULL, locked_at = NULL, updated_at = ?
           WHERE id = ?`
        ).run(attemptNum, lastErrorText || 'Push delivery failed', nowIso, jobId);
        summary.failed += 1;
      }
    }

    return summary;
  }

  async sendTestPush(sessionId: string): Promise<{
    ok: boolean;
    error?: string;
    jobId?: string;
    summary?: Awaited<ReturnType<WebPushService['dispatchDueJobs']>>;
  }> {
    if (!this.isConfigured()) {
      return {
        ok: false,
        error: 'VAPID keys are not configured on the server. Generate keys with `npx web-push generate-vapid-keys`.',
      };
    }
    const activeSubs = this.listSubscriptions(sessionId, false);
    if (activeSubs.length === 0) {
      return {
        ok: false,
        error: 'No active push subscription found on this device. Enable Web Push first.',
      };
    }

    const { jobId } = this.enqueueCustomJob({
      sessionId,
      category: 'reminders',
      title: 'Kitchen Mate Test Push',
      body: 'Closed-tab Web Push delivery accepted by your browser push service.',
      url: '/settings',
      tag: `km-push-test-${Date.now()}`,
      idempotencyKey: `test:${sessionId}:${Date.now()}:${crypto.randomBytes(3).toString('hex')}`,
    });

    const summary = await this.dispatchDueJobs({
      sessionId,
      jobId,
      bypassQuietHours: true,
      limit: 5,
    });
    return {
      ok: summary.accepted > 0,
      jobId,
      summary,
      error: summary.accepted > 0 ? undefined : 'Push provider did not accept the test notification.',
    };
  }

  start(intervalMs = 30_000): void {
    if (process.env.KM_NO_LISTEN === '1' || process.env.VERCEL) return;
    if (this.timer) return;
    this.timer = setInterval(() => {
      if (this.isSweeping || !this.isConfigured()) return;
      this.isSweeping = true;
      void this.dispatchDueJobs({ limit: 30 })
        .catch((err: any) => console.error('[WebPushService] sweep error:', err?.message || err))
        .finally(() => {
          this.isSweeping = false;
        });
    }, intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}

export const webPushService = new WebPushService();
