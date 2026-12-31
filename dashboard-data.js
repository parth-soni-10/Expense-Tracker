/* ============================================================
   dashboard-data.js - pure arithmetic behind the dashboard's
   new pieces: the cash flow periods and the monthly pace ring.

   No DOM and no storage, so the numbers the dashboard draws are
   tested directly in Node (scripts/test-dashboard.mjs) and the
   screen only formats their answers.
   ============================================================ */

import { roundMoney } from './money.js';
import { pad2 } from './dates.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY_MS = 86400000;

/** The dashboard pill tab row is a phone/tablet control: below the desktop
 *  breakpoint (1024px) it is the only section jump. From 1024px up the
 *  desktop sidebar carries the same jumps, so the pill row is not rendered. */
export function dashPillTabsVisible(viewportWidth) {
  return Number(viewportWidth) < 1024;
}

export const CASH_FLOW_PERIODS = Object.freeze([
  Object.freeze({ id: '30d', label: '30d', unit: 'day', title: '30 days' }),
  Object.freeze({ id: '6w', label: '6w', unit: 'week', title: '6 weeks' }),
  Object.freeze({ id: '6m', label: '6m', unit: 'month', title: '6 months' }),
  Object.freeze({ id: '12m', label: '12m', unit: 'month', title: '12 months' }),
]);

export const DEFAULT_CASH_FLOW_PERIOD = '30d';

const centsOf = (n) => Math.round((Number(n) || 0) * 100);
const isoOf = (ms) => {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
};
function isoMs(iso) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(iso || ''))) return null;
  const ms = Date.parse(`${iso}T00:00:00Z`);
  return Number.isFinite(ms) && isoOf(ms) === iso ? ms : null;
}

// The bucket windows for one period, with `back` 0 = this period and 1 = the
// period of the same length right before it. Pure dates: no entries yet.
function bucketWindows(periodId, todayMs, back) {
  const buckets = [];
  if (periodId === '30d') {
    const endMs = todayMs - back * 30 * DAY_MS;
    for (let i = 29; i >= 0; i--) {
      const ms = endMs - i * DAY_MS;
      const iso = isoOf(ms);
      const d = new Date(ms);
      buckets.push({
        key: `d:${iso}`,
        label: `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`,
        start: iso,
        end: iso,
        income: 0,
        spending: 0,
        net: 0,
      });
    }
  } else if (periodId === '6w') {
    const first = todayMs - back * 42 * DAY_MS - 41 * DAY_MS;
    for (let i = 0; i < 6; i++) {
      const startMs = first + i * 7 * DAY_MS;
      const endMs = startMs + 6 * DAY_MS;
      const start = isoOf(startMs);
      const end = isoOf(endMs);
      const d = new Date(startMs);
      buckets.push({
        key: `w:${start}`,
        label: `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`,
        start,
        end,
        income: 0,
        spending: 0,
        net: 0,
      });
    }
  } else {
    const months = periodId === '12m' ? 12 : 6;
    const td = new Date(todayMs);
    const endTotal = td.getUTCFullYear() * 12 + td.getUTCMonth() - back * months;
    for (let i = months - 1; i >= 0; i--) {
      const total = endTotal - i;
      const year = Math.floor(total / 12);
      const month = total - year * 12;
      const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
      const start = `${year}-${pad2(month + 1)}-01`;
      const end = `${year}-${pad2(month + 1)}-${pad2(lastDay)}`;
      buckets.push({
        key: `${year}-${pad2(month + 1)}`,
        label: months === 12 ? `${MONTHS[month]} ${String(year).slice(2)}` : MONTHS[month],
        start,
        end,
        income: 0,
        spending: 0,
        net: 0,
      });
    }
  }
  return buckets;
}

function fillBuckets(buckets, entries, todayIso, opts = {}) {
  const todayMs = isoMs(todayIso);
  if (todayMs == null) return [];
  const today = isoOf(todayMs);
  const list = Array.isArray(entries) ? entries : [];
  const isIncome = typeof opts.isIncome === 'function'
    ? opts.isIncome
    : (entry) => entry && entry.type === 'credit' && !entry.transferId;
  const isSpending = typeof opts.isSpending === 'function'
    ? opts.isSpending
    : (entry) => entry && entry.type === 'expense' && !entry.transferId;
  const incomeC = new Map(buckets.map((b) => [b.key, 0]));
  const spendingC = new Map(buckets.map((b) => [b.key, 0]));
  for (const entry of list) {
    if (!entry || entry.type === 'note' || entry.transferId) continue;
    const date = String(entry.date || '');
    if (isoMs(date) == null || date > today) continue;
    const bucket = buckets.find((b) => date >= b.start && date <= b.end);
    if (!bucket) continue;
    const amount = Number(entry.amount);
    if (!Number.isFinite(amount)) continue;
    if (isSpending(entry)) spendingC.set(bucket.key, (spendingC.get(bucket.key) || 0) + centsOf(amount));
    else if (isIncome(entry)) incomeC.set(bucket.key, (incomeC.get(bucket.key) || 0) + centsOf(amount));
  }
  for (const bucket of buckets) {
    const income = (incomeC.get(bucket.key) || 0) / 100;
    const spending = (spendingC.get(bucket.key) || 0) / 100;
    bucket.income = roundMoney(income);
    bucket.spending = roundMoney(spending);
    bucket.net = roundMoney(income - spending);
  }
  return buckets;
}

