/* ============================================================
   sync-merge.js - pure cloud-reconciliation merge logic.

   Deliberately has zero dependencies (no DOM, no localStorage) so
   it can be unit-tested in Node and reasoned about in isolation.

   Model:
     * Entries   - union by id; for a shared id the version with the
                   later mutation time wins (updatedAt > last
                   mutationHistory.at > createdAt).
     * Settings  - ordinary fields (monthlyBudget, currency, coins) take
                   the side with the later per-field settingUpdatedAt
                   stamp, falling back to the later lastLocalChangeAt;
                   additive collections (customCategories, customMethods,
                   recurring) are unioned, and
                   methodHidden is per-key last-write-wins.
     * Deletions - tombstones in settings.deletedEntryIds. Any entry
                   whose id is tombstoned on EITHER side is dropped.
                   Unknown settings keys pass through both validators
                   (server: validIncomingSettings; client: validateState),
                   so tombstones travel with the cloud file untouched.
     * Resets    - localResetAt is a whole-document tombstone handled
                   by the caller (whoever reset more recently wins).
   ============================================================ */

/** Latest mutation time of an entry as a number (0 when unknown). */
function entryVersion(entry) {
  if (!entry) return 0;
  const updated = entry.updatedAt ? Date.parse(entry.updatedAt) : NaN;
  if (Number.isFinite(updated)) return updated;
  const history = Array.isArray(entry.mutationHistory) && entry.mutationHistory.length
    ? Date.parse(entry.mutationHistory[entry.mutationHistory.length - 1].at)
    : NaN;
  if (Number.isFinite(history)) return history;
  const created = entry.createdAt ? Date.parse(entry.createdAt) : NaN;
  return Number.isFinite(created) ? created : 0;
}

function maxIso(a, b) {
  const ta = a ? Date.parse(a) : NaN;
  const tb = b ? Date.parse(b) : NaN;
  if (!Number.isFinite(ta)) return b;
  if (!Number.isFinite(tb)) return a;
  return ta >= tb ? a : b;
}

function unionIds(a = [], b = []) {
  // Only real ids, and only from real arrays: a hostile or corrupt document
  // could carry a string where a list belongs, and spreading a string would
  // inject one "id" per character.
  const clean = (value) => (Array.isArray(value) ? value.filter(id => typeof id === 'string' && id) : []);
  return [...new Set([...clean(a), ...clean(b)])];
}

/** Union entries by id; per-id LWW by version; tombstoned ids are dropped. */
function mergeEntries(localEntries, cloudEntries, deletedIds) {
  const byId = new Map();
  // Nullish rows are skipped rather than dereferenced: one junk element in
  // either document must not abort the merge (and with it, every sync).
  for (const entry of Array.isArray(localEntries) ? localEntries : []) {
    if (entry && entry.id) byId.set(entry.id, entry);
  }
  for (const entry of Array.isArray(cloudEntries) ? cloudEntries : []) {
    if (!entry || !entry.id) continue;
    const existing = byId.get(entry.id);
    if (!existing || entryVersion(entry) > entryVersion(existing)) byId.set(entry.id, entry);
  }
  const out = [];
  for (const entry of byId.values()) {
    if (deletedIds.has(entry.id)) continue;
    out.push(entry);
  }
  return out;
}

/** Union id-keyed lists (customCategories); `newer` wins a clash. */
function unionById(older = [], newer = []) {
  const map = new Map();
  for (const item of Array.isArray(older) ? older : []) if (item && item.id) map.set(item.id, item);
  for (const item of Array.isArray(newer) ? newer : []) if (item && item.id) map.set(item.id, item);
  return [...map.values()];
}

/** Content fingerprint for a recurring entry - two entries with every editor
 *  field equal are the same charge even when their ids differ (each save gets
 *  a fresh id, so id-union alone lets duplicates survive sync forever). */
function recurringFingerprint(item) {
  if (!item || typeof item !== 'object') return '';
  const day = Number.isInteger(Number(item.dayOfMonth)) ? Math.min(31, Math.max(1, Number(item.dayOfMonth))) : 1;
  const amount = Number.isFinite(Number(item.amount)) ? Number(item.amount).toFixed(2) : '';
  return [item.type, String(item.details || '').trim().toLowerCase(), amount, item.method, item.category, item.frequency, day].join('|');
}

