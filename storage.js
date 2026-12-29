/* ============================================================
   Storage layer - localStorage CRUD + JSON export/import
   Strict validation: NaN amounts and empty dates are filtered.
   UUID fallback for older browsers / file:// previews.

   One device has one ledger. These keys are fixed: the old profile
   namespace is migrated once, below, and never read afterwards.
   ============================================================ */
import { SEED_SETTINGS, RECURRING_FREQUENCIES, VOUCHER_LIMIT_DEFAULT, VOUCHER_LIMIT_MIN, VOUCHER_LIMIT_MAX, MANAGER_PAY_MAX, CATEGORIES, METHODS, ENTRY_TYPES, FINANCIAL_ENTRY_TYPES } from './seed.js';
// The one settings-shape description: which fields exist and their defaults.
import { SETTINGS_FIELDS, SETTINGS_KEYS, settingDefault, GIFT_CARD_DEFAULT, HOLIDAY_DEFAULT } from './settings-shape.js';
import { TESCO_TIME_RE, TESCO_MAX_SHIFTS, TESCO_MAX_PAYSLIPS, TESCO_MAX_TOMBSTONES, MAX_SHIFT_HOURS, TESCO_RATE_BOUNDS } from './tesco-shape.js';
export { TESCO_MAX_SHIFTS, TESCO_MAX_PAYSLIPS } from './tesco-shape.js';
// The money rules live in money.js so the sync endpoint shares them; they are
// re-exported below because the screens import the ceiling from this module.
import { MAX_ENTRY_AMOUNT, roundMoney } from './money.js';
import { getPrivacyPin, setPrivacyPin } from './settings.js';
// The three keys that belong to this device alone. settings.js reads the same
// list, so the two files can never disagree about where a credential lives.
import { DEVICE_KEYS } from './device-keys.js';
// The one CSV field rule in the app. tesco.js writes and reads the workbook
// with the same one, so a note that is guarded here is guarded there too.
import { csvDocument, csvRows, csvDate, csvUnquote, isRealDate, CSV_BOM } from './csv.js';
// The dated base-pay list has one normalizer (tesco-pay.js); reusing it here
// keeps a saved list and a loaded list in the same shape. tesco-pay.js imports
// only csv.js, so this adds no cycle and no new boot module.
import { normalizeBasePayRates, BASE_PAY_EPOCH } from './tesco-pay.js';

export const PROFILE_KEYS = Object.freeze({
  state: 'expense-tracker:v1',
  quarantine: 'expense-tracker:unreadable',
  privacy: DEVICE_KEYS.privacy,
  bio: DEVICE_KEYS.bio,
  sync: DEVICE_KEYS.sync,
  undo: 'cents-undo-journal',
  alerts: 'cents-dismissed-alerts',
  notifs: 'cents:notifs',
});

/** The device key the ledger document lives under. Exported so the guards and
 *  the browser leg seed and read the REAL key instead of typing it by hand -
 *  a test that spells it itself keeps passing after a rename the app did. */
export const STATE_KEY = PROFILE_KEYS.state;
// The document schema version written by defaultState() and validateState().
export const SCHEMA_VERSION = 2;
// Where an UNREADABLE stored document is parked instead of being lost. Three
// slots, newest first: a second bad save must not destroy the copy a person
// would have recovered, and the recovery screen tries them in order.
const QUARANTINE_KEYS = Object.freeze([
  PROFILE_KEYS.quarantine,
  `${PROFILE_KEYS.quarantine}:2`,
  `${PROFILE_KEYS.quarantine}:3`,
]);
// A one-shot message the UI shows after boot (see takeStorageNotice).
let storageNotice = null;
// A one-shot message about a saved voucher threshold the validator had to
// change. Beside storageNotice and shown the same way: a number the user set
// and the app replaced has to be said out loud (see normalizeVoucherLimit).
let voucherLimitNotice = null;
// A one-shot message about Tesco rows the validator could not keep. Separate
// from storageNotice because it can happen on a cloud merge, long after boot.
let tescoTrimNotice = null;

/**
 * Move the owner profile's device-local keys into the single-ledger keys.
 * Profiles were never synced as a registry, so this runs once on every device
 * that still has one. Personal is the profile kept; a copy that cannot be
 * written is left in place rather than dropped, and the registry is only
 * removed once every key has moved.
 */
export function migrateProfileStorage() {
  if (typeof localStorage === 'undefined') return;
  try {
    let failed = false;
    for (const [base, destination] of Object.entries(PROFILE_KEYS)) {
      const source = `cents:p/personal/${base}`;
      let raw = null;
      try { raw = localStorage.getItem(source); } catch { failed = true; }
      if (raw == null) continue;
      try {
        // Never overwrite a destination that already has bytes: a previous
        // migration may have written it and failed to remove the source, and
        // copying the stale profile over entries added since would lose them.
        if (localStorage.getItem(destination) != null) {
          localStorage.removeItem(source);
          continue;
        }
        localStorage.setItem(destination, raw);
        if (localStorage.getItem(destination) === raw) localStorage.removeItem(source);
      } catch { failed = true; }
    }
    if (!failed) {
      localStorage.removeItem('cents:profiles');
      try { sessionStorage.removeItem('cents:activeProfile'); } catch { /* session unavailable */ }
    }
  } catch { /* storage unavailable: leave the profile keys for a later boot */ }
}

migrateProfileStorage();

/** Consume the pending storage notice, if any. */
export function takeStorageNotice() {
  const notice = storageNotice;
  storageNotice = null;
  return notice;
}

/** The one-shot voucher-threshold message, cleared by the caller that shows it. */
export function takeVoucherLimitNotice() {
  const notice = voucherLimitNotice;
  voucherLimitNotice = null;
  return notice;
}

/** Park an unreadable document's exact bytes, keeping the two previous copies.
 *  Slot 1 is the newest; older copies move down. Returns false when storage
 *  refused the write (the caller still starts blank, but says so differently). */
export function parkUnreadable(raw) {
  try {
    for (let i = QUARANTINE_KEYS.length - 1; i > 0; i -= 1) {
      const older = localStorage.getItem(QUARANTINE_KEYS[i - 1]);
      if (older == null) localStorage.removeItem(QUARANTINE_KEYS[i]);
      else localStorage.setItem(QUARANTINE_KEYS[i], older);
    }
    localStorage.setItem(QUARANTINE_KEYS[0], raw);
    return true;
  } catch { return false; }
}

/** The newest raw bytes of a document that could not be parsed. */
export function unreadableBackup() {
  try { return localStorage.getItem(QUARANTINE_KEYS[0]); } catch { return null; }
}

/** Every kept unreadable copy, newest first. The recovery screen walks these so
 *  a later bad save cannot hide an earlier copy that still opens. */
export function unreadableBackups() {
  const out = [];
  try {
    for (const key of QUARANTINE_KEYS) {
      const raw = localStorage.getItem(key);
      if (raw != null) out.push(raw);
    }
  } catch { /* storage unavailable: nothing to offer */ }
  return out;
}

/** The one-shot Tesco-cap message, cleared by the caller that shows it. */
export function takeTescoTrimNotice() {
  const notice = tescoTrimNotice;
  tescoTrimNotice = null;
  return notice;
}

export const uid = () =>
  (globalThis.crypto?.randomUUID?.())
    ? crypto.randomUUID()
    : Date.now().toString(36) + '-' + Math.random().toString(16).slice(2);

// FNV-1a 32-bit hash for document integrity. Not cryptographic - just detects
// accidental corruption (truncated write, bit flip, storage error).
function docChecksum(state) {
  const s = JSON.stringify(state, (k, v) => (k === '_checksum' ? undefined : v));
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = (h + (h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24)) | 0;
  }
  return h >>> 0;
}

const BASE_CATEGORIES = CATEGORIES.map(category => category.id);
const CATEGORIES_OK = new Set(BASE_CATEGORIES);
// Built-in payment methods. They are structural: the Balances screen keys a
// row, a checkpoint series and the account math to 'AIB'/'Revolut'/'RS', the
// gift-card totals to 'TG'/'LG'/'AG', and the budget filters to 'RS'. 'Cash'
// and 'FunIncome' are classification-only methods with no bank-balance row.
// None of them can be REMOVED - but a user who does not use one can hide it from the
// pickers (settings.methodHidden), and it keeps validating and keeps naming the
// history that used it. See updateAllowedMethods().
const BASE_METHODS = METHODS.map(method => method.id);
const METHODS_OK   = new Set(BASE_METHODS);
const TYPES_OK      = new Set(ENTRY_TYPES);
// Recurring transfers need two linked legs and are not represented by the
// recurring editor. Keeping only single-leg recurring financial entries avoids
// creating orphaned transfer records.
const FINANCIAL_TYPES = new Set(FINANCIAL_ENTRY_TYPES);
// Keep enough immutable versions to cover long-lived reconciliation history
// without allowing an accidental edit loop to grow local state forever.
const MAX_MUTATION_HISTORY = 1000;

/** Let validateEntry accept custom-category ids that the user added at runtime. */
export function updateAllowedCategories(ids) {
  CATEGORIES_OK.clear();
  for (const id of BASE_CATEGORIES) CATEGORIES_OK.add(id);
  for (const id of Array.isArray(ids) ? ids : []) {
    if (typeof id === 'string' && id) CATEGORIES_OK.add(id);
  }
}

/** Let validateEntry accept custom-method ids the user added at runtime, and -
 *  this is the load-bearing half - keep accepting the ones they removed from
 *  the pickers. validateEntry DROPS an entry whose method is unknown, so a
 *  removal that took the id out of here would delete that entry's whole history
 *  on the next load. Removing a method is a tombstone (settings.methodHidden),
 *  never a removal from this set. */
