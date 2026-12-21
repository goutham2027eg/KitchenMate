import crypto from 'crypto';
import { sqliteClient } from '../db/sqliteClient.js';
import {
  isValidEmailAddress,
  notificationPreferenceService,
} from '../notifications/NotificationPreferenceService.js';
import { notificationEventService } from '../notifications/NotificationEventService.js';
import { store } from '../store.js';
import { getEmailConfig, getPublicEmailConfigView } from './emailConfig.js';
import { EmailDispatchResult, emailQueue } from './emailQueue.js';
import {
  EmailTemplateType,
  RenderedEmailContent,
  renderFoodRescueTemplate,
  renderOrderConfirmationTemplate,
  renderOtpTemplate,
  renderPasswordResetTemplate,
  renderSecurityAlertTemplate,
  renderWelcomeTemplate,
} from './emailTemplates.js';
import { emailTransportManager, TransportHealthResult } from './emailTransport.js';

export type VerificationPurpose = 'otp_verification' | 'password_reset';

function hashVerificationCode(code: string, salt: string): string {
  return crypto.createHash('sha256').update(`${salt}:${code}`).digest('hex');
}

function timingSafeHexEqual(aHex: string, bHex: string): boolean {
  if (!aHex || !bHex || aHex.length !== bHex.length) return false;
  return crypto.timingSafeEqual(Buffer.from(aHex, 'hex'), Buffer.from(bHex, 'hex'));
}

export interface SendTemplatedEmailOptions {
  sessionId: string;
  templateType: EmailTemplateType;
  recipient: string;
  rendered: RenderedEmailContent;
  dedupeKey?: string;
  dedupeWindowMinutes?: number;
  idempotencyKey?: string;
  metadata?: Record<string, any>;
  immediate?: boolean;
  bypassUnsubscribe?: boolean;
}

export interface SendTemplatedEmailOutcome {
  queued: boolean;
  duplicate: boolean;
  suppressed?: boolean;
  queueId?: string;
  delivery?: EmailDispatchResult | null;
  error?: string;
}

class EmailService {
  getConfigSummary() {
    return getPublicEmailConfigView(getEmailConfig(), emailTransportManager.hasTestTransport());
  }

  async checkHealth(): Promise<{
    status: 'ok' | 'unconfigured' | 'degraded';
    config: ReturnType<typeof getPublicEmailConfigView>;
    smtp: TransportHealthResult;
    queue: Record<string, number>;
  }> {
    const cfg = getEmailConfig();
    const publicConfig = this.getConfigSummary();
    const transport = emailTransportManager.resolveTransport(cfg);
    const queue = emailQueue.getQueueSummary();

    if (!transport) {
      return {
        status: 'unconfigured',
        config: publicConfig,
        smtp: {
          ok: false,
          configured: false,
          provider: cfg.provider,
          transportName: 'none',
          detail: cfg.reason || 'No SMTP transport configured.',
        },
        queue,
      };
    }

    const smtp = await transport.verifyConnection();
    return {
      status: smtp.ok ? 'ok' : 'degraded',
      config: publicConfig,
      smtp,
      queue,
    };
  }

  async sendTemplatedEmail(opts: SendTemplatedEmailOptions): Promise<SendTemplatedEmailOutcome> {
    const cleanEmail = String(opts.recipient || '').trim().toLowerCase();
    if (!isValidEmailAddress(cleanEmail)) {
      return {
        queued: false,
        duplicate: false,
        error: 'Valid recipient email address is required.',
      };
    }

    if (!opts.bypassUnsubscribe) {
      const prefs = notificationPreferenceService.ensurePreferences(opts.sessionId);
      if (prefs.email_unsubscribed) {
        return {
          queued: false,
          duplicate: false,
          suppressed: true,
        };
      }
    }

    const enq = emailQueue.enqueue({
      sessionId: opts.sessionId,
      templateType: opts.templateType,
      recipient: cleanEmail,
      subject: opts.rendered.subject,
      html: opts.rendered.html,
      text: opts.rendered.text,
      metadata: opts.metadata,
      idempotencyKey: opts.idempotencyKey,
      dedupeKey: opts.dedupeKey,
      dedupeWindowMinutes: opts.dedupeWindowMinutes,
    });

    if (enq.duplicate || !enq.job) {
      return {
        queued: false,
        duplicate: enq.duplicate,
        queueId: enq.duplicateOfId,
      };
    }

    if (opts.immediate) {
      const delivery = await emailQueue.dispatchJobById(enq.job.id);
      return {
        queued: true,
        duplicate: false,
        queueId: enq.job.id,
        delivery,
      };
    }

    void emailQueue.dispatchJobById(enq.job.id).catch((err) => {
      console.warn('[EmailService] Async queue dispatch warning:', err?.message || err);
    });

    return {
      queued: true,
      duplicate: false,
      queueId: enq.job.id,
    };
  }

