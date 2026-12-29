#!/usr/bin/env node
/**
 * Dated base pay and the two-week pay lock, pinned.
 *
 * His words (27 Dec): base pay should be valid for shifts up to 31 December,
 * from 1 January the new rate is used - and a base-pay change after 1 January
 * must not change the values of previous shifts. The simplest model: ONE list of
 * dated rates in settings, read through ONE helper, basePayOn(date), everywhere
 * an income figure is computed. A shift is stamped with its date's rate when
 * saved, and past the pay cutoff (two weeks after the shift) its computed pay is
 * snapshotted on the row, so later rate-list or rule changes cannot reprice it.
 *
 * Pinned here:
 *   · the rate in force on a date (before, on, and after a rate change);
 *   · December shifts stay at 14.44 after a January rate is added, and January
 *     shifts use the January rate;
 *   · a stamped shift keeps its rate when the rate list changes, locked or not;
 *   · a locked shift's pay snapshot ignores later rate, manager and rule edits;
 *   · manager pay and holiday income use the rate of the shift date;
 *   · week and month totals agree with the rounded per-shift lines;
 *   · backfill, the past-date before/after preview, entry usage, and the
 *     migration of a legacy scalar basePay into the one dated list;
 *   · correcting a locked shift's pay on purpose (amount or rate, note, old ->
 *     new) leaves the base-pay history untouched;
 *   · the phone view and the desktop view are the same engine: the Tesco tab,
 *     the dashboard card and the weekly pulse all price through shiftPay with
 *     tescoRatesFor(settings).
 *
 * Run: node scripts/test-base-pay.mjs
 * Also a step in scripts/run-guards.mjs.
 */
import { readFileSync } from 'node:fs';

globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {}, get length() { return 0; } };
globalThis.sessionStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };

const {
  basePayOn, basePayList, normalizeBasePayRates, shiftPay, tescoRatesFor,
  buildPayWeeks, monthSummary, holidayIncome, backfillBasePayRates,
  lockDueShifts, isPayLocked, payLockCutoff, basePayEntryUsage,
  previewBasePayChange, PAY_LOCK_DAYS, BASE_PAY_EPOCH, r2,
} = await import('../tesco-pay.js');
const { applyShiftEdit, applyShiftPayEdit, storedShift } = await import('../tesco.js');
const { validateState } = await import('../storage.js');
const { mergeStates } = await import('../sync-merge.js');

let pass = 0;
const fails = [];
function ok(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { pass++; return; }
  fails.push(`${name}\n      expected ${e}\n      actual   ${a}`);
}
function okTrue(name, value) { ok(name, !!value, true); }

// ============================================================
// 1. basePayOn: the rate in force on a date
// ============================================================
{
  const list = [{ from: '2000-01-01', rate: 14.44 }, { from: '2027-01-01', rate: 15 }];
  ok('31 December uses the old rate', basePayOn('2026-12-31', list), 14.44);
  ok('1 January uses the new rate', basePayOn('2027-01-01', list), 15);
  ok('a date before the first entry takes the earliest rate', basePayOn('1999-05-01', list), 14.44);
  ok('an unsorted list answers the same', basePayOn('2027-03-01', [{ from: '2027-01-01', rate: 15 }, { from: '2000-01-01', rate: 14.44 }]), 15);
  ok('a missing or junk date takes the earliest rate', basePayOn('2026-02-31', list), 14.44);

  ok('a list drops bad dates and duplicate dates (last wins)',
    normalizeBasePayRates([{ from: '2026-02-31', rate: 10 }, { from: '2026-01-01', rate: 14.44 }, null, { from: '2026-01-01', rate: 14.5 }]),
    [{ from: '2026-01-01', rate: 14.5 }]);
  ok('a legacy scalar basePay becomes the opening entry', basePayList({ basePay: 14.44 }), [{ from: BASE_PAY_EPOCH, rate: 14.44 }]);
  ok('and basePayOn reads that legacy scalar', basePayOn('2026-12-12', { basePay: 14.44 }), 14.44);
  ok('no base pay anywhere reads 0', basePayOn('2026-12-12', {}), 0);
  ok('the rates object carries the card normal as its fallback', basePayOn('2026-12-12', tescoRatesFor({})), 14.44);
}