export function updateAllowedMethods(ids) {
  METHODS_OK.clear();
  for (const id of BASE_METHODS) METHODS_OK.add(id);
  for (const id of Array.isArray(ids) ? ids : []) {
    if (typeof id === 'string' && id) METHODS_OK.add(id);
  }
}

// MAX_ENTRY_AMOUNT is defined in money.js (with the rounding rule it belongs
// with) and re-exported here, because every screen and guard that needs the
// ceiling already imports it from this module.
export { MAX_ENTRY_AMOUNT } from './money.js';

/** A money figure in whole cents, for comparisons. A sum of cent amounts is a
 *  float (0.1 + 0.2 is 0.30000000000000004), so `spent === budget` is a coin
 *  flip at exactly the limit; comparing the cent integers is exact. */
export function cents(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

function validateEntry(e) {
  if (!e || typeof e !== 'object') return null;
  const amt = Number(e.amount);
  if (!Number.isFinite(amt) || amt < 0 || amt > MAX_ENTRY_AMOUNT) return null;
  if (typeof e.date !== 'string' || !isRealDate(e.date)) return null;
  if (!TYPES_OK.has(e.type)) return null;
  if (!CATEGORIES_OK.has(e.category)) return null;
  if (e.type === 'note' && amt !== 0) return null;
  // Never silently round imported money: locally stored financial amounts are
  // normalized to cents, so values with extra precision are malformed input.
  if (roundMoney(amt) !== amt) return null;
  // method: must match the configured list (forward-compat kept by editing seed.js)
  if (!METHODS_OK.has(e.method)) return null;
  // Base fields + pass through any extra keys (e.g. transferId) so
  // cloud sync and import don't silently strip metadata added by newer clients.
  const id = typeof e.id === 'string' && e.id ? e.id : uid();
  const details = typeof e.details === 'string' ? e.details : '';
  const note = typeof e.note === 'string' ? e.note : '';
  if (id.length > 200 || details.length > 5000 || note.length > 10000) return null;
  // The physical card a gift-card movement belongs to, as the four digits on
  // its face. Optional: older rows and quick entries have none, and the
  // balance screen falls back to the active card (giftCardOf in app.js). It is
  // a string, not a number - a leading zero is part of the tail - and only a
  // gift-card method may carry one.
  const giftCard = ['TG', 'LG', 'AG'].includes(e.method) && typeof e.giftCard === 'string'
    && /^\d{4}$/.test(e.giftCard.trim()) ? e.giftCard.trim() : '';
  const base = {
    id,
    date: e.date,
    type: e.type,
    category: e.category,
    details,
    amount: +amt.toFixed(2),
    method: e.method,
    note,
    ...(giftCard ? { giftCard } : {}),
  };
  if (typeof e.createdAt === 'string' && e.createdAt.length <= 100
    && Number.isFinite(Date.parse(e.createdAt)) && Date.parse(e.createdAt) <= Date.now()) {
    base.createdAt = new Date(e.createdAt).toISOString();
  } else {
    // Legacy entries had no timestamp. Use the start of their date as a stable
    // ordering marker, so checkpoint logic treats them consistently as entries
    // that existed before any same-day reconciliation rather than silently
    // treating each load differently.
    base.createdAt = `${e.date}T00:00:00.000Z`;
  }
  const updatedAt = normalizeTimestamp(e.updatedAt);
  const createdTime = Date.parse(base.createdAt);
  const updatedTime = updatedAt ? Date.parse(updatedAt) : NaN;
  // Mutation timestamps are only meaningful when they are bounded, no earlier
  // than creation, and not from the future. Ignore malformed imported values
  // rather than allowing them to move reconciled balances unexpectedly.
  if (updatedAt && Number.isFinite(createdTime) && Number.isFinite(updatedTime)
    && updatedTime >= createdTime && updatedTime <= Date.now()) {
    base.updatedAt = updatedAt;
  }
  if (e.type === 'note' && typeof e.audioData === 'string'
    && /^data:audio\/[a-z0-9.+-]+;base64,[a-z0-9+/=]+$/i.test(e.audioData)
    && e.audioData.length <= 2_000_000) {
    base.audioData = e.audioData;
    if (typeof e.audioType === 'string' && /^audio\/[a-z0-9.+-]+$/i.test(e.audioType)) base.audioType = e.audioType;
  }
  const history = Array.isArray(e.mutationHistory) ? e.mutationHistory : [];
  let historyValid = history.length <= MAX_MUTATION_HISTORY;
  let previousMutationTime = 0;
  const normalizedHistory = historyValid ? history.map(point => {
    const at = normalizeTimestamp(point?.at);
    const createdAt = normalizeTimestamp(point?.createdAt);
    const amount = Number(point?.amount);
    const date = typeof point?.date === 'string' && isRealDate(point.date) ? point.date : null;
    const type = TYPES_OK.has(point?.type) ? point.type : null;
    const category = CATEGORIES_OK.has(point?.category) ? point.category : null;
    const method = METHODS_OK.has(point?.method) ? point.method : null;
    const mutationTime = at ? Date.parse(at) : NaN;
    const pointCreatedTime = createdAt ? Date.parse(createdAt) : NaN;
    const valid = !!point && typeof point === 'object' && !Array.isArray(point)
      && !!at && !!createdAt && !!date && !!type && !!category && !!method
      && Number.isFinite(amount) && Number.isFinite(pointCreatedTime) && Number.isFinite(mutationTime)
      && pointCreatedTime === createdTime
      && pointCreatedTime <= mutationTime
      && mutationTime <= Date.now()
      && mutationTime > previousMutationTime
      && !(type === 'note' && amount !== 0)
      && amount >= 0 && amount <= MAX_ENTRY_AMOUNT
      && roundMoney(amount) === amount;
    if (!valid) historyValid = false;
    previousMutationTime = mutationTime;
    return valid ? { at, createdAt, date, type, category, amount, method } : null;
  }).filter(Boolean) : [];
  // An invalid history point maps to null above; it must never reach the
  // array. Reading .at off a trailing null would throw, and loadState's catch
  // would then reset the ENTIRE stored state to defaults - one malformed
  // point (import, older client, sync merge) silently wiping the user's data.
  const latestHistoryTime = normalizedHistory.length
    ? Date.parse(normalizedHistory[normalizedHistory.length - 1].at)
    : NaN;
  const currentUpdatedTime = base.updatedAt ? Date.parse(base.updatedAt) : NaN;
  const historyMatchesCurrent = historyValid && normalizedHistory.length > 0
    && Number.isFinite(currentUpdatedTime) && currentUpdatedTime === latestHistoryTime
    && currentUpdatedTime >= createdTime;
  if (historyMatchesCurrent) {
    base.mutationHistory = normalizedHistory;
  } else {
    // A missing, partial, unordered, or detached history is unsafe: keeping
    // updatedAt without its corresponding previous versions could apply a
    // balance delta with no historical value to subtract. Keep the current
    // entry, but discard all unusable mutation metadata.
    delete base.updatedAt;
  }
  // Preserve transfer metadata if present
  if (typeof e.transferId === 'string' && e.transferId.length <= 200) base.transferId = e.transferId;
  if (typeof e.budgetExcluded === 'boolean') base.budgetExcluded = e.budgetExcluded;
  // Marks the two legs of a Fun income move to Revolut Savings (app.js funIncome).
  if (e.funIncome === true) base.funIncome = true;
  // Split-payment group marker - several single-method legs rendered as one row.
  if (typeof e.splitId === 'string' && e.splitId.length <= 200) base.splitId = e.splitId;
  return base;
}

export { BALANCE_METHOD_IDS } from './seed.js';

function normalizeTimestamp(value) {
  if (typeof value !== 'string' || value.length > 100) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

function normalizePastTimestamp(value) {
  const normalized = normalizeTimestamp(value);
  return normalized && Date.parse(normalized) <= Date.now() ? normalized : null;
}

function normalizeCustomCategories(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set(BASE_CATEGORIES);
  return raw.reduce((out, category) => {
    if (!category || typeof category !== 'object') return out;
    const id = typeof category.id === 'string' ? category.id.trim() : '';
    const label = typeof category.label === 'string' ? category.label.trim() : '';
    if (!id || !label || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/i.test(id) || seen.has(id)) return out;
    seen.add(id);
    out.push({ id, label: label.slice(0, 80) });
    return out;
  }, []);
}

/** User-added payment methods. Mirrors normalizeCustomCategories: an id that
 *  cannot collide with a built-in (compared case-insensitively, because the
 *  built-ins are mixed-case and the add flow slugs to lowercase) and a label
 *  carried as typed. */
function normalizeCustomMethods(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set(BASE_METHODS.map(id => id.toLowerCase()));
  return raw.reduce((out, method) => {
    if (!method || typeof method !== 'object') return out;
    const id = typeof method.id === 'string' ? method.id.trim() : '';
    const label = typeof method.label === 'string' ? method.label.trim() : '';
    if (!id || !label || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/i.test(id)) return out;
    if (seen.has(id.toLowerCase())) return out;
    seen.add(id.toLowerCase());
    out.push({ id, label: label.slice(0, 80) });
    return out;
  }, []);
}

/** `{ [methodId]: true|false }` - whether each method is out of the pickers.
 *  A flag rather than a removal, for the two reasons in updateAllowedMethods()
 *  and sync-merge.js: an entry that already used the method has to keep
 *  validating, and a method deleted from customMethods alone would resurrect
 *  from the cloud copy, which unions that list by id.
 *
 *  `false` is a VALUE, not an absent key, and that is load-bearing. The merge is
 *  a per-key last-write-wins spread, and a spread can add or overwrite a key but
 *  never delete one - so "shown again" written as a deletion could never beat the
 *  other device's `true`, and a Restore would be re-asserted by every sync for as
 *  long as a second device held the flag. Written as an explicit false, the
 *  fresher side simply overwrites it, in both directions. It also means a stale
 *  false key is harmless (false is the default state), where a stale true one
 *  would hide a method the user brought back. Keys outside the allowed set are
 *  junk and are dropped. */
function normalizeMethodHidden(raw, knownIds) {
  if (!raw || typeof raw !== 'object') return {};
  const out = {};
  // One canonical shape now: `{ [methodId]: true|false }`. Older saves stored a
  // plain list of hidden ids (`['AG']`); it loads as hidden flags here instead of
  // being dropped (which silently showed the method again).
  if (Array.isArray(raw)) {
    for (const id of raw) {
      if (typeof id === 'string' && knownIds.has(id)) out[id] = true;
    }
    return out;
  }
  for (const [id, value] of Object.entries(raw)) {
    if (typeof value !== 'boolean' || !knownIds.has(id)) continue;
    out[id] = value;
  }
  return out;
}

/** What the ledger has already been told about Tesco pay, per pay date:
 *  `{ [payDate]: { id, amount } }` - the line this app wrote for that pay date
 *  and the figure it wrote it at. The rule that reads it is
 *  tescoPayLedgerWrites in tesco-pay.js.
 *
 *  A date listed here is never written again, and that is what makes DELETING
 *  the line stick: without the record, the next recording of that week would
 *  write the entry back and the money would keep returning. It also carries the
 *  id, so a line the user has since edited by hand is recognisable as theirs.
 *
 *  `by: 'fill'` is carried through for a line the USER filled rather than one
 *  the recorder wrote (the three Fill paths in app.js). It is the only value
 *  that means anything: an absent tag reads as the recorder's own, which is
 *  what every mark written before the tag existed already is, so a document
 *  from an older app is not reclassified by the load.
 *
 *  Anything malformed is dropped rather than repaired. An unreadable record
 *  would let a deleted line come back, and a wrong amount would let the app
 *  follow a figure it never wrote. */
function normalizeTescoPayLedger(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [date, value] of Object.entries(raw)) {
    if (!isRealDate(date)) continue;
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const id = typeof value.id === 'string' && value.id && value.id.length <= 200 ? value.id : null;
    const amount = Number(value.amount);
    if (!id) continue;
    if (!Number.isFinite(amount) || amount <= 0 || amount > MAX_ENTRY_AMOUNT) continue;
    if (roundMoney(amount) !== amount) continue;
    out[date] = value.by === 'fill' ? { id, amount, by: 'fill' } : { id, amount };
  }
  // Bounded like the pay tables it shadows, oldest dates first: a date this old
  // is one Tesco Pay still holds a week for, so the record would never be read.
  const dates = Object.keys(out).sort();
  if (dates.length > TESCO_PAY_LEDGER_MAX) {
    for (const date of dates.slice(0, dates.length - TESCO_PAY_LEDGER_MAX)) delete out[date];
  }
  return out;
}

function normalizeTransferGroups(entries) {
  const groups = new Map();
  for (const entry of entries) {
    if (!entry.transferId) continue;
    if (!groups.has(entry.transferId)) groups.set(entry.transferId, []);
    groups.get(entry.transferId).push(entry);
  }
  const validTransferIds = new Set();
  for (const [transferId, group] of groups) {
    const debit = group.find(entry => entry.type === 'expense');
    const credit = group.find(entry => entry.type === 'credit');
    if (group.length === 2 && debit && credit
      && debit.amount === credit.amount
      && debit.date === credit.date
      && debit.method !== credit.method) {
      validTransferIds.add(transferId);
    }
  }
  return entries.map(entry => {
    if (entry.transferId && validTransferIds.has(entry.transferId)) return entry;
    // Preserve malformed imported legs as ordinary visible transactions rather
    // than letting an orphaned/standalone transfer silently evade spending
    // totals or distort balance semantics.
    const { transferId, ...ordinary } = entry;
    return entry.type === 'transfer' ? { ...ordinary, type: 'expense' } : ordinary;
  });
}

/** Fun income rate steps: one per date, sorted, each pct 0-100 to 2dp. */
function normalizeFunIncomeRates(raw) {
  if (!Array.isArray(raw)) return [];
  const byDate = new Map();
  for (const step of raw) {
    if (!step || typeof step !== 'object') continue;
    const pct = Number(step.pct);
    if (!isRealDate(step.from) || !Number.isFinite(pct) || pct < 0 || pct > 100) continue;
    byDate.set(step.from, roundMoney(pct));
  }
  return [...byDate].map(([from, pct]) => ({ from, pct })).sort((a, b) => a.from.localeCompare(b.from));
}

function normalizeRecurring(raw, customCategoryIds) {
  if (!Array.isArray(raw)) return [];
  const allowedCategories = new Set([...BASE_CATEGORIES, ...customCategoryIds]);
  // Collapse content-identical entries: the recurring editor gives every
  // save a fresh id, so the same charge created twice (double-tap, or on two
  // synced devices) would otherwise survive as permanent duplicates. Two
  // entries are "the same charge" when every editor field matches.
  const seen = new Set();
  return raw.reduce((out, item) => {
    if (!item || typeof item !== 'object') return out;
    const amount = Number(item.amount);
    const day = Number(item.dayOfMonth);
    if (typeof item.id !== 'string' || !item.id || !FINANCIAL_TYPES.has(item.type)
      || !METHODS_OK.has(item.method) || !allowedCategories.has(item.category)
      || !isRealDate(item.nextDate) || !Number.isFinite(amount) || amount <= 0 || amount > MAX_ENTRY_AMOUNT
      || !RECURRING_FREQUENCIES.includes(item.frequency)) return out;
    const details = typeof item.details === 'string' ? item.details.trim().slice(0, 240) : '';
    const fingerprint = [item.type, details.toLowerCase(), +amount.toFixed(2), item.method, item.category, item.frequency, Number.isInteger(day) ? Math.min(31, Math.max(1, day)) : 1].join('|');
    if (seen.has(fingerprint)) return out;
    seen.add(fingerprint);
    out.push({
      id: item.id,
      type: item.type,
      details,
      amount: +amount.toFixed(2),
      method: item.method,
      category: item.category,
      frequency: item.frequency,
      dayOfMonth: Number.isInteger(day) ? Math.min(31, Math.max(1, day)) : 1,
      nextDate: item.nextDate,
      note: typeof item.note === 'string' ? item.note.slice(0, 500) : '',
    });
    return out;
  }, []);
}

/** Per-field settings edit stamps for the cloud merge: ISO strings only, a
 *  map of setting name to the moment this device last changed it. */
function normalizeSettingTimes(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof key !== 'string' || !key || key.length > 60) continue;
    if (typeof value !== 'string' || value.length > 40) continue;
    const at = Date.parse(value);
    if (!Number.isFinite(at)) continue;
    out[key] = new Date(at).toISOString();
  }
  return out;
}

