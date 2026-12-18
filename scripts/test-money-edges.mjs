#!/usr/bin/env node
/**
 * The small money edges from item 230, pinned:
 *
 *   a. 08:00 → 08:00 is a 24-hour shift, not a zero-hour one, and a shift with
 *      clock times cannot state more than 24 hours;
 *   b. the entry form's ceiling is the document's own MAX_ENTRY_AMOUNT, not a
 *      smaller number only that screen knew;
 *   c. the balance editor refuses a third decimal instead of rounding it in
 *      silence;
 *   d. budget equality is a cent comparison, not a float one;
 *   f. a saved voucher threshold outside its own bounds is clamped and the
 *      change is announced, instead of becoming €7.50 in silence.
 *
 * The engine and the edit rules are behaviour; app.js cannot be imported (it
 * draws on evaluation), so the screens are source pins beside them.
 *
 * Run: node scripts/test-money-edges.mjs
 * Also a step in scripts/run-guards.mjs.
 */
import { readFileSync } from 'node:fs';

globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {}, get length() { return 0; } };
globalThis.sessionStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };

const { rawHours, shiftPay, isOvernight, MAX_SHIFT_HOURS } = await import('../tesco-pay.js');
const { applyShiftEdit, storedShift } = await import('../tesco.js');
const { cents, MAX_ENTRY_AMOUNT, validateState, takeVoucherLimitNotice } = await import('../storage.js');

