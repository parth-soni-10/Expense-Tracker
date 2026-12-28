/* ============================================================
   Function v2 - cloud sync proxy for cents, bundled into the Worker.

   Holds the ledger's JSON document in the deployment's durable store
   (a KV namespace on Cloudflare) and mirrors it
   into a configured GitHub repo. Gated by an admin password sent via
   the X-Cents-Password header; the PAT itself lives only in this
   function's environment, never in the client bundle. lib/cloud.mjs
   owns the storage model (primary, mirror, version tokens, migration),
   including the order of the two writes: the store commits first and the
   GitHub mirror follows it, handed to this request's waitUntil so a save
   never waits on a code host that is only keeping a spare copy.

   Required env var:
     APP_PASSWORD    any string the client sends in X-Cents-Password
                     (must be at least 8 characters)

   The GitHub mirror is optional, and these five are what configure it. It is
   off unless a token AND both repo coordinates are present (lib/gh.mjs's
   mirrorConfigured), and a deployment that sets none of them has no mirror
   rather than a broken one: the document still lives in KV, and every answer
   names the mirror's own state (`mirrorConfigured: false`, verdict
   `unconfigured`) so the Data menu can say so. Nothing here refuses a read or
   a save for want of a mirror:
     GITHUB_TOKEN    fine-grained PAT, repo contents: read+write
     REPO_OWNER      e.g. "yourname"
     REPO_NAME       e.g. "cents-data"
     REPO_BRANCH     default "main"
     REPO_FILE       default "data.json"

   One deployment has one ledger document, one password (APP_PASSWORD)
   and one mirror file (data.json).

   Auth hardening:
     * the resolved password is compared in constant time.
     * Failed attempts are throttled per client IP (in-memory,
       best-effort - resets on cold start) and each failure sleeps
       500ms to slow brute force.
     * CORS reflects the request Origin (with Vary) instead of
       granting every origin - cross-origin clients still work,
       but the blanket '*' is gone.

   The mirror gap. lib/cloud.mjs owns the ledger document in the durable
   store and mirrors it to GitHub, and it compares the two after every save -
   the record's version token against the repo blob's own bytes - because a
   mirror that failed is logged rather than returned (a code host must not fail
   somebody's save). This function is where that verdict becomes visible:

     GET            answers with the verdict the last save recorded, plus
                    whether a mirror exists at all (mirrorConfigured). Costs
                    nothing: it rides along with the record the read already
                    returned.
     GET ?mirror=1  measures it now - the record against the blob - and answers
                    with the verdict ALONE, no document. This is what the
                    app's Data screen asks for, so opening that screen cannot
                    cost a re-download of the ledger.
     PUT            answers with the verdict when this deployment could reach
                    one before answering (a host with no waitUntil: local runs,
                    the tests). On a real deployment the mirror write and its
                    check are handed to waitUntil, so `mirror` is null there -
                    which means "not measured yet", never "in sync".
   ============================================================ */

import { RECURRING_FREQUENCIES, METHODS } from '../../seed.js';
import { SETTINGS_KEYS } from '../../settings-shape.js';
// The money rules the client validates with: one module, so the device and the
// cloud cannot round a figure differently (see money.js).
import { MAX_ENTRY_AMOUNT as MAX_AMOUNT, roundMoney } from '../../money.js';
import { safeEqual, createFailureThrottle } from './lib/auth.mjs';
import { ghConfig, mirrorConfigured } from './lib/gh.mjs';
import { readCloudDoc, writeCloudDoc, mirrorGap, CloudError } from './lib/cloud.mjs';

function corsHeaders(request) {
  const origin = request.headers.get('origin');
  const cors = {
    // These headers belong here: a cross-origin endpoint is preflighted, and
    // omitting one made sync work only when the endpoint was on this origin.
    // Same list as setup-token.
    'Access-Control-Allow-Headers': 'Content-Type, X-Cents-Password, X-Cents-Setup-Token',
    'Access-Control-Allow-Methods': 'GET, PUT, POST, OPTIONS',
    'Access-Control-Max-Age': '86400',
    'Cache-Control': 'no-store',
  };
  if (origin) { cors['Access-Control-Allow-Origin'] = origin; cors['Vary'] = 'Origin'; }
  return cors;
}

const ok = (body, status = 200, cors = {}) => new Response(
  typeof body === 'string' ? body : JSON.stringify(body),
  { status, headers: { 'Content-Type': 'application/json', ...cors } },
);
const err = (msg, status = 400, cors = {}) => ok({ error: msg, code: status }, status, cors);


