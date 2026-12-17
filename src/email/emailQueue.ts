import crypto from 'crypto';
import { sqliteClient } from '../db/sqliteClient.js';
import { getEmailConfig } from './emailConfig.js';
import { classifySmtpError, computeNextRetryTimestamp } from './emailRetry.js';
import { EmailTemplateType } from './emailTemplates.js';
import { emailTransportManager } from './emailTransport.js';

export type EmailQueueStatus =
  | 'pending'
  | 'processing'
  | 'sent'
  | 'retrying'
  | 'failed'
  | 'suppressed';

export interface EmailQueueJob {
  id: string;
  session_id: string;
  template_type: EmailTemplateType;
  recipient: string;
  subject: string;
  html: string;
  text: string;
  headers_json: string;
  metadata_json: string;
  idempotency_key: string;
  dedupe_window_key: string | null;
  status: EmailQueueStatus;
  attempts: number;
  max_attempts: number;
  next_retry_at: string | null;
  scheduled_for: string;
  locked_at: string | null;
  locked_by: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface EmailDeliveryLogRecord {
  id: string;
  queue_id: string | null;
  session_id: string;
  template_type: string;
  recipient: string;
  provider: string;
  transport: string;
  status: string;
  message_id: string | null;
  error_code: string | null;
  error_message: string | null;
  attempt_number: number;
  created_at: string;
}

export interface EnqueueEmailInput {
  sessionId: string;
  templateType: EmailTemplateType;
  recipient: string;
  subject: string;
  html: string;
  text: string;
  headers?: Record<string, string>;
  metadata?: Record<string, any>;
  idempotencyKey?: string;
  dedupeKey?: string;
  dedupeWindowMinutes?: number;
  maxAttempts?: number;
  scheduledFor?: string;
}

export interface EnqueueEmailResult {
  queued: boolean;
  duplicate: boolean;
  job?: EmailQueueJob;
  duplicateOfId?: string;
}

export interface EmailDispatchResult {
  ok: boolean;
  status: 'sent' | 'retrying' | 'failed' | 'skipped_unconfigured' | 'suppressed';
  provider: string;
  transport: string;
  recipient: string;
  messageId?: string | null;
  errorCode?: string;
  errorMessage?: string;
  retryable: boolean;
}

function mapQueueRow(row: Record<string, any>): EmailQueueJob {
  return {
    id: String(row.id),
    session_id: String(row.session_id),
    template_type: row.template_type as EmailTemplateType,
    recipient: String(row.recipient),
    subject: String(row.subject),
    html: String(row.html),
    text: String(row.text),
    headers_json: String(row.headers_json || '{}'),
    metadata_json: String(row.metadata_json || '{}'),
    idempotency_key: String(row.idempotency_key),
    dedupe_window_key: row.dedupe_window_key ? String(row.dedupe_window_key) : null,
    status: row.status as EmailQueueStatus,
    attempts: Number(row.attempts || 0),
    max_attempts: Number(row.max_attempts || 3),
    next_retry_at: row.next_retry_at ? String(row.next_retry_at) : null,
    scheduled_for: String(row.scheduled_for),
    locked_at: row.locked_at ? String(row.locked_at) : null,
    locked_by: row.locked_by ? String(row.locked_by) : null,
    last_error: row.last_error ? String(row.last_error) : null,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

class EmailQueueManager {
  private readonly workerId = `email_worker_${process.pid}_${crypto.randomBytes(4).toString('hex')}`;
  private timer: ReturnType<typeof setInterval> | null = null;
  private isProcessing = false;

  start(pollMs?: number) {
    if (process.env.KM_NO_LISTEN === '1') return;
    if (this.timer) return;
    const interval = pollMs || getEmailConfig().queuePollMs;
    this.timer = setInterval(() => {
      void this.processDueJobs(25);
    }, interval);
    this.timer.unref?.();
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  enqueue(input: EnqueueEmailInput): EnqueueEmailResult {
    const db = sqliteClient.getDb();
    const cfg = getEmailConfig();
    const now = new Date();
    const nowIso = now.toISOString();
    const recipient = input.recipient.trim().toLowerCase();
    const dedupeWindowKey = input.dedupeKey
      ? `${recipient}:${input.templateType}:${input.dedupeKey}`
      : null;

    if (dedupeWindowKey && (input.dedupeWindowMinutes ?? 60) > 0) {
      const windowMs = (input.dedupeWindowMinutes ?? 60) * 60_000;
      const sinceIso = new Date(now.getTime() - windowMs).toISOString();
      const existing = db
        .prepare(
          `SELECT id FROM email_queue
           WHERE dedupe_window_key = ?
             AND status IN ('pending', 'processing', 'retrying', 'sent')
             AND created_at >= ?
           ORDER BY created_at DESC LIMIT 1`
        )
        .get(dedupeWindowKey, sinceIso) as { id?: string } | undefined;
      if (existing?.id) {
        return { queued: false, duplicate: true, duplicateOfId: String(existing.id) };
      }
    }

    const id = `emq_${crypto.randomBytes(12).toString('hex')}`;
    const idemKey = input.idempotencyKey || `${input.sessionId}:${input.templateType}:${id}`;
    const res = db
      .prepare(
        `INSERT OR IGNORE INTO email_queue (
          id, session_id, template_type, recipient, subject, html, text,
          headers_json, metadata_json, idempotency_key, dedupe_window_key,
          status, attempts, max_attempts, next_retry_at, scheduled_for,
          locked_at, locked_by, last_error, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, NULL, ?, NULL, NULL, NULL, ?, ?)`
      )
      .run(
        id,
        input.sessionId,
        input.templateType,
        recipient,
        input.subject,
        input.html,
        input.text,
        JSON.stringify(input.headers || {}),
        JSON.stringify(input.metadata || {}),
        idemKey,
        dedupeWindowKey,
        input.maxAttempts ?? cfg.maxAttempts,
        input.scheduledFor || nowIso,
        nowIso,
        nowIso
      );

    if (Number(res.changes || 0) === 0) {
      const existingByIdem = db
        .prepare(`SELECT id FROM email_queue WHERE idempotency_key = ? LIMIT 1`)
        .get(idemKey) as { id?: string } | undefined;
      return {
        queued: false,
        duplicate: true,
        duplicateOfId: existingByIdem?.id ? String(existingByIdem.id) : undefined,
      };
    }

    const row = db
      .prepare('SELECT * FROM email_queue WHERE id = ?')
      .get(id) as Record<string, any> | undefined;
    return {
      queued: true,
      duplicate: false,
      job: row ? mapQueueRow(row) : undefined,
    };
  }

  recordDeliveryLog(params: {
    queueId: string | null;
    sessionId: string;
    templateType: string;
    recipient: string;
    result: EmailDispatchResult;
    attemptNumber: number;
  }) {
    const db = sqliteClient.getDb();
    const id = `emlog_${crypto.randomBytes(12).toString('hex')}`;
    db.prepare(
      `INSERT INTO email_delivery_logs (
        id, queue_id, session_id, template_type, recipient, provider,
        transport, status, message_id, error_code, error_message,
        attempt_number, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      params.queueId,
      params.sessionId,
      params.templateType,
      params.recipient,
      params.result.provider,
      params.result.transport,
      params.result.status,
      params.result.messageId ?? null,
      params.result.errorCode ?? null,
      params.result.errorMessage ?? null,
      params.attemptNumber,
      new Date().toISOString()
    );
  }

  claimDueJobs(limit = 25, now: Date = new Date()): EmailQueueJob[] {
    const db = sqliteClient.getDb();
    const nowIso = now.toISOString();
    const staleLockCutoff = new Date(now.getTime() - 5 * 60_000).toISOString();

    return sqliteClient.withTransaction(db, () => {
      db.prepare(
        `UPDATE email_queue
         SET status = 'retrying', locked_at = NULL, locked_by = NULL, updated_at = ?
         WHERE status = 'processing' AND locked_at IS NOT NULL AND locked_at < ?`
      ).run(nowIso, staleLockCutoff);

      const candidates = db
        .prepare(
          `SELECT id FROM email_queue
           WHERE status IN ('pending', 'retrying')
             AND scheduled_for <= ?
             AND (next_retry_at IS NULL OR next_retry_at <= ?)
           ORDER BY scheduled_for ASC, created_at ASC
           LIMIT ?`
        )
        .all(nowIso, nowIso, Math.max(1, limit)) as Array<{ id: string }>;

      const claimed: EmailQueueJob[] = [];
      for (const c of candidates) {
        const upd = db
          .prepare(
            `UPDATE email_queue
             SET status = 'processing', locked_at = ?, locked_by = ?, updated_at = ?
             WHERE id = ? AND status IN ('pending', 'retrying')`
          )
          .run(nowIso, this.workerId, nowIso, c.id);
        if (Number(upd.changes || 0) === 1) {
          const row = db
            .prepare('SELECT * FROM email_queue WHERE id = ?')
            .get(c.id) as Record<string, any> | undefined;
          if (row) claimed.push(mapQueueRow(row));
        }
      }
      return claimed;
    });
  }

  async dispatchJob(job: EmailQueueJob, now: Date = new Date()): Promise<EmailDispatchResult> {
    const db = sqliteClient.getDb();
    const cfg = getEmailConfig();
    const transport = emailTransportManager.resolveTransport(cfg);
    const attemptNumber = job.attempts + 1;

    if (!transport) {
      const res: EmailDispatchResult = {
        ok: false,
        status: 'skipped_unconfigured',
        provider: cfg.provider,
        transport: 'none',
        recipient: job.recipient,
        errorCode: 'EMAIL_PROVIDER_UNCONFIGURED',
        errorMessage: cfg.reason || 'Email transport not configured.',
        retryable: false,
      };
      db.prepare(
        `UPDATE email_queue
         SET status = 'failed', attempts = ?, locked_at = NULL, locked_by = NULL, last_error = ?, updated_at = ?
         WHERE id = ?`
      ).run(attemptNumber, res.errorMessage, now.toISOString(), job.id);
      this.recordDeliveryLog({
        queueId: job.id,
        sessionId: job.session_id,
        templateType: job.template_type,
        recipient: job.recipient,
        result: res,
        attemptNumber,
      });
      return res;
    }

    let headers: Record<string, string> = {};
    try {
      headers = JSON.parse(job.headers_json || '{}');
    } catch {
      headers = {};
    }

    try {
      const sentInfo = await transport.sendMail({
        from: cfg.from,
        to: job.recipient,
        subject: job.subject,
        html: job.html,
        text: job.text,
        headers,
      });

      const res: EmailDispatchResult = {
        ok: true,
        status: 'sent',
        provider: sentInfo.provider,
        transport: sentInfo.transportName,
        recipient: job.recipient,
        messageId: sentInfo.messageId,
        retryable: false,
      };
      db.prepare(
        `UPDATE email_queue
         SET status = 'sent', attempts = ?, locked_at = NULL, locked_by = NULL, last_error = NULL, updated_at = ?
         WHERE id = ?`
      ).run(attemptNumber, now.toISOString(), job.id);
      this.recordDeliveryLog({
        queueId: job.id,
        sessionId: job.session_id,
        templateType: job.template_type,
        recipient: job.recipient,
        result: res,
        attemptNumber,
      });
      return res;
    } catch (err: any) {
      const classified = classifySmtpError(err);
      const canRetry = classified.retryable && attemptNumber < job.max_attempts;
      const nextRetryAt = canRetry
        ? computeNextRetryTimestamp(attemptNumber, cfg.retryBaseSeconds, now)
        : null;
      const finalStatus = canRetry ? 'retrying' : 'failed';

      db.prepare(
        `UPDATE email_queue
         SET status = ?, attempts = ?, next_retry_at = ?, locked_at = NULL, locked_by = NULL, last_error = ?, updated_at = ?
         WHERE id = ?`
      ).run(finalStatus, attemptNumber, nextRetryAt, classified.errorMessage, now.toISOString(), job.id);

      const res: EmailDispatchResult = {
        ok: false,
        status: finalStatus,
        provider: transport.providerType,
        transport: transport.name,
        recipient: job.recipient,
        errorCode: classified.errorCode,
        errorMessage: classified.errorMessage,
        retryable: canRetry,
      };
      this.recordDeliveryLog({
        queueId: job.id,
        sessionId: job.session_id,
        templateType: job.template_type,
        recipient: job.recipient,
        result: res,
        attemptNumber,
      });
      return res;
    }
  }

  async dispatchJobById(jobId: string): Promise<EmailDispatchResult | null> {
    const db = sqliteClient.getDb();
    const now = new Date();
    const nowIso = now.toISOString();
    const upd = db
      .prepare(
        `UPDATE email_queue
         SET status = 'processing', locked_at = ?, locked_by = 'immediate', updated_at = ?
         WHERE id = ? AND status IN ('pending', 'retrying')`
      )
      .run(nowIso, nowIso, jobId);
    if (Number(upd.changes || 0) === 0) return null;

    const row = db
      .prepare('SELECT * FROM email_queue WHERE id = ?')
      .get(jobId) as Record<string, any> | undefined;
    if (!row) return null;
    return this.dispatchJob(mapQueueRow(row), now);
  }

  async processDueJobs(
    limit = 25,
    now: Date = new Date()
  ): Promise<{ processed: number; sent: number; retrying: number; failed: number }> {
    if (this.isProcessing) {
      return { processed: 0, sent: 0, retrying: 0, failed: 0 };
    }
    this.isProcessing = true;
    try {
      const jobs = this.claimDueJobs(limit, now);
      let sent = 0;
      let retrying = 0;
      let failed = 0;
      for (const job of jobs) {
        const res = await this.dispatchJob(job, now);
        if (res.ok) sent += 1;
        else if (res.status === 'retrying') retrying += 1;
        else failed += 1;
      }
      return { processed: jobs.length, sent, retrying, failed };
    } finally {
      this.isProcessing = false;
    }
  }

  getQueueSummary(sessionId?: string) {
    const db = sqliteClient.getDb();
    const rows = sessionId
      ? (db
          .prepare(`SELECT status, COUNT(*) AS cnt FROM email_queue WHERE session_id = ? GROUP BY status`)
          .all(sessionId) as Array<{ status: string; cnt: number }>)
      : (db
          .prepare(`SELECT status, COUNT(*) AS cnt FROM email_queue GROUP BY status`)
          .all() as Array<{ status: string; cnt: number }>);

    const statusCounts: Record<string, number> = {
      pending: 0,
      processing: 0,
      retrying: 0,
      sent: 0,
      failed: 0,
      suppressed: 0,
    };
    for (const r of rows) {
      statusCounts[r.status] = Number(r.cnt || 0);
    }
    return statusCounts;
  }

  getRecentDeliveryLogs(sessionId?: string, limit = 30): EmailDeliveryLogRecord[] {
    const db = sqliteClient.getDb();
    const lim = Math.max(1, Math.min(100, limit));
    const rows = sessionId
      ? (db
          .prepare(
            `SELECT * FROM email_delivery_logs WHERE session_id = ? ORDER BY created_at DESC LIMIT ?`
          )
          .all(sessionId, lim) as Array<Record<string, any>>)
      : (db
          .prepare(`SELECT * FROM email_delivery_logs ORDER BY created_at DESC LIMIT ?`)
          .all(lim) as Array<Record<string, any>>);

    return rows.map((r) => ({
      id: String(r.id),
      queue_id: r.queue_id ? String(r.queue_id) : null,
      session_id: String(r.session_id),
      template_type: String(r.template_type),
      recipient: String(r.recipient),
      provider: String(r.provider),
      transport: String(r.transport),
      status: String(r.status),
      message_id: r.message_id ? String(r.message_id) : null,
      error_code: r.error_code ? String(r.error_code) : null,
      error_message: r.error_message ? String(r.error_message) : null,
      attempt_number: Number(r.attempt_number || 1),
      created_at: String(r.created_at),
    }));
  }
}

export const emailQueue = new EmailQueueManager();