  async sendWelcomeEmail(params: {
    sessionId: string;
    email: string;
    displayName?: string;
    immediate?: boolean;
  }): Promise<SendTemplatedEmailOutcome> {
    const rendered = renderWelcomeTemplate({
      displayName: params.displayName,
      email: params.email,
    });
    return this.sendTemplatedEmail({
      sessionId: params.sessionId,
      templateType: 'welcome',
      recipient: params.email,
      rendered,
      dedupeKey: `welcome:${params.sessionId}`,
      dedupeWindowMinutes: 24 * 60,
      immediate: params.immediate,
    });
  }

  async requestOtpVerification(params: {
    sessionId: string;
    email: string;
    purposeLabel?: string;
    expiresMinutes?: number;
    immediate?: boolean;
  }): Promise<{
    ok: boolean;
    expiresAt?: string;
    outcome?: SendTemplatedEmailOutcome;
    error?: string;
  }> {
    const cleanEmail = String(params.email || '').trim().toLowerCase();
    if (!isValidEmailAddress(cleanEmail)) {
      return { ok: false, error: 'Valid email address is required for OTP verification.' };
    }

    const code = String(crypto.randomInt(100000, 1000000));
    const expiresMin = Math.max(2, Math.min(30, Number(params.expiresMinutes || 10) || 10));
    const created = this.createVerificationToken({
      sessionId: params.sessionId,
      email: cleanEmail,
      purpose: 'otp_verification',
      code,
      expiresMinutes: expiresMin,
    });

    const rendered = renderOtpTemplate({
      code,
      expiresMinutes: expiresMin,
      purposeLabel: params.purposeLabel || 'Email Verification',
      email: cleanEmail,
    });

    const outcome = await this.sendTemplatedEmail({
      sessionId: params.sessionId,
      templateType: 'otp',
      recipient: cleanEmail,
      rendered,
      idempotencyKey: `otp:${created.id}`,
      bypassUnsubscribe: true,
      immediate: params.immediate ?? true,
    });

    return { ok: true, expiresAt: created.expiresAt, outcome };
  }

  verifyOtpCode(params: {
    sessionId: string;
    email: string;
    code: string;
  }): { ok: boolean; error?: string } {
    const cleanEmail = String(params.email || '').trim().toLowerCase();
    const res = this.consumeVerificationToken({
      sessionId: params.sessionId,
      email: cleanEmail,
      purpose: 'otp_verification',
      code: String(params.code || '').trim(),
    });
    if (!res.ok) return res;

    notificationPreferenceService.syncVerifiedAccountEmail({
      sessionId: params.sessionId,
      ownerUid: params.sessionId.startsWith('user_') ? params.sessionId.slice(5) : null,
      email: cleanEmail,
      emailVerified: true,
    });
    const user = store.users.get(params.sessionId);
    if (user) {
      user.email = cleanEmail;
      user.email_verified = true;
      store.persistSessionToDb(params.sessionId);
    }
    return { ok: true };
  }

  /**
   * Verifies a secondary notification recipient address without overwriting
   * the authenticated user's primary login email.
   */
  verifyCustomRecipientOtp(params: {
    sessionId: string;
    email: string;
    code: string;
  }): { ok: boolean; error?: string } {
    const cleanEmail = String(params.email || '').trim().toLowerCase();
    const res = this.consumeVerificationToken({
      sessionId: params.sessionId,
      email: cleanEmail,
      purpose: 'otp_verification',
      code: String(params.code || '').trim(),
    });
    if (!res.ok) return res;
    notificationPreferenceService.markCustomRecipientVerified(params.sessionId, cleanEmail);
    return { ok: true };
  }

