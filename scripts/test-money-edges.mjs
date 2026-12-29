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

  // The threshold is set by hand in the Settings dialog, saved with currency
  // and base pay, and every alert reads the saved number through voucherLimit().
  const settingsBlock = appSrc.slice(appSrc.indexOf('function openSettings()'), appSrc.indexOf('// ---------- modal: Tesco paper vouchers'));
  okTrue('the Settings dialog edits the voucher alert threshold',
    /aria-label': 'Tesco voucher alert threshold'/.test(settingsBlock));
  okTrue('and saves it with the other settings',
    /state\.settings\.tescoVoucherLimit = limit;/.test(settingsBlock)
    && /state\.settings\.currency = cur;/.test(settingsBlock)
    && /state\.settings\.basePay = pay;/.test(settingsBlock));
  okTrue('and refuses a blank or out-of-range threshold',
    /rawLimit === '' \|\| !Number\.isFinite\(limit\) \|\| limit < VOUCHER_LIMIT_MIN \|\| limit > VOUCHER_LIMIT_MAX/.test(settingsBlock));
  const dashSrc = readFileSync(new URL('../screen-dashboard.js', import.meta.url), 'utf8');
  okTrue('the saved value is what the alert and pill use',
    /function voucherLimit\(\) \{\s*const n = Number\(state\.settings\.tescoVoucherLimit\);/.test(appSrc)
    && /const over = amount > voucherLimit\(\);/.test(appSrc)
    && /voucherTally > voucherLimit\(\)/.test(dashSrc));
  ok('a saved threshold is kept by the load validator, ready for voucherLimit()',
    limitOf({ tescoVoucherLimit: 21 }).limit, 21);
}

// ============================================================
// g. Cash rows without €50/€20/€10 and voucher stamp counts
// ============================================================
{
  const doc = validateState({ schemaVersion: 2, entries: [], settings: { coins: { '50': 2, '20': 3, '10': 1, '5': 4, '2': 1, '0.5': 2 } }, tesco: {} });
  ok('cash counts drop the €50, €20 and €10 rows and keep the rest', doc.settings.coins, { '5': 4, '2': 1, '0.5': 2 });
  const appSrc = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
  const storageSrc = readFileSync(new URL('../storage.js', import.meta.url), 'utf8');
  okTrue('the cash breakdown has no €50, €20 or €10 denominations',
    !/\{ val: 50,/.test(storageSrc) && !/\{ val: 20,/.test(storageSrc) && !/\{ val: 10,/.test(storageSrc)
    && /\{ val: 5,\s+label: '€5' \}/.test(storageSrc) && /\{ val: 0\.05, label: '5c' \}/.test(storageSrc)
    && /COINS \} from '\.\/storage\.js';/.test(appSrc));
  const vdoc = validateState({ schemaVersion: 2, entries: [], settings: { tescoVouchers: 3.2, tescoVoucherCounts: { '15': 3, '25': 5, custom: 1.5, junk: 4 } }, tesco: {} });
  ok('voucher counts keep 15c, 25c and custom and drop unknown keys', vdoc.settings.tescoVoucherCounts, { '15': 3, '25': 5, custom: 1.5 });
  ok('3 x 15c + 5 x 25c + €1.50 comes to €3.20', Math.round((3 * 0.15 + 5 * 0.25 + 1.5) * 100) / 100, vdoc.settings.tescoVouchers);
  okTrue('the vouchers editor renders 15c and 25c counters, a custom amount and a euro total',
    /VOUCHER_DENOMS = \[/.test(appSrc)
    && /key: '15', cents: 15, label: '15c'/.test(appSrc) && /key: '25', cents: 25, label: '25c'/.test(appSrc)
    && /Custom voucher amount in euros/.test(appSrc) && /Total vouchers/.test(appSrc)
    && /state\.settings\.tescoVoucherCounts = \{/.test(appSrc));
  okTrue('the custom amount is its own counter row with minus/plus one euro and swipe delete',
    /const customRow = \$\('div', \{ style: rowStyle, \.\.\.swipeProps\('Custom amount row actions'\) \}/.test(appSrc)
    && /customDecr, customInput, customIncr/.test(appSrc)
    && /One euro less custom voucher amount/.test(appSrc)
    && /One euro more custom voucher amount/.test(appSrc)
    && /counts\.custom \+ 1/.test(appSrc) && /counts\.custom - 1/.test(appSrc)
    && /counts\.custom = 0;\s+customInput\.value = ''/.test(appSrc)
    && /showUndo\('Custom amount removed\.'/.test(appSrc));
  okTrue('every voucher counter row can be swiped away and undone',
    /deleteBtn\(d\.label,/.test(appSrc) && /deleteBtn\('custom amount',/.test(appSrc)
    && /'data-swipe-row': ''/.test(appSrc) && /'data-swipe-action': ''/.test(appSrc)
    && /showUndo\(`\$\{d\.label\} vouchers removed\.`/.test(appSrc));
  const presets = [...appSrc.matchAll(/\{ cents: (\d+), parts: \[([^\]]*)\] \}/g)]
    .map(m => ({ cents: Number(m[1]), parts: [...m[2].matchAll(/'(\d+)'/g)].map(x => x[1]) }));
  ok('the voucher editor offers the six quick-pick combinations in cents', presets.map(p => p.cents), [25, 40, 50, 55, 65, 75]);
  ok('each quick pick is the 15c/25c combination it is labelled with',
    presets.map(p => p.parts.join('+')), ['25', '15+25', '25+25', '15+15+25', '15+25+25', '25+25+25']);
  ok('each quick pick adds up to its own euro label, in cents',
    presets.map(p => p.parts.reduce((sum, k) => sum + Number(k), 0)), presets.map(p => p.cents));
  ok('the quick picks use only the 15c and 25c stamps the editor counts',
    presets.every(p => p.parts.every(k => k === '15' || k === '25')), true);
  okTrue('a quick pick sets both stamp counts, clears the custom amount and keeps the total live',
    /function voucherPresetCounts\(preset\) \{/.test(appSrc)
    && /const next = voucherPresetCounts\(p\);/.test(appSrc)
    && /for \(const d of VOUCHER_DENOMS\) counts\[d\.key\] = next\[d\.key\];/.test(appSrc)
    && /counts\.custom = 0;\s+for \(const el of \[\.\.\.rows, customRow\]\)/.test(appSrc)
    && /role: 'group', 'aria-label': 'Quick-pick voucher combinations'/.test(appSrc)
    && /'aria-live': 'polite'/.test(appSrc)
    && /Set vouchers to \$\{p\.cents\}c/.test(appSrc));
  okTrue('the threshold field and the balance reminder stay in the vouchers editor',
    /Warn me above/.test(appSrc) && /never affects your balance/.test(appSrc)
    && /Alert threshold in euros/.test(appSrc) && /const warnEl = \$\('div'/.test(appSrc));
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
