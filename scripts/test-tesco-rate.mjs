#!/usr/bin/env node
/**
 * A shift's rate override - the Edit shift sheet's field, pinned.
 *
 * The field used to ask for a PAY override: a euro total stored as the row's
 * `gross`, which outranked hours × rate. It asks for an hourly RATE now, and the
 * row stores `rate`, so the pay follows the hours. Three things have to stay
 * true for that to be a fix rather than a second way to be wrong:
 *
 *   · a rate override pays hours × rate, at two decimals - 7.5 h at €12.50 is
 *     €93.75, not 93.75000000000001;
 *   · a row with no override still pays the card rate for its hours;
 *   · a row saved with the old PAY override still pays exactly what it paid.
 *     That is why the old total is kept rather than converted: gross ÷ hours
 *     does not always round back (€100.00 over 7.5 h is €13.33/h, which pays
 *     €99.98), and a cent of drift on a paid shift is a wrong number.
 *
 * shiftPay is pure arithmetic in tesco-pay.js, and applyShiftEdit is exported
 * from tesco.js, so both run here directly. The stored shape goes through
 * storage.js's validator, and the sheet's own label is asserted in the source -
 * tesco.js cannot be driven from Node (the screen touches the DOM), but the
 * field it asks for can be read.
 *
 * Run: node scripts/test-tesco-rate.mjs
 * Also a step in scripts/run-guards.mjs.
 */
import { readFileSync } from 'node:fs';
import { shiftPay, TESCO_RATE_DEFAULTS } from '../tesco-pay.js';
import { applyShiftEdit, parseShiftText, parseTescoCsv, storedShift, tescoCsv } from '../tesco.js';
import { validateState } from '../storage.js';

let pass = 0;
const fails = [];
function ok(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { pass++; return; }
  fails.push(`${name}\n      expected ${e}\n      actual   ${a}`);
}
function okTrue(name, value) { ok(name, !!value, true); }

const normal = TESCO_RATE_DEFAULTS.normal;

// ============================================================
// 1. A rate override pays hours × rate
// ============================================================
{
  // The rounding case the request names: 7.5 h at €12.50 is €93.75 exactly.
  const pay = shiftPay({ date: '2026-10-12', hours: 7.5, rate: 12.5 }, {});
  ok('7.5 h at €12.50 pays €93.75', pay.gross, 93.75);
  ok('and reports the rate it was given', pay.rate, 12.5);
  ok('with the hours it was paid for', pay.hours, 7.5);

  // Clock times, not stated hours: 07:00-15:00 is 7 paid hours (the ladder).
  const timed = shiftPay({ date: '2026-10-12', start: '07:00', end: '15:00', rate: 12.5 }, {});
  ok('a timed shift prices its derived hours at the rate', timed.gross, 87.5);

  // A rate override outranks a stated pay, in either order of the row's keys.
  ok('a rate beats a stated pay', shiftPay({ date: '2026-10-12', hours: 7, gross: 100, rate: 15 }, {}).gross, 105);

  // €0 is a real rate ("this shift paid nothing"), not a missing one.
  ok('a €0 rate pays €0 rather than falling back to the card', shiftPay({ date: '2026-10-12', hours: 7, rate: 0 }, {}).gross, 0);
}

// ============================================================
// 2. No override: the card rate, exactly as before
// ============================================================
{
  const pay = shiftPay({ date: '2026-10-12', start: '07:00', end: '15:00' }, {});
  ok('no override keeps the card rate', pay.rate, normal);
  ok('and pays hours × card rate', pay.gross, Math.round(7 * normal * 100) / 100);
  ok('an empty rate is no override', shiftPay({ date: '2026-10-12', hours: 7, rate: '' }, {}).gross, Math.round(7 * normal * 100) / 100);
  ok('a junk rate is no override', shiftPay({ date: '2026-10-12', hours: 7, rate: 'abc' }, {}).gross, Math.round(7 * normal * 100) / 100);
}

