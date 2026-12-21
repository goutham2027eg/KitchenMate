import { sqliteClient } from '../db/sqliteClient.js';
import {
  EmailRuntimeConfig,
  getEmailConfig,
  getGmailSmtpConfig,
  getMailpitConfig,
  redactEmailSecret,
} from '../email/emailConfig.js';
import { classifySmtpError } from '../email/emailRetry.js';
import { emailTransportManager } from '../email/emailTransport.js';
import type { GmailSmtpPublicStatus, GmailSmtpStatus } from './types.js';

const SMTP_MAX_PER_HOUR = 25;
const SMTP_MAX_PER_DAY = 200;
const VERIFY_CACHE_TTL_MS = 60_000;

export interface GmailSmtpSendInput {
  sessionId: string;
  to: string;
  subject: string;
  html: string;
  text: string;
  headers?: Record<string, string>;
}

export interface GmailSmtpSendResult {
  ok: boolean;
  status: 'sent' | 'failed' | 'retrying' | 'skipped_unconfigured';
  provider: 'gmail_smtp' | 'test';
  fromEmail?: string;
  messageId?: string | null;
  errorCode?: string;
  errorMessage?: string;
  retryable: boolean;
}

class GmailSmtpService {
  private lastVerifySig = '';
  private lastVerifyAt = 0;
  private lastVerifyOk = false;
  private lastVerifyError: string | null = null;
  private lastVerifiedIso: string | null = null;

  private buildGmailRuntimeConfig(): EmailRuntimeConfig {
    const base = getEmailConfig();
    const g = getGmailSmtpConfig();
    return {
      ...base,
      configured: g.configured,
      provider: g.configured ? 'gmail_smtp' : 'none',
      smtpHost: g.host,
      smtpPort: g.port,
      smtpSecure: g.secure,
      requireTls: g.requireTls,
      smtpUser: g.user,
      smtpPass: g.pass,
      hasAuth: g.configured,
      from: g.from,
      reason: g.reason,
    };
  }