// Netlify's hard cap for synchronous function request payloads is 6 MB, so
// the platform rejects anything larger regardless of this guard. 5 MB was
// too tight for a couple of 2 MB base64 audio notes; 6 MB is the real ceiling.
const MAX_BODY_BYTES = 6 * 1024 * 1024;
const MAX_ENTRIES = 10000;
const VALID_TYPES = new Set(['expense', 'credit', 'transfer', 'note']);
// The built-in payment methods, taken from the list the CLIENT ships (seed.js)
// rather than typed out again here. Typed out, the two drifted: 'FunIncome' - a
// method a "fun income" note creates on the phone - was missing from this list,
// so a ledger holding one was refused with a 400 while the phone took it, and
// every save reported a sync failure for a valid ledger. User-added ids
// (settings.customMethods) are merged per request, the same way custom
// categories are, and they are what the entries are then checked against.
const BASE_METHODS = METHODS.map(method => method.id);
const BASE_CATEGORIES = new Set(['gro', 'travel', 'misc', 'rent', 'GC']);
const BALANCE_METHODS = ['AIB', 'Revolut', 'RS', 'TG', 'LG', 'AG'];
// The €5-and-smaller rows the cash breakdown offers today, plus the €50/€20/€10
// keys older documents still carry. The client drops those three on load (the
// rows are gone), but the cloud must still read and accept a copy that has
// them: rejecting the whole document reported it as malformed and left the
// existing ledger unreadable and unsaveable.
const VALID_COIN_KEYS = new Set(['50', '20', '10', '5', '2', '1', '0.5', '0.2', '0.1', '0.05']);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
// The Tesco Pay tab's own bounds (storage.js). A payload above them would be
// trimmed by the client on the next load, so it is refused here instead of
// being stored as a document every device then quietly rewrites.
const TESCO_MAX_SHIFTS = 2000;
const TESCO_MAX_PAYSLIPS = 500;
const TESCO_MAX_TOMBSTONES = TESCO_MAX_SHIFTS + TESCO_MAX_PAYSLIPS;
const TESCO_TIME_RE = /^(\d{1,2}):(\d{2})$/;
const MAX_SHIFT_HOURS = 24;

// In-memory sliding-window throttle: 15 failed auth attempts per IP per 5 min.
const failureThrottle = createFailureThrottle({ windowMs: 5 * 60 * 1000, max: 15 });

function validLegacyBalanceMap(value) {
  if (value == null) return true;
  if (typeof value !== 'object' || Array.isArray(value)) return false;
  return Object.entries(value).every(([methodId, rawBalance]) => {
    const balance = Number(rawBalance);
    return BALANCE_METHODS.includes(methodId)
      && Number.isFinite(balance)
      && Math.abs(balance) <= MAX_AMOUNT
      && roundMoney(balance) === balance;
  });
}

function validDate(date) {
  if (typeof date !== 'string' || !DATE_RE.test(date)) return false;
  const [year, month, day] = date.split('-').map(Number);
  const parsed = new Date(`${date}T00:00:00Z`);
  return Number.isFinite(parsed.getTime())
    && parsed.getUTCFullYear() === year
    && parsed.getUTCMonth() + 1 === month
    && parsed.getUTCDate() === day;
}

function validCheckpoint(point) {
  const balance = Number(point?.balance);
  return !!point && typeof point === 'object' && !Array.isArray(point)
    && validDate(point.date)
    && Number.isFinite(balance)
    && Math.abs(balance) <= MAX_AMOUNT
    && roundMoney(balance) === balance
    && (point.at == null || (typeof point.at === 'string' && point.at.length <= 100 && Number.isFinite(Date.parse(point.at))));
}
function validMutationHistory(history, entry, allowedCategoryIds, allowedMethodIds) {
  if (history == null) return true;
  if (!Array.isArray(history) || history.length > 1000) return false;
  let previousAt = 0;
  for (const point of history) {
    const at = Date.parse(point?.at);
    const createdAt = Date.parse(point?.createdAt);
    const amount = Number(point?.amount);
    if (!point || typeof point !== 'object' || Array.isArray(point)
      || typeof point.at !== 'string' || point.at.length > 100
      || typeof point.createdAt !== 'string' || point.createdAt.length > 100
      || !Number.isFinite(at) || !Number.isFinite(createdAt) || at > Date.now() || createdAt > at
      || (previousAt > 0 && at <= previousAt)
      || (entry?.createdAt != null && Date.parse(entry.createdAt) !== createdAt)
      || !validDate(point.date) || !VALID_TYPES.has(point.type)
      || !allowedMethodIds.has(point.method) || !allowedCategoryIds.has(point.category)
      || !Number.isFinite(amount) || amount < 0
      || amount > MAX_AMOUNT || roundMoney(amount) !== amount
      || (point.type === 'note' && amount !== 0)) return false;
    previousAt = at;
  }
  // Mutation history without an updatedAt marker is detached from the current
  // entry and cannot be applied safely by the client.
  if (history.length > 0 && (entry?.updatedAt == null || entry?.createdAt == null)) return false;
  // When there IS a history, the current updatedAt must identify its latest
  // mutation. An entry carrying updatedAt with NO history is an older save
  // shape: it cannot be applied as an edit either, and the client's
  // validateEntry drops the dangling updatedAt on load. Accepting it here keeps
  // that old copy syncable instead of refusing the whole document - one rule
  // on both sides: updatedAt survives only when it matches the end of history.
  if (entry?.updatedAt != null && history.length > 0 && Date.parse(entry.updatedAt) !== previousAt) return false;
  return true;
}