  async requestPasswordReset(params: {
    sessionId: string;
    email: string;
    expiresMinutes?: number;
    immediate?: boolean;
  }): Promise<{
    ok: boolean;
    expiresAt?: string;
    outcome?: SendTemplatedEmailOutcome;
    error?: string;
  }> {
    const cleanEmail = String(params.email || '').trim().toLowerCase();
    if (!isValidEmailAddress(cleanEmail)) {
      return { ok: false, error: 'Valid email address is required for password reset.' };
    }

    const code = crypto.randomBytes(4).toString('hex').toUpperCase();
    const expiresMin = Math.max(5, Math.min(30, Number(params.expiresMinutes || 15) || 15));
    const created = this.createVerificationToken({
      sessionId: params.sessionId,
      email: cleanEmail,
      purpose: 'password_reset',
      code,
      expiresMinutes: expiresMin,
    });

    const rendered = renderPasswordResetTemplate({
      code,
      expiresMinutes: expiresMin,
      email: cleanEmail,
    });

    const outcome = await this.sendTemplatedEmail({
      sessionId: params.sessionId,
      templateType: 'password_reset',
      recipient: cleanEmail,
      rendered,
      idempotencyKey: `pwreset:${created.id}`,
      bypassUnsubscribe: true,
      immediate: params.immediate ?? true,
    });

    return { ok: true, expiresAt: created.expiresAt, outcome };
  }

  async verifyPasswordResetToken(params: {
    sessionId: string;
    email: string;
    code: string;
  }): Promise<{ ok: boolean; error?: string }> {
    const cleanEmail = String(params.email || '').trim().toLowerCase();
    const res = this.consumeVerificationToken({
      sessionId: params.sessionId,
      email: cleanEmail,
      purpose: 'password_reset',
      code: String(params.code || '').trim().toUpperCase(),
    });
    if (!res.ok) return res;

    await this.sendSecurityAlertEmail({
      sessionId: params.sessionId,
      email: cleanEmail,
      eventTitle: 'Password Reset Verified',
      detail: `A password reset verification code was successfully verified for ${cleanEmail}. If this was not you, review your account immediately.`,
      dedupeKey: `pwreset_done:${cleanEmail}:${new Date().toISOString().slice(0, 13)}`,
      immediate: true,
    });

    void notificationEventService.emitEvent({
      sessionId: params.sessionId,
      category: 'security',
      eventType: 'security.password_reset_verified',
      priority: 'critical',
      title: 'Password Reset Verification Completed',
      message: `Password reset verification completed for ${cleanEmail}.`,
      actionLabel: 'Review Settings',
      actionUrl: '/notifications/settings',
      channelsOverride: ['in_app', 'push'],
    });

    return { ok: true };
  }

  async sendOrderConfirmationEmail(params: {
    sessionId: string;
    email: string;
    orderId: string;
    storeName: string;
    items: Array<{ name: string; quantity: number; unit: string; cost?: number }>;
    totalCost: number;
    immediate?: boolean;
  }): Promise<SendTemplatedEmailOutcome> {
    const rendered = renderOrderConfirmationTemplate({
      orderId: params.orderId,
      storeName: params.storeName,
      items: params.items,
      totalCost: params.totalCost,
    });
    return this.sendTemplatedEmail({
      sessionId: params.sessionId,
      templateType: 'order_confirmation',
      recipient: params.email,
      rendered,
      idempotencyKey: `order:${params.sessionId}:${params.orderId}`,
      dedupeKey: `order:${params.orderId}`,
      dedupeWindowMinutes: 60,
      immediate: params.immediate,
    });
  }

  async sendFoodRescueEmail(params: {
    sessionId: string;
    email: string;
    itemName: string;
    quantity: number;
    unit: string;
    rescueType: string;
    expiryDate?: string | null;
    dedupeKey?: string;
    immediate?: boolean;
  }): Promise<SendTemplatedEmailOutcome> {
    const rendered = renderFoodRescueTemplate({
      itemName: params.itemName,
      quantity: params.quantity,
      unit: params.unit,
      rescueType: params.rescueType,
      expiryDate: params.expiryDate,
    });
    return this.sendTemplatedEmail({
      sessionId: params.sessionId,
      templateType: 'food_rescue',
      recipient: params.email,
      rendered,
      dedupeKey: params.dedupeKey || `rescue:${params.itemName}:${params.rescueType}`,
      dedupeWindowMinutes: 60,
      immediate: params.immediate,
    });
  }

