#!/usr/bin/env node
/**
 * The three local-data losses from item 226, pinned:
 *
 *   · one quarantine copy meant a second bad save destroyed the only copy a
 *     person could have recovered - three slots now, and the recovery screen
 *     walks them newest first;
 *   · the Tesco caps dropped rows inside the validator, where nothing could
 *     say so - writers refuse at the door, and a merge that still crosses a
 *     cap raises a message with the exact count;
 *   · the 4,000-tombstone bound could let an old delete come back - it is
 *     12,000 now, and the merge itself never trims.
 *
 * storage.js is imported after a localStorage mock is installed, because the
 * quarantine path IS localStorage. app.js cannot be imported (it draws on
 * evaluation), so its cap is a source pin beside the behavioural checks.
 *
 * Run: node scripts/test-local-safety.mjs
 * Also a step in scripts/run-guards.mjs.
 */
import { readFileSync } from 'node:fs';

let pass = 0;
const fails = [];
function ok(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { pass++; return; }
  fails.push(`${name}\n      expected ${e}\n      actual   ${a}`);
}
const okTrue = (name, value) => ok(name, !!value, true);

// ---- a localStorage just real enough for the storage module ----------------
const map = new Map();
globalThis.localStorage = {
  getItem: k => (map.has(k) ? map.get(k) : null),
  setItem: (k, v) => { map.set(k, String(v)); },
  removeItem: k => { map.delete(k); },
  get length() { return map.size; },
};
globalThis.sessionStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };

const {
  loadState, validateState, takeTescoTrimNotice, unreadableBackups, unreadableBackup, STATE_KEY,
} = await import('../storage.js?local-safety=1');
const { mergeStates } = await import('../sync-merge.js');
const { DEVICE_KEYS } = await import('../device-keys.js');
const {
  getSyncSettings, getPrivacyPin, setPrivacyPin, getBiometricCredential,
} = await import('../settings.js');

// The key the app writes, IMPORTED - not typed here, where a rename in the app
// would leave this test seeding a key nothing reads and every assertion passing.
const KEY = STATE_KEY;

// ============================================================
// 1. Three quarantine slots, newest first
// ============================================================
{
  for (const bad of ['{bad one', '{bad two', '{bad three']) {
    map.set(KEY, bad);
    loadState();
  }
  const copies = unreadableBackups();
  ok('three unreadable saves keep three copies', copies.length, 3);
  ok('the newest is first', copies[0], '{bad three');
  ok('and the FIRST copy survives two later bad saves', copies[2], '{bad one');
  ok('the recovery screen is offered the newest', unreadableBackup(), '{bad three');

  map.set(KEY, '{bad four');
  loadState();
  const after = unreadableBackups();
  ok('a fourth keeps the count at three', after.length, 3);
  ok('and rotates the oldest out, not the newest', after[2], '{bad two');
  ok('the newest is still the latest save', after[0], '{bad four');
}

// ============================================================
// 2. A Tesco cap that was crossed says how many rows it could not keep
// ============================================================
{
  const many = (n, prefix) => Array.from({ length: n }, (_, i) => ({
    id: `${prefix}${i}`, date: '2026-10-12', hours: 7,
  }));
  const slips = Array.from({ length: 505 }, (_, i) => ({ id: `p${i}`, weekStart: '2026-10-12', paye: 1 }));
  const doc = validateState({
    schemaVersion: 2, entries: [], settings: {},
    tesco: { shifts: many(2005, 's'), payslips: slips },
  });
  ok('the tab keeps 2,000 shifts', doc.tesco.shifts.length, 2000);
  ok('and 500 payslip weeks', doc.tesco.payslips.length, 500);
  const notice = takeTescoTrimNotice();
  okTrue('the trim is announced', !!notice);
  okTrue('with the shift count', /5 shifts/.test(notice || ''));
  okTrue('with the payslip count', /5 payslip weeks/.test(notice || ''));
  okTrue('and the bound it hit', /2,000 shifts and 500 payslip weeks/.test(notice || ''));
  ok('the notice is one-shot', takeTescoTrimNotice(), null);

  const clean = validateState({
    schemaVersion: 2, entries: [], settings: {}, tesco: { shifts: many(3, 'c') },
  });
  ok('an ordinary document announces nothing', takeTescoTrimNotice(), null);
  ok('and keeps its rows', clean.tesco.shifts.length, 3);
}