/** Recurring merge: union by id (newer side wins a clash), then collapse
 *  content-identical duplicates so the same charge added on two devices (or
 *  twice on one) never appears twice. The surviving entry keeps whichever id
 *  the union picked; the client-side validateState re-checks on adoption. */
function mergeRecurring(older = [], newer = []) {
  const map = new Map();
  for (const item of Array.isArray(older) ? older : []) if (item && item.id) map.set(item.id, item);
  for (const item of Array.isArray(newer) ? newer : []) if (item && item.id) map.set(item.id, item);
  const out = [];
  const seen = new Set();
  for (const item of map.values()) {
    const fingerprint = recurringFingerprint(item);
    if (seen.has(fingerprint)) continue;
    seen.add(fingerprint);
    out.push(item);
  }
  return out;
}

/** Dated rate steps, unioned by date; a date on both sides keeps `newer`. Used
 *  by fun income ({ from, pct }) and dated base pay ({ from, rate }) for the
 *  same reason: a rate added on either device is history that must survive.
 *  The base-pay list is append-only, so a dated entry the other side lacks is
 *  pulled in rather than lost to a whole-field overwrite. */
function mergeFunIncomeRates(older, newer) {
  const byDate = new Map();
  for (const step of [...(Array.isArray(older) ? older : []), ...(Array.isArray(newer) ? newer : [])]) {
    if (step && typeof step.from === 'string') byDate.set(step.from, step);
  }
  return [...byDate.values()].sort((a, b) => a.from.localeCompare(b.from));
}

/** Per-field edit stamps, one map either side. A field's stamp is the moment
 *  THIS device last changed that field; the merge takes the later one, so a
 *  budget edited on the phone at 10:00 survives a currency change on the
 *  laptop at 10:05 even though the laptop's whole document is fresher.
 *  Unions by key, latest stamp wins. */
function mergeSettingTimes(local = {}, cloud = {}) {
  const out = {};
  for (const [key, value] of [...Object.entries(local || {}), ...Object.entries(cloud || {})]) {
    if (typeof value !== 'string') continue;
    const t = Date.parse(value);
    if (!Number.isFinite(t)) continue;
    if (!out[key] || t >= Date.parse(out[key])) out[key] = value;
  }
  return out;
}

/** Settings keys whose own merge is finer than "newest edit wins for the whole
 *  field": id unions and per-key maps. Everything else - coins included -
 *  takes the side with the later settingUpdatedAt stamp. */
const SETTINGS_WITH_OWN_RULE = new Set([
  'customCategories', 'customMethods', 'methodHidden', 'recurring',
  'categoryBudgets', 'tescoWeekNos', 'tescoHoliday', 'tescoGiftCard',
  'lidlGiftCard', 'tescoPayLedger', 'deletedEntryIds', 'funIncomeRates',
  'basePayRates', 'settingUpdatedAt',
]);

/** `methodHidden` in its one shape (`{ [id]: boolean }`). An older save stored
 *  a plain list of hidden ids; it merges as `{ id: true }` so an old cloud copy
 *  cannot lose the flag before validateState sees it. */
function methodHiddenMap(value) {
  if (Array.isArray(value)) {
    const out = {};
    for (const id of value) if (typeof id === 'string' && id) out[id] = true;
    return out;
  }
  return value && typeof value === 'object' ? value : {};
}

/** Merge settings. Each field takes the side whose stamp is later, falling
 *  back to the document-level fresher side where neither has a stamp;
 *  collections keep their own finer rules. Coins follow the ordinary field
 *  rule, so a count can go down (spending a coin or clearing counts) and the
 *  newer edit wins; legacy documents with no coin stamp fall back to the
 *  fresher document. */
