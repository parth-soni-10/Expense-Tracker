#!/usr/bin/env node
/**
 * Recurring items due today count as due:
 *
 *   - computeInitialNextDate (the new/edit recurring form's nextDate) returns
 *     TODAY for monthly, yearly, weekly, fortnightly and daily schedules set up
 *     on their own due day, and still moves past a day that is already gone;
 *   - the dashboard's Bills & recurring filter and due-this-week chips include
 *     a due-today item, call it "today" (not overdue), and the Paid action
 *     logs it on today and advances nextDate;
 *   - the screen source pins the date comparison to the start of today, not
 *     the current clock time.
 *
 * app.js cannot be imported (it draws on evaluation), so the real recurring
 * date helpers are lifted straight out of app.js and run with a fake local
 * clock. The dashboard filter expressions are lifted from screen-dashboard.js.
 *
 * Run: node scripts/test-recurring-due.mjs
 * Also a step in scripts/run-guards.mjs.
 */
import { readFileSync } from 'node:fs';

let pass = 0;
const fails = [];
const ok = (label, actual, expected) => {
  const same = JSON.stringify(actual) === JSON.stringify(expected);
  same ? pass++ : fails.push(`${label}\n      expected ${JSON.stringify(expected)}\n      actual   ${JSON.stringify(actual)}`);
};
const okTrue = (label, condition) => condition ? pass++ : fails.push(label);

const appSrc = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
const dashSrc = readFileSync(new URL('../screen-dashboard.js', import.meta.url), 'utf8');

// ---- lift the real recurring date helpers + form path + paid action
const recStart = appSrc.indexOf('function utcDateKey(');
const recEnd = appSrc.indexOf('/**\n * A charge worth putting on the schedule');
if (recStart < 0 || recEnd < 0 || recEnd <= recStart) {
  console.error('test-recurring-due: could not find the recurring date helpers in app.js');
  process.exit(1);
}
const recDateSrc = appSrc.slice(recStart, recEnd);

const duStart = appSrc.indexOf('// Whole days from today until an ISO date');
const duEnd = appSrc.indexOf('const monthKey', duStart);
if (duStart < 0 || duEnd < 0) {
  console.error('test-recurring-due: could not find daysUntil in app.js');
  process.exit(1);
}
const daysUntilSrc = appSrc.slice(duStart, duEnd);

const localDateKeySrc = appSrc.slice(appSrc.indexOf('function localDateKey('), appSrc.indexOf('function offsetDateKey('));

const payStart = appSrc.indexOf('function paidRecurring(rec)');
const payEnd = appSrc.indexOf('/** Remove a recurring bill');
if (payStart < 0 || payEnd < 0) {
  console.error('test-recurring-due: could not find payRecurringOn in app.js');
  process.exit(1);
}
const paySrc = appSrc.slice(payStart, payEnd);

/** Real Date behaviour with a fixed local "now" (components are local time). */
function fakeDate(y, m, d, h = 23, min = 30, s = 0) {
  const RealDate = Date;
  const fixed = new RealDate(y, m - 1, d, h, min, s);
  return class FakeDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(fixed.getTime());
      else super(...args);
    }
    static now() { return fixed.getTime(); }
  };
}

function recurringHelpers(DateClass) {
  return new Function('Date', 'localDateKey',
    `${localDateKeySrc}\n${recDateSrc}\nreturn { computeInitialNextDate, advanceRecurringDate, daysInMonthParts, FREQUENCY_STEPS, advanceBudget };`,
  )(DateClass, (date = new Date()) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`);
}

function daysUntilWith(DateClass) {
  return new Function('today', `${daysUntilSrc}\nreturn daysUntil;`)(() => {
    const n = new DateClass();
    return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`;
  });
}

// ============================================================
// 1. A monthly item due today stays due today (the reported bug).
//    On 28 Dec 2026 at 23:30 local time, a monthly day-28 schedule
//    must get nextDate 2026-12-28, not 2027-01-28.
// ============================================================
{
  const late = fakeDate(2026, 12, 28, 23, 30);
  const { computeInitialNextDate } = recurringHelpers(late);
  ok('monthly due today, set at 23:30, is today', computeInitialNextDate('monthly', 28), '2026-12-28');

  const early = fakeDate(2026, 12, 28, 0, 0);
  const helpersEarly = recurringHelpers(early);
  ok('monthly due today, set at 00:00, is today', helpersEarly.computeInitialNextDate('monthly', 28), '2026-12-28');
  ok('daily due today is today', helpersEarly.computeInitialNextDate('daily', 28), '2026-12-28');
  ok('weekly due today is today', helpersEarly.computeInitialNextDate('weekly', 28), '2026-12-28');
  ok('fortnightly due today is today', helpersEarly.computeInitialNextDate('fortnightly', 28), '2026-12-28');
  ok('yearly due today is today', helpersEarly.computeInitialNextDate('yearly', 28), '2026-12-28');

  ok('yearly due today, set at 23:30, is today', computeInitialNextDate('yearly', 28), '2026-12-28');
  ok('weekly due today, set at 23:30, is today', computeInitialNextDate('weekly', 28), '2026-12-28');
  ok('fortnightly due today, set at 23:30, is today', computeInitialNextDate('fortnightly', 28), '2026-12-28');
  ok('daily due today, set at 23:30, is today', computeInitialNextDate('daily', 28), '2026-12-28');
}

