import { escapeEmailHtml, getEmailConfig, sanitizeEmailHeader } from './emailConfig.js';

export type EmailTemplateType =
  | 'welcome'
  | 'otp'
  | 'password_reset'
  | 'order_confirmation'
  | 'food_rescue'
  | 'security'
  | 'notification'
  | 'digest';

export interface RenderedEmailContent {
  subject: string;
  html: string;
  text: string;
}

export interface EmailLayoutParams {
  badge: string;
  heading: string;
  accent?: string;
  title: string;
  bodyHtml: string;
  bodyText: string;
  ctaLabel?: string;
  ctaUrl?: string;
  footerHtml?: string;
  footerText?: string;
}

export function renderEmailLayout(params: EmailLayoutParams): { html: string; text: string } {
  const cfg = getEmailConfig();
  const accent = params.accent || '#0D9488';
  const baseUrl = cfg.appBaseUrl;

  const ctaHtml =
    params.ctaLabel && params.ctaUrl
      ? `<div style="margin-top:22px;"><a href="${escapeEmailHtml(params.ctaUrl)}" style="display:inline-block;padding:12px 22px;border-radius:10px;background-color:${escapeEmailHtml(accent)};color:#FFFFFF;font-size:14px;font-weight:700;text-decoration:none;">${escapeEmailHtml(params.ctaLabel)}</a></div>`
      : '';

  const defaultFooterHtml =
    `<p style="margin:0;font-size:12px;color:#475569;">Sent by Kitchen Mate Local Email Infrastructure.</p>` +
    (cfg.provider === 'mailpit'
      ? `<p style="margin:6px 0 0;font-size:11.5px;color:#64748B;">Development capture mode (Mailpit local SMTP) — messages are inspected locally and not delivered externally.</p>`
      : '');

  const html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"></head>
<body style="margin:0;padding:0;background-color:#F1F5F9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#0F172A;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#F1F5F9;padding:28px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:580px;background-color:#FFFFFF;border:1px solid #E2E8F0;border-radius:16px;overflow:hidden;">
          <tr>
            <td style="background-color:#0F172A;padding:20px 28px;border-bottom:3px solid ${escapeEmailHtml(accent)};">
              <div style="font-size:12px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:#5EEAD4;">Kitchen Mate</div>
              <div style="font-size:19px;font-weight:700;color:#F8FAFC;margin-top:4px;">${escapeEmailHtml(params.heading)}</div>
            </td>
          </tr>
          <tr>
            <td style="padding:28px;">
              <div style="display:inline-block;padding:4px 10px;border-radius:6px;background-color:#F0FDFA;border:1px solid #99F6E4;color:#0F766E;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;">${escapeEmailHtml(params.badge)}</div>
              <h1 style="margin:14px 0 12px;font-size:20px;line-height:1.35;color:#0F172A;">${escapeEmailHtml(params.title)}</h1>
              <div style="font-size:15px;line-height:1.6;color:#334155;">${params.bodyHtml}</div>
              ${ctaHtml}
            </td>
          </tr>
          <tr>
            <td style="padding:18px 28px;background-color:#F8FAFC;border-top:1px solid #E2E8F0;">
              ${params.footerHtml || defaultFooterHtml}
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  const textParts = [
    `Kitchen Mate — ${params.heading}`,
    `[${params.badge}] ${params.title}`,
    '',
    params.bodyText,
  ];
  if (params.ctaLabel && params.ctaUrl) {
    textParts.push('', `${params.ctaLabel}: ${params.ctaUrl}`);
  }
  textParts.push(
    '',
    params.footerText || `Kitchen Mate (${baseUrl}) — Local Email Infrastructure`
  );

  return { html, text: textParts.join('\n') };
}

export function renderWelcomeTemplate(params: {
  displayName?: string;
  email: string;
}): RenderedEmailContent {
  const cfg = getEmailConfig();
  const safeName = (params.displayName || 'Chef').trim() || 'Chef';
  const subject = sanitizeEmailHeader(`[Kitchen Mate] Welcome to your Smart Kitchen, ${safeName}`, 180);
  const bodyHtml = `
    <p style="margin:0 0 14px;">Hi ${escapeEmailHtml(safeName)},</p>
    <p style="margin:0 0 14px;">Your Kitchen Mate workspace (${escapeEmailHtml(params.email)}) is active. You can now track pantry expiry dates, plan low-waste meals, rescue surplus food, and manage your Smart Cart.</p>
    <ul style="margin:0;padding-left:20px;color:#334155;">
      <li>Live expiry tracking &amp; Use First recommendations</li>
      <li>Smart Cart replenishment &amp; restock checkout</li>
      <li>Local multi-channel alerts across In-App, Web Push, and Email</li>
    </ul>`;
  const bodyText = `Hi ${safeName},\n\nYour Kitchen Mate workspace (${params.email}) is active. Track pantry expiry dates, plan low-waste meals, rescue surplus food, and manage Smart Cart in one place.`;
  const layout = renderEmailLayout({
    badge: 'Welcome',
    heading: 'Welcome to Kitchen Mate',
    accent: '#0D9488',
    title: `Your smart pantry is ready, ${safeName}`,
    bodyHtml,
    bodyText,
    ctaLabel: 'Open My Kitchen',
    ctaUrl: `${cfg.appBaseUrl}/kitchen`,
  });
  return { subject, ...layout };
}