export const COINS = Object.freeze([
  Object.freeze({ val: 5,    label: '€5' }),
  Object.freeze({ val: 2,    label: '€2' }),
  Object.freeze({ val: 1,    label: '€1' }),
  Object.freeze({ val: 0.50, label: '50c' }),
  Object.freeze({ val: 0.20, label: '20c' }),
  Object.freeze({ val: 0.10, label: '10c' }),
  Object.freeze({ val: 0.05, label: '5c' }),
]);
const CLIENT_COIN_KEYS = new Set(COINS.map(c => String(c.val)));

function normalizeCoins(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  return Object.fromEntries(Object.entries(raw)
    .filter(([key, value]) => CLIENT_COIN_KEYS.has(key) && Number.isInteger(Number(value)) && Number(value) >= 0 && Number(value) <= MAX_ENTRY_AMOUNT)
    .map(([key, value]) => [key, Number(value)]));
}

/** The cash ledger's anchor figure. Finite, bounded, at cent precision; a bad
 *  value falls back to the seed instead of poisoning the cash balance. */
function normalizeCashBase(raw) {
  if (raw == null || raw === '') return SEED_SETTINGS.cashBase;
  const n = Number(raw);
  if (!Number.isFinite(n) || Math.abs(n) > MAX_ENTRY_AMOUNT) return SEED_SETTINGS.cashBase;
  return roundMoney(n);
}

/** Whether the coin counter is still operator-maintained (see app.js). */
function normalizeCoinsManual(raw) {
  return typeof raw === 'boolean' ? raw : SEED_SETTINGS.coinsManual;
}

/** Entry-deletion tombstones: unique non-empty string ids. Absent stays absent
 *  so an untouched document gains no key; a malformed list becomes empty. */