function validTescoTime(value) {
  const m = TESCO_TIME_RE.exec(value);
  return !!m && Number(m[1]) <= 23 && Number(m[2]) <= 59;
}

/** A stored Tesco row's stamp: absent, or a parseable ISO string. */
function validStamp(value) {
  return value == null || (typeof value === 'string' && value.length <= 100 && Number.isFinite(Date.parse(value)));
}

/**
 * The Tesco Pay block, checked to the same shape the client's normalizeTesco
 * keeps. It used to be passed straight through: `content.tesco` could be any
 * JSON at all, so a bad payload became the document every device downloaded,
 * and the client's validator then trimmed it row by row with no message.
 * Absent is valid (a ledger with no Tesco rows), and unknown keys still pass
 * through, so a valid payload from an older client keeps working.
 */
function validIncomingTesco(tesco) {
  if (tesco == null) return true;
  if (typeof tesco !== 'object' || Array.isArray(tesco)) return false;
  const lists = ['shifts', 'payslips', 'deletedShiftIds', 'deletedPayslipIds'];
  for (const key of lists) {
    if (tesco[key] != null && !Array.isArray(tesco[key])) return false;
  }
  const shifts = tesco.shifts || [];
  const payslips = tesco.payslips || [];
  const shiftDeletes = tesco.deletedShiftIds || [];
  const payslipDeletes = tesco.deletedPayslipIds || [];
  if (shifts.length > TESCO_MAX_SHIFTS || payslips.length > TESCO_MAX_PAYSLIPS
    || shiftDeletes.length > TESCO_MAX_TOMBSTONES || payslipDeletes.length > TESCO_MAX_TOMBSTONES) return false;
  const shiftIds = new Set();
  for (const shift of shifts) {
    if (!shift || typeof shift !== 'object' || Array.isArray(shift)) return false;
    if (typeof shift.id !== 'string' || !shift.id || shift.id.length > 200 || shiftIds.has(shift.id)) return false;
    shiftIds.add(shift.id);
    if (!validDate(shift.date)) return false;
    const start = shift.start == null ? '' : shift.start;
    const end = shift.end == null ? '' : shift.end;
    if (typeof start !== 'string' || typeof end !== 'string') return false;
    if ((start !== '' && !validTescoTime(start)) || (end !== '' && !validTescoTime(end))) return false;
    // Both clock times, or neither: one of the pair can never price a shift.
    if ((start === '') !== (end === '')) return false;
    const hasTimes = start !== '';
    const hasHours = shift.hours != null;
    if (!hasTimes && !hasHours) return false;
    if (hasHours) {
      const hours = Number(shift.hours);
      if (!Number.isFinite(hours) || hours < 0 || hours > 168) return false;
      // A row with clock times is one shift, and a shift longer than a day is
      // not a shift (08:00 to 08:00 is 24 h). A row with hours and no times is
      // a booked week off, which can legitimately state up to a week.
      if (hasTimes && hours > MAX_SHIFT_HOURS) return false;
    }
    for (const moneyKey of ['gross', 'rate', 'bankPay', 'baseRate', 'lockedGross']) {
      if (shift[moneyKey] == null) continue;
      const money = Number(shift[moneyKey]);
      if (!Number.isFinite(money) || money < 0 || money > 100000) return false;
    }
    if (shift.lockedAt != null && !(typeof shift.lockedAt === 'string' && validDate(shift.lockedAt))) return false;
    if (shift.payNote != null && (typeof shift.payNote !== 'string' || shift.payNote.length > 120)) return false;
    if (shift.note != null && (typeof shift.note !== 'string' || shift.note.length > 120)) return false;
    if (shift.special != null && typeof shift.special !== 'boolean') return false;
    if (shift.manager != null && typeof shift.manager !== 'boolean') return false;
    if (!validStamp(shift.createdAt) || !validStamp(shift.updatedAt)) return false;
  }
  const payslipIds = new Set();
  for (const payslip of payslips) {
    if (!payslip || typeof payslip !== 'object' || Array.isArray(payslip)) return false;
    if (typeof payslip.id !== 'string' || !payslip.id || payslip.id.length > 200 || payslipIds.has(payslip.id)) return false;
    payslipIds.add(payslip.id);
    if (!validDate(payslip.weekStart)) return false;
    if (payslip.weekNo != null) {
      const weekNo = Number(payslip.weekNo);
      if (!Number.isInteger(weekNo) || weekNo < 1 || weekNo > 53) return false;
    }
    for (const moneyKey of ['paye', 'usc', 'prsi', 'futureFund', 'bankPay']) {
      if (payslip[moneyKey] == null) continue;
      const money = Number(payslip[moneyKey]);
      if (!Number.isFinite(money) || Math.abs(money) > 100000) return false;
    }
    if (!validStamp(payslip.createdAt) || !validStamp(payslip.updatedAt)) return false;
  }
  for (const id of [...shiftDeletes, ...payslipDeletes]) {
    if (typeof id !== 'string' || !id || id.length > 200) return false;
  }
  return true;
}

