#!/usr/bin/env node
/**
 * Tesco Pay's file and row edges, pinned.
 *
 * The audit found four places where money or a row could disappear without a
 * word; this file holds each one:
 *
 *   · a week with two pay runs lost the second row on import (the dedupe key
 *     was the week's date alone);
 *   · a payslip-only week's typed net was not in the export, so a round trip
 *     dropped it;
 *   · two shifts on the same date both carried the week's figures, so a
 *     spreadsheet summing those columns counted the week twice;
 *   · a locale number like 1.234,56 was read as 1.23456 - a stated pay a
 *     thousand times too small, silently rounded to cents.
 *
 * It also pins the row rules that keep a half-written shift out of the document,
 * the edit stamp the sync merge ranks by, and the edit sheet's rule that an
 * untouched Hours field does not keep old hours after the times move.
 *
 * Run: node scripts/test-tesco-io.mjs
 * Also a step in scripts/run-guards.mjs.
 */
import { readFileSync } from 'node:fs';
import {
  tescoCsv, parseTescoCsv, freshSlips, payslipKey, applyShiftEdit,
} from '../tesco.js';
import { shiftPay, weekBankWrite, payslipTotal } from '../tesco-pay.js';
import { validateState, saveState, loadState, STATE_KEY } from '../storage.js';
import { mergeStates } from '../sync-merge.js';

let pass = 0;
const fails = [];
function ok(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { pass++; return; }
  fails.push(`${name}\n      expected ${e}\n      actual   ${a}`);
}
const okTrue = (name, value) => ok(name, !!value, true);

const AT = '2026-12-14T00:00:00.000Z';

// ============================================================
// 1. A week with two pay runs imports both, and re-import adds none
// ============================================================
{
  const slips = [
    { weekStart: '2026-10-04', paye: 10, usc: 2, prsi: 1, futureFund: 0, bankPay: 400 },
    { weekStart: '2026-10-04', paye: 20, usc: 3, prsi: 1, futureFund: 0, bankPay: 450 },
  ];
  ok('the two rows have different identities', payslipKey(slips[0]) === payslipKey(slips[1]), false);
  const fresh = freshSlips(slips, new Set(), AT);
  ok('both pay runs survive an import', fresh.length, 2);
  ok('the second row keeps its own tax', fresh[1].paye, 20);
  ok('the second row keeps its own net', fresh[1].bankPay, 450);
  const again = freshSlips(slips, new Set(fresh.map(payslipKey)), AT);
  ok('importing the same file again adds nothing', again.length, 0);
}

// ============================================================
// 2. A payslip-only week's net survives export and import
// ============================================================
{
  const slip = { id: 'p1', weekStart: '2026-10-04', paye: 10, usc: 2, prsi: 1, futureFund: 0, bankPay: 400 };
  const csv = tescoCsv([], [slip], {}, {});
  okTrue('the payslip table names its net column', /Final Bank Pay/.test(csv.split(/\r?\n/).find(l => l.includes('Week Start Date')) || ''));
  const back = parseTescoCsv(csv);
  ok('the payslip row comes back', back.payslips.length, 1);
  ok('with its net', back.payslips[0].bankPay, 400);
  ok('and its tax', back.payslips[0].paye, 10);
}

// ============================================================
// 3. One row per week carries the week's figures
// ============================================================
{
  const shifts = [
    { id: 'a', date: '2026-10-04', start: '07:00', end: '15:00' },
    { id: 'b', date: '2026-10-04', start: '16:00', end: '20:00' },
  ];
  const lines = tescoCsv(shifts, [], {}, {}).trim().split(/\r?\n/);
  const header = lines[0].split(',');
  const grossAt = header.indexOf('Gross Income');
  const rows = lines.filter(line => line.startsWith('2026-10-04,'));
  ok('both shifts export as their own row', rows.length, 2);
  ok('but only one carries the week\'s Gross Income', rows.filter(line => line.split(',')[grossAt] !== '').length, 1);
}

