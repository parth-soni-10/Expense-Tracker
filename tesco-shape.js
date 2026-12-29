/* ============================================================
   Shared Tesco Pay shape constants.

   One description for the clock-time shape, row caps and rate
   bounds. storage.js (the device validator), tesco-pay.js (the
   engine) and netlify/functions/sync.mjs (the cloud validator)
   all import from here, so a bound or regex cannot drift between
   the client and the server. This module has no imports.
   ============================================================ */

// A clock time in a stored shift or a repeated rule.
export const TESCO_TIME_RE = /^(\d{1,2}):(\d{2})$/;

// Row caps for the two Tesco tables. The tombstone cap is big enough for
// "Delete all weeks" to record every row of both tables at once.
export const TESCO_MAX_SHIFTS = 2000;
export const TESCO_MAX_PAYSLIPS = 500;
export const TESCO_MAX_TOMBSTONES = TESCO_MAX_SHIFTS + TESCO_MAX_PAYSLIPS;

// One shift with clock times is at most a day (08:00 to 08:00 is 24 hours).
// A booked week off has hours and no times and keeps its larger 168-hour bound.
export const MAX_SHIFT_HOURS = 24;

// Bounds for the editable Tesco Pay rate scalars in settings.tescoRates.
export const TESCO_RATE_BOUNDS = Object.freeze({
  normal: [1, 100], specialMultiplier: [1, 4], pensionPct: [0, 20],
  payeCredit: [0, 500], payeCutoff: [10, 5000], payeRateLow: [0, 60],
  payeRateHigh: [0, 90], prsiRate: [0, 20],
});
