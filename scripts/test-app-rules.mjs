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
}

if (fails.length) {
  console.error(`\ntest-app-rules: ${fails.length} failed, ${pass} passed\n`);
  for (const f of fails) console.error(`  ✗ ${f}\n`);
  process.exit(1);
}
console.log(`test-app-rules: ${pass} passed.`);