// ============================================================
// 4. Locale numbers are read, not stripped
// ============================================================
{
  const shiftFile = [
    'Date,Start Time,End Time,Hours,Total,Description',
    '2026-10-12,,,7.5,"1.234,56",comma decimal',
    '2026-10-13,,,7,"1,234.56",dot decimal',
    '2026-10-14,,,7,"12,50",small comma',
  ].join('\r\n');
  const parsed = parseTescoCsv(shiftFile);
  ok('1.234,56 is €1234.56', parsed.shifts[0].gross, 1234.56);
  ok('1,234.56 is €1234.56', parsed.shifts[1].gross, 1234.56);
  ok('12,50 is €12.50', parsed.shifts[2].gross, 12.5);

  const slipFile = [
    'Week Start Date,Pay Date,PAYE,USC,PRSI,Future Fund,Total,Final Bank Pay',
    '2026-10-04,,"12,50","2,00","1,00","0,00","13,50","400,00"',
  ].join('\r\n');
  const slips = parseTescoCsv(slipFile);
  ok('a payslip\'s decimal commas are read', slips.payslips[0].paye, 12.5);
  ok('and its net', slips.payslips[0].bankPay, 400);
}

// ============================================================
// 5. A half-written row never becomes a paid shift
// ============================================================
{
  const doc = validateState({
    schemaVersion: 2,
    entries: [],
    settings: {},
    tesco: {
      shifts: [
        { id: 'no-end', date: '2026-10-12', start: '07:00', hours: '   ' },
        { id: 'start-only', date: '2026-10-13', start: '07:00' },
        { id: 'week-off', date: '2026-10-14', hours: '7', gross: ' ' },
      ],
    },
  });
  ok('a row with one time and no hours is dropped', doc.tesco.shifts.map(s => s.id), ['week-off']);
  const off = doc.tesco.shifts[0];
  ok('a blank gross stays unstated rather than €0', 'gross' in off, false);
  ok('and the week off still pays its hours', shiftPay(off, {}).gross, Math.round(7 * 14.44 * 100) / 100);
}

// ============================================================
// 6. An edit is stamped, and wins a merge on either side
// ============================================================
{
  const row = { id: 'm', date: '2026-10-12', hours: 7, note: '', createdAt: '2026-10-01T00:00:00.000Z' };
  const edited = applyShiftEdit(row, { note: 'edited' });
  okTrue('saving a shift stamps updatedAt', Date.parse(edited.shift.updatedAt) > Date.parse(row.createdAt));
  ok('and keeps createdAt', edited.shift.createdAt, row.createdAt);

  const kept = validateState({
    schemaVersion: 2, entries: [], settings: {},
    tesco: { shifts: [{ id: 'm', date: '2026-10-12', hours: 7, updatedAt: '2026-10-02T00:00:00.000Z' }] },
  }).tesco.shifts[0];
  ok('the validator keeps the edit stamp', kept.updatedAt, '2026-10-02T00:00:00.000Z');

  const local = { schemaVersion: 2, entries: [], settings: {}, tesco: { shifts: [row] } };
  const cloud = { schemaVersion: 2, entries: [], settings: {}, tesco: { shifts: [edited.shift] } };
  ok('the edit wins when it is local', mergeStates(local, cloud).tesco.shifts[0].note, 'edited');
  ok('and when it is the cloud copy', mergeStates(cloud, local).tesco.shifts[0].note, 'edited');
}

// ============================================================
// 7. A bank figure is stamped, so it survives a merge too
// ============================================================
{
  const row = { id: 'w', date: '2026-10-04', start: '07:00', end: '15:00' };
  const slip = { id: 'p', weekStart: '2026-10-04', paye: 0, usc: 0, prsi: 0, futureFund: 0 };
  const out = weekBankWrite([row], [slip], 'w', 400);
  ok('the carrier row gets the bank figure', out.shifts[0].bankPay, 400);
  okTrue('with an edit stamp', !!out.shifts[0].updatedAt);
  ok('and the week\'s payslip gets it', out.payslips[0].bankPay, 400);
  okTrue('with an edit stamp of its own', !!out.payslips[0].updatedAt);
  const again = weekBankWrite(out.shifts, out.payslips, 'w', 400);
  ok('a figure that did not change is not an edit', again.shifts[0], out.shifts[0]);
}

// ============================================================
// 8. The edit sheet sends Hours only when they changed
// ============================================================
{
  const src = readFileSync(new URL('../tesco.js', import.meta.url), 'utf8');
  okTrue('the sheet compares Hours with its prefill', /const initialHours = target\.hours == null \? '' : String\(target\.hours\);/.test(src));
  okTrue('and omits an untouched field', /\.\.\.\(hoursIn\.value === initialHours \? \{\} : \{ hours: hoursIn\.value \}\)/.test(src));
}

