import crypto from 'crypto';
import * as webpush from 'web-push';
import { sqliteClient } from '../db/sqliteClient.js';
import { sanitizeUntrustedInput } from '../security/promptGuard.js';
import {
  DeliveryAttemptResult,
  NotificationRecord,
  PushSubscriptionRecord,
  SafePushSubscriptionView,
} from './types.js';

export type WebPushSendHook = (
  sub: webpush.PushSubscription,
  payload: string,
  options?: webpush.RequestOptions
) => Promise<{ statusCode?: number; headers?: Record<string, any> }>;

function maskEndpoint(endpoint: string): string {
  try {
    const u = new URL(endpoint);
    const tail = u.pathname.slice(-10);
    return `${u.origin}/...${tail}`;
  } catch {
    return 'push-endpoint';
  }
}

function mapSubRow(row: Record<string, any>): PushSubscriptionRecord {
  return {
    id: String(row.id),
    session_id: String(row.session_id),
    owner_uid: row.owner_uid ? String(row.owner_uid) : null,
    endpoint: String(row.endpoint),
    p256dh: String(row.p256dh),
    auth: String(row.auth),
    user_agent: row.user_agent ? String(row.user_agent) : null,
    device_label: row.device_label ? String(row.device_label) : null,
    is_active: Boolean(row.is_active),
    fail_count: Number(row.fail_count || 0),
    last_error: row.last_error ? String(row.last_error) : null,
    last_used_at: row.last_used_at ? String(row.last_used_at) : null,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

class NotificationPushService {
  private testSendHook: WebPushSendHook | null = null;
  private vapidConfiguredForKeys = '';

  getVapidConfig(): {
    configured: boolean;
    publicKey: string | null;
    subject: string;
    reason?: string;
  } {
    const publicKey = (process.env.VAPID_PUBLIC_KEY || '').trim();
    const privateKey = (process.env.VAPID_PRIVATE_KEY || '').trim();
    const subject = (process.env.VAPID_SUBJECT || 'mailto:notifications@kitchenmate.app').trim();

    if (!publicKey || !privateKey) {
      return {
        configured: false,
        publicKey: null,
        subject,
        reason: 'VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY are not configured on the server.',
      };
    }

    const sig = `${subject}|${publicKey}|${privateKey}`;
    if (this.vapidConfiguredForKeys !== sig) {
      try {
        webpush.setVapidDetails(subject, publicKey, privateKey);
        this.vapidConfiguredForKeys = sig;
      } catch (err: any) {
        return {
          configured: false,
          publicKey: null,
          subject,
          reason: err?.message || 'Invalid VAPID key configuration.',
        };
      }
    }

    return { configured: true, publicKey, subject };
  }

  /**
   * Allows automated tests under KM_NO_LISTEN=1 to intercept Web Push network calls deterministically.
   */
  setTestSendHook(hook: WebPushSendHook | null) {
    if (process.env.KM_NO_LISTEN !== '1') {
      throw new Error('Push send test hook is strictly limited to KM_NO_LISTEN=1 tests');
    }
    this.testSendHook = hook;
  }

  validateSubscriptionInput(raw: any): {
    endpoint: string;
    p256dh: string;
    auth: string;
    deviceLabel: string;
  } {
    if (!raw || typeof raw !== 'object') {
      throw new Error('Push subscription payload is required.');
    }
    const endpoint = String(raw.endpoint || '').trim();
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(endpoint);
    } catch {
      throw new Error('Invalid push subscription endpoint URL.');
    }

    const isHttps = parsedUrl.protocol === 'https:';
    const isTestLocalhost =
      process.env.KM_NO_LISTEN === '1' &&
      parsedUrl.protocol === 'http:' &&
      ['localhost', '127.0.0.1'].includes(parsedUrl.hostname);
    if ((!isHttps && !isTestLocalhost) || endpoint.length > 1024) {
      throw new Error('Push subscription endpoint must use HTTPS.');
    }

    const keys = raw.keys && typeof raw.keys === 'object' ? raw.keys : {};
    const p256dh = String(keys.p256dh || raw.p256dh || '').trim();
    const auth = String(keys.auth || raw.auth || '').trim();
    if (!p256dh || p256dh.length < 16 || p256dh.length > 512) {
      throw new Error('Missing or invalid push subscription p256dh key.');
    }
    if (!auth || auth.length < 8 || auth.length > 256) {
      throw new Error('Missing or invalid push subscription auth secret.');
    }

    const deviceLabel =
      sanitizeUntrustedInput(raw.device_label || raw.deviceLabel || 'Browser Device', 80) ||
      'Browser Device';

    return { endpoint, p256dh, auth, deviceLabel };
  }

  saveSubscription(params: {
    sessionId: string;
    ownerUid?: string | null;
    subscription: any;
    userAgent?: string | null;
  }): SafePushSubscriptionView {
    const clean = this.validateSubscriptionInput(params.subscription);
    const db = sqliteClient.getDb();
    const now = new Date().toISOString();
    const ua = params.userAgent ? sanitizeUntrustedInput(params.userAgent, 220) : null;
    const ownerUid =
      params.ownerUid || (params.sessionId.startsWith('user_') ? params.sessionId.slice(5) : null);

    // Ensure an endpoint is never silently hijacked across users:
    // keep per-(session_id, endpoint) unique, and check if another session already holds this exact endpoint.
    const existingOther = db
      .prepare('SELECT id, session_id FROM push_subscriptions WHERE endpoint = ? AND session_id != ?')
      .get(clean.endpoint, params.sessionId) as { id: string; session_id: string } | undefined;
    if (existingOther) {
      // Deactivate stale association only if endpoint re-registered by current authenticated device
      db.prepare('DELETE FROM push_subscriptions WHERE id = ?').run(existingOther.id);
    }

    const existingSame = db
      .prepare('SELECT id FROM push_subscriptions WHERE session_id = ? AND endpoint = ?')
      .get(params.sessionId, clean.endpoint) as { id: string } | undefined;

    const subId = existingSame?.id || `psub_${crypto.randomBytes(10).toString('hex')}`;
    db.prepare(
      `INSERT INTO push_subscriptions (
        id, session_id, owner_uid, endpoint, p256dh, auth, user_agent, device_label,
        is_active, fail_count, last_error, last_used_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 0, NULL, NULL, ?, ?)
      ON CONFLICT(session_id, endpoint) DO UPDATE SET
        owner_uid = excluded.owner_uid,
        p256dh = excluded.p256dh,
        auth = excluded.auth,
        user_agent = excluded.user_agent,
        device_label = excluded.device_label,
        is_active = 1,
        fail_count = 0,
        last_error = NULL,
        updated_at = excluded.updated_at`
    ).run(
      subId,
      params.sessionId,
      ownerUid,
      clean.endpoint,
      clean.p256dh,
      clean.auth,
      ua,
      clean.deviceLabel,
      now,
      now
    );

    const saved = db
      .prepare('SELECT * FROM push_subscriptions WHERE id = ? AND session_id = ?')
      .get(subId, params.sessionId) as Record<string, any>;
    return this.toSafeView(mapSubRow(saved));
  }

  listSubscriptions(sessionId: string): SafePushSubscriptionView[] {
    const db = sqliteClient.getDb();
    const rows = db
      .prepare(
        'SELECT * FROM push_subscriptions WHERE session_id = ? AND is_active = 1 ORDER BY updated_at DESC'
      )
      .all(sessionId) as Array<Record<string, any>>;
    return rows.map((r) => this.toSafeView(mapSubRow(r)));
  }

  hasActiveSubscriptions(sessionId: string): boolean {
    const db = sqliteClient.getDb();
    const row = db
      .prepare(
        'SELECT id FROM push_subscriptions WHERE session_id = ? AND is_active = 1 LIMIT 1'
      )
      .get(sessionId) as { id: string } | undefined;
    return Boolean(row);
  }

  removeSubscription(params: {
    sessionId: string;
    id?: string | null;
    endpoint?: string | null;
  }): boolean {
    const db = sqliteClient.getDb();
    if (params.id) {
      const res = db
        .prepare('DELETE FROM push_subscriptions WHERE id = ? AND session_id = ?')
        .run(String(params.id), params.sessionId);
      return Number(res.changes || 0) > 0;
    }
    if (params.endpoint) {
      const res = db
        .prepare('DELETE FROM push_subscriptions WHERE endpoint = ? AND session_id = ?')
        .run(String(params.endpoint).trim(), params.sessionId);
      return Number(res.changes || 0) > 0;
    }
    return false;
  }

  private toSafeView(sub: PushSubscriptionRecord): SafePushSubscriptionView {
    return {
      id: sub.id,
      endpoint_preview: maskEndpoint(sub.endpoint),
      device_label: sub.device_label || 'Browser Device',
      user_agent: sub.user_agent,
      is_active: sub.is_active,
      fail_count: sub.fail_count,
      last_error: sub.last_error,
      last_used_at: sub.last_used_at,
      created_at: sub.created_at,
    };
  }

  buildSafePushPayload(notification: NotificationRecord): string {
    // Strictly redact/omit any tokens, secrets, or sensitive raw user info
    const safeUrl =
      notification.action_url && notification.action_url.startsWith('/')
        ? notification.action_url
        : '/notifications';
    return JSON.stringify({
      notificationId: notification.id,
      title: notification.title.slice(0, 100),
      body: notification.message.slice(0, 220),
      category: notification.category,
      priority: notification.priority,
      url: safeUrl,
      tag: notification.dedupe_key || notification.group_key || notification.id,
      timestamp: Date.now(),
    });
  }

  async sendToSessionDevices(notification: NotificationRecord): Promise<DeliveryAttemptResult> {
    const db = sqliteClient.getDb();
    const subs = db
      .prepare('SELECT * FROM push_subscriptions WHERE session_id = ? AND is_active = 1')
      .all(notification.session_id) as Array<Record<string, any>>;

    if (subs.length === 0) {
      return {
        ok: false,
        status: 'suppressed',
        provider: 'web-push',
        retryable: false,
        errorCode: 'NO_ACTIVE_SUBSCRIPTIONS',
        errorMessage: 'No active push subscriptions registered for this session.',
      };
    }

    const vapid = this.getVapidConfig();
    if (!vapid.configured && !this.testSendHook) {
      return {
        ok: false,
        status: 'skipped_unconfigured',
        provider: 'web-push',
        retryable: false,
        errorCode: 'VAPID_UNCONFIGURED',
        errorMessage: vapid.reason || 'VAPID keys are not configured.',
      };
    }

    const payloadJson = this.buildSafePushPayload(notification);
    const now = new Date().toISOString();
    let sentCount = 0;
    let transientErrors = 0;
    let lastErrorCode: string | null = null;
    let lastErrorMsg: string | null = null;
    const deliveredTargets: string[] = [];

    for (const rawSub of subs) {
      const sub = mapSubRow(rawSub);
      const pushSub: webpush.PushSubscription = {
        endpoint: sub.endpoint,
        keys: {
          p256dh: sub.p256dh,
          auth: sub.auth,
        },
      };

      try {
        if (this.testSendHook) {
          await this.testSendHook(pushSub, payloadJson, { TTL: 3600 });
        } else {
          await webpush.sendNotification(pushSub, payloadJson, {
            TTL: notification.priority === 'critical' ? 86400 : 3600,
            urgency:
              notification.priority === 'critical' || notification.priority === 'high'
                ? 'high'
                : 'normal',
          });
        }
        sentCount += 1;
        deliveredTargets.push(maskEndpoint(sub.endpoint));
        db.prepare(
          'UPDATE push_subscriptions SET last_used_at = ?, fail_count = 0, last_error = NULL, updated_at = ? WHERE id = ?'
        ).run(now, now, sub.id);
      } catch (err: any) {
        const statusCode = Number(err?.statusCode || err?.status || 0);
        const msg = sanitizeUntrustedInput(err?.message || 'Push delivery error', 200);
        lastErrorCode = statusCode ? `HTTP_${statusCode}` : 'PUSH_SEND_ERROR';
        lastErrorMsg = msg;

        // 404 or 410 = expired/unsubscribed subscription -> remove/deactivate immediately
        if (statusCode === 404 || statusCode === 410) {
          db.prepare('DELETE FROM push_subscriptions WHERE id = ? AND session_id = ?').run(
            sub.id,
            sub.session_id
          );
        } else {
          transientErrors += 1;
          const nextFails = sub.fail_count + 1;
          const keepActive = nextFails < 5 ? 1 : 0;
          db.prepare(
            'UPDATE push_subscriptions SET fail_count = ?, is_active = ?, last_error = ?, updated_at = ? WHERE id = ?'
          ).run(nextFails, keepActive, msg, now, sub.id);
        }
      }
    }

    if (sentCount > 0) {
      return {
        ok: true,
        status: 'sent',
        provider: 'web-push',
        recipient: deliveredTargets.join(', '),
        retryable: false,
      };
    }

    return {
      ok: false,
      status: transientErrors > 0 ? 'retrying' : 'failed',
      provider: 'web-push',
      recipient: maskEndpoint(String(subs[0]?.endpoint || '')),
      retryable: transientErrors > 0,
      errorCode: lastErrorCode || 'PUSH_FAILED',
      errorMessage: lastErrorMsg || 'All push subscription deliveries failed.',
    };
  }
}

export const notificationPushService = new NotificationPushService();
