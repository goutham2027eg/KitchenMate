export type EmailProviderType =
  | 'gmail_smtp'
  | 'mailpit'
  | 'smtp'
  | 'postfix'
  | 'test'
  | 'none';

export interface EmailRuntimeConfig {
  configured: boolean;
  provider: EmailProviderType;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  requireTls: boolean;
  smtpUser: string;
  smtpPass: string;
  hasAuth: boolean;
  from: string;
  appBaseUrl: string;
  mailpitApiUrl: string;
  queuePollMs: number;
  retryBaseSeconds: number;
  maxAttempts: number;
  reason?: string;
}

export interface GmailSmtpRuntimeConfig {
  configured: boolean;
  host: string;
  port: number;
  secure: boolean;
  requireTls: boolean;
  user: string;
  pass: string;
  from: string;
  missingEnvKeys: string[];
  reason?: string;
}

export interface MailpitRuntimeConfig {
  configured: boolean;
  host: string;
  port: number;
  apiUrl: string;
}

export interface PublicEmailConfigView {
  configured: boolean;
  provider: EmailProviderType;
  smtp_host: string | null;
  smtp_port: number | null;
  smtp_secure: boolean;
  starttls: boolean;
  auth_configured: boolean;
  from: string;
  app_base_url: string;
  reason?: string;
  local_dev_only: boolean;
}

export function sanitizeEmailHeader(raw: unknown, maxLen = 200): string {
  return String(raw ?? '')
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

export function escapeEmailHtml(raw: unknown): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function normalizeAppPassword(raw: string, host: string): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  // Google App Passwords are often pasted in 4x4 groups with spaces; strip spaces for Gmail SMTP
  if (host.toLowerCase().includes('gmail.com')) {
    const compact = trimmed.replace(/\s+/g, '');
    if (compact.length === 16) return compact;
  }
  return trimmed;
}

export function redactEmailSecret(raw: unknown, env: NodeJS.ProcessEnv = process.env): string {
  let msg = String((raw as any)?.message || raw || 'SMTP error');
  const secrets = [env.EMAIL_PASS, env.SMTP_PASS]
    .map((v) => String(v || '').trim())
    .filter((v) => v.length >= 4);
  for (const s of secrets) {
    msg = msg.split(s).join('[REDACTED]');
    const compact = s.replace(/\s+/g, '');
    if (compact.length >= 4 && compact !== s) {
      msg = msg.split(compact).join('[REDACTED]');
    }
  }
  msg = msg.replace(/\bAUTH\s+(PLAIN|LOGIN)\s+[A-Za-z0-9+/=]+/gi, 'AUTH $1 [REDACTED]');
  return sanitizeEmailHeader(msg, 220);
}

export function getGmailSmtpConfig(env: NodeJS.ProcessEnv = process.env): GmailSmtpRuntimeConfig {
  const host = (env.EMAIL_HOST || 'smtp.gmail.com').trim();
  const parsedPort = Number(env.EMAIL_PORT || 587);
  const port =
    Number.isFinite(parsedPort) && parsedPort > 0 && parsedPort <= 65535 ? parsedPort : 587;
  const rawSecure = (env.EMAIL_SECURE || '').trim().toLowerCase();
  const secure = rawSecure ? rawSecure === 'true' || rawSecure === '1' : port === 465;
  const requireTls = !secure && port === 587;
  const user = (env.EMAIL_USER || '').trim();
  const pass = normalizeAppPassword(env.EMAIL_PASS || '', host);
  const defaultFrom = user ? `Kitchen Mate <${user}>` : 'Kitchen Mate <noreply@kitchenmate.local>';
  const from = sanitizeEmailHeader(
    (env.EMAIL_FROM || '').trim() || defaultFrom,
    180
  );

  const missingEnvKeys: string[] = [];
  if (!user) missingEnvKeys.push('EMAIL_USER');
  if (!pass) missingEnvKeys.push('EMAIL_PASS');

  if (missingEnvKeys.length > 0) {
    return {
      configured: false,
      host,
      port,
      secure,
      requireTls,
      user,
      pass,
      from,
      missingEnvKeys,
      reason: `Gmail SMTP not configured (missing ${missingEnvKeys.join(', ')}).`,
    };
  }

  return {
    configured: true,
    host,
    port,
    secure,
    requireTls,
    user,
    pass,
    from,
    missingEnvKeys: [],
  };
}