function mergeSettings(localSettings = {}, cloudSettings = {}, cloudFresher) {
  const older = cloudFresher ? localSettings : cloudSettings;
  const newer = cloudFresher ? cloudSettings : localSettings;
  const localTimes = localSettings.settingUpdatedAt || {};
  const cloudTimes = cloudSettings.settingUpdatedAt || {};
  const deletedEntryIds = unionIds(localSettings.deletedEntryIds, cloudSettings.deletedEntryIds);
  // The holiday balance is three scalars plus optional per-row corrections.
  // Scalars merge key by key, and so does the correction map: a credit fixed on
  // one device and a week off fixed on the other are different facts, and a
  // block replace would silently drop one of them.
  const tescoHoliday = { ...(older.tescoHoliday || {}), ...(newer.tescoHoliday || {}) };
  const holidayRowHours = {
    ...((older.tescoHoliday && older.tescoHoliday.rowHours) || {}),
    ...((newer.tescoHoliday && newer.tescoHoliday.rowHours) || {}),
  };
  if (Object.keys(holidayRowHours).length) tescoHoliday.rowHours = holidayRowHours;
  else delete tescoHoliday.rowHours;
  const merged = {
    ...newer,
    customCategories: unionById(older.customCategories, newer.customCategories),
    // Fun income rate steps are dated history: a step set on either device
    // survives. The same date on both sides keeps the newer side's rate.
    funIncomeRates: mergeFunIncomeRates(older.funIncomeRates, newer.funIncomeRates),
    // Dated base pay is history too: every entry either device holds survives,
    // and the same start date keeps the newer side's rate.
    basePayRates: mergeFunIncomeRates(older.basePayRates, newer.basePayRates),
    // customMethods is additive for the same reason customCategories is - a
    // method added on either device survives. Note what is NOT here: removing a
    // method must not delete it from this list, because the union would pull it
    // straight back from the other side. A removal is the methodHidden tombstone
    // below, and it travels either way because it is per-key LWW.
    customMethods: unionById(older.customMethods, newer.customMethods),
    // Per-key LWW, and the direction matters: the fresher side spread LAST, so
    // a key it dropped (a method restored to the pickers) beats the other
    // side's `true`, while a `true` the fresher side still holds beats the
    // other side's absence. Both removal and restore therefore sync.
    methodHidden: { ...methodHiddenMap(older.methodHidden), ...methodHiddenMap(newer.methodHidden) },
    recurring: mergeRecurring(older.recurring, newer.recurring),
    // tescoVouchers follows the normal last-write-wins scalar rule (via the
    // `...newer` spread). A max-union rule here would make spending vouchers
    // un-syncable: the lower value could never win a merge against a device
    // still holding the higher one, so a redeemed amount would resurrect.
    // categoryBudgets: per-key LWW - a target set on either side survives, and
    // the fresher side wins a clash for the same category.
    categoryBudgets: { ...(older.categoryBudgets || {}), ...(newer.categoryBudgets || {}) },
    // tescoWeekNos is per-week too: a week number typed on either device
    // survives, and the fresher side wins a clash for the same week.
    tescoWeekNos: { ...(older.tescoWeekNos || {}), ...(newer.tescoWeekNos || {}) },
    // The holiday balance is three scalars plus per-row corrections, all
    // merged key by key above rather than as a block: a balance re-set on the
    // phone and a week's holiday typed on the laptop are different facts about
    // different fields, and a block replace would silently drop one of them.
    tescoHoliday,
    // An active gift card is two scalars in one object, so it merges key by key
    // for the same reason: the digits typed on the phone and a `since` written
    // on the laptop are different facts, and a block replace would silently
    // drop one. Starting a new card moves both, so they travel whole. Tesco and
    // Lidl keep separate active cards.
    tescoGiftCard: { ...(older.tescoGiftCard || {}), ...(newer.tescoGiftCard || {}) },
    lidlGiftCard: { ...(older.lidlGiftCard || {}), ...(newer.lidlGiftCard || {}) },
    // tescoPayLedger is what the ledger has already been told about Tesco pay,
    // per pay date - the line this app wrote and the figure it wrote it at.
    // Per-key LWW, like methodHidden, and a date only ONE side has survives the
    // union: that is what keeps a line the other device deleted from being
    // written back by the merge. The id, the amount and the `by: 'fill'` tag
    // travel together as one value, so neither can be paired with the other
    // side's figure - and a fill recognised on one device stays a fill here.
    tescoPayLedger: { ...(older.tescoPayLedger || {}), ...(newer.tescoPayLedger || {}) },
    deletedEntryIds,
    settingUpdatedAt: mergeSettingTimes(localTimes, cloudTimes),
  };
  // Ordinary settings fields: the later per-field stamp wins, and a field only
  // one side has a stamp for is that side's (an edit, however old, beats a
  // value nobody edited). No stamps at all falls back to the document order
  // the spread above already chose.
  for (const key of new Set([...Object.keys(localSettings), ...Object.keys(cloudSettings)])) {
    if (SETTINGS_WITH_OWN_RULE.has(key)) continue;
    const localAt = Date.parse(localTimes[key] || '');
    const cloudAt = Date.parse(cloudTimes[key] || '');
    if (!Number.isFinite(localAt) && !Number.isFinite(cloudAt)) continue;
    const fromLocal = Number.isFinite(localAt) && (!Number.isFinite(cloudAt) || localAt > cloudAt);
    const winner = fromLocal ? localSettings : cloudSettings;
    if (Object.prototype.hasOwnProperty.call(winner, key)) merged[key] = winner[key];
    else delete merged[key];
  }
  return merged;
}