// ============================================================
// 2. December stays at 14.44 after a January rate is added
// ============================================================
const settings = {
  basePay: 14.44,
  basePayRates: [{ from: '2026-01-01', rate: 14.44 }, { from: '2027-01-01', rate: 15 }],
  managerPayPerHour: 5,
};
const rates = tescoRatesFor(settings);
const dec = { date: '2026-12-21', start: '07:00', end: '15:00' }; // Monday
const jan = { date: '2027-01-04', start: '07:00', end: '15:00' }; // Monday
{
  ok('a December shift stays at 14.44 after a January rate is added', shiftPay(dec, rates).gross, r2(7 * 14.44));
  ok('a January shift uses the January rate', shiftPay(jan, rates).gross, r2(7 * 15));
  ok('manager pay uses the rate of the shift date (December)', shiftPay({ ...dec, manager: true }, rates).gross, r2(7 * (14.44 + 5)));
  ok('manager pay uses the rate of the shift date (January)', shiftPay({ ...jan, manager: true }, rates).gross, r2(7 * (15 + 5)));
}

// ============================================================
// 3. Stamped on save: a rate-list edit never reprices a saved shift
// ============================================================
{
  const ratesDecOnly = tescoRatesFor({ basePayRates: [{ from: '2000-01-01', rate: 14.44 }] });
  const saved = storedShift(dec, 's-dec', '2026-12-21T00:00:00.000Z', ratesDecOnly);
  ok('saving a shift stamps the rate for its date', saved.baseRate, 14.44);
  const laterList = tescoRatesFor({ basePayRates: [{ from: '2000-01-01', rate: 14.44 }, { from: '2026-12-22', rate: 20 }], managerPayPerHour: 5 });
  ok('a stamped shift keeps its rate when the list changes', shiftPay(saved, laterList).gross, r2(7 * 14.44));
  const janEarly = storedShift(jan, 's-jan', '2026-12-21T00:00:00.000Z', tescoRatesFor(settings));
  ok('a January shift saved in December is stamped at the January rate', janEarly.baseRate, 15);
  ok('storedShift without rates invents no stamp', 'baseRate' in storedShift(dec, 'n', '2026-12-21T00:00:00.000Z'), false);
}

// ============================================================
// 4. The two-week lock: past the cutoff the pay is frozen
// ============================================================
{
  ok('the cutoff is 14 days after the shift', payLockCutoff('2026-12-01'), '2026-12-15');
  ok('the constant is 14 days', PAY_LOCK_DAYS, 14);
  ok('a shift on the cutoff day is not locked', isPayLocked({ date: '2026-12-01' }, '2026-12-15'), false);
  ok('a shift past the cutoff is locked', isPayLocked({ date: '2026-12-01' }, '2026-12-16'), true);

  const oldShift = { id: 'old', date: '2026-12-01', start: '07:00', end: '15:00', baseRate: 14.44 };
  const lock1 = lockDueShifts([oldShift], settings, '2026-12-20');
  ok('locking snapshots one shift', lock1.locked, 1);
  ok('the snapshot is the computed pay', lock1.shifts[0].lockedGross, r2(7 * 14.44));
  ok('the lock day is recorded', lock1.shifts[0].lockedAt, '2026-12-20');
  ok('locking twice changes nothing', lockDueShifts(lock1.shifts, settings, '2026-12-21').locked, 0);

  const altered = tescoRatesFor({ basePayRates: [{ from: '2000-01-01', rate: 30 }], managerPayPerHour: 20, tescoRates: { specialMultiplier: 2 } });
  ok('a later rate change does not touch a locked shift', shiftPay(lock1.shifts[0], altered).gross, r2(7 * 14.44));

  const lockedMgr = lockDueShifts([{ id: 'm', date: '2026-12-01', start: '07:00', end: '15:00', manager: true, baseRate: 14.44 }], settings, '2026-12-20').shifts[0];
  ok('a locked manager shift snapshots its manager part too', lockedMgr.lockedGross, r2(7 * (14.44 + 5)));
  ok('a later manager rate and base rate change do not touch it',
    shiftPay(lockedMgr, tescoRatesFor({ ...settings, managerPayPerHour: 9, basePayRates: [{ from: '2000-01-01', rate: 15 }] })).gross,
    r2(7 * (14.44 + 5)));

  const recent = { id: 'recent', date: '2026-12-19', start: '07:00', end: '15:00', baseRate: 14.44 }; // Saturday
  ok('a recent shift is not locked', lockDueShifts([recent], settings, '2026-12-28').locked, 0);
  const laterRate = tescoRatesFor({ ...settings, basePayRates: [{ from: '2000-01-01', rate: 14.44 }, { from: '2027-01-01', rate: 30 }] });
  ok('a later rate does not reprice a past week', shiftPay(recent, laterRate).gross, r2(7 * 14.44));
}

