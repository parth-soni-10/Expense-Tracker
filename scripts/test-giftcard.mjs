#!/usr/bin/env node
/**
 * The Tesco gift-card import's own rules - pure, so a Node run reads exactly
 * the functions the browser loads.
 *
 * The export is two columns: a date and an amount. There is no description and
 * no type column, so the importer does not interpret either - every row is a
 * spend, written with the standard description `Groceries`. What is left is
 * the one rule that makes a re-import safe: a row is already in the ledger
 * when the AMOUNT matches to the cent and the DATE is within one day. Too
 * narrow and every re-import duplicates a purchase the card settled late; too
 * wide and two genuinely different shops collapse into one.
 *
 * Run: node scripts/test-giftcard.mjs
 * Also a step in scripts/run-guards.mjs.
 */
import {
  parseGiftCardCsv, suggestGiftCardMapping, buildGiftCardEntries,
  giftCardImportSummary,
} from '../giftcard-import.js';
import { validateState } from '../storage.js';
import { mergeStates } from '../sync-merge.js';

let checks = 0;
const failures = [];
const check = (name, cond, detail = '') => {
  checks += 1;
  if (!cond) failures.push(`${name}${detail ? ` - ${detail}` : ''}`);
};

const entry = (date, amount, type = 'expense') => ({
  id: `${date}-${amount}-${type}`, createdAt: '', date, type,
  category: type === 'credit' ? 'GC' : 'misc',
  details: type === 'credit' ? 'Tesco gift card load' : 'ledger row',
  amount, method: 'TG', note: '',
});

const csv = [
  'Date,Amount',
  '01/11/2026,12.34',
  '31/10/2026,25.00',
  '30/10/2026,-5.00',
].join('\r\n');

const parsed = parseGiftCardCsv(csv);
check('the two-column export parses', parsed.ok === true, JSON.stringify(parsed));
check('three rows under the header', parsed.rows.length === 3);

const mapping = suggestGiftCardMapping(parsed.columns, parsed.rows);
check('date column found', mapping.date === 0, `got ${mapping.date}`);
check('amount column found', mapping.amount === 1, `got ${mapping.amount}`);
check('only date and amount are mapped', Object.keys(mapping).sort().join(',') === 'amount,date',
  Object.keys(mapping).join(','));

const fresh = buildGiftCardEntries({ rows: parsed.rows, mapping, last4: '1234', decorate: e => ({ ...e, id: 'x' }) });
check('all three land with no history', fresh.kept === 3 && fresh.entries.length === 3);
check('every row is a spend', fresh.entries.every(e => e.type === 'expense'));
check('every row gets the standard description', fresh.entries.every(e => e.details === 'Groceries'));
check('every row is groceries, never GC', fresh.entries.every(e => e.category === 'gro'));
check('a negative amount is read unsigned', fresh.entries.find(e => e.amount === 5)?.type === 'expense');
check('every row is stamped with the card', fresh.entries.every(e => e.note === 'Tesco gift card •1234'));
check('every row carries the card id for the per-card balance', fresh.entries.every(e => e.giftCard === '1234'));

// ---- the ±1 day window, both sides ---------------------------------------
const oneRow = [parsed.rows[0]];   // €12.34 on 2026-11-01
const sameDay = buildGiftCardEntries({ rows: oneRow, mapping, existing: [entry('2026-11-01', 12.34)] });
check('same day, same amount is already here', sameDay.kept === 0 && sameDay.duplicates === 1);
const dayAfter = buildGiftCardEntries({ rows: oneRow, mapping, existing: [entry('2026-11-02', 12.34)] });
check('a day after still matches', dayAfter.kept === 0 && dayAfter.duplicates === 1);
const dayBefore = buildGiftCardEntries({ rows: oneRow, mapping, existing: [entry('2026-10-31', 12.34)] });
check('a day before still matches', dayBefore.kept === 0 && dayBefore.duplicates === 1);
const twoDays = buildGiftCardEntries({ rows: oneRow, mapping, existing: [entry('2026-11-03', 12.34)] });
check('two days apart is a different movement', twoDays.kept === 1 && twoDays.duplicates === 0);