/** Merge two full state documents into one raw state object (unvalidated -
 *  callers run it through validateState() before adopting). */
/** Union one id-keyed Tesco collection (shifts / payslips) with LWW per id,
 *  dropping tombstones. Mirrors mergeEntries, minus the entry-shape rules. */
function mergeTescoList(localList, cloudList, deleted) {
  const byId = new Map();
  for (const item of localList || []) if (item && item.id) byId.set(item.id, item);
  for (const item of cloudList || []) {
    if (!item || !item.id) continue;
    const existing = byId.get(item.id);
    if (!existing || entryVersion(item) > entryVersion(existing)) byId.set(item.id, item);
  }
  return [...byId.values()].filter(item => !deleted.has(item.id));
}

/** Tesco Pay: union shifts + payslips by id, union both tombstone lists.
 *  Rates live under settings.tescoRates and follow the scalar LWW rule. */
function mergeTesco(localTesco, cloudTesco) {
  const empty = { shifts: [], payslips: [], deletedShiftIds: [], deletedPayslipIds: [] };
  const local = localTesco && typeof localTesco === 'object' ? localTesco : empty;
  const cloud = cloudTesco && typeof cloudTesco === 'object' ? cloudTesco : empty;
  const deletedShiftIds = unionIds(local.deletedShiftIds, cloud.deletedShiftIds);
  const deletedPayslipIds = unionIds(local.deletedPayslipIds, cloud.deletedPayslipIds);
  return {
    shifts: mergeTescoList(local.shifts, cloud.shifts, new Set(deletedShiftIds)),
    payslips: mergeTescoList(local.payslips, cloud.payslips, new Set(deletedPayslipIds)),
    deletedShiftIds,
    deletedPayslipIds,
  };
}

export function mergeStates(local, cloud) {
  // Tolerate a missing or non-object document on either side: a merge that
  // throws here takes every subsequent sync down with it, and the cloud copy
  // can legitimately be absent (first push) or unreadable.
  const mine = local && typeof local === 'object' && !Array.isArray(local) ? local : {};
  const theirs = cloud && typeof cloud === 'object' && !Array.isArray(cloud) ? cloud : {};
  const localTime = Date.parse(mine.lastLocalChangeAt || '');
  const cloudTime = Date.parse(theirs.lastLocalChangeAt || '');
  const cloudFresher = Number.isFinite(cloudTime) && (!Number.isFinite(localTime) || cloudTime > localTime);
  const deletedIds = new Set(unionIds(mine.settings?.deletedEntryIds, theirs.settings?.deletedEntryIds));
  const mergedEntries = mergeEntries(mine.entries, theirs.entries, deletedIds);
  // Chronological order, the one sortedView() uses. A merge appends the other
  // side's entries after the local ones, and computeBalance()'s sparkline walks
  // the array from the end assuming the newest dates are there.
  mergedEntries.sort((a, b) => String(a.date || '').localeCompare(String(b.date || ''))
    || String(a.createdAt || '').localeCompare(String(b.createdAt || ''))
    || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const merged = {
    ...mine,
    entries: mergedEntries,
    settings: mergeSettings(mine.settings || {}, theirs.settings || {}, cloudFresher),
    tesco: mergeTesco(mine.tesco, theirs.tesco),
    lastLocalChangeAt: maxIso(mine.lastLocalChangeAt, theirs.lastLocalChangeAt),
    localResetAt: maxIso(mine.localResetAt, theirs.localResetAt),
    schemaVersion: 2,
  };
  return merged;
}
