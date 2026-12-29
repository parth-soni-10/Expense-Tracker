#!/usr/bin/env node
/**
 * Shared shapes:
 *
 *   - the built-in payment-method groups (account, gift card, balance and
 *     budget-excluded ids) are derived from the one METHODS table in seed.js;
 *   - the base categories, entry types and recurring types are derived from
 *     seed.js by storage.js, sync.mjs, app.js and History;
 *   - the Tesco row caps, clock-time shape and rate bounds live once in
 *     tesco-shape.js and are imported by storage.js, tesco-pay.js and sync.mjs;
 *   - the gift-card and holiday default objects live once in settings-shape.js
 *     and are used by storage.js, tesco-pay.js and app.js.
 *
 * Run: node scripts/test-shared-shapes.mjs
 * Also a step in scripts/run-guards.mjs.
 */
import { readFileSync } from 'node:fs';

globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {}, get length() { return 0; } };
globalThis.sessionStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };

const seed = await import('../seed.js');
const shape = await import('../settings-shape.js');
const storage = await import('../storage.js');
const tescoPay = await import('../tesco-pay.js');
const tescoShape = await import('../tesco-shape.js');

let pass = 0;
const fails = [];
const ok = (label, actual, expected) => {
  const same = JSON.stringify(actual) === JSON.stringify(expected);
  same ? pass++ : fails.push(`${label} - got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
};
const okTrue = (label, condition, detail = '') => condition ? pass++ : fails.push(`${label}${detail ? ` - ${detail}` : ''}`);

const storageSrc = readFileSync(new URL('../storage.js', import.meta.url), 'utf8');
const syncSrc = readFileSync(new URL('../netlify/functions/sync.mjs', import.meta.url), 'utf8');
const appSrc = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
const historySrc = readFileSync(new URL('../screen-history.js', import.meta.url), 'utf8');
const paySrc = readFileSync(new URL('../tesco-pay.js', import.meta.url), 'utf8');
const shapeSrc = readFileSync(new URL('../settings-shape.js', import.meta.url), 'utf8');
const swSrc = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');

// ============================================================
// 1. Method groups and entry types derive from seed.js
// ============================================================
{
  ok('method ids are unique', new Set(seed.METHODS.map(m => m.id)).size, seed.METHODS.length);
  ok('account method ids derive from METHODS',
    seed.ACCOUNT_METHOD_IDS, seed.METHODS.filter(m => m.kind === 'account').map(m => m.id));
  ok('gift card ids derive from METHODS',
    seed.GIFT_CARD_IDS, seed.METHODS.filter(m => m.kind === 'gift').map(m => m.id));
  ok('balance method ids are the account and gift card ids',
    seed.BALANCE_METHOD_IDS, [...seed.ACCOUNT_METHOD_IDS, ...seed.GIFT_CARD_IDS]);
  ok('budget-excluded method ids derive from METHODS',
    seed.BUDGET_EXCLUDED_METHOD_IDS, seed.METHODS.filter(m => m.budgetExcluded).map(m => m.id));
  ok('storage re-exports the same balance method ids', storage.BALANCE_METHOD_IDS, seed.BALANCE_METHOD_IDS);
  ok('document schema version is one constant', storage.SCHEMA_VERSION, 2);
  okTrue('storage writes SCHEMA_VERSION in both document paths',
    /schemaVersion: SCHEMA_VERSION/.test(storageSrc) && /out\.schemaVersion = SCHEMA_VERSION/.test(storageSrc)
    && !/schemaVersion: 2/.test(storageSrc) && !/out\.schemaVersion = 2/.test(storageSrc));
  ok('entry types stay expense, credit, transfer and note', seed.ENTRY_TYPES, ['expense', 'credit', 'transfer', 'note']);
  ok('financial entry types are the two recurring types', seed.FINANCIAL_ENTRY_TYPES, ['expense', 'credit']);

  okTrue('storage derives categories from CATEGORIES',
    /const BASE_CATEGORIES = CATEGORIES\.map\(category => category\.id\)/.test(storageSrc)
    && !/const BASE_CATEGORIES = \['gro'/.test(storageSrc));
  okTrue('storage derives methods from METHODS',
    /const BASE_METHODS = METHODS\.map\(method => method\.id\)/.test(storageSrc)
    && !/const BASE_METHODS = \['AIB'/.test(storageSrc)
    && !/export const BALANCE_METHOD_IDS = \['AIB'/.test(storageSrc));
  okTrue('storage derives its accepting sets from ENTRY_TYPES',
    /const TYPES_OK\s*= new Set\(ENTRY_TYPES\)/.test(storageSrc)
    && /const FINANCIAL_TYPES = new Set\(FINANCIAL_ENTRY_TYPES\)/.test(storageSrc));
  okTrue('sync derives categories, types and balance methods from seed.js',
    /BASE_CATEGORIES = new Set\(CATEGORIES\.map\(category => category\.id\)\)/.test(syncSrc)
    && /VALID_TYPES = new Set\(ENTRY_TYPES\)/.test(syncSrc)
    && /FINANCIAL_ENTRY_TYPES\.includes\(recurring\.type\)/.test(syncSrc)
    && /BALANCE_METHOD_IDS\.includes\(methodId\)/.test(syncSrc)
    && !/BALANCE_METHODS/.test(syncSrc)
    && !/\['expense', 'credit'\]\.includes\(recurring\.type\)/.test(syncSrc));
  okTrue('app imports the method group ids and uses them for credit methods',
    /ACCOUNT_METHOD_IDS, GIFT_CARD_IDS, BUDGET_EXCLUDED_METHOD_IDS/.test(appSrc)
    && !/const ACCOUNT_METHOD_IDS = \['AIB'/.test(appSrc)
    && !/const GIFT_CARD_IDS = \['TG'/.test(appSrc)
    && !/const BUDGET_EXCLUDED_METHOD_IDS = \['RS'\]/.test(appSrc)
    && /METHODS\.filter\(m => ACCOUNT_METHOD_IDS\.includes\(m\.id\)\)/.test(appSrc));
  okTrue('History builds its type filter from ENTRY_TYPES',
    /import \{ ENTRY_TYPES \} from '\.\/seed\.js'/.test(historySrc)
    && /const TYPE_FILTERS = \['all', \.\.\.ENTRY_TYPES, 'adjustment'\]/.test(historySrc));
}

// ============================================================
// 2. Tesco bounds and rate shape live once in tesco-shape.js
// ============================================================
{
  ok('storage re-exports the shared shift cap', storage.TESCO_MAX_SHIFTS, tescoShape.TESCO_MAX_SHIFTS);
  ok('storage re-exports the shared payslip cap', storage.TESCO_MAX_PAYSLIPS, tescoShape.TESCO_MAX_PAYSLIPS);
  ok('tesco-pay re-exports the shared shift-hours cap', tescoPay.MAX_SHIFT_HOURS, tescoShape.MAX_SHIFT_HOURS);
  ok('tombstone cap covers both Tesco tables', tescoShape.TESCO_MAX_TOMBSTONES,
    tescoShape.TESCO_MAX_SHIFTS + tescoShape.TESCO_MAX_PAYSLIPS);

  okTrue('storage imports its Tesco bounds and uses the shared rate bounds',
    /from '\.\/tesco-shape\.js'/.test(storageSrc)
    && !/const TESCO_MAX_SHIFTS =/.test(storageSrc)
    && !/const TESCO_MAX_PAYSLIPS =/.test(storageSrc)
    && !/const TESCO_MAX_SHIFT_HOURS =/.test(storageSrc)
    && !/const TESCO_TIME_RE =/.test(storageSrc)
    && /Object\.entries\(TESCO_RATE_BOUNDS\)/.test(storageSrc));
  okTrue('sync imports its Tesco bounds and uses the shared rate bounds',
    /from '\.\.\/\.\.\/tesco-shape\.js'/.test(syncSrc)
    && !/const TESCO_MAX_SHIFTS =/.test(syncSrc)
    && !/const TESCO_MAX_PAYSLIPS =/.test(syncSrc)
    && !/const TESCO_TIME_RE =/.test(syncSrc)
    && !/const MAX_SHIFT_HOURS =/.test(syncSrc)
    && !/const TESCO_RATE_BOUNDS =/.test(syncSrc));
  okTrue('tesco-pay exports the shared MAX_SHIFT_HOURS instead of a literal',
    /export \{ MAX_SHIFT_HOURS \} from '\.\/tesco-shape\.js'/.test(paySrc)
    && !/const MAX_SHIFT_HOURS = 24/.test(paySrc));
  okTrue('sync reads voucher and manager bounds from settings-shape.js',
    /VOUCHER_LIMIT_MIN/.test(syncSrc) && /VOUCHER_LIMIT_MAX/.test(syncSrc)
    && /MANAGER_PAY_MAX/.test(syncSrc)
    && /limit >= VOUCHER_LIMIT_MIN && limit <= VOUCHER_LIMIT_MAX/.test(syncSrc)
    && /Number\(value\) <= MANAGER_PAY_MAX/.test(syncSrc));
  okTrue('the service worker shell includes the shared Tesco shape module',
    /'\/tesco-shape\.js'/.test(swSrc));
}

// ============================================================
// 3. Gift-card and holiday defaults live once in settings-shape.js
// ============================================================
{
  ok('tesco gift-card default is the shared object shape',
    shape.settingDefault('tescoGiftCard'), { ...shape.GIFT_CARD_DEFAULT });
  ok('Lidl gift-card default is the same shared object shape',
    shape.settingDefault('lidlGiftCard'), { ...shape.GIFT_CARD_DEFAULT });
  ok('holiday default is the shared object shape',
    shape.settingDefault('tescoHoliday'), { ...shape.HOLIDAY_DEFAULT });
  ok('tesco-pay re-exports the shared holiday default', tescoPay.HOLIDAY_DEFAULT, shape.HOLIDAY_DEFAULT);
  const clean = storage.validateState({ schemaVersion: 2, entries: [], settings: {}, tesco: {} });
  ok('validated gift-card defaults equal the shared shape', clean.settings.tescoGiftCard, { ...shape.GIFT_CARD_DEFAULT });
  ok('validated holiday default equals the shared shape', clean.settings.tescoHoliday, { ...shape.HOLIDAY_DEFAULT });
  okTrue('settings-shape defines both default objects once',
    /export const GIFT_CARD_DEFAULT = Object\.freeze\(\{ last4: '', since: '' \}\)/.test(shapeSrc)
    && /export const HOLIDAY_DEFAULT = Object\.freeze\(\{ anchorDate: '', anchorHours: 0, taken: 0 \}\)/.test(shapeSrc)
    && /default: \(\) => \(\{ \.\.\.GIFT_CARD_DEFAULT \}\)/.test(shapeSrc)
    && /default: \(\) => \(\{ \.\.\.HOLIDAY_DEFAULT \}\)/.test(shapeSrc));
  okTrue('storage and app use the shared default objects instead of literals',
    /GIFT_CARD_DEFAULT/.test(storageSrc) && /HOLIDAY_DEFAULT/.test(storageSrc)
    && /GIFT_CARD_DEFAULT/.test(appSrc) && !/const prev = state\.settings\[key\] \|\| \{ last4: '', since: '' \}/.test(appSrc));
}

if (fails.length) {
  console.error(`\ntest-shared-shapes: ${fails.length} failed, ${pass} passed\n`);
  for (const f of fails) console.error(`  ✗ ${f}\n`);
  process.exit(1);
}
console.log(`test-shared-shapes: ${pass} passed.`);