function normalizeDeletedEntryIds(raw) {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const id of raw) {
    if (typeof id !== 'string' || !id || id.length > 200 || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/** The vouchers alert threshold: a euro figure within the bounds the screen
 *  offers, 2dp at most.
 *
 *  A value outside those bounds used to be replaced by the seed with nothing
 *  said, so a threshold that a bad merge (or a build with a wider range) had
 *  left at 0.5 or 5000 came back as 7.50 in silence - and this is the one
 *  setting the dashboard compares a euro figure against on every paint. It is
 *  CLAMPED now, to the nearest bound it can have, and the change is announced
 *  once through takeVoucherLimitNotice rather than applied quietly. A value
 *  that is not a number at all falls back to the seed and says so; absent is
 *  the supported "never set" shape and says nothing. Never throws, never
 *  leaves the app without a figure. */
function normalizeVoucherLimit(raw) {
  if (raw == null || raw === '') return VOUCHER_LIMIT_DEFAULT;
  const n = Number(raw);
  if (!Number.isFinite(n)) {
    voucherLimitNotice = `The saved voucher alert limit could not be read, so it is back to ${VOUCHER_LIMIT_DEFAULT}.`;
    return VOUCHER_LIMIT_DEFAULT;
  }
  const clamped = Math.min(VOUCHER_LIMIT_MAX, Math.max(VOUCHER_LIMIT_MIN, roundMoney(n)));
  if (clamped !== n) {
    voucherLimitNotice = `The saved voucher alert limit was ${n}, and the limit must be between ${VOUCHER_LIMIT_MIN} and ${VOUCHER_LIMIT_MAX} euros, so it is now ${clamped}.`;
  }
  return clamped;
}

/** The dated base pay list: real dates, usable rates, one entry per date,
 *  oldest first. A document from before dated base pay carries one scalar
 *  (settings.basePay, e.g. 14.44); it becomes the opening entry so every old
 *  shift is still priced and the Settings field shows the same figure. */
function normalizeBasePayRatesSetting(raw, basePayRaw) {
  let list = normalizeBasePayRates(raw);
  const scalar = Number(basePayRaw);
  if (!list.length && Number.isFinite(scalar) && scalar > 0 && scalar <= MAX_ENTRY_AMOUNT) {
    list = [{ from: BASE_PAY_EPOCH, rate: roundMoney(scalar) }];
  }
  return list;
}

/** Tesco paper vouchers: the euro amount on hand, 0..1M with 2dp. */
function normalizeVoucherAmount(raw) {
  const n = roundMoney(Number(raw));
  return Number.isFinite(n) && n >= 0 && n <= MAX_ENTRY_AMOUNT ? n : 0;
}

/** The 15c/25c stamp counts and the custom euro amount behind the voucher
 *  total. Unknown keys are dropped; a count is a whole number in range and the
 *  custom amount is 0..1M with 2dp. */
function normalizeVoucherCounts(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const out = {};
  for (const key of ['15', '25']) {
    const n = Number(src[key]);
    if (Number.isInteger(n) && n >= 0 && n <= MAX_ENTRY_AMOUNT) out[key] = n;
  }
  const custom = Number(src.custom);
  if (Number.isFinite(custom) && custom >= 0 && custom <= MAX_ENTRY_AMOUNT) {
    out.custom = roundMoney(custom);
  }
  return out;
}

/** An active gift card (Tesco or Lidl): the four digits on its face and the
 *  day it took over. Both are strings, both are optional - an empty `last4`
 *  means no card has been set, and an unrecognised value is dropped rather
 *  than displayed. The digits are a label on entries, never a key in the
 *  ledger, so changing the card cannot re-label history. */
function normalizeGiftCard(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const digits = typeof src.last4 === 'string' ? src.last4.trim() : '';
  return {
    last4: /^\d{4}$/.test(digits) ? digits : GIFT_CARD_DEFAULT.last4,
    since: isRealDate(src.since) ? src.since : GIFT_CARD_DEFAULT.since,
  };
}

/** Per-category budget targets: {categoryId: amount}. Unknown category ids
 *  (deleted custom categories) are dropped; amounts are clamped like the
 *  monthly budget. */
function normalizeCategoryBudgets(raw, validIds) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const allowed = new Set(validIds);
  return Object.fromEntries(Object.entries(raw)
    .filter(([key, value]) => allowed.has(key) && Number.isFinite(Number(value)) && Number(value) >= 0 && Number(value) <= MAX_ENTRY_AMOUNT)
    .map(([key, value]) => [key, roundMoney(Number(value))]));
}

// The empty document, and the ONE shape a document has.
//
// It is validated rather than written out by hand, and that is the whole point:
// this is what loadState() hands the app on a fresh install (no stored key,
// blocked storage, unreadable bytes) and what validateState() answers for
// anything that is not a document - so a literal here was a SECOND shape, eight
// settings keys short of the one the validator produces (customCategories,
// customMethods, methodHidden, recurring, coins, tescoRates, tescoWeekNos,
// tescoPayLedger - none of them in SEED_SETTINGS). Every reader guards with
// `|| []`/`|| {}`, so nothing broke; what it cost was a first session running on
// a document its own validator would have rewritten, and a stored shape that
// changed by itself on the second load - validateState was not idempotent
// (measured: 8 settings keys, then 16). Validating the literal closes the class
// at the source instead of at every reader: there is one shape, and this is it.
// The literal carries entries/tesco/schemaVersion so it takes the normal path -
// never the junk-input branch, which leads back here.
function defaultState() {
  return validateState({
    entries: [],
    settings: {
      ...SEED_SETTINGS,
    },
    tesco: emptyTesco(),
    schemaVersion: SCHEMA_VERSION,
  });
}

// ---------- Tesco Pay (shifts + payslips) ----------
function emptyTesco() {
  return { shifts: [], payslips: [], deletedShiftIds: [], deletedPayslipIds: [] };
}
// The tab's own bounds and the clock-time shape come from tesco-shape.js,
// shared with tesco-pay.js and the cloud validator. TESCO_MAX_SHIFTS and
// TESCO_MAX_PAYSLIPS are re-exported above because the WRITERS must refuse
// before they reach the validator: a row dropped by it is a row lost with no
// message.
// Pay dates the ledger has been told about (settings.tescoPayLedger). A decade
// of weekly pays is ~520; anything older than the pay tables it shadows could
// never be consulted anyway.
const TESCO_PAY_LEDGER_MAX = 520;

/** A payslip's own money figure. Absent or blank is 0, which is the stored
 *  shape a payslip without that column has always had. A figure that IS
 *  present but cannot be read is null - "could not be read" - never a silent
 *  0 that the row then displays as if the payslip really withheld nothing.
 *  A stored null is that same marker and must stay null across a reload. */
function tescoMoney(v) {
  if (v === null) return null;
  if (v === undefined || (typeof v === 'string' && v.trim() === '')) return 0;
  const n = Number(v);
  if (!Number.isFinite(n) || n < -100000 || n > 100000) return null;
  return roundMoney(n);
}

/** A row's own hours or pay, when the file stated one - undefined when it did
 *  not or the figure is unusable, so the engine falls back to deriving it. */
function tescoStated(v, max) {
  if (v == null || (typeof v === 'string' && v.trim() === '')) return undefined;
  const n = Number(typeof v === 'string' ? v.trim() : v);
  if (!Number.isFinite(n) || n < 0 || n > max) return undefined;
  return roundMoney(n);
}

// Normalize the Tesco Pay block. Unknown/corrupt shapes fall back to empty
// collections, never throw - this data rides in the same state document as
// entries and must tolerate hand-edited or legacy cloud files.
function normalizeTesco(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const out = emptyTesco();
  const seen = new Set();
  // Rows the cap refused, counted so the UI can say what happened. Counting
  // instead of breaking first is what makes the number exact.
  let droppedShifts = 0;
  let droppedPayslips = 0;
  if (Array.isArray(src.shifts)) {
    for (const s of src.shifts) {
      if (!s || typeof s !== 'object' || Array.isArray(s)) continue;
      const id = typeof s.id === 'string' && s.id && s.id.length <= 200 ? s.id : uid();
      if (seen.has(id)) continue;
      // A date that does not exist is not a date: `Date.parse` rolls 2026-02-31
      // over to 2026-03-03 and answers a finite timestamp for it, so the shape
      // alone is not the check (see isRealDate in csv.js).
      if (!isRealDate(String(s.date || ''))) continue;
      const start = TESCO_TIME_RE.test(String(s.start || '')) ? s.start : '';
      const end = TESCO_TIME_RE.test(String(s.end || '')) ? s.end : '';
      // A shift needs clock times OR its own hours. The sheet books a full week
      // off with hours and no times at all, and requiring both dropped that row
      // - and the week's bank pay with it.
      const hours = tescoStated(s.hours, 168);
      // Both clock times or stated hours: a row with only a start (or only an
      // end) can never price, and keeping it drew a row that was silently worth
      // nothing.
      if ((!start || !end) && hours === undefined) continue;
      // A shift is a day at most: 08:00 → 08:00 is 24 h, and 25 h with clock
      // times is a bad row rather than a very long shift.
      if (start && end && hours !== undefined && hours > MAX_SHIFT_HOURS) continue;
      const gross = tescoStated(s.gross, 100000);
      // The shift's own hourly rate override (see shiftPay): a RATE, kept beside
      // the stated pay the sheet's Total column carries, because an old pay
      // override must keep paying what it paid (see applyShiftEdit).
      const rate = tescoStated(s.rate, 100000);
      const bankPay = tescoStated(s.bankPay, 100000);
      // The dated base pay stamped on the shift when it was saved, and the pay
      // snapshot written when it passed the two-week cutoff (see tesco-pay.js's
      // lockDueShifts): both are money figures, kept so a later rate-list or
      // rule change cannot reprice an old shift.
      const baseRate = tescoStated(s.baseRate, 100000);
      const lockedGross = tescoStated(s.lockedGross, 100000);
      if (out.shifts.length >= TESCO_MAX_SHIFTS) { droppedShifts += 1; continue; }
      seen.add(id);
      out.shifts.push({
        id,
        date: s.date,
        start,
        end,
        // The row's own hours, rate, pay and net, where the file stated them:
        // see shiftPay and buildPayWeeks.
        ...(hours === undefined ? {} : { hours }),
        ...(gross === undefined ? {} : { gross }),
        ...(rate === undefined ? {} : { rate }),
        ...(bankPay === undefined ? {} : { bankPay }),
        ...(baseRate === undefined ? {} : { baseRate }),
        ...(lockedGross === undefined ? {} : { lockedGross }),
        ...(isRealDate(String(s.lockedAt || '')) ? { lockedAt: s.lockedAt } : {}),
        ...(typeof s.payNote === 'string' && s.payNote ? { payNote: s.payNote.slice(0, 120) } : {}),
        note: typeof s.note === 'string' ? s.note.slice(0, 120) : '',
        special: !!s.special,
        // A manager shift gets manager pay per hour added on top of its base.
        ...(s.manager ? { manager: true } : {}),
        createdAt: typeof s.createdAt === 'string' ? s.createdAt : undefined,
        // The edit stamp the sync merge ranks by. Dropping it here made an
        // edited shift tie with the older copy on the other device, and the
        // stale one could win and push the edit away.
        updatedAt: typeof s.updatedAt === 'string' ? s.updatedAt : undefined,
      });
    }
  }
  const seenSlip = new Set();
  if (Array.isArray(src.payslips)) {
    for (const p of src.payslips) {
      if (!p || typeof p !== 'object' || Array.isArray(p)) continue;
      const id = typeof p.id === 'string' && p.id && p.id.length <= 200 ? p.id : uid();
      if (seenSlip.has(id)) continue;
      if (!isRealDate(String(p.weekStart || ''))) continue;
      seenSlip.add(id);
      // The week number the row itself carries. A week's own record is per row,
      // not per week: the sheet's tax table numbers two rows in one Sun→Sat week
      // differently when it had two pay runs.
      const weekNo = Math.trunc(Number(p.weekNo));
      if (out.payslips.length >= TESCO_MAX_PAYSLIPS) { droppedPayslips += 1; continue; }
      out.payslips.push({
        id,
        weekStart: p.weekStart,
        ...(weekNo >= 1 && weekNo <= 53 ? { weekNo } : {}),
        paye: tescoMoney(p.paye),
        usc: tescoMoney(p.usc),
        prsi: tescoMoney(p.prsi),
        futureFund: tescoMoney(p.futureFund),
        // The net that reached the bank, when the payslip records it (the
        // sheet's Final Bank Pay column). Absent - never 0 - when blank, so a
        // week with no figure keeps falling back to gross − tax. A stored null
        // is the "could not be read" marker and stays null.
        bankPay: p.bankPay === null ? null : p.bankPay == null || p.bankPay === '' || !Number.isFinite(Number(p.bankPay)) ? undefined : tescoMoney(p.bankPay),
        createdAt: typeof p.createdAt === 'string' ? p.createdAt : undefined,
        updatedAt: typeof p.updatedAt === 'string' ? p.updatedAt : undefined,
      });
    }
  }
  if (droppedShifts || droppedPayslips) {
    const bits = [];
    if (droppedShifts) bits.push(`${droppedShifts} shift${droppedShifts === 1 ? '' : 's'}`);
    if (droppedPayslips) bits.push(`${droppedPayslips} payslip week${droppedPayslips === 1 ? '' : 's'}`);
    tescoTrimNotice = `Tesco Pay keeps at most ${TESCO_MAX_SHIFTS.toLocaleString('en-IE')} shifts and ${TESCO_MAX_PAYSLIPS.toLocaleString('en-IE')} payslip weeks. ${bits.join(' and ')} in that copy could not be kept; the rest of the ledger is unchanged. Export a backup from Data if you need those rows.`;
  }
  // Trim from the FRONT when it comes to it: ids are appended as rows are
  // deleted, so the tail holds the newest ones, and those are the deletions a
  // device that has not merged since still has to be told about.
  const tombs = (ids) => {
    const set = new Set();
    for (const id of Array.isArray(ids) ? ids : []) {
      if (typeof id === 'string' && id && id.length <= 200) set.add(id);
    }
    return [...set].slice(-TESCO_MAX_TOMBSTONES);
  };
  out.deletedShiftIds = tombs(src.deletedShiftIds);
  out.deletedPayslipIds = tombs(src.deletedPayslipIds);
  return out;
}

export function validateState(s) {
  if (!s || !Array.isArray(s.entries)) return defaultState();
  const out = { ...s };
  // `_checksum` is storage metadata for the bytes on THIS device (loadState
  // verifies it before validation runs), not part of the document - carrying it
  // through would travel to the cloud with a document it no longer describes.
  delete out._checksum;
  const lastLocalChangeAt = normalizePastTimestamp(s.lastLocalChangeAt);
  const localResetAt = normalizePastTimestamp(s.localResetAt);
  if (lastLocalChangeAt) out.lastLocalChangeAt = lastLocalChangeAt;
  else delete out.lastLocalChangeAt;
  if (localResetAt) out.localResetAt = localResetAt;
  else delete out.localResetAt;
  const rawSettings = s.settings && typeof s.settings === 'object' && !Array.isArray(s.settings) ? s.settings : {};
  const customCategories = normalizeCustomCategories(rawSettings.customCategories);
  updateAllowedCategories(customCategories.map(category => category.id));
  // Both method lists are resolved before any entry is validated: METHODS_OK is
  // what validateEntry checks membership against, so it has to carry the
  // user's own methods (and every hidden one) by the time the map below runs.
  const customMethods = normalizeCustomMethods(rawSettings.customMethods);
  updateAllowedMethods(customMethods.map(method => method.id));
  const methodHidden = normalizeMethodHidden(rawSettings.methodHidden, METHODS_OK);
  const usedIds = new Set();
  out.entries = normalizeTransferGroups(s.entries.map(entry => {
    const clean = validateEntry(entry);
    if (!clean || usedIds.has(clean.id)) return null;
    usedIds.add(clean.id);
    return clean;
  }).filter(Boolean));
  // Migrate legacy in-state PINs for local, imported, and cloud-loaded copies
  // before removing them from the synced/exported state. If device storage is
  // unavailable (e.g. private browsing), keep the legacy hash so the PIN is
  // not silently lost.
  let pinFailed = false;
  if (typeof rawSettings.pinHash === 'string' && /^[a-f0-9]{64}$/i.test(rawSettings.pinHash) && !getPrivacyPin().hash) {
    if (!setPrivacyPin(rawSettings.pinHash.toLowerCase(), null)) {
      pinFailed = true;
      console.warn('PIN migration failed: device-only storage was unavailable or the migrated credential could not be verified; the legacy PIN hash was retained locally.');
    }
  }
  // Never carry legacy PIN material into the validated/synced/exported state
  // once it has been successfully migrated to device-only storage.
  const {
    pinHash: _legacyPinHash,
    accountOpenings: _accountOpenings,
    giftCardOpenings: _giftCardOpenings,
    openingBalance: _openingBalance,
    ...safeSettings
  } = rawSettings;
  // If PIN migration to device storage failed (private browsing, storage full),
  // preserve the legacy hash in state so the lock is not silently removed.
  if (pinFailed) {
    safeSettings.pinHash = _legacyPinHash;
  }
  const normalizedSettings = {
    monthlyBudget: Number.isFinite(+safeSettings.monthlyBudget) && +safeSettings.monthlyBudget >= 0
      ? Math.min(+safeSettings.monthlyBudget, MAX_ENTRY_AMOUNT)
      : SEED_SETTINGS.monthlyBudget,
    currency: typeof safeSettings.currency === 'string' && safeSettings.currency.trim().length >= 1
      ? safeSettings.currency.trim().slice(0, 8)
      : SEED_SETTINGS.currency,
    basePay: Number.isFinite(+safeSettings.basePay) && +safeSettings.basePay >= 0
      ? Math.min(roundMoney(+safeSettings.basePay), MAX_ENTRY_AMOUNT)
      : SEED_SETTINGS.basePay,
    basePayRates: normalizeBasePayRatesSetting(safeSettings.basePayRates, safeSettings.basePay),
    managerPayPerHour: Number.isFinite(+safeSettings.managerPayPerHour) && +safeSettings.managerPayPerHour >= 0
      ? Math.min(roundMoney(+safeSettings.managerPayPerHour), MANAGER_PAY_MAX)
      : SEED_SETTINGS.managerPayPerHour,
    managerPayDefault: typeof safeSettings.managerPayDefault === 'boolean' ? safeSettings.managerPayDefault : SEED_SETTINGS.managerPayDefault,
    tescoVoucherLimit: normalizeVoucherLimit(safeSettings.tescoVoucherLimit),
    tescoVouchers: normalizeVoucherAmount(safeSettings.tescoVouchers),
    tescoVoucherCounts: normalizeVoucherCounts(safeSettings.tescoVoucherCounts),
    cashBase: normalizeCashBase(safeSettings.cashBase),
    coinsManual: normalizeCoinsManual(safeSettings.coinsManual),
    categoryBudgets: normalizeCategoryBudgets(rawSettings.categoryBudgets, CATEGORIES_OK),
    funIncomeRates: normalizeFunIncomeRates(safeSettings.funIncomeRates),
    customCategories,
    customMethods,
    methodHidden,
    recurring: normalizeRecurring(safeSettings.recurring, customCategories.map(category => category.id)),
    coins: normalizeCoins(safeSettings.coins),
    tescoGiftCard: normalizeGiftCard(safeSettings.tescoGiftCard),
    lidlGiftCard: normalizeGiftCard(safeSettings.lidlGiftCard),
    tescoRates: normalizeTescoRates(safeSettings.tescoRates),
    tescoWeekNos: normalizeWeekNos(safeSettings.tescoWeekNos),
    tescoHoliday: normalizeTescoHoliday(safeSettings.tescoHoliday),
    tescoRepeats: normalizeTescoRepeats(safeSettings.tescoRepeats),
    tescoPayLedger: normalizeTescoPayLedger(safeSettings.tescoPayLedger),
    settingUpdatedAt: normalizeSettingTimes(safeSettings.settingUpdatedAt),
    deletedEntryIds: normalizeDeletedEntryIds(safeSettings.deletedEntryIds),
    onboarded: typeof safeSettings.onboarded === 'boolean' ? safeSettings.onboarded : undefined,
  };
  // settings-shape.js decides which fields exist and in what order. Optional
  // fields stay absent unless the document had them, so an untouched ledger
  // gains no keys.
  out.settings = {};
  for (const key of SETTINGS_KEYS) {
    if (normalizedSettings[key] !== undefined) out.settings[key] = normalizedSettings[key];
    else if (!SETTINGS_FIELDS[key].optional) out.settings[key] = settingDefault(key);
  }
  // Unknown settings keys pass through rather than being dropped, matching the
  // sync endpoint, so a newer client's field survives an older device.
  for (const [key, value] of Object.entries(safeSettings)) {
    if (!Object.prototype.hasOwnProperty.call(SETTINGS_FIELDS, key)) out.settings[key] = value;
  }
  // `tourSeen` was the walkthrough's flag. The tour is gone, so the key is shed
  // rather than carried as a dead setting that would sync between devices forever
  // (the spread above copies unknown keys through, so this delete is the only
  // thing that removes one an older build wrote).
  delete out.settings.tourSeen;
  // `balanceCheckpoints` was the reconciliation series. Reconciliation is gone,
  // nothing reads it, and the key would otherwise travel between devices
  // forever (the spread above copies unknown keys through) - shed it here for
  // the same reason `tourSeen` is deleted one line up.
  delete out.settings.balanceCheckpoints;
  out.tesco = normalizeTesco(s.tesco);
  out.schemaVersion = SCHEMA_VERSION;
  return out;
}

// Editable pay rules for the Tesco tab - scalars only, bounded.
// Saved weekly repeats (settings.tescoRepeats): each rule names weekdays, a
// start and end time, a date range and the manager flag. The shifts a rule
// produced are ordinary rows in tesco.shifts, so this only keeps the rule list
// itself bounded and safe to re-read. Bad rules are dropped, never thrown.
function normalizeTescoRepeats(raw) {
  const src = Array.isArray(raw) ? raw : [];
  const out = [];
  const seen = new Set();
  const time = (v) => {
    if (typeof v !== 'string' || !/^\d{1,2}:\d{2}$/.test(v)) return null;
    const [h, m] = v.split(':').map(Number);
    if (h > 23 || m > 59) return null;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  };
  for (const r of src) {
    if (out.length >= 50) break;
    if (!r || typeof r !== 'object' || Array.isArray(r)) continue;
    const id = typeof r.id === 'string' && r.id && r.id.length <= 200 ? r.id : null;
    if (!id || seen.has(id)) continue;
    const weekdays = Array.isArray(r.weekdays)
      ? [...new Set(r.weekdays.map(Number).filter(n => Number.isInteger(n) && n >= 0 && n <= 6))].sort((a, b) => a - b)
      : [];
    if (!weekdays.length) continue;
    const start = time(r.start), end = time(r.end);
    if (!start || !end) continue;
    const from = String(r.from || ''), until = String(r.until || '');
    if (!isRealDate(from) || !isRealDate(until) || until < from) continue;
    seen.add(id);
    out.push({
      id, weekdays, start, end,
      note: typeof r.note === 'string' ? r.note.slice(0, 120) : '',
      manager: !!r.manager,
      from, until,
      ...(typeof r.createdAt === 'string' ? { createdAt: r.createdAt } : {}),
    });
  }
  return out;
}

function normalizeTescoRates(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const out = {};
  const num = (v, min, max) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= min && n <= max ? n : undefined;
  };
  for (const [key, [min, max]] of Object.entries(TESCO_RATE_BOUNDS)) {
    const v = num(src[key], min, max);
    if (v != null) out[key] = v;
  }
  return out;
}

