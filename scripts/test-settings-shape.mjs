#!/usr/bin/env node
/**
 * The settings shape has one description (settings-shape.js), and every place
 * that edits it agrees with that description.
 *
 * A settings field used to exist in four separate lists: the defaults in
 * seed.js, the normalizer in storage.js, the incoming-copy validator in
 * netlify/functions/sync.mjs, and the names app.js reads and writes. Adding a
 * field to one of those alone left the others unaware of it - a field that
 * saved locally and vanished at the server, or one the cloud refused forever.
 *
 * Pinned here:
 *   · SEED_SETTINGS is exactly the schema's `seed` fields and their defaults;
 *   · validateState outputs every schema field, and no key outside it;
 *   · the sync endpoint has one check per schema field and no extra;
 *   · app.js (and the screen modules it reaches) only edit schema fields;
 *   · every schema field is touched by the app, not storage alone.
 *
 * Run: node scripts/test-settings-shape.mjs
 * Also a step in scripts/run-guards.mjs.
 */
import { readFileSync } from 'node:fs';

globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {}, get length() { return 0; } };
globalThis.sessionStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };

const {
  SETTINGS_FIELDS, SETTINGS_KEYS, LEGACY_SETTINGS_KEYS, settingDefault,
} = await import('../settings-shape.js');
const { SEED_SETTINGS } = await import('../seed.js');
const { validateState } = await import('../storage.js');
const { SETTING_CHECK_KEYS } = await import('../netlify/functions/sync.mjs');

let pass = 0;
const fails = [];
const ok = (label, actual, expected) => {
  const same = JSON.stringify(actual) === JSON.stringify(expected);
  same ? pass++ : fails.push(`${label} - got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
};
const okTrue = (label, condition, detail) => condition ? pass++ : fails.push(`${label}${detail ? ` - ${detail}` : ''}`);

const schema = [...SETTINGS_KEYS].sort();
const seedSchema = Object.entries(SETTINGS_FIELDS).filter(([, field]) => field.seed).map(([key]) => key);

// ============================================================
// 1. seed.js builds its defaults from the one schema
// ============================================================
{
  ok('SEED_SETTINGS lists exactly the schema fields marked seed', Object.keys(SEED_SETTINGS).sort(), [...seedSchema].sort());
  for (const key of seedSchema) {
    ok(`SEED_SETTINGS.${key} is the schema default`, SEED_SETTINGS[key], settingDefault(key));
  }
}

// ============================================================
// 2. storage.js outputs the schema's fields, and nothing else
// ============================================================
{
  const clean = validateState({ schemaVersion: 2, entries: [], settings: {}, tesco: {} });
  const expectedAbsentOptional = schema.filter(key => SETTINGS_FIELDS[key].optional);
  const expectedPresent = schema.filter(key => !SETTINGS_FIELDS[key].optional);
  ok('a fresh document gains every required field', Object.keys(clean.settings).sort(), expectedPresent);
  for (const key of expectedAbsentOptional) {
    ok(`a fresh document keeps optional ${key} absent`, key in clean.settings, false);
  }

  // Every field present in the incoming copy is normalized into the output
  // (none is silently dropped, and no key outside the schema appears).
  const sample = {
    monthlyBudget: 900, currency: '€', basePay: 14.44, managerPayPerHour: 5.5, managerPayDefault: true, tescoVoucherLimit: 12.5, tescoVouchers: 15,
    tescoVoucherCounts: { '15': 3, '25': 5, custom: 1.5 },
    cashBase: 42.5, coinsManual: false, categoryBudgets: { gro: 240 }, funIncomeRates: [{ from: '2026-01-01', pct: 3 }],
    customCategories: [{ id: 'fixcat', label: 'Fixture category' }],
    customMethods: [{ id: 'fxm', label: 'Fixture method' }],
    methodHidden: { AG: true }, recurring: [],
    coins: { '1': 2 }, tescoGiftCard: { last4: '1234', since: '2026-01-01' },
    lidlGiftCard: { last4: '', since: '' }, tescoRates: { normal: 14.44 }, tescoWeekNos: { '2026-10-05': 41 },
    tescoHoliday: { anchorDate: '2026-01-01', anchorHours: 10, taken: 2 },
    tescoRepeats: [{ id: 'rr1', weekdays: [1, 3], start: '08:00', end: '16:00', note: '', manager: true, from: '2026-12-21', until: '2027-01-31', createdAt: '2026-12-20T00:00:00.000Z' }],
    tescoPayLedger: { '2026-10-07': { id: 'x', amount: 312.4, by: 'fill' } },
    settingUpdatedAt: { monthlyBudget: '2026-12-01T10:00:00.000Z' },
    deletedEntryIds: ['gone-1'], onboarded: true,
  };
  const full = validateState({ schemaVersion: 2, entries: [], settings: sample, tesco: {} });
  ok('every schema field survives validation', Object.keys(full.settings).sort(), schema);
  const outside = Object.keys(full.settings).filter(key => !SETTINGS_KEYS.includes(key));
  ok('validation invents no settings key outside the schema', outside, []);
}

// ============================================================
// 3. sync.mjs validates every schema field, and only those
// ============================================================
{
  ok('the sync endpoint has one check per schema field', [...SETTING_CHECK_KEYS].sort(), schema);
}

// ============================================================
// 4. app.js edits only fields the schema describes
// ============================================================
{
  const appSources = ['app.js', 'tesco.js', 'insights.js', 'screen-balances.js', 'screen-add.js', 'screen-history.js', 'screen-dashboard.js']
    .map(file => ({ file, src: readFileSync(new URL(`../${file}`, import.meta.url), 'utf8') }));
  const known = new Set([...SETTINGS_KEYS, ...LEGACY_SETTINGS_KEYS]);
  const unknown = [];
  for (const { file, src } of appSources) {
    for (const match of src.matchAll(/\bsettings(?:\?)?\.([A-Za-z_$][\w$]*)/g)) {
      const key = match[1];
      if (key === 'js' || key === 'mjs') continue; // a prose mention of settings.js
      if (!known.has(key)) unknown.push(`${file}: settings.${key}`);
    }
  }
  ok('the app touches no settings field outside the schema', [...new Set(unknown)], []);

  // A field only storage and the server know about is a field no screen can
  // edit or show - the shape and the app would have drifted apart.
  const untouched = schema.filter(key => !appSources.some(({ src }) => new RegExp(`\\b${key}\\b`).test(src)));
  ok('every schema field is touched by the app or a screen module', untouched, []);
}

if (fails.length) {
  console.error(`\ntest-settings-shape: ${fails.length} failed, ${pass} passed\n`);
  for (const f of fails) console.error(`  ✗ ${f}\n`);
  process.exit(1);
}
console.log(`test-settings-shape: ${pass} passed.`);