// ============================================================
// 3. The writers refuse before the cap, rather than after it
// ============================================================
{
  const tescoSrc = readFileSync(new URL('../tesco.js', import.meta.url), 'utf8');
  okTrue('the importer refuses a file over the shift cap',
    /That file adds \$\{fresh\.length\} shift\$\{fresh\.length === 1 \? '' : 's'\}, and Tesco Pay keeps at most \$\{TESCO_MAX_SHIFTS\}/.test(tescoSrc));
  okTrue('and one over the payslip cap',
    /That file adds \$\{freshTax\.length\} payslip week/.test(tescoSrc));
  okTrue('both say nothing was imported',
    (tescoSrc.match(/Nothing was imported - delete some weeks first/g) || []).length >= 2);
  okTrue('a hand-added shift refuses too',
    /Nothing was added - delete some weeks first/.test(tescoSrc));
  okTrue('the caps come from storage, not a second literal',
    /import \{ uid, downloadText, TESCO_MAX_SHIFTS, TESCO_MAX_PAYSLIPS \} from '\.\/storage\.js';/.test(tescoSrc));
}

// ============================================================
// 4. The tombstone bound is raised, and the merge never trims
// ============================================================
{
  const appSrc = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
  okTrue('the entry-tombstone bound is 12,000', /const MAX_TOMBSTONES = 12_000;/.test(appSrc));
  okTrue('and when it is hit, the OLDEST go first',
    /capped\.splice\(0, capped\.length - MAX_TOMBSTONES\)/.test(appSrc));

  const doc = ids => ({
    schemaVersion: 2, entries: [], settings: { deletedEntryIds: ids }, tesco: {},
  });
  const left = Array.from({ length: 5000 }, (_, i) => `a${i}`);
  const right = Array.from({ length: 5000 }, (_, i) => `b${i}`);
  const merged = mergeStates(doc(left), doc(right));
  ok('a merge of 5,000 + 5,000 deletions keeps all 10,000',
    merged.settings.deletedEntryIds.length, 10000);
  const overlap = mergeStates(doc(['same', 'a1']), doc(['same', 'b1']));
  ok('and the same id on both sides is one tombstone',
    overlap.settings.deletedEntryIds.filter(id => id === 'same').length, 1);
}

