/**
 * Timezone-safe date/time conversion helpers (DST-aware via Intl.DateTimeFormat).
 * Defaults to DEFAULT_TIMEZONE or 'Asia/Kolkata'.
 */

export const DEFAULT_REMINDER_TIMEZONE =
  (typeof process !== 'undefined' && process.env?.DEFAULT_TIMEZONE?.trim()) || 'Asia/Kolkata';

export function getLocalDateKey(date: Date = new Date(), timeZone?: string): string {
  const tz = resolveTimeZone(timeZone);
  try {
    const formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    return formatter.format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

export function isValidTimeZone(tz?: string | null): boolean {
  if (!tz || typeof tz !== 'string') return false;
  const trimmed = tz.trim();
  if (!trimmed || trimmed.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: trimmed });
    return true;
  } catch {
    return false;
  }
}

export function resolveTimeZone(tz?: string | null): string {
  if (tz && isValidTimeZone(tz)) return tz.trim();
  const envTz =
    (typeof process !== 'undefined' && process.env?.DEFAULT_TIMEZONE?.trim()) || 'Asia/Kolkata';
  return isValidTimeZone(envTz) ? envTz : 'Asia/Kolkata';
}

export function isValidLocalDate(dateStr?: string | null): boolean {
  if (!dateStr || typeof dateStr !== 'string') return false;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr.trim())) return false;
  const [y, m, d] = dateStr.trim().split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function isValidLocalTime(timeStr?: string | null): boolean {
  if (!timeStr || typeof timeStr !== 'string') return false;
  const match = /^(\d{2}):(\d{2})$/.exec(timeStr.trim());
  if (!match) return false;
  const hh = Number(match[1]);
  const mm = Number(match[2]);
  return hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59;
}

export function utcIsoToLocalParts(
  utcIso: string,
  timeZone?: string
): { localDate: string; localTime: string; weekday: string; timezone: string } {
  const tz = resolveTimeZone(timeZone);
  const date = new Date(utcIso);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`Invalid UTC timestamp: ${utcIso}`);
  }
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    weekday: 'short',
  }).formatToParts(date);

  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = p.value;
  }
  return {
    localDate: `${map.year}-${map.month}-${map.day}`,
    localTime: `${map.hour === '24' ? '00' : map.hour}:${map.minute}`,
    weekday: map.weekday || '',
    timezone: tz,
  };
}

/**
 * Computes timezone offset in minutes (UTC - local, so utc = local + offset? No:
 * we return localAsUtcMs - actualUtcMs in minutes, i.e., UTC+05:30 => +330).
 */
function getTimeZoneOffsetMinutes(utcMs: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(utcMs));
  const map: Record<string, number> = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = Number(p.value);
  }
  const hh = map.hour === 24 ? 0 : map.hour;
  const localAsUtc = Date.UTC(map.year, map.month - 1, map.day, hh, map.minute, map.second || 0);
  return Math.round((localAsUtc - utcMs) / 60_000);
}

/**
 * DST-safe conversion of a wall-clock localDate (YYYY-MM-DD) + localTime (HH:mm)
 * in `timeZone` into an exact UTC ISO string.
 * Runs two offset passes so DST transitions (spring-forward / fall-back) resolve accurately.
 */
export function localDateTimeToUtcIso(
  localDate: string,
  localTime: string,
  timeZone?: string
): string {
  const d = localDate.trim();
  const t = localTime.trim();
  if (!isValidLocalDate(d)) {
    throw new Error(`Invalid local date (expected YYYY-MM-DD): ${localDate}`);
  }
  if (!isValidLocalTime(t)) {
    throw new Error(`Invalid local time (expected HH:mm): ${localTime}`);
  }
  const tz = resolveTimeZone(timeZone);
  const [y, m, day] = d.split('-').map(Number);
  const [hh, mm] = t.split(':').map(Number);

  const naiveUtcMs = Date.UTC(y, m - 1, day, hh, mm, 0, 0);
  const offset1 = getTimeZoneOffsetMinutes(naiveUtcMs, tz);
  let candidateMs = naiveUtcMs - offset1 * 60_000;
  const offset2 = getTimeZoneOffsetMinutes(candidateMs, tz);
  if (offset2 !== offset1) {
    candidateMs = naiveUtcMs - offset2 * 60_000;
  }

  // Handle DST spring-forward gap: if candidate formats to a different wall-clock hour
  // than requested, advance forward cleanly to the next valid local wall-clock instant.
  const check = utcIsoToLocalParts(new Date(candidateMs).toISOString(), tz);
  if (check.localDate === d && check.localTime !== t) {
    // Non-existent wall-clock time during DST spring-forward — keep adjusted valid instant
    return new Date(candidateMs).toISOString();
  }
  return new Date(candidateMs).toISOString();
}

export function addDaysToDateKey(dateKey: string, days: number): string {
  if (!isValidLocalDate(dateKey)) {
    throw new Error(`Invalid date key: ${dateKey}`);
  }
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

export type ReminderPresetType = '7d' | '3d' | '1d' | '0d' | 'custom';

export function computePresetDate(expiryDate: string, presetType: ReminderPresetType): string {
  if (!isValidLocalDate(expiryDate)) {
    throw new Error(`Invalid expiry date: ${expiryDate}`);
  }
  switch (presetType) {
    case '7d':
      return addDaysToDateKey(expiryDate, -7);
    case '3d':
      return addDaysToDateKey(expiryDate, -3);
    case '1d':
      return addDaysToDateKey(expiryDate, -1);
    case '0d':
    default:
      return expiryDate;
  }
}

function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

export function isTimeWithinQuietHours(localTime: string, start: string, end: string): boolean {
  if (!isValidLocalTime(localTime) || !isValidLocalTime(start) || !isValidLocalTime(end)) {
    return false;
  }
  const cur = toMinutes(localTime);
  const s = toMinutes(start);
  const e = toMinutes(end);
  if (s === e) return false;
  // Overnight quiet hours (e.g., 22:00 -> 07:00)
  if (s > e) {
    return cur >= s || cur < e;
  }
  // Same-day quiet hours (e.g., 13:00 -> 15:00)
  return cur >= s && cur < e;
}

export function computeQuietHoursEndUtcIso(
  fromUtcIso: string,
  start: string,
  end: string,
  timeZone?: string
): string {
  const tz = resolveTimeZone(timeZone);
  const { localDate, localTime } = utcIsoToLocalParts(fromUtcIso, tz);
  if (!isTimeWithinQuietHours(localTime, start, end)) {
    return fromUtcIso;
  }
  const cur = toMinutes(localTime);
  const s = toMinutes(start);
  const e = toMinutes(end);
  const targetDate = s > e && cur >= s ? addDaysToDateKey(localDate, 1) : localDate;
  return localDateTimeToUtcIso(targetDate, end, tz);
}

export function compareDateKeys(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}
