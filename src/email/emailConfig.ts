export type EmailProviderType = 'mailpit' | 'smtp' | 'postfix' | 'test' | 'none';

export interface EmailRuntimeConfig {
  configured: boolean;
  provider: EmailProviderType;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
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

export interface PublicEmailConfigView {
  configured: boolean;
  provider: EmailProviderType;
  smtp_host: string | null;
  smtp_port: number | null;
  smtp_secure: boolean;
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

export function getEmailConfig(env: NodeJS.ProcessEnv = process.env): EmailRuntimeConfig {
  const explicit = (env.EMAIL_PROVIDER || '').trim().toLowerCase();
  const smtpHost = (env.SMTP_HOST || '').trim();
  const defaultPort = explicit === 'mailpit' ? 1025 : explicit === 'postfix' ? 25 : 587;
  const parsedPort = Number(env.SMTP_PORT || defaultPort);
  const smtpPort = Number.isFinite(parsedPort) && parsedPort > 0 && parsedPort <= 65535 ? parsedPort : defaultPort;
  const rawSecure = (env.SMTP_SECURE || '').trim().toLowerCase();
  const smtpSecure = rawSecure ? rawSecure === 'true' || rawSecure === '1' : smtpPort === 465;
  const smtpUser = (env.SMTP_USER || '').trim();
  const smtpPass = (env.SMTP_PASS || '').trim();
  const hasAuth = Boolean(smtpUser && smtpPass);
  const from = sanitizeEmailHeader(env.EMAIL_FROM || 'Kitchen Mate <noreply@kitchenmate.local>', 180);
  const appBaseUrl = sanitizeEmailHeader(env.APP_BASE_URL || 'http://localhost:5000', 200).replace(/\/+$/, '');
  const mailpitApiUrl = sanitizeEmailHeader(
    env.MAILPIT_API_URL || `http://${smtpHost || '127.0.0.1'}:8025`,
    200
  ).replace(/\/+$/, '');

  const pollRaw = Number(env.EMAIL_QUEUE_POLL_MS || 5000);
  const queuePollMs = Number.isFinite(pollRaw) && pollRaw >= 500 ? Math.min(60_000, pollRaw) : 5000;
  const retryRaw = Number(env.EMAIL_RETRY_BASE_SECONDS || 15);
  const retryBaseSeconds = Number.isFinite(retryRaw) && retryRaw >= 1 ? Math.min(300, retryRaw) : 15;
  const maxAttRaw = Number(env.EMAIL_MAX_ATTEMPTS || 3);
  const maxAttempts = Number.isFinite(maxAttRaw) && maxAttRaw >= 1 ? Math.min(8, maxAttRaw) : 3;

  if (explicit === 'none') {
    return {
      configured: false,
      provider: 'none',
      smtpHost,
      smtpPort,
      smtpSecure,
      smtpUser,
      smtpPass,
      hasAuth,
      from,
      appBaseUrl,
      mailpitApiUrl,
      queuePollMs,
      retryBaseSeconds,
      maxAttempts,
      reason: 'EMAIL_PROVIDER is set to none.',
    };
  }

  let provider: EmailProviderType = 'none';
  if (explicit === 'mailpit' || explicit === 'smtp' || explicit === 'postfix') {
    provider = explicit;
  } else if (!explicit && smtpHost) {
    provider = smtpPort === 1025 ? 'mailpit' : 'smtp';
  }

  if (provider === 'none') {
    return {
      configured: false,
      provider: 'none',
      smtpHost,
      smtpPort,
      smtpSecure,
      smtpUser,
      smtpPass,
      hasAuth,
      from,
      appBaseUrl,
      mailpitApiUrl,
      queuePollMs,
      retryBaseSeconds,
      maxAttempts,
      reason: 'No local SMTP transport configured (set EMAIL_PROVIDER=mailpit and SMTP_HOST=127.0.0.1).',
    };
  }

  const effectiveHost = smtpHost || (provider === 'mailpit' || provider === 'postfix' ? '127.0.0.1' : '');
  if (!effectiveHost) {
    return {
      configured: false,
      provider: 'none',
      smtpHost: '',
      smtpPort,
      smtpSecure,
      smtpUser,
      smtpPass,
      hasAuth,
      from,
      appBaseUrl,
      mailpitApiUrl,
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
    smtpUser,
    smtpPass,
    hasAuth,
    from,
    appBaseUrl,
    mailpitApiUrl,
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
    auth_configured: cfg.hasAuth,
    from: cfg.from,
    app_base_url: cfg.appBaseUrl,
    reason: cfg.reason,
    local_dev_only: cfg.provider === 'mailpit',
  };
}