// ============================================================
// 5. Settings merge per field; coins follow the same newest-edit rule
// ============================================================
{
  const doc = (settings, at) => ({ schemaVersion: 2, entries: [], settings, lastLocalChangeAt: at, tesco: {} });
  const local = doc({
    monthlyBudget: 900, currency: '€',
    settingUpdatedAt: { monthlyBudget: '2026-12-01T10:00:00.000Z' },
  }, '2026-12-01T10:00:00.000Z');
  const cloud = doc({
    monthlyBudget: 500, currency: '$',
    settingUpdatedAt: { currency: '2026-12-02T10:00:00.000Z' },
  }, '2026-12-02T10:00:00.000Z');
  const merged = mergeStates(local, cloud);
  ok('each settings field takes its own newest edit',
    [merged.settings.monthlyBudget, merged.settings.currency], [900, '$']);
  ok('and the stamps union', merged.settings.settingUpdatedAt.monthlyBudget, '2026-12-01T10:00:00.000Z');
  ok('a field with no stamp still follows the fresher document',
    mergeStates(doc({ monthlyBudget: 900, currency: '€' }, '2026-12-01T10:00:00.000Z'),
      doc({ monthlyBudget: 500, currency: '$' }, '2026-12-02T10:00:00.000Z')).settings.currency, '$');

  const coinsDown = mergeStates(
    doc({ coins: { '1': 3, '2': 1 }, settingUpdatedAt: { coins: '2026-12-01T10:00:00.000Z' } }, '2026-12-01T10:00:00.000Z'),
    doc({ coins: { '1': 5 }, settingUpdatedAt: { coins: '2026-12-02T10:00:00.000Z' } }, '2026-12-02T10:00:00.000Z')).settings.coins;
  ok('a newer coin edit wins even when the count goes down', coinsDown, { '1': 5 });
  const coinsCleared = mergeStates(
    doc({ coins: { '1': 0, '2': 0 }, settingUpdatedAt: { coins: '2026-12-03T10:00:00.000Z' } }, '2026-12-03T10:00:00.000Z'),
    doc({ coins: { '1': 5, '2': 2 }, settingUpdatedAt: { coins: '2026-12-02T10:00:00.000Z' } }, '2026-12-02T10:00:00.000Z')).settings.coins;
  ok('clearing the counts on one device wins over older counts on the other', coinsCleared, { '1': 0, '2': 0 });
  const coinsLegacy = mergeStates(
    doc({ coins: { '1': 3, '2': 1 } }, '2026-12-01T10:00:00.000Z'),
    doc({ coins: { '1': 5 } }, '2026-12-02T10:00:00.000Z')).settings.coins;
  ok('legacy documents with no coin stamp fall back to the fresher document', coinsLegacy, { '1': 5 });

  const appSrc = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
  okTrue('the app stamps per-field settings edits before each write',
    /function stampSettingChanges\(\)/.test(appSrc) && /times\[key\] = stamp;/.test(appSrc));
  okTrue('the sync screen states the rule in one line',
    /Settings merge field by field, and the newest edit wins\. Coin counts merge like any other setting\./.test(appSrc));
  okTrue('the import screen says an import only adds rows',
    /An import adds rows\. It never removes one\./.test(appSrc));
  const storageSrc = readFileSync(new URL('../storage.js', import.meta.url), 'utf8');
  okTrue('and validateState keeps the stamps it is given',
    /settingUpdatedAt: normalizeSettingTimes/.test(storageSrc));
}

// ============================================================
// 6. The three device keys have one owner, and stored values still load
// ============================================================
{
  ok('the three device keys keep their stored spellings', DEVICE_KEYS, {
    sync: 'cents:syncSettings', privacy: 'cents:privacySettings', bio: 'cents:biometric',
  });
  const hash = 'a'.repeat(64);
  map.set(DEVICE_KEYS.privacy, JSON.stringify({ hash, salt: 'salt-1', kdf: 'pbkdf2' }));
  map.set(DEVICE_KEYS.bio, JSON.stringify({ credentialId: 'cred-123' }));
  map.set(DEVICE_KEYS.sync, JSON.stringify({ enabled: true, endpoint: 'https://sync.example/x', password: ' pw ' }));

  const pin = getPrivacyPin();
  ok('a stored PIN credential still loads from the owned key',
    [pin.hash, pin.salt, pin.kdf], [hash, 'salt-1', 'pbkdf2']);
  ok('a stored biometric credential still loads from the owned key',
    getBiometricCredential(), { credentialId: 'cred-123' });
  const sync = getSyncSettings();
  ok('stored sync settings still load from the owned key',
    [sync.enabled, sync.endpoint, sync.password], [true, 'https://sync.example/x', 'pw']);

  const nextHash = 'b'.repeat(64);
  ok('a new PIN is written and verified under the owned key',
    setPrivacyPin(nextHash, 'salt-2', 'pbkdf2'), true);
  ok('and reads back from there', getPrivacyPin().hash, nextHash);
}

