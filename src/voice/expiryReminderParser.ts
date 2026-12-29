/**
 * Natural-language Expiry Reminder parser for English, Tamil, and Tanglish.
 * Converts phrases like:
 *  - "Remind me about milk tomorrow at 9 AM"
 *  - "Naalaiku morning 9 maniku milk reminder kudu"
 *  - "Change my milk reminder to 6 PM"
 *  - "Cancel the reminder for eggs"
 *  - "Tomato expiry aagurathukku munnadi notify pannu"
 *  - "Remind me every morning until the expiry date"
 * into structured reminder proposals WITHOUT silently creating ambiguous schedules.
 */

import {
  addDaysToDateKey,
  getLocalDateKey,
  resolveTimeZone,
} from '../utils/timezone.js';
import type { ReminderRepeatFrequency } from '../services/expiryReminderService.js';
import type { ReminderPresetType } from '../utils/timezone.js';

export interface ParsedReminderIntent {
  action: 'create' | 'update' | 'cancel';
  productQuery: string | null;
  localDate: string | null;
  localTime: string | null;
  presetType: ReminderPresetType;
  repeatFrequency: ReminderRepeatFrequency;
  ambiguous: boolean;
  reason?: string;
}

const TAMIL_PRODUCT_MAP: Array<[RegExp, string]> = [
  [/பால்/g, 'milk'],
  [/தக்காளி/g, 'tomato'],
  [/முட்டை/g, 'eggs'],
  [/பிரெட்|ரொட்டி/g, 'bread'],
  [/தயிர்/g, 'curd'],
  [/வெங்காயம்/g, 'onion'],
  [/பன்னீர்/g, 'paneer'],
  [/கீரை/g, 'spinach'],
  [/அரிசி/g, 'rice'],
  [/பூண்டு/g, 'garlic'],
];

function normalizeTamilText(raw: string): string {
  let text = String(raw || '').trim();
  for (const [rx, replacement] of TAMIL_PRODUCT_MAP) {
    text = text.replace(rx, replacement);
  }
  text = text
    .replace(/நாளைக்கு|நாளை/g, 'tomorrow')
    .replace(/இன்று|இன்னைக்கு/g, 'today')
    .replace(/காலை/g, 'morning')
    .replace(/மாலை/g, 'evening')
    .replace(/இரவு/g, 'night')
    .replace(/மதியம்/g, 'afternoon')
    .replace(/மணிக்கு|மணி/g, 'maniku')
    .replace(/மாத்து|மாற்று/g, 'change')
    .replace(/நீக்கு|ரத்து/g, 'cancel');
  return text;
}

function parseTimeFromText(text: string): string | null {
  const lower = text.toLowerCase();

  // Explicit 24h HH:mm
  const m24 = /\b([01]?\d|2[0-3]):([0-5]\d)\b/.exec(lower);
  if (m24 && !/\b(am|pm)\b/.test(lower)) {
    return `${String(Number(m24[1])).padStart(2, '0')}:${m24[2]}`;
  }

  // Explicit 12h with am/pm (e.g., "9 am", "6:30 pm")
  const m12 = /\b(1[0-2]|0?\d)(?::([0-5]\d))?\s*(am|pm)\b/.exec(lower);
  if (m12) {
    let h = Number(m12[1]);
    const min = m12[2] || '00';
    if (m12[3] === 'pm' && h < 12) h += 12;
    if (m12[3] === 'am' && h === 12) h = 0;
    return `${String(h).padStart(2, '0')}:${min}`;
  }

  // Tanglish "9 maniku", "evening 6 maniku", "morning 9 mani"
  const mMani = /\b(1[0-2]|0?\d)(?::([0-5]\d))?\s*manik?u?\b/.exec(lower);
  if (mMani) {
    let h = Number(mMani[1]);
    const min = mMani[2] || '00';
    const isPm = /\b(evening|night|afternoon|saayangalam|madhiyam|iravu|raathiri)\b/.test(lower);
    const isAm = /\b(morning|kaalai|kalai|early)\b/.test(lower);
    if (isPm && h < 12) h += 12;
    if (isAm && h === 12) h = 0;
    return `${String(h).padStart(2, '0')}:${min}`;
  }

  // Time-of-day defaults when no explicit hour given
  if (/\b(morning|kaalai|kalai)\b/.test(lower)) return '09:00';
  if (/\b(afternoon|noon|madhiyam)\b/.test(lower)) return '13:00';
  if (/\b(evening|saayangalam)\b/.test(lower)) return '18:00';
  if (/\b(night|iravu|raathiri)\b/.test(lower)) return '20:00';

  return null;
}