// One validator per settings field, keyed by the names in settings-shape.js.
// validIncomingSettings walks the schema's own list, so a field added to the
// shape must get a check here or test-settings-shape fails.
function plainSettingObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

const TESCO_RATE_BOUNDS = Object.freeze({
  normal: [1, 100], specialMultiplier: [1, 4], pensionPct: [0, 20],
  payeCredit: [0, 500], payeCutoff: [10, 5000], payeRateLow: [0, 60],
  payeRateHigh: [0, 90], prsiRate: [0, 20],
});

const validGiftCardSetting = (value) => {
  if (!plainSettingObject(value)) return false;
  const { last4, since } = value;
  if (last4 != null && (typeof last4 !== 'string' || last4.length > 4)) return false;
  if (since != null && (typeof since !== 'string' || since.length > 10)) return false;
  return true;
};

const SETTING_CHECKS = Object.freeze({
  monthlyBudget(value) {
    return Number.isFinite(Number(value)) && Number(value) >= 0 && Number(value) <= MAX_AMOUNT
      && roundMoney(Number(value)) === Number(value);
  },
  currency(value) {
    return typeof value === 'string' && value.length >= 1 && value.length <= 8;
  },
  basePay(value) {
    return Number.isFinite(Number(value)) && Number(value) >= 0 && Number(value) <= MAX_AMOUNT
      && roundMoney(Number(value)) === Number(value);
  },
  basePayRates(value) {
    if (!Array.isArray(value) || value.length > 1000) return false;
    const dates = new Set();
    for (const entry of value) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
      if (!validDate(entry.from) || dates.has(entry.from)) return false;
      dates.add(entry.from);
      const rate = Number(entry.rate);
      if (!Number.isFinite(rate) || rate < 0 || rate > MAX_AMOUNT || roundMoney(rate) !== rate) return false;
    }
    return true;
  },
  managerPayPerHour(value) {
    return Number.isFinite(Number(value)) && Number(value) >= 0 && Number(value) <= 1000
      && roundMoney(Number(value)) === Number(value);
  },
  managerPayDefault(value) {
    return typeof value === 'boolean';
  },
  tescoVoucherLimit(value) {
    const limit = Number(value);
    return Number.isFinite(limit) && limit >= 1 && limit <= 1000 && roundMoney(limit) === limit;
  },
  tescoVouchers(value) {
    const vouchers = Number(value);
    return Number.isFinite(vouchers) && vouchers >= 0 && vouchers <= MAX_AMOUNT
      && roundMoney(vouchers) === vouchers;
  },
  tescoVoucherCounts(value) {
    if (!plainSettingObject(value)) return false;
    for (const [key, raw] of Object.entries(value)) {
      if (key === '15' || key === '25') {
        if (!Number.isInteger(Number(raw)) || Number(raw) < 0 || Number(raw) > MAX_AMOUNT) return false;
      } else if (key === 'custom') {
        const n = Number(raw);
        if (!Number.isFinite(n) || n < 0 || n > MAX_AMOUNT || roundMoney(n) !== n) return false;
      } else return false;
    }
    return true;
  },
  cashBase(value) {
    const n = Number(value);
    return Number.isFinite(n) && Math.abs(n) <= MAX_AMOUNT;
  },
  coinsManual(value) {
    return typeof value === 'boolean';
  },
  categoryBudgets(value, ctx) {
    if (!plainSettingObject(value)) return false;
    for (const [categoryId, raw] of Object.entries(value)) {
      if (!ctx.allowedCategoryIds.has(categoryId)) return false;
      const amount = Number(raw);
      if (!Number.isFinite(amount) || amount < 0 || amount > MAX_AMOUNT || roundMoney(amount) !== amount) return false;
    }
    return true;
  },
  funIncomeRates(value) {
    if (!Array.isArray(value) || value.length > 1000) return false;
    for (const step of value) {
      if (!step || typeof step !== 'object' || Array.isArray(step)) return false;
      const pct = Number(step.pct);
      if (!validDate(step.from) || !Number.isFinite(pct) || pct < 0 || pct > 100) return false;
    }
    return true;
  },
  customCategories(value, ctx) {
    if (!Array.isArray(value) || value.length > 100) return false;
    const ids = new Set();
    for (const category of value) {
      if (!category || typeof category !== 'object' || typeof category.id !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/i.test(category.id)
        || category.id.length > 80 || ids.has(category.id) || BASE_CATEGORIES.has(category.id)
        || typeof category.label !== 'string' || category.label.trim().length < 1 || category.label.length > 80) return false;
      ids.add(category.id);
      ctx.allowedCategoryIds.add(category.id);
    }
    return true;
  },
  // User-added payment methods, checked to the same shape the client's
  // normalizeCustomMethods keeps: a slug id, a label, no collision with a
  // built-in id (compared case-insensitively, because the add flow slugs to
  // lower case while the built-ins are mixed case), and no duplicates.
  customMethods(value, ctx) {
    if (!Array.isArray(value) || value.length > 100) return false;
    const baseIds = new Set(BASE_METHODS.map(id => id.toLowerCase()));
    const ids = new Set();
    for (const method of value) {
      if (!method || typeof method !== 'object' || typeof method.id !== 'string'
        || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/i.test(method.id) || method.id.length > 80
        || ids.has(method.id.toLowerCase()) || baseIds.has(method.id.toLowerCase())
        || typeof method.label !== 'string' || method.label.trim().length < 1 || method.label.length > 80) return false;
      ids.add(method.id.toLowerCase());
      ctx.allowedMethodIds.add(method.id);
    }
    return true;
  },
  methodHidden(value, ctx) {
    if (!plainSettingObject(value)) return false;
    for (const [id, hidden] of Object.entries(value)) {
      if (!ctx.allowedMethodIds.has(id) || typeof hidden !== 'boolean') return false;
    }
    return true;
  },
  recurring(value, ctx) {
    if (!Array.isArray(value) || value.length > 500) return false;
    const ids = new Set();
    for (const recurring of value) {
      const amount = Number(recurring?.amount);
      if (!recurring || typeof recurring !== 'object' || typeof recurring.id !== 'string' || recurring.id.length === 0 || recurring.id.length > 200 || ids.has(recurring.id)
        || !['expense', 'credit'].includes(recurring.type) || !ctx.allowedMethodIds.has(recurring.method)
        || !ctx.allowedCategoryIds.has(recurring.category)
        || !validDate(recurring.nextDate) || !RECURRING_FREQUENCIES.includes(recurring.frequency)
        || !Number.isFinite(amount) || amount <= 0 || amount > MAX_AMOUNT || roundMoney(amount) !== amount
        || !Number.isInteger(Number(recurring.dayOfMonth)) || Number(recurring.dayOfMonth) < 1 || Number(recurring.dayOfMonth) > 31
        || typeof recurring.details !== 'string' || recurring.details.length > 5000
        || (recurring.note != null && (typeof recurring.note !== 'string' || recurring.note.length > 10000))) return false;
      ids.add(recurring.id);
    }
    return true;
  },
  coins(value) {
    if (!plainSettingObject(value)) return false;
    for (const [key, count] of Object.entries(value)) {
      if (!VALID_COIN_KEYS.has(key) || !Number.isInteger(Number(count)) || Number(count) < 0 || Number(count) > MAX_AMOUNT) return false;
    }
    return true;
  },
  tescoGiftCard: validGiftCardSetting,
  lidlGiftCard: validGiftCardSetting,
  tescoRates(value) {
    if (!plainSettingObject(value)) return false;
    for (const [key, raw] of Object.entries(value)) {
      const bounds = TESCO_RATE_BOUNDS[key];
      if (!bounds) continue; // unknown keys are dropped by the client's normalizer
      const n = Number(raw);
      if (!Number.isFinite(n) || n < bounds[0] || n > bounds[1]) return false;
    }
    return true;
  },
  tescoWeekNos(value) {
    if (!plainSettingObject(value)) return false;
    const entries = Object.entries(value);
    if (entries.length > 400) return false;
    for (const [weekStart, raw] of entries) {
      const no = Number(raw);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(weekStart) || !Number.isFinite(no) || Math.trunc(no) < 1 || Math.trunc(no) > 53) return false;
    }
    return true;
  },
  tescoHoliday(value) {
    if (!plainSettingObject(value)) return false;
    if (value.anchorDate != null && (typeof value.anchorDate !== 'string' || value.anchorDate.length > 10
      || (value.anchorDate !== '' && !validDate(value.anchorDate)))) return false;
    for (const field of ['anchorHours', 'taken']) {
      if (value[field] == null) continue;
      const hours = Number(value[field]);
      if (!Number.isFinite(hours) || hours < 0 || hours > 1000) return false;
    }
    if (value.rowHours != null) {
      if (!plainSettingObject(value.rowHours)) return false;
      for (const [key, raw] of Object.entries(value.rowHours)) {
        const hours = Number(raw);
        if (typeof key !== 'string' || key.length > 200 || !/^(credit|weekOff):/.test(key)
          || !Number.isFinite(hours) || hours < 0 || hours > 1000) return false;
      }
    }
    return true;
  },
  tescoRepeats(value) {
    if (!Array.isArray(value) || value.length > 50) return false;
    const ids = new Set();
    for (const rule of value) {
      if (!plainSettingObject(rule)) return false;
      if (typeof rule.id !== 'string' || !rule.id || rule.id.length > 200 || ids.has(rule.id)) return false;
      ids.add(rule.id);
      if (!Array.isArray(rule.weekdays) || rule.weekdays.length < 1 || rule.weekdays.length > 7) return false;
      const days = new Set();
      for (const day of rule.weekdays) {
        const n = Number(day);
        if (!Number.isInteger(n) || n < 0 || n > 6 || days.has(n)) return false;
        days.add(n);
      }
      if (typeof rule.start !== 'string' || !validTescoTime(rule.start)) return false;
      if (typeof rule.end !== 'string' || !validTescoTime(rule.end)) return false;
      if (!validDate(rule.from) || !validDate(rule.until) || rule.until < rule.from) return false;
      if (rule.note != null && (typeof rule.note !== 'string' || rule.note.length > 120)) return false;
      if (rule.manager != null && typeof rule.manager !== 'boolean') return false;
      if (!validStamp(rule.createdAt)) return false;
    }
    return true;
  },
  tescoPayLedger(value) {
    if (!plainSettingObject(value)) return false;
    const entries = Object.entries(value);
    if (entries.length > 520) return false;
    for (const [date, mark] of entries) {
      if (!validDate(date) || !plainSettingObject(mark)) return false;
      const amount = Number(mark.amount);
      if (typeof mark.id !== 'string' || !mark.id || mark.id.length > 200
        || !Number.isFinite(amount) || amount <= 0 || amount > MAX_AMOUNT || roundMoney(amount) !== amount
        || (mark.by != null && mark.by !== 'fill')) return false;
    }
    return true;
  },
  settingUpdatedAt(value) {
    if (!plainSettingObject(value)) return false;
    for (const [key, stamp] of Object.entries(value)) {
      if (typeof key !== 'string' || !key || key.length > 60) return false;
      if (typeof stamp !== 'string' || stamp.length > 40 || !Number.isFinite(Date.parse(stamp))) return false;
    }
    return true;
  },
  deletedEntryIds(value) {
    if (!Array.isArray(value) || value.length > 50000) return false;
    return value.every(id => typeof id === 'string' && id.length > 0 && id.length <= 200);
  },
  onboarded(value) {
    return typeof value === 'boolean';
  },
});

