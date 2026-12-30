#!/usr/bin/env node
/**
 * The app's own money and safety rules, imported from the app and pinned.
 *
 * The amount parser is IMPORTED from money.js - the module app.js itself parses
 * with - so a change to the real parser is what runs here. It used to be cut out
 * of app.js's source and rebuilt with new Function; that was a copy of the text,
 * and it stopped existing the moment the function moved. The rest are source
 * pins: rules whose
 * only failure mode is a quiet one (a save failure never mentioned, a fill that
 * skips the ceiling, a stale offline root) and which no DOM-free harness can
 * call.
 *
 * Pinned here:
 *   · parseAmount reads 1,234,567 as €1234567, not €1234.57;
 *   · a failed save is announced, and a working one re-arms the notice;
 *   · setup's budget is read with the same parser as every other amount;
 *   · editing a gift-card entry keeps its card;
 *   · a Tesco fill honours the per-entry ceiling and undoes its tags;
 *   · the pay recorder is given income only, never a balance correction;
 *   · a backup with only Tesco Pay is not "empty";
 *   · an absurdly deep backup is refused, not thrown;
 *   · 408/429 are transient, and the worker neither caches /api/ nor leaves a
 *     stale root behind.
 *
 * Run: node scripts/test-app-rules.mjs
 * Also a step in scripts/run-guards.mjs.
 */
import { readFileSync } from 'node:fs';
import { parseBackup, migrateProfileStorage, STATE_KEY } from '../storage.js';
// The real parser, from the module the app parses amounts with.
import { parseAmount, parseSignedAmount } from '../money.js';
import { reasonForStatus } from '../sync.js';
import { parseBankCsv, bankDate, bankImportSummary } from '../bank-import.js';

let pass = 0;
const fails = [];
function ok(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { pass++; return; }
  fails.push(`${name}\n      expected ${e}\n      actual   ${a}`);
}
const okTrue = (name, value) => ok(name, !!value, true);

const appSrc = readFileSync(new URL('../app.js', import.meta.url), 'utf8');

// ============================================================
// 1. Amounts, read by the app's own parser
// ============================================================
{
  okTrue('app.js parses amounts with the module this guard imports',
    /import \{ MAX_ENTRY_AMOUNT, roundMoney, parseAmount, parseSignedAmount \} from '\.\/money\.js';/.test(appSrc));
  ok('1,234,567 is a million and a bit', parseAmount('1,234,567'), 1234567);
  ok('1.234.567 is too', parseAmount('1.234.567'), 1234567);
  ok('a euro sign does not confuse it', parseAmount('€1,234.56'), 1234.56);
  ok('an English grouping still works', parseAmount('1,200'), 1200);
  ok('12,50 is a decimal comma', parseAmount('12,50'), 12.5);
  ok('1.200 keeps its old reading', parseAmount('1.200'), 1.2);
  ok('a balance can be negative', parseSignedAmount('−1.234,56'), -1234.56);
  ok('words are not an amount', Number.isNaN(parseAmount('ten')), true);
}

