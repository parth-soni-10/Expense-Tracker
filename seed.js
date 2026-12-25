/* ============================================================
   Structural defaults - categories, payment methods, settings.
   Entries start empty; populate via the app or import a JSON file.
   ============================================================ */
import { SETTINGS_FIELDS, SETTINGS_KEYS, settingDefault } from './settings-shape.js';
export { VOUCHER_LIMIT_DEFAULT, VOUCHER_LIMIT_MIN, VOUCHER_LIMIT_MAX, MANAGER_PAY_MAX } from './settings-shape.js';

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
   the app without a number to compare against. They live in settings-shape.js
   with the rest of the settings description and are re-exported here. */

// The fresh-document settings defaults, built from the one shape description
// (settings-shape.js). Only the fields marked `seed` belong here.
export const SEED_SETTINGS = Object.freeze(Object.fromEntries(
  SETTINGS_KEYS.filter(key => SETTINGS_FIELDS[key].seed).map(key => [key, settingDefault(key)]),
));