export function renderOtpTemplate(params: {
  code: string;
  expiresMinutes: number;
  purposeLabel?: string;
  email: string;
}): RenderedEmailContent {
  const purpose = params.purposeLabel || 'Email Verification';
  const subject = sanitizeEmailHeader(`[Kitchen Mate] Your ${purpose} Code`, 180);
  const bodyHtml = `
    <p style="margin:0 0 14px;">Use the verification code below to confirm <strong>${escapeEmailHtml(params.email)}</strong> in Kitchen Mate:</p>
    <div style="margin:18px 0;padding:16px 20px;border-radius:12px;background-color:#F0FDFA;border:1px dashed #0D9488;text-align:center;font-family:Consolas,monospace;font-size:28px;font-weight:800;letter-spacing:0.22em;color:#0F172A;">${escapeEmailHtml(params.code)}</div>
    <p style="margin:0;font-size:13.5px;color:#475569;">This code expires in <strong>${params.expiresMinutes} minutes</strong> and can only be used once. If you did not request this code, you can ignore this message.</p>`;
  const bodyText = `Verification code for ${params.email}: ${params.code}\nExpires in ${params.expiresMinutes} minutes. Do not share this code with anyone.`;
  const layout = renderEmailLayout({
    badge: 'OTP Verification',
    heading: purpose,
    accent: '#0D9488',
    title: 'Confirm your email address',
    bodyHtml,
    bodyText,
  });
  return { subject, ...layout };
}

export function renderPasswordResetTemplate(params: {
  code: string;
  resetUrl?: string;
  expiresMinutes: number;
  email: string;
}): RenderedEmailContent {
  const cfg = getEmailConfig();
  const subject = sanitizeEmailHeader('[Kitchen Mate] Password Reset Verification', 180);
  const resetUrl = params.resetUrl || `${cfg.appBaseUrl}/settings#account`;
  const bodyHtml = `
    <p style="margin:0 0 14px;">We received a password reset verification request for <strong>${escapeEmailHtml(params.email)}</strong>.</p>
    <div style="margin:18px 0;padding:14px 18px;border-radius:12px;background-color:#FEF2F2;border:1px solid #FECACA;text-align:center;font-family:Consolas,monospace;font-size:24px;font-weight:800;letter-spacing:0.18em;color:#991B1B;">${escapeEmailHtml(params.code)}</div>
    <p style="margin:0;font-size:13.5px;color:#475569;">Enter this reset code within <strong>${params.expiresMinutes} minutes</strong> to authorize your password update. If you did not request a password reset, please review your account security settings immediately.</p>`;
  const bodyText = `Password reset verification code for ${params.email}: ${params.code}\nExpires in ${params.expiresMinutes} minutes.\nManage account: ${resetUrl}`;
  const layout = renderEmailLayout({
    badge: 'Password Reset',
    heading: 'Account Recovery Verification',
    accent: '#DC2626',
    title: 'Verify your password reset request',
    bodyHtml,
    bodyText,
    ctaLabel: 'Open Account Settings',
    ctaUrl: resetUrl,
    footerHtml: `<p style="margin:0;font-size:12px;color:#64748B;">This is a mandatory account security email from Kitchen Mate.</p>`,
    footerText: 'This is a mandatory account security email from Kitchen Mate.',
  });
  return { subject, ...layout };
}

export function renderOrderConfirmationTemplate(params: {
  orderId: string;
  storeName: string;
  items: Array<{ name: string; quantity: number; unit: string; cost?: number }>;
  totalCost: number;
  restockedAt?: string;
}): RenderedEmailContent {
  const cfg = getEmailConfig();
  const subject = sanitizeEmailHeader(
    `[Kitchen Mate] Pantry Restock Confirmation (${params.items.length} item${params.items.length === 1 ? '' : 's'})`,
    180
  );
  const rowsHtml = params.items
    .slice(0, 20)
    .map(
      (it) => `<tr>
        <td style="padding:8px 0;border-bottom:1px solid #E2E8F0;font-size:13.5px;color:#0F172A;">${escapeEmailHtml(it.name)}</td>
        <td style="padding:8px 0;border-bottom:1px solid #E2E8F0;font-size:13.5px;color:#475569;text-align:right;">${escapeEmailHtml(`${it.quantity} ${it.unit}`)}</td>
        <td style="padding:8px 0;border-bottom:1px solid #E2E8F0;font-size:13.5px;color:#0F172A;text-align:right;">${it.cost ? `₹${Number(it.cost).toFixed(2)}` : '—'}</td>
      </tr>`
    )
    .join('');

  const bodyHtml = `
    <p style="margin:0 0 12px;">Order / Checkout <strong>#${escapeEmailHtml(params.orderId)}</strong> from <strong>${escapeEmailHtml(params.storeName)}</strong> has been confirmed and stocked into My Kitchen.</p>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:14px 0;">
      <thead>
        <tr>
          <th align="left" style="padding-bottom:6px;border-bottom:2px solid #CBD5E1;font-size:11px;text-transform:uppercase;color:#64748B;">Item</th>
          <th align="right" style="padding-bottom:6px;border-bottom:2px solid #CBD5E1;font-size:11px;text-transform:uppercase;color:#64748B;">Qty</th>
          <th align="right" style="padding-bottom:6px;border-bottom:2px solid #CBD5E1;font-size:11px;text-transform:uppercase;color:#64748B;">Subtotal</th>
        </tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table>
    <p style="margin:12px 0 0;font-size:14.5px;font-weight:700;color:#0F172A;">Estimated Total: ₹${Number(params.totalCost || 0).toFixed(2)}</p>`;

  const lines = params.items.slice(0, 20).map((it) => `- ${it.name}: ${it.quantity} ${it.unit}`);
  const bodyText = `Order / Checkout #${params.orderId} (${params.storeName}) confirmed:\n${lines.join('\n')}\nTotal: ₹${Number(params.totalCost || 0).toFixed(2)}`;

  const layout = renderEmailLayout({
    badge: 'Order Confirmation',
    heading: 'Smart Cart Restock Confirmed',
    accent: '#0F766E',
    title: `${params.items.length} item(s) added to My Kitchen`,
    bodyHtml,
    bodyText,
    ctaLabel: 'View My Kitchen',
    ctaUrl: `${cfg.appBaseUrl}/kitchen`,
  });
  return { subject, ...layout };
}