export function extractProductQueryFromReminder(
  rawText: string,
  inventoryNames: string[] = []
): string | null {
  const normalized = normalizeTamilText(rawText).toLowerCase();

  // First prefer exact/substring match against the user's actual pantry items (longest first)
  const sortedNames = [...inventoryNames]
    .map((n) => String(n || '').trim())
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);

  for (const name of sortedNames) {
    const low = name.toLowerCase();
    if (normalized.includes(low)) return name;
    // Also check individual word (e.g., "milk" matches "Fresh Dairy Milk")
    const words = low.split(/\s+/).filter((w) => w.length >= 3 && !['fresh', 'dairy', 'whole', 'wheat', 'country', 'organic'].includes(w));
    for (const w of words) {
      const stem = w.replace(/(?:es|s)$/i, '');
      const escaped = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const escapedStem = stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (
        new RegExp(`\\b${escaped}(?:es|s)?\\b`, 'i').test(normalized) ||
        (stem.length >= 3 && new RegExp(`\\b${escapedStem}(?:es|s)?\\b`, 'i').test(normalized))
      ) {
        return name;
      }
    }
  }

  // Fallback extraction of noun after common prepositions
  const m =
    /(?:about|for|my|the)\s+([a-z][a-z\s]{1,24}?)(?:\s+(?:tomorrow|today|at|on|reminder|every|before|when|expiry|expires|to|ah)\b|$)/i.exec(
      normalized
    ) ||
    /([a-z][a-z]{2,18})\s+(?:reminder|expiry|expires|aagurathukku)\b/i.exec(normalized);
  if (m && m[1]) {
    const candidate = m[1]
      .replace(/\b(the|my|me|an|a|ah|reminder|notify|alert|expiry)\b/gi, '')
      .trim();
    if (candidate.length >= 2) return candidate;
  }
  return null;
}

export function parseReminderNaturalLanguage(
  rawText: string,
  opts?: { timeZone?: string; now?: Date; inventoryNames?: string[]; defaultTime?: string }
): ParsedReminderIntent {
  const tz = resolveTimeZone(opts?.timeZone);
  const now = opts?.now || new Date();
  const todayKey = getLocalDateKey(now, tz);
  const normalized = normalizeTamilText(rawText);
  const lower = normalized.toLowerCase();

  let action: ParsedReminderIntent['action'] = 'create';
  if (/\b(cancel|delete|remove|stop|disable|off)\b/.test(lower)) {
    action = 'cancel';
  } else if (/\b(change|update|move|reschedule|shift|edit|maathu)\b/.test(lower)) {
    action = 'update';
  }

  const productQuery = extractProductQueryFromReminder(rawText, opts?.inventoryNames || []);
  const explicitTime = parseTimeFromText(lower);

  let repeatFrequency: ReminderRepeatFrequency = 'once';
  if (/\b(every\s*(?:day|morning|evening)|daily|ovvoru\s*naal|thinamum)\b/.test(lower)) {
    if (/\b(until|till|before|expiry|expires|mudiyura)\b/.test(lower)) {
      repeatFrequency = 'daily_until_expiry';
    } else {
      repeatFrequency = 'daily';
    }
  }

  let localDate: string | null = null;
  let presetType: ReminderPresetType = 'custom';

  const isoDateMatch = /\b(\d{4}-\d{2}-\d{2})\b/.exec(lower);
  const daysBeforeMatch = /\b(\d+)\s*(?:day|days|naal)\s*(?:before|munnadi)\b/.exec(lower);

  if (isoDateMatch) {
    localDate = isoDateMatch[1];
    presetType = 'custom';
  } else if (daysBeforeMatch) {
    const n = Number(daysBeforeMatch[1]);
    if (n === 7) presetType = '7d';
    else if (n === 3) presetType = '3d';
    else if (n === 1) presetType = '1d';
    else presetType = 'custom';
  } else if (/\b(tomorrow|naalaiku|naalai)\b/.test(lower)) {
    localDate = addDaysToDateKey(todayKey, 1);
    presetType = 'custom';
  } else if (/\b(today|inru|innaiku|indru)\b/.test(lower)) {
    localDate = todayKey;
    presetType = 'custom';
  } else if (/\b(before\s+(?:it\s+)?expir|expiry\s+aagurathukku\s+munnadi|munnadi)\b/.test(lower)) {
    presetType = '1d';
  } else if (/\b(when\s+.+\s+expir|on\s+expiry|expiry\s+day|expiry\s+aagum)\b/.test(lower)) {
    presetType = '0d';
  } else if (repeatFrequency === 'daily_until_expiry') {
    localDate = todayKey;
    presetType = 'custom';
  }

  const localTime = explicitTime || (action === 'create' ? opts?.defaultTime || '09:00' : null);

  let ambiguous = false;
  let reason: string | undefined;

  if (!productQuery) {
    ambiguous = true;
    reason = 'Which product should I set or modify the reminder for?';
  } else if (action === 'create' && !localDate && presetType === 'custom') {
    ambiguous = true;
    reason = 'Please tell me the exact date or expiry preset (e.g., tomorrow at 9 AM, 1 day before expiry, or on expiry day).';
  } else if (action === 'update' && !localTime && !localDate && presetType === 'custom') {
    ambiguous = true;
    reason = 'What new date or time should I move the reminder to?';
  }

  return {
    action,
    productQuery,
    localDate,
    localTime,
    presetType,
    repeatFrequency,
    ambiguous,
    reason,
  };
}
