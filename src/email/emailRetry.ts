import { sanitizeEmailHeader } from './emailConfig.js';

export interface ClassifiedEmailError {
  retryable: boolean;
  errorCode: string;
  errorMessage: string;
  status: 'retrying' | 'failed';
}

const TRANSIENT_NETWORK_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'ESOCKET',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EPIPE',
  'EAI_AGAIN',
  'TEMP_FAILURE',
]);

export function classifySmtpError(err: any): ClassifiedEmailError {
  const rawCode = String(err?.code || err?.responseCode || 'EMAIL_SEND_ERROR').trim();
  const responseCode = Number(err?.responseCode || 0);
  const message = sanitizeEmailHeader(err?.message || 'SMTP delivery error', 240);

  // Permanent 5xx SMTP errors (500..599 except 503 Service Unavailable) should not be retried
  const isPermanent5xx = responseCode >= 500 && responseCode < 600 && responseCode !== 503;
  const isTransientCode =
    TRANSIENT_NETWORK_CODES.has(rawCode) ||
    responseCode === 421 ||
    responseCode === 450 ||
    responseCode === 451 ||
    responseCode === 452 ||
    responseCode === 503;

  const retryable = isPermanent5xx ? false : isTransientCode || responseCode === 0;

  return {
    retryable,
    errorCode: rawCode,
    errorMessage: message,
    status: retryable ? 'retrying' : 'failed',
  };
}

export function computeNextRetryTimestamp(
  attemptNumber: number,
  baseSeconds = 15,
  now: Date = new Date()
): string {
  const exp = Math.max(0, attemptNumber - 1);
  const delaySec = Math.min(900, Math.max(1, baseSeconds) * Math.pow(2, exp));
  return new Date(now.getTime() + delaySec * 1000).toISOString();
}
