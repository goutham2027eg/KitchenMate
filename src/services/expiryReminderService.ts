import crypto from 'crypto';
import { sqliteClient } from '../db/sqliteClient.js';
import { eventManager } from '../eventManager.js';
import { store } from '../store.js';
import { webPushService } from './webPushService.js';
import {
  addDaysToDateKey,
  compareDateKeys,
  computePresetDate,
  computeQuietHoursEndUtcIso,
  DEFAULT_REMINDER_TIMEZONE,
  getLocalDateKey,
  isTimeWithinQuietHours,
  isValidLocalDate,
  isValidLocalTime,
  isValidTimeZone,
  localDateTimeToUtcIso,
  ReminderPresetType,
  resolveTimeZone,
  utcIsoToLocalParts,
} from '../utils/timezone.js';

export type ReminderRepeatFrequency = 'once' | 'daily_until_expiry' | 'daily';
export type ReminderStatus =
  | 'scheduled'
  | 'processing'
  | 'sent'
  | 'retrying'
  | 'failed'
  | 'cancelled'
  | 'completed';

export interface ExpiryReminderRecord {
  id: string;
  session_id: string;
  user_id: string;
  owner_uid: string | null;
  product_id: number;
  product_name: string;
  expiry_date: string | null;
  preset_type: ReminderPresetType;
  scheduled_at_utc: string;
  local_date: string;
  local_time: string;
  timezone: string;
  notification_channels: ['browser_popup'];
  repeat_frequency: ReminderRepeatFrequency;
  enabled: boolean;
  status: ReminderStatus;
  last_delivered_at: string | null;
  last_error: string | null;
  retry_count: number;
  max_retries: number;
  next_retry_at: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface ExpiryReminderDeliveryRecord {
  id: string;
  reminder_id: string;
  session_id: string;
  channel: 'browser_popup';
  status:
    | 'queued'
    | 'delivered'
    | 'retrying'
    | 'failed'
    | 'deferred_quiet_hours'
    | 'skipped_limit'
    | 'cancelled';
  attempted_at: string;
  delivered_at: string | null;
  error_message: string | null;
  retry_count: number;
  idempotency_key: string;
  payload: Record<string, any>;
}

export interface ExpiryReminderPreferences {
  session_id: string;
  user_id: string;
  owner_uid: string | null;
  default_time: string;
  timezone: string;
  sound_enabled: boolean;
  daily_limit: number;
  quiet_hours_enabled: boolean;
  quiet_hours_start: string;
  quiet_hours_end: string;
  default_presets: ReminderPresetType[];
  updated_at: string;
}

export interface CreateReminderInput {
  product_id: number;
  product_name?: string;
  expiry_date?: string | null;
  preset_type?: ReminderPresetType;
  local_date?: string;
  local_time?: string;
  timezone?: string;
  repeat_frequency?: ReminderRepeatFrequency;
  enabled?: boolean;
  notes?: string | null;
  max_retries?: number;
}

export interface UpdateReminderPatch {
  preset_type?: ReminderPresetType;
  local_date?: string;
  local_time?: string;
  timezone?: string;
  repeat_frequency?: ReminderRepeatFrequency;
  enabled?: boolean;
  notes?: string | null;
  expiry_date?: string | null;
  product_name?: string;
}

const VALID_PRESETS = new Set<ReminderPresetType>(['7d', '3d', '1d', '0d', 'custom']);
const VALID_REPEATS = new Set<ReminderRepeatFrequency>(['once', 'daily_until_expiry', 'daily']);
const BACKOFF_MS = [60_000, 5 * 60_000, 15 * 60_000];
const CLAIM_LOCK_TTL_MS = 60_000;

function makeId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
}