// ============================================================
// 3. A shift saved in the OLD shape keeps its pay
// ============================================================
{
  // The old "Pay override €" field wrote this: a total, no rate.
  const oldRow = { id: 's1', date: '2026-10-12', start: '', end: '', hours: 7.5, gross: 100, note: '', special: false };
  ok('an old pay override still pays what it paid', shiftPay(oldRow, {}).gross, 100);

  // A hand edit that does not touch the rate field: applyShiftEdit never sees a
  // `rate` key, so the total survives - including at the awkward 7.5 h figure.
  const after = applyShiftEdit(oldRow, { note: 'stock take' });
  ok('an untouched rate leaves the old pay total in place', after.ok && after.shift.gross, 100);
  ok('and adds no rate to the row', 'rate' in after.shift, false);
  ok('so its pay is still the same', shiftPay(after.shift, {}).gross, 100);

  // Clearing the field is a request for the normal rate: both the rate and the
  // old total go, or the row would keep paying the total it was told to drop.
  const cleared = applyShiftEdit(oldRow, { rate: '' });
  ok('clearing the rate drops the old pay too', cleared.ok && !('gross' in cleared.shift) && !('rate' in cleared.shift), true);
  ok('and the row falls back to the card rate', shiftPay(cleared.shift, {}).gross, Math.round(7.5 * normal * 100) / 100);
}

// ============================================================
// 4. The sheet writing a rate: replace, validate, keep the id
// ============================================================
{
  const oldRow = { id: 's1', date: '2026-10-12', hours: 7, gross: 100, note: '', special: false };
  const written = applyShiftEdit(oldRow, { rate: '12.50' });
  ok('a typed rate is stored on the row', written.ok && written.shift.rate, 12.5);
  ok('and replaces the stated pay it overrides', 'gross' in written.shift, false);
  ok('the pay is now hours × rate', shiftPay(written.shift, {}).gross, 87.5);
  ok('the row keeps its id', written.shift.id, 's1');

  for (const bad of ['abc', '-1', '1e9']) {
    const refused = applyShiftEdit(oldRow, { rate: bad });
    ok(`a rate of ${bad} is refused on the rate field`, refused.ok === false && refused.field, 'rate');
  }
}

// ============================================================
// 5. The document keeps a rate, and keeps an old total
// ============================================================
{
  const doc = validateState({
    schemaVersion: 2,
    entries: [],
    settings: {},
    tesco: {
      shifts: [
        { id: 'r1', date: '2026-10-12', hours: 7.5, rate: 12.5 },
        { id: 'g1', date: '2026-10-13', hours: 7.5, gross: 100 },
      ],
    },
  });
  const byId = id => doc.tesco.shifts.find(s => s.id === id);
  ok('the validator keeps a shift\'s rate', byId('r1').rate, 12.5);
  ok('and a row still pays hours × rate after a save/load', shiftPay(byId('r1'), {}).gross, 93.75);
  ok('the validator keeps an old pay total', byId('g1').gross, 100);
  ok('and that row still pays it', shiftPay(byId('g1'), {}).gross, 100);
}

// ============================================================
// 6. The sheet asks for a rate, and says it is hourly
// ============================================================
{
  const tesco = readFileSync(new URL('../tesco.js', import.meta.url), 'utf8');
  okTrue('the edit sheet labels the field \"Rate override €/h\"', /'Rate override €\/h'/.test(tesco));
  okTrue('the old pay-override label is gone', !/Pay override/.test(tesco));
  okTrue('the field names itself a rate for a reader', /'aria-label': 'Edit shift rate override'/.test(tesco));
  okTrue('the placeholder says hourly', /placeholder: 'hourly rate'/.test(tesco));
}