/**
 * Income and spending for each period of the chosen switch, oldest first.
 *
 * `30d` is 30 single days ending on `todayIso`; `6w` is six rolling 7-day
 * windows ending on `todayIso`; `6m` and `12m` are calendar months ending with
 * today's month. Rows dated after today are not cash flow yet and are left out.
 * Transfers, notes and balance adjustments follow the same predicates the rest
 * of the ledger uses: the caller may pass `isIncome` / `isSpending`, and the
 * fallback leaves out transfers and notes.
 */
export function cashFlowBuckets(entries, periodId = '6m', todayIso, opts = {}) {
  const todayMs = isoMs(todayIso);
  if (todayMs == null) return [];
  return fillBuckets(bucketWindows(periodId, todayMs, 0), entries, todayIso, opts);
}

export function cashFlowTotals(buckets) {
  let incomeC = 0;
  let spendingC = 0;
  for (const b of Array.isArray(buckets) ? buckets : []) {
    incomeC += centsOf(b.income);
    spendingC += centsOf(b.spending);
  }
  return {
    income: incomeC / 100,
    spending: spendingC / 100,
    net: roundMoney((incomeC - spendingC) / 100),
  };
}

export function hasCashFlow(buckets) {
  return (Array.isArray(buckets) ? buckets : []).some((b) => b.income > 0 || b.spending > 0);
}

export function cashFlowMax(buckets) {
  let max = 0;
  for (const b of Array.isArray(buckets) ? buckets : []) {
    max = Math.max(max, Number(b.income) || 0, Number(b.spending) || 0);
  }
  return max;
}

/**
 * Round y-axis for the cash flow chart: three equal steps with a 1/2/2.5/5 x 10^n
 * step, so ticks read like €0, €200, €400, €600 instead of €726.71. Zero or an
 * invalid figure gives a clean 0/1/2/3 axis so the chart never divides by zero.
 */
export function cashFlowAxis(value) {
  const top = Number(value);
  if (!Number.isFinite(top) || top <= 0) return { max: 3, step: 1, ticks: [3, 2, 1, 0] };
  const raw = top / 3;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  const factor = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10;
  const step = factor * mag;
  const max = roundMoney(step * 3);
  return { max, step: roundMoney(step), ticks: [3, 2, 1, 0].map((n) => roundMoney(step * n)) };
}

/** The dashed average lines: income and spending per bucket (per week for the
 *  6-week view, per month for 6 or 12 months), from the same totals the chart
 *  already sums. Zero buckets give zero averages; a non-array gives zeroes. */
export function cashFlowAverages(buckets) {
  const list = Array.isArray(buckets) ? buckets : [];
  if (!list.length) return { income: 0, spending: 0 };
  const totals = cashFlowTotals(list);
  return {
    income: roundMoney(totals.income / list.length),
    spending: roundMoney(totals.spending / list.length),
  };
}

/** Clamp a scrubber value to a real bucket index; -1 when there are no buckets. */
export function cashFlowScrubIndex(value, count) {
  const n = Number.isInteger(count) && count > 0 ? count : 0;
  if (!n) return -1;
  const i = Math.round(Number(value));
  if (!Number.isFinite(i)) return 0;
  return Math.min(n - 1, Math.max(0, i));
}

/**
 * The next selected index for a single-choice segmented control, or -1 when
 * the key is not a navigation key. Arrow keys wrap, Home/End jump; an
 * out-of-range index or count is clamped rather than thrown, so a broken
 * caller can never wedge the control.
 */
export function segmentStep(key, index, count) {
  const n = Number.isInteger(count) && count > 0 ? count : 0;
  if (!n) return -1;
  const cur = Math.min(Math.max(Number.isInteger(index) ? index : 0, 0), n - 1);
  if (key === 'ArrowRight' || key === 'ArrowDown') return (cur + 1) % n;
  if (key === 'ArrowLeft' || key === 'ArrowUp') return (cur - 1 + n) % n;
  if (key === 'Home') return 0;
  if (key === 'End') return n - 1;
  return -1;
}