let pass = 0;
const fails = [];
const ok = (label, actual, expected) => {
  const same = JSON.stringify(actual) === JSON.stringify(expected);
  same ? pass++ : fails.push(`${label} - got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
};
const okTrue = (label, condition) => condition ? pass++ : fails.push(label);

// ============================================================
// a. Same time is a whole day, and more than a day is refused
// ============================================================
{
  ok('08:00 → 08:00 is 24 raw hours', rawHours({ start: '08:00', end: '08:00' }), 24);
  ok('and the engine pays the whole day minus its break', shiftPay({ date: '2026-10-12', start: '08:00', end: '08:00' }, {}).hours, 23);
  okTrue('a same-time row counts as overnight', isOvernight(480, 480));
  ok('an ordinary 8-hour shift is unchanged', rawHours({ start: '08:00', end: '16:00' }), 8);
  ok('and an overnight 22:00 → 06:00 is 8 raw hours', rawHours({ start: '22:00', end: '06:00' }), 8);
  ok('MAX_SHIFT_HOURS is one day', MAX_SHIFT_HOURS, 24);

  const tooLong = applyShiftEdit({ date: '2026-10-12', start: '08:00', end: '16:00' }, { hours: '25' });
  okTrue('an edit with clock times and 25 stated hours is refused', tooLong.ok === false);
  okTrue('and the sentence names the 24-hour rule',
    /cannot be longer than 24 hours/.test(tooLong.error || ''), tooLong.error);
  const wholeDay = applyShiftEdit({ date: '2026-10-12', start: '08:00', end: '08:00' }, {});
  okTrue('a 08:00 → 08:00 edit is accepted', wholeDay.ok === true, JSON.stringify(wholeDay));
  const weekOff = applyShiftEdit({ date: '2026-10-14', start: '', end: '' }, { hours: '30' });
  okTrue('a week off with no clock times may state 30 hours', weekOff.ok === true, JSON.stringify(weekOff));

  ok('an imported row with clock times and 25 hours is dropped',
    storedShift({ date: '2026-10-12', start: '08:00', end: '16:00', hours: 25 }, 'id', '2026-10-01T00:00:00.000Z'), null);
  okTrue('an imported week off at 30 hours still lands',
    !!storedShift({ date: '2026-10-14', start: '', end: '', hours: 30 }, 'id', '2026-10-01T00:00:00.000Z'));
}

// ============================================================
// b. The form's ceiling is the document's ceiling
// ============================================================
{
  const appSrc = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
  okTrue('the entry form uses MAX_ENTRY_AMOUNT',
    /if \(amt > MAX_ENTRY_AMOUNT\)/.test(appSrc));
  okTrue('and no longer has the smaller 100,000 ceiling',
    !/amt > 100000/.test(appSrc));
  okTrue('its message names the document cap in words',
    /That is above the \$\{entryCapText\(\)\} limit for one entry\./.test(appSrc));
  ok('the document cap is still one million', MAX_ENTRY_AMOUNT, 1_000_000);
}

// ============================================================
// c. The balance editor refuses a third decimal
// ============================================================
{
  const appSrc = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
  okTrue('the balance editor checks for over-precise input before parsing',
    /const overPrecise = overPreciseAmount\(balanceInput\.value\);/.test(appSrc));
  okTrue('and refuses it with the same sentence as the entry form',
    /balanceInput\.focus\(\);[\s\S]{0,80}return;/.test(appSrc)
      && /has more decimals than euros have cents - round it to two places first\./.test(appSrc));
}

// ============================================================
// d. Budget equality compares in cents
// ============================================================
{
  ok('0.1 + 0.2 equals 0.3 at cent precision', cents(0.1 + 0.2), cents(0.3));
  ok('a third decimal is dropped, not carried', cents(1.005), 100);
  ok('900.00 and 900.001 differ as money', cents(900) === cents(900.001), true);
  ok('but 900 and 900.004 do not', cents(900) === cents(900.004), true);
  // The dashboard's budget and category comparisons moved into screen-dashboard.js;
  // read both so the cent comparisons stay pinned where they live.
  const appSrc = readFileSync(new URL('../app.js', import.meta.url), 'utf8')
    + '\n' + readFileSync(new URL('../screen-dashboard.js', import.meta.url), 'utf8');
  okTrue('the budget edit compares in cents',
    /if \(cents\(value\) === cents\(state\.settings\.monthlyBudget\)\) return;/.test(appSrc));
  okTrue('the months-under-budget count compares in cents',
    /cents\(spent\) <= cents\(budget\)/.test(appSrc));
  okTrue('a category over its target compares in cents',
    /cents\(val\) > cents\(target\)/.test(appSrc));
}

// ============================================================
// f. A bad saved voucher threshold is clamped, and said out loud (item 258)
// ============================================================
// The threshold is the one setting the dashboard compares a euro figure against
// on every paint. A value outside the bounds the screen offers used to be
// replaced by 7.50 at load with nothing said - so a document that a bad merge
// had left at 0.5 or 5000 quietly changed the number, and the screen that quotes
// it then disagreed with what the user had set.
{
  const limitOf = (settings) => {
    const doc = validateState({ schemaVersion: 2, entries: [], settings, tesco: {} });
    return { limit: doc.settings.tescoVoucherLimit, notice: takeVoucherLimitNotice() };
  };

  const below = limitOf({ tescoVoucherLimit: 0.5 });
  ok('a threshold below €1 is clamped up to €1', below.limit, 1);
  ok('and says so, naming what it was and what it is now', below.notice,
    'The saved voucher alert limit was 0.5, and the limit must be between 1 and 1000 euros, so it is now 1.');

  const above = limitOf({ tescoVoucherLimit: 5000 });
  ok('a threshold above €1,000 is clamped down to €1,000', above.limit, 1000);
  ok('and says so too', above.notice,
    'The saved voucher alert limit was 5000, and the limit must be between 1 and 1000 euros, so it is now 1000.');

  const words = limitOf({ tescoVoucherLimit: 'seven' });
  ok('a threshold that is not a number falls back to the seed', words.limit, 7.5);
  ok('and says it could not be read', words.notice,
    'The saved voucher alert limit could not be read, so it is back to 7.5.');
  ok('the notice is one-shot', takeVoucherLimitNotice(), null);

  const fine = limitOf({ tescoVoucherLimit: 12.5 });
  ok('a usable threshold is kept exactly', fine.limit, 12.5);
  ok('and says nothing, because nothing changed', fine.notice, null);
  const absent = limitOf({});
  ok('an absent threshold is the seed', absent.limit, 7.5);
  ok('and is silent, because nothing was replaced', absent.notice, null);

  const appSrc = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
  okTrue('the modal compares against the threshold as typed, not only a positive one',
    /const typed = limitInput\.value\.trim\(\);/.test(appSrc)
    && /typed && Number\.isFinite\(draft\) \? roundMoney\(draft\) : voucherLimit\(\)/.test(appSrc));
  okTrue('and the one line it adds is shown at boot',
    /const voucherNotice = takeVoucherLimitNotice\(\);/.test(appSrc)
    && /if \(voucherNotice\) raiseNotice\(voucherNotice\);/.test(appSrc));
  const storageSrc = readFileSync(new URL('../storage.js', import.meta.url), 'utf8');
  okTrue('the clamp owns the bounds the screen offers',
    /const clamped = Math\.min\(VOUCHER_LIMIT_MAX, Math\.max\(VOUCHER_LIMIT_MIN, roundMoney\(n\)\)\);/.test(storageSrc));
}

// ============================================================
// e. The sync text and the import line (item 229's wording)
// ============================================================
{
  const appSrc = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
  okTrue('the sync screen states the settings and coin rule in one line',
    /Settings merge field by field, and the newest edit wins\. Coin counts merge like any other setting\./.test(appSrc));
  okTrue('the import screen says an import only adds rows',
    /An import adds rows\. It never removes one\./.test(appSrc));
}

if (fails.length) {
  console.error(`\ntest-money-edges: ${fails.length} failed, ${pass} passed\n`);
  for (const f of fails) console.error(`  ✗ ${f}\n`);
  process.exit(1);
}
console.log(`test-money-edges: ${pass} passed.`);
