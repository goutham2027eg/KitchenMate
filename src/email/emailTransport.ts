import nodemailer from 'nodemailer';
import type Mail from 'nodemailer/lib/mailer/index.js';
import {
  EmailProviderType,
  EmailRuntimeConfig,
  getEmailConfig,
  redactEmailSecret,
} from './emailConfig.js';

export interface OutgoingEmailMessage {
  to: string;
  from?: string;
  subject: string;
  html: string;
  text: string;
  headers?: Record<string, string>;
}

export interface TransportSendResult {
  messageId: string;
  accepted: string[];
  rejected: string[];
  response?: string;
  provider: EmailProviderType;
  transportName: string;
}

export interface TransportHealthResult {
  ok: boolean;
  configured: boolean;
  provider: EmailProviderType;
  transportName: string;
  host?: string;
  port?: number;
  detail: string;
}

export interface EmailTransport {
  readonly providerType: EmailProviderType;
  readonly name: string;
  sendMail(message: OutgoingEmailMessage): Promise<TransportSendResult>;
  verifyConnection(): Promise<TransportHealthResult>;
}

export type TestEmailTransportFn = (
  msg: OutgoingEmailMessage & { from: string }
) => Promise<{ messageId?: string } | void>;

/**
 * Nodemailer SMTP Transport supporting Gmail SMTP (smtp.gmail.com:587 STARTTLS
 * with Google App Password), Mailpit (local dev), Postfix, or custom SMTP relays.
 */
export class NodemailerSmtpTransport implements EmailTransport {
  readonly providerType: EmailProviderType;
  readonly name: string;
  private readonly cfg: EmailRuntimeConfig;
  private readonly transporter: Mail;

  constructor(cfg: EmailRuntimeConfig) {
    this.cfg = cfg;
    this.providerType = cfg.provider;
    this.name =
      cfg.provider === 'gmail_smtp'
        ? 'nodemailer-gmail-smtp'
        : cfg.provider === 'mailpit'
        ? 'nodemailer-mailpit'
        : cfg.provider === 'postfix'
        ? 'nodemailer-postfix'
        : 'nodemailer-smtp';

    const isLocalHost =
      cfg.provider === 'mailpit' ||
      cfg.smtpHost === '127.0.0.1' ||
      cfg.smtpHost === 'localhost';

    this.transporter = nodemailer.createTransport({
      host: cfg.smtpHost,
      port: cfg.smtpPort,
      secure: cfg.smtpSecure,
      requireTLS: cfg.requireTls,
      auth: cfg.hasAuth ? { user: cfg.smtpUser, pass: cfg.smtpPass } : undefined,
      tls: isLocalHost ? { rejectUnauthorized: false } : { minVersion: 'TLSv1.2' },
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 15_000,
    });
  }

  async sendMail(message: OutgoingEmailMessage): Promise<TransportSendResult> {
    try {
      const info = await this.transporter.sendMail({
        from: message.from || this.cfg.from,
        to: message.to,
        subject: message.subject,
        html: message.html,
        text: message.text,
        headers: message.headers,
      });

      return {
        messageId: String(info.messageId || `smtp_${Date.now()}`),
        accepted: Array.isArray(info.accepted) ? info.accepted.map(String) : [message.to],
        rejected: Array.isArray(info.rejected) ? info.rejected.map(String) : [],
        response: typeof info.response === 'string' ? info.response : undefined,
        provider: this.providerType,
        transportName: this.name,
      };
    } catch (err: any) {
      const safeErr: any = new Error(redactEmailSecret(err));
      if (err?.code) safeErr.code = err.code;
      if (err?.responseCode) safeErr.responseCode = err.responseCode;
      throw safeErr;
    }
  }

  async verifyConnection(): Promise<TransportHealthResult> {
    try {
      await this.transporter.verify();
      const detail =
        this.providerType === 'gmail_smtp'
          ? `Connected to Gmail SMTP (${this.cfg.smtpHost}:${this.cfg.smtpPort}, ${this.cfg.smtpSecure ? 'SSL/TLS' : 'STARTTLS'}).`
          : this.providerType === 'mailpit'
          ? `Connected to local Mailpit SMTP (${this.cfg.smtpHost}:${this.cfg.smtpPort}). Emails are captured locally for inspection and not delivered externally.`
          : `Connected to ${this.providerType.toUpperCase()} SMTP (${this.cfg.smtpHost}:${this.cfg.smtpPort}).`;
      return {
        ok: true,
        configured: true,
        provider: this.providerType,
        transportName: this.name,
        host: this.cfg.smtpHost,
        port: this.cfg.smtpPort,
        detail,
      };
    } catch (err: any) {
      return {
        ok: false,
        configured: true,
        provider: this.providerType,
        transportName: this.name,
        host: this.cfg.smtpHost,
        port: this.cfg.smtpPort,
        detail: redactEmailSecret(
          err || `SMTP verify failed for ${this.cfg.smtpHost}:${this.cfg.smtpPort}`
        ),
      };
    }
  }
}