// The user's own week numbering, per pay week: {"2026-09-20": 30}. The sheet
// hand-types this column (it counts 1..52/53 from the week its pay year starts
// in - for the current sheet, the first Sunday of March - and restarts at 1),
// so a stored number is the only way to match it exactly. Bounded like every
// other settings map: date-shaped keys, small integers.
function normalizeWeekNos(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const out = {};
  let n = 0;
  for (const [key, value] of Object.entries(src)) {
    if (n >= 400) break;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) continue;
    const no = Math.trunc(Number(value));
    if (!Number.isFinite(no) || no < 1 || no > 53) continue;
    out[key] = no;
    n++;
  }
  return out;
}
// The holiday balance (settings.tescoHoliday): the hours Tesco showed on one
// day, any holiday used that the tab's own weeks off do not account for, and
// optional per-row corrections for a credit or a week off. The three scalars
// are bounded - the balance is a figure the user read off a payslip, so
// "unreadable" reads as "not set up" (anchorDate empty) rather than as 0 hours
// accrued from the beginning of time. `rowHours` is keyed by
// `credit:<weekStart>` or `weekOff:<shift id>`; a bad key or value is dropped
// rather than becoming a correction. See holidayBalance in tesco-pay.js for
// what is derived from it.
function normalizeHolidayRowHours(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const out = {};
  for (const [key, value] of Object.entries(src)) {
    if (typeof key !== 'string' || key.length > 200 || !/^(credit|weekOff):/.test(key)) continue;
    const n = Number(value);
    if (Number.isFinite(n) && n >= 0 && n <= 1000) out[key] = roundMoney(n);
  }
  return out;
}
function normalizeTescoHoliday(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const hours = (v, fallback) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 && n <= 1000 ? roundMoney(n) : fallback;
  };
  const rowHours = normalizeHolidayRowHours(src.rowHours);
  return {
    anchorDate: isRealDate(String(src.anchorDate || '')) ? src.anchorDate : HOLIDAY_DEFAULT.anchorDate,
    anchorHours: hours(src.anchorHours, HOLIDAY_DEFAULT.anchorHours),
    taken: hours(src.taken, HOLIDAY_DEFAULT.taken),
    // An untouched document keeps its original three-key shape.
    ...(Object.keys(rowHours).length ? { rowHours } : {}),
  };
}

