import {
  escapeEmailHtml,
  getEmailConfig,
  getGmailSmtpConfig,
  redactEmailSecret,
  sanitizeEmailHeader,
} from '../email/emailConfig.js';
import { classifySmtpError } from '../email/emailRetry.js';
import { emailTransportManager, TestEmailTransportFn } from '../email/emailTransport.js';
import { gmailOAuthService } from './GmailOAuthService.js';
import { gmailSmtpService } from './GmailSmtpService.js';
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
  provider: 'gmail_smtp' | 'mailpit' | 'smtp' | 'postfix' | 'test' | 'none';
  from: string;
  reason?: string;
}

export type TestEmailTransport = TestEmailTransportFn;

function getAppBaseUrl(): string {
  return getEmailConfig().appBaseUrl;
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
  expired: {
    badge: 'Expired Alert',
    accent: '#DC2626',
    heading: 'Expired Product Alert',
    defaultActionLabel: 'Review Pantry',
    defaultPath: '/use-first',
  },
  medicine: {
    badge: 'Medicine Reminder',
    accent: '#0284C7',
    heading: 'Medicine Schedule Reminder',
    defaultActionLabel: 'View Reminders',
    defaultPath: '/notifications',
  },
  inventory: {
    badge: 'Pantry Update',
    accent: '#0D9488',
    heading: 'Kitchen Inventory Update',
    defaultActionLabel: 'View My Kitchen',
    defaultPath: '/kitchen',
  },
  low_stock: {
    badge: 'Low Stock Alert',
    accent: '#D97706',
    heading: 'Low Pantry Stock Notice',
    defaultActionLabel: 'Open Smart Cart',
    defaultPath: '/cart',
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
    heading: 'Smart Cart & Replenishment',
    defaultActionLabel: 'Review Smart Cart',
    defaultPath: '/cart',
  },
  order: {
    badge: 'Order Update',
    accent: '#0D9488',
    heading: 'Order & Restock Confirmation',
    defaultActionLabel: 'View My Kitchen',
    defaultPath: '/kitchen',
  },
  recipes: {
    badge: 'Rescue Recipe',
    accent: '#0D9488',
    heading: 'Recipe Match From Your Pantry',
    defaultActionLabel: 'Cook Recipe',
    defaultPath: '/food-rescue',
  },
  maya: {
    badge: 'Maya AI',
    accent: '#14B8A6',
    heading: 'Maya AI Kitchen Alert',
    defaultActionLabel: 'Open Kitchen Mate',
    defaultPath: '/kitchen',
  },
  announcement: {
    badge: 'Announcement',
    accent: '#4F46E5',
    heading: 'Kitchen Mate Announcement',
    defaultActionLabel: 'Open Notification Center',
    defaultPath: '/notifications',
  },
  system: {
    badge: 'System Update',
    accent: '#475569',
    heading: 'Kitchen Mate System Notice',
    defaultActionLabel: 'Open Notification Center',
    defaultPath: '/notifications',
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
  setTestTransport(fn: TestEmailTransport | null) {
    emailTransportManager.setTestTransport(fn);
  }

  getProviderStatus(): EmailProviderStatus {
    const cfg = getEmailConfig();
    if (emailTransportManager.hasTestTransport()) {
      return { configured: true, provider: 'test', from: cfg.from };
    }
    return {
      configured: cfg.configured,
      provider: cfg.provider,
      from: cfg.from,
      reason: cfg.reason,
    };
  }

  renderExpiryNotificationEmail(params: {
    notification: NotificationRecord;
    unsubscribeUrl: string | null;
  }): { subject: string; html: string; text: string } {
    const n = params.notification;
    const baseUrl = getAppBaseUrl();
    const itemId = n.metadata?.item_id ?? n.source_entity_id;
    const itemName = String(n.metadata?.item_name || n.title).trim();
    const expiryDate = String(n.metadata?.expiry_date || 'Check inventory').trim();
    const daysLeft =
      n.metadata?.days_left !== undefined && n.metadata?.days_left !== null
        ? Number(n.metadata.days_left)
        : null;
    const remainingText =
      daysLeft === null
        ? 'See product details'
        : daysLeft < 0
        ? `Expired ${Math.abs(daysLeft)} day${Math.abs(daysLeft) === 1 ? '' : 's'} ago`
        : daysLeft === 0
        ? 'Expires today'
        : daysLeft === 1
        ? '1 day'
        : `${daysLeft} days`;
    const subjectLine =
      daysLeft === 1
        ? `Your ${itemName} expires tomorrow!`
        : daysLeft === 0
        ? `Your ${itemName} expires today!`
        : daysLeft !== null && daysLeft < 0
        ? `Expired alert: ${itemName}`
        : `Expiry reminder: ${itemName} (${remainingText} left)`;

    const relPath =
      n.action_url && n.action_url.startsWith('/')
        ? n.action_url
        : itemId
        ? `${daysLeft !== null && daysLeft <= 0 ? '/food-rescue' : '/use-first'}?item=${encodeURIComponent(String(itemId))}`
        : '/use-first';
    const actionUrl = `${baseUrl}${relPath}`;
    const accent = daysLeft !== null && daysLeft <= 0 ? '#DC2626' : '#D97706';
    const subject = sanitizeEmailHeader(subjectLine, 180);

    const unsubHtml = params.unsubscribeUrl
      ? `<p style="margin:12px 0 0;font-size:12px;color:#64748B;">Manage expiry alerts: <a href="${escapeEmailHtml(params.unsubscribeUrl)}" style="color:#0D9488;text-decoration:underline;">Unsubscribe</a> or <a href="${escapeEmailHtml(baseUrl)}/notifications/settings" style="color:#0D9488;text-decoration:underline;">Notification Settings</a>.</p>`
      : '';

    const html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"></head>
<body style="margin:0;padding:0;background-color:#F1F5F9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#0F172A;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#F1F5F9;padding:28px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:580px;background-color:#FFFFFF;border:1px solid #E2E8F0;border-radius:16px;overflow:hidden;">
          <tr>
            <td style="background-color:#0F172A;padding:20px 28px;border-bottom:3px solid ${accent};">
              <div style="font-size:12px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:#5EEAD4;">Kitchen Mate</div>
              <div style="font-size:19px;font-weight:700;color:#F8FAFC;margin-top:4px;">Smart Product Expiry Alert</div>
            </td>
          </tr>
          <tr>
            <td style="padding:28px;">
              <p style="margin:0 0 12px;font-size:15px;color:#334155;">Hi,</p>
              <p style="margin:0 0 16px;font-size:15px;line-height:1.55;color:#334155;">Your kitchen inventory has an upcoming expiry alert.</p>
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#F8FAFC;border:1px solid #E2E8F0;border-radius:12px;margin:0 0 20px;">
                <tr>
                  <td style="padding:12px 16px;border-bottom:1px solid #E2E8F0;font-size:13px;color:#64748B;width:40%;">Product</td>
                  <td style="padding:12px 16px;border-bottom:1px solid #E2E8F0;font-size:14px;font-weight:700;color:#0F172A;">${escapeEmailHtml(itemName)}</td>
                </tr>
                <tr>
                  <td style="padding:12px 16px;border-bottom:1px solid #E2E8F0;font-size:13px;color:#64748B;">Expiry date</td>
                  <td style="padding:12px 16px;border-bottom:1px solid #E2E8F0;font-size:14px;font-weight:600;color:#0F172A;">${escapeEmailHtml(expiryDate)}</td>
                </tr>
                <tr>
                  <td style="padding:12px 16px;font-size:13px;color:#64748B;">Remaining time</td>
                  <td style="padding:12px 16px;font-size:14px;font-weight:700;color:${accent};">${escapeEmailHtml(remainingText)}</td>
                </tr>
              </table>
              <p style="margin:0 0 20px;font-size:14px;line-height:1.55;color:#475569;">Please check and use the product appropriately.</p>
              <a href="${escapeEmailHtml(actionUrl)}" style="display:inline-block;padding:12px 22px;border-radius:10px;background-color:#0D9488;color:#FFFFFF;font-size:14px;font-weight:700;text-decoration:none;">Open Kitchen Mate Inventory</a>
            </td>
          </tr>
          <tr>
            <td style="padding:18px 28px;background-color:#F8FAFC;border-top:1px solid #E2E8F0;">
              <p style="margin:0;font-size:12px;color:#475569;">Sent via your Kitchen Mate notification settings.</p>
              ${unsubHtml}
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

    const text = [
      'Hi,',
      '',
      'Your kitchen inventory has an upcoming expiry alert.',
      '',
      `Product: ${itemName}`,
      `Expiry date: ${expiryDate}`,
      `Remaining time: ${remainingText}`,
      '',
      'Please check and use the product appropriately.',
      `Open Kitchen Mate to view your inventory: ${actionUrl}`,
      '',
      ...(params.unsubscribeUrl
        ? [`Unsubscribe: ${params.unsubscribeUrl}`, `Manage preferences: ${baseUrl}/notifications/settings`]
        : []),
    ].join('\n');

    return { subject, html, text };
  }

  renderSingleNotificationEmail(params: {
    notification: NotificationRecord;
    unsubscribeUrl: string | null;
  }): { subject: string; html: string; text: string } {
    if (params.notification.category === 'expiry') {
      return this.renderExpiryNotificationEmail(params);
    }
    const n = params.notification;
    const meta = CATEGORY_META[n.category] || CATEGORY_META.inventory;
    const baseUrl = getAppBaseUrl();
    const relPath = n.action_url && n.action_url.startsWith('/') ? n.action_url : meta.defaultPath;
    const actionUrl = `${baseUrl}${relPath}`;
    const actionLabel = n.action_label || meta.defaultActionLabel;
    const subject = sanitizeEmailHeader(`[Kitchen Mate] ${n.title}`, 180);

    const unsubHtml =
      n.category === 'security' || !params.unsubscribeUrl
        ? `<p style="margin:12px 0 0;font-size:12px;color:#64748B;">This is a mandatory account security notification from Kitchen Mate.</p>`
        : `<p style="margin:12px 0 0;font-size:12px;color:#64748B;">Don't want ${escapeEmailHtml(meta.badge.toLowerCase())} emails? <a href="${escapeEmailHtml(params.unsubscribeUrl)}" style="color:#0D9488;text-decoration:underline;">Unsubscribe in one click</a> or <a href="${escapeEmailHtml(baseUrl)}/notifications/settings" style="color:#0D9488;text-decoration:underline;">manage notification preferences</a>.</p>`;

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
              <div style="font-size:19px;font-weight:700;color:#F8FAFC;margin-top:4px;">${escapeEmailHtml(meta.heading)}</div>
            </td>
          </tr>
          <tr>
            <td style="padding:28px;">
              <div style="display:inline-block;padding:4px 10px;border-radius:6px;background-color:#F0FDFA;border:1px solid #99F6E4;color:#0F766E;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;">${escapeEmailHtml(meta.badge)} · ${escapeEmailHtml(n.priority.toUpperCase())}</div>
              <h1 style="margin:14px 0 10px;font-size:20px;line-height:1.35;color:#0F172A;">${escapeEmailHtml(n.title)}</h1>
              <p style="margin:0 0 22px;font-size:15px;line-height:1.6;color:#334155;">${escapeEmailHtml(n.message)}</p>
              <a href="${escapeEmailHtml(actionUrl)}" style="display:inline-block;padding:12px 22px;border-radius:10px;background-color:#0D9488;color:#FFFFFF;font-size:14px;font-weight:700;text-decoration:none;">${escapeEmailHtml(actionLabel)}</a>
            </td>
          </tr>
          <tr>
            <td style="padding:18px 28px;background-color:#F8FAFC;border-top:1px solid #E2E8F0;">
              <p style="margin:0;font-size:12px;color:#475569;">Sent by Kitchen Mate Local Email Infrastructure.</p>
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
    const subject = sanitizeEmailHeader(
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
            <div style="font-size:11px;font-weight:700;text-transform:uppercase;color:${meta.accent};">${escapeEmailHtml(meta.badge)}</div>
            <div style="font-size:15px;font-weight:700;color:#0F172A;margin:4px 0;">${escapeEmailHtml(it.title)}</div>
            <div style="font-size:13.5px;color:#475569;line-height:1.5;">${escapeEmailHtml(it.message)}</div>
            <div style="margin-top:8px;"><a href="${escapeEmailHtml(href)}" style="font-size:12.5px;font-weight:700;color:#0D9488;text-decoration:none;">${escapeEmailHtml(it.action_label || meta.defaultActionLabel)} →</a></div>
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
                <a href="${escapeEmailHtml(baseUrl)}/notifications" style="display:inline-block;padding:11px 20px;border-radius:10px;background-color:#0D9488;color:#FFFFFF;font-size:13.5px;font-weight:700;text-decoration:none;">Open Notification Center</a>
              </div>
            </td>
          </tr>
          <tr>
            <td style="padding:16px 28px;background-color:#F8FAFC;border-top:1px solid #E2E8F0;font-size:12px;color:#64748B;">
              <a href="${escapeEmailHtml(params.unsubscribeUrl)}" style="color:#0D9488;">Unsubscribe</a> · <a href="${escapeEmailHtml(baseUrl)}/notifications/settings" style="color:#0D9488;">Notification Settings</a>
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

  resolveRecipientForSession(sessionId: string): {
    recipient: string | null;
    reason?: string;
    isVerifiedCustom?: boolean;
  } {
    const prefs = notificationPreferenceService.ensurePreferences(sessionId);
    // Explicit custom notification recipient requires OTP verification before receiving emails
    if (prefs.custom_recipient_email) {
      if (prefs.custom_recipient_verified && isValidEmailAddress(prefs.custom_recipient_email)) {
        return { recipient: prefs.custom_recipient_email, isVerifiedCustom: true };
      }
      return {
        recipient: null,
        reason: 'Custom notification recipient must be verified via OTP before receiving emails.',
      };
    }

    if (prefs.email && isValidEmailAddress(prefs.email)) {
      return { recipient: prefs.email };
    }

    const connectedGmail = gmailOAuthService.getConnectedEmail(sessionId);
    if (connectedGmail && isValidEmailAddress(connectedGmail)) {
      return { recipient: connectedGmail };
    }

    const gmailCfg = getGmailSmtpConfig();
    if (gmailCfg.configured && isValidEmailAddress(gmailCfg.user)) {
      return { recipient: gmailCfg.user };
    }
    return { recipient: null, reason: 'No valid recipient email address is configured for this session.' };
  }

  async sendNotificationEmail(
    notification: NotificationRecord,
    digestItems?: NotificationRecord[]
  ): Promise<DeliveryAttemptResult> {
    const prefs = notificationPreferenceService.ensurePreferences(notification.session_id);
    const resolvedRec = this.resolveRecipientForSession(notification.session_id);
    const recipient = resolvedRec.recipient;

    if (!recipient || !isValidEmailAddress(recipient)) {
      return {
        ok: false,
        status: 'suppressed',
        provider: 'none',
        retryable: false,
        errorCode: 'MISSING_OR_UNVERIFIED_EMAIL',
        errorMessage: resolvedRec.reason || 'No valid recipient email address is configured for this session.',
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

    // Priority 1: Gmail API via incremental OAuth2 (reusing user's existing Google account)
    const gmailApiConnected = gmailOAuthService.isConnected(notification.session_id);
    const useGmailApi =
      !emailTransportManager.hasTestTransport() &&
      (prefs.email_sender_mode === 'gmail_api' ||
        (prefs.email_sender_mode === 'auto' && gmailApiConnected));

    if (useGmailApi) {
      const apiOut = await gmailOAuthService.sendEmail({
        sessionId: notification.session_id,
        to: recipient,
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
        headers,
      });
      return {
        ok: apiOut.ok,
        status: apiOut.status,
        provider: apiOut.provider,
        providerMessageId: apiOut.messageId || null,
        recipient,
        retryable: apiOut.retryable,
        errorCode: apiOut.errorCode || null,
        errorMessage: apiOut.errorMessage || null,
      };
    }

    // Priority 2: Free Gmail SMTP (Nodemailer + Google App Password) vs local Mailpit dev transport
    const gmailCfg = getGmailSmtpConfig();
    const useGmailSmtp =
      !emailTransportManager.hasTestTransport() &&
      (prefs.email_sender_mode === 'gmail_smtp' ||
        (prefs.email_sender_mode === 'auto' && gmailCfg.configured));

    if (useGmailSmtp) {
      const smtpOut = await gmailSmtpService.sendEmail({
        sessionId: notification.session_id,
        to: recipient,
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
        headers,
      });
      return {
        ok: smtpOut.ok,
        status: smtpOut.status,
        provider: smtpOut.provider,
        providerMessageId: smtpOut.messageId || null,
        recipient,
        retryable: smtpOut.retryable,
        errorCode: smtpOut.errorCode || null,
        errorMessage: smtpOut.errorMessage || null,
      };
    }

    // Local dev Mailpit / configured SMTP / test transport path
    const transport = emailTransportManager.resolveTransport();
    const status = this.getProviderStatus();
    if (!status.configured || !transport) {
      return {
        ok: false,
        status: 'skipped_unconfigured',
        provider: status.provider,
        recipient,
        retryable: false,
        errorCode: 'EMAIL_PROVIDER_UNCONFIGURED',
        errorMessage:
          status.reason ||
          'Email provider is not configured. Set EMAIL_USER and EMAIL_PASS for Gmail SMTP, or EMAIL_PROVIDER=mailpit for local dev.',
      };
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
      const sentInfo = await transport.sendMail(message);
      return {
        ok: true,
        status: 'sent',
        provider: sentInfo.provider,
        providerMessageId: sentInfo.messageId || null,
        recipient,
        retryable: false,
      };
    } catch (err: any) {
      const classified = classifySmtpError({
        code: err?.code,
        responseCode: err?.responseCode,
        message: redactEmailSecret(err),
      });
      return {
        ok: false,
        status: classified.status,
        provider: status.provider,
        recipient,
        retryable: classified.retryable,
        errorCode: classified.errorCode,
        errorMessage: classified.errorMessage,
      };
    }
  }
}

export const notificationEmailService = new NotificationEmailService();