export function renderFoodRescueTemplate(params: {
  itemName: string;
  quantity: number;
  unit: string;
  rescueType: string;
  expiryDate?: string | null;
  impactNote?: string;
}): RenderedEmailContent {
  const cfg = getEmailConfig();
  const subject = sanitizeEmailHeader(`[Kitchen Mate] Food Rescue Recorded: ${params.itemName}`, 180);
  const bodyHtml = `
    <p style="margin:0 0 12px;">Great job preventing food waste! You recorded a food rescue action in Kitchen Mate:</p>
    <div style="padding:14px 16px;border-radius:10px;background-color:#F0FDFA;border:1px solid #99F6E4;margin:12px 0;">
      <div style="font-size:15px;font-weight:700;color:#0F172A;">${escapeEmailHtml(params.itemName)} — ${escapeEmailHtml(`${params.quantity} ${params.unit}`)}</div>
      <div style="font-size:13px;color:#0F766E;margin-top:4px;">Action: ${escapeEmailHtml(params.rescueType.toUpperCase())}${params.expiryDate ? ` · Expiry: ${escapeEmailHtml(params.expiryDate)}` : ''}</div>
    </div>
    <p style="margin:0;font-size:13.5px;color:#475569;">${escapeEmailHtml(params.impactNote || 'Your pantry sustainability score and waste-prevention metrics have been updated.')}</p>`;
  const bodyText = `Food Rescue Recorded: ${params.itemName} (${params.quantity} ${params.unit}) via ${params.rescueType}.${params.expiryDate ? ` Expiry: ${params.expiryDate}.` : ''}`;
  const layout = renderEmailLayout({
    badge: 'Food Rescue',
    heading: 'Zero-Waste Impact Update',
    accent: '#0D9488',
    title: `Rescued ${params.quantity} ${params.unit} of ${params.itemName}`,
    bodyHtml,
    bodyText,
    ctaLabel: 'Open Food Rescue',
    ctaUrl: `${cfg.appBaseUrl}/food-rescue`,
  });
  return { subject, ...layout };
}

export function renderSecurityAlertTemplate(params: {
  eventTitle: string;
  detail: string;
  timestamp?: string;
  actionUrl?: string;
}): RenderedEmailContent {
  const cfg = getEmailConfig();
  const ts = params.timestamp || new Date().toISOString();
  const targetUrl = params.actionUrl && params.actionUrl.startsWith('/')
    ? `${cfg.appBaseUrl}${params.actionUrl}`
    : `${cfg.appBaseUrl}/notifications/settings`;
  const subject = sanitizeEmailHeader(`[Kitchen Mate] Security Alert: ${params.eventTitle}`, 180);
  const bodyHtml = `
    <p style="margin:0 0 12px;">${escapeEmailHtml(params.detail)}</p>
    <p style="margin:0;font-size:12.5px;color:#64748B;">Recorded at: ${escapeEmailHtml(ts)}</p>`;
  const bodyText = `Security Alert: ${params.eventTitle}\n${params.detail}\nRecorded at: ${ts}`;
  const layout = renderEmailLayout({
    badge: 'Security Alert',
    heading: 'Account Security Notification',
    accent: '#DC2626',
    title: params.eventTitle,
    bodyHtml,
    bodyText,
    ctaLabel: 'Review Security Settings',
    ctaUrl: targetUrl,
    footerHtml: `<p style="margin:0;font-size:12px;color:#64748B;">This is a mandatory account security notification from Kitchen Mate.</p>`,
    footerText: 'This is a mandatory account security notification from Kitchen Mate.',
  });
  return { subject, ...layout };
}
