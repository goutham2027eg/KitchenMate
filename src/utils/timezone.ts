/**
 * Lightweight local date helper (defaults to DEFAULT_TIMEZONE or Asia/Kolkata).
 */
export function getLocalDateKey(date: Date = new Date(), timeZone?: string): string {
  const tz = (timeZone || process.env.DEFAULT_TIMEZONE || 'Asia/Kolkata').trim() || 'Asia/Kolkata';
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