// ============================================================
// 9. A pay figure that cannot be read is null and shown, not €0.00
// ============================================================
{
  const doc = validateState({
    schemaVersion: 2, entries: [], settings: {},
    tesco: { payslips: [
      { id: 'bad', weekStart: '2026-10-04', paye: 'oops', usc: 5, prsi: 1, futureFund: 0 },
      { id: 'blank', weekStart: '2026-10-11', paye: '', usc: 0, prsi: 0, futureFund: 0 },
      { id: 'huge', weekStart: '2026-10-18', paye: 200000, usc: 0, prsi: 0, futureFund: 0 },
    ] },
  });
  const [bad, blank, huge] = doc.tesco.payslips;
  ok('an unreadable pay figure is kept as null', bad.paye, null);
  ok('the readable figures beside it are unchanged', [bad.usc, bad.prsi, bad.futureFund], [5, 1, 0]);
  ok('a blank or absent figure stays the stored zero', [blank.paye, blank.usc], [0, 0]);
  ok('an out-of-range figure is null too, not a zero', huge.paye, null);
  ok('derived sums still add the readable figures', payslipTotal(bad), 6);

  const tescoSrc = readFileSync(new URL('../tesco.js', import.meta.url), 'utf8');
  okTrue('the payslip row labels an unreadable field',
    /const unreadHint = \(key\) => p\[key\] === null[\s\S]{0,120}'could not be read'/.test(tescoSrc));
  okTrue('and its tax total says it could not be read instead of a number',
    /const missingTax = \(slip\) => \['paye', 'usc', 'prsi', 'futureFund'\]\.some\(k => slip\?\.\[k\] === null\);/.test(tescoSrc)
      && /missingTax\(p\) \? 'could not be read' : fmt\(payslipTotal\(p\)\)/.test(tescoSrc));
  okTrue('the footer totals name the component that could not be read',
    /unread\('paye'\) \? 'PAYE could not be read'/.test(tescoSrc));
}

// ============================================================
// 10. The "could not be read" marker survives a save and load
// ============================================================
{
  const store = new Map();
  globalThis.localStorage = {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: k => { store.delete(k); },
    get length() { return store.size; },
  };
  const saved = validateState({
    schemaVersion: 2, entries: [], settings: {},
    tesco: { payslips: [
      { id: 'bad', weekStart: '2026-10-04', paye: 'oops', usc: null, prsi: 1, futureFund: 0, bankPay: null },
      { id: 'blank', weekStart: '2026-10-11', paye: '', usc: 0, prsi: 0, futureFund: 0 },
    ] },
  });
  ok('an unreadable pay figure is null before saving', saved.tesco.payslips[0].paye, null);
  ok('the saved document is written to this device', saveState(saved), true);
  ok('and the stored key holds the null marker', /"paye":null/.test(store.get(STATE_KEY) || ''), true);
  const loaded = loadState();
  const [bad, blank] = loaded.tesco.payslips;
  ok('after save and load, unreadable pay stays null', [bad.paye, bad.usc, bad.bankPay], [null, null, null]);
  ok('and readable figures beside it stay', [bad.prsi, bad.futureFund], [1, 0]);
  ok('blank or absent payslip fields still load as zero', [blank.paye, blank.usc], [0, 0]);
  ok('and a blank bank figure still loads as absent', blank.bankPay, undefined);
}

// ============================================================
// 11. The Tesco month label is formatted in UTC
// ============================================================
{
  const tescoSrc = readFileSync(new URL('../tesco.js', import.meta.url), 'utf8');
  const labelFn = /function monthLabelStr\(y, m\) \{ [^\n]+ \}/.exec(tescoSrc)?.[0] || '';
  okTrue('the Tesco month label formats in UTC', /timeZone: 'UTC'/.test(labelFn));
  if (labelFn) {
    const monthLabelStr = new Function(`${labelFn}\nreturn monthLabelStr;`)();
    ok('and names the month and year correctly', monthLabelStr(2026, 9), 'October 2026');
  }
}

if (fails.length) {
  console.error(`\ntest-tesco-io: ${fails.length} failed, ${pass} passed\n`);
  for (const f of fails) console.error(`  ✗ ${f}\n`);
  process.exit(1);
}
console.log(`test-tesco-io: ${pass} passed.`);