// ============================================================
// 7. The workbook export carries the rate, and reads it back
// ============================================================
{
  const rated = { id: 'r1', date: '2026-10-12', hours: 7.5, rate: 12.5, note: 'stock take' };
  const plain = { id: 'p1', date: '2026-10-13', start: '07:00', end: '15:00', note: 'normal day' };
  const csv = tescoCsv([rated, plain], [], {}, {});
  const back = parseTescoCsv(csv);
  const byDate = date => back.shifts.find(s => s.date === date);

  ok('the exported file has a Rate column', csv.split(/\r?\n/)[0].split(',').includes('Rate'), true);
  ok('a rated row exports its rate', byDate('2026-10-12').rate, 12.5);
  ok('and its hours', byDate('2026-10-12').hours, 7.5);
  ok('so the row pays the same after the round trip', shiftPay(byDate('2026-10-12'), {}).gross, 93.75);
  ok('a row with no rate exports none', 'rate' in byDate('2026-10-13'), false);
  ok('and still pays the card rate', shiftPay(byDate('2026-10-13'), {}).gross, 101.08);

  // The import's own stored shape: what the app writes after a file is read.
  const stored = storedShift(byDate('2026-10-12'), 'new-id', '2026-12-14T00:00:00.000Z');
  ok('the stored row keeps the rate', stored.rate, 12.5);
  ok('and keeps paying hours × rate', shiftPay(stored, {}).gross, 93.75);
}

// ============================================================
// 8. A file with a stated pay and no Rate still imports to that money
// ============================================================
{
  // An export from before this column existed: a Total and nothing else.
  const oldFile = [
    'Date,Start Time,End Time,Hours,Total,Description',
    '2026-10-12,,,7.5,100.00,old pay override',
  ].join('\r\n');
  const back = parseTescoCsv(oldFile);
  ok('an old file imports its stated pay', back.shifts[0].gross, 100);
  ok('with no rate invented for it', 'rate' in back.shifts[0], false);
  ok('and pays exactly €100.00', shiftPay(back.shifts[0], {}).gross, 100);

  // A sheet with no Rate column at all: the header search must not need one.
  const sheetFile = [
    'Date,Start Time,End Time,Hours,Total',
    '2026-10-13,07:00,15:00,7,101.08',
  ].join('\r\n');
  const sheet = parseTescoCsv(sheetFile);
  ok('a sheet with no Rate column still imports', sheet.shifts.length, 1);
  ok('and its row keeps its stated total', shiftPay(sheet.shifts[0], {}).gross, 101.08);
}

// ============================================================
// 9. Quick entry reads a rate typed with @
// ============================================================
{
  const line = parseShiftText('sun 7h @14.50', '2026-10-12');
  ok('quick entry reads the @ rate', line.shifts[0].rate, 14.5);
  ok('with the hours it was typed with', line.shifts[0].hours, 7);
  ok('and leaves the rate out of the note', line.shifts[0].note, '');
  ok('so the line pays hours × rate', shiftPay(line.shifts[0], {}).gross, 101.5);

  const timed = parseShiftText('mon 8-4 @13', '2026-10-13');
  ok('a timed line takes a rate too', timed.shifts[0].rate, 13);
  ok('and pays its derived hours at that rate', shiftPay(timed.shifts[0], {}).gross, 91);

  const comma = parseShiftText('mon 7h @14,50', '2026-10-13');
  ok('a comma decimal is a rate', comma.shifts[0].rate, 14.5);

  // An @ that is not a rate is a note, not a reason to refuse the line:
  // "mon 8-4 @tesco" is a shift somebody tagged, and rejecting it made the
  // rate field the enemy of every note with an at-sign in it.
  const tag = parseShiftText('mon 7h @tesco', '2026-10-13');
  ok('an @ with no number stays in the note', tag.shifts[0].note, '@tesco');
  ok('and the line still parses', tag.problems.length, 0);
  ok('with no rate invented for it', 'rate' in tag.shifts[0], false);
  ok('so it pays the card rate', shiftPay(tag.shifts[0], {}).gross, Math.round(7 * normal * 100) / 100);

  const free = parseShiftText('mon 7h', '2026-10-13');
  ok('a line with no @ carries no rate', 'rate' in free.shifts[0], false);
}

if (fails.length) {
  console.error(`\ntest-tesco-rate: ${fails.length} failed, ${pass} passed\n`);
  for (const f of fails) console.error(`  ✗ ${f}\n`);
  process.exit(1);
}
console.log(`test-tesco-rate: ${pass} passed.`);