// ============================================================
// 5. Holiday income uses the rate of the shift date
// ============================================================
{
  ok('holiday income uses the December rate for a December date', holidayIncome(10, settings, '2026-12-21'), 144.4);
  ok('holiday income uses the January rate for a January date', holidayIncome(10, settings, '2027-01-04'), 150);
  ok('holiday income still accepts a plain rate', holidayIncome(10, 15.5), 155);
  ok('no base pay anywhere is still null', holidayIncome(10, {}, '2026-12-21'), null);
  ok('a date before the first entry takes the earliest rate', holidayIncome(10, settings, '1990-01-01'), 144.4);
}

// ============================================================
// 6. One rounding rule, and week/month totals agree with the rows
// ============================================================
{
  const shifts = [
    { id: 'a', date: '2026-12-21', start: '07:00', end: '15:00', baseRate: 14.44 },
    { id: 'b', date: '2027-01-04', start: '07:00', end: '15:00', baseRate: 15 },
    { id: 'c', date: '2027-01-05', hours: 7.5, baseRate: 15 },
  ];
  const all = tescoRatesFor(settings);
  const decPay = shiftPay(shifts[0], all).gross;
  const janPay = shiftPay(shifts[1], all).gross;
  const jan2Pay = shiftPay(shifts[2], all).gross;
  const weeks = buildPayWeeks(shifts, [], all);
  ok('the December week total is its rounded line', weeks.find(w => w.weekStart === '2026-12-20').gross, r2(decPay));
  ok('the January week total is the sum of its rounded lines', weeks.find(w => w.weekStart === '2027-01-03').gross, r2(janPay + jan2Pay));
  ok('each shift is rounded once to cents', shiftPay({ date: '2027-01-04', hours: 7.25, baseRate: 14.44 }, all).gross, r2(7.25 * 15));
  const two = buildPayWeeks([
    { id: 'x', date: '2027-01-04', hours: 7.25, baseRate: 14.44 },
    { id: 'y', date: '2027-01-05', hours: 7.25, baseRate: 14.44 },
  ], [], all).find(w => w.weekStart === '2027-01-03');
  ok('a total is the sum of rounded values, so the lines add up', two.gross, r2(r2(7.25 * 15) * 2));
  const month = monthSummary(shifts, [], all, 2027, 0, '2027-02-01');
  ok('month hours are the January shifts on both sides of the lines', month.hours, r2(7 + 7.5));
  const decMonth = monthSummary(shifts, [], all, 2026, 11, '2027-02-01');
  ok('December month hours are its own shift at the old rate', decMonth.hours, 7);
}

