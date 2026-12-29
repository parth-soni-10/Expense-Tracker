/* ============================================================
   The settings shape - one description of every field the
   ledger document's settings block can hold.

   seed.js builds SEED_SETTINGS from these defaults, storage.js
   normalizes every field the document loads, netlify/functions/
   sync.mjs validates an incoming copy against the same list, and
   app.js edits only fields named here. A field added to one of
   those places alone fails scripts/test-settings-shape.mjs.

   `seed: true` means the default is part of SEED_SETTINGS (the
   fresh-document defaults). `optional: true` means a document
   without the key keeps it absent rather than gaining a default.
   ============================================================ */

export const VOUCHER_LIMIT_DEFAULT = 7.5;
export const VOUCHER_LIMIT_MIN = 1;
export const VOUCHER_LIMIT_MAX = 1000;
// Manager pay per hour is added on top of a shift's base rate when the shift is
// marked as manager. 0 means "not set", and the Settings box shows it blank.
export const MANAGER_PAY_MAX = 1000;

// One default object for the active gift-card setting and one for the holiday
// balance. storage.js, app.js and tesco-pay.js read these same objects.
export const GIFT_CARD_DEFAULT = Object.freeze({ last4: '', since: '' });
export const HOLIDAY_DEFAULT = Object.freeze({ anchorDate: '', anchorHours: 0, taken: 0 });

export const SETTINGS_FIELDS = Object.freeze({
  monthlyBudget: Object.freeze({ default: 1100, seed: true }),
  currency: Object.freeze({ default: '€', seed: true }),
  // Hourly base pay used for the Tesco holiday Income KPI. 0 means "not set"
  // and shows a prompt in Settings instead of a made-up figure. It mirrors the
  // rate in force today for older readers; every calculation reads the dated
  // list below through basePayOn().
  basePay: Object.freeze({ default: 0, seed: true }),
  // The ONE base-pay model: a small append-only list of dated rates,
  // [{ from: 'YYYY-MM-DD', rate: 14.44 }, ...]. basePayOn(date) answers the
  // rate in force on a shift's date for every income figure. The current rate
  // is one entry; next year's rate is simply the next entry.
  basePayRates: Object.freeze({ default: () => [], seed: true }),
  // Extra pay per hour on top of the shift's rate when a shift is a manager
  // shift. 0 means "not set" and adds nothing.
  managerPayPerHour: Object.freeze({ default: 0, seed: true }),
  // When true, every new Tesco shift is marked as manager without ticking it.
  managerPayDefault: Object.freeze({ default: false, seed: true }),
  // Saved weekly repeats for Tesco shifts: { id, weekdays, start, end, note,
  // manager, from, until, createdAt }. The shifts they produce are real rows in
  // state.tesco.shifts.
  tescoRepeats: Object.freeze({ default: () => [], seed: true }),
  // The euro tally above which the vouchers notice appears. 7.5 is the number
  // this was hard-coded to before the setting existed, so an untouched document
  // behaves exactly as it did.
  tescoVoucherLimit: Object.freeze({ default: VOUCHER_LIMIT_DEFAULT, seed: true }),
  // Euro amount of Tesco paper vouchers on hand - never part of any balance.
  tescoVouchers: Object.freeze({ default: 0, seed: true }),
  // The stamp counts behind that total: { '15': n, '25': m, custom: euros }.
  // Kept so the vouchers editor shows the same stamps after a reload; the
  // euro total above stays the one figure every other reader uses.
  tescoVoucherCounts: Object.freeze({ default: () => ({}) }),
  // Cash-on-hand ledger: `cashBase` is the starting cash balance and cash
  // entries (method 'Cash') move it each save. `coins` holds the physical
  // denomination breakdown; `coinsManual` is false once a cash entry has auto-
  // redistributed the breakdown to the fewest-coin combination of the balance.
  cashBase: Object.freeze({ default: 0, seed: true }),
  coinsManual: Object.freeze({ default: true, seed: true }),
  // Per-category monthly targets, keyed by category id.
  categoryBudgets: Object.freeze({ default: () => ({}), seed: true }),
  // Fun income: dated rate steps ({ from, pct }).
  funIncomeRates: Object.freeze({ default: () => [], seed: true }),
  customCategories: Object.freeze({ default: () => [] }),
  customMethods: Object.freeze({ default: () => [] }),
  // `{ [methodId]: true|false }` - whether each method is out of the pickers.
  methodHidden: Object.freeze({ default: () => ({}) }),
  recurring: Object.freeze({ default: () => [] }),
  coins: Object.freeze({ default: () => ({}) }),
  tescoGiftCard: Object.freeze({ default: () => ({ ...GIFT_CARD_DEFAULT }) }),
  lidlGiftCard: Object.freeze({ default: () => ({ ...GIFT_CARD_DEFAULT }) }),
  tescoRates: Object.freeze({ default: () => ({}) }),
  tescoWeekNos: Object.freeze({ default: () => ({}) }),
  tescoHoliday: Object.freeze({ default: () => ({ ...HOLIDAY_DEFAULT }) }),
  tescoPayLedger: Object.freeze({ default: () => ({}) }),
  settingUpdatedAt: Object.freeze({ default: () => ({}) }),
  deletedEntryIds: Object.freeze({ default: () => [], optional: true }),
  onboarded: Object.freeze({ default: false, optional: true }),
});

export const SETTINGS_KEYS = Object.freeze(Object.keys(SETTINGS_FIELDS));

// Keys older builds stored in settings that are no longer part of the shape:
// pinHash is migrated to the device and removed, the opening/checkpoint keys
// are shed, and tourSeen is gone with the walkthrough.
export const LEGACY_SETTINGS_KEYS = Object.freeze([
  'pinHash', 'accountOpenings', 'giftCardOpenings', 'openingBalance',
  'balanceCheckpoints', 'tourSeen',
]);

/** A fresh copy of one field's default (objects and arrays are never shared). */
export function settingDefault(key) {
  const value = SETTINGS_FIELDS[key].default;
  return typeof value === 'function' ? value() : value;
}
