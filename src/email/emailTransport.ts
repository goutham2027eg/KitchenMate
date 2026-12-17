import nodemailer from 'nodemailer';
import type Mail from 'nodemailer/lib/mailer/index.js';
import { EmailProviderType, EmailRuntimeConfig, getEmailConfig } from './emailConfig.js';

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
 * Nodemailer SMTP Transport abstraction supporting Mailpit (local dev),
 * Postfix (local MTA), or standard self-hosted SMTP relays with zero vendor lock-in.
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
      cfg.provider === 'mailpit'
        ? 'nodemailer-mailpit'
        : cfg.provider === 'postfix'
        ? 'nodemailer-postfix'
        : 'nodemailer-smtp';

    this.transporter = nodemailer.createTransport({
      host: cfg.smtpHost,
      port: cfg.smtpPort,
      secure: cfg.smtpSecure,
      auth: cfg.hasAuth ? { user: cfg.smtpUser, pass: cfg.smtpPass } : undefined,
      tls:
        cfg.provider === 'mailpit' || cfg.smtpHost === '127.0.0.1' || cfg.smtpHost === 'localhost'
          ? { rejectUnauthorized: false }
          : undefined,
      connectionTimeout: 8000,
      greetingTimeout: 8000,
      socketTimeout: 10000,
    });
  }

  async sendMail(message: OutgoingEmailMessage): Promise<TransportSendResult> {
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
  }

  async verifyConnection(): Promise<TransportHealthResult> {
    try {
      await this.transporter.verify();
      return {
        ok: true,
        configured: true,
        provider: this.providerType,
        transportName: this.name,
        host: this.cfg.smtpHost,
        port: this.cfg.smtpPort,
        detail:
          this.providerType === 'mailpit'
            ? `Connected to local Mailpit SMTP (${this.cfg.smtpHost}:${this.cfg.smtpPort}). Emails are captured locally for inspection and not delivered externally.`
            : `Connected to ${this.providerType.toUpperCase()} SMTP (${this.cfg.smtpHost}:${this.cfg.smtpPort}).`,
      };
    } catch (err: any) {
      return {
        ok: false,
        configured: true,
        provider: this.providerType,
        transportName: this.name,
        host: this.cfg.smtpHost,
        port: this.cfg.smtpPort,
        detail: err?.message || `SMTP verify failed for ${this.cfg.smtpHost}:${this.cfg.smtpPort}`,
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

  setTestTransport(fn: TestEmailTransportFn | null) {
    if (process.env.KM_NO_LISTEN !== '1') {
      throw new Error('Test email transport can only be set when KM_NO_LISTEN=1');
    }
    this.testHook = fn;
  }

  hasTestTransport(): boolean {
    return Boolean(this.testHook);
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
