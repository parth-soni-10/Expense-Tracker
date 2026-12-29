#!/usr/bin/env node
/**
 * Multi-line Quick entry ("Magic entry") pinned against the real parser:
 *
 *   - every non-empty line is parsed on its own with parseNaturalLanguage;
 *   - the preview has one row per line (amount, description, category) plus
 *     one total for the whole entry;
 *   - a bad line names its line number and parser error, keeps the good lines
 *     visible and saveable, and only the failed line is skipped; an entry
 *     with no good line left keeps Add disabled and saves nothing;
 *   - categories match the single-entry parser because each line goes through
 *     that same categoriser, with no new category rules;
 *   - duplicate lines are both kept and counted twice.
 *
 * app.js cannot be imported (it draws on evaluation), so the parser block is
 * lifted straight out of app.js and run with the real money.js arithmetic and
 * fixed date/id helpers, the same way the other source-pinning tests do it.
 *
 * Run: node scripts/test-magic-entry.mjs
 * Also a step in scripts/run-guards.mjs.
 */
import { readFileSync } from 'node:fs';
import { parseAmount, roundMoney } from '../money.js';

let pass = 0;
const fails = [];
const ok = (label, actual, expected) => {
  const same = JSON.stringify(actual) === JSON.stringify(expected);
  same ? pass++ : fails.push(`${label} - got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
};
const okTrue = (label, condition) => condition ? pass++ : fails.push(label);

const appSrc = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
const addSrc = readFileSync(new URL('../screen-add.js', import.meta.url), 'utf8');

// ---- lift the real parser block (receipt parser through the multi-line helpers)
const start = appSrc.indexOf('// ---------- receipt parser ----------');
const end = appSrc.indexOf('function duplicateGroups(');
if (start < 0 || end < 0 || end <= start) {
  console.error('test-magic-entry: could not find the receipt parser block in app.js');
  process.exit(1);
}
const parserSrc = appSrc.slice(start, end);
let nextId = 0;
const helpers = new Function(
  'parseAmount', 'roundMoney', 'today', 'localDateKey', 'uid', 'nowIso',
  `${parserSrc}
  return { parseNaturalLanguage, magicEntryPreview, parseMagicEntryLines, quickEntryLegs, categoryFromDescription };`,
)(
  parseAmount,
  roundMoney,
  () => '2026-12-28',
  (date = new Date()) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`,
  () => `id_${++nextId}`,
  () => '2026-12-28T12:00:00.000Z',
);
const { parseNaturalLanguage, magicEntryPreview, quickEntryLegs } = helpers;

// ============================================================
// 1. Each line becomes its own parsed expense, previewed with amount,
//    description and category, plus one total for the entry.
// ============================================================
{
  const preview = magicEntryPreview('5 coffee\n12 lunch');
  ok('two-line entry is valid', preview.ok, true);
  ok('two good lines', preview.good.length, 2);
  ok('no failed lines', preview.failed.length, 0);
  ok('one total is the sum of both lines', preview.total, 17);
  ok('preview has one row per line', preview.rows.map(row => ({
    lineNo: row.lineNo, ok: row.ok, amount: row.amount,
    description: row.description, category: row.category,
  })), [
    { lineNo: 1, ok: true, amount: 5, description: 'Coffee', category: 'misc' },
    { lineNo: 2, ok: true, amount: 12, description: 'Lunch', category: 'misc' },
  ]);
  ok('line 1 parsed exactly like a single-entry save', preview.lines[0].parsed, parseNaturalLanguage('5 coffee'));
  ok('line 2 parsed exactly like a single-entry save', preview.lines[1].parsed, parseNaturalLanguage('12 lunch'));
  ok('legs are one per line for single-method lines',
    preview.lines.flatMap(line => quickEntryLegs(line.parsed)).map(leg => [leg.amount, leg.details, leg.category]),
    [[5, 'Coffee', 'misc'], [12, 'Lunch', 'misc']]);
}

// ============================================================
// 2. Categories come from the real categoriser and match the single-entry
//    parser line for line; no new category rules.
// ============================================================
{
  const text = '5 coffee\ntesco 6\ntrain 3\n1,200 rent';
  const preview = magicEntryPreview(text);
  ok('four category lines are valid', preview.ok, true);
  ok('categories per line', preview.rows.map(row => row.category), ['misc', 'gro', 'travel', 'rent']);
  ok('each line category matches parseNaturalLanguage alone', preview.rows.map(row => row.category),
    ['5 coffee', 'tesco 6', 'train 3', '1,200 rent'].map(line => parseNaturalLanguage(line).category));
  ok('total sums all four lines', preview.total, 1214);
  ok('descriptions are per line', preview.rows.map(row => row.description), ['Coffee', 'Tesco', 'Train', 'Rent']);
}

// ============================================================
// 3. Mixed good and bad lines: the failed line names its line number and
//    parser error, good lines stay visible and saveable, total is only the
//    valid lines, and the entry is not fully valid.
// ============================================================
{
  const preview = magicEntryPreview('5 coffee\nbanana\n12 lunch');
  ok('mixed entry is not valid', preview.ok, false);
  ok('two good lines stay in the preview', preview.good.length, 2);
  ok('one failed line', preview.failed.length, 1);
  ok('failed line keeps its typed line number and text',
    { lineNo: preview.failed[0].lineNo, text: preview.failed[0].text }, { lineNo: 2, text: 'banana' });
  okTrue('failed line carries the parser error', /Include an amount/.test(preview.failed[0].error || ''), preview.failed[0].error);
  ok('preview keeps all three rows in order', preview.rows.map(row => ({ lineNo: row.lineNo, ok: row.ok })),
    [{ lineNo: 1, ok: true }, { lineNo: 2, ok: false }, { lineNo: 3, ok: true }]);
  ok('good rows still show amount, description and category', preview.rows.filter(row => row.ok).map(row => ({
    amount: row.amount, description: row.description, category: row.category,
  })), [
    { amount: 5, description: 'Coffee', category: 'misc' },
    { amount: 12, description: 'Lunch', category: 'misc' },
  ]);
  ok('total covers the valid lines only', preview.total, 17);
  ok('good lines still produce saveable legs when a bad line exists',
    preview.good.flatMap(line => quickEntryLegs(line.parsed)).map(leg => [leg.amount, leg.details, leg.category]),
    [[5, 'Coffee', 'misc'], [12, 'Lunch', 'misc']]);

  const over = magicEntryPreview('5 coffee\nlidl 4.477\n12 lunch');
  ok('over-precise line also blocks the entry', over.ok, false);
  ok('over-precise line number', over.failed[0].lineNo, 2);
  okTrue('over-precise line names the bad token', /4\.477/.test(over.failed[0].error || ''), over.failed[0].error);
  ok('over-precise entry total is still the valid lines only', over.total, 17);

  const singleBad = magicEntryPreview('banana');
  ok('single bad line blocks too', singleBad.ok, false);
  ok('single bad line leaves no good line to save', singleBad.good.length, 0);
  ok('single bad line total is zero', singleBad.total, 0);
  ok('single bad line row is marked failed', singleBad.rows[0].ok, false);
  ok('single bad line keeps the parser error', singleBad.rows[0].error, parseNaturalLanguage('banana').error);
}

// ============================================================
// 4. Duplicate lines are both preserved, previewed separately and counted
//    twice in the total and in the legs to save.
// ============================================================
{
  const preview = magicEntryPreview('5 coffee\n5 coffee');
  ok('duplicate lines are valid', preview.ok, true);
  ok('both duplicate lines are kept', preview.lines.length, 2);
  ok('duplicate line numbers', preview.rows.map(row => row.lineNo), [1, 2]);
  ok('duplicate rows keep their own amounts', preview.rows.map(row => row.amount), [5, 5]);
  ok('duplicate total counts both lines', preview.total, 10);
  const legs = preview.lines.flatMap(line => quickEntryLegs(line.parsed));
  ok('duplicate lines create two entries', legs.length, 2);
  ok('duplicate legs keep both amounts and descriptions',
    legs.map(leg => ({ amount: leg.amount, details: leg.details })), [{ amount: 5, details: 'Coffee' }, { amount: 5, details: 'Coffee' }]);
  okTrue('duplicate legs get distinct ids', legs[0].id !== legs[1].id, 'ids should differ');
}

// ============================================================
// 5. Blank lines are ignored without losing typed line numbers; CRLF works;
//    empty input is not saveable.
// ============================================================
{
  const blanks = magicEntryPreview('5 coffee\n\n  \n12 lunch');
  ok('blank lines are skipped', blanks.lines.length, 2);
  ok('typed line numbers survive blank lines', blanks.rows.map(row => row.lineNo), [1, 4]);
  ok('blank-line entry total', blanks.total, 17);
  ok('blank-line entry is valid', blanks.ok, true);

  const crlf = magicEntryPreview('5 coffee\r\n12 lunch');
  ok('CRLF input parses both lines', crlf.rows.map(row => row.amount), [5, 12]);
  ok('CRLF total', crlf.total, 17);

  for (const empty of ['', '   ', '  \n\t\n ']) {
    const preview = magicEntryPreview(empty);
    ok(`empty input ${JSON.stringify(empty)} has no lines`, preview.lines.length, 0);
    ok(`empty input ${JSON.stringify(empty)} is not saveable`, preview.ok, false);
    ok(`empty input ${JSON.stringify(empty)} has zero total`, preview.total, 0);
  }
}

// ============================================================
// 6. The screen wires that preview and blocks a partial save.
// ============================================================
{
  okTrue('the parser lives in app.js', /function parseNaturalLanguage\(text\)/.test(appSrc));
  okTrue('the multi-line preview helper lives beside the parser', /function parseMagicEntryLines\(text\)/.test(appSrc) && /function magicEntryPreview\(text\)/.test(appSrc));
  okTrue('screen-add imports the preview helper', /magicEntryPreview/.test(addSrc));
  okTrue('quick input accepts more than one line', /id: 'f-quick'/.test(addSrc) && /rows: '3'/.test(addSrc));
  okTrue('preview renders each line row with amount, description and category',
    /magic-preview-line-amount/.test(addSrc) && /fmt\(row\.amount\)/.test(addSrc)
    && /row\.description/.test(addSrc) && /categoryLabel\(row\.category\)/.test(addSrc));
  okTrue('preview shows one total for the entry', /magic-preview-total/.test(addSrc) && /Total \$\{fmt\(preview\.total\)\}/.test(addSrc));
  okTrue('failed line shows line number and error',
    /magic-preview-line is-bad/.test(addSrc) && /Line \$\{row\.lineNo\}/.test(addSrc) && /row\.error/.test(addSrc));
  okTrue('the Add button is disabled only when no good line remains',
    /if \(!preview \|\| preview\.good\.length === 0\)/.test(addSrc) && /addQuickButton\.disabled = true/.test(addSrc));
  okTrue('a failed line no longer blocks saving the good lines',
    !/if \(!preview \|\| !preview\.ok\)/.test(addSrc) && !/if \(!preview\.ok\)/.test(addSrc));
  okTrue('addQuick saves only the good lines and reports skipped line numbers',
    /if \(preview\.good\.length === 0\)/.test(addSrc) && /preview\.good\.flatMap/.test(addSrc)
    && /commitAdded\(legs/.test(addSrc) && /Skipped line/.test(addSrc)
    && /preview\.failed\.map\(f => f\.lineNo\)/.test(addSrc));
  okTrue('the preview exposes an amount, description and category for every good line',
    /amount: line\.parsed\.amount/.test(appSrc) && /description: line\.parsed\.details/.test(appSrc) && /category: line\.parsed\.category/.test(appSrc));
}

if (fails.length) {
  console.error(`test-magic-entry: ${fails.length} failed, ${pass} passed:`);
  for (const fail of fails) console.error('  ' + fail);
  process.exit(1);
}
console.log(`test-magic-entry: ${pass} assertion(s) passed`);