// ============================================================
// 7. One shape for methodHidden and one for a dangling updatedAt (item 316)
// ============================================================
{
  const oldDoc = validateState({
    schemaVersion: 2,
    entries: [{
      id: 'old-1', date: '2026-10-12', type: 'expense', category: 'misc', details: 'Old save',
      amount: 5, method: 'AG', note: '', createdAt: '2026-10-12T09:30:00.000Z',
      updatedAt: '2026-10-12T10:00:00.000Z',
    }],
    settings: { methodHidden: ['AG'] },
    tesco: {},
  });
  ok('an old methodHidden list loads as the one map shape', oldDoc.settings.methodHidden, { AG: true });
  ok('and its row still keeps the method it named', oldDoc.entries.map(e => e.method), ['AG']);
  ok('an entry with updatedAt and no history keeps its row', oldDoc.entries[0].id, 'old-1');
  ok('with the dangling updatedAt dropped', 'updatedAt' in oldDoc.entries[0], false);
  ok('and no invented history', 'mutationHistory' in oldDoc.entries[0], false);

  const canonical = validateState({ schemaVersion: 2, entries: [], settings: { methodHidden: { AIB: true, RS: false } }, tesco: {} });
  ok('the canonical map shape, including an explicit false, is preserved',
    canonical.settings.methodHidden, { AIB: true, RS: false });

  const oldHiddenMerge = mergeStates(
    { schemaVersion: 2, entries: [], settings: { methodHidden: ['AG'] }, lastLocalChangeAt: '2026-12-01T10:00:00.000Z', tesco: {} },
    { schemaVersion: 2, entries: [], settings: { methodHidden: { AG: false } }, lastLocalChangeAt: '2026-12-02T10:00:00.000Z', tesco: {} },
  );
  ok('an old methodHidden list merges into the map shape, and a newer false wins',
    oldHiddenMerge.settings.methodHidden, { AG: false });
  const oldHiddenKept = mergeStates(
    { schemaVersion: 2, entries: [], settings: { methodHidden: ['AG'] }, lastLocalChangeAt: '2026-12-02T10:00:00.000Z', tesco: {} },
    { schemaVersion: 2, entries: [], settings: {}, lastLocalChangeAt: '2026-12-01T10:00:00.000Z', tesco: {} },
  );
  ok('and an old hidden flag survives a merge with a device that never set one',
    oldHiddenKept.settings.methodHidden, { AG: true });
}

// ---- a merged document keeps entries in chronological order ------------------
// A restore or sync merge appends the other side's entries after the local
// ones; computeBalance()'s sparkline walks the array from the end assuming the
// newest dates are there, and read the points out of order (measured: Dec 20,
// Dec 10, Dec 15, Dec 5 after restoring a backup onto a seeded ledger).
{
  const local = { schemaVersion: 2, settings: {}, tesco: {}, entries: [
    { id: 'loc1', date: '2026-12-20', createdAt: '2026-12-20T09:00:00.000Z', type: 'expense', category: 'gro', details: 'Local', amount: 1, method: 'AIB', note: '' },
    { id: 'loc2', date: '2026-12-10', createdAt: '2026-12-10T09:00:00.000Z', type: 'expense', category: 'gro', details: 'Local', amount: 1, method: 'AIB', note: '' },
  ] };
  const cloud = { schemaVersion: 2, settings: {}, tesco: {}, entries: [
    { id: 'bak1', date: '2026-12-05', createdAt: '2026-12-05T09:00:00.000Z', type: 'expense', category: 'gro', details: 'Backup', amount: 1, method: 'AIB', note: '' },
    { id: 'bak2', date: '2026-12-15', createdAt: '2026-12-15T09:00:00.000Z', type: 'expense', category: 'gro', details: 'Backup', amount: 1, method: 'AIB', note: '' },
  ] };
  const mergedDates = mergeStates(local, cloud).entries.map(e => e.date);
  ok('a merge with an older backup puts entries in date order', mergedDates,
    ['2026-12-05', '2026-12-10', '2026-12-15', '2026-12-20']);
  const sameDay = mergeStates(
    { schemaVersion: 2, settings: {}, tesco: {}, entries: [{ id: 'b', date: '2026-12-01', createdAt: '2026-12-01T10:00:00.000Z', amount: 1 }] },
    { schemaVersion: 2, settings: {}, tesco: {}, entries: [{ id: 'a', date: '2026-12-01', createdAt: '2026-12-01T09:00:00.000Z', amount: 1 }] },
  ).entries.map(e => e.id);
  ok('and breaks a same-day tie by creation time', sameDay, ['a', 'b']);
}

if (fails.length) {
  console.error(`\ntest-local-safety: ${fails.length} failed, ${pass} passed\n`);
  for (const f of fails) console.error(`  ✗ ${f}\n`);
  process.exit(1);
}
console.log(`test-local-safety: ${pass} passed.`);
