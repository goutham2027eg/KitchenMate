export interface EnvValidationResult {
  ok: boolean;
  isProduction: boolean;
  errors: string[];
  warnings: string[];
  summary: SafeStartupSummary;
}

export interface SafeStartupSummary {
  node_env: string;
  port: number;
  database_configured: boolean;
  secret_key_set: boolean;
  secret_key_strong: boolean;
  internal_secret_set: boolean;
  vapid_configured: boolean;
  email_provider: string;
  email_webhook_secret_set: boolean;
  gemini_configured: boolean;
  groq_configured: boolean;
  local_llm_enabled: boolean;
  default_timezone: string;
}

const PLACEHOLDER_PATTERNS = [
  /replace[-_ ]?with/i,
  /^changeme$/i,
  /^change[-_ ]?me/i,
  /^your[-_ ]/i,
  /^placeholder/i,
  /^example/i,
  /^dev[-_ ]?secret/i,
  /^test[-_ ]?secret/i,
  /^secret$/i,
];

export function isPlaceholderSecret(value: string | undefined | null): boolean {
  const trimmed = String(value || '').trim();
  if (!trimmed) return true;
  if (PLACEHOLDER_PATTERNS.some((rx) => rx.test(trimmed))) return true;
  return false;
}

function isValidTimezoneOrFallback(tz: string): boolean {
  try {
    Intl.DateTimeFormat('en-US', { timeZone: tz }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

export function getSafeStartupSummary(env: NodeJS.ProcessEnv = process.env): SafeStartupSummary {
  const secret = String(env.SECRET_KEY || '').trim();
  const vapidPub = String(env.VAPID_PUBLIC_KEY || '').trim();
  const vapidPriv = String(env.VAPID_PRIVATE_KEY || '').trim();
  const defaultTz = String(env.DEFAULT_TIMEZONE || 'Asia/Kolkata').trim() || 'Asia/Kolkata';

  return {
    node_env: String(env.NODE_ENV || 'development').trim(),
    port: Number(env.PORT) || 3000,
    database_configured: Boolean(String(env.DATABASE_PATH || '').trim()),
    secret_key_set: secret.length > 0 && !isPlaceholderSecret(secret),
    secret_key_strong: secret.length >= 32 && !isPlaceholderSecret(secret),
    internal_secret_set: Boolean(String(env.KM_INTERNAL_SECRET || '').trim()),
    vapid_configured: vapidPub.length > 0 && vapidPriv.length > 0,
    email_provider: String(env.EMAIL_PROVIDER || 'mailpit').trim().toLowerCase(),
    email_webhook_secret_set: Boolean(String(env.EMAIL_WEBHOOK_SECRET || '').trim()),
    gemini_configured: Boolean(String(env.GEMINI_API_KEY || '').trim()),
    groq_configured: Boolean(String(env.GROQ_API_KEY || '').trim()),
    local_llm_enabled: String(env.LOCAL_LLM_ENABLED || '').toLowerCase() === 'true',
    default_timezone: isValidTimezoneOrFallback(defaultTz) ? defaultTz : 'Asia/Kolkata',
  };
}

export function validateEnv(env: NodeJS.ProcessEnv = process.env): EnvValidationResult {
  const isProduction = String(env.NODE_ENV || '').trim().toLowerCase() === 'production';
  const errors: string[] = [];
  const warnings: string[] = [];
  const summary = getSafeStartupSummary(env);

  const secretKey = String(env.SECRET_KEY || '').trim();
  if (isProduction) {
    if (!secretKey || isPlaceholderSecret(secretKey) || secretKey.length < 32) {
      errors.push('SECRET_KEY must be set to a non-placeholder random value of at least 32 characters in production.');
    }
    if (summary.email_provider === 'mailpit') {
      warnings.push('EMAIL_PROVIDER is set to mailpit in production; configure gmail_smtp or smtp for real delivery.');
    }
    if (!summary.email_webhook_secret_set) {
      warnings.push('EMAIL_WEBHOOK_SECRET is not set; email webhook endpoints will reject unauthenticated requests.');
    }
    if (!summary.internal_secret_set) {
      warnings.push('KM_INTERNAL_SECRET is not set; using ephemeral per-process internal bridge secret.');
    }
  } else {
    if (!secretKey || isPlaceholderSecret(secretKey)) {
      warnings.push('SECRET_KEY is missing or placeholder; using ephemeral runtime secret (sessions reset on restart).');
    } else if (secretKey.length < 32) {
      warnings.push('SECRET_KEY is shorter than 32 characters; rotate to a 32+ byte random secret for production.');
    }
  }

  const emailUser = String(env.EMAIL_USER || '').trim();
  const emailPass = String(env.EMAIL_PASS || '').trim();
  if (summary.email_provider === 'gmail_smtp' && (!emailUser || !emailPass)) {
    warnings.push('EMAIL_PROVIDER=gmail_smtp is selected but EMAIL_USER/EMAIL_PASS are incomplete; email delivery will be degraded.');
  }

  const vapidPub = String(env.VAPID_PUBLIC_KEY || '').trim();
  const vapidPriv = String(env.VAPID_PRIVATE_KEY || '').trim();
  if ((vapidPub && !vapidPriv) || (!vapidPub && vapidPriv)) {
    warnings.push('VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY must both be configured to enable browser push notifications.');
  }

  const rawTz = String(env.DEFAULT_TIMEZONE || '').trim();
  if (rawTz && !isValidTimezoneOrFallback(rawTz)) {
    warnings.push('DEFAULT_TIMEZONE is not a valid IANA timezone identifier; falling back to Asia/Kolkata.');
  }

  const portRaw = env.PORT;
  if (portRaw !== undefined && String(portRaw).trim() !== '') {
    const p = Number(portRaw);
    if (!Number.isInteger(p) || p <= 0 || p > 65535) {
      errors.push('PORT must be an integer between 1 and 65535.');
    }
  }

  if (!summary.gemini_configured && !summary.groq_configured && !summary.local_llm_enabled) {
    warnings.push('No cloud or local AI provider configured; Maya will operate in deterministic pantry-assistant mode.');
  }

  return {
    ok: errors.length === 0,
    isProduction,
    errors,
    warnings,
    summary,
  };
}

export function enforceStartupEnv(env: NodeJS.ProcessEnv = process.env): EnvValidationResult {
  const result = validateEnv(env);
  for (const w of result.warnings) {
    console.warn(`[EnvValidator] WARN: ${w}`);
  }
  if (!result.ok) {
    for (const e of result.errors) {
      console.error(`[EnvValidator] ERROR: ${e}`);
    }
    if (env.KM_NO_LISTEN !== '1') {
      throw new Error(`Startup environment validation failed: ${result.errors.join(' ')}`);
    }
  }
  return result;
}
