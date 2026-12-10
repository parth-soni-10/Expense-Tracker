/* ============================================================
   Structural defaults - categories, payment methods, settings.
   Entries start empty; populate via the app or import a JSON file.
   ============================================================ */

export const CATEGORIES = [
  { id: 'gro',     label: 'Groceries' },
  { id: 'travel',  label: 'Travel' },
  { id: 'misc',    label: 'Misc' },
  { id: 'rent',    label: 'Rent' },
  { id: 'GC',      label: 'Gift cards' },
];

export const METHODS = [
  { id: 'AIB',     label: 'AIB bank' },
  { id: 'Revolut', label: 'Revolut Main' },
  { id: 'RS',      label: 'Revolut Savings' },
  { id: 'TG',      label: 'TG · Tesco' },
  { id: 'LG',      label: 'LG · Lidl' },
  { id: 'AG',      label: 'AG · Aldi' },
  { id: 'Cash',    label: 'Cash on hand' },
  { id: 'FunIncome', label: 'Fun income' },
];

/* The app's tabs, in canonical order. One source of truth: app.js routes the
   screen with it. */
// The cadences a recurring schedule may declare. One list for the device's
// validator (storage.js) and for the cloud's (netlify/functions/sync.mjs): a
// schedule the app offers to create must never be one the server refuses on
// the way back down, and a list that exists twice is a list that drifts.
export const RECURRING_FREQUENCIES = ['daily', 'weekly', 'fortnightly', 'monthly', 'yearly'];

export const TABS = ['dashboard', 'add', 'history', 'balances', 'tesco', 'insights'];

/* The Tesco paper-voucher alert threshold, in euros: the tally above which the
   dashboard notice appears and the voucher pill turns red. The user's own value
   lives in `settings.tescoVoucherLimit` and is edited in the vouchers settings
   (menu → Tesco vouchers). These bounds are the validator's on the device and
   the fallback's in the screen, so a missing or unusable value can never leave
   the app without a number to compare against. */
export const VOUCHER_LIMIT_DEFAULT = 7.5;
export const VOUCHER_LIMIT_MIN = 1;
export const VOUCHER_LIMIT_MAX = 1000;

export const SEED_SETTINGS = {
  monthlyBudget: 1100,
  currency: '€',
  // The euro tally above which the vouchers notice appears. 7.5 is the number
  // this was hard-coded to before the setting existed, so an untouched document
  // behaves exactly as it did.
  tescoVoucherLimit: VOUCHER_LIMIT_DEFAULT,
  // Euro amount of Tesco paper vouchers on hand - never part of any balance.
  tescoVouchers: 0,
  // Cash-on-hand ledger: `cashBase` is the starting cash balance and cash
  // entries (method 'Cash') move it each save. `coins` holds the physical
  // denomination breakdown; `coinsManual` is false once a cash entry has auto-
  // redistributed the breakdown to the fewest-coin combination of the balance.
  cashBase: 0,
  coinsManual: true,
  // Per-category monthly targets, keyed by category id. Optional: a category
  // without a target is simply not constrained. Spending over a target turns
  // the category's bar and callout red.
  categoryBudgets: {},
  // Fun income: dated rate steps ({ from, pct }). The rate on a date is the
  // latest step on or before it, 1% when there is none. See app.js (funIncome).
  funIncomeRates: [],
};