// ============================================================
// 2. A save that fails is said out loud, and a working one re-arms it
// ============================================================
{
  okTrue('a successful write clears the silent flag',
    /if \(saveState\(state\) === false\) \{[\s\S]{0,700}?saveFailureNotified = false;/.test(appSrc));
  okTrue('adopting a cloud copy reports a failed save',
    /function adoptState\(raw\) \{[\s\S]{0,600}?if \(saveState\(state\) === false\) \{/.test(appSrc));
  okTrue('setup reads its budget with parseAmount',
    /const value = parseAmount\(budget\.value\);/.test(appSrc));
}

// ============================================================
// 3. An edit keeps what it did not ask about
// ============================================================
{
  okTrue('editing a gift-card entry keeps the card',
    /\.\.\.\(initial\?\.giftCard \? \{ giftCard: initial\.giftCard \} : \{\}\)/.test(appSrc));
}

// ============================================================
// 4. A Tesco fill obeys the ceiling and its undo removes its tags
// ============================================================
{
  okTrue('the fill checks MAX_ENTRY_AMOUNT',
    /if \(amt > MAX_ENTRY_AMOUNT\) \{ toast\(`That is above the \$\{entryCapText\(\)\} limit for one entry\.`\); return; \}/.test(appSrc));
  const tags = (appSrc.match(/tombstoneIds\(created\);/g) || []).length;
  okTrue(`all three bulk fill paths undo their tags (found ${tags})`, tags >= 3);
  okTrue('and the single-date fill undoes its own',
    /state\.entries = state\.entries\.filter\(e => e\.id !== eid\);\s*tombstoneIds\(\[eid\]\);\s*state\.settings\.tescoPayLedger = wasMarks;/.test(appSrc));
  okTrue('the recorder is given income entries only',
    /tescoPayLedgerWrites\(recorded, state\.entries\.filter\(isIncomeEntry\)/.test(appSrc));
}

// ============================================================
// 5. Backups: a Tesco-only ledger is not empty, and no file makes it throw
// ============================================================
{
  const tescoOnly = JSON.stringify({
    schemaVersion: 2, entries: [], settings: {},
    tesco: { shifts: [{ id: 's', date: '2026-10-12', hours: 7 }] },
  });
  const verdict = parseBackup(tescoOnly);
  ok('a Tesco-only backup is accepted', verdict.ok, true);
  ok('with no entries counted', verdict.kept, 0);
  ok('but its shift counted', verdict.shifts, 1);

  const deep = `{"entries":[],"settings":${'['.repeat(200000)}${']'.repeat(200000)}}`;
  let threw = false;
  let bad = null;
  try { bad = parseBackup(deep); } catch { threw = true; }
  ok('a 200000-deep backup is answered, not thrown', threw, false);
  ok('and refused as unreadable', bad && bad.ok, false);
}

// ============================================================
// 6. A stale profile key never overwrites today's ledger
// ============================================================
{
  const store = new Map([
    ['cents:p/personal/state', 'OLD-GRANDMA-LEDGER'],
    [STATE_KEY, 'TODAYS-LEDGER'],
    ['cents:p/personal/notifs', 'OLD-NOTIFS'],
    ['cents:profiles', '["personal"]'],
  ]);
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  globalThis.sessionStorage = { removeItem: () => {} };
  migrateProfileStorage();
  ok('the live ledger is not overwritten by a stale copy', store.get(STATE_KEY), 'TODAYS-LEDGER');
  ok('the stale source is cleared instead', store.has('cents:p/personal/state'), false);
  ok('an unmigrated key still moves', store.get('cents:notifs'), 'OLD-NOTIFS');
  ok('the profile registry is removed once clean', store.has('cents:profiles'), false);
  delete globalThis.localStorage;
  delete globalThis.sessionStorage;
}

// ============================================================
// 7. A "try later" status is transient; the worker's cache edges hold
// ============================================================
{
  ok('408 is transient', reasonForStatus(408), 'http');
  ok('429 is transient', reasonForStatus(429), 'http');
  ok('and 403 is still rejected', reasonForStatus(403), 'rejected');
  const swSrc = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  okTrue('the worker never caches /api/', /!url\.pathname\.startsWith\('\/api\/'\)/.test(swSrc));
  okTrue('an update refreshes the cached root too', /c\.put\(new Request\('\/'\), forRoot\)/.test(swSrc));
  okTrue('the cache write is tied to waitUntil',
    /e\.waitUntil\(caches\.open\(CACHE\)\.then\(\(c\) => c\.put\(e\.request, copy\)\)/.test(swSrc));
}

// ============================================================
// 8. History bulk date shift: modal controls, real days, month ends
// ============================================================
{
  const histSrc = readFileSync(new URL('../screen-history.js', import.meta.url), 'utf8');
  const lift = (src, name) => {
    const at = src.indexOf(`function ${name}(`);
    const end = at < 0 ? -1 : src.indexOf('\n}\n', at);
    return at < 0 || end < 0 ? null : src.slice(at, end + 2);
  };
  const shiftCode = lift(appSrc, 'offsetDateKey');
  const diffCode = lift(histSrc, 'daysBetweenDateKeys');
  okTrue('the date-shift helpers exist at module scope', !!shiftCode && !!diffCode);
  if (shiftCode && diffCode) {
    const helpers = new Function(`${shiftCode}\n${diffCode}\nreturn { offsetDateKey, daysBetweenDateKeys };`)();
    ok('whole days across a month end', helpers.daysBetweenDateKeys('2026-01-31', '2026-02-03'), 3);
    ok('whole days back across a year end', helpers.daysBetweenDateKeys('2027-01-01', '2026-12-31'), -1);
    ok('shifting forward crosses a month end', helpers.offsetDateKey('2026-01-30', 3), '2026-02-02');
    ok('shifting forward crosses a year end', helpers.offsetDateKey('2026-12-30', 3), '2027-01-02');
    ok('shifting into a leap day lands on 29 February', helpers.offsetDateKey('2028-02-28', 1), '2028-02-29');
    ok('and out of it lands on 1 March', helpers.offsetDateKey('2028-02-28', 2), '2028-03-01');
    ok('shifting backward crosses a month end', helpers.offsetDateKey('2026-03-01', -1), '2026-02-28');
    ok('a DST spring-forward day moves by one calendar day', helpers.offsetDateKey('2026-03-08', 1), '2026-03-09');
  }

  const shiftStart = histSrc.indexOf('async function bulkShiftDates()');
  const shiftEnd = shiftStart < 0 ? -1 : histSrc.indexOf('\n  async function bulkAdjustAmount()', shiftStart);
  const shiftFn = shiftStart < 0 || shiftEnd < 0 ? '' : histSrc.slice(shiftStart, shiftEnd);
  okTrue('the bulk shift modal includes both date inputs and its buttons',
    /modal\.appendChild\([\s\S]*fromInput[\s\S]*toInput[\s\S]*'Cancel'[\s\S]*'Shift'/.test(shiftFn));
  okTrue('the shift uses the declared day difference',
    /const daysDiff = daysBetweenDateKeys\(from, to\);/.test(shiftFn) && !/\bdayDiff\b/.test(shiftFn));
  okTrue('and filters the old rows with a Set, not Array.has',
    /!removedIds\.has\(e\.id\)/.test(shiftFn) && !/removedCopy\.has\(/.test(shiftFn));
  okTrue('and moves each chosen date with the shared UTC helper',
    /entry\.date = offsetDateKey\(entry\.date, daysDiff\);/.test(shiftFn));
}

// ============================================================
// 9. A cold dashboard repaints once the component scripts have loaded
// ============================================================
{
  const indexSrc = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  okTrue('the component loader announces when every script has finished',
    /var pending = files\.length;/.test(indexSrc)
    && /s\.onload = componentLoaded;/.test(indexSrc)
    && /s\.onerror = componentLoaded;/.test(indexSrc)
    && /window\.__centsComponentsLoaded = true;/.test(indexSrc)
    && /dispatchEvent\(new Event\('cents:components'\)\)/.test(indexSrc));
  okTrue('one listener in app.js re-renders the dashboard once',
    /let componentsLoadedRendered = false;/.test(appSrc)
    && /function renderAfterComponents\(\) \{[\s\S]{0,300}?if \(componentsLoadedRendered\) return;[\s\S]{0,300}?render\(\);/.test(appSrc)
    && /window\.addEventListener\('cents:components', renderAfterComponents, \{ once: true \}\);/.test(appSrc));
  okTrue('the component loader waits until the app is usable, not app.js load',
    /addEventListener\('cents:ready', load, \{ once: true \}\)/.test(indexSrc)
    && !/addEventListener\('cents:booted', load/.test(indexSrc));
  okTrue('app.js signals cents:ready after unlock and after onboarding finishes',
    (appSrc.match(/__centsAppReady = true; window\.dispatchEvent\(new Event\('cents:ready'\)\)/g) || []).length >= 2);
}

// ============================================================
// 10. Bank import: quoted delimiters, real calendar days, a real disabled Import
// ============================================================
{
  const semi = parseBankCsv('Date;Description;Amount\n2026-02-28;"Coffee, shop";-3.50\n');
  ok('a quoted semicolon file keeps its semicolon delimiter',
    [semi.ok, semi.columns, semi.rows], [true, ['Date', 'Description', 'Amount'], [['2026-02-28', 'Coffee, shop', '-3.50']]]);
  const tab = parseBankCsv('Date\tDescription\tAmount\n2026-02-28\t"Coffee\tlarge"\t-3.50\n');
  ok('a quoted tab file keeps its tab delimiter and the tab inside the field',
    [tab.ok, tab.columns, tab.rows], [true, ['Date', 'Description', 'Amount'], [['2026-02-28', 'Coffee\tlarge', '-3.50']]]);
  const comma = parseBankCsv('Date,Description,Amount\n2026-02-28,"Cafe; bar",-3.50\n');
  ok('a quoted semicolon does not steal a comma file',
    [comma.ok, comma.rows], [true, [['2026-02-28', 'Cafe; bar', '-3.50']]]);

  ok('an impossible named month date is refused', [bankDate('31 Feb 2026'), bankDate('Feb 31, 2026')], [null, null]);
  ok('a non-leap 29 February is refused', bankDate('29 Feb 2026'), null);
  ok('a leap 29 February is accepted', bankDate('29 Feb 2028'), '2028-02-29');
  ok('an impossible numeric date is refused', [bankDate('2026-02-31'), bankDate('31/02/2026')], [null, null]);
  ok('a real named month date is accepted', bankDate('12 Sep 2026'), '2026-09-12');

  const bankSrc = readFileSync(new URL('../bank-import.js', import.meta.url), 'utf8');
  okTrue('the Import button sets the real disabled attribute when there is nothing to import',
    /disabled: result\.entries\.length === 0/.test(bankSrc));
  okTrue('and confirmImport refuses an empty result',
    /if \(!result \|\| !Array\.isArray\(result\.entries\) \|\| result\.entries\.length === 0\) return;/.test(bankSrc));

  const noSkips = { kept: 2, duplicates: 0, noDate: 0, badAmount: 0, empty: 0 };
  ok('the bank import preview has no skip line when nothing was skipped', bankImportSummary(noSkips), '');
  ok('the bank import preview counts every kind of skipped row',
    bankImportSummary({ kept: 1, duplicates: 2, noDate: 1, badAmount: 0, empty: 0 }),
    '3 rows skipped - 1 with no readable date, 2 already in your ledger.');
  ok('a single skipped row is worded for one row',
    bankImportSummary({ kept: 1, duplicates: 0, noDate: 0, badAmount: 0, empty: 1 }),
    '1 row skipped - 1 with no amount.');
  const drawPreviewSrc = bankSrc.slice(bankSrc.indexOf('function drawPreview()'), bankSrc.indexOf('async function confirmImport'));
  okTrue('the bank import preview passes only real children to replaceChildren, never a bare null',
    /previewEl\.replaceChildren\(\.\.\.children\);/.test(drawPreviewSrc)
    && !/\?[^\n]*: null/.test(drawPreviewSrc)
    && !/replaceChildren\([^)]*: null/.test(drawPreviewSrc));

  const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
  ok('the manifest does not lock the app to portrait', 'orientation' in manifest, false);

  const fnSrc = readFileSync(new URL('../functions/[[path]].js', import.meta.url), 'utf8');
  okTrue('the Pages Function comment names three endpoints, not five',
    /three endpoints/.test(fnSrc) && !/five endpoints/.test(fnSrc));
  const syncSrc = readFileSync(new URL('../sync.js', import.meta.url), 'utf8');
  okTrue('sync.js has no leftover half-sentence comment', !/^\/\/ body ever runs/m.test(syncSrc));
}

// ============================================================
// Tear-apart pass 2: keyboard, Back gesture and the Edit form
// ============================================================
{
  okTrue('Back also closes the slide-to-confirm sheet and a SweetAlert confirm',
    /const BACK_SURFACE_SELECTOR = '\.modal-bg, \.menu-backdrop, \.sc-scrim, \.swal2-container';/.test(appSrc));
  const closeTopSrc = appSrc.slice(appSrc.indexOf('function closeTopBackSurface() {'), appSrc.indexOf('function returnBackEntry()'));
  okTrue('a sheet Back closed is marked so it does not give a second entry back',
    /top\.dataset\.backClosed = '1';/.test(closeTopSrc));
  const observerSrc = appSrc.slice(appSrc.indexOf('function wireBackGesture() {'), appSrc.indexOf('window.addEventListener(\'popstate\''));
  okTrue('the removal observer skips a sheet that Back itself closed',
    /el\.dataset\.backClosed !== '1'/.test(observerSrc) && /if \(holdsEntry\(node\)\) returnBackEntry\(\);/.test(observerSrc)
    && /for \(const el of node\.querySelectorAll\('\[data-back-entry\]'\)\) \{/.test(observerSrc));
  const drillSrc = appSrc.slice(appSrc.indexOf('function menuDrill(id) {'), appSrc.indexOf('function menuBack() {'));
  okTrue('drilling into the menu moves focus into the new level',
    /level\.querySelector\('\.menu-back'\) \|\| level\.querySelector\('\.menu-row'\)/.test(drillSrc)
    && /target\.focus\(\{ preventScroll: true \}\)/.test(drillSrc));
  const formStart = appSrc.indexOf('function formView({');
  const formViewSrc = appSrc.slice(formStart, appSrc.indexOf('  return formEl;\n}', formStart));
  okTrue('Enter in an Edit-form field submits the form',
    /formEl\.addEventListener\('keydown', \(ev\) => \{/.test(formViewSrc)
    && /if \(ev\.key !== 'Enter' \|\| ev\.isComposing/.test(formViewSrc)
    && /ev\.preventDefault\(\);\s*submit\(\);/.test(formViewSrc));
  okTrue('and the category-add box keeps its own Enter',
    /field\.closest\('\[role="radiogroup"\]'\)/.test(formViewSrc)
    && /n\.getAttribute\('role'\) === 'radiogroup'/.test(formViewSrc)
    && /if \(ev\.key === 'Enter'\) \{ ev\.preventDefault\(\); confirmAdd\(ev\.target\); \}/.test(appSrc));
}

// ============================================================
// Worker request reduction: no polling intervals, one visible Refresh button
// ============================================================
{
  okTrue('app.js no longer runs any background setInterval poll', !/setInterval\(/.test(appSrc));
  okTrue('the header carries one visible Refresh button wired to manualRefresh',
    /id: 'refresh-button', class: 'refresh-trigger', title: 'Refresh', 'aria-label': 'Refresh data and check for updates', onClick: manualRefresh/.test(appSrc));
  const refreshSrc = appSrc.slice(appSrc.indexOf('function manualRefresh() {'), appSrc.indexOf('function setSyncPulsing('));
  okTrue('manualRefresh pulls and pushes when sync is on, and asks for an update check in both cases',
    /silentSyncPoll\(\);/.test(refreshSrc) && /scheduleSyncPush\(\);/.test(refreshSrc)
    && /requestUpdateCheck\(\);/.test(refreshSrc) && /if \(s\.enabled && s\.endpoint && s\.password\)/.test(refreshSrc));
  okTrue('the app still pulls when the tab becomes visible again and on focus',
    /document\.addEventListener\('visibilitychange', \(\) => \{\s*if \(document\.visibilityState === 'visible'\) onTabVisible\(\);/.test(appSrc)
    && /window\.addEventListener\('focus', onTabVisible\);/.test(appSrc));
  okTrue('the 60 s service worker update sweep is gone and the Refresh button triggers the check',
    !/\}, 60000\);/.test(appSrc) && /requestUpdateCheck = askWorkerToCheckForUpdate;/.test(appSrc));
  const undoClock = readFileSync(new URL('../time-undo.js', import.meta.url), 'utf8');
  okTrue('the undo countdown UI clock stays (it is not a network refetch)', /s\.clock = global\.setInterval\(function \(\) \{/.test(undoClock));
}

if (fails.length) {
  console.error(`\ntest-app-rules: ${fails.length} failed, ${pass} passed\n`);
  for (const f of fails) console.error(`  ✗ ${f}\n`);
  process.exit(1);
}
console.log(`test-app-rules: ${pass} passed.`);