// ============================================================
// 7. Backfill, past-date preview, and entry usage
// ============================================================
{
  const legacy = [
    { id: 'l1', date: '2026-12-21', start: '07:00', end: '15:00' },
    { id: 'l2', date: '2027-01-04', start: '07:00', end: '15:00' },
  ];
  const bf = backfillBasePayRates(legacy, settings);
  ok('backfill stamps existing shifts with the rate for their date', bf.shifts.map(s => s.baseRate), [14.44, 15]);
  ok('and reports the migration count', bf.stamped, 2);
  ok('backfill is idempotent', backfillBasePayRates(bf.shifts, settings).stamped, 0);
  ok('backfill does not change those shifts\' pay', bf.shifts.map(s => shiftPay(s, rates).gross), [r2(7 * 14.44), r2(7 * 15)]);

  const pastList = { ...settings, basePayRates: [{ from: '2000-01-01', rate: 14.44 }, { from: '2027-01-01', rate: 20 }] };
  const preview = previewBasePayChange(legacy, settings, pastList);
  ok('the preview counts unstamped shifts a past-dated rate would change', preview.count, 1);
  ok('and shows before and after totals', [preview.before, preview.after, preview.delta], [105, 140, 35]);
  ok('the preview counts an unlocked stamped shift whose date rate would change', previewBasePayChange(bf.shifts, settings, pastList).count, 1);
  const lockedLegacy = bf.shifts.map(s => s.date === '2027-01-04' ? { ...s, lockedGross: 105, lockedAt: '2027-01-18' } : s);
  ok('the preview leaves a locked shift out', previewBasePayChange(lockedLegacy, settings, pastList).count, 0);

  ok('usage counts a stamped shift carrying that rate', basePayEntryUsage(bf.shifts, { from: '2027-01-01', rate: 15 }, settings), 1);
  ok('an unused entry has no usage and can be deleted', basePayEntryUsage(bf.shifts, { from: '2028-01-01', rate: 20 }, settings), 0);
}

// ============================================================
// 8. Stored shape, legacy migration, merge
// ============================================================
{
  const saved = storedShift(dec, 's1', '2026-12-21T00:00:00.000Z', tescoRatesFor(settings));
  const doc = validateState({
    schemaVersion: 2, entries: [],
    settings: { basePay: 14.44 },
    tesco: { shifts: [{ ...saved, lockedGross: 101.08, lockedAt: '2026-12-28', payNote: 'fix' }] },
  });
  ok('a legacy scalar basePay becomes the opening list entry on load', doc.settings.basePayRates, [{ from: BASE_PAY_EPOCH, rate: 14.44 }]);
  ok('the validator keeps the stamped base rate', doc.tesco.shifts[0].baseRate, 14.44);
  ok('and the locked pay snapshot', doc.tesco.shifts[0].lockedGross, 101.08);
  ok('and the lock day', doc.tesco.shifts[0].lockedAt, '2026-12-28');
  ok('and the pay note', doc.tesco.shifts[0].payNote, 'fix');
  ok('a fresh document has an empty rate list', validateState({ entries: [], settings: {} }).settings.basePayRates, []);

  const junk = validateState({
    schemaVersion: 2, entries: [],
    settings: { basePayRates: [{ from: '2026-02-31', rate: 10 }, { from: '2026-01-01', rate: 14.44 }, { from: '2026-01-01', rate: 15 }, 'x', { from: '2026-02-01', rate: -1 }] },
  });
  ok('a junk rate list is normalized to real dated entries', junk.settings.basePayRates, [{ from: '2026-01-01', rate: 15 }]);

  const local = { entries: [], settings: { basePayRates: [{ from: '2026-01-01', rate: 14.44 }] }, tesco: {} };
  const cloud = { entries: [], settings: { basePayRates: [{ from: '2027-01-01', rate: 15 }] }, tesco: {} };
  ok('a merge unions the dated rate list', mergeStates(local, cloud).settings.basePayRates,
    [{ from: '2026-01-01', rate: 14.44 }, { from: '2027-01-01', rate: 15 }]);
}

