/* Shared gift-card check-log rules.
 *
 * A check log is one record per week per card: importing the same card twice in
 * a week is a re-check, not two weeks of history. The source is kept so the
 * history can distinguish a CSV import from a manual check. This module is
 * deliberately pure (no DOM, no storage) because both storage.js and the cloud
 * merge use it, and neither should grow a browser dependency. */

export const GIFT_CARD_CHECK_LIMIT = 52;

/** Monday (`YYYY-MM-DD`) of the week containing a validated local date. */
export function giftCardCheckWeekKey(date) {
  const parts = String(date || '').split('-').map(Number);
  if (parts.length !== 3 || parts.some(part => !Number.isInteger(part))) return '';
  const [year, month, day] = parts;
  const stamp = Date.UTC(year, month - 1, day);
  const parsed = new Date(stamp);
  if (parsed.getUTCFullYear() !== year || parsed.getUTCMonth() !== month - 1 || parsed.getUTCDate() !== day) return '';
  const position = (parsed.getUTCDay() + 6) % 7;
  return new Date(stamp - position * 86400000).toISOString().slice(0, 10);
}

/** Collapse a card's checks to one per week, keeping the latest check that
 *  week, then retain the most recent year. Invalid records are ignored; the
 *  caller still validates dates and timestamps against the document rules. */
export function weeklyGiftCardChecks(items) {
  const byWeek = new Map();
  for (const item of Array.isArray(items) ? items : []) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const at = typeof item.at === 'string' ? item.at : '';
    const date = typeof item.date === 'string' ? item.date : '';
    const week = giftCardCheckWeekKey(date);
    if (!week || !at || !Number.isFinite(Date.parse(at))) continue;
    const current = byWeek.get(week);
    const source = item.source === 'manual' ? 'manual' : 'csv';
    // A CSV import is the stronger record of the same week. It wins a real
    // timestamp tie, and otherwise the later check wins as before.
    if (!current || at > current.at || (at === current.at && source === 'csv' && current.source !== 'csv')) {
      byWeek.set(week, { at, date, source });
    }
  }
  return [...byWeek.values()]
    .sort((a, b) => a.at.localeCompare(b.at))
    .slice(-GIFT_CARD_CHECK_LIMIT);
}