// ---- amount has to be exact, and a load is never a match ------------------
const penny = buildGiftCardEntries({ rows: oneRow, mapping, existing: [entry('2026-11-01', 12.35)] });
check('a cent apart is not the same movement', penny.kept === 1);
const opposite = buildGiftCardEntries({ rows: oneRow, mapping, existing: [entry('2026-11-01', 12.34, 'credit')] });
check('a load never absorbs a spend of the same amount', opposite.kept === 1 && opposite.duplicates === 0);
const adjustment = buildGiftCardEntries({ rows: oneRow, mapping, existing: [entry('2026-11-01', 12.34, 'note')] });
check('a note is not a movement', adjustment.kept === 1);

// ---- a ledger row absorbs exactly one file row ----------------------------
const twice = 'Date,Amount\r\n01/11/2026,3.50\r\n01/11/2026,3.50';
const twiceParsed = parseGiftCardCsv(twice);
const twiceMap = suggestGiftCardMapping(twiceParsed.columns, twiceParsed.rows);
const both = buildGiftCardEntries({ rows: twiceParsed.rows, mapping: twiceMap });
check('two identical rows in the file both land', both.kept === 2);
const oneOfTwo = buildGiftCardEntries({ rows: twiceParsed.rows, mapping: twiceMap, existing: [entry('2026-11-01', 3.5)] });
check('one ledger row absorbs one of them', oneOfTwo.kept === 1 && oneOfTwo.duplicates === 1);

// ---- one amount column is all that is read -------------------------------
const extra = parseGiftCardCsv('Date,Description,Amount\r\n01/11/2026,TESCO,4.00');
const extraMap = suggestGiftCardMapping(extra.columns, extra.rows);
check('an extra description column is not part of the mapping', extraMap.date === 0 && extraMap.amount === 2);
const extraResult = buildGiftCardEntries({ rows: extra.rows, mapping: extraMap });
check('the file description is replaced by the standard one', extraResult.entries[0]?.details === 'Groceries');

// ---- rows that cannot be money or a day are dropped, with a count ---------
const badMoney = parseGiftCardCsv('Date,Amount\r\n01/11/2026,12.345');
const badMoneyResult = buildGiftCardEntries({
  rows: badMoney.rows,
  mapping: suggestGiftCardMapping(badMoney.columns, badMoney.rows),
});
check('money that is not exact to 2dp is dropped', badMoneyResult.badAmount === 1 && badMoneyResult.kept === 0);
const badDate = parseGiftCardCsv('Date,Amount\r\nnot a date,3.00');
// The mapper refuses to call a column a date column when its cells are not
// dates (the same content check bank-import makes), so this pins the builder's
// own drop with the header the user would pick by hand.
const badDateResult = buildGiftCardEntries({
  rows: badDate.rows,
  mapping: { date: 0, amount: 1 },
});
check('a row with no readable date is dropped', badDateResult.noDate === 1 && badDateResult.kept === 0);
const zero = parseGiftCardCsv('Date,Amount\r\n01/11/2026,0');
const zeroResult = buildGiftCardEntries({
  rows: zero.rows,
  mapping: suggestGiftCardMapping(zero.columns, zero.rows),
});
check('a zero movement is not a transaction', zeroResult.empty === 1);

// ---- the summary says what was skipped -----------------------------------
const summary = giftCardImportSummary({ noDate: 1, badAmount: 0, empty: 0, duplicates: 2 });
check('summary counts every skip', summary.includes('3 rows skipped') && summary.includes('2 already in your ledger'));
check('summary stays empty when nothing was skipped', giftCardImportSummary({ noDate: 0, badAmount: 0, empty: 0, duplicates: 0 }) === '');

// ---- per-card settings, checks and reminders ------------------------------
const validated = validateState({
  entries: [],
  settings: {
    giftCardMeta: {
      'TG:1234': { threshold: 10, expiresOn: '2026-12-31' },
      'LG:5678': { threshold: 5, archivedAt: '2026-11-01' },
      'AG:9999': { threshold: 5 },
      'not-a-card': { threshold: 20 },
    },
    giftCardChecks: {
      'TG:1234': [
        { at: '2026-11-02T10:00:00.000Z', date: '2026-11-02' },
        { at: '2026-11-04T10:00:00.000Z', date: '2026-11-04', source: 'manual' },
        { at: '2026-11-04T10:00:00.000Z', date: '2026-11-04', source: 'manual' },
      ],
    },
    reminders: {
      'reminder-x': { label: 'Backup', cadence: 'monthly', dayOfMonth: 1, action: 'backup' },
      bad: { label: '' },
    },
  },
});
check('a card threshold and expiry survive validation',
  validated.settings.giftCardMeta['TG:1234']?.threshold === 10
  && validated.settings.giftCardMeta['TG:1234']?.expiresOn === '2026-12-31');