// ============================================================
// 9. Editing a shift: regrade by date, lock kept
// ============================================================
{
  const ratesAll = tescoRatesFor(settings);
  const lockedBase = { id: 'lk', date: '2026-12-01', start: '07:00', end: '15:00', baseRate: 14.44, lockedGross: r2(7 * 14.44), lockedAt: '2026-12-20' };
  const noteOnly = applyShiftEdit(lockedBase, { note: 'changed note' }, [], ratesAll);
  ok('a locked shift keeps its snapshot when only the note changes', [noteOnly.ok, noteOnly.shift.lockedGross], [true, lockedBase.lockedGross]);
  const timesEdit = applyShiftEdit(lockedBase, { end: '16:00' }, [], ratesAll);
  ok('an explicit time edit re-snapshots from the shift\'s own stamped rate', timesEdit.shift.lockedGross, r2(8 * 14.44));
  ok('and does not pick up a later rate', timesEdit.shift.baseRate, 14.44);

  const moved = applyShiftEdit({ id: 'u', date: '2026-12-21', start: '07:00', end: '15:00', baseRate: 14.44 }, { date: '2027-01-04' }, [], ratesAll);
  ok('moving an unlocked shift into the next year takes that date\'s rate', moved.shift.baseRate, 15);
}

// ============================================================
// 10. Correcting a locked shift's pay on purpose (Edit pay)
// ============================================================
{
  const ratesAll = tescoRatesFor(settings);
  const base = { id: 'lk', date: '2026-12-01', start: '07:00', end: '15:00', baseRate: 14.44, lockedGross: r2(7 * 14.44), lockedAt: '2026-12-20' };
  const oldGross = r2(7 * 14.44);
  const byAmount = applyShiftPayEdit(base, { amount: '120', note: 'correction' }, ratesAll);
  ok('edit pay by amount works on a locked shift', [byAmount.ok, byAmount.shift.lockedGross, byAmount.oldGross, byAmount.newGross], [true, 120, oldGross, 120]);
  ok('the optional note is stored', byAmount.shift.payNote, 'correction');
  ok('the correction holds against later rules', shiftPay(byAmount.shift, tescoRatesFor({ basePayRates: [{ from: '2000-01-01', rate: 99 }] })).gross, 120);
  const byRate = applyShiftPayEdit(base, { rate: '16' }, ratesAll);
  ok('edit pay by rate prices hours x rate', [byRate.ok, byRate.shift.lockedGross], [true, r2(7 * 16)]);
  ok('and adds manager pay on a manager shift', applyShiftPayEdit({ ...base, manager: true }, { rate: '16' }, ratesAll).shift.lockedGross, r2(7 * (16 + 5)));
  ok('a junk amount is refused', applyShiftPayEdit(base, { amount: 'abc' }, ratesAll).ok, false);
  ok('a junk rate is refused', applyShiftPayEdit(base, { rate: '-2' }, ratesAll).ok, false);
  ok('a blank amount is refused', applyShiftPayEdit(base, { amount: '' }, ratesAll).ok, false);
  ok('edit pay never touches the base-pay history', settings.basePayRates.length, 2);
}