// ============================================================
// 2. Days before and after today still behave: a past day rolls to the
//    next occurrence; a future day stays.
// ============================================================
{
  const now = fakeDate(2026, 12, 28, 23, 30);
  const { computeInitialNextDate } = recurringHelpers(now);
  ok('monthly day 27 (yesterday) rolls to next month', computeInitialNextDate('monthly', 27), '2027-01-27');
  ok('monthly day 29 (tomorrow) stays this month', computeInitialNextDate('monthly', 29), '2026-12-29');
  ok('monthly day 1 earlier this month rolls to January', computeInitialNextDate('monthly', 1), '2027-01-01');
  ok('yearly day 27 (yesterday) rolls to next year', computeInitialNextDate('yearly', 27), '2027-12-27');
  ok('yearly day 29 (tomorrow) stays this year', computeInitialNextDate('yearly', 29), '2026-12-29');
  ok('weekly start day 27 (yesterday) rolls a week', computeInitialNextDate('weekly', 27), '2027-01-03');
  ok('fortnightly start day 27 (yesterday) rolls two weeks', computeInitialNextDate('fortnightly', 27), '2027-01-10');
  ok('daily start day 27 (yesterday) rolls to today', computeInitialNextDate('daily', 27), '2026-12-28');
  ok('weekly start day 29 (tomorrow) stays', computeInitialNextDate('weekly', 29), '2026-12-29');

  // Month-end clamping: day 31 set today the 28th stays the 31st; after the
  // 31st has passed, February clamps to 28 (2027 is not a leap year).
  const jan31 = fakeDate(2027, 1, 31, 12, 0);
  const h = recurringHelpers(jan31);
  ok('monthly day 31 on 31 Jan is today', h.computeInitialNextDate('monthly', 31), '2027-01-31');
  const feb1 = fakeDate(2027, 2, 1, 9, 0);
  const h2 = recurringHelpers(feb1);
  ok('monthly day 31 on 1 Feb clamps to 28 Feb', h2.computeInitialNextDate('monthly', 31), '2027-02-28');
}

// ============================================================
// 3. The dashboard filters include a due-today item, label it "today"
//    and never call it overdue.
// ============================================================
{
  const now = fakeDate(2026, 12, 28, 23, 30);
  const daysUntil = daysUntilWith(now);
  const todayStr = '2026-12-28';
  const key = '2026-12';
  ok('daysUntil for today is 0', daysUntil('2026-12-28'), 0);
  ok('daysUntil for yesterday is -1', daysUntil('2026-12-27'), -1);
  ok('daysUntil for tomorrow is 1', daysUntil('2026-12-29'), 1);

  // Lift the real dashboard filter lines rather than restating them.
  const recurringLine = dashSrc.match(/const recurring = allRecurring\.filter\([^\n]+\);/);
  const dueWeekLine = dashSrc.match(/const dueThisWeek = allRecurring\.filter\([^\n]+\);/);
  const dueSoonBlock = dashSrc.match(/const dueSoonCount = allRecurring\.filter\(r => \{[\s\S]*?\}\)\.length;/);
  const overdueExpr = dashSrc.match(/const isOverdue = ([^;]+);/);
  if (!recurringLine || !dueWeekLine || !dueSoonBlock || !overdueExpr) {
    fails.push('could not find the dashboard recurring filters in screen-dashboard.js');
  } else {
    const recurringFilter = new Function('allRecurring', 'key', `${recurringLine[0]}\nreturn recurring;`);
    const dueWeekFilter = new Function('allRecurring', 'daysUntil', `${dueWeekLine[0]}\nreturn dueThisWeek;`);
    const dueSoonFilter = new Function('allRecurring', 'daysUntil', `${dueSoonBlock[0]}\nreturn dueSoonCount;`);
    const overdueTest = new Function('r', 'today', `return ${overdueExpr[1]};`);

    const dueToday = { id: 'r1', details: 'Gym', amount: 35, method: 'AIB', type: 'expense', frequency: 'monthly', dayOfMonth: 28, nextDate: '2026-12-28' };
    const dueLater = { id: 'r2', details: 'Spotify', amount: 10.99, method: 'Revolut', type: 'expense', frequency: 'monthly', dayOfMonth: 25, nextDate: '2027-01-25' };
    const dueTomorrow = { id: 'r3', details: 'Phone', amount: 20, method: 'AIB', type: 'expense', frequency: 'monthly', dayOfMonth: 29, nextDate: '2026-12-29' };
    const overdue = { id: 'r4', details: 'Rent', amount: 950, method: 'AIB', type: 'expense', frequency: 'monthly', dayOfMonth: 1, nextDate: '2026-12-01' };
    const all = [dueToday, dueLater, dueTomorrow, overdue];

    ok('Bills & recurring filter keeps the due-today item', recurringFilter(all, key).map(r => r.id), ['r1', 'r3', 'r4']);
    ok('due-this-week chips include the due-today item', dueWeekFilter(all, daysUntil).map(r => r.id), ['r1', 'r3', 'r4']);
    ok('due soon count includes the due-today item', dueSoonFilter(all, daysUntil), 2);
    ok('due today is not overdue', overdueTest(dueToday, () => todayStr), false);
    ok('yesterday is still overdue', overdueTest(overdue, () => todayStr), true);
    okTrue('the chip label maps daysAway 0 to "today"',
      /const label = overdue \? 'overdue' : d === 0 \? 'today' : `in \$\{d\}d`;/.test(dashSrc));
    okTrue('the row badge maps daysAway 0 to "today"',
      /daysAway === 0 \? 'today' : `in \$\{daysAway\}d`/.test(dashSrc));
    okTrue('the card empty-state wording is still "No items due this month"',
      /'No items due this month\. See all in Manage all\.'/.test(dashSrc));
    okTrue('the due-this-week chip marks the item paid through paidRecurring',
      /onClick: \(\) => paidRecurring\(r\)/.test(dashSrc));
  }
}