export const SETTING_CHECK_KEYS = Object.freeze(Object.keys(SETTING_CHECKS));

function validIncomingSettings(settings) {
  if (settings == null) return true;
  if (typeof settings !== 'object' || Array.isArray(settings)) return false;
  // Unknown settings keys are passed through rather than rejected (matching
  // the client's spread), so a future client-side settings field never breaks
  // every cloud push/pull until the server gains validation for it.
  // Device-only secrets are still always refused.
  if (Object.prototype.hasOwnProperty.call(settings, 'pinHash')) return false;
  // Legacy keys from older builds: accepted (shape-checked) so an old copy
  // still syncs; the client sheds them on load.
  if (!validLegacyBalanceMap(settings.accountOpenings) || !validLegacyBalanceMap(settings.giftCardOpenings)) return false;
  if (settings.openingBalance != null) {
    const openingBalance = Number(settings.openingBalance);
    if (!Number.isFinite(openingBalance) || Math.abs(openingBalance) > MAX_AMOUNT
      || roundMoney(openingBalance) !== openingBalance) return false;
  }
  if (settings.balanceCheckpoints != null) {
    if (typeof settings.balanceCheckpoints !== 'object' || Array.isArray(settings.balanceCheckpoints)) return false;
    for (const [methodId, points] of Object.entries(settings.balanceCheckpoints)) {
      if (!BALANCE_METHODS.includes(methodId) || !Array.isArray(points) || points.length > 1000 || !points.every(validCheckpoint)) return false;
      const dates = new Set(points.map(point => point.date));
      if (dates.size !== points.length) return false;
    }
  }
  const ctx = { allowedCategoryIds: new Set(BASE_CATEGORIES), allowedMethodIds: new Set(BASE_METHODS) };
  // The custom lists first: the rules below read the ids they contribute.
  if (settings.customCategories != null && !SETTING_CHECKS.customCategories(settings.customCategories, ctx)) return false;
  if (settings.customMethods != null && !SETTING_CHECKS.customMethods(settings.customMethods, ctx)) return false;
  // Every field in settings-shape.js is checked here by name. Unknown keys
  // still pass through; a field with no check refuses the copy.
  for (const key of SETTINGS_KEYS) {
    if (key === 'customCategories' || key === 'customMethods') continue;
    if (settings[key] == null) continue;
    const check = SETTING_CHECKS[key];
    if (!check || !check(settings[key], ctx)) return false;
  }
  return true;
}