export function loadState() {
  let raw = null;
  try {
    raw = localStorage.getItem(STATE_KEY);
  } catch {
    // Storage blocked entirely (private browsing): there is nothing to read,
    // and no write is possible either - start blank without pretending to have
    // lost something.
    return defaultState();
  }
  if (!raw) return defaultState();

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // Unreadable document (truncated write, quota-clipped value, hand-edited
    // storage). Park the exact bytes under a quarantine key BEFORE returning a
    // blank slate: the next save overwrites the original key, so without this
    // copy a year of entries would be gone with nothing to recover from.
    if (parkUnreadable(raw)) {
      storageNotice = 'Saved data could not be read. A copy was kept on this device - open the menu and choose Data \u2192 Recover unreadable copy.';
    } else {
      storageNotice = 'Saved data could not be read.';
    }
    console.error('cents: stored document is not valid JSON - its bytes were kept under', QUARANTINE_KEYS[0]);
    return defaultState();
  }

  // Verify document integrity before trusting it. The checksum is stored inside
  // the document itself under `_checksum`; recompute over the document without
  // that field and compare. Any mismatch means the document was tampered with
  // or corrupted - treat as unreadable.
  const storedChecksum = parsed && typeof parsed === 'object' ? parsed._checksum : null;
  const docWithoutChecksum = { ...parsed };
  delete docWithoutChecksum._checksum;
  const computedChecksum = docChecksum(docWithoutChecksum);
  if (storedChecksum !== computedChecksum) {
    if (parkUnreadable(raw)) {
      storageNotice = 'Saved data was damaged, so cents. started empty. A copy was kept on this device - open the menu and choose Data \u2192 Recover unreadable copy.';
    } else {
      storageNotice = 'Saved data was damaged, so cents. started empty.';
    }
    console.error('cents: stored document checksum mismatch - kept under', QUARANTINE_KEYS[0]);
    return defaultState();
  }

  try {
    const validated = validateState(parsed);
    // Self-heal: when validation changes the stored data (e.g. duplicate
    // recurring entries collapsed, legacy fields normalized) write the clean
    // copy back immediately, so the next reload reads tidy storage too.
    if (JSON.stringify(validated) !== JSON.stringify(docWithoutChecksum)) saveState(validated);
    return validated;
  } catch {
    // A bug in validation must never take the app down, and must not touch the
    // stored bytes either - the next load gets a fresh attempt at them.
    return defaultState();
  }
}

export function saveState(state) {
  try {
    const doc = { ...state, _checksum: docChecksum(state) };
    localStorage.setItem(STATE_KEY, JSON.stringify(doc));
    return true;
  } catch (e) {
    // The caller must be able to tell the user: a silent failure here means the
    // entry they just added is not on disk and a reload loses it.
    console.warn('Failed to save state:', e);
    return false;
  }
}

/** Read the stored document's exact bytes. */
export function readStateText() {
  try { return localStorage.getItem(STATE_KEY); } catch { return null; }
}

export function resetToBlank() {
  // Create the deletion tombstone before the first write. This prevents a
  // reload/crash between clearing the data and recording the reset from
  // resurrecting an older cloud copy.
  const resetAt = new Date().toISOString();
  const fresh = {
    ...defaultState(),
    lastLocalChangeAt: resetAt,
    localResetAt: resetAt,
  };
  saveState(fresh);
  return fresh;
}