// ============================================================
// 4. Marking a due-today item paid logs it on today and moves nextDate.
// ============================================================
{
  const now = fakeDate(2026, 12, 28, 23, 30);
  const { advanceRecurringDate, advanceBudget } = recurringHelpers(now);
  const state = { entries: [], settings: {} };
  const calls = { persist: 0, render: 0, toast: [], actions: [] };
  let id = 0;
  const pay = new Function(
    'state', 'uid', 'nowIso', 'persist', 'cashDeltaOf', 'cashAutoFollow', 'trackAction',
    'tombstoneIds', 'toast', 'render', 'fmt', 'advanceBudget', 'advanceRecurringDate',
    `${paySrc}\nreturn { paidRecurring, payRecurringOn };`,
  )(
    state,
    () => `e${++id}`,
    () => '2026-12-28T23:30:00.000Z',
    () => { calls.persist++; },
    () => 0,
    () => {},
    (fn, label) => { calls.actions.push(label); },
    () => {},
    (msg) => { calls.toast.push(msg); },
    () => { calls.render++; },
    (n) => `€${Number(n).toFixed(2)}`,
    advanceBudget,
    advanceRecurringDate,
  );

  const rec = { id: 'r1', details: 'Gym', amount: 35, category: 'misc', method: 'AIB', type: 'expense', frequency: 'monthly', dayOfMonth: 28, nextDate: '2026-12-28', note: '' };
  pay.paidRecurring(rec);
  ok('Paid logs one entry for a due-today item', state.entries.length, 1);
  ok('the entry is dated today', state.entries[0].date, '2026-12-28');
  ok('the entry keeps the recurring details and amount', [state.entries[0].details, state.entries[0].amount, state.entries[0].type], ['Gym', 35, 'expense']);
  ok('nextDate advances to next month', rec.nextDate, '2027-01-28');
  ok('the paid toast names the item', calls.toast, ['Paid: Gym - €35.00']);
  ok('undo action is offered', calls.actions, ['Paid Gym']);

  const yearly = { id: 'r2', details: 'Insurance', amount: 300, category: 'misc', method: 'AIB', type: 'expense', frequency: 'yearly', dayOfMonth: 28, nextDate: '2026-12-28', note: '' };
  pay.paidRecurring(yearly);
  ok('a yearly due-today item advances to next year', yearly.nextDate, '2027-12-28');
}

// ============================================================
// 5. Source pins: the form and suggestion both use the fixed helper, and
//    the comparison is against the start of local today, not the clock time.
// ============================================================
{
  okTrue('the new/edit recurring form computes nextDate with computeInitialNextDate',
    /nextDate: \(existing && existing\.frequency === data\.frequency && existing\.dayOfMonth === data\.dayOfMonth\)\s*\? existing\.nextDate\s*: computeInitialNextDate\(data\.frequency, data\.dayOfMonth\)/.test(appSrc));
  okTrue('the suggestion card also uses computeInitialNextDate',
    /nextDate: computeInitialNextDate\(s\.frequency, s\.dayOfMonth\)/.test(appSrc));
  okTrue('computeInitialNextDate compares against the start of local today',
    /const startOfToday = new Date\(now\.getFullYear\(\), now\.getMonth\(\), now\.getDate\(\)\);/.test(appSrc));
  okTrue('no recurring date comparison uses <= now any more',
    !/new Date\([^\n]*\) <= now/.test(appSrc) && !/candidate <= now/.test(appSrc));
  okTrue('the dashboard marks a recurring row overdue only when before today',
    /const isOverdue = r\.nextDate < today\(\);/.test(dashSrc));
}

if (fails.length) {
  console.error(`test-recurring-due: ${fails.length} failed, ${pass} passed`);
  for (const f of fails) console.error('  ✗ ' + f);
  process.exit(1);
}
console.log(`test-recurring-due: ${pass} assertion(s) passed.`);