function validIncomingState(content) {
  if (!content || typeof content !== 'object' || Array.isArray(content) || !Array.isArray(content.entries)
    || !validIncomingSettings(content.settings) || !validIncomingTesco(content.tesco)) return false;
  if (content.entries.length > MAX_ENTRIES) return false;
  const allowedCategoryIds = new Set([
    ...BASE_CATEGORIES,
    ...(Array.isArray(content.settings?.customCategories) ? content.settings.customCategories.map(category => category.id) : []),
  ]);
  // The methods the client will accept for this document: every built-in one,
  // plus the ids this document says the user added. validIncomingSettings has
  // already checked that list's shape.
  const allowedMethodIds = new Set([
    ...BASE_METHODS,
    ...(Array.isArray(content.settings?.customMethods) ? content.settings.customMethods.map(method => method.id) : []),
  ]);
  const ids = new Set();
  const transferGroups = new Map();
  for (const entry of content.entries) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
    const amount = Number(entry.amount);
    const details = entry.details == null ? '' : entry.details;
    const note = entry.note == null ? '' : entry.note;
    if (typeof entry.id !== 'string' || entry.id.length === 0 || entry.id.length > 200 || ids.has(entry.id)) return false;
    ids.add(entry.id);
    if (entry.type === 'transfer' && !entry.transferId) return false;
    if (entry.type === 'note' && amount !== 0) return false;
    if (entry.transferId) {
      if (typeof entry.transferId !== 'string' || entry.transferId.length > 200) return false;
      if (!transferGroups.has(entry.transferId)) transferGroups.set(entry.transferId, []);
      transferGroups.get(entry.transferId).push(entry);
    }
    if (!validDate(entry.date)
      || !VALID_TYPES.has(entry.type)
      || !allowedMethodIds.has(entry.method)
      || !allowedCategoryIds.has(entry.category)
      || Number.isFinite(amount) === false || amount < 0 || amount > MAX_AMOUNT
      || roundMoney(amount) !== amount
      || typeof details !== 'string' || details.length > 5000
      || typeof note !== 'string' || note.length > 10000
      || (entry.createdAt != null && (typeof entry.createdAt !== 'string' || entry.createdAt.length > 100
        || !Number.isFinite(Date.parse(entry.createdAt)) || Date.parse(entry.createdAt) > Date.now()))
      || (entry.updatedAt != null && (typeof entry.updatedAt !== 'string' || entry.updatedAt.length > 100
        || !Number.isFinite(Date.parse(entry.updatedAt)) || Date.parse(entry.updatedAt) > Date.now()
        || (entry.createdAt != null && Date.parse(entry.updatedAt) < Date.parse(entry.createdAt))))
      || !validMutationHistory(entry.mutationHistory, entry, allowedCategoryIds, allowedMethodIds)
       || (entry.audioData != null && (entry.type !== 'note' || typeof entry.audioData !== 'string'
        || !/^data:audio\/[a-z0-9.+-]+;base64,[a-z0-9+/=]+$/i.test(entry.audioData)
        || entry.audioData.length > 2_000_000))
      || (entry.audioType != null && (entry.type !== 'note' || typeof entry.audioType !== 'string' || !/^audio\/[a-z0-9.+-]+$/i.test(entry.audioType)))) return false;
  }
  for (const group of transferGroups.values()) {
    const debit = group.find(entry => entry.type === 'expense');
    const credit = group.find(entry => entry.type === 'credit');
    if (group.length !== 2 || !debit || !credit || debit.amount !== credit.amount
      || debit.date !== credit.date || debit.method === credit.method) return false;
  }
  return true;
}