// A file the user asked for, written from memory - no server round trip. Both
// exports go through here so the object URL and the anchor are cleared the same
// way (revoking the URL is what frees the blob).
export function downloadText(filename, text, mime = 'text/plain') {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 0);
}

// ---------- restoring a backup ----------
// Export has always existed; reading a file back was the missing half, which
// made "Export data" a one-way door (the notice on a full quota tells the user
// to export a backup, and nothing could ever open it). These two are pure -
// text in, verdict out, no DOM and no storage - so the rules are testable.

/** A file bigger than this is refused before it is parsed: the whole document
 *  is held as one string and JSON.parse'd on the UI thread, so an absurd file
 *  would freeze the tab instead of failing. An export of 100k entries is
 *  roughly 30 MB. */
export const MAX_BACKUP_BYTES = 32 * 1024 * 1024;
/** Entries a single restore may adopt. Far above any real ledger (the app's own
 *  tombstone ceiling is 4000) and far below "parse until the tab dies". */
const MAX_BACKUP_ENTRIES = 100000;

/**
 * Read the text of a file the user picked as a backup and say what it is.
 *
 * Never throws and never writes: it answers `{ ok: true, state, kept, dropped }`
 * or `{ ok: false, reason, detail }` so the caller can tell the user what was
 * wrong with the file instead of showing a generic failure.
 *
 * Two things are deliberately stripped before validation:
 *   · `settings.pinHash` - legacy PIN material must never arrive from a file.
 *     validateState MIGRATES a legacy hash into device storage when the device
 *     has no PIN, so a hostile (or just stale) file would otherwise get to set
 *     this device's lock. The app's own export deletes the key, so a genuine
 *     backup is unaffected;
 *   · `localResetAt` - a whole-document tombstone means "everything before this
 *     is void" and is compared across devices by the sync path. A restored copy
 *     of an old reset stamp would re-assert a reset that later data superseded.
 */
export function parseBackup(text) {
  if (typeof text !== 'string' || !text.trim()) return { ok: false, reason: 'empty' };
  if (text.length > MAX_BACKUP_BYTES) return { ok: false, reason: 'too-large' };
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'unreadable' };
  }
  // The smallest thing every export has and no other document does. A file with
  // no `entries` array is not a backup this app wrote, so it is refused rather
  // than merged in as an empty (or catastrophic) document.
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !Array.isArray(parsed.entries)) {
    return { ok: false, reason: 'not-a-backup' };
  }
  if (parsed.entries.length > MAX_BACKUP_ENTRIES) return { ok: false, reason: 'too-large' };
  // JSON.stringify throws a RangeError on absurdly deep nesting (JSON.parse
  // itself accepts it), so the clone is the one step that could break the
  // promise this function makes: it answers, it never throws.
  let raw;
  try {
    raw = JSON.parse(JSON.stringify(parsed));
  } catch {
    return { ok: false, reason: 'unreadable' };
  }
  if (raw.settings && typeof raw.settings === 'object' && !Array.isArray(raw.settings)) {
    delete raw.settings.pinHash;
  } else if (raw.settings !== undefined) {
    // A settings value that is not an object (array, string, null) is not the
    // shape validateState expects; drop it so the seed settings apply and the
    // restore cannot fail on a field it was never asked to read.
    delete raw.settings;
  }
  delete raw.localResetAt;
  const state = validateState(raw);
  // How much of the file survived validation. A file whose entries were all
  // junk validates to an empty document, and a merge of nothing would look like
  // a successful restore of nothing at all.
  const kept = state.entries.length;
  const dropped = raw.entries.length - kept;
  // A ledger can be all Tesco Pay: shifts and payslips are data too, and the
  // caller's "is this backup empty?" question has to see them.
  const shifts = Array.isArray(state.tesco?.shifts) ? state.tesco.shifts.length : 0;
  const payslips = Array.isArray(state.tesco?.payslips) ? state.tesco.payslips.length : 0;
  return { ok: true, state, kept, dropped, shifts, payslips };
}

/** Does `merged` hold anything the document it was merged from (`incoming`)
 *  does not? Used by the second-tab guard: two tabs of this app are two
 *  in-memory copies of one document, and each write replaces the whole file, so
 *  the tab that writes second silently erases the other's new entry. The tab
 *  that receives the write merges both copies and must write the union back -
 *  but only when it actually HAS something the writer missed, or the two tabs
 *  would write at each other forever. */
export function foreignWriteNeeded(merged, incoming) {
  const version = (record) => {
    const at = Date.parse(record?.updatedAt || '');
    if (Number.isFinite(at)) return at;
    const history = Array.isArray(record?.mutationHistory) ? record.mutationHistory : [];
    const last = history.length ? Date.parse(history[history.length - 1]?.at || '') : NaN;
    if (Number.isFinite(last)) return last;
    const created = Date.parse(record?.createdAt || '');
    return Number.isFinite(created) ? created : 0;
  };
  const listHasMore = (mine = [], theirs = []) => {
    const seen = new Map();
    for (const item of Array.isArray(theirs) ? theirs : []) if (item && item.id) seen.set(item.id, version(item));
    for (const item of Array.isArray(mine) ? mine : []) {
      if (!item || !item.id) continue;
      const previous = seen.get(item.id);
      if (previous === undefined || version(item) > previous) return true;
    }
    return false;
  };
  const mine = merged && typeof merged === 'object' ? merged : {};
  const theirs = incoming && typeof incoming === 'object' ? incoming : {};
  if (listHasMore(mine.entries, theirs.entries)) return true;
  if (listHasMore(mine.tesco?.shifts, theirs.tesco?.shifts)) return true;
  if (listHasMore(mine.tesco?.payslips, theirs.tesco?.payslips)) return true;
  // A deletion is content too: the tombstone that removes an entry has to reach
  // the other tab, or its next write puts the deleted entry back.
  const tomb = (doc, key) => new Set(Array.isArray(doc?.settings?.[key]) ? doc.settings[key] : []);
  const theirsEntries = tomb(theirs, 'deletedEntryIds');
  for (const id of tomb(mine, 'deletedEntryIds')) if (!theirsEntries.has(id)) return true;
  const theirsShifts = new Set(Array.isArray(theirs.tesco?.deletedShiftIds) ? theirs.tesco.deletedShiftIds : []);
  for (const id of new Set(Array.isArray(mine.tesco?.deletedShiftIds) ? mine.tesco.deletedShiftIds : [])) if (!theirsShifts.has(id)) return true;
  const theirsSlips = new Set(Array.isArray(theirs.tesco?.deletedPayslipIds) ? theirs.tesco.deletedPayslipIds : []);
  for (const id of new Set(Array.isArray(mine.tesco?.deletedPayslipIds) ? mine.tesco.deletedPayslipIds : [])) if (!theirsSlips.has(id)) return true;
  return false;
}

/** The local calendar date, as both exports' file names carry it. Local rather
 *  than UTC: the file is named after the day the person made it, not the day it
 *  was in Greenwich. */
function exportStamp() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

export function exportJSON(state) {
  // PIN fallback material is intentionally local-only. Never place it in a
  // downloadable export, even if device storage was unavailable during legacy
  // PIN migration.
  const safeState = JSON.parse(JSON.stringify(state || {}));
  if (safeState.settings && typeof safeState.settings === 'object') delete safeState.settings.pinHash;
  downloadText(`expenses-${exportStamp()}.json`, JSON.stringify(safeState, null, 2), 'application/json');
}

// ---------- the ledger as a table ----------
// The JSON export is the document itself - it is what Restore from backup reads
// back. This is the same ledger for a person: one row per entry, the readable
// label instead of the stored id, in a file any spreadsheet opens - and read
// back by parseEntriesCsv() below, which matches columns BY NAME, so a column
// may be added (or reordered in a spreadsheet) without breaking a round trip.
//
// The label resolvers are handed in rather than looked up here: app.js owns
// categoryLabel/methodLabel and the custom-category table behind them, and a
// second copy of those rules in this file would be a second answer to "what is
// category 'gro' called" - one free to drift from the one on screen.
const ENTRIES_CSV_HEADER = Object.freeze(['Date', 'Type', 'Category', 'Details', 'Amount', 'Method', 'Note']);