check('an archived card keeps the default threshold',
  validated.settings.giftCardMeta['LG:5678']?.threshold === 5
  && validated.settings.giftCardMeta['LG:5678']?.archivedAt === '2026-11-01');
check('a default-valued card record survives validation',
  validated.settings.giftCardMeta['AG:9999']?.threshold === 5
  && validated.settings.giftCardMeta['AG:9999']?.expiresOn === '');
check('a key that is not a physical card is dropped', !('not-a-card' in validated.settings.giftCardMeta));
check('one check per week keeps the latest source',
  validated.settings.giftCardChecks['TG:1234']?.length === 1
  && validated.settings.giftCardChecks['TG:1234']?.[0]?.source === 'manual');
check('a reminder survives validation', validated.settings.reminders['reminder-x']?.action === 'backup');
check('a reminder without a name is dropped', !('bad' in validated.settings.reminders));
check('a fresh document has the default Tesco reminder',
  validateState({ entries: [] }).settings.reminders['tesco-gc-csv']?.action === 'tesco-csv');

const earlier = validateState({
  entries: [],
  lastLocalChangeAt: '2026-11-03T10:00:00.000Z',
  settings: {
    giftCardMeta: { 'TG:1234': { threshold: 10, expiresOn: '2026-12-31' } },
    giftCardChecks: { 'TG:1234': [{ at: '2026-11-01T10:00:00.000Z', date: '2026-11-01' }] },
    reminders: { x: { label: 'Check', cadence: 'weekly', weekday: 1, action: 'none', enabled: true } },
  },
});
const later = validateState({
  entries: [],
  lastLocalChangeAt: '2026-11-04T10:00:00.000Z',
  settings: {
    giftCardMeta: { 'TG:1234': { threshold: 5, expiresOn: '' } },
    giftCardChecks: { 'TG:1234': [
      { at: '2026-11-02T10:00:00.000Z', date: '2026-11-02' },
      { at: '2026-11-04T10:00:00.000Z', date: '2026-11-04', source: 'manual' },
    ] },
    reminders: { x: { label: 'Check', cadence: 'weekly', weekday: 1, action: 'none', enabled: true, deletedAt: '2026-11-04T10:00:00.000Z' } },
  },
});
const merged = mergeStates(earlier, later);
check('a check in each of two weeks survives the merge', merged.settings.giftCardChecks['TG:1234']?.length === 2);
check('a same-week re-check keeps the later manual source',
  merged.settings.giftCardChecks['TG:1234']?.some(check => check.date === '2026-11-04' && check.source === 'manual'));
check('a cleared card threshold beats the older copy', merged.settings.giftCardMeta['TG:1234']?.threshold === 5);
check('cleared expiry and archive defaults beat the older copy',
  merged.settings.giftCardMeta['TG:1234']?.expiresOn === ''
  && merged.settings.giftCardMeta['TG:1234']?.archivedAt === '');
check('a deleted reminder stays deleted after the merge', !!merged.settings.reminders.x?.deletedAt);

const weekChecks = Array.from({ length: 60 }, (_, index) => {
  const monday = new Date(Date.UTC(2026, 0, 5 + index * 7));
  return {
    at: new Date(Date.UTC(2026, 0, 5 + index * 7, 10)).toISOString(),
    date: monday.toISOString().slice(0, 10),
    source: 'csv',
  };
});
const capped = validateState({ entries: [], settings: { giftCardChecks: { 'TG:1234': weekChecks } } });
check('check history keeps exactly one year',
  capped.settings.giftCardChecks['TG:1234']?.length === 52
  && capped.settings.giftCardChecks['TG:1234']?.[0]?.date === weekChecks[8].date
  && capped.settings.giftCardChecks['TG:1234']?.[51]?.date === weekChecks[59].date);
const tied = validateState({ entries: [], settings: { giftCardChecks: { 'TG:1234': [
  { at: '2026-11-04T12:00:00.000Z', date: '2026-11-04', source: 'manual' },
  { at: '2026-11-04T12:00:00.000Z', date: '2026-11-04', source: 'csv' },
] } } });
check('a CSV re-check wins a same-week timestamp tie',
  tied.settings.giftCardChecks['TG:1234']?.[0]?.source === 'csv');

if (failures.length) {
  console.error(`test-giftcard: ${failures.length} of ${checks} check(s) FAILED`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(`test-giftcard: OK - ${checks} checks, two columns, amount-to-the-cent and a one-day window.`);