  async sendSecurityAlertEmail(params: {
    sessionId: string;
    email: string;
    eventTitle: string;
    detail: string;
    actionUrl?: string;
    dedupeKey?: string;
    immediate?: boolean;
  }): Promise<SendTemplatedEmailOutcome> {
    const rendered = renderSecurityAlertTemplate({
      eventTitle: params.eventTitle,
      detail: params.detail,
      actionUrl: params.actionUrl,
    });
    return this.sendTemplatedEmail({
      sessionId: params.sessionId,
      templateType: 'security',
      recipient: params.email,
      rendered,
      dedupeKey: params.dedupeKey,
      dedupeWindowMinutes: params.dedupeKey ? 60 : 0,
      bypassUnsubscribe: true,
      immediate: params.immediate,
    });
  }

  getQueueSummary(sessionId?: string) {
    return emailQueue.getQueueSummary(sessionId);
  }

  getRecentLogs(sessionId?: string, limit = 30) {
    return emailQueue.getRecentDeliveryLogs(sessionId, limit);
  }

  private createVerificationToken(params: {
    sessionId: string;
    email: string;
    purpose: VerificationPurpose;
    code: string;
    expiresMinutes: number;
  }): { id: string; expiresAt: string } {
    const db = sqliteClient.getDb();
    const now = new Date();
    const id = `emtok_${crypto.randomBytes(12).toString('hex')}`;
    const salt = crypto.randomBytes(16).toString('hex');
    const codeHash = hashVerificationCode(params.code, salt);
    const expiresAt = new Date(now.getTime() + params.expiresMinutes * 60_000).toISOString();

    sqliteClient.withTransaction(db, () => {
      db.prepare(
        `UPDATE email_verification_tokens
         SET consumed_at = ?
         WHERE session_id = ? AND email = ? AND purpose = ? AND consumed_at IS NULL`
      ).run(now.toISOString(), params.sessionId, params.email, params.purpose);

      db.prepare(
        `INSERT INTO email_verification_tokens (
          id, session_id, email, purpose, code_hash, salt,
          attempts, max_attempts, consumed_at, expires_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, 0, 5, NULL, ?, ?)`
      ).run(
        id,
        params.sessionId,
        params.email,
        params.purpose,
        codeHash,
        salt,
        expiresAt,
        now.toISOString()
      );
    });

    return { id, expiresAt };
  }

  private consumeVerificationToken(params: {
    sessionId: string;
    email: string;
    purpose: VerificationPurpose;
    code: string;
  }): { ok: boolean; error?: string } {
    if (!params.email || !params.code) {
      return { ok: false, error: 'Email and verification code are required.' };
    }
    const db = sqliteClient.getDb();
    const row = db
      .prepare(
        `SELECT * FROM email_verification_tokens
         WHERE session_id = ? AND email = ? AND purpose = ? AND consumed_at IS NULL
         ORDER BY created_at DESC LIMIT 1`
      )
      .get(params.sessionId, params.email, params.purpose) as Record<string, any> | undefined;

    if (!row) {
      return { ok: false, error: 'No active verification code found. Please request a new one.' };
    }

    const nowIso = new Date().toISOString();
    if (String(row.expires_at) <= nowIso) {
      return { ok: false, error: 'Verification code has expired. Please request a new one.' };
    }

    const attempts = Number(row.attempts || 0);
    const maxAttempts = Number(row.max_attempts || 5);
    if (attempts >= maxAttempts) {
      return { ok: false, error: 'Maximum verification attempts exceeded. Request a new code.' };
    }

    const expectedHash = String(row.code_hash || '');
    const candidateHash = hashVerificationCode(params.code, String(row.salt || ''));
    if (!timingSafeHexEqual(candidateHash, expectedHash)) {
      db.prepare(`UPDATE email_verification_tokens SET attempts = attempts + 1 WHERE id = ?`).run(
        String(row.id)
      );
      return { ok: false, error: 'Invalid verification code.' };
    }

    const upd = db
      .prepare(
        `UPDATE email_verification_tokens
         SET consumed_at = ?, attempts = attempts + 1
         WHERE id = ? AND consumed_at IS NULL`
      )
      .run(nowIso, String(row.id));

    if (Number(upd.changes || 0) === 0) {
      return { ok: false, error: 'Verification code has already been used.' };
    }
    return { ok: true };
  }
}

export const emailService = new EmailService();
