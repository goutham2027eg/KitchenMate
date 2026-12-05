import crypto from 'crypto';
import { sqliteClient } from '../db/sqliteClient.js';
import { eventManager } from '../eventManager.js';
import { notificationEmailService } from './NotificationEmailService.js';
import { notificationHistoryService } from './NotificationHistoryService.js';
import { notificationPreferenceService } from './NotificationPreferenceService.js';
import { notificationPushService } from './NotificationPushService.js';
import { notificationQueue } from './NotificationQueue.js';
import { notificationRuleEngine } from './NotificationRuleEngine.js';
import {
  DeliveryAttemptResult,
  NotificationJobRecord,
  NotificationRecord,
} from './types.js';

class NotificationDeliveryService {
  recordAttempt(params: {
    job: NotificationJobRecord;
    result: DeliveryAttemptResult;
    attemptNumber: number;
  }) {
    const db = sqliteClient.getDb();
    const id = `ndlv_${crypto.randomBytes(12).toString('hex')}`;
    const now = new Date().toISOString();

    db.prepare(
      `INSERT INTO notification_deliveries (
        id, job_id, notification_id, session_id, channel, recipient_or_endpoint,
        provider, status, provider_message_id, error_code, error_message,
        attempt_number, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      params.job.id,
      params.job.notification_id,
      params.job.session_id,
      params.job.channel,
      params.result.recipient ?? null,
      params.result.provider ?? null,
      params.result.status,
      params.result.providerMessageId ?? null,
      params.result.errorCode ?? null,
      params.result.errorMessage ?? null,
      params.attemptNumber,
      now
    );
  }

  async deliverJob(job: NotificationJobRecord, now: Date = new Date()): Promise<DeliveryAttemptResult> {
    const notification = notificationHistoryService.getById(job.session_id, job.notification_id);
    if (!notification) {
      const res: DeliveryAttemptResult = {
        ok: false,
        status: 'suppressed',
        provider: 'system',
        retryable: false,
        errorCode: 'NOTIFICATION_DELETED',
        errorMessage: 'Notification was deleted before delivery.',
      };
      notificationQueue.markSuppressed(job.id, res.errorMessage || 'Deleted');
      this.recordAttempt({ job, result: res, attemptNumber: job.attempts + 1 });
      return res;
    }

    // Re-check source condition before dispatch (prevents stale alerts after user consumes/deletes item)
    if (
      !notificationRuleEngine.isConditionStillValid(
        notification.session_id,
        notification.source_entity_type,
        notification.source_entity_id
      )
    ) {
      const res: DeliveryAttemptResult = {
        ok: false,
        status: 'suppressed',
        provider: 'system',
        retryable: false,
        errorCode: 'CONDITION_RESOLVED',
        errorMessage: 'Underlying kitchen item was already consumed, discarded, or resolved.',
      };
      notificationQueue.markSuppressed(job.id, res.errorMessage || 'Resolved');
      this.recordAttempt({ job, result: res, attemptNumber: job.attempts + 1 });
      return res;
    }

    const attemptNumber = job.attempts + 1;
    let result: DeliveryAttemptResult;

    if (job.channel === 'in_app') {
      const unreadCount = notificationHistoryService.getUnreadCount(notification.session_id);
      eventManager.broadcastToSession(notification.session_id, 'notification.new', {
        id: notification.id,
        category: notification.category,
        event_type: notification.event_type,
        priority: notification.priority,
        title: notification.title,
        message: notification.message,
        type:
          notification.priority === 'critical'
            ? 'danger'
            : notification.priority === 'high'
            ? 'warning'
            : 'info',
        action_label: notification.action_label,
        action_url: notification.action_url,
        created_at: notification.created_at,
        unread_count: unreadCount,
      });
      eventManager.broadcastToSession(notification.session_id, 'notification.unread_count', {
        unread_count: unreadCount,
      });
      result = {
        ok: true,
        status: 'sent',
        provider: 'sse',
        recipient: notification.session_id,
        retryable: false,
      };
    } else if (job.channel === 'push') {
      result = await notificationPushService.sendToSessionDevices(notification);
    } else {
      // Email channel: check if multiple digest jobs can be bundled for this session
      const prefs = notificationPreferenceService.ensurePreferences(notification.session_id);
      let digestItems: NotificationRecord[] | undefined;
      let siblingJobs: NotificationJobRecord[] = [];
      if (prefs.frequency_mode === 'daily_digest' && notification.category !== 'security') {
        const dueEmailJobs = notificationQueue
          .getPendingDigestEmailJobs(notification.session_id, now, job.locked_by)
          .filter((j) => j.id !== job.id);
        if (dueEmailJobs.length > 0) {
          const collected: NotificationRecord[] = [notification];
          for (const sj of dueEmailJobs.slice(0, 14)) {
            const sn = notificationHistoryService.getById(sj.session_id, sj.notification_id);
            if (sn && !sn.is_read) {
              collected.push(sn);
              siblingJobs.push(sj);
            }
          }
          if (collected.length > 1) {
            digestItems = collected;
          }
        }
      }

      result = await notificationEmailService.sendNotificationEmail(notification, digestItems);
      if (result.ok && siblingJobs.length > 0) {
        for (const sj of siblingJobs) {
          notificationQueue.markSent(sj.id);
          this.recordAttempt({ job: sj, result, attemptNumber: sj.attempts + 1 });
        }
      }
    }

    if (result.ok) {
      notificationQueue.markSent(job.id);
    } else if (result.status === 'suppressed') {
      notificationQueue.markSuppressed(job.id, result.errorMessage || 'Suppressed');
    } else if (result.status === 'skipped_unconfigured') {
      // Unconfigured provider is permanent for that job (not silently faked as sent)
      notificationQueue.markRetryOrFailed(
        job,
        result.errorMessage || 'Provider not configured',
        false
      );
    } else {
      notificationQueue.markRetryOrFailed(
        job,
        result.errorMessage || 'Delivery failure',
        result.retryable
      );
    }

    this.recordAttempt({ job, result, attemptNumber });
    return result;
  }
}

class NotificationDispatcher {
  async processDueJobs(limit = 25, now: Date = new Date()): Promise<{
    processed: number;
    sent: number;
    failed: number;
    retrying: number;
    suppressed: number;
  }> {
    const claimed = notificationQueue.claimDueJobs(limit, now);
    let sent = 0;
    let failed = 0;
    let retrying = 0;
    let suppressed = 0;

    for (const job of claimed) {
      // Skip if an earlier job in this batch already bundled and finalized this job (e.g. Daily Digest)
      const currentStatus = notificationQueue.getJobStatus(job.id);
      if (currentStatus !== 'processing') {
        if (currentStatus === 'sent') sent += 1;
        continue;
      }

      try {
        const res = await notificationDeliveryService.deliverJob(job, now);
        if (res.ok) sent += 1;
        else if (res.status === 'suppressed') suppressed += 1;
        else if (res.status === 'retrying') retrying += 1;
        else failed += 1;
      } catch (err: any) {
        const msg = err?.message || 'Unexpected dispatch exception';
        notificationQueue.markRetryOrFailed(job, msg, true);
        retrying += 1;
      }
    }

    return { processed: claimed.length, sent, failed, retrying, suppressed };
  }

  async dispatchJobsByIds(jobIds: string[]): Promise<DeliveryAttemptResult[]> {
    if (jobIds.length === 0) return [];
    const db = sqliteClient.getDb();
    const nowIso = new Date().toISOString();
    const results: DeliveryAttemptResult[] = [];

    for (const id of jobIds) {
      const updated = db
        .prepare(
          `UPDATE notification_jobs
           SET status = 'processing', locked_at = ?, locked_by = 'immediate_dispatch', updated_at = ?
           WHERE id = ? AND status IN ('pending', 'retrying') AND scheduled_for <= ?`
        )
        .run(nowIso, nowIso, id, nowIso);
      if (Number(updated.changes || 0) === 0) continue;

      const row = db
        .prepare('SELECT * FROM notification_jobs WHERE id = ?')
        .get(id) as Record<string, any> | undefined;
      if (!row) continue;

      const job: NotificationJobRecord = {
        id: String(row.id),
        session_id: String(row.session_id),
        notification_id: String(row.notification_id),
        channel: row.channel,
        status: row.status,
        idempotency_key: String(row.idempotency_key),
        scheduled_for: String(row.scheduled_for),
        attempts: Number(row.attempts || 0),
        max_attempts: Number(row.max_attempts || 3),
        next_retry_at: row.next_retry_at ? String(row.next_retry_at) : null,
        locked_at: row.locked_at ? String(row.locked_at) : null,
        locked_by: row.locked_by ? String(row.locked_by) : null,
        payload_json: String(row.payload_json || '{}'),
        last_error: row.last_error ? String(row.last_error) : null,
        created_at: String(row.created_at),
        updated_at: String(row.updated_at),
      };
      const res = await notificationDeliveryService.deliverJob(job);
      results.push(res);
    }

    return results;
  }
}

export const notificationDeliveryService = new NotificationDeliveryService();
export const notificationDispatcher = new NotificationDispatcher();
