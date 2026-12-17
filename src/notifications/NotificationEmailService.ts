import nodemailer from 'nodemailer';
import {
  isValidEmailAddress,
  notificationPreferenceService,
} from './NotificationPreferenceService.js';
import { DeliveryAttemptResult, NotificationCategory, NotificationRecord } from './types.js';

export interface EmailMessagePayload {
  to: string;
  from: string;
  subject: string;
  html: string;
  text: string;
  headers?: Record<string, string>;
}

export interface EmailProviderStatus {
  configured: boolean;
  provider: 'resend' | 'smtp' | 'test' | 'none';
  from: string;
  reason?: string;
}

export type TestEmailTransport = (
  msg: EmailMessagePayload
) => Promise<{ messageId?: string }>;

function escapeHtml(raw: unknown): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeHeader(raw: unknown, maxLen = 200): string {
  return String(raw ?? '')
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function getAppBaseUrl(): string {
  const base = (process.env.APP_BASE_URL || 'http://localhost:3000').trim();
  return base.replace(/\/+$/, '');
}

const CATEGORY_META: Record<
  NotificationCategory,
  { badge: string; accent: string; heading: string; defaultActionLabel: string; defaultPath: string }
> = {
  expiry: {
    badge: 'Expiry Alert',
    accent: '#D97706',
    heading: 'Pantry Expiry Notice',
    defaultActionLabel: 'Open Use First',
    defaultPath: '/use-first',
  },
  inventory: {
    badge: 'Pantry Update',
    accent: '#0D9488',
    heading: 'Kitchen Inventory Update',
    defaultActionLabel: 'View My Kitchen',
    defaultPath: '/kitchen',
  },
  use_first: {
    badge: 'Use First Priority',
    accent: '#D97706',
    heading: 'Use First Recommendation',
    defaultActionLabel: 'View Use First',
    defaultPath: '/use-first',
  },
  food_rescue: {
    badge: 'Food Rescue',
    accent: '#0D9488',
    heading: 'Rescue Surplus Ingredients',
    defaultActionLabel: 'Open Food Rescue',
    defaultPath: '/food-rescue',
  },
  shopping: {
    badge: 'Smart Cart',
    accent: '#0F766E',
    heading: 'Smart Cart & Low Stock Alert',
    defaultActionLabel: 'Review Smart Cart',
    defaultPath: '/cart',
  },
  recipes: {
    badge: 'Rescue Recipe',
    accent: '#0D9488',
    heading: 'Recipe Match From Your Pantry',
    defaultActionLabel: 'Cook Recipe',
    defaultPath: '/food-rescue',
  },
  maya: {
    badge: 'Smart Kitchen',
    accent: '#14B8A6',
    heading: 'Smart Kitchen Alerts',
    defaultActionLabel: 'Open Kitchen Mate',
    defaultPath: '/kitchen',
  },
  security: {
    badge: 'Security Alert',
    accent: '#DC2626',
    heading: 'Account Security Notification',
    defaultActionLabel: 'Review Settings',
    defaultPath: '/notifications/settings',
  },
};

class NotificationEmailService {
  private testTransport: TestEmailTransport | null = null;

  setTestTransport(fn: TestEmailTransport | null) {
    if (process.env.KM_NO_LISTEN !== '1') {
      throw new Error('Test email transport can only be set when KM_NO_LISTEN=1');
    }
    this.testTransport = fn;
  }

  getProviderStatus(): EmailProviderStatus {
    const from = sanitizeHeader(
      process.env.EMAIL_FROM || 'Kitchen Mate <notifications@kitchenmate.app>',
      160
    );

    if (this.testTransport) {
      return { configured: true, provider: 'test', from };
    }

    const explicit = (process.env.EMAIL_PROVIDER || '').trim().toLowerCase();
    const resendKey = (process.env.RESEND_API_KEY || '').trim();
    const smtpHost = (process.env.SMTP_HOST || '').trim();

    if (explicit === 'none') {
      return {
        configured: false,
        provider: 'none',
        from,
        reason: 'EMAIL_PROVIDER is set to none.',
      };
    }

    if (explicit === 'resend' || (!explicit && resendKey)) {
      if (!resendKey) {
        return {
          configured: false,
          provider: 'none',
          from,
          reason: 'EMAIL_PROVIDER=resend requires RESEND_API_KEY.',
        };
      }
      return { configured: true, provider: 'resend', from };
    }

    if (explicit === 'smtp' || (!explicit && smtpHost)) {
      if (!smtpHost) {
        return {
          configured: false,
          provider: 'none',
          from,
          reason: 'EMAIL_PROVIDER=smtp requires SMTP_HOST.',
        };
      }
      return { configured: true, provider: 'smtp', from };
    }

    return {
      configured: false,
      provider: 'none',
      from,
      reason: 'No transactional email provider configured (set RESEND_API_KEY or SMTP_HOST).',
    };
  }

  renderSingleNotificationEmail(params: {
    notification: NotificationRecord;
    unsubscribeUrl: string | null;
  }): { subject: string; html: string; text: string } {
    const n = params.notification;
    const meta = CATEGORY_META[n.category] || CATEGORY_META.inventory;
    const baseUrl = getAppBaseUrl();
    const relPath = n.action_url && n.action_url.startsWith('/') ? n.action_url : meta.defaultPath;
    const actionUrl = `${baseUrl}${relPath}`;
    const actionLabel = n.action_label || meta.defaultActionLabel;
    const subject = sanitizeHeader(`[Kitchen Mate] ${n.title}`, 180);

    const unsubHtml =
      n.category === 'security' || !params.unsubscribeUrl
        ? `<p style="margin:12px 0 0;font-size:12px;color:#64748B;">This is a mandatory account security notification from Kitchen Mate.</p>`
        : `<p style="margin:12px 0 0;font-size:12px;color:#64748B;">Don't want ${escapeHtml(meta.badge.toLowerCase())} emails? <a href="${escapeHtml(params.unsubscribeUrl)}" style="color:#0D9488;text-decoration:underline;">Unsubscribe in one click</a> or <a href="${escapeHtml(baseUrl)}/notifications/settings" style="color:#0D9488;text-decoration:underline;">manage notification preferences</a>.</p>`;

    const html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"></head>
<body style="margin:0;padding:0;background-color:#F1F5F9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#0F172A;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#F1F5F9;padding:28px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:580px;background-color:#FFFFFF;border:1px solid #E2E8F0;border-radius:16px;overflow:hidden;">
          <tr>
            <td style="background-color:#0F172A;padding:20px 28px;border-bottom:3px solid ${meta.accent};">
              <div style="font-size:12px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:#5EEAD4;">Kitchen Mate</div>
              <div style="font-size:19px;font-weight:700;color:#F8FAFC;margin-top:4px;">${escapeHtml(meta.heading)}</div>
            </td>
          </tr>
          <tr>
            <td style="padding:28px;">
              <div style="display:inline-block;padding:4px 10px;border-radius:6px;background-color:#F0FDFA;border:1px solid #99F6E4;color:#0F766E;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;">${escapeHtml(meta.badge)} · ${escapeHtml(n.priority.toUpperCase())}</div>
              <h1 style="margin:14px 0 10px;font-size:20px;line-height:1.35;color:#0F172A;">${escapeHtml(n.title)}</h1>
              <p style="margin:0 0 22px;font-size:15px;line-height:1.6;color:#334155;">${escapeHtml(n.message)}</p>
              <a href="${escapeHtml(actionUrl)}" style="display:inline-block;padding:12px 22px;border-radius:10px;background-color:#0D9488;color:#FFFFFF;font-size:14px;font-weight:700;text-decoration:none;">${escapeHtml(actionLabel)}</a>
            </td>
          </tr>
          <tr>
            <td style="padding:18px 28px;background-color:#F8FAFC;border-top:1px solid #E2E8F0;">
              <p style="margin:0;font-size:12px;color:#475569;">Sent by Kitchen Mate Smart Pantry &amp; Food Safety Engine.</p>
              ${unsubHtml}
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

    const textLines = [
      `Kitchen Mate — ${meta.heading}`,
      `[${meta.badge} | ${n.priority.toUpperCase()}]`,
      '',
      n.title,
      n.message,
      '',
      `${actionLabel}: ${actionUrl}`,
      '',
      n.category === 'security' || !params.unsubscribeUrl
        ? 'This is a mandatory account security notification from Kitchen Mate.'
        : `Unsubscribe: ${params.unsubscribeUrl}\nManage preferences: ${baseUrl}/notifications/settings`,
    ];

    return { subject, html, text: textLines.join('\n') };
  }

  renderDigestEmail(params: {
    items: NotificationRecord[];
    unsubscribeUrl: string;
  }): { subject: string; html: string; text: string } {
    const baseUrl = getAppBaseUrl();
    const subject = sanitizeHeader(
      `[Kitchen Mate] Your Daily Kitchen Digest (${params.items.length} update${params.items.length === 1 ? '' : 's'})`,
      180
    );

    const rowsHtml = params.items
      .map((it) => {
        const meta = CATEGORY_META[it.category] || CATEGORY_META.inventory;
        const href = `${baseUrl}${it.action_url && it.action_url.startsWith('/') ? it.action_url : meta.defaultPath}`;
        return `
        <tr>
          <td style="padding:14px 0;border-bottom:1px solid #E2E8F0;">
            <div style="font-size:11px;font-weight:700;text-transform:uppercase;color:${meta.accent};">${escapeHtml(meta.badge)}</div>
            <div style="font-size:15px;font-weight:700;color:#0F172A;margin:4px 0;">${escapeHtml(it.title)}</div>
            <div style="font-size:13.5px;color:#475569;line-height:1.5;">${escapeHtml(it.message)}</div>
            <div style="margin-top:8px;"><a href="${escapeHtml(href)}" style="font-size:12.5px;font-weight:700;color:#0D9488;text-decoration:none;">${escapeHtml(it.action_label || meta.defaultActionLabel)} →</a></div>
          </td>
        </tr>`;
      })
      .join('');

    const html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"></head>
<body style="margin:0;padding:0;background-color:#F1F5F9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#0F172A;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#F1F5F9;padding:28px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;background-color:#FFFFFF;border:1px solid #E2E8F0;border-radius:16px;overflow:hidden;">
          <tr>
            <td style="background-color:#0F172A;padding:20px 28px;border-bottom:3px solid #0D9488;">
              <div style="font-size:12px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:#5EEAD4;">Kitchen Mate Digest</div>
              <div style="font-size:19px;font-weight:700;color:#F8FAFC;margin-top:4px;">Your Kitchen Summary (${params.items.length})</div>
            </td>
          </tr>
          <tr>
            <td style="padding:18px 28px;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0">${rowsHtml}</table>
              <div style="margin-top:20px;">
                <a href="${escapeHtml(baseUrl)}/notifications" style="display:inline-block;padding:11px 20px;border-radius:10px;background-color:#0D9488;color:#FFFFFF;font-size:13.5px;font-weight:700;text-decoration:none;">Open Notification Center</a>
              </div>
            </td>
          </tr>
          <tr>
            <td style="padding:16px 28px;background-color:#F8FAFC;border-top:1px solid #E2E8F0;font-size:12px;color:#64748B;">
              <a href="${escapeHtml(params.unsubscribeUrl)}" style="color:#0D9488;">Unsubscribe</a> · <a href="${escapeHtml(baseUrl)}/notifications/settings" style="color:#0D9488;">Notification Settings</a>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

    const text = [
      `Kitchen Mate — Daily Kitchen Digest (${params.items.length} updates)`,
      '',
      ...params.items.map(
        (it) =>
          `- [${it.category.toUpperCase()}] ${it.title}: ${it.message} (${baseUrl}${it.action_url || '/notifications'})`
      ),
      '',
      `Open Notification Center: ${baseUrl}/notifications`,
      `Unsubscribe: ${params.unsubscribeUrl}`,
    ].join('\n');

    return { subject, html, text };
  }

  async sendNotificationEmail(
    notification: NotificationRecord,
    digestItems?: NotificationRecord[]
  ): Promise<DeliveryAttemptResult> {
    const prefs = notificationPreferenceService.ensurePreferences(notification.session_id);
    const recipient = prefs.email;

    if (!recipient || !isValidEmailAddress(recipient)) {
      return {
        ok: false,
        status: 'suppressed',
        provider: 'none',
        retryable: false,
        errorCode: 'MISSING_OR_INVALID_EMAIL',
        errorMessage: 'No valid recipient email address is configured for this session.',
      };
    }

    if (prefs.email_unsubscribed && notification.category !== 'security') {
      return {
        ok: false,
        status: 'suppressed',
        provider: 'none',
        recipient,
        retryable: false,
        errorCode: 'USER_UNSUBSCRIBED',
        errorMessage: 'Recipient unsubscribed from non-security emails.',
      };
    }

    const status = this.getProviderStatus();
    if (!status.configured) {
      return {
        ok: false,
        status: 'skipped_unconfigured',
        provider: status.provider,
        recipient,
        retryable: false,
        errorCode: 'EMAIL_PROVIDER_UNCONFIGURED',
        errorMessage: status.reason || 'Email provider is not configured.',
      };
    }

    const baseUrl = getAppBaseUrl();
    const unsubToken =
      notification.category === 'security'
        ? null
        : notificationPreferenceService.createUnsubscribeToken(
            notification.session_id,
            digestItems && digestItems.length > 1 ? 'all' : notification.category
          );
    const unsubscribeUrl = unsubToken
      ? `${baseUrl}/api/notifications/unsubscribe?token=${encodeURIComponent(unsubToken)}`
      : null;

    const rendered =
      digestItems && digestItems.length > 1 && unsubscribeUrl
        ? this.renderDigestEmail({ items: digestItems, unsubscribeUrl })
        : this.renderSingleNotificationEmail({ notification, unsubscribeUrl });

    const headers: Record<string, string> = {};
    if (unsubscribeUrl) {
      headers['List-Unsubscribe'] = `<${unsubscribeUrl}>`;
      headers['List-Unsubscribe-Post'] = 'List-Unsubscribe=One-Click';
    }

    const message: EmailMessagePayload = {
      to: recipient,
      from: status.from,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      headers,
    };

    try {
      if (this.testTransport) {
        const res = await this.testTransport(message);
        return {
          ok: true,
          status: 'sent',
          provider: 'test',
          providerMessageId: res?.messageId || `test_${Date.now()}`,
          recipient,
          retryable: false,
        };
      }

      if (status.provider === 'resend') {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 10_000);
        try {
          const resp = await fetch('https://api.resend.com/emails', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              from: message.from,
              to: [message.to],
              subject: message.subject,
              html: message.html,
              text: message.text,
              headers: message.headers,
            }),
            signal: controller.signal,
          });
          const body = (await resp.json().catch(() => ({}))) as Record<string, any>;
          if (!resp.ok) {
            const retryable = resp.status === 429 || resp.status >= 500;
            return {
              ok: false,
              status: retryable ? 'retrying' : 'failed',
              provider: 'resend',
              recipient,
              retryable,
              errorCode: `RESEND_HTTP_${resp.status}`,
              errorMessage: sanitizeHeader(body?.message || body?.error || `HTTP ${resp.status}`, 240),
            };
          }
          return {
            ok: true,
            status: 'sent',
            provider: 'resend',
            providerMessageId: body?.id ? String(body.id) : null,
            recipient,
            retryable: false,
          };
        } finally {
          clearTimeout(timer);
        }
      }

      // SMTP via Nodemailer
      const port = Number(process.env.SMTP_PORT || 587) || 587;
      const secure = process.env.SMTP_SECURE === 'true' || port === 465;
      const user = (process.env.SMTP_USER || '').trim();
      const pass = (process.env.SMTP_PASS || '').trim();

      const transporter = nodemailer.createTransport({
        host: process.env.SMTP_HOST,
        port,
        secure,
        auth: user && pass ? { user, pass } : undefined,
        connectionTimeout: 8000,
        greetingTimeout: 8000,
        socketTimeout: 10000,
      });

      const info = await transporter.sendMail({
        from: message.from,
        to: message.to,
        subject: message.subject,
        html: message.html,
        text: message.text,
        headers: message.headers,
      });

      return {
        ok: true,
        status: 'sent',
        provider: 'smtp',
        providerMessageId: info.messageId || null,
        recipient,
        retryable: false,
      };
    } catch (err: any) {
      const code = String(err?.code || err?.responseCode || 'EMAIL_SEND_ERROR');
      const responseCode = Number(err?.responseCode || 0);
      const nonRetryableSmtp = responseCode >= 500 && responseCode < 600 && responseCode !== 503;
      return {
        ok: false,
        status: nonRetryableSmtp ? 'failed' : 'retrying',
        provider: status.provider,
        recipient,
        retryable: !nonRetryableSmtp,
        errorCode: code,
        errorMessage: sanitizeHeader(err?.message || 'Email delivery error', 240),
      };
    }
  }
}

export const notificationEmailService = new NotificationEmailService();