/** The range the Insights "All time" pill selects: the whole ledger, from its
 *  earliest entry to today or its latest entry when that is later. Starting
 *  the search at today() (the old reduce seed) dropped every future-dated
 *  entry, so a ledger whose entries were all future dated produced an empty
 *  from = to = today range and a blank screen. Future months belong to the
 *  ledger, so the end moves out to the latest date instead. */
export function allTimeRange(entries, todayDate) {
  const dates = (Array.isArray(entries) ? entries : [])
    .map(e => e && e.date)
    .filter(d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d))
    .sort();
  const todayKey = typeof todayDate === 'string' ? todayDate : '';
  if (!dates.length) return { from: todayKey, to: todayKey };
  const earliest = dates[0];
  const latest = dates[dates.length - 1];
  return { from: earliest, to: latest > todayKey ? latest : todayKey };
}

/** Where the month stands against its budget, and how far through it is. */
export function paceState({ spent = 0, budget = 0, day = 1, totalDays = 1 } = {}) {
  const spentN = Number(spent) || 0;
  const budgetN = Number(budget) || 0;
  const total = Number(totalDays) > 0 ? Number(totalDays) : 0;
  const dayN = Number(day) > 0 ? Number(day) : 0;
  const hasBudget = budgetN > 0;
  const pct = hasBudget ? (spentN / budgetN) * 100 : 0;
  const remaining = budgetN - spentN;
  return {
    hasBudget,
    pct,
    clampedPct: Math.min(100, Math.max(0, pct)),
    over: hasBudget && spentN > budgetN,
    remaining: roundMoney(remaining),
    elapsedPct: total > 0 ? Math.min(100, Math.max(0, (dayN / total) * 100)) : 0,
    daysLeft: total > 0 ? Math.max(1, total - dayN + 1) : 0,
  };
}

// ---------- Fun income ----------
// A share of every income entry from FUN_INCOME_START is set aside for Revolut
// Savings. The pot is never stored: it is what was set aside, less every
// expense paid from the Fun income method and less every transfer already
// moved. These rules live here so the card, its history panel and the tests
// all read one ledger.
export const FUN_INCOME_START = '2026-11-25';
export const FUN_INCOME_DEFAULT_PCT = 1;
export const FUN_INCOME_METHOD = 'FunIncome';

/** The percentage in force on a date: the latest rate step on or before it. */
export function funIncomeRateAt(steps, date) {
  let pct = FUN_INCOME_DEFAULT_PCT;
  for (const step of steps || []) {
    if (step.from <= date) pct = step.pct;
  }
  return pct;
}

/** Every entry that moves the fun income balance, newest first, with the same
 *  totals the card prints. Each income row's share is rounded to the cent once
 *  on that row; income dated before FUN_INCOME_START or after today never
 *  accrues; a Fun income expense is spending and a funIncome expense leg is a
 *  move already made. */
export function funIncomeLedger(entries, { todayIso, isIncome = () => false, isSpending = () => false, rates = [] } = {}) {
  let accrued = 0, moved = 0, spent = 0;
  const rows = [];
  for (const e of entries || []) {
    if (!e || typeof e !== 'object') continue;
    if (e.funIncome && e.type === 'expense') {
      const amount = Math.round(e.amount * 100);
      moved += amount;
      rows.push({ kind: 'moved', id: e.id, date: e.date, details: e.details || '', amount, createdAt: e.createdAt || '' });
      continue;
    }
    if (e.method === FUN_INCOME_METHOD && isSpending(e) && e.date <= todayIso) {
      const amount = Math.round(e.amount * 100);
      spent += amount;
      rows.push({ kind: 'spent', id: e.id, date: e.date, details: e.details || '', amount, createdAt: e.createdAt || '' });
      continue;
    }
    if (!isIncome(e) || e.method === FUN_INCOME_METHOD || e.date < FUN_INCOME_START || e.date > todayIso) continue;
    const base = Math.round(e.amount * 100);
    const rate = funIncomeRateAt(rates, e.date);
    const amount = Math.round(base * rate / 100);
    accrued += amount;
    rows.push({ kind: 'income', id: e.id, date: e.date, details: e.details || '', base, rate, amount, createdAt: e.createdAt || '' });
  }
  const balance = accrued - moved - spent;
  // Newest first for display: date, then creation time, then id so two rows
  // saved at once keep one stable order.
  rows.sort((a, b) => b.date.localeCompare(a.date)
    || String(b.createdAt).localeCompare(String(a.createdAt))
    || String(b.id).localeCompare(String(a.id)));
  return { rows, accrued, moved, spent, balance, pot: balance };
}