class HookEmailTransport implements EmailTransport {
  readonly providerType: EmailProviderType = 'test';
  readonly name = 'test-hook';
  private readonly fn: TestEmailTransportFn;
  private readonly defaultFrom: string;

  constructor(fn: TestEmailTransportFn, defaultFrom: string) {
    this.fn = fn;
    this.defaultFrom = defaultFrom;
  }

  async sendMail(message: OutgoingEmailMessage): Promise<TransportSendResult> {
    const res = await this.fn({
      ...message,
      from: message.from || this.defaultFrom,
    });
    return {
      messageId: (res && res.messageId) || `test_${Date.now()}`,
      accepted: [message.to],
      rejected: [],
      provider: 'test',
      transportName: this.name,
    };
  }

  async verifyConnection(): Promise<TransportHealthResult> {
    return {
      ok: true,
      configured: true,
      provider: 'test',
      transportName: this.name,
      detail: 'In-process test email transport active.',
    };
  }
}

class EmailTransportManager {
  private testHook: TestEmailTransportFn | null = null;
  private cachedSignature = '';
  private cachedSmtpTransport: NodemailerSmtpTransport | null = null;
  private cachedGmailSig = '';
  private cachedGmailTransport: NodemailerSmtpTransport | null = null;
  private cachedMailpitSig = '';
  private cachedMailpitTransport: NodemailerSmtpTransport | null = null;

  setTestTransport(fn: TestEmailTransportFn | null) {
    if (process.env.KM_NO_LISTEN !== '1') {
      throw new Error('Test email transport can only be set when KM_NO_LISTEN=1');
    }
    this.testHook = fn;
  }

  hasTestTransport(): boolean {
    return Boolean(this.testHook);
  }

  resolveGmailSmtpTransport(cfg: EmailRuntimeConfig): EmailTransport | null {
    if (this.testHook) {
      return new HookEmailTransport(this.testHook, cfg.from);
    }
    if (!cfg.configured || cfg.provider !== 'gmail_smtp') {
      return null;
    }
    const sig = `${cfg.smtpHost}:${cfg.smtpPort}:${cfg.smtpSecure}:${cfg.smtpUser}:${cfg.smtpPass}`;
    if (!this.cachedGmailTransport || this.cachedGmailSig !== sig) {
      this.cachedGmailTransport = new NodemailerSmtpTransport(cfg);
      this.cachedGmailSig = sig;
    }
    return this.cachedGmailTransport;
  }

  resolveMailpitTransport(cfg: EmailRuntimeConfig): EmailTransport | null {
    if (this.testHook) {
      return new HookEmailTransport(this.testHook, cfg.from);
    }
    if (!cfg.configured || cfg.provider !== 'mailpit') {
      return null;
    }
    const sig = `${cfg.smtpHost}:${cfg.smtpPort}`;
    if (!this.cachedMailpitTransport || this.cachedMailpitSig !== sig) {
      this.cachedMailpitTransport = new NodemailerSmtpTransport(cfg);
      this.cachedMailpitSig = sig;
    }
    return this.cachedMailpitTransport;
  }

  resolveTransport(cfg: EmailRuntimeConfig = getEmailConfig()): EmailTransport | null {
    if (this.testHook) {
      return new HookEmailTransport(this.testHook, cfg.from);
    }
    if (!cfg.configured) {
      return null;
    }

    const sig = `${cfg.provider}:${cfg.smtpHost}:${cfg.smtpPort}:${cfg.smtpSecure}:${cfg.smtpUser}:${cfg.smtpPass}`;
    if (!this.cachedSmtpTransport || this.cachedSignature !== sig) {
      this.cachedSmtpTransport = new NodemailerSmtpTransport(cfg);
      this.cachedSignature = sig;
    }
    return this.cachedSmtpTransport;
  }
}

export const emailTransportManager = new EmailTransportManager();