export default async (request, context) => {
  const cors = corsHeaders(request);
  if (request.method === 'OPTIONS') return ok({}, 200, cors);

  const expected = process.env.APP_PASSWORD;
  if (typeof expected !== 'string' || expected.length < 8) {
    return err('APP_PASSWORD env var is missing or too short (at least 8 characters)', 500, cors);
  }

  const throttle = failureThrottle.check(request);
  if (!throttle.ok) {
    return new Response(JSON.stringify({ error: 'Too many failed attempts - retry later', code: 429 }),
      {
        status: 429,
        headers: {
          'Content-Type': 'application/json',
          'Retry-After': String(throttle.retryAfterSeconds),
          ...cors,
        },
      });
  }
  const got = request.headers.get('x-cents-password') || '';
  if (!safeEqual(got, expected)) {
    throttle.record();
    await new Promise(r => setTimeout(r, 500)); // slow brute force
    return err('Bad app password', 401, cors);
  }

  // No "REPO_OWNER / REPO_NAME must be set" refusal here, deliberately. The
  // mirror is optional (lib/gh.mjs's mirrorConfigured) and every call to it
  // below is already gated on that, so coordinates that are simply absent are
  // the supported "no mirror" shape: the KV record is the only home and the
  // answers say `mirrorConfigured: false` / verdict `unconfigured`. Refusing
  // the whole request instead failed every read and every save of a deployment
  // whose cloud copy was working - and a local run is always that deployment,
  // because `wrangler pages dev` reads .dev.vars but NOT wrangler.toml's
  // [vars], which is how the app's Sync screen came to report
  // "REPO_OWNER / REPO_NAME env vars not set on the function" against a local
  // run that had its KV bound and its password right.
  const config = ghConfig();
  const { branch } = config;

  try {
    // ---------- READ ----------
    if (request.method === 'GET') {
      // The on-demand gap check. Answered before the document is even read,
      // because the caller wants the comparison and not the ledger: the request
      // carries a credential and nothing else.
      if (new URL(request.url).searchParams.get('mirror')) {
        const gap = await mirrorGap('personal', config);
        return ok({ mirror: gap, mirrorConfigured: mirrorConfigured() }, 200, cors);
      }
      const doc = await readCloudDoc('personal', config);
      if (!doc.exists) return ok({ content: null, sha: null, branch, mirror: null, mirrorConfigured: mirrorConfigured() }, 200, cors);
      // The same judgement as before: a document that cannot be parsed (its
      // content stays null) or that the client-side validator would refuse is
      // reported, so the client stops instead of merging half a file.
      const malformed = !validIncomingState(doc.content);
      return ok({
        content: doc.content,
        malformed,
        // Opaque to the client, exactly like the git sha it replaces: it only
        // echoes this back on the next write. See lib/cloud.mjs.
        sha: doc.version,
        branch,
        // Whatever timestamp the store that answered knows. The client stores
        // its edit timestamp in the validated document, so that is the fallback
        // for local-vs-cloud freshness checks.
        lastModifiedAt: doc.updatedAt,
        commitSha: doc.commitSha,
        // The last save's gap verdict (never measured here - a plain read must
        // not cost a GitHub round trip), and whether this deployment has a
        // mirror at all. Both are for the app's Data screen.
        mirror: doc.mirror || null,
        mirrorConfigured: mirrorConfigured(),
        path: config.file,
      }, 200, cors);
    }

    // ---------- WRITE ----------
    if (request.method === 'PUT') {
      const rawBody = await request.text();
      if (new TextEncoder().encode(rawBody).byteLength > MAX_BODY_BYTES) {
        return err('Request body is too large (6 MB limit) - remove audio notes to shrink the cloud copy', 413, cors);
      }
      let body;
      try { body = JSON.parse(rawBody || '{}'); }
      catch { return err('Body is not valid JSON', 400, cors); }

      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return err('Request body must be an object', 400, cors);
      }
      const incoming = body.content;
      // Name the half that was refused: "invalid expense data" sent someone
      // looking at entries when the Tesco rows were the thing that was wrong.
      if (incoming && incoming.tesco != null && !validIncomingTesco(incoming.tesco)) {
        return err('Body.content.tesco contains invalid or excessive Tesco Pay data', 400, cors);
      }
      if (!validIncomingState(incoming)) {
        return err('Body.content contains invalid or excessive expense data', 400, cors);
      }

      const sha = body.sha == null || body.sha === '' ? null : body.sha;
      if (sha !== null && (typeof sha !== 'string' || sha.length > 200 || /[\r\n]/.test(sha))) {
        return err('Body.sha is invalid', 400, cors);
      }
      const msg    = typeof body.message === 'string' && body.message.trim()
                       ? body.message.trim().slice(0, 200)
                       : 'cents: update expenses';
      const branchParam = body.branch == null || body.branch === '' ? branch : body.branch;
      if (typeof branchParam !== 'string' || branchParam.length > 200 || !/^(?!.*\.\.)[A-Za-z0-9._/-]+$/.test(branchParam)) {
        return err('Body.branch is invalid', 400, cors);
      }
      const result = await writeCloudDoc('personal', config, {
        content: incoming,
        expectedVersion: sha,
        message: msg,
        branch: branchParam,
        // Handed to the platform so the mirror runs after the answer, not
        // before it. Absent on a local run (and in the tests), where the
        // mirror is awaited as it always was - see lib/cloud.mjs.
        defer: context?.waitUntil ? promise => context.waitUntil(promise) : null,
      });
      if (result.conflict) return ok({ conflict: true, status: 409 }, 200, cors);
      if (result.error) return err(result.error, 502, cors);

      return ok({
        sha: result.version,
        commit: result.commitSha,
        branch: branchParam,
        lastModifiedAt: result.updatedAt,
        // The gap verdict, when this deployment could measure it before
        // answering. Null on a real deployment, where the mirror write and its
        // check went to waitUntil: it means "not measured yet", never "in
        // sync", and the next GET (or a ?mirror=1 check) is where the answer
        // lands.
        mirror: result.mirror || null,
      }, 200, cors);
    }

    return err('Method not allowed', 405, cors);
  } catch (e) {
    // A store that could not be reached is a real, reportable failure with the
    // store's own status; anything else is an internal fault we log rather than
    // describe, so GitHub/error detail never reaches the caller.
    if (e instanceof CloudError) return err(e.message, e.status || 502, cors);
    console.error('cents sync: unexpected error', e?.message || e);
    return err('Unexpected sync error', 500, cors);
  }
};