function parseJsonArray<T>(raw: unknown, fallback: T[]): T[] {
  try {
    const parsed = JSON.parse(String(raw || ''));
    return Array.isArray(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function parseJsonObject(raw: unknown): Record<string, any> {
  try {
    const parsed = JSON.parse(String(raw || '{}'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function sanitizePresets(raw: unknown): ReminderPresetType[] {
  if (!Array.isArray(raw)) return ['1d', '0d'];
  const valid = raw
    .map((p) => String(p || '').trim())
    .filter((p): p is ReminderPresetType => VALID_PRESETS.has(p as ReminderPresetType) && p !== 'custom');
  return Array.from(new Set(valid));
}

function rowToReminder(row: any): ExpiryReminderRecord {
  return {
    id: String(row.id),
    session_id: String(row.session_id),
    user_id: String(row.user_id || row.session_id),
    owner_uid: row.owner_uid ? String(row.owner_uid) : null,
    product_id: Number(row.product_id),
    product_name: String(row.product_name),
    expiry_date: row.expiry_date ? String(row.expiry_date) : null,
    preset_type: VALID_PRESETS.has(row.preset_type) ? row.preset_type : 'custom',
    scheduled_at_utc: String(row.scheduled_at_utc),
    local_date: String(row.local_date),
    local_time: String(row.local_time),
    timezone: String(row.timezone || DEFAULT_REMINDER_TIMEZONE),
    notification_channels: ['browser_popup'],
    repeat_frequency: VALID_REPEATS.has(row.repeat_frequency) ? row.repeat_frequency : 'once',
    enabled: Number(row.enabled) === 1,
    status: row.status as ReminderStatus,
    last_delivered_at: row.last_delivered_at ? String(row.last_delivered_at) : null,
    last_error: row.last_error ? String(row.last_error) : null,
    retry_count: Number(row.retry_count || 0),
    max_retries: Number(row.max_retries || 3),
    next_retry_at: row.next_retry_at ? String(row.next_retry_at) : null,
    notes: row.notes ? String(row.notes) : null,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

function rowToDelivery(row: any): ExpiryReminderDeliveryRecord {
  return {
    id: String(row.id),
    reminder_id: String(row.reminder_id),
    session_id: String(row.session_id),
    channel: 'browser_popup',
    status: row.status,
    attempted_at: String(row.attempted_at),
    delivered_at: row.delivered_at ? String(row.delivered_at) : null,
    error_message: row.error_message ? String(row.error_message) : null,
    retry_count: Number(row.retry_count || 0),
    idempotency_key: String(row.idempotency_key),
    payload: parseJsonObject(row.payload_json),
  };
}

function rowToPrefs(row: any): ExpiryReminderPreferences {
  return {
    session_id: String(row.session_id),
    user_id: String(row.user_id || row.session_id),
    owner_uid: row.owner_uid ? String(row.owner_uid) : null,
    default_time: isValidLocalTime(row.default_time) ? String(row.default_time) : '09:00',
    timezone: resolveTimeZone(row.timezone),
    sound_enabled: Number(row.sound_enabled) === 1,
    daily_limit: Math.max(1, Math.min(200, Number(row.daily_limit || 20))),
    quiet_hours_enabled: Number(row.quiet_hours_enabled) === 1,
    quiet_hours_start: isValidLocalTime(row.quiet_hours_start) ? String(row.quiet_hours_start) : '22:00',
    quiet_hours_end: isValidLocalTime(row.quiet_hours_end) ? String(row.quiet_hours_end) : '07:00',
    default_presets: sanitizePresets(parseJsonArray(row.default_presets_json, ['1d', '0d'])),
    updated_at: String(row.updated_at),
  };
}

export class ExpiryReminderService {
  private readonly workerId = `exp_sched_${process.pid}_${crypto.randomBytes(4).toString('hex')}`;
  private timer: ReturnType<typeof setInterval> | null = null;
  private isSweeping = false;

  getPreferences(sessionId: string): ExpiryReminderPreferences {
    const db = sqliteClient.getDb();
    const existing = db
      .prepare('SELECT * FROM expiry_reminder_preferences WHERE session_id = ?')
      .get(sessionId);
    if (existing) return rowToPrefs(existing);

    const now = new Date().toISOString();
    const defaultTz = resolveTimeZone(DEFAULT_REMINDER_TIMEZONE);
    db.prepare(
      `INSERT OR IGNORE INTO expiry_reminder_preferences (
        session_id, user_id, owner_uid, default_time, timezone,
        sound_enabled, daily_limit, quiet_hours_enabled,
        quiet_hours_start, quiet_hours_end, default_presets_json, updated_at
      ) VALUES (?, ?, NULL, '09:00', ?, 1, 20, 0, '22:00', '07:00', '["1d","0d"]', ?)`
    ).run(sessionId, sessionId, defaultTz, now);

    const row = db
      .prepare('SELECT * FROM expiry_reminder_preferences WHERE session_id = ?')
      .get(sessionId);
    return rowToPrefs(row);
  }

  updatePreferences(
    sessionId: string,
    patch: Partial<{
      default_time: string;
      timezone: string;
      sound_enabled: boolean;
      daily_limit: number;
      quiet_hours_enabled: boolean;
      quiet_hours_start: string;
      quiet_hours_end: string;
      default_presets: ReminderPresetType[];
    }>
  ): ExpiryReminderPreferences {
    const cur = this.getPreferences(sessionId);
    const defaultTime =
      patch.default_time !== undefined
        ? (() => {
            if (!isValidLocalTime(patch.default_time)) {
              throw new Error('Invalid default_time (expected HH:mm)');
            }
            return patch.default_time.trim();
          })()
        : cur.default_time;
    const timezone =
      patch.timezone !== undefined
        ? (() => {
            if (!isValidTimeZone(patch.timezone)) {
              throw new Error('Invalid IANA timezone');
            }
            return patch.timezone.trim();
          })()
        : cur.timezone;
    const quietStart =
      patch.quiet_hours_start !== undefined
        ? (() => {
            if (!isValidLocalTime(patch.quiet_hours_start)) {
              throw new Error('Invalid quiet_hours_start (expected HH:mm)');
            }
            return patch.quiet_hours_start.trim();
          })()
        : cur.quiet_hours_start;
    const quietEnd =
      patch.quiet_hours_end !== undefined
        ? (() => {
            if (!isValidLocalTime(patch.quiet_hours_end)) {
              throw new Error('Invalid quiet_hours_end (expected HH:mm)');
            }
            return patch.quiet_hours_end.trim();
          })()
        : cur.quiet_hours_end;
    const dailyLimit =
      patch.daily_limit !== undefined
        ? Math.max(1, Math.min(200, Math.floor(Number(patch.daily_limit) || 20)))
        : cur.daily_limit;
    const soundEnabled =
      patch.sound_enabled !== undefined ? Boolean(patch.sound_enabled) : cur.sound_enabled;
    const quietEnabled =
      patch.quiet_hours_enabled !== undefined
        ? Boolean(patch.quiet_hours_enabled)
        : cur.quiet_hours_enabled;
    const defaultPresets =
      patch.default_presets !== undefined
        ? sanitizePresets(patch.default_presets)
        : cur.default_presets;

    const now = new Date().toISOString();
    const db = sqliteClient.getDb();
    db.prepare(
      `UPDATE expiry_reminder_preferences
       SET default_time = ?, timezone = ?, sound_enabled = ?, daily_limit = ?,
           quiet_hours_enabled = ?, quiet_hours_start = ?, quiet_hours_end = ?,
           default_presets_json = ?, updated_at = ?
       WHERE session_id = ?`
    ).run(
      defaultTime,
      timezone,
      soundEnabled ? 1 : 0,
      dailyLimit,
      quietEnabled ? 1 : 0,
      quietStart,
      quietEnd,
      JSON.stringify(defaultPresets),
      now,
      sessionId
    );
    return this.getPreferences(sessionId);
  }

  private resolveProductInfo(sessionId: string, productId: number, fallbackName?: string, fallbackExpiry?: string | null) {
    const item = store.inventory.find((i) => i.session_id === sessionId && i.id === Number(productId));
    const name = String(fallbackName || item?.name || '').trim();
    if (!name) {
      throw new Error(`Product ${productId} not found in this user's kitchen.`);
    }
    const expiryDate =
      fallbackExpiry !== undefined
        ? fallbackExpiry && isValidLocalDate(fallbackExpiry)
          ? fallbackExpiry.trim()
          : null
        : item?.expiry_date && isValidLocalDate(item.expiry_date)
        ? item.expiry_date
        : null;
    return { item, name, expiryDate };
  }

  createReminder(sessionId: string, input: CreateReminderInput): ExpiryReminderRecord {
    const productId = Number(input.product_id);
    if (!Number.isFinite(productId) || productId <= 0) {
      throw new Error('Valid product_id is required.');
    }
    const prefs = this.getPreferences(sessionId);
    const { name, expiryDate } = this.resolveProductInfo(
      sessionId,
      productId,
      input.product_name,
      input.expiry_date
    );

    const presetType: ReminderPresetType =
      input.preset_type && VALID_PRESETS.has(input.preset_type) ? input.preset_type : 'custom';
    const timezone = input.timezone !== undefined ? (() => {
      if (!isValidTimeZone(input.timezone)) throw new Error('Invalid IANA timezone');
      return input.timezone.trim();
    })() : prefs.timezone;
    const localTime = input.local_time !== undefined ? input.local_time.trim() : prefs.default_time;
    if (!isValidLocalTime(localTime)) {
      throw new Error('Invalid local_time (expected HH:mm).');
    }

    let localDate = input.local_date ? input.local_date.trim() : '';
    if (presetType !== 'custom') {
      if (!expiryDate) {
        throw new Error(`Cannot compute "${presetType}" preset reminder without a valid expiry date.`);
      }
      localDate = computePresetDate(expiryDate, presetType);
    } else if (!localDate) {
      if (expiryDate) {
        localDate = expiryDate;
      } else {
        throw new Error('Exact local_date (YYYY-MM-DD) is required for custom reminders.');
      }
    }
    if (!isValidLocalDate(localDate)) {
      throw new Error('Invalid local_date (expected YYYY-MM-DD).');
    }

    const repeatFrequency: ReminderRepeatFrequency =
      input.repeat_frequency && VALID_REPEATS.has(input.repeat_frequency)
        ? input.repeat_frequency
        : 'once';
    const scheduledAtUtc = localDateTimeToUtcIso(localDate, localTime, timezone);
    const enabled = input.enabled !== undefined ? Boolean(input.enabled) : true;
    const maxRetries = Math.max(0, Math.min(5, Math.floor(Number(input.max_retries ?? 3))));
    const notes = input.notes ? String(input.notes).trim().slice(0, 280) : null;

    const id = makeId('rem');
    const now = new Date().toISOString();
    const status: ReminderStatus = enabled ? 'scheduled' : 'cancelled';

    const db = sqliteClient.getDb();
    db.prepare(
      `INSERT INTO expiry_reminders (
        id, session_id, user_id, owner_uid, product_id, product_name,
        expiry_date, preset_type, scheduled_at_utc, local_date, local_time,
        timezone, notification_channels_json, repeat_frequency, enabled,
        status, last_delivered_at, last_error, retry_count, max_retries,
        next_retry_at, locked_by, locked_until, notes, created_at, updated_at
      ) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, '["browser_popup"]', ?, ?, ?, NULL, NULL, 0, ?, NULL, NULL, NULL, ?, ?, ?)`
    ).run(
      id,
      sessionId,
      sessionId,
      productId,
      name,
      expiryDate,
      presetType,
      scheduledAtUtc,
      localDate,
      localTime,
      timezone,
      repeatFrequency,
      enabled ? 1 : 0,
      status,
      maxRetries,
      notes,
      now,
      now
    );

    const record = this.getReminder(sessionId, id)!;
    try {
      webPushService.syncReminderPushJob(record);
    } catch {}
    eventManager.broadcastToSession(sessionId, 'reminder.updated', {
      action: 'created',
      reminder: record,
    });
    return record;
  }

  createMultipleReminders(
    sessionId: string,
    productId: number,
    items: Array<Omit<CreateReminderInput, 'product_id'>>
  ): ExpiryReminderRecord[] {
    if (!Array.isArray(items) || items.length === 0) return [];
    const safeItems = items.slice(0, 12);
    const created: ExpiryReminderRecord[] = [];
    for (const item of safeItems) {
      try {
        created.push(this.createReminder(sessionId, { ...item, product_id: productId }));
      } catch (err: any) {
        // Skip invalid preset only if multiple items were requested without crashing whole batch
        if (safeItems.length === 1) throw err;
        console.warn('[ExpiryReminderService] skipped reminder item:', err?.message || err);
      }
    }
    return created;
  }

  getReminder(sessionId: string, reminderId: string): ExpiryReminderRecord | null {
    const db = sqliteClient.getDb();
    const row = db
      .prepare('SELECT * FROM expiry_reminders WHERE id = ? AND session_id = ?')
      .get(reminderId, sessionId);
    return row ? rowToReminder(row) : null;
  }

  listReminders(
    sessionId: string,
    opts?: {
      productId?: number;
      status?: string;
      scope?: 'upcoming' | 'today' | 'failed' | 'completed' | 'all';
      limit?: number;
    }
  ): ExpiryReminderRecord[] {
    const db = sqliteClient.getDb();
    const prefs = this.getPreferences(sessionId);
    const todayKey = getLocalDateKey(new Date(), prefs.timezone);

    const clauses: string[] = ['session_id = ?'];
    const params: any[] = [sessionId];

    if (opts?.productId !== undefined && Number.isFinite(Number(opts.productId))) {
      clauses.push('product_id = ?');
      params.push(Number(opts.productId));
    }
    if (opts?.status) {
      clauses.push('status = ?');
      params.push(String(opts.status));
    }

    const scope = opts?.scope || 'all';
    if (scope === 'upcoming') {
      clauses.push(`enabled = 1 AND status IN ('scheduled', 'retrying', 'processing')`);
    } else if (scope === 'today') {
      clauses.push(`local_date = ? AND status != 'cancelled'`);
      params.push(todayKey);
    } else if (scope === 'failed') {
      clauses.push(`status = 'failed'`);
    } else if (scope === 'completed') {
      clauses.push(`status IN ('sent', 'completed')`);
    }

    const limit = Math.max(1, Math.min(200, Number(opts?.limit || 100)));
    params.push(limit);

    const rows = db
      .prepare(
        `SELECT * FROM expiry_reminders
         WHERE ${clauses.join(' AND ')}
         ORDER BY scheduled_at_utc ASC
         LIMIT ?`
      )
      .all(...params);
    return rows.map(rowToReminder);
  }

  getNextScheduledForProduct(sessionId: string, productId: number): ExpiryReminderRecord | null {
    const db = sqliteClient.getDb();
    const row = db
      .prepare(
        `SELECT * FROM expiry_reminders
         WHERE session_id = ? AND product_id = ?
           AND enabled = 1 AND status IN ('scheduled', 'retrying')
         ORDER BY scheduled_at_utc ASC
         LIMIT 1`
      )
      .get(sessionId, productId);
    return row ? rowToReminder(row) : null;
  }

  updateReminder(sessionId: string, reminderId: string, patch: UpdateReminderPatch): ExpiryReminderRecord | null {
    const existing = this.getReminder(sessionId, reminderId);
    if (!existing) return null;

    const productName =
      patch.product_name !== undefined && String(patch.product_name).trim()
        ? String(patch.product_name).trim()
        : existing.product_name;
    const expiryDate =
      patch.expiry_date !== undefined
        ? patch.expiry_date && isValidLocalDate(patch.expiry_date)
          ? patch.expiry_date.trim()
          : null
        : existing.expiry_date;
    const presetType: ReminderPresetType =
      patch.preset_type && VALID_PRESETS.has(patch.preset_type)
        ? patch.preset_type
        : existing.preset_type;
    const timezone =
      patch.timezone !== undefined
        ? (() => {
            if (!isValidTimeZone(patch.timezone)) throw new Error('Invalid IANA timezone');
            return patch.timezone.trim();
          })()
        : existing.timezone;
    const localTime =
      patch.local_time !== undefined ? patch.local_time.trim() : existing.local_time;
    if (!isValidLocalTime(localTime)) {
      throw new Error('Invalid local_time (expected HH:mm).');
    }

    let localDate = patch.local_date !== undefined ? patch.local_date.trim() : existing.local_date;
    if (patch.preset_type && patch.preset_type !== 'custom' && expiryDate) {
      localDate = computePresetDate(expiryDate, patch.preset_type);
    } else if (patch.expiry_date !== undefined && presetType !== 'custom' && expiryDate && patch.local_date === undefined) {
      localDate = computePresetDate(expiryDate, presetType);
    }
    if (!isValidLocalDate(localDate)) {
      throw new Error('Invalid local_date (expected YYYY-MM-DD).');
    }

    const repeatFrequency: ReminderRepeatFrequency =
      patch.repeat_frequency && VALID_REPEATS.has(patch.repeat_frequency)
        ? patch.repeat_frequency
        : existing.repeat_frequency;
    const enabled = patch.enabled !== undefined ? Boolean(patch.enabled) : existing.enabled;
    const notes = patch.notes !== undefined ? (patch.notes ? String(patch.notes).trim().slice(0, 280) : null) : existing.notes;
    const scheduledAtUtc = localDateTimeToUtcIso(localDate, localTime, timezone);
    const scheduleChanged = scheduledAtUtc !== existing.scheduled_at_utc;

    let nextStatus: ReminderStatus = existing.status;
    let nextRetryAt: string | null = existing.next_retry_at;
    let retryCount = existing.retry_count;
    if (!enabled) {
      nextStatus = 'cancelled';
      nextRetryAt = null;
    } else if (scheduleChanged || (!existing.enabled && enabled)) {
      nextStatus = 'scheduled';
      nextRetryAt = null;
      retryCount = 0;
    }

    const now = new Date().toISOString();
    const db = sqliteClient.getDb();
    db.prepare(
      `UPDATE expiry_reminders
       SET product_name = ?, expiry_date = ?, preset_type = ?,
           scheduled_at_utc = ?, local_date = ?, local_time = ?,
           timezone = ?, repeat_frequency = ?, enabled = ?,
           status = ?, retry_count = ?, next_retry_at = ?,
           locked_by = NULL, locked_until = NULL, notes = ?, updated_at = ?
       WHERE id = ? AND session_id = ?`
    ).run(
      productName,
      expiryDate,
      presetType,
      scheduledAtUtc,
      localDate,
      localTime,
      timezone,
      repeatFrequency,
      enabled ? 1 : 0,
      nextStatus,
      retryCount,
      nextRetryAt,
      notes,
      now,
      reminderId,
      sessionId
    );

    const updated = this.getReminder(sessionId, reminderId);
    if (updated) {
      try {
        webPushService.syncReminderPushJob(updated);
      } catch {}
    }
    eventManager.broadcastToSession(sessionId, 'reminder.updated', {
      action: 'updated',
      reminder: updated,
    });
    return updated;
  }

  deleteReminder(sessionId: string, reminderId: string): boolean {
    const db = sqliteClient.getDb();
    const res = db
      .prepare('DELETE FROM expiry_reminders WHERE id = ? AND session_id = ?')
      .run(reminderId, sessionId);
    const deleted = Number(res.changes || 0) > 0;
    if (deleted) {
      try {
        webPushService.cancelReminderPushJobs(sessionId, reminderId, undefined, 'reminder_deleted');
      } catch {}
      eventManager.broadcastToSession(sessionId, 'reminder.updated', {
        action: 'deleted',
        id: reminderId,
      });
    }
    return deleted;
  }

  /**
   * Enables or disables pending reminders for a product without deleting historical delivery records.
   */
  toggleProductReminders(sessionId: string, productId: number, enabled: boolean): number {
    const db = sqliteClient.getDb();
    const now = new Date().toISOString();
    const nextStatus = enabled ? 'scheduled' : 'cancelled';
    const res = enabled
      ? db
          .prepare(
            `UPDATE expiry_reminders
             SET enabled = 1, status = 'scheduled', locked_by = NULL, locked_until = NULL, updated_at = ?
             WHERE session_id = ? AND product_id = ? AND status = 'cancelled'`
          )
          .run(now, sessionId, productId)
      : db
          .prepare(
            `UPDATE expiry_reminders
             SET enabled = 0, status = ?, locked_by = NULL, locked_until = NULL, next_retry_at = NULL, updated_at = ?
             WHERE session_id = ? AND product_id = ? AND status IN ('scheduled', 'retrying', 'processing')`
          )
          .run(nextStatus, now, sessionId, productId);

    const changes = Number(res.changes || 0);
    if (changes > 0) {
      try {
        if (enabled) {
          for (const rem of this.listReminders(sessionId, { productId, limit: 100 })) {
            webPushService.syncReminderPushJob(rem);
          }
        } else {
          webPushService.cancelReminderPushJobs(sessionId, undefined, productId, 'product_reminders_paused');
        }
      } catch {}
      eventManager.broadcastToSession(sessionId, 'reminder.updated', {
        action: 'toggled',
        product_id: productId,
        enabled,
        affected: changes,
      });
    }
    return changes;
  }

  /**
   * Called automatically when a product's expiry date or name changes.
   * Recalculates preset reminders (7d/3d/1d/0d) and keeps custom reminders valid.
   */
  onProductUpdated(sessionId: string, productId: number, productName: string, newExpiryDate: string | null): number {
    const existing = this.listReminders(sessionId, { productId, limit: 100 });
    const now = new Date().toISOString();
    let updatedCount = 0;

    for (const rem of existing) {
      if (rem.status === 'completed' || rem.status === 'sent') continue;
      if (rem.preset_type !== 'custom') {
        if (!newExpiryDate) {
          this.updateReminder(sessionId, rem.id, {
            product_name: productName,
            expiry_date: null,
            enabled: false,
          });
          updatedCount += 1;
        } else {
          const recalculatedDate = computePresetDate(newExpiryDate, rem.preset_type);
          this.updateReminder(sessionId, rem.id, {
            product_name: productName,
            expiry_date: newExpiryDate,
            local_date: recalculatedDate,
            enabled: rem.enabled,
          });
          updatedCount += 1;
        }
      } else if (rem.product_name !== productName || rem.expiry_date !== newExpiryDate) {
        const db = sqliteClient.getDb();
        db.prepare(
          `UPDATE expiry_reminders SET product_name = ?, expiry_date = ?, updated_at = ? WHERE id = ? AND session_id = ?`
        ).run(productName, newExpiryDate, now, rem.id, sessionId);
        updatedCount += 1;
      }
    }
    return updatedCount;
  }

  /**
   * Called automatically when a product is consumed, discarded, or deleted.
   * Cancels all future pending/retrying reminders while preserving delivery history.
   */
  onProductClosed(sessionId: string, productId: number, reason: 'consumed' | 'discarded' | 'deleted'): number {
    const db = sqliteClient.getDb();
    const now = new Date().toISOString();
    const res = db
      .prepare(
        `UPDATE expiry_reminders
         SET enabled = 0, status = 'cancelled', last_error = ?, locked_by = NULL, locked_until = NULL, next_retry_at = NULL, updated_at = ?
         WHERE session_id = ? AND product_id = ? AND status IN ('scheduled', 'retrying', 'processing')`
      )
      .run(`cancelled:product_${reason}`, now, sessionId, productId);
    const changes = Number(res.changes || 0);
    if (changes > 0) {
      try {
        webPushService.cancelReminderPushJobs(sessionId, undefined, productId, `product_${reason}`);
      } catch {}
      eventManager.broadcastToSession(sessionId, 'reminder.updated', {
        action: 'cancelled_by_product',
        product_id: productId,
        reason,
        affected: changes,
      });
    }
    return changes;
  }

  getDeliveryHistory(
    sessionId: string,
    opts?: { reminderId?: string; productId?: number; limit?: number }
  ): ExpiryReminderDeliveryRecord[] {
    const db = sqliteClient.getDb();
    const limit = Math.max(1, Math.min(200, Number(opts?.limit || 50)));
    if (opts?.reminderId) {
      const rows = db
        .prepare(
          `SELECT * FROM expiry_reminder_deliveries
           WHERE session_id = ? AND reminder_id = ?
           ORDER BY attempted_at DESC LIMIT ?`
        )
        .all(sessionId, opts.reminderId, limit);
      return rows.map(rowToDelivery);
    }
    if (opts?.productId !== undefined) {
      const rows = db
        .prepare(
          `SELECT d.* FROM expiry_reminder_deliveries d
           JOIN expiry_reminders r ON r.id = d.reminder_id
           WHERE d.session_id = ? AND r.product_id = ?
           ORDER BY d.attempted_at DESC LIMIT ?`
        )
        .all(sessionId, Number(opts.productId), limit);
      return rows.map(rowToDelivery);
    }
    const rows = db
      .prepare(
        `SELECT * FROM expiry_reminder_deliveries
         WHERE session_id = ?
         ORDER BY attempted_at DESC LIMIT ?`
      )
      .all(sessionId, limit);
    return rows.map(rowToDelivery);
  }

  private countDeliveredToday(sessionId: string, timeZone: string, nowDate = new Date()): number {
    const db = sqliteClient.getDb();
    const todayKey = getLocalDateKey(nowDate, timeZone);
    const dayStartUtc = localDateTimeToUtcIso(todayKey, '00:00', timeZone);
    const dayEndUtc = localDateTimeToUtcIso(addDaysToDateKey(todayKey, 1), '00:00', timeZone);
    const row = db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM expiry_reminder_deliveries
         WHERE session_id = ? AND status IN ('delivered', 'queued')
           AND attempted_at >= ? AND attempted_at < ?`
      )
      .get(sessionId, dayStartUtc, dayEndUtc) as { cnt?: number } | undefined;
    return Number(row?.cnt || 0);
  }

  /**
   * Atomically claims due reminders (also recovers stale processing locks from crashed/restarted instances).
   * Respects quiet hours deferral, daily limit, and per-occurrence idempotency keys.
   */
  claimDueReminders(opts?: {
    sessionId?: string;
    now?: Date;
    limit?: number;
    workerId?: string;
    broadcastSse?: boolean;
  }): Array<{
    reminder: ExpiryReminderRecord;
    deliveryId: string;
    idempotencyKey: string;
    soundEnabled: boolean;
  }> {
    const db = sqliteClient.getDb();
    const nowDate = opts?.now || new Date();
    const nowIso = nowDate.toISOString();
    const lockUntilIso = new Date(nowDate.getTime() + CLAIM_LOCK_TTL_MS).toISOString();
    const workerId = opts?.workerId || this.workerId;
    const limit = Math.max(1, Math.min(100, Number(opts?.limit || 30)));

    // 1. Recover any stale 'processing' locks (e.g., server restart mid-delivery)
    db.prepare(
      `UPDATE expiry_reminders
       SET status = 'scheduled', locked_by = NULL, locked_until = NULL, updated_at = ?
       WHERE status = 'processing' AND locked_until IS NOT NULL AND locked_until <= ?`
    ).run(nowIso, nowIso);

    // 2. Select candidate due rows
    const candidates = (opts?.sessionId
      ? db
          .prepare(
            `SELECT * FROM expiry_reminders
             WHERE session_id = ?
               AND enabled = 1
               AND status IN ('scheduled', 'retrying')
               AND (
                 (status = 'scheduled' AND scheduled_at_utc <= ?)
                 OR (status = 'retrying' AND (next_retry_at IS NULL OR next_retry_at <= ?))
               )
             ORDER BY scheduled_at_utc ASC
             LIMIT ?`
          )
          .all(opts.sessionId, nowIso, nowIso, limit)
      : db
          .prepare(
            `SELECT * FROM expiry_reminders
             WHERE enabled = 1
               AND status IN ('scheduled', 'retrying')
               AND (
                 (status = 'scheduled' AND scheduled_at_utc <= ?)
                 OR (status = 'retrying' AND (next_retry_at IS NULL OR next_retry_at <= ?))
               )
             ORDER BY scheduled_at_utc ASC
             LIMIT ?`
          )
          .all(nowIso, nowIso, limit)) as any[];

    const claimed: Array<{
      reminder: ExpiryReminderRecord;
      deliveryId: string;
      idempotencyKey: string;
      soundEnabled: boolean;
    }> = [];

    for (const row of candidates) {
      const claimRes = db
        .prepare(
          `UPDATE expiry_reminders
           SET status = 'processing', locked_by = ?, locked_until = ?, updated_at = ?
           WHERE id = ? AND status IN ('scheduled', 'retrying')
             AND (locked_until IS NULL OR locked_until <= ?)`
        )
        .run(workerId, lockUntilIso, nowIso, row.id, nowIso);
      if (Number(claimRes.changes || 0) !== 1) continue;

      const rem = rowToReminder(row);
      const prefs = this.getPreferences(rem.session_id);
      const nowLocal = utcIsoToLocalParts(nowIso, prefs.timezone);

      // Quiet hours deferral check (unless product is already expired today or before)
      const isAlreadyExpired =
        Boolean(rem.expiry_date) && compareDateKeys(rem.expiry_date!, nowLocal.localDate) <= 0;
      if (
        prefs.quiet_hours_enabled &&
        !isAlreadyExpired &&
        isTimeWithinQuietHours(nowLocal.localTime, prefs.quiet_hours_start, prefs.quiet_hours_end)
      ) {
        const deferredUtc = computeQuietHoursEndUtcIso(
          nowIso,
          prefs.quiet_hours_start,
          prefs.quiet_hours_end,
          prefs.timezone
        );
        const deferredLocal = utcIsoToLocalParts(deferredUtc, rem.timezone);
        db.prepare(
          `UPDATE expiry_reminders
           SET status = 'scheduled', scheduled_at_utc = ?, local_date = ?, local_time = ?,
               locked_by = NULL, locked_until = NULL, last_error = 'deferred_quiet_hours', updated_at = ?
           WHERE id = ?`
        ).run(deferredUtc, deferredLocal.localDate, deferredLocal.localTime, nowIso, rem.id);
        this.recordDeliverySafe({
          reminderId: rem.id,
          sessionId: rem.session_id,
          status: 'deferred_quiet_hours',
          attemptedAt: nowIso,
          deliveredAt: null,
          errorMessage: `Deferred until quiet hours end (${deferredLocal.localDate} ${deferredLocal.localTime} ${rem.timezone})`,
          retryCount: rem.retry_count,
          idempotencyKey: `rem_qh:${rem.id}:${rem.scheduled_at_utc}`,
          payload: { deferred_to_utc: deferredUtc },
        });
        continue;
      }

      // Daily limit check
      const deliveredToday = this.countDeliveredToday(rem.session_id, prefs.timezone, nowDate);
      if (deliveredToday >= prefs.daily_limit) {
        const tomorrowDate = addDaysToDateKey(nowLocal.localDate, 1);
        const nextUtc = localDateTimeToUtcIso(tomorrowDate, prefs.default_time, prefs.timezone);
        db.prepare(
          `UPDATE expiry_reminders
           SET status = 'scheduled', scheduled_at_utc = ?, local_date = ?, local_time = ?,
               locked_by = NULL, locked_until = NULL, last_error = 'skipped_daily_limit', updated_at = ?
           WHERE id = ?`
        ).run(nextUtc, tomorrowDate, prefs.default_time, nowIso, rem.id);
        this.recordDeliverySafe({
          reminderId: rem.id,
          sessionId: rem.session_id,
          status: 'skipped_limit',
          attemptedAt: nowIso,
          deliveredAt: null,
          errorMessage: `Daily reminder limit (${prefs.daily_limit}) reached; rescheduled for ${tomorrowDate} ${prefs.default_time}.`,
          retryCount: rem.retry_count,
          idempotencyKey: `rem_lim:${rem.id}:${nowLocal.localDate}`,
          payload: { daily_limit: prefs.daily_limit },
        });
        continue;
      }

      // Idempotency guard per (reminder_id, scheduled_at_utc)
      const idempotencyKey = `rem:${rem.id}:${rem.scheduled_at_utc}`;
      const alreadyDelivered = db
        .prepare(
          `SELECT id FROM expiry_reminder_deliveries WHERE idempotency_key = ? AND status = 'delivered'`
        )
        .get(idempotencyKey);
      if (alreadyDelivered) {
        this.advanceOrCompleteReminder(rem, nowIso);
        continue;
      }

      const deliveryId = this.recordDeliverySafe({
        reminderId: rem.id,
        sessionId: rem.session_id,
        status: 'queued',
        attemptedAt: nowIso,
        deliveredAt: null,
        errorMessage: null,
        retryCount: rem.retry_count,
        idempotencyKey,
        payload: {
          product_id: rem.product_id,
          product_name: rem.product_name,
          expiry_date: rem.expiry_date,
          local_date: rem.local_date,
          local_time: rem.local_time,
          timezone: rem.timezone,
          sound_enabled: prefs.sound_enabled,
        },
      });

      const currentRem = this.getReminder(rem.session_id, rem.id)!;
      claimed.push({
        reminder: currentRem,
        deliveryId,
        idempotencyKey,
        soundEnabled: prefs.sound_enabled,
      });

      if (opts?.broadcastSse !== false) {
        eventManager.broadcastToSession(rem.session_id, 'expiry.reminder_due', {
          reminder: currentRem,
          delivery_id: deliveryId,
          sound_enabled: prefs.sound_enabled,
          title: currentRem.expiry_date
            ? `Reminder: ${currentRem.product_name} (Exp ${currentRem.expiry_date})`
            : `Reminder: ${currentRem.product_name}`,
          message:
            currentRem.notes ||
            `Scheduled reminder for ${currentRem.product_name} (${currentRem.local_date} ${currentRem.local_time}).`,
        });
      }
    }

    return claimed;
  }

  private recordDeliverySafe(input: {
    reminderId: string;
    sessionId: string;
    status: ExpiryReminderDeliveryRecord['status'];
    attemptedAt: string;
    deliveredAt: string | null;
    errorMessage: string | null;
    retryCount: number;
    idempotencyKey: string;
    payload: Record<string, any>;
  }): string {
    const db = sqliteClient.getDb();
    const existing = db
      .prepare('SELECT id FROM expiry_reminder_deliveries WHERE idempotency_key = ?')
      .get(input.idempotencyKey) as { id?: string } | undefined;
    if (existing?.id) {
      db.prepare(
        `UPDATE expiry_reminder_deliveries
         SET status = ?, attempted_at = ?, delivered_at = ?, error_message = ?, retry_count = ?, payload_json = ?
         WHERE id = ?`
      ).run(
        input.status,
        input.attemptedAt,
        input.deliveredAt,
        input.errorMessage,
        input.retryCount,
        JSON.stringify(input.payload),
        existing.id
      );
      return existing.id;
    }

    const id = makeId('deliv');
    db.prepare(
      `INSERT INTO expiry_reminder_deliveries (
        id, reminder_id, session_id, channel, status, attempted_at,
        delivered_at, error_message, retry_count, idempotency_key, payload_json
      ) VALUES (?, ?, ?, 'browser_popup', ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      input.reminderId,
      input.sessionId,
      input.status,
      input.attemptedAt,
      input.deliveredAt,
      input.errorMessage,
      input.retryCount,
      input.idempotencyKey,
      JSON.stringify(input.payload)
    );
    return id;
  }

  private advanceOrCompleteReminder(rem: ExpiryReminderRecord, nowIso: string): ExpiryReminderRecord {
    const db = sqliteClient.getDb();
    const shouldRepeat =
      rem.repeat_frequency === 'daily' ||
      (rem.repeat_frequency === 'daily_until_expiry' &&
        Boolean(rem.expiry_date) &&
        compareDateKeys(rem.local_date, rem.expiry_date!) < 0);

    if (shouldRepeat) {
      const nextDate = addDaysToDateKey(rem.local_date, 1);
      const nextUtc = localDateTimeToUtcIso(nextDate, rem.local_time, rem.timezone);
      db.prepare(
        `UPDATE expiry_reminders
         SET status = 'scheduled', scheduled_at_utc = ?, local_date = ?,
             last_delivered_at = ?, last_error = NULL, retry_count = 0,
             next_retry_at = NULL, locked_by = NULL, locked_until = NULL, updated_at = ?
         WHERE id = ? AND session_id = ?`
      ).run(nextUtc, nextDate, nowIso, nowIso, rem.id, rem.session_id);
    } else {
      db.prepare(
        `UPDATE expiry_reminders
         SET status = 'completed', last_delivered_at = ?, last_error = NULL,
             next_retry_at = NULL, locked_by = NULL, locked_until = NULL, updated_at = ?
         WHERE id = ? AND session_id = ?`
      ).run(nowIso, nowIso, rem.id, rem.session_id);
    }
    const updated = this.getReminder(rem.session_id, rem.id)!;
    try {
      webPushService.syncReminderPushJob(updated);
    } catch {}
    return updated;
  }

  /**
   * Browser acknowledges popup delivery (or failure triggering exponential backoff retry).
   */
  acknowledgeDelivery(
    sessionId: string,
    reminderId: string,
    result: { status: 'delivered' | 'failed'; error?: string; now?: Date }
  ): ExpiryReminderRecord | null {
    const rem = this.getReminder(sessionId, reminderId);
    if (!rem) return null;

    const db = sqliteClient.getDb();
    const nowDate = result.now || new Date();
    const nowIso = nowDate.toISOString();
    const idempotencyKey = `rem:${rem.id}:${rem.scheduled_at_utc}`;

    if (result.status === 'delivered') {
      this.recordDeliverySafe({
        reminderId: rem.id,
        sessionId,
        status: 'delivered',
        attemptedAt: nowIso,
        deliveredAt: nowIso,
        errorMessage: null,
        retryCount: rem.retry_count,
        idempotencyKey,
        payload: {
          product_id: rem.product_id,
          product_name: rem.product_name,
          local_date: rem.local_date,
          local_time: rem.local_time,
        },
      });
      const updated = this.advanceOrCompleteReminder(rem, nowIso);
      eventManager.broadcastToSession(sessionId, 'reminder.updated', {
        action: 'delivered',
        reminder: updated,
      });
      return updated;
    }

    // Transient failure -> exponential backoff retry up to max_retries
    const nextRetryCount = rem.retry_count + 1;
    const errMsg = String(result.error || 'Browser popup delivery failed').slice(0, 240);

    if (nextRetryCount <= rem.max_retries) {
      const delayMs = BACKOFF_MS[Math.min(nextRetryCount - 1, BACKOFF_MS.length - 1)];
      const nextRetryIso = new Date(nowDate.getTime() + delayMs).toISOString();
      db.prepare(
        `UPDATE expiry_reminders
         SET status = 'retrying', retry_count = ?, next_retry_at = ?, last_error = ?,
             locked_by = NULL, locked_until = NULL, updated_at = ?
         WHERE id = ? AND session_id = ?`
      ).run(nextRetryCount, nextRetryIso, errMsg, nowIso, rem.id, sessionId);
      this.recordDeliverySafe({
        reminderId: rem.id,
        sessionId,
        status: 'retrying',
        attemptedAt: nowIso,
        deliveredAt: null,
        errorMessage: errMsg,
        retryCount: nextRetryCount,
        idempotencyKey,
        payload: { next_retry_at: nextRetryIso },
      });
    } else {
      db.prepare(
        `UPDATE expiry_reminders
         SET status = 'failed', retry_count = ?, next_retry_at = NULL, last_error = ?,
             locked_by = NULL, locked_until = NULL, updated_at = ?
         WHERE id = ? AND session_id = ?`
      ).run(nextRetryCount, errMsg, nowIso, rem.id, sessionId);
      this.recordDeliverySafe({
        reminderId: rem.id,
        sessionId,
        status: 'failed',
        attemptedAt: nowIso,
        deliveredAt: null,
        errorMessage: errMsg,
        retryCount: nextRetryCount,
        idempotencyKey,
        payload: { terminal_failure: true },
      });
    }

    const updated = this.getReminder(sessionId, rem.id)!;
    eventManager.broadcastToSession(sessionId, 'reminder.updated', {
      action: updated.status,
      reminder: updated,
    });
    return updated;
  }

  start(intervalMs = 15_000): void {
    if (process.env.KM_NO_LISTEN === '1' || process.env.VERCEL) return;
    if (this.timer) return;
    this.timer = setInterval(() => {
      if (this.isSweeping) return;
      this.isSweeping = true;
      try {
        this.claimDueReminders({ broadcastSse: true });
      } catch (err: any) {
        console.error('[ExpiryReminderService] sweep error:', err?.message || err);
      } finally {
        this.isSweeping = false;
      }
    }, intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}

export const expiryReminderService = new ExpiryReminderService();