export function getMailpitConfig(env: NodeJS.ProcessEnv = process.env): MailpitRuntimeConfig {
  const explicit = (env.EMAIL_PROVIDER || '').trim().toLowerCase();
  const host = (env.SMTP_HOST || '127.0.0.1').trim();
  const parsedPort = Number(env.SMTP_PORT || 1025);
  const port =
    Number.isFinite(parsedPort) && parsedPort > 0 && parsedPort <= 65535 ? parsedPort : 1025;
  const apiUrl = sanitizeEmailHeader(
    env.MAILPIT_API_URL || `http://${host || '127.0.0.1'}:8025`,
    200
  ).replace(/\/+$/, '');
  const configured = explicit === 'mailpit' || Boolean(env.MAILPIT_API_URL || (host && port === 1025));
  return { configured, host, port, apiUrl };
}

export function getEmailConfig(env: NodeJS.ProcessEnv = process.env): EmailRuntimeConfig {
  const explicit = (env.EMAIL_PROVIDER || '').trim().toLowerCase();
  const gmailCfg = getGmailSmtpConfig(env);
  const mailpitCfg = getMailpitConfig(env);

  const smtpHostRaw = (env.SMTP_HOST || env.EMAIL_HOST || '').trim();
  const defaultPort =
    explicit === 'mailpit' ? 1025 : explicit === 'postfix' ? 25 : 587;
  const parsedPort = Number(env.SMTP_PORT || env.EMAIL_PORT || defaultPort);
  const smtpPort =
    Number.isFinite(parsedPort) && parsedPort > 0 && parsedPort <= 65535
      ? parsedPort
      : defaultPort;
  const rawSecure = (env.SMTP_SECURE || env.EMAIL_SECURE || '').trim().toLowerCase();
  const smtpSecure = rawSecure ? rawSecure === 'true' || rawSecure === '1' : smtpPort === 465;
  const smtpUser = (env.SMTP_USER || env.EMAIL_USER || '').trim();
  const smtpPass = normalizeAppPassword(env.SMTP_PASS || env.EMAIL_PASS || '', smtpHostRaw);
  const hasAuth = Boolean(smtpUser && smtpPass);
  const appBaseUrl = sanitizeEmailHeader(
    env.APP_BASE_URL || 'http://localhost:5000',
    200
  ).replace(/\/+$/, '');
  const fallbackFrom = sanitizeEmailHeader(
    (env.EMAIL_FROM || '').trim() ||
      (gmailCfg.configured ? `Kitchen Mate <${gmailCfg.user}>` : 'Kitchen Mate <noreply@kitchenmate.local>'),
    180
  );

  const pollRaw = Number(env.EMAIL_QUEUE_POLL_MS || 5000);
  const queuePollMs = Number.isFinite(pollRaw) && pollRaw >= 500 ? Math.min(60_000, pollRaw) : 5000;
  const retryRaw = Number(env.EMAIL_RETRY_BASE_SECONDS || 15);
  const retryBaseSeconds =
    Number.isFinite(retryRaw) && retryRaw >= 1 ? Math.min(300, retryRaw) : 15;
  const maxAttRaw = Number(env.EMAIL_MAX_ATTEMPTS || 3);
  const maxAttempts =
    Number.isFinite(maxAttRaw) && maxAttRaw >= 1 ? Math.min(8, maxAttRaw) : 3;

  if (explicit === 'none') {
    return {
      configured: false,
      provider: 'none',
      smtpHost: smtpHostRaw,
      smtpPort,
      smtpSecure,
      requireTls: false,
      smtpUser,
      smtpPass,
      hasAuth,
      from: fallbackFrom,
      appBaseUrl,
      mailpitApiUrl: mailpitCfg.apiUrl,
      queuePollMs,
      retryBaseSeconds,
      maxAttempts,
      reason: 'EMAIL_PROVIDER is set to none.',
    };
  }

  if (explicit === 'gmail_smtp') {
    return {
      configured: gmailCfg.configured,
      provider: gmailCfg.configured ? 'gmail_smtp' : 'none',
      smtpHost: gmailCfg.host,
      smtpPort: gmailCfg.port,
      smtpSecure: gmailCfg.secure,
      requireTls: gmailCfg.requireTls,
      smtpUser: gmailCfg.user,
      smtpPass: gmailCfg.pass,
      hasAuth: gmailCfg.configured,
      from: gmailCfg.from,
      appBaseUrl,
      mailpitApiUrl: mailpitCfg.apiUrl,
      queuePollMs,
      retryBaseSeconds,
      maxAttempts,
      reason: gmailCfg.reason,
    };
  }

  let provider: EmailProviderType = 'none';
  if (explicit === 'mailpit' || explicit === 'smtp' || explicit === 'postfix') {
    provider = explicit;
  } else if (!explicit && gmailCfg.configured) {
    return {
      configured: true,
      provider: 'gmail_smtp',
      smtpHost: gmailCfg.host,
      smtpPort: gmailCfg.port,
      smtpSecure: gmailCfg.secure,
      requireTls: gmailCfg.requireTls,
      smtpUser: gmailCfg.user,
      smtpPass: gmailCfg.pass,
      hasAuth: true,
      from: gmailCfg.from,
      appBaseUrl,
      mailpitApiUrl: mailpitCfg.apiUrl,
      queuePollMs,
      retryBaseSeconds,
      maxAttempts,
    };
  } else if (!explicit && smtpHostRaw) {
    provider = smtpPort === 1025 ? 'mailpit' : 'smtp';
  }

  if (provider === 'none') {
    return {
      configured: false,
      provider: 'none',
      smtpHost: smtpHostRaw,
      smtpPort,
      smtpSecure,
      requireTls: false,
      smtpUser,
      smtpPass,
      hasAuth,
      from: fallbackFrom,
      appBaseUrl,
      mailpitApiUrl: mailpitCfg.apiUrl,
      queuePollMs,
      retryBaseSeconds,
      maxAttempts,
      reason:
        'No email transport configured (set EMAIL_USER & EMAIL_PASS for Gmail SMTP, or EMAIL_PROVIDER=mailpit for local dev).',
    };
  }

  const effectiveHost =
    smtpHostRaw || (provider === 'mailpit' || provider === 'postfix' ? '127.0.0.1' : '');
  if (!effectiveHost) {
    return {
      configured: false,
      provider: 'none',
      smtpHost: '',
      smtpPort,
      smtpSecure,
      requireTls: false,
      smtpUser,
      smtpPass,
      hasAuth,
      from: fallbackFrom,
      appBaseUrl,
      mailpitApiUrl: mailpitCfg.apiUrl,
      queuePollMs,
      retryBaseSeconds,
      maxAttempts,
      reason: `EMAIL_PROVIDER=${provider} requires SMTP_HOST.`,
    };
  }

  return {
    configured: true,
    provider,
    smtpHost: effectiveHost,
    smtpPort,
    smtpSecure,
    requireTls: !smtpSecure && smtpPort === 587,
    smtpUser,
    smtpPass,
    hasAuth,
    from: fallbackFrom,
    appBaseUrl,
    mailpitApiUrl: mailpitCfg.apiUrl,
    queuePollMs,
    retryBaseSeconds,
    maxAttempts,
  };
}

export function getPublicEmailConfigView(
  cfg: EmailRuntimeConfig = getEmailConfig(),
  testHookActive = false
): PublicEmailConfigView {
  if (testHookActive) {
    return {
      configured: true,
      provider: 'test',
      smtp_host: null,
      smtp_port: null,
      smtp_secure: false,
      starttls: false,
      auth_configured: false,
      from: cfg.from,
      app_base_url: cfg.appBaseUrl,
      local_dev_only: true,
    };
  }

  return {
    configured: cfg.configured,
    provider: cfg.provider,
    smtp_host: cfg.configured ? cfg.smtpHost : null,
    smtp_port: cfg.configured ? cfg.smtpPort : null,
    smtp_secure: cfg.smtpSecure,
    starttls: cfg.requireTls,
    auth_configured: cfg.hasAuth,
    from: cfg.from,
    app_base_url: cfg.appBaseUrl,
    reason: cfg.reason,
    local_dev_only: cfg.provider === 'mailpit',
  };
}