// ============================================================
// 11. A shift saved before a later rate takes effect follows its own date
// ============================================================
{
  const oldOnly = tescoRatesFor({ basePayRates: [{ from: '2000-01-01', rate: 14.44 }] });
  const withNew = tescoRatesFor({ basePayRates: [{ from: '2000-01-01', rate: 14.44 }, { from: '2027-01-01', rate: 15.5 }] });
  const at = '2026-12-29T10:42:00.000Z';
  // Real shift on Sunday 3 January 2027, saved on 29 December while the old
  // rate was the only one on file. The new rate starts 1 January.
  const jan3 = storedShift({ date: '2027-01-03', start: '07:00', end: '15:00' }, 'jan3', at, oldOnly);
  ok('a shift saved in December carries the old stamped rate', jan3.baseRate, 14.44);
  ok('a 3 January 2027 shift saved before the new rate uses the rate in effect on its date',
    shiftPay(jan3, withNew).gross, r2(7 * 15.5 * 1.5)); // Sunday premium: 7h x 23.25
  ok('a Monday 4 January shift saved before the new rate uses the new rate too',
    shiftPay(storedShift({ date: '2027-01-04', start: '07:00', end: '15:00' }, 'jan4', at, oldOnly), withNew).gross, r2(7 * 15.5));

  // Week boundary: 31 December 2026 is old, 1 January 2027 is new.
  ok('31 December 2026 uses the old rate', shiftPay({ date: '2026-12-31', hours: 7, baseRate: 14.44 }, withNew).gross, r2(7 * 14.44));
  ok('1 January 2027 uses the new rate', shiftPay({ date: '2027-01-01', hours: 7, baseRate: 14.44 }, withNew).gross, r2(7 * 15.5));

  // One week can hold both rates: Sun 27 Dec 2026 - Sat 2 Jan 2027.
  const dec31 = storedShift({ date: '2026-12-31', start: '07:00', end: '15:00' }, 'd31', at, oldOnly);
  const jan1 = storedShift({ date: '2027-01-01', start: '07:00', end: '15:00' }, 'j1', at, oldOnly);
  const mixed = buildPayWeeks([dec31, jan1], [], withNew).find(w => w.weekStart === '2026-12-27');
  ok('a week holding both rates pays each day at its own rate', mixed.gross, r2(r2(7 * 14.44) + r2(7 * 15.5)));
  ok('and its hours are still the sum of the rows', mixed.hours, 14);
  ok('the old week is untouched by the 1 January rate', shiftPay(storedShift({ date: '2026-12-21', start: '07:00', end: '15:00' }, 'old', at, oldOnly), withNew).gross, r2(7 * 14.44));

  // A normal week at one rate, and half-cent rounding to 2 decimals.
  const janWeek = [4, 5, 6, 7, 8].map(d => storedShift({ date: `2027-01-0${d}`, start: '07:00', end: '15:00' }, `w${d}`, at, oldOnly));
  ok('a normal week at the new rate is five 7h days', buildPayWeeks(janWeek, [], withNew).find(w => w.weekStart === '2027-01-03').gross, r2(5 * r2(7 * 15.5)));
  ok('pay rounds half away from zero to 2 decimals', shiftPay({ date: '2027-01-04', hours: 7.25, baseRate: 14.44 }, withNew).gross, 112.38);

  // Locked shifts keep the pay snapshot, whatever the rate list says now.
  const lockedJan = { ...jan3, lockedGross: r2(7 * 14.44 * 1.5), lockedAt: '2027-01-20' };
  ok('a locked shift keeps its saved pay after the rate change', shiftPay(lockedJan, withNew).gross, r2(7 * 14.44 * 1.5));

  // Refreshing the stamp: unlocked rows follow their date, locked rows stay.
  const bf = backfillBasePayRates([jan3, lockedJan], { basePayRates: withNew.basePayRates });
  ok('backfill restamps an unlocked shift to its date\'s rate', bf.shifts[0].baseRate, 15.5);
  ok('backfill leaves a locked shift\'s stamp alone', bf.shifts[1].baseRate, 14.44);
  ok('backfill is idempotent after restamping', backfillBasePayRates(bf.shifts, { basePayRates: withNew.basePayRates }).stamped, 0);
}