export function entriesCsv(state, labels = {}, ordered = null) {
  // `labels` is held to the same rule as `state` below: a caller that has no
  // custom-category table passes nothing, and a caller that passes something
  // that is not a table gets the fallback resolvers (print the stored id)
  // rather than a TypeError half way through the document.
  const L = labels && typeof labels === 'object' ? labels : {};
  const category = typeof L.category === 'function' ? L.category : (id) => id;
  const method = typeof L.method === 'function' ? L.method : (id) => id;
  // `ordered` is the caller's already-sorted view (the History screen's own
  // export, which can be oldest-first or a search ranking): a list the caller
  // chose the order of is taken as given, and everything else gets the file's
  // own contract below. The filter applies either way - a row that is not an
  // object has no fields to print.
  const source = Array.isArray(ordered)
    ? ordered
    : (Array.isArray(state?.entries) ? state.entries : []);
  const entries = source
    // A row that is not an object has no fields to print, and a validated
    // document cannot hold one - but this is also reachable from a hostile
    // merge, and a pure function that can throw half way through is worse than
    // one that skips a row it cannot read.
    .filter(e => e && typeof e === 'object')
    .slice();
  if (!Array.isArray(ordered)) {
    entries.sort((a, b) => String(b.date).localeCompare(String(a.date))
      || String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
      || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
  }
  const rows = [ENTRIES_CSV_HEADER];
  for (const e of entries) {
    rows.push([
      e.date,
      e.type,
      category(e.category),
      e.details,
      // Two decimals and nothing else: "12.40" has to stay a cell a spreadsheet
      // can total. (csvCell() leaves a plain number alone precisely so that the
      // apostrophe which defuses "=SUM(A1)" cannot turn -56.08 into text.)
      Number.isFinite(Number(e.amount)) ? Number(e.amount).toFixed(2) : '',
      method(e.method),
      e.note,
    ]);
  }
  return csvDocument(rows);
}

/** entriesCsv() as a file. The BOM is for the reader, not for us: Excel on
 *  Windows opens a BOM-less UTF-8 file in the machine's own ANSI code page, so a
 *  note carrying a euro sign or an accent arrives as mojibake. Nothing in this
 *  app reads the file back, so the byte costs no round trip. */
export function exportEntriesCsv(state, labels = {}, opts = {}) {
  // A view export is named for what it is: a file called `expenses-…` that
  // holds only the filtered rows reads as a truncated full export.
  const entries = Array.isArray(opts.entries) ? opts.entries : null;
  const name = entries ? `history-${exportStamp()}` : `expenses-${exportStamp()}`;
  downloadText(`${name}.csv`, CSV_BOM + entriesCsv(state, labels, entries), 'text/csv;charset=utf-8');
}

/** Why a CSV was refused, in the words a user can act on (the app prints the
 *  one matching this reason, the way BACKUP_REFUSAL words parseBackup). */
export const CSV_REFUSAL = {
  empty: 'That file is empty.',
  'too-large': 'That file is far too large to be a CSV export.',
  'no-header': 'That file has no header row this app wrote - it does not look like a cents. CSV export.',
};

/** The other direction of entriesCsv(): read a CSV this app exported back into
 *  entries. Never throws, and answers with parseBackup's shape -
 *  { ok: false, reason } or { ok: true, entries, kept, dropped, duplicates } -
 *  because it is the same promise: a file the user picked must either merge or
 *  explain itself, never half-apply or throw at them.
 *
 *  The header is matched BY NAME (case- and whitespace-insensitive) rather than
 *  by position: the file goes out through a spreadsheet, and a spreadsheet
 *  reorders, renames and re-saves columns without asking. Date, Type, Category,
 *  Amount and Method are required - they are what validateEntry needs to accept
 *  a row; Details and Note are optional and default to empty.
 *
 *  `resolve` maps a LABEL back to the stored id - the mirror of the label
 *  resolvers entriesCsv() is handed (app.js owns categoryLabel/methodLabel and
 *  the custom tables behind them, so the rules live there, once). A cell that
 *  matches no label is kept as written, so a hand-edited file that already
 *  carries ids round trips too.
 *
 *  `existing` is this device's entries: a row identical to one already in the
 *  ledger is counted as a duplicate and NOT re-added, so importing the same
 *  file twice does not double the ledger (export writes no ids, so identity
 *  can only be by content - and the match is multiset, so a day with two
 *  identical coffees imports both when neither is here and neither twice when
 *  both are).
 *
 *  What the CSV does not carry - ids, the transfer/split pairing and the
 *  budget-excluded flag - comes back without them: legs import as independent
 *  rows (and validateState's normalizeTransferGroups turns a lone transfer row
 *  into an ordinary expense, which is what an unpaired leg has to be). */
export function parseEntriesCsv(text, resolve = {}, existing = []) {
  if (typeof text !== 'string' || !text.trim()) return { ok: false, reason: 'empty' };
  if (text.length > MAX_BACKUP_BYTES) return { ok: false, reason: 'too-large' };
  // The export puts a BOM in front of the file for Excel's benefit. It never
  // reaches a comparison: csvRows keeps it as an ordinary character, and `norm`
  // below TRIMS every header cell - U+FEFF is whitespace to String.trim - so
  // the first header reads as "date" rather than "\uFEFFDate" (an explicit
  // replace would be the same rule written twice).
  const rows = csvRows(text);
  const norm = value => String(value == null ? '' : value).trim().toLowerCase();
  const REQUIRED = ['date', 'type', 'category', 'amount', 'method'];
  let cols = null;
  let body = [];
  for (let i = 0; i < rows.length; i++) {
    const map = {};
    rows[i].forEach((cell, idx) => {
      const name = norm(cell);
      if (name && map[name] === undefined) map[name] = idx;
    });
    if (REQUIRED.every(name => map[name] !== undefined)) { cols = map; body = rows.slice(i + 1); break; }
  }
  // No recognisable header anywhere in the file: this is not our export (and a
  // positional guess at an arbitrary CSV is how an import silently mis-files
  // every column of somebody else's data).
  if (!cols) return { ok: false, reason: 'no-header' };
  if (body.length > MAX_BACKUP_ENTRIES) return { ok: false, reason: 'too-large' };
  const categoryId = typeof resolve.category === 'function' ? resolve.category : null;
  const methodId = typeof resolve.method === 'function' ? resolve.method : null;
  const cell = (row, name) => (cols[name] === undefined ? '' : String(row[cols[name]] == null ? '' : row[cols[name]]));
  const asId = (raw, lookup) => {
    const value = csvUnquote(String(raw).trim());
    const found = lookup ? lookup(value) : null;
    return found || value;
  };
  const raw = [];
  for (const row of body) {
    // csvDate answers ISO or null - a cell that holds no date at all (or a
    // serial outside Excel's epoch) fails validateEntry below and is counted
    // as dropped rather than guessed at.
    const amountCell = csvUnquote(cell(row, 'amount').trim());
    raw.push({
      id: uid(),
      date: csvDate(cell(row, 'date')),
      type: csvUnquote(cell(row, 'type').trim()),
      category: asId(cell(row, 'category'), categoryId),
      details: csvUnquote(cell(row, 'details')),
      // '' must become NaN, not 0: Number('') is 0, and an empty amount cell
      // would otherwise import as a real zero-value entry.
      amount: amountCell === '' ? NaN : Number(amountCell),
      method: asId(cell(row, 'method'), methodId),
      note: csvUnquote(cell(row, 'note')),
    });
  }
  const tuple = e => [e.date, e.type, e.category, e.details,
    Number.isFinite(Number(e.amount)) ? Number(e.amount).toFixed(2) : '',
    e.method, e.note].join('\u0001');
  const have = new Map();
  for (const entry of Array.isArray(existing) ? existing : []) {
    if (!entry || typeof entry !== 'object') continue;
    const key = tuple(entry);
    have.set(key, (have.get(key) || 0) + 1);
  }
  const kept = [];
  let dropped = 0;
  let duplicates = 0;
  for (const row of raw) {
    const clean = validateEntry(row);
    if (!clean) { dropped += 1; continue; }
    const key = tuple(clean);
    const already = have.get(key) || 0;
    if (already > 0) { have.set(key, already - 1); duplicates += 1; continue; }
    kept.push(clean);
  }
  return { ok: true, entries: kept, kept: kept.length, dropped, duplicates };
}

// ---------- persistent undo journal ----------
// A single-slot undo record that survives a reload. The in-memory `_undoStack`
// (app.js) holds closures and cannot be serialised, so destructive actions also
// write their removed entries here - one record each, newest first. On boot,
// app.js offers the newest one that still has something to restore. The journal
// is intentionally kept out of the synced state: it is a per-device safety net,
// never part of the cloud payload.
const UNDO_KEY = () => PROFILE_KEYS.undo;
// The undo journal is a STACK of up to UNDO_STACK_MAX records, newest first:
// the FAB offering "the last action" only ever read the newest one, so an older
// record was being overwritten rather than outgrown. A single object - the
// pre-stack shape, still sitting in storage for a session that wrote it - reads
// as a one-record stack.
export const UNDO_STACK_MAX = 5;
function readUndoStack() {
  try {
    const raw = localStorage.getItem(UNDO_STATE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    const stack = Array.isArray(parsed) ? parsed
      : (parsed && (Array.isArray(parsed.entries) || Array.isArray(parsed.checkpoints)) ? [parsed] : []);
    return stack.filter(r => r && (Array.isArray(r.entries) || Array.isArray(r.checkpoints)));
  } catch { return []; }
}

export function saveUndoJournal(journal) {
  // Pushed onto that stack rather than replacing the one record. Newest first,
  // capped, one record per undoable action - each self-contained (the
  // entries/checkpoints THAT action needs), so undoing twice after a reload
  // re-adds two independent batches.
  try {
    const stack = readUndoStack();
    stack.unshift(journal);
    localStorage.setItem(UNDO_STATE_KEY, JSON.stringify(stack.slice(0, UNDO_STACK_MAX)));
  } catch (e) { console.warn('Failed to save undo journal:', e); }
}
export function loadUndoJournal() {
  return readUndoStack()[0] || null;
}
/** Spend the newest record: the action it describes has been undone. */
export function popUndoJournal() {
  try {
    const stack = readUndoStack();
    if (!stack.length) return;
    localStorage.setItem(UNDO_STATE_KEY, JSON.stringify(stack.slice(1)));
  } catch { /* noop */ }
}
/** Spend ONE record - the one a captured toast closure holds - without
 *  touching a newer action that may already be in front of it. Unmatched
 *  records fall back to the front, which is what the offer was made from. */
export function dropUndoJournal(record) {
  try {
    const stack = readUndoStack();
    if (!stack.length) return;
    const at = record && record.at;
    const idx = at ? stack.findIndex(r => r && r.at === at) : 0;
    const drop = idx < 0 ? 0 : idx;
    localStorage.setItem(UNDO_STATE_KEY, JSON.stringify(stack.filter((_, i) => i !== drop)));
  } catch { /* noop */ }
}
export function clearUndoJournal() {
  try { localStorage.removeItem(UNDO_STATE_KEY); } catch { /* noop */ }
}

