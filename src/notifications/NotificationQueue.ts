import crypto from 'crypto';
import { sqliteClient } from '../db/sqliteClient.js';
import { NotificationChannel, NotificationJobRecord, NotificationRecord } from './types.js';

function mapJobRow(row: Record<string, any>): NotificationJobRecord {
  return {
    id: String(row.id),
    session_id: String(row.session_id),
    notification_id: String(row.notification_id),
    channel: row.channel as NotificationChannel,
    status: row.status as NotificationJobRecord['status'],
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
}

class NotificationQueue {
  private readonly workerId = `worker_${process.pid}_${crypto.randomBytes(4).toString('hex')}`;

  enqueue(params: {
    sessionId: string;
    notification: NotificationRecord;
    channel: NotificationChannel;
    scheduledFor: string;
    idempotencyKey?: string;
    maxAttempts?: number;
    payload?: Record<string, any>;
  }): NotificationJobRecord | null {
    const db = sqliteClient.getDb();
    const id = `njob_${crypto.randomBytes(12).toString('hex')}`;
    const now = new Date().toISOString();
    const idemKey =
      params.idempotencyKey || `${params.sessionId}:${params.notification.id}:${params.channel}`;

    const res = db
      .prepare(
        `INSERT OR IGNORE INTO notification_jobs (
          id, session_id, notification_id, channel, status, idempotency_key,
          scheduled_for, attempts, max_attempts, next_retry_at, locked_at,
          locked_by, payload_json, last_error, created_at, updated_at
        ) VALUES (?, ?, ?, ?, 'pending', ?, ?, 0, ?, NULL, NULL, NULL, ?, NULL, ?, ?)`
      )
      .run(
        id,
        params.sessionId,
        params.notification.id,
        params.channel,
        idemKey,
        params.scheduledFor,
        params.maxAttempts ?? 3,
        JSON.stringify(params.payload || {}),
        now,
        now
      );

    if (Number(res.changes || 0) === 0) {
      return null;
    }

    const row = db
      .prepare('SELECT * FROM notification_jobs WHERE id = ?')
      .get(id) as Record<string, any> | undefined;
    return row ? mapJobRow(row) : null;
  }

  claimDueJobs(limit = 25, now: Date = new Date()): NotificationJobRecord[] {
    const db = sqliteClient.getDb();
    const nowIso = now.toISOString();
    const staleLockCutoff = new Date(now.getTime() - 5 * 60_000).toISOString();

    return sqliteClient.withTransaction(db, () => {
      // Reclaim crashed processing locks older than 5 minutes
      db.prepare(
        `UPDATE notification_jobs
         SET status = 'retrying', locked_at = NULL, locked_by = NULL, updated_at = ?
         WHERE status = 'processing' AND locked_at IS NOT NULL AND locked_at < ?`
      ).run(nowIso, staleLockCutoff);

      const candidates = db
        .prepare(
          `SELECT id FROM notification_jobs
           WHERE status IN ('pending', 'retrying')
             AND scheduled_for <= ?
             AND (next_retry_at IS NULL OR next_retry_at <= ?)
           ORDER BY scheduled_for ASC, created_at ASC
           LIMIT ?`
        )
        .all(nowIso, nowIso, Math.max(1, limit)) as Array<{ id: string }>;

      if (candidates.length === 0) return [];

      const claimed: NotificationJobRecord[] = [];
      for (const c of candidates) {
        const res = db
          .prepare(
            `UPDATE notification_jobs
             SET status = 'processing', locked_at = ?, locked_by = ?, updated_at = ?
             WHERE id = ? AND status IN ('pending', 'retrying')`
          )
          .run(nowIso, this.workerId, nowIso, c.id);
        if (Number(res.changes || 0) === 1) {
          const row = db
            .prepare('SELECT * FROM notification_jobs WHERE id = ?')
            .get(c.id) as Record<string, any> | undefined;
          if (row) claimed.push(mapJobRow(row));
        }
      }
      return claimed;
    });
  }

  getJobStatus(jobId: string): NotificationJobRecord['status'] | null {
    const db = sqliteClient.getDb();
    const row = db
      .prepare('SELECT status FROM notification_jobs WHERE id = ?')
      .get(jobId) as { status?: string } | undefined;
    return row?.status ? (row.status as NotificationJobRecord['status']) : null;
  }

  getPendingDigestEmailJobs(
    sessionId: string,
    now: Date = new Date(),
    workerId: string | null = null
  ): NotificationJobRecord[] {
    const db = sqliteClient.getDb();
    const nowIso = now.toISOString();
    const rows = db
      .prepare(
        `SELECT * FROM notification_jobs
         WHERE session_id = ? AND channel = 'email'
           AND (
             status IN ('pending', 'retrying')
             OR (status = 'processing' AND ? IS NOT NULL AND locked_by = ?)
           )
           AND scheduled_for <= ?
         ORDER BY created_at ASC`
      )
      .all(sessionId, workerId, workerId, nowIso) as Array<Record<string, any>>;
    return rows.map(mapJobRow);
  }

  markSent(jobId: string) {
    const db = sqliteClient.getDb();
    const now = new Date().toISOString();
    db.prepare(
      `UPDATE notification_jobs
       SET status = 'sent', attempts = attempts + 1, locked_at = NULL, locked_by = NULL, last_error = NULL, updated_at = ?
       WHERE id = ?`
    ).run(now, jobId);
  }

  markSuppressed(jobId: string, reason: string) {
    const db = sqliteClient.getDb();
    const now = new Date().toISOString();
    db.prepare(
      `UPDATE notification_jobs
       SET status = 'suppressed', locked_at = NULL, locked_by = NULL, last_error = ?, updated_at = ?
       WHERE id = ?`
    ).run(reason, now, jobId);
  }

  markRetryOrFailed(job: NotificationJobRecord, errorMsg: string, retryable: boolean) {
    const db = sqliteClient.getDb();
    const now = new Date();
    const nextAttempt = job.attempts + 1;

    if (retryable && nextAttempt < job.max_attempts) {
      const backoffSec = Math.min(900, 30 * Math.pow(3, Math.max(0, nextAttempt - 1)));
      const nextRetryAt = new Date(now.getTime() + backoffSec * 1000).toISOString();
      db.prepare(
        `UPDATE notification_jobs
         SET status = 'retrying', attempts = ?, next_retry_at = ?, locked_at = NULL, locked_by = NULL, last_error = ?, updated_at = ?
         WHERE id = ?`
      ).run(nextAttempt, nextRetryAt, errorMsg, now.toISOString(), job.id);
    } else {
      db.prepare(
        `UPDATE notification_jobs
         SET status = 'failed', attempts = ?, locked_at = NULL, locked_by = NULL, last_error = ?, updated_at = ?
         WHERE id = ?`
      ).run(nextAttempt, errorMsg, now.toISOString(), job.id);
    }
  }

  getSessionQueueSummary(sessionId: string) {
    const db = sqliteClient.getDb();
    const counts = db
      .prepare(
        `SELECT status, COUNT(*) AS cnt FROM notification_jobs
         WHERE session_id = ?
         GROUP BY status`
      )
      .all(sessionId) as Array<{ status: string; cnt: number }>;

    const deliveries = db
      .prepare(
        `SELECT * FROM notification_deliveries
         WHERE session_id = ?
         ORDER BY created_at DESC
         LIMIT 25`
      )
      .all(sessionId) as Array<Record<string, any>>;

    const statusCounts: Record<string, number> = {};
    for (const row of counts) {
      statusCounts[row.status] = Number(row.cnt || 0);
    }
    return { status_counts: statusCounts, recent_deliveries: deliveries };
  }
}

export const notificationQueue = new NotificationQueue();