// ============================================================
// 12. The wiring: one helper, everywhere, desktop and phone
// ============================================================
{
  const paySrc = readFileSync(new URL('../tesco-pay.js', import.meta.url), 'utf8');
  const tescoSrc = readFileSync(new URL('../tesco.js', import.meta.url), 'utf8');
  const appSrc = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
  const dashSrc = readFileSync(new URL('../screen-dashboard.js', import.meta.url), 'utf8');
  const syncSrc = readFileSync(new URL('../netlify/functions/sync.mjs', import.meta.url), 'utf8');

  okTrue('shiftPay resolves the normal rate through basePayOn', /basePayOn\(shift\.date, R\)/.test(paySrc));
  okTrue('shiftPay prices an unlocked shift by its date, not a stale stamp', /const baseRate = dateRate > 0 \? dateRate : \(stampedBase != null \? stampedBase : 0\);/.test(paySrc));
  okTrue('week totals price every row through shiftPay', /w\.shifts\.map\(s => shiftPay\(s, rates\)\)/.test(paySrc));
  okTrue('the lock cutoff is one exported constant', /export const PAY_LOCK_DAYS = 14;/.test(paySrc));
  okTrue('the holiday Income KPI uses basePayOn', /basePayOn\(incomeDate, settings\)/.test(tescoSrc));
  okTrue('the rates card normal is read-only and read through basePayOn',
    /basePayOn\(todayIso\(\), ctx\.getState\(\)\.settings\)/.test(tescoSrc) && !/field\('Normal €\/h', 'normal'\)/.test(tescoSrc));
  okTrue('new shifts are stamped on save', /storedShift\(s, uid\(\), at, rates\)/.test(tescoSrc)
    && /const stampedRate = rates \? basePayOn\(s\.date, rates\) : 0;/.test(tescoSrc));
  okTrue('the edit sheet offers Edit pay on a locked shift', /'aria-label': 'Edit shift pay amount'/.test(tescoSrc)
    && /'aria-label': 'Edit shift pay rate'/.test(tescoSrc) && /'aria-label': 'Edit shift pay note'/.test(tescoSrc)
    && /Confirm \$\{fmt\(res\.oldGross\)\} → \$\{fmt\(res\.newGross\)\}/.test(tescoSrc));
  okTrue('the dashboard card uses the same dated rates and month engine', /const tescoRates = tescoRatesFor\(state\.settings\)/.test(dashSrc)
    && /monthSummary\(tescoShifts/.test(dashSrc));
  okTrue('the weekly pulse prices through shiftPay with tescoRatesFor(settings)', /const rates = tescoRatesFor\(state\.settings\);/.test(appSrc)
    && /const p = shiftPay\(s, rates\);/.test(appSrc));
  okTrue('no screen reads the scalar settings.basePay for a calculation', !/settings\.basePay\b/.test(tescoSrc)
    && !/settings\.basePay\b/.test(dashSrc)
    && !/state\.settings\.basePay\b(?!\s*=)/.test(appSrc));
  okTrue('Settings keeps the one Base pay field and adds the next-rate row',
    /'aria-label': 'Base pay per hour'/.test(appSrc) && /'New base pay from a date'/.test(appSrc)
    && /'aria-label': 'New base pay per hour'/.test(appSrc) && /'aria-label': 'New base pay start date'/.test(appSrc));
  okTrue('Settings saves the dated list and the today mirror', /state\.settings\.basePay = pay;/.test(appSrc)
    && /state\.settings\.basePayRates = res\.rates;/.test(appSrc));
  okTrue('Settings shows the active and upcoming rates in plain words', /Active now:/.test(appSrc) && /Upcoming:/.test(appSrc));
  okTrue('Settings warns on a past rate date with before/after and undo', /This rate date is in the past\./.test(appSrc)
    && /previewBasePayChange\(/.test(appSrc) && /toast\('Settings saved\.', undo, 'Undo'\)/.test(appSrc));
  okTrue('shifts are stamped and locked by themselves at boot and on save', /function setupBasePay\(\)/.test(appSrc)
    && /backfillBasePayRates\(/.test(appSrc) && /lockDueShifts\(/.test(appSrc) && /function applyBasePayLocks\(\)/.test(appSrc));
  okTrue('the server guards the rate list and the new shift fields', /basePayRates\(value\)/.test(syncSrc)
    && /'baseRate', 'lockedGross'/.test(syncSrc));
  okTrue('the settings shape declares the dated list', /basePayRates: Object\.freeze\(\{ default: \(\) => \[\], seed: true \}\)/.test(
    readFileSync(new URL('../settings-shape.js', import.meta.url), 'utf8')));
}

if (fails.length) {
  console.error(`\ntest-base-pay: ${fails.length} failed, ${pass} passed\n`);
  for (const f of fails) console.error(`  ✗ ${f}\n`);
  process.exit(1);
}
console.log(`test-base-pay: ${pass} passed.`);
