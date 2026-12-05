import crypto from 'crypto';
import { sqliteClient } from '../db/sqliteClient.js';
import { store } from '../store.js';
import { sanitizeUntrustedInput } from '../security/promptGuard.js';
import {
  ALL_NOTIFICATION_CATEGORIES,
  CategoryPreferencesMap,
  FrequencyMode,
  NotificationCategory,
  NotificationPreferencesRecord,
} from './types.js';

const EMAIL_RX =
  /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;
const TIME_HHMM_RX = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

let ephemeralUnsubSecret: string | null = null;
function getUnsubscribeSecret(): string {
  const envSecret = process.env.SECRET_KEY?.trim();
  if (envSecret && envSecret.length >= 16) return `notif-unsub:${envSecret}`;
  if (!ephemeralUnsubSecret) {
    ephemeralUnsubSecret = crypto.randomBytes(32).toString('hex');
  }
  return `notif-unsub:${ephemeralUnsubSecret}`;
}

export function isValidEmailAddress(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 254) return false;
  if (/[\r\n]/.test(trimmed)) return false;
  return EMAIL_RX.test(trimmed);
}

export function isValidTimezone(tz: unknown): boolean {
  if (typeof tz !== 'string' || !tz.trim()) return false;
  try {
    Intl.DateTimeFormat('en-US', { timeZone: tz.trim() }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

export function getDefaultCategoryPreferences(): CategoryPreferencesMap {
  return {
    expiry: { in_app: true, push: true, email: true },
    inventory: { in_app: true, push: false, email: false },
    use_first: { in_app: true, push: true, email: true },
    food_rescue: { in_app: true, push: true, email: true },
    shopping: { in_app: true, push: true, email: true },
    recipes: { in_app: true, push: false, email: true },
    maya: { in_app: true, push: true, email: false },
    security: { in_app: true, push: true, email: true },
  };
}

function normalizeCategories(raw: unknown): CategoryPreferencesMap {
  const defaults = getDefaultCategoryPreferences();
  if (!raw || typeof raw !== 'object') return defaults;
  const src = raw as Record<string, any>;
  for (const cat of ALL_NOTIFICATION_CATEGORIES) {
    if (src[cat] && typeof src[cat] === 'object') {
      defaults[cat] = {
        in_app: src[cat].in_app !== undefined ? Boolean(src[cat].in_app) : defaults[cat].in_app,
        push: src[cat].push !== undefined ? Boolean(src[cat].push) : defaults[cat].push,
        email: src[cat].email !== undefined ? Boolean(src[cat].email) : defaults[cat].email,
      };
    }
  }
  // Security-alert policy: critical security alerts cannot be silently disabled for in-app or email
  defaults.security.in_app = true;
  defaults.security.email = true;
  return defaults;
}

class NotificationPreferenceService {
  ensurePreferences(sessionId: string): NotificationPreferencesRecord {
    const db = sqliteClient.getDb();
    const row = db
      .prepare('SELECT * FROM notification_preferences WHERE session_id = ?')
      .get(sessionId) as Record<string, any> | undefined;

    const user = store.users.get(sessionId);
    const derivedUid = sessionId.startsWith('user_') ? sessionId.slice(5) : null;

    if (!row) {
      const now = new Date().toISOString();
      const email = user?.email && isValidEmailAddress(user.email) ? user.email.trim() : null;
      const emailVerified = Boolean(email && user?.email_verified);
      const unsubToken = crypto.randomBytes(18).toString('hex');
      const defaults = getDefaultCategoryPreferences();
      const quietDefault = Boolean(user?.ai_permissions?.quietHoursEnabled);

      db.prepare(
        `INSERT INTO notification_preferences (
          session_id, owner_uid, email, email_verified, email_unsubscribed, unsubscribe_token,
          in_app_enabled, push_enabled, email_enabled, frequency_mode, daily_digest_hour,
          preferred_timezone, quiet_hours_enabled, quiet_hours_start, quiet_hours_end,
          categories_json, updated_at
        ) VALUES (?, ?, ?, ?, 0, ?, 1, 1, 1, 'immediate', 8, 'UTC', ?, '22:00', '07:00', ?, ?)`
      ).run(
        sessionId,
        derivedUid,
        email,
        emailVerified ? 1 : 0,
        unsubToken,
        quietDefault ? 1 : 0,
        JSON.stringify(defaults),
        now
      );

      return this.ensurePreferences(sessionId);
    }

    let parsedCats: unknown = {};
    try {
      parsedCats = JSON.parse(String(row.categories_json || '{}'));
    } catch {
      parsedCats = {};
    }

    return {
      session_id: String(row.session_id),
      owner_uid: row.owner_uid ? String(row.owner_uid) : derivedUid,
      email: row.email ? String(row.email) : null,
      email_verified: Boolean(row.email_verified),
      email_unsubscribed: Boolean(row.email_unsubscribed),
      in_app_enabled: Boolean(row.in_app_enabled),
      push_enabled: Boolean(row.push_enabled),
      email_enabled: Boolean(row.email_enabled),
      frequency_mode: row.frequency_mode === 'daily_digest' ? 'daily_digest' : 'immediate',
      daily_digest_hour: Number.isInteger(Number(row.daily_digest_hour))
        ? Math.min(23, Math.max(0, Number(row.daily_digest_hour)))
        : 8,
      preferred_timezone: isValidTimezone(row.preferred_timezone) ? String(row.preferred_timezone) : 'UTC',
      quiet_hours_enabled: Boolean(row.quiet_hours_enabled),
      quiet_hours_start: TIME_HHMM_RX.test(String(row.quiet_hours_start || ''))
        ? String(row.quiet_hours_start)
        : '22:00',
      quiet_hours_end: TIME_HHMM_RX.test(String(row.quiet_hours_end || ''))
        ? String(row.quiet_hours_end)
        : '07:00',
      categories: normalizeCategories(parsedCats),
      updated_at: String(row.updated_at || new Date().toISOString()),
    };
  }

  syncVerifiedAccountEmail(params: {
    sessionId: string;
    ownerUid?: string | null;
    email?: string | null;
    emailVerified?: boolean;
  }): NotificationPreferencesRecord {
    const prefs = this.ensurePreferences(params.sessionId);
    const db = sqliteClient.getDb();
    const cleanEmail = params.email && isValidEmailAddress(params.email) ? params.email.trim() : null;
    const ownerUid = params.ownerUid || prefs.owner_uid || null;
    const verified = Boolean(cleanEmail && params.emailVerified);
    const now = new Date().toISOString();

    if (cleanEmail) {
      db.prepare(
        `UPDATE notification_preferences
         SET owner_uid = ?, email = ?, email_verified = ?, updated_at = ?
         WHERE session_id = ?`
      ).run(ownerUid, cleanEmail, verified ? 1 : 0, now, params.sessionId);
    } else if (ownerUid && ownerUid !== prefs.owner_uid) {
      db.prepare(
        `UPDATE notification_preferences SET owner_uid = ?, updated_at = ? WHERE session_id = ?`
      ).run(ownerUid, now, params.sessionId);
    }

    return this.ensurePreferences(params.sessionId);
  }

  updatePreferences(
    sessionId: string,
    patch: {
      email?: string | null;
      in_app_enabled?: boolean;
      push_enabled?: boolean;
      email_enabled?: boolean;
      email_unsubscribed?: boolean;
      frequency_mode?: FrequencyMode;
      daily_digest_hour?: number;
      preferred_timezone?: string;
      quiet_hours_enabled?: boolean;
      quiet_hours_start?: string;
      quiet_hours_end?: string;
      categories?: Partial<Record<NotificationCategory, Partial<{ in_app: boolean; push: boolean; email: boolean }>>>;
    }
  ): NotificationPreferencesRecord {
    const current = this.ensurePreferences(sessionId);
    const db = sqliteClient.getDb();

    let nextEmail = current.email;
    let nextEmailVerified = current.email_verified;
    if (patch.email !== undefined) {
      if (patch.email === null || String(patch.email).trim() === '') {
        nextEmail = null;
        nextEmailVerified = false;
      } else {
        const candidate = String(patch.email).trim();
        if (!isValidEmailAddress(candidate)) {
          throw new Error('Please provide a valid email address.');
        }
        if (candidate.toLowerCase() !== (current.email || '').toLowerCase()) {
          nextEmail = candidate;
          // If the user enters a custom non-Firebase email in local mode, preserve verified=false unless it matches verified Firebase email
          const profile = store.users.get(sessionId);
          nextEmailVerified = Boolean(
            profile?.email &&
              profile.email.toLowerCase() === candidate.toLowerCase() &&
              profile.email_verified
          );
        }
      }
    }

    const nextInApp = patch.in_app_enabled !== undefined ? Boolean(patch.in_app_enabled) : current.in_app_enabled;
    const nextPush = patch.push_enabled !== undefined ? Boolean(patch.push_enabled) : current.push_enabled;
    const nextEmailEnabled =
      patch.email_enabled !== undefined ? Boolean(patch.email_enabled) : current.email_enabled;
    const nextUnsub =
      patch.email_unsubscribed !== undefined
        ? Boolean(patch.email_unsubscribed)
        : patch.email_enabled === true
        ? false
        : current.email_unsubscribed;

    const nextFreq: FrequencyMode =
      patch.frequency_mode === 'daily_digest'
        ? 'daily_digest'
        : patch.frequency_mode === 'immediate'
        ? 'immediate'
        : current.frequency_mode;

    const nextDigestHour =
      patch.daily_digest_hour !== undefined
        ? Math.min(23, Math.max(0, Math.round(Number(patch.daily_digest_hour) || 0)))
        : current.daily_digest_hour;

    const nextTz =
      patch.preferred_timezone !== undefined
        ? isValidTimezone(patch.preferred_timezone)
          ? String(patch.preferred_timezone).trim()
          : (() => {
              throw new Error('Invalid IANA timezone identifier.');
            })()
        : current.preferred_timezone;

    const nextQuietEnabled =
      patch.quiet_hours_enabled !== undefined
        ? Boolean(patch.quiet_hours_enabled)
        : current.quiet_hours_enabled;

    const nextQuietStart =
      patch.quiet_hours_start !== undefined
        ? TIME_HHMM_RX.test(String(patch.quiet_hours_start).trim())
          ? String(patch.quiet_hours_start).trim()
          : (() => {
              throw new Error('Invalid quiet_hours_start format (expected HH:MM).');
            })()
        : current.quiet_hours_start;

    const nextQuietEnd =
      patch.quiet_hours_end !== undefined
        ? TIME_HHMM_RX.test(String(patch.quiet_hours_end).trim())
          ? String(patch.quiet_hours_end).trim()
          : (() => {
              throw new Error('Invalid quiet_hours_end format (expected HH:MM).');
            })()
        : current.quiet_hours_end;

    const mergedCats = normalizeCategories(current.categories);
    if (patch.categories && typeof patch.categories === 'object') {
      for (const cat of ALL_NOTIFICATION_CATEGORIES) {
        const incoming = patch.categories[cat];
        if (!incoming || typeof incoming !== 'object') continue;
        mergedCats[cat] = {
          in_app: incoming.in_app !== undefined ? Boolean(incoming.in_app) : mergedCats[cat].in_app,
          push: incoming.push !== undefined ? Boolean(incoming.push) : mergedCats[cat].push,
          email: incoming.email !== undefined ? Boolean(incoming.email) : mergedCats[cat].email,
        };
      }
      // Enforce security alert policy
      mergedCats.security.in_app = true;
      mergedCats.security.email = true;
    }

    const now = new Date().toISOString();
    db.prepare(
      `UPDATE notification_preferences
       SET email = ?, email_verified = ?, email_unsubscribed = ?,
           in_app_enabled = ?, push_enabled = ?, email_enabled = ?,
           frequency_mode = ?, daily_digest_hour = ?, preferred_timezone = ?,
           quiet_hours_enabled = ?, quiet_hours_start = ?, quiet_hours_end = ?,
           categories_json = ?, updated_at = ?
       WHERE session_id = ?`
    ).run(
      nextEmail,
      nextEmailVerified ? 1 : 0,
      nextUnsub ? 1 : 0,
      nextInApp ? 1 : 0,
      nextPush ? 1 : 0,
      nextEmailEnabled ? 1 : 0,
      nextFreq,
      nextDigestHour,
      nextTz,
      nextQuietEnabled ? 1 : 0,
      nextQuietStart,
      nextQuietEnd,
      JSON.stringify(mergedCats),
      now,
      sessionId
    );

    // Keep Maya autonomy quiet hours flag aligned smoothly
    const user = store.users.get(sessionId);
    if (user) {
      user.ai_permissions = {
        allowAutoReadAnalysis: user.ai_permissions?.allowAutoReadAnalysis ?? true,
        allowProactiveAlerts: user.ai_permissions?.allowProactiveAlerts ?? true,
        allowAutoCartSuggestions: user.ai_permissions?.allowAutoCartSuggestions ?? true,
        allowMemoryLearning: user.ai_permissions?.allowMemoryLearning ?? true,
        quietHoursEnabled: nextQuietEnabled,
      };
      store.persistSessionToDb(sessionId);
    }

    return this.ensurePreferences(sessionId);
  }

  createUnsubscribeToken(sessionId: string, category: NotificationCategory | 'all' = 'all'): string {
    this.ensurePreferences(sessionId);
    const payload = Buffer.from(
      JSON.stringify({
        s: sessionId,
        c: category,
        iat: Math.floor(Date.now() / 1000),
      }),
      'utf-8'
    ).toString('base64url');
    const sig = crypto
      .createHmac('sha256', getUnsubscribeSecret())
      .update(payload)
      .digest('base64url');
    return `${payload}.${sig}`;
  }

  verifyAndApplyUnsubscribeToken(rawToken: string): {
    ok: boolean;
    sessionId?: string;
    category?: NotificationCategory | 'all';
    error?: string;
  } {
    const token = String(rawToken || '').trim();
    const dot = token.indexOf('.');
    if (dot === -1) return { ok: false, error: 'Malformed unsubscribe token.' };
    const payloadSeg = token.slice(0, dot);
    const sigSeg = token.slice(dot + 1);
    const expectedSig = crypto
      .createHmac('sha256', getUnsubscribeSecret())
      .update(payloadSeg)
      .digest('base64url');

    const a = Buffer.from(sigSeg);
    const b = Buffer.from(expectedSig);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return { ok: false, error: 'Invalid unsubscribe signature.' };
    }

    let parsed: { s?: string; c?: string; iat?: number };
    try {
      parsed = JSON.parse(Buffer.from(payloadSeg, 'base64url').toString('utf-8'));
    } catch {
      return { ok: false, error: 'Corrupted unsubscribe payload.' };
    }

    const sessionId = sanitizeUntrustedInput(parsed.s || '', 96);
    if (!sessionId) return { ok: false, error: 'Missing session in token.' };
    const rawCat = String(parsed.c || 'all') as NotificationCategory | 'all';

    // Security policy: security category cannot be unsubscribed via marketing/digest unsubscribe link
    if (rawCat === 'security') {
      return {
        ok: false,
        sessionId,
        category: 'security',
        error: 'Critical security alerts cannot be unsubscribed for account safety.',
      };
    }

    const prefs = this.ensurePreferences(sessionId);
    if (rawCat === 'all' || !ALL_NOTIFICATION_CATEGORIES.includes(rawCat)) {
      const nextCats = { ...prefs.categories };
      for (const c of ALL_NOTIFICATION_CATEGORIES) {
        if (c !== 'security') {
          nextCats[c] = { ...nextCats[c], email: false };
        }
      }
      this.updatePreferences(sessionId, {
        email_unsubscribed: true,
        categories: nextCats,
      });
      return { ok: true, sessionId, category: 'all' };
    }

    this.updatePreferences(sessionId, {
      categories: {
        [rawCat]: { ...prefs.categories[rawCat], email: false },
      },
    });
    return { ok: true, sessionId, category: rawCat };
  }

  getLocalClockParts(date: Date, timeZone: string): { hour: number; minute: number; dateKey: string } {
    const safeTz = isValidTimezone(timeZone) ? timeZone : 'UTC';
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: safeTz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(date);

    const getVal = (type: string) => parts.find((p) => p.type === type)?.value || '00';
    const year = getVal('year');
    const month = getVal('month');
    const day = getVal('day');
    let hour = Number(getVal('hour'));
    if (hour === 24) hour = 0;
    const minute = Number(getVal('minute'));
    return { hour, minute, dateKey: `${year}-${month}-${day}` };
  }

  isInsideQuietHours(prefs: NotificationPreferencesRecord, now: Date = new Date()): boolean {
    if (!prefs.quiet_hours_enabled) return false;
    const [sh, sm] = prefs.quiet_hours_start.split(':').map(Number);
    const [eh, em] = prefs.quiet_hours_end.split(':').map(Number);
    const startMins = sh * 60 + sm;
    const endMins = eh * 60 + em;
    if (startMins === endMins) return false;

    const local = this.getLocalClockParts(now, prefs.preferred_timezone);
    const curMins = local.hour * 60 + local.minute;

    if (startMins < endMins) {
      return curMins >= startMins && curMins < endMins;
    }
    // Overnight window, e.g. 22:00 -> 07:00
    return curMins >= startMins || curMins < endMins;
  }

  computeNextQuietHoursEndIso(prefs: NotificationPreferencesRecord, now: Date = new Date()): string {
    if (!this.isInsideQuietHours(prefs, now)) return now.toISOString();
    const [eh, em] = prefs.quiet_hours_end.split(':').map(Number);
    const localNow = this.getLocalClockParts(now, prefs.preferred_timezone);
    const curMins = localNow.hour * 60 + localNow.minute;
    const endMins = eh * 60 + em;
    let deltaMinutes = endMins - curMins;
    if (deltaMinutes <= 0) deltaMinutes += 24 * 60;
    return new Date(now.getTime() + deltaMinutes * 60_000).toISOString();
  }

  computeNextDailyDigestIso(prefs: NotificationPreferencesRecord, now: Date = new Date()): string {
    const localNow = this.getLocalClockParts(now, prefs.preferred_timezone);
    const curMins = localNow.hour * 60 + localNow.minute;
    const targetMins = prefs.daily_digest_hour * 60;
    let deltaMinutes = targetMins - curMins;
    if (deltaMinutes <= 0) deltaMinutes += 24 * 60;
    return new Date(now.getTime() + deltaMinutes * 60_000).toISOString();
  }
}

export const notificationPreferenceService = new NotificationPreferenceService();