  private async checkMailpitStatus(): Promise<GmailSmtpPublicStatus['mailpit']> {
    const mp = getMailpitConfig();
    if (!mp.configured) {
      return {
        configured: false,
        reachable: false,
        host: mp.host,
        port: mp.port,
        web_url: mp.apiUrl,
        detail: 'Mailpit not configured.',
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1200);
    try {
      const res = await fetch(`${mp.apiUrl}/api/v1/info`, { signal: controller.signal });
      if (res.ok) {
        return {
          configured: true,
          reachable: true,
          host: mp.host,
          port: mp.port,
          web_url: mp.apiUrl,
          detail: `Mailpit running at ${mp.host}:${mp.port} (Web UI: ${mp.apiUrl}).`,
        };
      }
      return {
        configured: true,
        reachable: false,
        host: mp.host,
        port: mp.port,
        web_url: mp.apiUrl,
        detail: `Mailpit HTTP ${res.status} at ${mp.apiUrl}.`,
      };
    } catch {
      return {
        configured: true,
        reachable: false,
        host: mp.host,
        port: mp.port,
        web_url: mp.apiUrl,
        detail: `Mailpit configured (${mp.host}:${mp.port}) but not reachable right now.`,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  getConfigSummary() {
    const g = getGmailSmtpConfig();
    return {
      configured: g.configured,
      host: g.host,
      port: g.port,
      secure: g.secure,
      starttls: g.requireTls,
      sender_email: g.user || null,
      from: g.from,
      missing_env_keys: g.missingEnvKeys,
    };
  }

  async getPublicStatus(opts?: { verifyLive?: boolean }): Promise<GmailSmtpPublicStatus> {
    const g = getGmailSmtpConfig();
    const mailpit = await this.checkMailpitStatus();
    const sig = `${g.host}:${g.port}:${g.secure}:${g.user}:${Boolean(g.pass)}`;

    let status: GmailSmtpStatus = 'not_configured';
    let lastError: string | null = null;

    if (!g.configured) {
      status = 'not_configured';
      lastError = null;
    } else if (emailTransportManager.hasTestTransport()) {
      status = 'connected';
      this.lastVerifyOk = true;
      this.lastVerifyError = null;
      this.lastVerifiedIso = this.lastVerifiedIso || new Date().toISOString();
    } else {
      const cacheFresh =
        this.lastVerifySig === sig && Date.now() - this.lastVerifyAt < VERIFY_CACHE_TTL_MS;
      if (opts?.verifyLive || !cacheFresh) {
        const transport = emailTransportManager.resolveGmailSmtpTransport(
          this.buildGmailRuntimeConfig()
        );
        if (transport) {
          const res = await transport.verifyConnection();
          this.lastVerifySig = sig;
          this.lastVerifyAt = Date.now();
          this.lastVerifyOk = res.ok;
          this.lastVerifyError = res.ok ? null : redactEmailSecret(res.detail);
          if (res.ok) {
            this.lastVerifiedIso = new Date().toISOString();
          }
        }
      }
      status = this.lastVerifyOk ? 'connected' : 'error';
      lastError = this.lastVerifyOk ? null : this.lastVerifyError;
    }

    return {
      configured: g.configured,
      status,
      sender_email: g.user || null,
      from: g.from,
      host: g.host,
      port: g.port,
      secure: g.secure,
      starttls: g.requireTls,
      last_verified_at: this.lastVerifiedIso,
      last_error: lastError,
      missing_env_keys: g.missingEnvKeys,
      mailpit,
    };
  }

  private checkRateLimit(sessionId: string): { allowed: boolean; reason?: string } {
    const db = sqliteClient.getDb();
    const hourAgo = new Date(Date.now() - 3_600_000).toISOString();
    const dayAgo = new Date(Date.now() - 86_400_000).toISOString();

    const hRow = db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM notification_deliveries
         WHERE session_id = ? AND provider = 'gmail_smtp' AND status = 'sent' AND created_at >= ?`
      )
      .get(sessionId, hourAgo) as { cnt?: number } | undefined;
    if (Number(hRow?.cnt || 0) >= SMTP_MAX_PER_HOUR) {
      return { allowed: false, reason: 'Hourly Gmail SMTP rate limit reached for this session.' };
    }

    const dRow = db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM notification_deliveries
         WHERE session_id = ? AND provider = 'gmail_smtp' AND status = 'sent' AND created_at >= ?`
      )
      .get(sessionId, dayAgo) as { cnt?: number } | undefined;
    if (Number(dRow?.cnt || 0) >= SMTP_MAX_PER_DAY) {
      return { allowed: false, reason: 'Daily Gmail SMTP sending safety limit reached.' };
    }

    return { allowed: true };
  }

  async sendEmail(input: GmailSmtpSendInput): Promise<GmailSmtpSendResult> {
    const rate = this.checkRateLimit(input.sessionId);
    if (!rate.allowed) {
      return {
        ok: false,
        status: 'retrying',
        provider: 'gmail_smtp',
        errorCode: 'GMAIL_SMTP_RATE_LIMITED',
        errorMessage: rate.reason,
        retryable: true,
      };
    }

    const cfg = this.buildGmailRuntimeConfig();
    const transport = emailTransportManager.resolveGmailSmtpTransport(cfg);
    if (!transport) {
      return {
        ok: false,
        status: 'skipped_unconfigured',
        provider: 'gmail_smtp',
        errorCode: 'GMAIL_SMTP_UNCONFIGURED',
        errorMessage: cfg.reason || 'Gmail SMTP is not configured (set EMAIL_USER and EMAIL_PASS).',
        retryable: false,
      };
    }

    try {
      const info = await transport.sendMail({
        from: cfg.from,
        to: input.to,
        subject: input.subject,
        html: input.html,
        text: input.text,
        headers: input.headers,
      });
      this.lastVerifySig = `${cfg.smtpHost}:${cfg.smtpPort}:${cfg.smtpSecure}:${cfg.smtpUser}:${Boolean(cfg.smtpPass)}`;
      this.lastVerifyAt = Date.now();
      this.lastVerifyOk = true;
      this.lastVerifyError = null;
      this.lastVerifiedIso = new Date().toISOString();

      return {
        ok: true,
        status: 'sent',
        provider: info.provider === 'test' ? 'test' : 'gmail_smtp',
        fromEmail: cfg.smtpUser || cfg.from,
        messageId: info.messageId || null,
        retryable: false,
      };
    } catch (err: any) {
      const safeErrMsg = redactEmailSecret(err);
      const classified = classifySmtpError({
        code: err?.code,
        responseCode: err?.responseCode,
        message: safeErrMsg,
      });
      this.lastVerifySig = `${cfg.smtpHost}:${cfg.smtpPort}:${cfg.smtpSecure}:${cfg.smtpUser}:${Boolean(cfg.smtpPass)}`;
      this.lastVerifyAt = Date.now();
      this.lastVerifyOk = false;
      this.lastVerifyError = classified.errorMessage;
      return {
        ok: false,
        status: classified.status,
        provider: 'gmail_smtp',
        fromEmail: cfg.smtpUser || cfg.from,
        errorCode: classified.errorCode,
        errorMessage: classified.errorMessage,
        retryable: classified.retryable,
      };
    }
  }
}

export const gmailSmtpService = new GmailSmtpService();
