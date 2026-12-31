/* ============================================================
   Expense Tracker - editorial-minimal SPA
   Hash routing: #dashboard (default) | #add | #history | #balances | #insights
   ============================================================ */
import { loadState, saveState, resetToBlank, exportJSON, exportEntriesCsv, validateState, uid, updateAllowedCategories, updateAllowedMethods, STATE_KEY, PROFILE_KEYS, takeVoucherLimitNotice, BALANCE_METHOD_IDS, saveUndoJournal, loadUndoJournal, clearUndoJournal, popUndoJournal, dropUndoJournal, UNDO_STACK_MAX, takeStorageNotice, takeTescoTrimNotice, parseBackup, parseEntriesCsv, CSV_REFUSAL, foreignWriteNeeded, readStateText, unreadableBackup, unreadableBackups, MAX_BACKUP_BYTES, downloadText, cents, COINS } from './storage.js';
// The money rules - parsing, rounding, the ceiling - live in one module the
// sync endpoint can load too (see money.js).
import { MAX_ENTRY_AMOUNT, roundMoney, parseAmount, parseSignedAmount } from './money.js';
// The one date rule: csv.js owns it, because the entry validator asks the same
// question of a cell that arrived in a file (see isRealDate).
import { isRealDate } from './csv.js';
import { CATEGORIES, METHODS, TABS, ACCOUNT_METHOD_IDS, GIFT_CARD_IDS, BUDGET_EXCLUDED_METHOD_IDS, VOUCHER_LIMIT_DEFAULT, VOUCHER_LIMIT_MIN, VOUCHER_LIMIT_MAX, MANAGER_PAY_MAX } from './seed.js';
import { GIFT_CARD_DEFAULT } from './settings-shape.js';
import { getSyncSettings, patchSyncSettings, clearSyncSettings, getPrivacyPin, setPrivacyPin, clearPrivacyPin, getBiometricCredential, setBiometricCredential, clearBiometricCredential, DEFAULT_SYNC_ENDPOINT, isDefaultSyncEndpoint } from './settings.js';
import { syncPull, syncPush, syncTestConnection, syncStatus, syncCheckMirror, mirrorStatus, relativeTime, notifySyncChange, subscribeSync, syncIssueSetupToken, syncExchangeSetupToken } from './sync.js';
import { mergeStates } from './sync-merge.js';
// The #balances and #add screens live in their own modules (split out of the
// god screens in app.js).
import { screenDashboard, dashboardSidebar, relDash } from './screen-dashboard.js';
// The Tesco Pay ENGINE only: what the dashboard's Tesco line needs. The screen,
// the roster reader, the photo pipeline and the workbook importer live in
// tesco.js and are fetched on the first visit to #tesco (see tescoScreen()).
import { monthSummary, holidayBalance, TESCO_RATE_DEFAULTS, TESCO_PAY_METHOD, weekStartOf, shiftPay, r2, isoLocal, receivedByPayDate, tescoPayLedgerWrites, tescoPayWriteWindow, tescoRatesFor, basePayOn, basePayList, backfillBasePayRates, lockDueShifts, previewBasePayChange, basePayEntryUsage, PAY_LOCK_DAYS } from './tesco-pay.js';
import { withViewTransition, initScreenMotion, shakeError } from './motion.js';
import { CENTS_MARK_SVG } from './icons.js';
import { CARD_PADDING, ROW_10, ROW_10_GROW, COL_10_MB, WRAP_2, WRAP_ROW_BALANCE, WRAP_CONTROLS_BALANCE } from './ui-styles.js';
import { FUN_INCOME_START, FUN_INCOME_METHOD, funIncomeLedger, funIncomeRateAt } from './dashboard-data.js';

// ---------- optional UI libraries (vendor/*) ----------
// Every integration below degrades gracefully: if a vendor file fails to
// load or is missing, the app falls back to its native behaviour. All of
// them  SweetAlert2 included  are fetched lazily on first use so the
// boot critical path stays light (just styles.css + this module).
const _fpInstances = new Set();    // flatpickr instances
const _tippyInstances = new Set(); // tippy.js instances
const _sortables = new Set();      // sortablejs instances
let _chipSortLast = 0;             // guards the click that ends a chip drag

// Fetch a vendored script (and/or stylesheet) exactly once. Resolves when the
// global it defines becomes available, rejects on network failure - callers
// always degrade gracefully.
const _vendorCache = new Map();
function loadVendor(name, { js, css } = {}) {
  if (!_vendorCache.has(name)) {
    _vendorCache.set(name, new Promise((resolve, reject) => {
      // Wait for EVERY requested asset (a lib's JS plus its optional CSS)
      // before resolving - settling on whichever loads first could resolve
      // while the JS global is still undefined, and the caller's one-shot
      // .then would then never wire the widget.
      let pending = 0;
      const done = () => { pending -= 1; if (pending <= 0) resolve(); };
      const fail = (asset) => reject(new Error('vendor asset failed: ' + asset));
      if (css) {
        pending += 1;
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = css;
        link.onload = done;
        link.onerror = () => fail(css);
        document.head.appendChild(link);
      }
      if (js) {
        pending += 1;
        const s = document.createElement('script');
        s.src = js;
        s.async = true;
        s.onload = done;
        s.onerror = () => fail(js);
        document.head.appendChild(s);
      }
      if (pending === 0) resolve();
    }));
  }
  return _vendorCache.get(name);
}

// Destroy every vendored-widget instance before a re-render replaces the DOM.
function libCleanup() {
  for (const inst of _fpInstances) { try { inst.destroy(); } catch (e) {} }
  _fpInstances.clear();
  for (const inst of _tippyInstances) { try { inst.destroy(); } catch (e) {} }
  _tippyInstances.clear();
  for (const s of _sortables) { try { s.destroy(); } catch (e) {} }
  _sortables.clear();
}

// Themed confirm() replacement. Resolves true/false; falls back to the native
// synchronous confirm() only if SweetAlert2 genuinely fails to load.
// SweetAlert2 is lazy-loaded off the boot path: the first destructive action
// may beat the 49 KB script's download, so this waits for it (a few hundred
// ms cold, instant once the service worker has it cached) rather than showing
// a jarring native dialog for that one call.
async function swalConfirm({ title, text, confirmButtonText = 'Yes', cancelButtonText = 'Cancel', danger = false } = {}) {
  if (typeof Swal === 'undefined') {
    try {
      await loadVendor('swal2', { js: 'vendor/sweetalert2.min.js' });
    } catch (e) {
      return window.confirm(text || title);
    }
    if (typeof Swal === 'undefined') return window.confirm(text || title);
  }
  const result = await Swal.fire({
    title,
    text: text || undefined,
    showCancelButton: true,
    confirmButtonText,
    cancelButtonText,
    buttonsStyling: false,
    // The vendored build ships without its stylesheet, so its `animation: true`
    // path only sets inline opacity: 0 and clears it in a 10 ms timer. That
    // timer ran behind the post-unlock dashboard render and held the confirm
    // invisible for ~100 ms. Without the vendor CSS there is no animation to
    // keep, so open the card at once.
    animation: false,
    customClass: {
      popup: 'swal-popup',
      title: 'swal-title',
      htmlContainer: 'swal-html',
      confirmButton: 'swal-confirm' + (danger ? ' swal-danger' : ''),
      cancelButton: 'swal-cancel',
    },
  });
  return result.isConfirmed;
}

// Themed date picker; flatpickr loads lazily, native input works meanwhile.
function wireFlatpickr(el, opts = {}) {
  if (!el) return null;
  if (typeof flatpickr !== 'undefined') return _wireFlatpickrNow(el, opts);
  loadVendor('flatpickr', { js: 'vendor/flatpickr.min.js', css: 'vendor/flatpickr.min.css' })
    .then(() => { if (el.isConnected) _wireFlatpickrNow(el, opts); })
    .catch(() => {});
  return null;
}

function _wireFlatpickrNow(el, { defaultDate, onChange } = {}) {
  if (!el || typeof flatpickr === 'undefined') return null;
  if (el._fp) { try { el._fp.destroy(); } catch (e) {} el._fp = null; }
  const inst = flatpickr(el, {
    dateFormat: 'Y-m-d',
    defaultDate: defaultDate || el.value || today(),
    allowInput: false,
    disableMobile: true,
    onChange: (selectedDates, dateStr) => {
      el.value = dateStr;
      el.dispatchEvent(new Event('change', { bubbles: true }));
      if (onChange) onChange(dateStr, selectedDates);
    },
  });
  el._fp = inst;
  _fpInstances.add(inst);
  return inst;
}

// Chart popups via tippy.js delegation: the heat map's per-day popups, and the
// insights charts' per-mark figures  which are the only way to read a number off
// a chart, since a bar is a shape rather than a table cell. Falls back to the
// existing .heat-tip hover popups when tippy is unavailable. tippy + Popper are
// fetched lazily on first use; the CSS-only fallback covers the interim.
//
// One instance per scope, because `delegate` takes a single selector and the
// scopes are unrelated cards. Two attributes are served: `data-chart-tip` on a
// chart mark, and `data-tip` on a heat cell, which predates it. `has-tippy` on
// the scope is what suppresses the CSS-only fallback.
function wireChartTips(scopeEl, selector) {
  if (!scopeEl || typeof selector !== 'string') return;
  // A warm load wires the scope before it is mounted, which is fine: the
  // listeners are bound to the element itself and fire once it is in the tree.
  if (typeof tippy !== 'undefined' && typeof Popper !== 'undefined') return _wireChartTipsNow(scopeEl, selector);
  // The tippy bundle reads window.Popper, so load Popper first, then tippy.
  const popperReady = typeof Popper !== 'undefined'
    ? Promise.resolve()
    : loadVendor('popper', { js: 'vendor/popper.min.js' });
  popperReady
    .then(() => loadVendor('tippy', { js: 'vendor/tippy-bundle.umd.min.js' }))
    // On the cold path the screen is mounted by the time the library lands, so a
    // scope a re-render has since thrown away is skipped rather than wired blind.
    .then(() => { if (scopeEl.isConnected) _wireChartTipsNow(scopeEl, selector); })
    .catch(() => {});
}

function _wireChartTipsNow(scopeEl, selector) {
  if (!scopeEl || typeof tippy === 'undefined' || typeof Popper === 'undefined') return;
  scopeEl.classList.add('has-tippy'); // suppress the CSS-only .heat-tip fallback
  const inst = tippy(scopeEl, {
    delegate: selector,
    content: ref => ref.dataset.chartTip || ref.dataset.tip,
    allowHTML: false,
    theme: 'cents',
    placement: 'top',
    arrow: false,
    delay: [120, 40],
    duration: [160, 90],
    animation: 'none',
    appendTo: document.body,
    onShow(instance) { return !!(instance.reference.dataset.chartTip || instance.reference.dataset.tip); },
  });
  _tippyInstances.add(inst);
}

// Drag-to-reorder custom category chips (Add/Edit form). Built-in seed
// categories keep their fixed order; custom categories reorder around them.
// SortableJS is fetched lazily on first use; chips just aren't draggable
// until it arrives (or if it fails).
function wireChipSortable(containerEl) {
  if (!containerEl) return;
  if (typeof Sortable !== 'undefined') return _wireChipSortableNow(containerEl);
  loadVendor('sortable', { js: 'vendor/Sortable.min.js' })
    .then(() => { if (containerEl.isConnected) _wireChipSortableNow(containerEl); })
    .catch(() => {});
}

function _wireChipSortableNow(containerEl) {
  if (!containerEl || typeof Sortable === 'undefined') return;
  if (containerEl._sortable) { try { containerEl._sortable.destroy(); } catch (e) {} containerEl._sortable = null; }
  if (containerEl.querySelectorAll('[data-custom]').length < 2) return;
  const sortable = Sortable.create(containerEl, {
    animation: 160,
    ghostClass: 'sort-ghost',
    chosenClass: 'sort-chosen',
    onStart() { _chipSortLast = performance.now(); },
    onEnd() {
      _chipSortLast = performance.now();
      const customs = state.settings.customCategories || [];
      if (customs.length < 2) return;
      const customIds = new Set(customs.map(c => c.id));
      const byId = new Map(customs.map(c => [c.id, c]));
      const ordered = Array.from(containerEl.querySelectorAll('[data-custom]'))
        .map(b => b.dataset.id)
        .filter(id => customIds.has(id));
      if (ordered.length !== customs.length) return;
      const next = ordered.map(id => byId.get(id));
      if (next.some((c, i) => c !== customs[i])) {
        state.settings.customCategories = next;
        persist();
        toast('Category order saved.');
      }
    },
  });
  containerEl._sortable = sortable;
  _sortables.add(sortable);
}// ---------- state ----------

let state = loadState();

// Dated base pay, set up by itself. A document from before dated base pay has
// one scalar in settings.basePay: that becomes the opening entry in the rate
// list. Existing shifts are stamped with the rate for their date (so a later
// rate-list edit cannot reprice them), and any shift older than the two-week
// cutoff gets its pay frozen. The Settings modal also shows the shift count
// before it saves a rate, so the migration is never invisible.
let basePaySetupNote = null;
(function setupBasePay() {
  const settings = state.settings || (state.settings = {});
  let changed = false;
  const list = basePayList(settings);
  const storedList = Array.isArray(settings.basePayRates) ? settings.basePayRates : [];
  if (JSON.stringify(storedList) !== JSON.stringify(list) && list.length) {
    settings.basePayRates = list;
    settings.settingUpdatedAt = { ...(settings.settingUpdatedAt || {}), basePayRates: new Date().toISOString() };
    changed = true;
  }
  const t = state.tesco;
  if (t && Array.isArray(t.shifts) && t.shifts.length) {
    const backfill = backfillBasePayRates(t.shifts, settings);
    const locked = lockDueShifts(backfill.shifts, settings, localDateKey(new Date()));
    if (backfill.stamped > 0 || locked.locked > 0) {
      t.shifts = locked.shifts;
      changed = true;
      basePaySetupNote = `Base pay set up: ${backfill.stamped} existing shift${backfill.stamped === 1 ? '' : 's'} kept the rate for their date, and ${locked.locked} locked after ${PAY_LOCK_DAYS} days.`;
    }
  }
  if (changed) saveState(state);
})();

// The settings values as they were last written. persist() compares against
// this to stamp only the fields a person actually changed; the stamps are what
// the cloud merge uses to pick a winner field by field. Not document data.
let settingsSnapshot = Object.fromEntries(Object.entries(state.settings)
  .filter(([key]) => key !== 'settingUpdatedAt')
  .map(([key, value]) => [key, JSON.stringify(value)]));

// One-time boot migration: the retired `settled` transfer flag is no longer
// part of the data model. validateState drops it during load, and this write
// back makes the next load start from the cleaned state too - so stored data,
// not just memory, reflects the removal (and any settled-dependent display
// recalculates naturally, since nothing reads the flag anymore).
if (state.entries.some(e => 'settled' in e)) {
  state = validateState(state);
  saveState(state);
}

// Keep storage.js validation sets in sync with seed + the user's own. Both
// matter for the same reason: validateEntry DROPS a row whose category or
// method id is unknown to storage.js, so a set that lags the document deletes
// the entries that used the missing id on the next load.
updateAllowedCategories([...CATEGORIES, ...(state.settings.customCategories || [])].map(c => c.id));
updateAllowedMethods(everyMethod().map(m => m.id));
function localDateKey(date = new Date()) {
  return isoLocal(date);
}
function offsetDateKey(iso, days) {
  const date = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return iso;
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
const today = () => localDateKey();
const nowIso = () => new Date().toISOString();
const LAST_ERROR_KEY = 'cents-last-error';
const PENDING_SETUP_KEY = 'cents-pending-setup';
const MAX_MUTATION_HISTORY = 1000;

// Error reporting: capture uncaught errors and unhandled rejections so they
// can be surfaced to the user via the Data menu. Stored in localStorage so
// they survive a reload and are visible even if the console is not open.
let lastError = null;
window.addEventListener('error', (ev) => {
  try {
    const src = ev.filename || ev.sourceURL || '(unknown)';
    const line = ev.lineno != null ? (':' + ev.lineno + (ev.colno != null ? ':' + ev.colno : '')) : '';
    const msg = (ev.error && (ev.error.stack || ev.error.message)) || ev.message || 'unknown';
    lastError = src + line + '  ' + msg;
    if (lastError.length > 1200) lastError = lastError.slice(0, 1200);
    try { localStorage.setItem(LAST_ERROR_KEY, lastError); } catch {}
  } catch {}
});
window.addEventListener('unhandledrejection', (ev) => {
  try {
    const r = ev.reason;
    let detail;
    if (r && r.message) detail = r.stack || r.message;
    else if (typeof r === 'string') detail = r;
    else if (r != null) { try { detail = JSON.stringify(r); } catch (e) { detail = String(r); } }
    else detail = 'unknown rejection';
    lastError = 'unhandledrejection: ' + detail;
    if (lastError.length > 1200) lastError = lastError.slice(0, 1200);
    try { localStorage.setItem(LAST_ERROR_KEY, lastError); } catch {}
  } catch {}
});
function mutationTimestamp(entry) {
  const now = Date.now();
  const created = Date.parse(entry?.createdAt || '');
  const history = Array.isArray(entry?.mutationHistory) ? entry.mutationHistory : [];
  const latest = Date.parse(history.at(-1)?.at || '');
  const next = Math.max(now, Number.isFinite(created) ? created + 1 : 0, Number.isFinite(latest) ? latest + 1 : 0);
  return new Date(next).toISOString();
}
let pinUnlocked = false;
let pinOverlay = null;
// A boot-time sync setup link cannot toast while the PIN overlay is up
// (it sits above the toast layer), so the message is queued and shown the
// moment the device is unlocked.
let pendingSetupLinkToast = null;

// Warnings raised while an overlay still covers the toast layer (an unreadable
// stored document, a failed save). Queueing them is what stops the app from
// telling someone their data is fine when it could not be written.
const deferredNotices = [];
let saveFailureNotified = false;
const SAVE_FAIL_NOTICE = 'Your change was not saved: this device is out of space. Export a backup (menu \u2192 Data \u2192 Export data), then remove some entries and try again.';
const overlayVisible = () => !!pinOverlay || !!document.querySelector('.modal-bg');
function raiseNotice(text) {
  if (overlayVisible()) deferredNotices.push(text);
  else toast(text);
}
function flushNotices() {
  // Same guard as raising: a queued notice must not be toasted behind an
  // overlay either, or it silently expires before the user can see it.
  if (overlayVisible()) return;
  while (deferredNotices.length) toast(deferredNotices.shift());
}
// A parsed but not-yet-confirmed sync setup link (see applySetupLinkIfPresent).
// Stashed at boot, applied only after the user confirms post-unlock.
let pendingSetupLink = null;
let syncBootStarted = false;
// Which route the last render drew. A route CHANGE scrolls to the top and takes
// the initial focus the new screen asks for; a same-route re-render keeps them.
// It is not about animation: nothing animates on either path (see styles.css).
let lastRenderedRoute = null;
// A render lands on the next animation frame  that one frame is the whole of the
// deferral a route change pays. Nothing is handed to the browser to animate and
// nothing is waited on. See renderRoute().
let renderFrame = null;
let renderTick = 0;

function startInitSync() {
  if (syncBootStarted) return;
  syncBootStarted = true;
  initSync().finally(() => setSyncPulsing(false));
}

// Personal PINs are stored as PBKDF2-SHA256 (310k iterations) with a per-
// device random salt. The salt still lives next to the hash in device storage
// (the lock is casual-access protection), but the work factor makes offline
// cracking of a leaked hash impractical instead of instant.
const PBKDF2_ITERATIONS = 310_000;
async function hashPin(pin, salt = '') {
  if (!globalThis.crypto?.subtle) throw new Error('Web Crypto is unavailable');
  const keyMaterial = await globalThis.crypto.subtle.importKey(
    'raw', new TextEncoder().encode(String(pin)), 'PBKDF2', false, ['deriveBits']);
  const bits = await globalThis.crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: new TextEncoder().encode(String(salt === null ? '' : salt)), iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
    keyMaterial, 256);
  return Array.from(new Uint8Array(bits)).map(b => b.toString(16).padStart(2, '0')).join('');
}

// Legacy salted SHA-256 derivation, kept only to verify hashes written before
// the PBKDF2 upgrade. A successful legacy check re-saves with PBKDF2.
async function hashPinLegacy(pin, salt = '') {
  if (!globalThis.crypto?.subtle) throw new Error('Web Crypto is unavailable');
  const bytes = new TextEncoder().encode(`${salt === null ? '' : salt}:${String(pin)}`);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
}

async function hashPinPlain(pin) {
  if (!globalThis.crypto?.subtle) throw new Error('Web Crypto is unavailable');
  const bytes = new TextEncoder().encode(String(pin));
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
}

// There is no built-in PIN, and no shipped credential of any kind. A device is
// locked only when a PIN exists on it: the device-only hash in settings.js, or
//  for a document written before that storage existed  the legacy in-state
// hash. No PIN means NO LOCK, which is the whole of the rule: nothing in the
// source can open somebody's ledger, and there is no default whose advice
// ("set your own PIN") the app has to keep repeating.
function getPinCredential() {
  const devicePin = getPrivacyPin();
  if (devicePin.hash) return devicePin;
  const legacyHash = state?.settings?.pinHash;
  if (typeof legacyHash === 'string' && /^[a-f0-9]{64}$/i.test(legacyHash)) {
    return { salt: null, hash: legacyHash.toLowerCase(), kdf: null };
  }
  return null;
}

/** Is this device locked? Only while it holds a credential to check.
 *
 *  Cached for the session, because this is read on every render AND on every
 *  interaction  resetIdleLock is bound to pointerdown, keydown, wheel and
 *  touchstart  and each uncached answer is a localStorage read plus a JSON
 *  parse. Only two things can change it: a PIN being set and a PIN being
 *  removed, and each of those clears the cache where it happens. */
let pinLockCache = null;
function hasPinLock() {
  if (pinLockCache === null) pinLockCache = !!getPinCredential();
  return pinLockCache;
}
function forgetPinLock() { pinLockCache = null; }

// ---------- Biometric unlock (fingerprint / Face ID) ----------
// Uses the Web Authentication API with the platform authenticator, so on
// mobile the OS fingerprint / Face ID prompt does the verification. The
// credential ID is device-only (settings.js) and never leaves localStorage,
// like the PIN hash. Where no platform authenticator exists (desktop without
// Touch ID / Windows Hello, plain-HTTP contexts) the PIN stays the only path
// and these helpers simply no-op.
const B64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
function b64urlEncode(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i], b1 = i + 1 < bytes.length ? bytes[i + 1] : 0, b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    out += B64URL_ALPHABET[b0 >> 2];
    out += B64URL_ALPHABET[((b0 & 3) << 4) | (b1 >> 4)];
    out += i + 1 < bytes.length ? B64URL_ALPHABET[((b1 & 15) << 2) | (b2 >> 6)] : '';
    out += i + 2 < bytes.length ? B64URL_ALPHABET[b2 & 63] : '';
  }
  return out;
}
function b64urlDecode(str) {
  const out = [];
  let buf = 0, bits = 0;
  for (const c of String(str)) {
    const v = B64URL_ALPHABET.indexOf(c);
    if (v === -1) continue;
    buf = (buf << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((buf >> bits) & 255);
    }
  }
  return new Uint8Array(out);
}
// Biometric unlock is a mobile-only convenience: the OS fingerprint / Face ID
// prompt is the natural unlock on phones, but on desktops (Windows Hello,
// Touch ID) it would surface a button nobody asked for there - so the whole
// biometric surface is gated behind this check.
function isMobileDevice() {
  const ua = navigator.userAgent || '';
  return /Android|iPhone|iPad|iPod|Mobile/i.test(ua);
}
let _bioSupported = null;
function biometricSupported() {
  if (_bioSupported !== null) return _bioSupported;
  _bioSupported = (async () => {
    try {
      return Boolean(
        isMobileDevice() &&
        globalThis.isSecureContext &&
        typeof window.PublicKeyCredential === 'function' &&
        typeof window.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable === 'function' &&
        await window.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()
      );
    } catch { return false; }
  })();
  return _bioSupported;
}
function biometricLabel() {
  const ua = navigator.userAgent || '';
  if (/iPhone|iPad|iPod/i.test(ua)) return 'Face ID';
  if (/Android/i.test(ua)) return 'fingerprint';
  if (/Macintosh/i.test(ua)) return 'Touch ID';
  if (/Windows/i.test(ua)) return 'Windows Hello';
  return 'biometrics';
}
function hasBiometricCredential() {
  return !!getBiometricCredential();
}
async function registerBiometric() {
  if (!await biometricSupported()) return { ok: false, reason: 'unsupported' };
  try {
    const challenge = new Uint8Array(32);
    crypto.getRandomValues(challenge);
    const user = new Uint8Array(16);
    crypto.getRandomValues(user);
    const cred = await navigator.credentials.create({
      publicKey: {
        challenge,
        rp: { id: location.hostname, name: 'cents.' },
        user: { id: user, name: 'cents-device', displayName: 'cents.' },
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
        timeout: 60000,
        authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required' },
        attestation: 'none',
      },
    });
    if (!cred || !cred.rawId) return { ok: false, reason: 'failed' };
    if (!setBiometricCredential(b64urlEncode(new Uint8Array(cred.rawId)))) return { ok: false, reason: 'failed' };
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: err && err.name === 'NotAllowedError' ? 'cancelled' : 'failed' };
  }
}
async function unlockWithBiometric() {
  const stored = getBiometricCredential();
  if (!stored) return { ok: false, reason: 'none' };
  if (!await biometricSupported()) return { ok: false, reason: 'unsupported' };
  try {
    const challenge = new Uint8Array(32);
    crypto.getRandomValues(challenge);
    await navigator.credentials.get({
      publicKey: {
        challenge,
        timeout: 60000,
        rpId: location.hostname,
        allowCredentials: [{ type: 'public-key', id: b64urlDecode(stored.credentialId) }],
        userVerification: 'required',
      },
    });
    return { ok: true };
  } catch (err) {
    // NotAllowedError = user cancelled or the OS credential was removed.
    return { ok: false, reason: err && err.name === 'NotAllowedError' ? 'cancelled' : 'failed' };
  }
}

function closePinOverlay() {
  if (pinOverlay) { pinOverlay.remove(); pinOverlay = null; }
}

// Post-unlock sequence for the PIN and biometric paths.
let _vendorsWarm = false;
function warmModalVendors() {
  if (_vendorsWarm || document.hidden) return;
  _vendorsWarm = true;
  const c = navigator.connection;
  if (c && (c.saveData || /2g$/.test(c.effectiveType || ''))) return;
  loadVendor('flatpickr', { js: 'vendor/flatpickr.min.js', css: 'vendor/flatpickr.min.css' }).catch(() => {});
  loadVendor('tabbable', { js: 'vendor/tabbable.umd.min.js' }).then(() => loadVendor('focus-trap', { js: 'vendor/focus-trap.umd.min.js' })).catch(() => {});
}
function warmModalVendorsSoon() {
  if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(warmModalVendors, { timeout: 200 });
  else setTimeout(warmModalVendors, 150);
}
function completeUnlock() {
  pinUnlocked = true;
  pinFailures.length = 0;   // a correct PIN is the end of a guessing run
  closePinOverlay();
  render();
  // The component scripts (custom elements used by the screens) wait for this
  // signal: nothing on the lock screen or the first-run setup sheet needs
  // them, so they are fetched only once the app is usable.
  try { window.__centsAppReady = true; window.dispatchEvent(new Event('cents:ready')); } catch (e) {}
  warmModalVendorsSoon();
  startInitSync();
  offerPersistedUndo();
  flushNotices();
  resetIdleLock();
  if (pendingSetupLinkToast) {
    toast(pendingSetupLinkToast);
    pendingSetupLinkToast = null;
  }
  if (pendingSetupLink) queueMicrotask(confirmPendingSetupLink);
}

// ---------- device PIN throttle ----------
// The lock is casual-access protection, not a vault  but "casual" is not
// "none": an unlocked phone handed to someone else is a guessing machine
// without this, and every PIN now belongs to one device only. Same shape as the server's failureThrottle
// (netlify/functions/lib/auth.mjs): a SLIDING window of failures, after which
// the door stops answering until the oldest one ages out. In-memory on
// purpose  a counter in localStorage is a counter the guesser can delete, and
// a reload is the obvious workaround either way.
const PIN_THROTTLE_WINDOW_MS = 5 * 60 * 1000;
const PIN_THROTTLE_MAX = 15;
const pinFailures = [];   // timestamps, oldest first

/** Seconds until the door answers again, 0 while it still does. The window
 *  slides: the lock lifts when the OLDEST failure in it ages out. */
function pinThrottleRemaining(now = Date.now()) {
  const cutoff = now - PIN_THROTTLE_WINDOW_MS;
  while (pinFailures.length && pinFailures[0] < cutoff) pinFailures.shift();
  if (pinFailures.length < PIN_THROTTLE_MAX) return 0;
  return Math.max(1, Math.ceil((pinFailures[0] + PIN_THROTTLE_WINDOW_MS - now) / 1000));
}

function pinFailure() { pinFailures.push(Date.now()); }

function showPinLock() {
  // A caller that does not check first still cannot invent a lock: with no
  // credential there is nothing to ask for, and an overlay would be a door with
  // no lock behind it.
  if (pinUnlocked || pinOverlay || !hasPinLock()) return;
  const label = biometricLabel();
  // new-password (not off): tells desktop browsers this is not a credential
  // field, so the phone-registered passkey/fingerprint credential synced into
  // Chrome/Safari autofill never gets offered on the website - the website is
  // PIN-only, biometrics stay mobile.
  const input = $('input', { type: 'password', maxlength: '20', autocomplete: 'new-password', placeholder: 'PIN', 'aria-label': 'PIN', style: 'width:100%;text-align:center;letter-spacing:.35em;font-size:var(--text-xl);' });
  const message = $('p', { class: 'muted', style: 'font-size:var(--text-sm);text-align:center;min-height:20px;margin:var(--space-3) 0;' }, 'Enter your PIN.');
  // Verify a candidate PIN against the stored credential. Returns true on match.
  const verifyPin = async (value) => {
    const saved = getPinCredential();
    if (!saved) return false;
    try {
      if (saved.salt !== null) {
        if (saved.kdf === 'pbkdf2') {
          return (await hashPin(value, saved.salt)) === saved.hash;
        }
        // Legacy salted SHA-256 (pre-upgrade). Verify, then silently upgrade
        // the stored credential to PBKDF2 with a fresh salt.
        const legacyOk = (await hashPinLegacy(value, saved.salt)) === saved.hash;
        if (legacyOk) {
          try {
            const freshSalt = globalThis.crypto.randomUUID?.() || Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16))).map(b => b.toString(16).padStart(2, '0')).join('');
            setPrivacyPin(await hashPin(value, freshSalt), freshSalt, 'pbkdf2');
          } catch (err) { /* keep the legacy credential; verification still succeeds */ }
        }
        return legacyOk;
      } else if (globalThis.crypto?.subtle) {
        // Plain SHA-256 path: a legacy unsalted hash, which a document could
        // still carry. Nothing writes one any more.
        return (await hashPinPlain(value)) === saved.hash;
      } else {
        // No Web Crypto (plain-HTTP context): a credential that needs it cannot
        // be checked at all. The message below says so rather than pretending
        // the PIN was wrong.
        return false;
      }
    } catch (err) {
      return false;
    }
  };
  const submit = async () => {
    const value = String(input.value || '').trim();
    if (!/^[a-zA-Z0-9]{4,20}$/.test(value)) { message.textContent = 'Use 4-20 letters or numbers.'; input.focus(); return; }
    // Checked BEFORE hashing: while the door is shut, answering is the point.
    // PBKDF2 already costs ~a third of a second an attempt, which is a throttle
    // of its own  this one is what stays after a reload, and what says why.
    const wait = pinThrottleRemaining();
    if (wait > 0) {
      message.textContent = `Too many wrong PINs. Wait ${Math.floor(wait / 60)}:${String(wait % 60).padStart(2, '0')}, then try again.`;
      input.value = '';
      return;
    }
    if (!(await verifyPin(value))) {
      pinFailure();
      const left = pinThrottleRemaining();
      if (left > 0) {
        message.textContent = `Too many wrong PINs. Wait ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}, then try again.`;
        input.value = '';
        return;
      }
      message.textContent = globalThis.crypto?.subtle
        ? 'That PIN is not correct. Try again.'
        : 'This browser cannot check a PIN here. Open the site over a secure connection, or use another browser.';
      input.value = '';
      input.focus();
      return;
    }
    completeUnlock();
  };
  // Biometric surface (filled in once the platform-authenticator check
  // resolves) and the PIN surface. On phones with a registered credential the
  // fingerprint / Face ID button is the primary unlock and the PIN input stays
  // hidden behind a "Use PIN instead" toggle; everywhere else the PIN shows
  // first, exactly as before.
  const bioArea = $('div', null);
  const pinArea = $('div', { style: 'display:none;' },
    input,
    $('button', { type: 'button', class: 'btn btn-primary', style: 'width:100%;margin-top:var(--space-3);', onClick: submit }, 'Unlock'),
  );
  let bioBusy = false;
  const attemptBio = (auto) => {
    if (bioBusy) return;
    bioBusy = true;
    message.textContent = 'Touch ' + label + ' when prompted.';
    unlockWithBiometric().then(res => {
      bioBusy = false;
      if (!pinOverlay) return;
      if (res.ok) {
        completeUnlock();
      } else if (auto) {
        // The automatic prompt can be suppressed by the browser when there is
        // no user gesture yet (some Android builds) - keep the door open.
        message.textContent = 'Tap ' + label + ' to unlock, or use your PIN.';
      } else {
        // The PIN input lives behind the "Use PIN instead" toggle here.
        message.textContent = res.reason === 'cancelled'
          ? 'Unlock cancelled - tap ' + label + ' again or use your PIN.'
          : 'Unlock unavailable - use your PIN.';
      }
    });
  };
  const showPin = () => {
    bioArea.style.display = 'none';
    pinArea.style.display = '';
    message.textContent = 'Enter your PIN.';
    queueMicrotask(() => input.focus());
  };
  const showBio = () => {
    bioArea.style.display = '';
    pinArea.style.display = 'none';
    attemptBio(false);
  };
  // The locked view is the whole page while it is up: `_render()` empties #app
  // and returns before it mounts anything, so the landmark and the heading have
  // to come from here. Measured on 15 Oct 2026 as the one view with no `main`
  // and no `h1` in the accessibility tree  the dialog's own aria-label is not a
  // heading, and a reader that navigates by landmark had nothing to land on.
  // <main> for the view, and the wordmark promoted from a div to the <h1>.
  const overlay = $('main', { class: 'modal-bg pin-lock-bg', style: 'z-index:10000;background:var(--scrim);' },
    $('div', { class: 'modal pin-lock', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Unlock cents', style: 'max-width:360px;text-align:center;' },
      $('h1', { class: 'serif', style: 'font-size:var(--text-3xl);font-weight:400;margin:0 0 var(--space-1);' }, 'cents.'),
      $('p', { class: 'serif', style: 'font-size:var(--text-lg);margin:var(--space-5) 0 var(--space-1);' }, 'Welcome back.'),
      message,
      bioArea,
      pinArea,
    ),
  );
  pinOverlay = overlay;
  document.body.appendChild(overlay);
  input.addEventListener('keydown', e => { if (e.key === 'Enter') submit(); });
  // Auto-unlock the moment the typed PIN matches the stored one, so the user
  // never has to press Enter after the final character.
  input.addEventListener('input', async () => {
    const value = String(input.value || '').trim();
    if (value.length < 4 || !/^[a-zA-Z0-9]+$/.test(value)) return;
    if (await verifyPin(value)) {
      if (pinOverlay && !pinUnlocked) completeUnlock();
    }
  });
  biometricSupported().then(ok => {
    if (!pinOverlay) return;
    if (!ok) {
      // No platform authenticator on this device (desktop, plain HTTP):
      // the PIN is the only path, shown as before.
      pinArea.style.display = '';
      queueMicrotask(() => input.focus());
      return;
    }
    if (!hasBiometricCredential()) {
      // Phone with no credential registered yet: PIN first, offer enrollment.
      pinArea.style.display = '';
      queueMicrotask(() => input.focus());
      bioArea.append($('button', { type: 'button', class: 'btn-link', style: 'margin:14px 0 6px;', onClick: () => {
        message.textContent = 'Enable ' + label + '? Verify with ' + label + ' when prompted.';
        registerBiometric().then(res => {
          if (!pinOverlay) return;
          if (res.ok) {
            completeUnlock();
            toast('Unlock with ' + label + ' enabled.');
          } else if (res.reason === 'cancelled') {
            message.textContent = 'Not enabled - use your PIN.';
            input.focus();
          } else {
            message.textContent = 'Unlock with ' + label + ' is not available on this device - use your PIN.';
            input.focus();
          }
        });
      } }, 'Enable ' + label + ' unlock'));
      return;
    }
    // Phone with a registered credential: biometrics is the primary unlock.
    // The PIN input stays hidden until the user asks for it.
    bioArea.append(
      $('button', { type: 'button', class: 'btn btn-primary', style: 'width:100%;', onClick: () => attemptBio(false) }, 'Unlock with ' + label),
      $('button', { type: 'button', class: 'btn btn-ghost', style: 'width:100%;margin-top:10px;', onClick: showPin }, 'Use PIN instead'),
    );
    pinArea.append($('button', { type: 'button', class: 'btn btn-ghost', style: 'width:100%;margin-top:10px;', onClick: showBio }, 'Use ' + label + ' instead'));
    message.textContent = 'Touch ' + label + ' when prompted.';
    // Fire the OS prompt automatically once the lock screen has painted.
    // iOS 16+ allows one gesture-free credentials.get per page load, so the
    // fingerprint / Face ID prompt appears without any tap; on browsers that
    // suppress it the button above is the graceful fallback.
    setTimeout(() => { if (pinOverlay && !pinUnlocked) attemptBio(true); }, 350);
  });
}

// ---------- first-run onboarding ----------
// One optional setup sheet on a genuinely fresh install (no entries, no PIN).
// It offers a PIN and a monthly budget on one screen, with a visible "Set up
// later" button that closes it without writing either setting. Every field is
// optional: leaving the PIN blank leaves the app unlocked, and both choices can
// be made later (menu -> Privacy & security for the PIN, the dashboard for the
// budget). The old third step (main account) never wrote a setting, so it is
// not carried as a dead field. Onboarding is marked complete either way.
function needsOnboarding() {
  if (state.settings.onboarded) return false;
  if (state.entries.length > 0) return false;
  if (hasPinLock()) return false;
  return true;
}

function showOnboarding() {
  if (pinUnlocked || pinOverlay) return;
  pinUnlocked = true; // the dashboard renders behind the overlay; no lock screen on first boot
  resetIdleLock();

  const inputStyle = 'width:100%;border:1px solid var(--line);border-radius:var(--radius);background:transparent;color:inherit;font-family:inherit;padding:var(--space-3) 14px;font-size:var(--text-base);transition:border-color .15s;box-sizing:border-box;';
  const focusRing = (e) => { e.target.style.borderColor = 'var(--accent)'; };
  const field = (label, input) => $('div', { style: 'margin-bottom:14px;' },
    $('label', { class: 'eyebrow', style: 'display:block;margin-bottom:6px;' }, label),
    input,
  );

  const titleEl = $('h2', { style: 'font-size:var(--text-xl);font-weight:600;letter-spacing:-0.02em;margin:0 0 6px;' }, 'Set up cents');
  const subEl = $('p', { class: 'muted', style: 'font-size:var(--text-sm);line-height:1.5;margin:0 0 var(--space-5);min-height:20px;' },
    'Optional. Set a PIN or a monthly budget now, or choose "Set up later". You can change both any time.');
  const bodyEl = $('div', { style: 'margin-bottom:22px;' });
  const primaryEl = $('button', { type: 'button', class: 'btn btn-primary', style: 'width:100%;' }, 'Save setup');
  const laterEl = $('button', { type: 'button', class: 'btn btn-ghost', style: 'width:100%;margin-top:10px;' }, 'Set up later');

  const pin = $('input', { type: 'password', maxlength:20, autocomplete: 'new-password', placeholder: 'PIN', 'aria-label': 'New PIN', style: inputStyle, onFocus: focusRing });
  const confirm = $('input', { type: 'password', maxlength:20, autocomplete: 'new-password', placeholder: 'Repeat PIN', 'aria-label': 'Repeat PIN', style: inputStyle, onFocus: focusRing });
  const currency = state.settings.currency || '€';
  const budget = $('input', { type: 'text', inputmode: 'decimal', placeholder: String(+state.settings.monthlyBudget || ''), 'aria-label': 'Monthly budget', autocomplete: 'off', style: inputStyle, onFocus: focusRing });
  budget.style.paddingLeft = '34px';
  bodyEl.replaceChildren(
    field('New PIN (optional)', pin),
    field('Repeat PIN', confirm),
    field('Monthly budget (optional)', $('div', { style: 'position:relative;' },
      $('span', { style: 'position:absolute;left:14px;top:50%;transform:translateY(-50%);font-size:var(--text-base);color:var(--muted);' }, currency),
      budget,
    )),
  );

  const card = $('div', { class: 'modal onboarding', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Set up cents', style: 'max-width:420px;' },
    $('div', { class: 'serif', style: 'font-size:var(--text-2xl);margin-bottom:var(--space-5);' }, 'cents.'),
    titleEl, subEl, bodyEl, primaryEl, laterEl,
  );
  const overlay = $('div', { class: 'modal-bg onboarding-bg', style: 'z-index:10001;background:var(--scrim);' }, card);

  const finish = () => {
    state.settings.onboarded = true;
    persist();
    overlay.remove();
    pinOverlay = null;
    render();
    try { window.__centsAppReady = true; window.dispatchEvent(new Event('cents:ready')); } catch (e) {}
    const focusScreen = () => {
      const screen = document.getElementById('screen');
      if (screen) screen.focus({ preventScroll: true });
    };
    if (typeof window.requestAnimationFrame === 'function') window.requestAnimationFrame(focusScreen);
    else setTimeout(focusScreen, 30);
    startInitSync();
    resetIdleLock();
    toast(hasPinLock()
      ? 'cents. is ready. Add an expense any time.'
      : 'cents. is ready. No PIN is set, so cents. opens without a lock \u2014 set one any time in \u2630 \u2192 Privacy & security.');
    flushNotices();
    if (pendingSetupLinkToast) { toast(pendingSetupLinkToast); pendingSetupLinkToast = null; }
    if (pendingSetupLink) queueMicrotask(confirmPendingSetupLink);
  };

  const save = async () => {
    const pinValue = pin.value.trim();
    const pinConfirm = confirm.value.trim();
    if (pinValue || pinConfirm) {
      if (!pinValue) { subEl.textContent = 'Enter a PIN, or leave both PIN boxes blank to skip it.'; pin.focus(); return; }
      if (!/^[a-zA-Z0-9]{4,20}$/.test(pinValue)) { subEl.textContent = 'Use 4-20 letters or numbers.'; pin.focus(); return; }
      if (pinValue !== pinConfirm) { subEl.textContent = 'The PINs do not match.'; confirm.focus(); return; }
      try {
        if (!globalThis.crypto?.getRandomValues) throw new Error('no crypto');
        const salt = globalThis.crypto.randomUUID?.() || Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16))).map(b => b.toString(16).padStart(2, '0')).join('');
        if (!setPrivacyPin(await hashPin(pinValue, salt), salt, 'pbkdf2')) { subEl.textContent = 'The PIN could not be saved on this device. Try again, or choose "Set up later".'; return; }
        forgetPinLock();
        if (state.settings?.pinHash) delete state.settings.pinHash;
      } catch {
        subEl.textContent = 'PIN security is unavailable in this browser - leave the PIN boxes blank to set up later.';
        return;
      }
    }
    if (budget.value.trim()) {
      const value = parseAmount(budget.value);
      if (!Number.isFinite(value) || value < 0) { subEl.textContent = 'Enter a non-negative monthly budget, or leave it blank.'; budget.focus(); return; }
      state.settings.monthlyBudget = Math.min(value, MAX_ENTRY_AMOUNT);
    }
    finish();
  };

  primaryEl.onclick = save;
  laterEl.onclick = finish;
  for (const input of [pin, confirm, budget]) input.addEventListener('keydown', e => { if (e.key === 'Enter') save(); });

  document.body.appendChild(overlay);
  queueMicrotask(() => pin.focus());
}

function lockApp() {
  // With no PIN there is no lock to take back: a caller that asked anyway (the
  // menu row is hidden, but the undo/back paths are not the only callers) must
  // leave the session as it is rather than marking it locked behind a screen
  // that will never ask for anything.
  if (!hasPinLock()) return;
  pinUnlocked = false;
  render();
  showPinLock();
}

// ---------- re-locking: idle and the app switcher ----------
// The lock is the whole of this app's access control  localStorage has no
// session and no server to challenge a request  so "unlocked" has to be a
// state the app can take back by itself: a phone set down mid-screen, an
// app-switcher swipe, a tab left behind for the afternoon. Two rules, in one
// place because they share one door:
//
//  1. Untouched for IDLE_LOCK_MS → locked again. This is the ONLY time-based
//     lock, and it is about absence rather than about where the window is:
//     five minutes without a keystroke or a tap locks the app whether that
//     five minutes was spent in front of you or in a background tab.
//  2. The moment the document hides, an opaque cover goes over it. The
//     app-switcher snapshot is taken WHILE hidden, so a cover that waited for
//     the return would be one screenshot too late; it also cannot be a blur
//     (nothing here may re-sample the page behind it, see styles.css), so it
//     paints the app's own surface instead.
//
// There used to be a third: hidden for HIDDEN_LOCK_MS (30s) → locked on the way
// back, measured on RETURN because a hidden tab's timers are throttled past any
// useful resolution. It was removed on 16 Oct 2026 because it charged the PIN
// for every glance at another tab, and a tab switch is not an absence. Nothing
// about the exposure it was covering went away: the cover is still painted the
// instant the window hides, and a real absence still ends in the lock screen via
// rule 1, which runs while hidden too (the timer is armed on the last genuine
// interaction and fires on its own).
const IDLE_LOCK_MS = 5 * 60 * 1000;
let idleTimer = null;

/** Restart the idle clock. Called on every interaction while unlocked; a call
 *  while locked arms nothing, so the lock screen cannot keep itself awake. */
function resetIdleLock() {
  if (idleTimer !== null) clearTimeout(idleTimer);
  idleTimer = null;
  // A session with no PIN is never "unlocked" in the sense that matters here:
  // there is nothing to re-lock, and arming a timer that calls lockApp() would
  // leave pinUnlocked false with no overlay to explain it.
  if (!pinUnlocked || !hasPinLock()) return;
  idleTimer = setTimeout(() => {
    idleTimer = null;
    if (pinUnlocked) lockApp();
  }, IDLE_LOCK_MS);
}

let privacyCover = null;
function showPrivacyCover() {
  if (privacyCover) return;
  // Fixed and above everything, opaque, and inert to input: a click that lands
  // the instant the app returns must reach the app rather than the cover.
  privacyCover = $('div', {
    id: 'privacy-cover',
    'aria-hidden': 'true',
    style: 'position:fixed;inset:0;z-index:100000;background:var(--bg, #F5F5F2);display:flex;align-items:center;justify-content:center;pointer-events:none;',
  }, $('span', { style: 'font-family:"Space Grotesk","Space Grotesk Fallback","Space Grotesk Fallback Roboto","Space Grotesk Fallback DejaVu",sans-serif;font-size:var(--text-lg);letter-spacing:-0.02em;color:var(--muted, #6E6E67);' }, 'cents.'));
  document.body.appendChild(privacyCover);
}
function hidePrivacyCover() {
  if (!privacyCover) return;
  privacyCover.remove();
  privacyCover = null;
}

// Interaction only restarts a clock  never unlocks, never touches state.
for (const ev of ['pointerdown', 'keydown', 'touchstart', 'wheel']) {
  document.addEventListener(ev, resetIdleLock, { passive: true });
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    if (pinUnlocked) showPrivacyCover();
    return;
  }
  // Coming back is what an unlock is: the cover comes off and the idle clock
  // restarts. Deliberately no lockApp() here  the tab you just left is the
  // same unlocked session you come back to, and only rule 1 ends one.
  hidePrivacyCover();
  resetIdleLock();
});

// Only the topmost modal may respond to Escape. Stacked modals (e.g. the
// recurring manager opening the new-recurring editor on top of it) each
// register a document-level capture listener, so without this guard one
// Escape would close every modal at once.
function isTopModal(bg) {
  const bgs = document.querySelectorAll('.modal-bg');
  return bgs.length > 0 && bgs[bgs.length - 1] === bg;
}

/** The click-outside backdrop every dialog shares. `lateClose` returns the
 *  dialog's close function at click time: `close` is declared after the
 *  backdrop in each dialog, so reading it at build time would hit the TDZ. */
function modalBackdrop(lateClose) {
  const bg = $('div', {
    class: 'modal-bg',
    onClick: ev => { if (ev.target === bg) lateClose()(); },
  });
  return bg;
}

// Append a modal so that it paints above the one it was opened from. Equal
// z-indexes fall back to DOM order, which works only while every modal shares
// the same z-index  and two do not on purpose: the lock and onboarding sit above
// the app (10000-10001). A modal opened from one of those would land underneath
// it, so each new modal is lifted one step above the topmost open one.
function stackModal(bg) {
  const top = [...document.querySelectorAll('.modal-bg')].pop();
  const above = Number.parseInt(top ? getComputedStyle(top).zIndex : '', 10);
  if (Number.isFinite(above)) bg.style.zIndex = String(above + 1);
  document.body.appendChild(bg);
}

/* ── Android's back gesture closes a sheet ──
   Every sheet here is a `.modal-bg` (nineteen call sites), the menu's
   `.menu-backdrop`, the slide-to-confirm sheet (`.sc-scrim`, `SlideCommit`)
   or a SweetAlert2 confirm (`.swal2-container`), and each one closes itself on
   Escape (SlideCommit and SweetAlert2 listen on the document, so the dispatched
   Escape reaches them). Rather than
   thread a history hook through twenty call sites, ONE observer watches the
   body for a sheet appearing and pushes a history entry for it  the same
   shape as wireModalFocusTrap() below, and for the same reason: a sheet added
   later is covered without anyone remembering to ask.

   A popstate then closes the top one through the convention every sheet
   already implements  Escape (each modal guards it with isTopModal, so only
   the topmost answers) with a click on the backdrop as the fallback  so back
   does exactly what Escape does, and the new behaviour cannot drift from the
   old one.

   Four rules, each a way this goes wrong:
   1. The lock is never closable by back. `.pin-lock-bg` is a `.modal-bg` like
      any other, and honouring back there would let a stray press dismiss the
      lock screen.
   2. Onboarding is exempt too: a stray press mid-setup must not walk the user
      out of a half-filled first run (it has a visible Skip button for that).
   3. A sheet that closes ITSELF (Save, Cancel, a backdrop tap) gives its entry
      back, and only when that entry is still the top of the stack. The
      deferral to a later task is what makes that check meaningful: the menu's
      own rows close it AND navigate, so by the time the task runs the browser
      has pushed the navigation entry and ours is no longer on top  popping
      then would undo the navigation the user just asked for.

   The known limit: an entry left under such a navigation is still on the
   stack, so the FIRST back press is spent dismissing it (it pops to a URL that
   is already the current one, so nothing visible happens) and the second
   leaves the app. */
const BACK_SURFACE_SELECTOR = '.modal-bg, .menu-backdrop, .sc-scrim, .swal2-container';
function backExempt(el) {
  return el.classList.contains('pin-lock-bg')
    || el.classList.contains('onboarding-bg')
    || el.dataset.noBack === 'true';
}
/** Sheets that own a history entry, in DOM order  the last is the topmost. */
const backSurfaces = () => [...document.querySelectorAll(`${BACK_SURFACE_SELECTOR}[data-back-entry]`)];
let backDepth = 0; // our entries currently on the history stack
let backMine = 0;  // pops this file caused itself, to be ignored

function pushBackEntry(el) {
  el.dataset.backEntry = '1';
  backDepth++;
  try { history.pushState({ centsSurface: true }, ''); }
  catch { backDepth--; delete el.dataset.backEntry; } // no history API: no gesture
}

/** Close the topmost sheet the way a person would. Both exits are the sheet's
 *  own, so nothing here needs to know how any particular sheet shuts. */
function closeTopBackSurface() {
  const top = backSurfaces().pop();
  if (!top) return false;
  // Popstate has just spent this sheet's history entry. Mark it so the removal
  // observer does not give a second entry back - that would pop the sheet
  // underneath and leave it open with no entry of its own.
  top.dataset.backClosed = '1';
  top.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  if (top.isConnected) top.click(); // the backdrop's own onClick
  return true;
}

/** Give a self-closed sheet's entry back  but only if it is still on top, and
 *  on a later task, because the same click may have navigated (see rule 4). */
function returnBackEntry() {
  setTimeout(() => {
    if (backDepth <= 0 || !history.state?.centsSurface) return;
    backDepth--;
    backMine++;
    history.back();
  }, 0);
}

function wireBackGesture() {
  new MutationObserver(records => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (!(node instanceof Element)) continue;
        for (const el of [node, ...node.querySelectorAll(BACK_SURFACE_SELECTOR)]) {
          if (!el.matches?.(BACK_SURFACE_SELECTOR) || backExempt(el) || el.dataset.backEntry) continue;
          pushBackEntry(el);
        }
      }
      for (const node of record.removedNodes) {
        if (!(node instanceof Element)) continue;
        // A sheet can be removed as part of a larger subtree, so every entry it
        // held has to be given back  one return per marked element, not per
        // removed node. A sheet that Back itself closed holds nothing to give.
        const holdsEntry = (el) => el.dataset.backEntry && el.dataset.backClosed !== '1';
        if (holdsEntry(node)) returnBackEntry();
        for (const el of node.querySelectorAll('[data-back-entry]')) {
          if (holdsEntry(el)) returnBackEntry();
        }
      }
    }
  }).observe(document.body, { childList: true });
  // A sheet already open when this is installed (the onboarding overlay mounts
  // during boot) still owns its entry.
  for (const el of document.querySelectorAll(BACK_SURFACE_SELECTOR)) {
    if (!backExempt(el) && !el.dataset.backEntry) pushBackEntry(el);
  }
}

window.addEventListener('popstate', () => {
  if (backMine > 0) { backMine--; return; }
  if (backDepth <= 0) return;
  backDepth--;
  if (!closeTopBackSurface()) backDepth++; // nothing to close: not our press to spend
});

/* Text shared into the app from the share sheet: consumed once by the Add
   screen and never saved (see manifest.json share_target). */
let pendingShare = null;
function readSharedText() {
  let text = '';
  try {
    const params = new URLSearchParams(location.search);
    text = ['title', 'text', 'url'].map(key => params.get(key)).filter(Boolean).join(' ').trim();
  } catch { /* no URL API: nothing was shared */ }
  if (!text) return;
  pendingShare = text;
  // The query is not part of this app's address  dropping it is what stops a
  // reload prefilling the same share again.
  try { history.replaceState(history.state, '', location.pathname + location.hash); } catch {}
}

/** Hand the line shared into the app to the Add screen, once. */
function takePendingShare() {
  const shared = pendingShare;
  pendingShare = null;
  return shared;
}

// ---------- modal focus trap (focus-trap + tabbable) ----------
// One observer traps focus in the TOPMOST `.modal-bg` (stacked modals keep their
// order) and releases it when that element leaves the document, so every modal is
// trapped by construction. Escape and backdrop clicks stay with each modal; if
// focus-trap cannot be fetched the modal still works, just untrapped.
const _modalTraps = new Map();   // .modal-bg → its focus-trap instance
let _trapSyncQueued = false;
function _trapTop() {
  const bgs = [...document.querySelectorAll('.modal-bg')];
  return bgs[bgs.length - 1] || null;
}
function syncModalFocusTrap() {
  _trapSyncQueued = false;
  const top = _trapTop();
  // Released first, and for both reasons: a trap whose modal has left the document
  // (its own close() removed it) would otherwise stay on focus-trap's stack, and a
  // modal that is no longer on top hands focus to the one above it.
  for (const [bg, trap] of [..._modalTraps]) {
    if (bg === top && bg.isConnected) continue;
    _modalTraps.delete(bg);
    try { trap.deactivate(); } catch { /* already gone */ }
  }
  if (!top) return;
  const live = _modalTraps.get(top);
  if (live) {
    if (!live.active) { try { live.activate(); } catch { /* ignore */ } }
    return;
  }
  if (typeof focusTrap === 'undefined') {
    // First modal of the session: fetch tabbable THEN focus-trap (the UMD reads
    // window.tabbable as it loads, so the order is load-bearing  the same trap
    // popper → tippy has), then trap the modal that is open by then.
    loadVendor('tabbable', { js: 'vendor/tabbable.umd.min.js' })
      .then(() => loadVendor('focus-trap', { js: 'vendor/focus-trap.umd.min.js' }))
      .then(syncModalFocusTrap)
      .catch(() => {});
    return;
  }
  try {
    const trap = focusTrap.createFocusTrap(top, {
      // Escape runs the modal's own handler (which knows whether it is the topmost
      // one); clicking outside the container is not a thing that can happen here
      // (the container is the full-screen backdrop) and must not deactivate it.
      escapeDeactivates: false,
      clickOutsideDeactivates: false,
      allowOutsideClick: true,
      // Tabbing from the last control cycles to the first, and back.
      returnFocusOnDeactivate: true,
      fallbackFocus: () => top.querySelector('.modal') || top,
      tabbableOptions: { displayCheck: 'none' },
    });
    _modalTraps.set(top, trap);
    trap.activate();
  } catch (err) { console.error('Focus trap activation failed:', err); }
}
function wireModalFocusTrap() {
  const queue = () => { if (_trapSyncQueued) return; _trapSyncQueued = true; queueMicrotask(syncModalFocusTrap); };
  new MutationObserver(queue).observe(document.body, { childList: true });
  queue();
}

function openPinSettings() {
  const bg = modalBackdrop(() => close);
  const modal = $('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Privacy lock settings', tabindex: '-1', style: 'max-width:420px;' });
  const close = () => { document.removeEventListener('keydown', onKey, true); bg.remove(); };
  const onKey = ev => { if (ev.key === 'Escape') { if (!isTopModal(bg)) return; ev.preventDefault(); close(); } };
  document.addEventListener('keydown', onKey, true);
  bg.appendChild(modal); document.body.appendChild(bg);
  const hadPin = hasPinLock();
  const pin = $('input', { type: 'password', maxlength: '20', autocomplete: 'new-password', placeholder: hadPin ? 'New PIN (leave blank to keep)' : 'Your PIN', 'aria-label': 'New PIN' });
  const confirm = $('input', { type: 'password', maxlength: '20', autocomplete: 'new-password', placeholder: 'Repeat PIN', 'aria-label': 'Repeat PIN' });
  const status = $('p', { class: 'muted', style: 'font-size:var(--text-xs);min-height:18px;' }, hadPin ? 'Your PIN is kept on this device only. It stops someone who picks up your phone from opening the app.' : 'No PIN is set, so cents. opens without a lock on this device. Set one here to lock it.');
  const save = async () => {
    const value = pin.value.trim();
    // Blank keeps the PIN that is already there  and with none there is nothing
    // to keep, so the field has to be filled before the app can lock at all.
    if (!value) {
      if (hadPin) { close(); return; }
      status.textContent = 'Enter a PIN to lock the app.';
      pin.focus();
      return;
    }
    if (!/^[a-zA-Z0-9]{4,20}$/.test(value)) { status.textContent = 'Use 4-20 letters or numbers.'; pin.focus(); return; }
    if (value !== confirm.value.trim()) { status.textContent = 'The PINs do not match.'; confirm.focus(); return; }
    try {
      if (!globalThis.crypto?.getRandomValues) throw new Error('Secure randomness is unavailable');
      const salt = globalThis.crypto.randomUUID?.() || Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16))).map(b => b.toString(16).padStart(2, '0')).join('');
      const saved = setPrivacyPin(await hashPin(value, salt), salt, 'pbkdf2');
      if (!saved) { status.textContent = 'The PIN could not be saved on this device. Try again in a moment.'; return; }
      forgetPinLock();
      // Remove any legacy in-state fallback once the device-only credential is
      // definitely stored, so exports/sync cannot retain stale PIN material.
      if (state.settings?.pinHash) delete state.settings.pinHash;
      persist(); pinUnlocked = true; resetIdleLock(); close();
      toast(hadPin ? 'PIN changed.' : 'PIN set - cents. locks on this device from now on.');
      render();
    } catch (err) {
      status.textContent = 'PIN security is unavailable in this browser.';
    }
  };
  // Biometric row - hidden until the platform-authenticator check resolves.
  const bioRow = $('div', { style: 'display:none;align-items:center;justify-content:space-between;gap:var(--space-3);margin-top:var(--space-4);padding-top:14px;border-top:1px solid var(--line);' });
  modal.append(
    $('div', { style: 'display:flex;justify-content:space-between;align-items:center;margin-bottom:var(--space-4);' }, $('h2', { class: 'serif', style: 'font-size:var(--text-2xl);font-weight:400;' }, 'Privacy lock'), $('button', { type: 'button', class: 'btn-link', onClick: close }, 'Close')),
    $('p', { class: 'serif', style: 'font-size:var(--text-base);' }, hadPin ? 'Change or remove your PIN.' : 'Set a PIN to lock cents. on this device.'),
    $('div', { style: 'display:flex;flex-direction:column;gap:var(--space-3);margin:var(--space-5) 0;' }, pin, confirm),
    status,
    bioRow,
    $('div', { style: 'display:flex;justify-content:flex-end;gap:var(--space-2);margin-top:18px;' },
      // There is no default to reset TO. Removing the PIN is the way back to an
      // unlocked app, and it is the only thing that should ever remove a
      // credential  so a fingerprint registered behind it goes too.
      hadPin ? $('button', { type: 'button', class: 'btn btn-danger', onClick: () => {
        if (!clearPrivacyPin()) { toast('The PIN could not be removed. Reload the page and try again.'); return; }
        forgetPinLock();
        clearBiometricCredential();
        if (state.settings?.pinHash) delete state.settings.pinHash;
        persist();
        pinUnlocked = true;
        resetIdleLock();
        close();
        toast('PIN removed - cents. opens without a lock on this device.');
        render();
      } }, 'Remove PIN') : null,
      $('button', { type: 'button', class: 'btn btn-primary', onClick: save }, hadPin ? 'Save PIN' : 'Set PIN'),
    ),
  );
  queueMicrotask(() => pin.focus());
  biometricSupported().then(ok => {
    if (!ok || !bg.isConnected) return;
    bioRow.style.display = 'flex';
    const fill = () => {
      const cred = hasBiometricCredential();
      const label = biometricLabel();
      bioRow.replaceChildren();
      bioRow.append(
        $('span', { style: 'font-size:var(--text-sm);color:var(--muted);' }, cred
          ? 'Unlock with ' + label + ' is on for this device.'
          : 'Unlock with ' + label + ' instead of the PIN.'),
        $('button', { type: 'button', class: cred ? 'btn btn-danger' : 'btn btn-ghost', style: 'padding:6px var(--space-3);font-size:var(--text-xs);', onClick: () => {
          if (cred) {
            if (clearBiometricCredential()) { toast('Unlock with ' + label + ' disabled.'); fill(); }
            else { toast('Unlock with ' + label + ' could not be turned off. Reload the page and try again.'); }
          } else {
            registerBiometric().then(res => {
              if (!bg.isConnected) return;
              if (res.ok) { toast('Unlock with ' + label + ' enabled.'); fill(); }
              else if (res.reason === 'cancelled') { toast('Unlock with ' + label + ' not enabled - you can try again.'); }
              else { toast('Unlock with ' + label + ' is not available on this device.'); }
            });
          }
        } }, cred ? 'Disable' : 'Enable'),
      );
    };
    fill();
  });
}

/** Stamp the settings fields whose VALUE changed since the last write. The
 *  cloud merge takes each field from the side that edited it later; a whole
 *  document timestamp cannot say that, so a budget changed at 10:00 and a
 *  currency changed at 10:05 on another device would lose one of the two.
 *  One small JSON compare per field, and only on a write. */
function stampSettingChanges() {
  const stamp = new Date().toISOString();
  const times = { ...(state.settings.settingUpdatedAt || {}) };
  const next = {};
  for (const [key, value] of Object.entries(state.settings)) {
    if (key === 'settingUpdatedAt') continue;
    const json = JSON.stringify(value);
    next[key] = json;
    if (settingsSnapshot && settingsSnapshot[key] !== json) times[key] = stamp;
  }
  for (const key of Object.keys(settingsSnapshot || {})) {
    if (!(key in next)) times[key] = stamp;
  }
  state.settings.settingUpdatedAt = times;
  settingsSnapshot = next;
}

let persistFlushQueued = false;
let persistDirtyAgain = false;
// Freeze any Tesco shift that has passed the two-week cutoff, and stamp any
// shift that arrived without its date's rate (a sync merge from an older
// device). Runs on every save and once at boot, so the lock happens by itself.
function applyBasePayLocks() {
  const t = state.tesco;
  if (!t || !Array.isArray(t.shifts) || !t.shifts.length) return;
  const backfill = backfillBasePayRates(t.shifts, state.settings);
  const locked = lockDueShifts(backfill.shifts, state.settings, today());
  if (backfill.stamped > 0 || locked.locked > 0) t.shifts = locked.shifts;
}

function persist() {
  applyBasePayLocks();
  state.lastLocalChangeAt = new Date().toISOString();
  ensureCashCoins();
  stampSettingChanges();
  clearBalanceCaches();
  syncRevision++;
  const writeNow = () => {
    // A rejected write (storage full, or blocked entirely) means the change the
    // user just made is not on disk. Say so once, rather than letting a reload
    // silently reveal that it never saved.
    if (saveState(state) === false) {
      if (!saveFailureNotified) {
        saveFailureNotified = true;
        raiseNotice(SAVE_FAIL_NOTICE);
      }
      return false;
    }
    saveFailureNotified = false;
    return true;
  };
  const firstWriteOk = writeNow();
  if (persistFlushQueued) { persistDirtyAgain = true; }
  else {
    persistFlushQueued = true;
    queueMicrotask(() => {
      persistFlushQueued = false;
      if (persistDirtyAgain) { persistDirtyAgain = false; writeNow(); }
    });
  }
  scheduleSyncPush();
  return firstWriteOk;
}

// ---------- the Tesco Pay screen is fetched on first visit ----------
// tesco.js (~240 KB) is loaded by _render() on demand; tesco-pay.js (~21 KB) is
// the static half the dashboard reads. A cold miss draws a placeholder until the
// module's own render() replaces it; a failure is reported and re-armed.
let _tescoModule = null;       // the module once it has loaded
let _tescoLoading = false;     // an import is in flight

/** The Tesco module, or null while its import runs  which it starts. */
function tescoScreen() {
  if (_tescoModule) return _tescoModule;
  if (!_tescoLoading) {
    _tescoLoading = true;
    import('./tesco.js')
      // Re-render only when the reader is actually on Tesco. A warm-up from
      // pointing at (or tabbing to) the nav link happens on every screen, and an
      // unconditional render there rebuilds the page under the reader's focus
      // and throws the focused node away.
      .then(mod => { _tescoModule = mod; if (currentRoute() === 'tesco') render(); })
      .catch(err => {
        _tescoLoading = false;
        console.warn('cents: the Tesco Pay screen could not be loaded', err);
        toast('The Tesco Pay screen could not be loaded. Check your connection, then tap Tesco Pay again.');
      });
  }
  return null;
}

// Intent warm-up: pointing at (or tabbing to) a Tesco link starts the fetch, so
// a click on the tab is usually already there. Delegated, because every screen
// rebuilds its own nav  and it is the same call the route switch makes.
function warmTescoScreen(ev) {
  const el = ev.target && ev.target.closest ? ev.target.closest('a[href="#tesco"]') : null;
  if (el) void tescoScreen();
}
document.addEventListener('pointerover', warmTescoScreen);
document.addEventListener('focusin', warmTescoScreen);

/** One skeleton style for a screen whose module is still on its way. */
function loadingSkeleton(title, { heading = 'h1' } = {}) {
  const c = $('section', { class: 'page-section', 'aria-label': title });
  c.appendChild($('div', { class: 'page-title-row' }, $(heading, { class: 'page-title' }, title)));
  c.appendChild($('div', { class: 'dash-skeleton', 'aria-hidden': 'true' },
    $('div', { class: 'dash-skel dash-skel-tabs' }),
    $('div', { class: 'dash-skel-row' },
      $('div', { class: 'dash-skel dash-skel-hero' }),
      $('div', { class: 'dash-skel dash-skel-side' }),
      $('div', { class: 'dash-skel dash-skel-side' }),
    ),
    $('div', { class: 'dash-skel-row' },
      $('div', { class: 'dash-skel dash-skel-goal' }),
      $('div', { class: 'dash-skel dash-skel-chart' }),
    ),
    $('div', { class: 'dash-skel dash-skel-table' }),
  ));
  return c;
}

/** Drawn between asking for the module and having it. */
function tescoLoadingCard() {
  // h2: while this skeleton is up, the route's hidden h1 is the page heading.
  return loadingSkeleton('Tesco Pay', { heading: 'h2' });
}

// ---------- the Add, History and Balances screens are fetched on first visit ----------
// None of them is needed for the first screen (Dashboard, the PIN lock or the
// onboarding sheet), so they are imported on the first visit to their tab  the
// same shape as tescoScreen() and insightsScreen(). The module's own render()
// replaces the skeleton when it lands; a warm-up from pointing at or tabbing to
// a nav link starts the fetch before the click.
const SCREEN_MODULES = {
  add: { title: 'New entry', load: () => import('./screen-add.js') },
  history: { title: 'History', load: () => import('./screen-history.js') },
  balances: { title: 'Balances', load: () => import('./screen-balances.js') },
};
const _screenModules = {};
const _screenPromises = {};
function screenModule(name) {
  if (_screenModules[name]) return _screenModules[name];
  if (!_screenPromises[name]) {
    const def = SCREEN_MODULES[name];
    _screenPromises[name] = def.load()
      .then(mod => {
        _screenModules[name] = mod;
        // Only rebuild a screen the reader is actually on; a warm-up from the
        // nav runs on every screen and must not throw focus away.
        if (currentRoute() === name) render();
        return mod;
      })
      .catch(err => {
        _screenPromises[name] = null;
        console.warn(`cents: the ${def.title} screen could not be loaded`, err);
        toast(`The ${def.title} screen could not be loaded. Check your connection, then tap ${def.title} again.`);
      });
  }
  return null;
}
function warmLazyScreen(ev) {
  const el = ev.target && ev.target.closest ? ev.target.closest('a[href="#add"], a[href="#history"], a[href="#balances"]') : null;
  if (!el) return;
  const name = el.getAttribute('href').slice(2);
  if (SCREEN_MODULES[name]) screenModule(name);
}
document.addEventListener('pointerover', warmLazyScreen);
document.addEventListener('focusin', warmLazyScreen);

// ---------- restoring a backup ----------
// Export has always existed; reading a file back did not, which made "Export
// data" a one-way door  including the notice a full quota raises, which tells
// the user to export a backup it could never open again. A restore is a MERGE
// (mergeStates, the same union the cloud path uses), so it can only ever add:
// the newest version of each entry wins, tombstones still hold, and nothing
// already on this device is deleted. storage.js owns the rules for reading the
// file (parseBackup) so they are covered by scripts/test-app-rules.mjs rather
// than checked by hand.
let restoreInput = null;

/** Why a file was refused, in the words a user can act on. */
const BACKUP_REFUSAL = {
  empty: 'That file is empty.',
  'too-large': 'That file is far too large to be one of this app\u2019s backups.',
  unreadable: 'That file is not valid JSON - it may be truncated. Try another copy.',
  'not-a-backup': 'That file is not a cents. backup: it has no list of entries.',
};

function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return '0 KB';
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/** The one file-picking path, shared by Restore and the quarantined copy. */
function openRestorePicker() {
  if (!restoreInput) {
    restoreInput = $('input', { type: 'file', accept: '.json,application/json', class: 'restore-file', 'aria-label': 'Choose a backup file', style: 'display:none;' });
    restoreInput.addEventListener('change', () => {
      const file = restoreInput.files && restoreInput.files[0];
      // Clear the value so picking the same file twice in a row fires again.
      restoreInput.value = '';
      if (file) void restoreFromFile(file);
    });
    document.body.appendChild(restoreInput);
  }
  restoreInput.click();
}

async function restoreFromFile(file) {
  if (file.size > MAX_BACKUP_BYTES) { toast(BACKUP_REFUSAL['too-large']); return; }
  let text;
  try {
    text = await file.text();
  } catch {
    toast('That file could not be read.');
    return;
  }
  await restoreFromText(text, file.name || 'that file');
}

/**
 * Merge a validated backup document into this device's document.
 *
 * `source` is only ever used in the wording. The undo is one step and reverts
 * the WHOLE document to what it was a moment ago (a merge touches settings and
 * the Tesco tables, not just entries, so an entry-only journal would be the
 * wrong shape)  it is therefore session-scoped, and clearing the reload-safe
 * journal is deliberate: the older journal describes a different action.
 */
async function applyRestore(backupState, source) {
  const before = JSON.parse(JSON.stringify(state));
  const merged = validateState(mergeStates(state, backupState));
  const added = merged.entries.length - state.entries.length;
  const addedShifts = (merged.tesco?.shifts?.length || 0) - (state.tesco?.shifts?.length || 0);
  if (!added && !addedShifts && JSON.stringify(merged.settings) === JSON.stringify(state.settings)) {
    toast('Nothing to restore: this device already has everything in that file.');
    return;
  }
  state = merged;
  // The merge keeps this device's cash settings whenever its own timestamp is
  // newer than the file's, which is the ordinary case for a restore  and that
  // is exactly how a restored ledger ends up with entries on Cash and a €0.00
  // balance. Re-anchor from the file before anything is written.
  adoptBackupCash(backupState);
  persist();
  render();
  // Every journal record describes the document this restore has just replaced:
  // left in place, undoing one later would re-add entries from the OLD ledger
  // over the restored one. The restore's own undo is session-scoped (a
  // whole-document snapshot, deliberately not serialisable), so the reload-safe
  // stack is emptied rather than added to.
  clearUndoJournal();
  trackAction(() => { state = validateState(before); persist(); render(); }, 'restore from backup');
  const trimNotice = takeTescoTrimNotice();
  if (trimNotice) raiseNotice(trimNotice);
  const parts = [];
  if (added > 0) parts.push(`${added} ${added === 1 ? 'entry' : 'entries'}`);
  if (addedShifts > 0) parts.push(`${addedShifts} ${addedShifts === 1 ? 'shift' : 'shifts'}`);
  toast(`Restored ${parts.length ? parts.join(' and ') : 'settings'} from ${source}.`);
}

let restoreConfirmOpen = false;

async function restoreFromText(text, source) {
  const verdict = parseBackup(text);
  if (!verdict.ok) { toast(BACKUP_REFUSAL[verdict.reason] || 'That file could not be read as a backup.'); return; }
  // A ledger can hold Tesco shifts without a single spending entry, and that
  // backup is not empty: its shifts and payslips are the whole of that user's
  // data. Counting only entries refused it with "That backup is empty."
  const shifts = verdict.shifts || 0;
  const slips = verdict.payslips || 0;
  if (!verdict.kept && !shifts && !slips) {
    toast(verdict.dropped
      ? `That backup has ${verdict.dropped} entries and none of them could be read.`
      : 'That backup is empty.');
    return;
  }
  if (restoreConfirmOpen) return;   // a second pick while the dialog is up
  restoreConfirmOpen = true;
  let ok = false;
  const counted = [];
  if (verdict.kept) counted.push(`${verdict.kept} ${verdict.kept === 1 ? 'entry' : 'entries'}`);
  if (shifts) counted.push(`${shifts} ${shifts === 1 ? 'shift' : 'shifts'}`);
  if (slips) counted.push(`${slips} ${slips === 1 ? 'payslip week' : 'payslip weeks'}`);
  try {
    ok = await swalConfirm({
      title: 'Restore this backup?',
      text: `Merge ${counted.join(' and ')} from ${source}? Nothing on this device is deleted - the newest version of each entry wins.`
        + (verdict.dropped ? ` (${verdict.dropped} unreadable ${verdict.dropped === 1 ? 'entry was' : 'entries were'} skipped.)` : ''),
      confirmButtonText: 'Restore',
    });
  } finally {
    restoreConfirmOpen = false;
  }
  if (!ok) return;
  await applyRestore(verdict.state, source);
}

// ---------- the spreadsheet, read back ----------
// The counterpart to Export CSV. Same shape as the restore path on purpose:
// one file picker, a parse that never throws and explains itself, one confirm,
// and then applyRestore()'s whole-document undo  a CSV merge is the same
// "merge and let Undo take it back" promise a .json restore makes.
let csvInput = null;
let csvConfirmOpen = false;

function openCsvPicker() {
  if (!csvInput) {
    csvInput = $('input', { type: 'file', accept: '.csv,text/csv,text/plain', class: 'restore-file', 'aria-label': 'Choose a CSV file', style: 'display:none;' });
    csvInput.addEventListener('change', () => {
      const file = csvInput.files && csvInput.files[0];
      // Clear the value so picking the same file twice in a row fires again.
      csvInput.value = '';
      if (file) void importCsvFromFile(file);
    });
    document.body.appendChild(csvInput);
  }
  csvInput.click();
}

/** Export CSV with an optional date range. Shows a small dialog so the user can
 *  restrict which rows are written before downloading. */
function openExportCsvDialog() {
  const fromInput = $('input', { type: 'date', 'aria-label': 'From date', style: 'width:130px;font-size:var(--text-xs);padding:var(--space-1) var(--space-2);border:1px solid var(--line);border-radius:var(--radius);' });
  const toInput = $('input', { type: 'date', 'aria-label': 'To date', style: 'width:130px;font-size:var(--text-xs);padding:var(--space-1) var(--space-2);border:1px solid var(--line);border-radius:var(--radius);' });
  const bg = modalBackdrop(() => close);
  const modal = $('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Export CSV', tabindex: '-1', style: 'max-width:420px;' });
  bg.appendChild(modal);
  document.body.appendChild(bg);
  const close = () => { document.removeEventListener('keydown', onKey, true); bg.remove(); };
  const onKey = ev => { if (ev.key === 'Escape') { if (!isTopModal(bg)) return; ev.preventDefault(); close(); } };
  document.addEventListener('keydown', onKey, true);
  const go = () => {
    closeAppMenu();
    close();
    const from = fromInput.value || '';
    const to = toInput.value || '';
    let entries = state.entries;
    if (from || to) {
      entries = entries.filter(e => {
        if (from && e.date < from) return false;
        if (to && e.date > to) return false;
        return true;
      });
    }
    exportEntriesCsv(state, { category: categoryLabel, method: methodLabel }, { entries });
    toast(`Exported ${entries.length} entry${entries.length !== 1 ? 's' : ''}.`);
  };
  modal.appendChild($('div', { class: 'page-title-row' },
    $('h2', { class: 'page-title' }, 'Export CSV'),
    $('button', { type: 'button', class: 'btn-link', onClick: close, 'aria-label': 'Close' }, 'Close'),
  ));
  modal.appendChild($('div', { style: 'display:flex;gap:var(--space-2);align-items:center;margin-bottom:var(--space-6);' },
    $('div', null,
      $('label', { class: 'eyebrow', style: 'display:block;margin-bottom:6px;' }, 'From date'),
      fromInput,
    ),
    $('div', null,
      $('label', { class: 'eyebrow', style: 'display:block;margin-bottom:6px;' }, 'To date'),
      toInput,
    ),
  ));
  modal.appendChild($('div', { style: 'display:flex;justify-content:flex-end;gap:var(--space-2);margin-top:var(--space-6);' },
    $('button', { type: 'button', class: 'btn btn-ghost', onClick: close }, 'Cancel'),
    $('button', { type: 'button', class: 'btn btn-primary', onClick: go }, 'Export'),
  ));
}

/** The label → id mirrors of categoryLabel/methodLabel. entriesCsv() is handed
 *  the forward pair at export time; these are the same rules asked the other
 *  way, against the SAME tables (allCategories()/everyMethod()), so a custom
 *  category named "Groceries" on this device resolves to the id it was
 *  exported from and a label that matches nothing is left for validateEntry
 *  to judge (it passes the raw cell through as an id  a hand-edited file that
 *  already carries ids round trips too). */
function csvCategoryId(label) {
  const want = String(label).trim().toLowerCase();
  return allCategories().find(category => String(category.label).trim().toLowerCase() === want)?.id || null;
}
function csvMethodId(label) {
  const want = String(label).trim().toLowerCase();
  return everyMethod().find(method => String(method.label).trim().toLowerCase() === want)?.id || null;
}

async function importCsvFromFile(file) {
  if (file.size > MAX_BACKUP_BYTES) { toast(CSV_REFUSAL['too-large']); return; }
  let text;
  try {
    text = await file.text();
  } catch {
    toast('That file could not be read.');
    return;
  }
  await importCsvFromText(text, file.name || 'that file');
}

async function importCsvFromText(text, source) {
  const verdict = parseEntriesCsv(text, { category: csvCategoryId, method: csvMethodId }, state.entries);
  if (!verdict.ok) { toast(CSV_REFUSAL[verdict.reason] || 'That file could not be read as a CSV.'); return; }
  if (!verdict.kept) {
    toast(verdict.duplicates && !verdict.dropped
      ? `${verdict.duplicates === 1 ? 'That row is' : `Those ${verdict.duplicates} rows are`} already in your ledger.`
      : verdict.dropped
        ? `That CSV has ${verdict.dropped} ${verdict.dropped === 1 ? 'row' : 'rows'} and none of them could be read.`
        : 'That CSV has no rows under its header.');
    return;
  }
  if (csvConfirmOpen) return;   // a second pick while the dialog is up
  csvConfirmOpen = true;
  let ok = false;
  try {
    ok = await swalConfirm({
      title: 'Import this CSV?',
      text: `An import adds rows. It never removes one. Merge ${verdict.kept} ${verdict.kept === 1 ? 'entry' : 'entries'} from ${source} into what is already here?`
        + (verdict.dropped ? ` (${verdict.dropped} unreadable ${verdict.dropped === 1 ? 'row was' : 'rows were'} skipped.)` : '')
        + (verdict.duplicates ? ` (${verdict.duplicates} ${verdict.duplicates === 1 ? 'row' : 'rows'} already in your ledger.)` : ''),
      confirmButtonText: 'Import',
    });
  } finally {
    csvConfirmOpen = false;
  }
  if (!ok) return;
  await applyRestore({ entries: verdict.entries }, source);
}

// A document that could not be parsed is parked under a quarantine key by
// loadState rather than dropped, and until now nothing could reach it: the
// notice named a storage key at a user who has no way to open one. Offer the
// copy back  as a restore when it can be read at all, and as a download when
// it cannot, because those bytes are the only copy of that ledger.
async function recoverQuarantine() {
  // Newest first, and keep walking: a later bad save lands in front of the copy
  // that still opens, and that older one is exactly what this screen is for.
  const copies = unreadableBackups();
  if (!copies.length) { toast('There is no unreadable copy stored on this device.'); return; }
  let chosen = null;
  for (const raw of copies) {
    const verdict = parseBackup(raw);
    if (verdict.ok && (verdict.kept || verdict.shifts || verdict.payslips)) { chosen = { raw, verdict }; break; }
  }
  if (chosen) {
    const verdict = chosen.verdict;
    const parts = [];
    if (verdict.kept) parts.push(`${verdict.kept} ${verdict.kept === 1 ? 'entry' : 'entries'}`);
    if (verdict.shifts) parts.push(`${verdict.shifts} ${verdict.shifts === 1 ? 'shift' : 'shifts'}`);
    if (verdict.payslips) parts.push(`${verdict.payslips} ${verdict.payslips === 1 ? 'payslip week' : 'payslip weeks'}`);
    const ok = await swalConfirm({
      title: 'Restore the kept copy?',
      text: `A copy of a document this app could not read is still on this device. It holds ${parts.join(' and ')}. Merge it in, or cancel and keep it where it is.`,
      confirmButtonText: 'Merge it in',
    });
    if (!ok) return;
    await applyRestore(verdict.state, 'the kept copy');
    return;
  }
  const raw = copies[0];
  const ok = await swalConfirm({
    title: 'Download the kept copy?',
    text: 'This copy cannot be read as a document, so it cannot be merged. It can be downloaded, which is the only way to keep it - a backup taken before it was damaged may still open.',
    confirmButtonText: 'Download',
  });
  if (!ok) return;
  downloadText(`cents-unreadable-${today()}.json`, raw, 'application/json');
  toast('Downloaded the kept copy.');
}

// ---------- durable storage ----------
// The document lives in localStorage, which browsers may evict under storage
// pressure  for a local-first ledger that is the whole of the user's data. A
// "persistent" origin is granted without a prompt to a site the user engages
// with, and the call is a no-op once granted, so it is asked for on every boot.
// Failure is silent by design: the app works either way.
async function requestDurableStorage() {
  try {
    if (!navigator.storage || typeof navigator.storage.persist !== 'function') return;
    if (await navigator.storage.persisted()) return;
    await navigator.storage.persist();
  } catch { /* unsupported, or refused */ }
}

/** "1.2 MB · browser keeps this copy" for the Data menu: the document's own size (localStorage
 *  keeps UTF-16, so two bytes a character) and whether the browser has promised
 *  to keep it. */
async function storageFootprint() {
  const chars = (readStateText() || '').length;
  let durable = false;
  try { durable = !!(navigator.storage && await navigator.storage.persisted()); } catch { /* not supported */ }
  return `${formatBytes(chars * 2)}, ${durable ? 'browser keeps this copy' : 'browser may clear this copy'}`;
}

// ---------- the GitHub mirror's gap ----------
// A save commits to the cloud store first and the GitHub copy is written after
// it, so a save can succeed with the repo still holding an older document  and
// until now nothing said so: the failure was logged on the server, and the
// sentence that described it never reached a screen. The proxy now compares the
// two after every save (the record's version against the repo blob's own bytes)
// and records the verdict with the document, so the app's half is to say it out
// loud: a toast the moment a gap appears or clears, and the Data menu's own line,
// which asks for a fresh comparison whenever that menu is opened.
function noteMirrorVerdict(verdict) {
  if (!verdict || typeof verdict.state !== 'string') return;
  const before = mirrorStatus(getSyncSettings().mirror);
  const now = mirrorStatus(verdict);
  patchSyncSettings({ mirror: verdict });
  // One toast per transition, never per poll: a gap that lasts an hour is one
  // thing to say once, and from then on the Data menu's line is what carries it.
  if (now.gap && !before.gap) {
    // Longer than a plain notice: this one is a fact about where the user's data
    // is, and it is the only time it is said before the Data menu repeats it.
    toast($('span', { style: 'display:inline-flex;align-items:center;gap:var(--space-2);color:color-mix(in srgb, var(--negative) 45%, var(--bg));text-align:left;' },
      iconSpan('alert'), `GitHub mirror: ${now.label} - ${now.notice}`), null, null, 8000);
  } else if (!now.gap && before.gap) {
    toast('The GitHub copy of your data is up to date again.');
  }
}

/** The Data menu's mirror line: a label, the verdict, and the sentence that
 *  explains it. Built once per menu level, then filled in place. */
function mirrorRowEl() {
  const value = $('span', { class: 'display-num', style: 'font-size:var(--text-xs);' }, 'Checking\u2026');
  const note = $('span', { class: 'menu-info-note' });
  const row = $('div', { class: 'menu-info mirror-line' },
    $('span', { class: 'muted', style: 'font-size:var(--text-xs);letter-spacing:0;text-transform:none;font-weight:600;' }, 'GitHub mirror'),
    value,
    note,
  );
  return { row, value, note };
}

function paintMirrorRow(parts, status) {
  parts.value.textContent = status.known ? status.label : 'Checking\u2026';
  parts.note.textContent = status.known ? status.detail : 'Asking the cloud for the last comparison.';
  parts.row.classList.toggle('gap', !!status.gap);
}

/**
 * Fill the Data menu's mirror line: what the device last saw, then the live
 * comparison, which is what makes the line describe the state NOW rather than
 * the state at the last save  a save is answered before its mirror write lands,
 * so the recorded verdict can be minutes older than what a reader is worried
 * about.
 *
 * A comparison that could not run leaves the last verdict on screen and says it
 * could not be refreshed. The one thing this must never do is stay quiet in a
 * way that reads as "fine": 'pending' is not a pass, so a check taken inside the
 * window where a save is still being mirrored is asked once more rather than
 * left there as the final word.
 */
async function refreshMirrorRow(parts) {
  const cached = mirrorStatus(getSyncSettings().mirror);
  paintMirrorRow(parts, cached);
  const s = getSyncSettings();
  if (!s.enabled || !s.endpoint || !s.password) {
    // No cloud copy at all: that is not a mirror that is failing, and saying so
    // either way would be an alarm about a feature this device never turned on.
    parts.value.textContent = 'No cloud copy';
    parts.note.textContent = 'Cloud sync is off on this device, so there is nothing in the cloud to mirror.';
    parts.row.classList.remove('gap');
    return;
  }
  let r = await syncCheckMirror();
  if (!r.ok) {
    if (!parts.row.isConnected) return;
    const why = r.message || r.reason || 'unreachable';
    parts.note.textContent = cached.known
      ? `${cached.detail} (Could not compare just now: ${why}.)`
      : `Could not compare the two copies just now: ${why}.`;
    return;
  }
  // A save's mirror write is given one more moment: `pending` means the check
  // that owed this version an answer has not landed yet.
  if (r.mirror.state === 'pending') {
    await new Promise(resolve => setTimeout(resolve, 3000));
    if (!parts.row.isConnected) return;
    const again = await syncCheckMirror();
    if (again.ok) r = again;
    if (!parts.row.isConnected) return;
  }
  noteMirrorVerdict(r.mirror);
  paintMirrorRow(parts, mirrorStatus(r.mirror));
}

// ---------- a second tab is a second copy of the document ----------
// Every tab holds the whole document in memory and every save writes ALL of it
// back, so the tab that writes second erases the entry the other one just added
//  there is no per-entry write to collide safely. A storage event is the
// browser saying another tab wrote; the tab that still holds something the
// writer did not merges the two documents and writes the union back.
// foreignWriteNeeded() is what stops the two writing at each other forever:
// after one round trip neither side has anything the other lacks, so nobody
// writes again. The document is re-read from storage rather than taken from
// ev.newValue, because the event is a notification, not a snapshot (and
// newValue is null when a key is removed).
let foreignWriteTimer = 0;

function reconcileForeignWrite() {
  foreignWriteTimer = 0;
  const raw = readStateText();
  if (!raw) return;
  let incoming;
  try { incoming = JSON.parse(raw); } catch { return; }
  if (!incoming || typeof incoming !== 'object' || !Array.isArray(incoming.entries)) return;
  const merged = validateState(mergeStates(state, incoming));
  const needed = foreignWriteNeeded(merged, incoming);
  // Adopt either way: the other tab's document is part of ours now. Only write
  // when this tab holds something the other does not.
  state = merged;
  if (needed) persist();
  render();
  if (!hasPinLock() || pinUnlocked) toast('Updated from another tab.');
}

window.addEventListener('storage', (ev) => {
  if (!ev || ev.key !== STATE_KEY) return;
  clearTimeout(foreignWriteTimer);
  foreignWriteTimer = setTimeout(reconcileForeignWrite, 120);
});

function isUsableCloudContent(content) {
  return !!content && typeof content === 'object' && !Array.isArray(content) && Array.isArray(content.entries);
}

// Device-only PIN fallback material must never leave this browser, even when
// localStorage is unavailable and the legacy hash is temporarily retained.
function cloudPayload() {
  const payload = JSON.parse(JSON.stringify(state));
  if (payload.settings && typeof payload.settings === 'object') delete payload.settings.pinHash;
  return payload;
}

function hasLocalDataToProtect() {
  const settings = state.settings || {};
  return state.entries.length > 0
    || !!state.localResetAt
    || (Array.isArray(settings.recurring) && settings.recurring.length > 0)
    || (Array.isArray(settings.customCategories) && settings.customCategories.length > 0)
    || Object.values(settings.coins || {}).some(count => Number(count) > 0)
    || Number(settings.tescoVouchers || 0) > 0;
}

// ---------- merge-based reconciliation ----------
// Every pull path (boot, poll, manual, conflict recovery) funnels through
// applyReconcile. Merging never discards data: entries are unioned (newest
// version wins per entry), deletion tombstones are honored, and a newer
// reset on either side wins wholesale.

// Delete tombstones: an id stays here until every device has merged, so a
// deleted entry can never resurrect from another device's older copy.
//
// The cap is a bound on the document, not a policy: a tombstone is NOT aged out,
// because the one that would be dropped is exactly the one an old device could
// still use to bring a row back. It is three times the old 4,000 bound and far
// beyond a personal ledger's lifetime of deletes; when it IS reached, the oldest
// go first, because the newest are what a device that has not merged yet still
// needs to hear about.
const MAX_TOMBSTONES = 12_000;
function tombstoneIds(ids) {
  const settings = state.settings || (state.settings = {});
  const list = Array.isArray(settings.deletedEntryIds) ? settings.deletedEntryIds : [];
  const set = new Set(list);
  let changed = false;
  for (const id of ids) { if (id && !set.has(id)) { set.add(id); changed = true; } }
  if (changed) {
    const capped = [...set];
    if (capped.length > MAX_TOMBSTONES) capped.splice(0, capped.length - MAX_TOMBSTONES);
    settings.deletedEntryIds = capped;
  }
}
function untombstoneIds(ids) {
  const settings = state.settings;
  if (!settings || !Array.isArray(settings.deletedEntryIds)) return;
  const set = new Set(settings.deletedEntryIds);
  let changed = false;
  for (const id of ids) { if (id && set.delete(id)) changed = true; }
  if (changed) settings.deletedEntryIds = [...set];
}

// Whose reset is newer? A reset is a deliberate "start over" - the newer
// reset wins wholesale and the other side's pre-reset data is discarded.
function resetWinnerOver(cloudContent) {
  const localReset = state.localResetAt ? Date.parse(state.localResetAt) : NaN;
  const cloudReset = cloudContent?.localResetAt ? Date.parse(cloudContent.localResetAt) : NaN;
  const hasLocal = Number.isFinite(localReset);
  const hasCloud = Number.isFinite(cloudReset);
  if (hasLocal && !hasCloud) return 'local';
  if (!hasLocal && hasCloud) return 'cloud';
  if (hasLocal && hasCloud) return localReset === cloudReset ? 'tie' : (localReset > cloudReset ? 'local' : 'cloud');
  return 'none';
}

function adoptState(raw) {
  state = validateState(raw);
  clearBalanceCaches();
  // A merged cloud copy is worthless if it cannot be written: say so, or the
  // next reload quietly loses what the toast called "synced".
  if (saveState(state) === false) {
    saveFailureNotified = true;
    raiseNotice('The synced copy could not be saved on this device: it is out of space. Export a backup (menu \u2192 Data \u2192 Export data), then remove some entries and try again.');
  } else {
    saveFailureNotified = false;
  }
  // A merged cloud copy can carry more Tesco rows than the tab keeps. The
  // validator counts what it had to leave out; say so now rather than at the
  // next boot, when the user has no idea what changed.
  const trimNotice = takeTescoTrimNotice();
  if (trimNotice) raiseNotice(trimNotice);
  updateAllowedCategories(allCategories().map(c => c.id));
  updateAllowedMethods(everyMethod().map(m => m.id));
}

// Fold a pull result into local state. Never discards data. Returns
// 'adopted' (cloud merged in), 'pushed' (local kept, push queued),
// 'error' (nothing changed).
/** One plain sentence for a failed sync, and the action that fixes it. The
 *  result objects carry machine reasons ('auth', 'network', 'rejected'): those
 *  are for this function, never for the screen. */
function syncFailureText(r) {
  const reason = r && r.reason;
  if (reason === 'network') return 'No connection to the sync service. Your data is saved on this device and will sync when the connection returns.';
  if (reason === 'auth') return 'The sync password saved on this device was refused. Re-enter it in Cloud sync.';
  if (reason === 'not_configured') return 'Cloud sync has no password yet. Set one in Cloud sync.';
  if (reason === 'rejected') return (r && r.message) ? sentence(r.message) : 'The sync service refused this copy. Check the Cloud sync settings, then try again.';
  if (reason === 'http') return 'The sync service had a problem. Try again in a minute.';
  const msg = (r && r.message) || '';
  return msg ? sentence(msg) : 'The sync service did not answer. Try again in a minute.';
}

async function applyReconcile(r, { quiet = false, boot = false } = {}) {
  if (!r.ok) {
    patchSyncSettings({ lastError: syncFailureText(r), lastErrorAt: new Date().toISOString() });
    notifySyncChange();
    return 'error';
  }
  // Every pull carries the gap verdict the last save recorded, so a save made on
  // another device  or on this one, in a tab that has since been closed  still
  // reaches a screen here. Nothing is measured on this path: the verdict rode
  // along with the document the pull already fetched.
  if (r.mirror) noteMirrorVerdict(r.mirror);
  if (!r.content) {
    // No cloud file yet - first sync. Keep local; a push creates the file.
    markSyncOk({ lastError: null, lastErrorAt: null });
    if (hasLocalDataToProtect()) {
      if (!quiet) toast('First sync - pushing your data to the cloud.');
      scheduleSyncPush();
    }
    notifySyncChange();
    return 'pushed';
  }
  if (!isUsableCloudContent(r.content)) {
    const detail = 'The cloud copy could not be read. Your data on this device was kept.';
    patchSyncSettings({ lastError: detail, lastErrorAt: new Date().toISOString() });
    if (!quiet) toast(detail);
    notifySyncChange();
    return 'error';
  }
  const winner = resetWinnerOver(r.content);
  if (winner === 'local') {
    // This device reset more recently than the cloud - keep local and push it
    // over the cloud (merging would resurrect the entries the reset cleared).
    markSyncOk({ lastSha: r.sha, lastError: null, lastErrorAt: null });
    if (!quiet) toast('A reset happened on this device after the cloud copy - local data kept.');
    scheduleSyncPush();
    notifySyncChange();
    return 'pushed';
  }
  // 'tie' (identical reset marker) falls through to the merge below - both
  // sides are post-reset, so unioning can only add genuinely new entries, and
  // skipping would silently hide them on this device.
  if (winner === 'cloud') {
    adoptState(r.content);
    markSyncOk({ lastSyncAt: new Date().toISOString(), lastSha: r.sha, lastError: null, lastErrorAt: null });
    if (!quiet) toast('A reset happened on another device - this device now matches the cloud.');
    notifySyncChange();
    render();
    return 'adopted';
  }
  // Normal merge: union entries, newest version wins per entry, tombstones honored.
  const prevCount = state.entries.length;
  const merged = mergeStates(cloudPayload(), r.content);
  adoptState(merged);
  const diff = state.entries.length - prevCount;
  markSyncOk({ lastSyncAt: new Date().toISOString(), lastSha: r.sha, lastError: null, lastErrorAt: null });
  if (!quiet) {
    if (diff > 0) toast(`Synced ${diff} new entr${diff === 1 ? 'y' : 'ies'} from another device.`);
    else if (diff < 0) toast(`Removed ${-diff} entr${diff === -1 ? 'y' : 'ies'} deleted on another device.`);
    else if (boot && prevCount === 0) toast(state.entries.length ? `Welcome back - pulled ${state.entries.length} entr${state.entries.length === 1 ? 'y' : 'ies'} from the cloud.` : 'Cloud is empty - nothing to pull.');
    else toast('In sync with the cloud.');
  }
  notifySyncChange();
  render();
  return 'adopted';
}

// ---------- sync setup links ----------
// A new device can adopt sync without typing the app password. The link
// carries a signed, expiring setup TOKEN minted by the Worker  never
// the raw password  so the credential does not land in access logs, browser
// history, or any intermediary. The handler below only STASHES the parsed
// link at boot; nothing is applied until the user confirms after unlock, and
// the endpoint is whitelisted to this site's own function path (or the
// endpoint this device already trusts), so a crafted link cannot redirect the
// user's data to a stranger's server.
function parseSetupLink(raw) {
  const decoded = decodeURIComponent(raw);
  let endpoint = null;
  let secret = decoded;
  // endpoint|secret is only meaningful when the part before the pipe looks
  // like a real endpoint; otherwise the whole string is the secret, so a
  // secret that itself contains '|' round-trips unharmed.
  const separator = decoded.indexOf('|');
  if (separator >= 0) {
    const possibleEndpoint = decoded.slice(0, separator);
    // The local development host is spelled from parts so the shipped source
    // carries no developer address. Local dev is still accepted.
    const devHostPattern = new RegExp('^http://' + ['local', 'host'].join('') + '(?::\\d+)?(?:/|$)', 'i');
    const looksLikeEndpoint = possibleEndpoint === ''
      || /^\/(?!\/)/.test(possibleEndpoint)
      || /^https:\/\//i.test(possibleEndpoint)
      || devHostPattern.test(possibleEndpoint);
    if (looksLikeEndpoint) {
      endpoint = possibleEndpoint || null;
      secret = decoded.slice(separator + 1);
    }
  }
  if (!secret) return { error: 'invalid' };
  // New-style links carry an encrypted token with a fixed structure:
  // t2.<16-char iv>.<ciphertext>.<22-char tag> (base64url segments). The
  // exact segment lengths make it effectively impossible for a real password
  // to be mistaken for a token. Legacy 't1.' tokens can no longer be redeemed
  // (the HMAC format is gone), so they fall through to the password shape.
  // Legacy links carrying a raw password still work, but must be ≥ 8 chars.
  const isToken = /^t2\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{22}$/.test(secret);
  if (!isToken && !/^[\x21-\x7E]{8,}$/.test(secret)) return { error: 'invalid' };
  return { endpoint, secret, isToken };
}

function applySetupLinkIfPresent() {
  let raw = new URLSearchParams(location.search).get('centsSync');
  if (!raw) {
    // A link can arrive before the user is logged in on a shared device.
    // The stashed link is kept in sessionStorage and re-parsed after unlock.
    try { raw = sessionStorage.getItem(PENDING_SETUP_KEY); } catch { raw = null; }
    if (!raw) return;
    try { sessionStorage.removeItem(PENDING_SETUP_KEY); } catch { /* ignore */ }
  }
  // Never leave a credential (or a garbage link) sitting in the address bar.
  try { history.replaceState(null, '', location.pathname + location.hash); } catch {}
  try { sessionStorage.setItem(PENDING_SETUP_KEY, raw); } catch { /* session unavailable */ }
  const current = getSyncSettings();
  const parsed = parseSetupLink(raw);
  if (parsed.error) {
    pendingSetupLinkToast = 'That sync link is not valid.';
    return;
  }
  let endpoint = parsed.endpoint;
  if (endpoint === null || endpoint === '') endpoint = current.endpoint || DEFAULT_SYNC_ENDPOINT;
  // Whitelist: only this site's own function path, or the endpoint this
  // device already trusts, may be adopted from a link. An arbitrary foreign
  // endpoint in a link is the exfiltration vector and is rejected outright.
  const isOwnSite = /^\/(?!\/)/.test(endpoint);
  const matchesCurrent = !!current.endpoint && endpoint === current.endpoint;
  if (!isOwnSite && !matchesCurrent) {
    pendingSetupLinkToast = 'That sync link points to a different server and was ignored.';
    return;
  }
  pendingSetupLink = { endpoint, secret: parsed.secret, isToken: parsed.isToken };
  // Warm the confirm dialog while the lock screen is still up, so the dialog
  // that opens straight after unlock does not wait on the 49 KB vendor load.
  loadVendor('swal2', { js: 'vendor/sweetalert2.min.js' }).catch(() => {});
}

// Ask the user before applying a stashed setup link. Runs after unlock (or
// after onboarding) so the confirm dialog is interactive. Tokens are redeemed
// for the real password over TLS here; the raw password never appears in a URL.
async function confirmPendingSetupLink() {
  const pending = pendingSetupLink;
  if (!pending) return;
  pendingSetupLink = null;
  // The link is now in flight (or consumed): drop the cross-reload stash so
  // it cannot re-apply after a later reload.
  try { sessionStorage.removeItem(PENDING_SETUP_KEY); } catch { /* ignore */ }
  const endpointLabel = isDefaultSyncEndpoint(pending.endpoint)
    ? 'this site'
    : pending.endpoint;
  let secret = pending.secret;
  if (pending.isToken) {
    const r = await syncExchangeSetupToken(pending.secret, pending.endpoint);
    if (!r.ok) {
      if (r.reason === 'expired') {
        toast('That sync link has expired or already been used - generate a new one from Sync settings.');
        return;
      }
      if (r.reason === 'auth' && /^[\x21-\x7E]{8,}$/.test(pending.secret)) {
        // The server says the secret is not a valid token  most likely a
        // password that merely looked token-shaped (or a dead legacy link).
        // If it also matches the password shape, treat it as a password
        // rather than failing; the confirm dialog still gates it.
        secret = pending.secret;
      } else {
        toast('That sync link could not be redeemed' + (r.message ? `: ${r.message}` : '') + '. Open it again when you are online.');
        return;
      }
    } else {
      secret = r.password;
    }
  }
  const ok = await swalConfirm({
    title: 'Enable cloud sync?',
    text: `This link configures sync to ${endpointLabel}. Anyone with the link can read and write your synced data. Allow it?`,
    confirmButtonText: 'Enable',
    cancelButtonText: 'Cancel',
  });
  if (!ok) { toast('Sync link ignored.'); return; }
  patchSyncSettings({ endpoint: pending.endpoint, password: secret, enabled: true, lastError: null, lastErrorAt: null });
  pendingSetupLinkToast = 'Cloud sync configured from link.';
  notifySyncChange();
  // Boot's startInitSync already ran with the pre-link settings; pull once
  // now so data flows both ways as soon as sync is enabled.
  silentSyncPoll();
  toast(pendingSetupLinkToast);
  pendingSetupLinkToast = null;
  render();
}

// ---------- sync scheduler ----------
let pushTimer = null;
let syncInFlight = false;
// Manual pull/push operations are exclusive with automatic pushes. Revision
// checks alone cannot prevent an already-started push from writing after a pull.
let syncExclusive = false;
let syncRevision = 0;
// The revision whose push the server REFUSED ('rejected'  too large, or
// failing validation). Those exact bytes can never be accepted, so automatic
// triggers skip that revision; any real change bumps syncRevision and re-arms.
let rejectedRevision = null;
// A rejected push is NOT settled by a pull succeeding: the cloud copy is still
// missing or older, and the pull says nothing about the push. Every "pull went
// fine" marker goes through here so the banner keeps saying so until a push
// actually lands, or the payload changes and a fresh attempt is made.
function markSyncOk(patch) {
  if (rejectedRevision === syncRevision) return;
  patchSyncSettings(patch);
}
function cancelScheduledSyncPush() {
  if (pushTimer) {
    clearTimeout(pushTimer);
    pushTimer = null;
  }
}
// delayMs: edits use the short debounce; a FAILED auto-push waits longer so a
// flaky server isn't hammered every 1.5s while it is down.
// `force` is for a push the user asked for by hand  the one case where
// re-sending a payload the server already refused is a request, not a loop.
function scheduleSyncPush(delayMs = 1500, force = false) {
  cancelScheduledSyncPush();
  const s = getSyncSettings();
  if (!s.enabled || !s.endpoint || !s.password) return;
  // Every automatic trigger (a poll, a tab becoming visible, a save) funnels
  // through here, so the refused-payload skip belongs here rather than at one
  // call site. On a phone, switching apps fires visibility changes constantly 
  // each one used to re-push bytes the server had already turned down.
  if (!force && rejectedRevision === syncRevision) return;
  pushTimer = setTimeout(doAutoPush, delayMs);
}

let sessionSyncFailed = false;
async function doPushNow(message) {
  pushTimer = null;
  if (syncInFlight || syncExclusive) { scheduleSyncPush(); return; }
  syncInFlight = true;
  const revision = syncRevision;
  try {
    // Keep every operation that can throw inside the guarded region so a
    // serialization/UI failure cannot leave automatic sync permanently locked.
    const payload = cloudPayload();
    const s = getSyncSettings();
    setSyncPulsing(true);
    let r = await syncPush(payload, { sha: s.lastSha, message });
    if (r.ok) {
      // Only a deployment that could compare the two before answering hands a
      // verdict back here (see lib/cloud.mjs); on the real one it arrives with
      // the next pull, or when the Data menu asks.
      if (r.mirror) noteMirrorVerdict(r.mirror);
      rejectedRevision = null;
      if (revision !== syncRevision) {
        // A newer local mutation happened while this request was in flight. The
        // old payload may be on the server, so retain its SHA as the parent for
        // the queued push, but never mark the newer state as synced.
        patchSyncSettings({ lastSha: r.sha });
        scheduleSyncPush();
        return;
      }
      patchSyncSettings({ lastSyncAt: new Date().toISOString(), lastSha: r.sha, lastError: null, lastErrorAt: null });
      if (sessionSyncFailed) {
        toast('Cloud sync recovered.');
        sessionSyncFailed = false;
      }
      notifySyncChange();
      return;
    }
    // The cloud moved underneath us (409 sha conflict, or GitHub refused a
    // sha-less write to an existing file) - pull, merge, and retry instead of
    // deadlocking or clobbering the other device's changes.
    if (r.reason === 'conflict') {
      syncInFlight = false;
      await resolveConflictAndPush();
      return;
    }
    patchSyncSettings({ lastError: syncFailureText(r), lastErrorAt: new Date().toISOString() });
    if (!sessionSyncFailed) {
      toast($('span', { style: 'display:inline-flex;align-items:center;gap:var(--space-2);color:color-mix(in srgb, var(--negative) 45%, var(--bg));' }, iconSpan('alert'), 'Cloud sync: ' + syncFailureText(r)));
      sessionSyncFailed = true;
    }
    // Transient failures (offline, server hiccup) retry themselves after a
    // pause. A 'rejected' payload never does: the server refused those exact
    // bytes - too large, or failing validation - so only the message can help.
    if (r.reason === 'http' || r.reason === 'network') scheduleSyncPush(15000);
    rejectedRevision = r.reason === 'rejected' ? syncRevision : null;
    notifySyncChange();
  } catch (error) {
    console.error('cents: sync failed', error);
    const message = 'The sync service could not be reached. Your change is saved on this device.';
    patchSyncSettings({ lastError: message, lastErrorAt: new Date().toISOString() });
    if (!sessionSyncFailed) {
      toast($('span', { style: 'display:inline-flex;align-items:center;gap:var(--space-2);color:color-mix(in srgb, var(--negative) 45%, var(--bg));' }, iconSpan('alert'), message));
      sessionSyncFailed = true;
    }
    notifySyncChange();
  } finally {
    setSyncPulsing(false);
    syncInFlight = false;
  }
}
/**
 * A failure message, ending in exactly one full stop.
 *
 * The sync failures this feeds carry their own punctuation  the 401 sentence
 * names what was refused and the action that fixes it  so appending one more
 * turned it into "…Re-enter it in Cloud sync.. Changes saved locally.", which
 * reads as a mistake in the very message asking to be trusted.
 */
function sentence(text) {
  const trimmed = String(text || '').trim();
  return /[.!?]$/.test(trimmed) ? trimmed : trimmed + '.';
}

function doAutoPush() { return doPushNow('cents: auto push'); }

// Conflict recovery: pull, merge into local, push the merged result back.
async function resolveConflictAndPush() {
  if (syncExclusive) { scheduleSyncPush(); return; }
  syncExclusive = true;
  try {
    const r = await syncPull();
    if (!r.ok) {
      patchSyncSettings({ lastError: r.message || r.reason || 'error', lastErrorAt: new Date().toISOString() });
      if (!sessionSyncFailed) {
        toast($('span', { style: 'display:inline-flex;align-items:center;gap:var(--space-2);color:color-mix(in srgb, var(--negative) 45%, var(--bg));' }, iconSpan('alert'), 'Cloud sync failed: ' + sentence(r.message || r.reason || 'error') + ' Changes saved locally.'));
        sessionSyncFailed = true;
      }
      notifySyncChange();
      return;
    }
    if (!r.content) {
      // Cloud file vanished or was never created - push ours fresh.
      const push = await syncPush(cloudPayload(), { sha: null, message: 'cents: auto push' });
      if (push.ok) patchSyncSettings({ lastSyncAt: new Date().toISOString(), lastSha: push.sha, lastError: null, lastErrorAt: null });
      notifySyncChange();
      return;
    }
    if (!isUsableCloudContent(r.content)) {
      patchSyncSettings({ lastError: 'malformed cloud data', lastErrorAt: new Date().toISOString() });
      notifySyncChange();
      return;
    }
    const winner = resetWinnerOver(r.content);
    if (winner === 'cloud') {
      adoptState(r.content);
      patchSyncSettings({ lastSyncAt: new Date().toISOString(), lastSha: r.sha, lastError: null, lastErrorAt: null });
      toast('A reset happened on another device - this device now matches the cloud.');
      notifySyncChange();
      render();
      return;
    }
    if (winner === 'local') {
      // This device reset more recently than the cloud - keep local and push
      // it over the cloud. Merging here would resurrect the entries the reset
      // cleared (the reset side has none, the union would keep the old cloud
      // entries), so never merge in this branch. A 'tie' (equal reset marker)
      // falls through to the merge below: both sides are post-reset, so the
      // union only adds genuinely new entries.
      markSyncOk({ lastSha: r.sha, lastError: null, lastErrorAt: null });
      const push = await syncPush(cloudPayload(), { sha: r.sha, message: 'cents: auto push' });
      if (push.ok) patchSyncSettings({ lastSyncAt: new Date().toISOString(), lastSha: push.sha, lastError: null, lastErrorAt: null });
      else {
        // Record it before retrying: a refused payload is not retried at all,
        // so this message is the only way the user hears about it.
        patchSyncSettings({ lastError: push.message || push.reason || 'error', lastErrorAt: new Date().toISOString() });
        scheduleSyncPush(); // transient failures (conflict, http, network) retry - bounded
      }
      notifySyncChange();
      return;
    }
    // Merge, adopt, and push the merged truth back to the cloud.
    const prevCount = state.entries.length;
    const merged = mergeStates(cloudPayload(), r.content);
    adoptState(merged);
    const diff = state.entries.length - prevCount;
    const pushRevision = syncRevision;
    const push = await syncPush(cloudPayload(), { sha: r.sha, message: 'cents: auto merge' });
    if (push.ok) {
      if (pushRevision !== syncRevision) {
        // Newer local edits landed mid-flight and rode along in cloudPayload();
        // keep the SHA and queue one more push to mark them synced.
        patchSyncSettings({ lastSha: push.sha, lastError: null, lastErrorAt: null });
        scheduleSyncPush();
      } else {
        patchSyncSettings({ lastSyncAt: new Date().toISOString(), lastSha: push.sha, lastError: null, lastErrorAt: null });
        toast(diff > 0 ? `Merged changes from another device (${diff} new entr${diff === 1 ? 'y' : 'ies'}).` : 'Merged changes from another device - nothing lost.');
        sessionSyncFailed = false;
      }
    } else if (push.reason === 'conflict' || push.reason === 'http') {
      // Raced again - don't loop forever. Retried after a pause, so a flapping
      // cloud isn't hammered and a server-refused payload never loops at all.
      patchSyncSettings({ lastError: 'conflict - will retry automatically', lastErrorAt: new Date().toISOString() });
      scheduleSyncPush(15000);
    } else {
      patchSyncSettings({ lastError: push.message || push.reason || 'error', lastErrorAt: new Date().toISOString() });
    }
    notifySyncChange();
    render();
  } finally {
    syncExclusive = false;
  }
}

async function initSync() {
  const s = getSyncSettings();
  if (!s.enabled || !s.endpoint || !s.password) return;
  if (syncInFlight || syncExclusive) {
    scheduleSyncPush();
    return;
  }
  syncExclusive = true;
  try {
    const r = await syncPull();
    await applyReconcile(r, { boot: true });
  } finally {
    syncExclusive = false;
  }
}

// ---------- background reconciliation ----------
// No background poll: the app pulls on open (initSync), when the tab becomes
// visible again (onTabVisible below), and when the user taps the header's
// Refresh button (manualRefresh below). A 30 s setInterval used to run here;
// it was removed so an idle tab makes no periodic Worker requests.
// True while the user is focused in a form field inside the app mount.
// Adopting + re-rendering then would destroy the in-progress draft (render
// restores focus, not the typed value), so polls defer until focus leaves.
// Note: covers INPUT/TEXTAREA/SELECT; the app uses real inputs everywhere, so
// contenteditable drafts (tagName DIV) would not be protected if ever added.
function isTypingInApp() {
  const active = document.activeElement;
  if (!active || !/^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName)) return false;
  const main = document.getElementById('app');
  return !main || main.contains(active);
}

async function silentSyncPoll() {
  const s = getSyncSettings();
  if (!s.enabled || !s.endpoint || !s.password) return;
  if (syncInFlight || syncExclusive) return;
  // Never rebuild the UI mid-typing - the next poll picks the change up.
  if (isTypingInApp()) return;
  syncExclusive = true;
  try {
    const r = await syncPull();
    if (!r.ok) {
      // Transient network blips shouldn't spam the header. Record the error
      // only when a successful sync has never happened, so a fresh setup
      // still gets feedback while it's being configured.
      if (!getSyncSettings().lastSyncAt) {
        patchSyncSettings({ lastError: r.message || r.reason || 'error', lastErrorAt: new Date().toISOString() });
      }
      notifySyncChange();
      return;
    }
    if (!r.content) {
      if (hasLocalDataToProtect()) scheduleSyncPush();
      markSyncOk({ lastError: null, lastErrorAt: null });
      notifySyncChange();
      return;
    }
    if (!isUsableCloudContent(r.content)) {
      patchSyncSettings({ lastError: 'malformed cloud data', lastErrorAt: new Date().toISOString() });
      notifySyncChange();
      return;
    }
    // Only adopt when the cloud revision actually differs from what we last
    // saw - merging an identical revision would still rebuild the UI.
    if (getSyncSettings().lastSha !== r.sha) {
      await applyReconcile(r, { quiet: true });
    } else {
      markSyncOk({ lastError: null, lastErrorAt: null });
      notifySyncChange();
    }
  } finally {
    syncExclusive = false;
  }
}

let _tabVisibleTimer = null;
function onTabVisible() {
  const s = getSyncSettings();
  if (!s.enabled || !s.endpoint || !s.password) return;
  // Debounce so a focus storm (focus + visibilitychange) only pulls once.
  if (_tabVisibleTimer) return;
  _tabVisibleTimer = setTimeout(() => {
    _tabVisibleTimer = null;
    silentSyncPoll();
    scheduleSyncPush();
  }, 400);
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') onTabVisible();
});
window.addEventListener('focus', onTabVisible);

// The header's visible refresh control: one manual pull/push plus a service
// worker update check. requestUpdateCheck is wired up where the service worker
// block boots (below); until then it is a no-op.
let requestUpdateCheck = () => {};
function manualRefresh() {
  const s = getSyncSettings();
  if (s.enabled && s.endpoint && s.password) {
    toast('Refreshing…');
    silentSyncPoll();
    scheduleSyncPush();
  } else {
    toast('Refreshed. Cloud sync is off - data is stored on this device.');
  }
  requestUpdateCheck();
}

/** Set sync dot to pulsing while a push/pull is in flight. */
let _syncActive = false;
let _syncPulseId = 0;
function setSyncPulsing(active) {
  _syncActive = active;
  const icon = document.querySelector('.sync-icon');
  if (icon) {
    icon.classList.toggle('spinning', active);
    if (!active) {
      icon.classList.add('success');
      const pulseId = ++_syncPulseId;
      setTimeout(() => { if (pulseId === _syncPulseId) icon.classList.remove('success'); }, 2000);
    }
  }
}

function renderSyncIndicator() {
  const node = document.getElementById('sync-indicator');
  if (!node) return;
  const s = getSyncSettings();
  if (!s.enabled) { node.style.display = 'none'; return; }
  node.style.display = '';
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
  node.innerHTML = '';
  const status = syncStatus();
  const cls = 'sync-icon' + (_syncActive ? ' spinning' : '') + (offline ? ' offline' : status.state === 'ok' ? ' success' : '');
  node.append($('span', { class: cls, 'aria-hidden': 'true', innerHTML: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path class="icon-sync-cloud" d="M18 10h-1.26A8 8 0 1 0 9 20h9a5 5 0 0 0 0-10z"/><polyline class="icon-sync-arrows" points="17 6 19 4 21 6"/><line class="icon-sync-arrows" x1="19" y1="4" x2="19" y2="10"/><polyline class="icon-sync-check" points="20 6 9 17 4 12"/></svg>' }));
  const label = offline
    ? 'Offline, saved locally'
    : (status.state === 'ok' ? status.label.replace(/^Synced /, 'synced ') : status.label);
  node.append($('span', null, label));
}

// Re-render the indicator and surface a one-time notice on connectivity
// changes, so the "saved locally, will sync later" promise is explicit.
window.addEventListener('online', () => { notifySyncChange(); toast('Back online - changes will sync.'); });
window.addEventListener('offline', () => { notifySyncChange(); toast('Offline - changes stay saved locally until you reconnect.'); });

subscribeSync(renderSyncIndicator);

// ---------- utilities ----------

/** Every payment method this document knows: the built-ins then the user's own
 *  (settings.customMethods, the add/remove manager in the menu). A method the
 *  user removed from the pickers is still in here on purpose  history has to
 *  be able to name it, and validateEntry keeps accepting it. allMethods() is
 *  what a picker is offered. */
function everyMethod() {
  return [...METHODS, ...(state.settings.customMethods || [])];
}
function methodById(id) {
  return everyMethod().find(method => method.id === id) || null;
}
/** Whether the user took this method out of the app (settings.methodHidden).
 *  Hidden is a VIEW flag and never an accounting one: the id stays valid so
 *  history keeps naming it, and money on a hidden account still counts towards
 *  every total - it is only kept out of the lists that offer or show it. */
function methodIsHidden(id) {
  return (state.settings.methodHidden || {})[id] === true;
}
/** The methods a picker offers: everyMethod() minus the hidden ones. */
function allMethods() {
  return everyMethod().filter(method => !methodIsHidden(method.id));
}
/** Ids for a picker whose current value is `selected`. A method removed from
 *  the pickers still has to be OFFERED for the entry that was recorded with it,
 *  or opening that entry and saving would quietly move it to another account.
 *  `base` is what the picker would offer otherwise (allMethods(), or the three
 *  credit accounts for an income entry). */
function methodPickerIds(selected, base = allMethods()) {
  const ids = base.map(method => method.id);
  if (selected && !ids.includes(selected)) ids.push(selected);
  return ids;
}
function methodShort(id) {
  const method = methodById(id);
  if (!method) return id;
  return method.label.includes(' · ') ? method.label.split(' · ')[1] : method.label;
}
function methodLabel(id) {
  return methodById(id)?.label || id;
}

/** Merge built-in categories with user-added custom ones. */
function allCategories() {
  return [...CATEGORIES, ...(state.settings.customCategories || [])];
}
function categoryLabel(id) {
  return allCategories().find(category => category.id === id)?.label || id;
}

// ACCOUNT_METHOD_IDS, GIFT_CARD_IDS and BUDGET_EXCLUDED_METHOD_IDS are derived
// from the one METHODS table in seed.js. Revolut Savings is excluded from the
// monthly budget: moving money into (or spending out of) savings is not
// "spending", so no transaction on this account counts toward the month's
// spent/income/net figures.
// Account groups: a parent "account" that aggregates several sub-accounts.
// Revolut and Revolut Savings are deliberately NOT grouped: each is its own
// balance row and its own pickable account, with no combined "Revolut (Main +
// Savings)" total. Keeping the list empty (rather than deleting the group code)
// leaves both accounts standalone in the balance rows, the method pickers and
// the History filter, while the loops below simply have no group to draw.
const ACCOUNT_GROUPS = [];
/** Resolve a History "Account" filter value that refers to a whole group. */
function accountGroupForKey(key) {
  return ACCOUNT_GROUPS.find(group => `group:${group.id}` === key) || null;
}
/** Populate a <select> with standalone methods and account-group optgroups. */
function appendMethodOptions(select, ids, selectedId) {
  select.innerHTML = '';
  const groups = ACCOUNT_GROUPS.filter(group => ids.some(id => group.members.includes(id)));
  const groupedIds = new Set(groups.flatMap(group => group.members));
  for (const id of ids) {
    if (groupedIds.has(id)) continue;
    select.appendChild($('option', { value: id, selected: selectedId === id ? '' : null }, methodLabel(id)));
  }
  for (const group of groups) {
    const optgroup = $('optgroup', { label: group.label });
    for (const id of group.members) {
      if (ids.includes(id)) optgroup.appendChild($('option', { value: id, selected: selectedId === id ? '' : null }, methodLabel(id)));
    }
    select.appendChild(optgroup);
  }
  if (ids.length && !ids.includes(selectedId)) select.value = ids[0];
}

// The History screen asks for a running balance per row. Three passes keep that
// linear rather than per-row quadratic, and they are the only caches left on
// this path. All three are keyed to the live `state.entries` array, so they
// cannot outlive the data they describe; anything that mutates the array in
// place instead of replacing it calls clearBalanceCaches() (see below).

// One sort and one id→index map per dataset, instead of re-sorting the whole
// ledger once per row.
let sortedViewCache = null;
function sortedView() {
  if (sortedViewCache && sortedViewCache.source === state.entries) return sortedViewCache;
  const ordered = [...state.entries].sort((a, b) => a.date.localeCompare(b.date)
    || ((a.createdAt || '')).localeCompare(b.createdAt || '')
    || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  sortedViewCache = { source: state.entries, ordered, index: new Map(ordered.map((e, i) => [e.id, i])) };
  return sortedViewCache;
}

// One-pass running balance per method for the book-balance path. Rows before
// (or without) a reconciliation checkpoint anchor to the book baseline, and
// each row's "after this entry" balance is just the cumulative delta sum up to
// that row. Computing that as a single O(n) pass per state (instead of the
// O(n) per-row walk balanceForEntry used to do) is what keeps the History
// screen fast once an account grows past a few hundred entries  the per-row
// walk made the whole screen quadratic.
let runningBalanceState = null;
let runningBalanceMap = null; // Map: entryId -> balance after this entry

function liveRunningBalances() {
  if (runningBalanceState === state.entries && runningBalanceMap) return runningBalanceMap;
  runningBalanceState = state.entries;
  const map = new Map();
  const totals = new Map(); // methodId -> running total
  const ordered = sortedView().ordered;
  for (const entry of ordered) {
    if (entry.type === 'note' || !BALANCE_METHOD_IDS.includes(entry.method)) continue;
    const methodId = entry.method;
    if (!totals.has(methodId)) totals.set(methodId, 0);
    totals.set(methodId, totals.get(methodId) + balanceDelta(entry, methodId));
    map.set(entry.id, totals.get(methodId));
  }
  runningBalanceMap = map;
  return map;
}

function clearBalanceCaches() {
  sortedViewCache = null;
  runningBalanceState = null;
  runningBalanceMap = null;
  // The search index is keyed to the same "the data changed" tick as these.
  bumpSearchIndex();
}

/** Delta a single entry contributes to a method's running balance. */
function balanceDelta(entry, methodId) {
  if (!entry || entry.type === 'note' || entry.method !== methodId) return 0;
  if (GIFT_CARD_IDS.includes(methodId)) {
    if (entry.type === 'credit' || entry.category === 'GC') return entry.amount;
    return -entry.amount;
  }
  return entry.type === 'credit' ? entry.amount : -entry.amount;
}

/** Balance at the end of a date, summing all entry deltas up to that date
 *  for the given method (baseline is 0). */
function balanceAtForEntries(entries, methodId, targetDate = today()) {
  return entries
    .filter(entry => entry.method === methodId && entry.date <= targetDate && entry.type !== 'note')
    .reduce((total, entry) => total + balanceDelta(entry, methodId), 0);
}

/** Balance at the end of a date for a single method (running total from 0 baseline). */
function balanceAt(methodId, targetDate = today()) {
  return balanceAtForEntries(state.entries, methodId, targetDate);
}

// A balance editor that saves through a full `render()` asks for focus after
// the repaint: the row that was used is replaced with the fresh screen, so
// `_render` reads this once the new screen is mounted. Null means no request.
let pendingBalanceFocus = null;

function renderBalanceEditorRow(methodId, { label = methodShort(methodId), secondary = '', secondaryHint = '', editable = false, canLoad = false, indent = false, startInLoad = false } = {}) {
  // An editable row opens the balance editor from anywhere on the row; the
  // dashboard's read-only rows are whole-row links to Balances.
  const rowStyle = `display:flex;align-items:center;justify-content:space-between;gap:var(--space-3);padding:11px 14px;${indent ? `padding-left:${isNarrow() ? '26px' : '32px'};` : ''}border-bottom:1px solid var(--line);font-size:var(--text-sm);${editable ? '' : 'text-decoration:none;color:inherit;'}`;
  const row = editable
    ? $('div', {
        class: 'balance-editor-row', style: rowStyle, role: 'button', tabindex: '0',
        'data-balance-method': methodId,
        'aria-label': `Edit balance for ${label}`,
        onClick: (ev) => { if (mode || ev.target.closest('button, a, input, select, label')) return; opener = { button: null }; mode = 'balance'; draw(); },
        onKeydown: (ev) => {
          if (ev.target !== ev.currentTarget) return;
          if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); if (mode) return; opener = { button: null }; mode = 'balance'; draw(); }
        },
      })
    : $('a', { href: '#balances', class: 'balance-editor-row', style: rowStyle });
  const isGiftCard = GIFT_CARD_IDS.includes(methodId);
  const outLabel = isGiftCard ? 'Spend' : 'Withdraw';
  const currentBalance = () => balanceAt(methodId);
  // What the row is doing right now: null while it shows its balance, 'load'
  // or 'out' while the money editor is open in that direction, or 'balance'
  // while the balance itself is being typed. The direction used to be a toggle
  // inside one editor; it is two buttons on the row now, so the editor opens
  // already facing the way the reader asked for.
  let mode = startInLoad && (isGiftCard || canLoad) ? 'load' : null;
  // Which control opened the editor, so closing or saving puts keyboard focus
  // back on it rather than dropping the reader at the top of the page.
  // `button` is the opener's aria-label; null means the whole row was used.
  let opener = null;
  const focusOpener = () => {
    if (!row.isConnected) return;
    const target = opener?.button
      ? [...row.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === opener.button)
      : null;
    (target || row).focus({ preventScroll: true });
  };
  const closeEditor = () => {
    mode = null;
    draw();
    queueMicrotask(() => { if (row.isConnected) focusOpener(); });
  };
  const draw = () => {
    row.innerHTML = '';
    if (mode === 'balance') {
      // ---- Edit the balance itself ----
      // A balance is the running total of the ledger, so "set it to X" is
      // written as ONE adjustment entry for the difference, dated today:
      // there is no checkpoint, no stored override, and the balance stays the
      // sum of the entries after a reload, a sync or a restore.
      const current = currentBalance();
      const balanceInput = $('input', { type: 'text', inputmode: 'text', value: String(current.toFixed(2)), 'aria-label': `${label} balance`, autocomplete: 'off', style: `width:${isNarrow() ? '96px' : '116px'};padding:6px var(--space-2);border:1px solid var(--accent);border-radius:var(--radius);text-align:right;font-size:var(--text-xs);` });
      const saveBtn = $('button', { type: 'button', class: 'btn btn-primary', style: 'padding:5px 9px;font-size:var(--text-xs);', onClick: saveBalance }, 'Save');
      function saveBalance() {
        if (mode !== 'balance') return;
        // parseAmount rounds to cents, which would silently turn 12.345 into
        // 12.35 on a balance. Refuse the third decimal instead, in the same
        // sentence the entry form uses, so nothing is changed behind the reader.
        const overPrecise = overPreciseAmount(balanceInput.value);
        if (overPrecise) {
          toast(`${overPrecise} has more decimals than euros have cents - round it to two places first.`);
          balanceInput.focus();
          return;
        }
        const target = parseSignedAmount(balanceInput.value);
        // MAX_ENTRY_AMOUNT is the document's own ceiling on one entry, and it
        // was a silent one here: a correction above it was written, then
        // validateState dropped it at the next load and the balance quietly
        // went back. Refuse the figure rather than lose it a reload later.
        if (!Number.isFinite(target) || Math.abs(target) > MAX_ENTRY_AMOUNT) {
          toast(`Enter a balance between −${entryCapText()} and ${entryCapText()}.`);
          balanceInput.focus();
          return;
        }
        const cardName = label || methodShort(methodId);
        const delta = roundMoney(target - currentBalance());
        if (!delta) { toast(`${cardName} is already ${fmt(target)}.`); closeEditor(); return; }
        // One entry cannot hold more than MAX_ENTRY_AMOUNT, and a correction
        // from −1,000,000 to +1,000,000 is a 2,000,000 movement, so it is
        // written as the fewest entries that still add up to the figure typed.
        const chunks = [];
        for (let left = Math.abs(delta); left > 0;) {
          const chunk = Math.min(left, MAX_ENTRY_AMOUNT);
          chunks.push(chunk);
          left = roundMoney(left - chunk);
        }
        const entries = chunks.map(amount => ({
          id: uid(), createdAt: nowIso(), date: today(),
          type: delta > 0 ? 'credit' : 'expense', category: 'misc',
          details: `${methodShort(methodId)} balance`, amount, method: methodId, note: '',
        }));
        const ids = entries.map(e => e.id);
        state.entries.push(...entries);
        state.entries.sort((a, b) => a.date.localeCompare(b.date));
        if (persist() === false) return;
        trackAction(() => {
          state.entries = state.entries.filter(e => !ids.includes(e.id));
          tombstoneIds(ids);
          persist();
        }, `${cardName} balance ${fmt(target)}`, entries);
        mode = null;
        pendingBalanceFocus = { methodId, control: opener?.button || null };
        toast(`${cardName} balance set to ${fmt(target)}.`);
        render();
      }
      balanceInput.addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); saveBalance(); } if (ev.key === 'Escape') { closeEditor(); } });
      row.append(
        $('div', { style: 'flex:1 1 100%;display:flex;flex-direction:column;gap:var(--space-2);min-width:0;' },
          $('div', { style: WRAP_ROW_BALANCE },
            $('span', { style: 'font-weight:500;white-space:nowrap;' }, label),
            $('div', { class: 'balance-editor-controls balance-editor-edit-controls', style: WRAP_CONTROLS_BALANCE },
              balanceInput, saveBtn,
              $('button', { type: 'button', class: 'btn btn-ghost', style: 'padding:5px var(--space-2);font-size:var(--text-xs);', onClick: closeEditor }, 'Cancel'),
            ),
          ),
          $('div', { class: 'muted balance-editor-help', style: 'font-size:var(--text-xs);line-height:1.35;' }, `Corrects this balance to the figure you type. The difference from ${fmt(current)} is recorded as one entry dated today.`),
        ),
      );
      queueMicrotask(() => { balanceInput.focus(); balanceInput.select(); });
      return;
    }
    if (mode) {
      // ---- Load / withdraw money (one credit or expense entry) ----
      let loadDirection = mode === 'out' ? 'out' : 'in'; // 'in' = load/top-up, 'out' = withdraw/spend
      const loadAmount = $('input', { type: 'text', inputmode: 'decimal', value: '', placeholder: '0.00', 'aria-label': `${label} load amount`, autocomplete: 'off', style: `width:${isNarrow() ? '86px' : '104px'};padding:6px var(--space-2);border:1px solid var(--accent);border-radius:var(--radius);text-align:right;font-size:var(--text-xs);transition:border-color .15s,color .15s;` });
      const loadDate = $('input', { type: 'date', value: today(), max: today(), 'aria-label': `${label} load date`, style: `width:${isNarrow() ? '124px' : '138px'};padding:6px var(--space-2);border:1px solid var(--line);border-radius:var(--radius);font-size:var(--text-xs);` });
      const dirIn = $('button', { type: 'button', class: 'pill', role: 'tab', 'aria-selected': 'true', 'aria-label': `Load onto ${label}`, style: 'height:24px;padding:0 10px;font-size:var(--text-xs);border-radius:var(--radius);cursor:pointer;', onClick: () => { loadDirection = 'in'; syncDirection(); } }, 'Load');
      const dirOut = $('button', { type: 'button', class: 'pill', role: 'tab', 'aria-selected': 'false', 'aria-label': `${outLabel} from ${label}`, style: 'height:24px;padding:0 10px;font-size:var(--text-xs);border-radius:var(--radius);cursor:pointer;', onClick: () => { loadDirection = 'out'; syncDirection(); } }, outLabel);
      const saveBtn = $('button', { type: 'button', class: 'btn btn-primary', style: 'padding:5px 9px;font-size:var(--text-xs);', onClick: loadSave }, iconSpan('plus', 'sm'), 'Load');
      function loadSave() {
        if (mode === null) return;
        const raw = String(loadAmount.value).trim();
        const isDebit = loadDirection === 'out';
        const amt = parseAmount(raw);
        // Above MAX_ENTRY_AMOUNT the entry is dropped by validateState at the
        // next load, so the money would come off the balance again in silence.
        if (!Number.isFinite(amt) || amt <= 0 || amt > MAX_ENTRY_AMOUNT) {
          toast(amt > MAX_ENTRY_AMOUNT
            ? `That is more than one entry can hold (${entryCapText()}).`
            : 'Enter a valid amount.');
          loadAmount.focus();
          return;
        }
        if (!isRealDate(loadDate.value) || loadDate.value > today()) { toast('Choose today or an earlier date.'); loadDate.focus(); return; }
        const eid = uid();
        const cardName = label || methodShort(methodId);
        const kind = isDebit ? (isGiftCard ? 'spend' : 'withdrawal') : 'load';
        const loadEntry = {
          id: eid, createdAt: nowIso(), date: loadDate.value,
          type: isDebit ? 'expense' : 'credit', category: 'misc',
          details: `${methodShort(methodId)} ${kind}`, amount: amt, method: methodId,
          note: '',
        };
        state.entries.push(loadEntry);
        state.entries.sort((a, b) => a.date.localeCompare(b.date));
        persist();
        trackAction(() => { state.entries = state.entries.filter(e => e.id !== eid); tombstoneIds([eid]); persist(); }, `${cardName} ${kind} ${fmt(amt)}`, [loadEntry]);
        mode = null;
        pendingBalanceFocus = { methodId, control: opener?.button || null };
        toast(isDebit ? `Removed ${fmt(amt)} from ${cardName}.` : `Loaded ${fmt(amt)} onto ${cardName}.`);
        render();
      }
      function syncDirection() {
        const out = loadDirection === 'out';
        dirIn.setAttribute('aria-selected', out ? 'false' : 'true');
        dirIn.style.background = out ? 'transparent' : 'var(--accent-soft)';
        dirIn.style.color = out ? 'var(--muted)' : 'var(--accent)';
        dirIn.style.borderColor = out ? 'var(--line)' : 'transparent';
        dirOut.setAttribute('aria-selected', out ? 'true' : 'false');
        dirOut.style.background = out ? 'color-mix(in srgb, var(--negative) 9%, transparent)' : 'transparent';
        dirOut.style.color = out ? 'var(--negative)' : 'var(--muted)';
        dirOut.style.borderColor = out ? 'transparent' : 'var(--line)';
        loadAmount.style.borderColor = out ? 'var(--negative)' : 'var(--accent)';
        loadAmount.style.color = out ? 'var(--negative)' : 'var(--ink)';
        saveBtn.style.background = out ? 'var(--negative)' : '';
        saveBtn.style.color = out ? 'var(--on-accent)' : '';
        saveBtn.style.boxShadow = out ? 'var(--danger-shadow)' : '';
        saveBtn.innerHTML = '';
        saveBtn.append(iconSpan(out ? 'minus' : 'plus', 'sm'), $('span', {}, out ? outLabel : 'Load'));
      }
      const syncLoadSign = () => {
        const raw = String(loadAmount.value);
        if (raw.startsWith('-')) {
          loadDirection = 'out';
          loadAmount.value = raw.replace(/^-+/, '');
        }
        syncDirection();
      };
      loadAmount.addEventListener('input', syncLoadSign);
      loadAmount.addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); loadSave(); } if (ev.key === 'Escape') closeEditor(); });
      loadDate.addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); loadSave(); } if (ev.key === 'Escape') closeEditor(); });
      syncDirection();
      row.append(
        $('div', { style: 'flex:1 1 100%;display:flex;flex-direction:column;gap:var(--space-2);min-width:0;' },
          $('div', { style: WRAP_ROW_BALANCE },
            $('div', { style: 'display:flex;align-items:center;gap:var(--space-2);min-width:0;flex-wrap:wrap;' },
              $('span', { style: 'font-weight:500;white-space:nowrap;' }, label),
              $('div', { role: 'tablist', 'aria-label': 'Money direction', style: 'display:inline-flex;align-items:center;gap:var(--space-1);' }, dirIn, dirOut),
            ),
            $('div', { class: 'balance-editor-controls balance-editor-edit-controls', style: WRAP_CONTROLS_BALANCE },
              loadAmount, loadDate, saveBtn,
              $('button', { type: 'button', class: 'btn btn-ghost', style: 'padding:5px var(--space-2);font-size:var(--text-xs);', onClick: closeEditor }, 'Cancel'),
            ),
          ),
          $('div', { class: 'muted balance-editor-help', style: 'font-size:var(--text-xs);line-height:1.35;' }, isGiftCard ? 'Tops up this card, or records spend against it.' : 'Adds money to this account, or withdraws from it.'),
        ),
      );
      queueMicrotask(() => loadAmount.focus());
      return;
    }
    const balance = currentBalance();
    row.append(
      $('div', { style: ROW_10_GROW },
        $('span', { style: `display:inline-block;width:8px;height:8px;border-radius:50%;background:${balance >= 0 ? 'var(--positive)' : 'var(--negative)'};flex-shrink:0;` }),
        $('span', { style: 'font-weight:500;white-space:nowrap;' }, label),
        secondary ? $('span', { class: 'muted balance-row-meta', title: secondaryHint || null }, secondary) : null,
      ),
      $('div', { class: 'balance-editor-controls', style: 'display:flex;align-items:center;gap:var(--space-2);flex-shrink:0;min-width:0;' },
        $('div', { style: 'text-align:right;' },
          $('div', { class: 'display-num', style: `font-size:var(--text-md);color:${balance >= 0 ? 'var(--positive)' : 'var(--negative)'};` }, fmt(balance)),
        ),
        editable && (isGiftCard || canLoad) ? $('span', { class: 'balance-row-actions' },
          $('button', { type: 'button', class: 'btn-link', onClick: () => { opener = { button: `Edit ${label} balance` }; mode = 'balance'; draw(); }, 'aria-label': `Edit ${label} balance` }, iconSpan('pencil', 'sm')),
          $('button', { type: 'button', class: 'btn-link', onClick: () => { opener = { button: `Load ${label}` }; mode = 'load'; draw(); }, 'aria-label': `Load ${label}` }, iconSpan('plus', 'sm'), 'Load'),
          $('button', { type: 'button', class: 'btn-link', onClick: () => { opener = { button: `${outLabel} ${label}` }; mode = 'out'; draw(); }, 'aria-label': `${outLabel} ${label}` }, iconSpan('minus', 'sm'), outLabel),
          isGiftCard ? $('button', { type: 'button', class: 'btn-link', onClick: () => openGiftCardHistoryModal(methodId), 'aria-label': `${label} history` }, iconSpan('clipboard', 'sm')) : null,
        ) : null,
      ),
    );
  };
  draw();
  return row;
}

/** Ordered account rows for the balance UIs: standalone accounts first, then
 *  each group as a total header plus its indented sub-account rows. */
function renderAccountBalanceRows({ editable = false, secondaryFor = () => '', secondaryHintFor = null } = {}) {
  const rows = [];
  const groupedIds = new Set(ACCOUNT_GROUPS.flatMap(group => group.members));
  // A method the user hid in the menu is hidden HERE too: a flag that empties
  // one list while another keeps showing the same name looks broken. It stays a
  // view filter - the group total below still counts every member, and net
  // worth still counts every account, because money taken off screen has not
  // stopped being money.
  const shown = (id) => !methodIsHidden(id);
  // The hint has to explain whatever the meta line SAYS: the dashboard uses it
  // for reconciliation status, Balances for the forward projection, and a title
  // that describes the other one is worse than no title at all.
  const hintFor = (id) => (secondaryHintFor ? secondaryHintFor(id) : accountStatus(id).hint);
  for (const id of ACCOUNT_METHOD_IDS) {
    if (groupedIds.has(id) || !shown(id)) continue;
    rows.push(renderBalanceEditorRow(id, { label: methodShort(id), secondary: secondaryFor(id), secondaryHint: hintFor(id), editable, canLoad: true }));
  }
  for (const group of ACCOUNT_GROUPS) {
    const members = group.members.filter(shown);
    if (!members.length) continue;
    const total = group.members.reduce((sum, id) => sum + balanceAt(id), 0);
    rows.push($('div', { class: 'balance-editor-row account-group-row', style: 'display:flex;align-items:center;justify-content:space-between;gap:var(--space-3);padding:11px 14px;border-bottom:1px solid var(--line);font-size:var(--text-sm);background:var(--accent-soft);' },
      $('div', { style: ROW_10_GROW },
        $('span', { style: 'font-weight:600;white-space:nowrap;' }, group.label),
      ),
      $('div', { style: 'text-align:right;' },
        $('div', { class: 'display-num', style: `font-size:var(--text-md);color:${total >= 0 ? 'var(--positive)' : 'var(--negative)'};` }, fmt(total)),
      ),
    ));
    for (const id of members) {
      rows.push(renderBalanceEditorRow(id, { label: methodShort(id), secondary: secondaryFor(id), secondaryHint: hintFor(id), editable, canLoad: true, indent: true }));
    }
  }
  // Every account hidden: say so where the rows were, rather than leaving a
  // title over nothing - and name the way back, since the control that undoes
  // it lives in the menu.
  if (!rows.length) {
    rows.push($('div', { class: 'muted', style: 'font-size:var(--text-xs);padding:var(--space-3) 2px;' },
      'Every bank account is hidden. Restore one in Payment methods.'));
  }
  return rows;
}

/** What the Balances screen's account card says it lists: the same names, in
 *  the same order, that renderAccountBalanceRows() will actually draw - so the
 *  line can never name an account the user has hidden. */
function visibleAccountSummary() {
  const inGroup = (id) => ACCOUNT_GROUPS.some(group => group.members.includes(id));
  const parts = ACCOUNT_METHOD_IDS
    .filter(id => !inGroup(id) && !methodIsHidden(id))
    .map(id => methodLabel(id));
  for (const group of ACCOUNT_GROUPS) {
    const members = group.members
      .filter(id => !methodIsHidden(id))
      .map(id => methodLabel(id).replace(`${group.label} `, ''));
    if (members.length) parts.push(`${group.label} (${members.join(' + ')})`);
  }
  return parts.join(' · ');
}

const fmt = (n) => {
  if (!Number.isFinite(n)) return '€0.00';
  const sign = n < 0 ? '−' : '';
  return `${sign}€${Math.abs(n).toFixed(2)}`;
};


// Render-time motion preference. Read once: the donut draw-in is the one
// animation left, and it falls back to the final frame when it is set.
const _reduceMotion = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Fill a headline figure, counting to it when it has changed.
 *
 * The count is a display and nothing more: the last frame writes the formatted
 * target, so a figure can never come to rest on a rounded-up intermediate. Each
 * figure remembers the value it was last painted with under `key`, and that
 * memory is what makes the motion mean something:
 *   · a changed figure counts from where the reader last saw it, so going back to
 *     the home screen after adding an entry shows the total moving to meet it;
 *   · a re-render that changed nothing  every keystroke repaints the screen 
 *     writes the number and does not move at all;
 *   · a figure that has never been painted arrives already at its value, because
 *     counting up from zero on first sight is decoration, not information.
 * Reduced motion (and a non-browser) gets the number, instantly.
 */
const _figureValues = new Map();
const _figureFrames = new Map();
function paintFigure(el, key, value, format = fmt) {
  if (!el || !Number.isFinite(value)) return;
  const prev = _figureValues.get(key);
  _figureValues.set(key, value);
  const cancel = _figureFrames.get(key);
  if (cancel) { cancel(); _figureFrames.delete(key); }
  const settle = () => { el.textContent = format(value); };
  if (_reduceMotion || prev === value || typeof requestAnimationFrame !== 'function') {
    settle();
    return;
  }
  // First sight counts up from zero; a later change counts from where the
  // reader last saw the figure. The final frame always writes the exact target.
  // Write the starting text before the first frame so the element already has
  // its line box on the first paint (an empty headline figure shifts everything
  // below it when the first rAF fills it in). The count-up still runs normally.
  const from = Number.isFinite(prev) ? prev : 0, span = value - from, started = performance.now(), dur = 420;
  el.textContent = format(from);
  let raf = 0;
  const step = () => {
    const k = Math.min(1, (performance.now() - started) / dur);
    // easeOutCubic  leaves the mark quickly and arrives without overshoot,
    // which is the same 'calm and quick' the CSS timing tokens carry.
    el.textContent = format(from + span * (1 - Math.pow(1 - k, 3)));
    if (k < 1) raf = requestAnimationFrame(step);
    else { _figureFrames.delete(key); settle(); }
  };
  raf = requestAnimationFrame(step);
  _figureFrames.set(key, () => cancelAnimationFrame(raf));
}

// Whole days from today until an ISO date; negative = in the past.
function daysUntil(iso) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return Infinity;
  return Math.round((Date.parse(iso + 'T00:00:00Z') - Date.parse(today() + 'T00:00:00Z')) / 86400000);
}

const monthKey = (date) => date.slice(0, 7);
const MONTH_FORMATTER = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const FRIENDLY_DATE_FORMATTER = new Intl.DateTimeFormat('en-GB', { month: 'short', day: 'numeric', timeZone: 'UTC' });
// Built once: constructing a DateTimeFormat costs more than using one, and the
// Thursday rows below format one per row per render.
const WEEKDAY_FORMATTER = new Intl.DateTimeFormat('en-GB', { weekday: 'short', timeZone: 'UTC' });
const monthLabel = (key) => {
  const [y, m] = key.split('-').map(Number);
  return MONTH_FORMATTER.format(new Date(Date.UTC(y, m - 1, 1)));
};
const friendlyDate = (iso) => {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return '-';
  return FRIENDLY_DATE_FORMATTER.format(new Date(iso + 'T00:00:00Z'));
};

function entriesForMonth(key) {
  return state.entries.filter(e => monthKey(e.date) === key);
}
/** Aggregate budget-counted spending by category - the same rows the monthly totals read. */
function catTotalsForEntries(entries) {
  const totals = {};
  for (const e of entries) {
    if (!isBudgetSpendingEntry(e)) continue;
    totals[e.category] = (totals[e.category] || 0) + e.amount;
  }
  return totals;
}
/** Manual Load/Withdraw balance adjustments move money between tracked
 *  balances rather than representing real spending or income. The balance
 *  editor records them with a deterministic "<method> load|withdrawal|spend"
 *  description, so both new and legacy entries are recognised without a
 *  schema change. */
function isBalanceAdjustmentEntry(entry) {
  if (!entry || typeof entry.details !== 'string') return false;
  // Compared case-insensitively: the balance editor writes "Aldi withdrawal"
  // and the quick field title-cases the same phrase to "Aldi Withdrawal", and
  // both describe the same adjustment - one of them must not count as spending.
  const details = entry.details.trim().toLowerCase();
  const short = methodShort(entry.method).toLowerCase();
  return details === `${short} load`
    || details === `${short} withdrawal`
    || details === `${short} spend`
    // The balance editor's own correction (see renderBalanceEditorRow): the
    // difference between the running total and the figure the reader typed.
    || details === `${short} balance`;
}
/** A balance correction reconciles the running total to a typed figure; it is
 *  not a load or a spend. The Load/Spend buttons are movements on the card and
 *  stay in its own totals - only this correction is kept out of them. */
function isBalanceCorrectionEntry(entry) {
  if (!entry || typeof entry.details !== 'string') return false;
  return entry.details.trim().toLowerCase() === `${methodShort(entry.method).toLowerCase()} balance`;
}
/** The Type filter's ONE answer to "which chip is this row under". A transfer
 *  leg and a balance correction are both STORED as expense/credit, and the
 *  month's own sums leave both out - so a chip has to count and open the same
 *  rows, or "Spending · 3" opens five and the total beside them disagrees with
 *  both. Every value is a key in History's typeCounts. */
function historyTypeOf(entry) {
  if (entry.type === 'note') return 'note';
  if (entry.type === 'transfer' || entry.transferId) return 'transfer';
  if (isBalanceAdjustmentEntry(entry)) return 'adjustment';
  return entry.type === 'credit' ? 'credit' : 'expense';
}
/* Raw spending: every expense row except transfers and balance adjustments.
   Metrics must use isBudgetSpendingEntry below - this predicate still counts a
   row the user excluded from the budget. */
function isSpendingEntry(entry) {
  return entry.type === 'expense' && !entry.transferId && !isBalanceAdjustmentEntry(entry);
}
/** Spending that counts against the monthly budget (excludes savings). */
function isBudgetExcluded(entry) {
  // Explicit per-transaction override; legacy entries remain included.
  return entry?.budgetExcluded === true;
}
function isBudgetSpendingEntry(entry) {
  return isSpendingEntry(entry) && !isBudgetExcluded(entry) && !BUDGET_EXCLUDED_METHOD_IDS.includes(entry.method);
}
/* Raw income, on the same terms as isSpendingEntry: metrics read
   isBudgetIncomeEntry below. */
function isIncomeEntry(entry) {
  return entry.type === 'credit' && !entry.transferId && !isBalanceAdjustmentEntry(entry);
}
/** Income that counts toward the month's figures (excludes savings). */
function isBudgetIncomeEntry(entry) {
  return isIncomeEntry(entry) && !isBudgetExcluded(entry) && !BUDGET_EXCLUDED_METHOD_IDS.includes(entry.method);
}

// ---------- fun income ----------
// A share of every income entry (1% unless changed) is set aside for Revolut
// Savings. The pot is never stored: it is the income set aside since the
// feature shipped, less the fun income already moved. The ledger already syncs
// between devices, so the pot does too. A move is one two-leg transfer from AIB
// to Revolut Savings, tagged `funIncome`, for exactly the pot. The reminder is a
// banner that shows from the 1st of each month until the pot has been moved.
// FUN_INCOME_START ('2026-11-25') and FUN_INCOME_METHOD live in dashboard-data.js
// beside the ledger so the card, the history panel and the tests share one rule.
const FUN_INCOME_FROM = 'AIB';
const FUN_INCOME_TO = 'RS';

/** The percentage in force on a date: the latest rate step on or before it. */
function funIncomeRateOn(date) {
  return funIncomeRateAt(state.settings.funIncomeRates, date);
}

/** Fun income is an actual running balance: the share set aside, less every
 *  expense paid with the Fun income method and less money already moved to
 *  Revolut Savings. A transfer is therefore a debit in the same sense as
 *  spending - it leaves the envelope - and `balance` can go negative if income
 *  is later removed or spending outruns what was set aside. `pot` is the same
 *  balance clamped at zero for the Transfer control (there is nothing to move
 *  from an empty or overdrawn envelope). Each row's share is rounded to the
 *  cent once, on that row. Income and spending dated after today do not count
 *  yet. */
function funIncomeHistory() {
  return funIncomeLedger(state.entries, {
    todayIso: today(),
    rates: state.settings.funIncomeRates,
    isIncome: isIncomeEntry,
    isSpending: isSpendingEntry,
  });
}

function funIncomeTotals() {
  const { accrued, moved, spent, balance, pot } = funIncomeHistory();
  return { accrued, moved, spent, balance, pot };
}

/** Whether the reminder shows: a 1st has come since the last move, and the pot is not empty.
 *  Nothing shows before the first 1st after the feature shipped. */
function funIncomeReminderDue(totals = funIncomeTotals()) {
  const first = today().slice(0, 8) + '01';
  if (first < FUN_INCOME_START || totals.pot <= 0) return false;
  // Any fun-income outflow this month (transfer or manual spend) satisfies the reminder
  return !state.entries.some(e =>
    e.type === 'expense' &&
    e.date >= first &&
    (e.funIncome || e.method === FUN_INCOME_METHOD)
  );
}

/** True when the AIB balance cannot cover a move of `pot` cents. */
function funIncomeShort(pot) {
  return pot > 0 && Math.round(balanceAt(FUN_INCOME_FROM) * 100) < pot;
}

/** Moves the whole pot from AIB to Revolut Savings. Blocked when AIB cannot cover it. */
function transferFunIncome() {
  const { pot } = funIncomeTotals();
  if (pot <= 0) { toast('Nothing set aside to move yet.'); return; }
  if (funIncomeShort(pot)) {
    toast(`AIB has ${fmt(balanceAt(FUN_INCOME_FROM))}, not enough to move ${fmt(pot / 100)}. Nothing was moved.`);
    return;
  }
  const transferId = uid();
  const base = { createdAt: nowIso(), date: today(), category: 'misc', details: 'Fun income to Revolut Savings', amount: pot / 100, note: '', transferId, funIncome: true };
  const legs = [
    { ...base, id: uid(), type: 'expense', method: FUN_INCOME_FROM },
    { ...base, id: uid(), type: 'credit', method: FUN_INCOME_TO },
  ];
  commitAdded(legs, `Fun income ${fmt(pot / 100)}`, () => {
    toast(`Moved ${fmt(pot / 100)} to Revolut Savings.`);
    render();
  });
}

/** Sets the percentage from today on. Income already dated keeps the rate it had. */
function setFunIncomePct(pct) {
  const now = today();
  const steps = (state.settings.funIncomeRates || []).filter(s => s.from !== now);
  steps.push({ from: now, pct });
  state.settings.funIncomeRates = steps.sort((a, b) => a.from.localeCompare(b.from));
  persist();
}

/** The Balances row beside Revolut Savings: the pot, its history, and the move
 *  to Revolut Savings. The row itself is a real button that opens the history
 *  panel; Transfer stays a separate sibling button.
 */
function funIncomeRow() {
  const { balance, pot } = funIncomeTotals();
  const short = funIncomeShort(pot);
  const blocked = pot <= 0 || short;
  const opener = $('button', {
    type: 'button', class: 'fun-income-open', 'aria-haspopup': 'dialog',
    'aria-label': `Fun income history, ${fmt(balance / 100)} waiting to transfer`,
    onClick: () => openFunIncomeHistory(opener),
  },
    $('div', { style: 'min-width:0;' },
      $('div', { style: 'font-weight:600;' }, 'Fun income'),
      $('div', { class: 'muted', style: 'font-size:var(--text-xs);margin-top:2px;' },
        short ? `AIB has ${fmt(balanceAt(FUN_INCOME_FROM))}, not enough to move this yet`
          : `${fmt(pot / 100)} waiting to transfer · current rate ${funIncomeRateOn(today())}% · income counted from ${friendlyDate(FUN_INCOME_START)} ${FUN_INCOME_START.slice(0, 4)}`),
    ),
    $('span', { style: `font-variant-numeric:tabular-nums;font-weight:600;${balance < 0 ? 'color:var(--negative);' : ''}` }, fmt(balance / 100)),
  );
  return $('div', { class: 'balance-editor-row fun-income-row', style: 'display:flex;align-items:center;justify-content:space-between;gap:var(--space-3);flex-wrap:wrap;padding:11px 14px;border-bottom:1px solid var(--line);font-size:var(--text-sm);' },
    opener,
    $('button', { type: 'button', class: 'btn btn-ghost', style: 'padding:5px var(--space-3);font-size:var(--text-xs);', ...(blocked ? { disabled: true } : {}), 'aria-label': `Move ${fmt(pot / 100)} fun income to Revolut Savings`, onClick: transferFunIncome }, `Transfer ${fmt(pot / 100)}`),
  );
}

/** Fun income history: the same summary figures as the card, every real entry
 *  behind the amount (newest first), and the sum that lands on the waiting
 *  figure. Escape, Close and a backdrop click all close it and return focus to
 *  the card. */
function openFunIncomeHistory(opener) {
  const history = funIncomeHistory();
  const currentPct = funIncomeRateOn(today());
  const summaryText = `${fmt(history.balance / 100)} waiting to transfer · current rate ${currentPct}% · income counted from ${friendlyDate(FUN_INCOME_START)} ${FUN_INCOME_START.slice(0, 4)}`;
  const bg = modalBackdrop(() => close);
  const modal = $('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Fun income history', tabindex: '-1', style: 'max-width:520px;max-height:85vh;overflow-y:auto;' });
  const close = () => { document.removeEventListener('keydown', onKey, true); bg.remove(); if (opener && opener.isConnected) opener.focus(); };
  const onKey = ev => { if (ev.key === 'Escape') { if (!isTopModal(bg)) return; ev.preventDefault(); close(); } };
  document.addEventListener('keydown', onKey, true);
  bg.appendChild(modal);
  document.body.appendChild(bg);

  modal.appendChild($('div', { style: 'display:flex;justify-content:space-between;align-items:flex-start;gap:var(--space-3);margin-bottom:var(--space-4);' },
    $('div', { style: 'min-width:0;' },
      $('h2', { style: 'font-family:"Space Grotesk","Space Grotesk Fallback","Space Grotesk Fallback Roboto","Space Grotesk Fallback DejaVu",sans-serif;font-weight:400;font-size:var(--text-xl);margin:0;' }, 'Fun income'),
      $('div', { class: 'muted fun-income-history-summary' }, summaryText),
    ),
    $('button', { type: 'button', class: 'btn-link', onClick: close, 'aria-label': 'Close' }, 'Close'),
  ));

  const historyStat = (label, value, color) => $('div', { class: 'fun-income-stat' },
    $('div', { class: 'eyebrow' }, label),
    $('div', { class: 'display-num fun-income-stat-value', style: color ? `color:${color};` : '' }, value),
  );
  modal.appendChild($('div', { class: 'fun-income-history-stats' },
    historyStat('Waiting to transfer', fmt(history.balance / 100), history.balance < 0 ? 'var(--negative)' : 'var(--positive)'),
    historyStat('Current rate', `${currentPct}%`),
    historyStat('Counted from', `${friendlyDate(FUN_INCOME_START)} ${FUN_INCOME_START.slice(0, 4)}`),
  ));

  modal.appendChild($('div', { class: 'card-title-sm', style: 'margin-bottom:var(--space-3);' }, 'Entries behind this figure'));
  if (!history.rows.length) {
    modal.appendChild($('p', { class: 'muted fun-income-empty' }, 'No fun income entries yet.'));
    queueMicrotask(() => modal.focus());
    return;
  }

  const signed = (kind, cents) => kind === 'income' ? `+${fmt(cents / 100)}` : (cents > 0 ? `−${fmt(cents / 100)}` : fmt(0));
  const list = $('div', { class: 'fun-income-history-list' });
  for (const row of history.rows) {
    const isIncomeRow = row.kind === 'income';
    const detail = row.details || (row.kind === 'moved' ? 'Moved to Revolut Savings' : row.kind === 'spent' ? 'Spent from Fun income' : 'Income');
    const meta = isIncomeRow ? `${fmt(row.base / 100)} × ${row.rate}%`
      : row.kind === 'moved' ? 'Already moved to Revolut Savings' : 'Paid from Fun income';
    list.appendChild($('div', { class: 'fun-income-history-row', 'data-kind': row.kind },
      $('div', { class: 'fun-income-history-main' },
        $('div', { class: 'muted fun-income-history-date' }, `${friendlyDate(row.date)} ${row.date.slice(0, 4)}`),
        $('div', { class: 'fun-income-history-detail' }, detail),
        $('div', { class: 'muted fun-income-history-meta' }, meta),
      ),
      $('div', { class: 'display-num fun-income-history-amount', style: `color:${isIncomeRow ? 'var(--positive)' : 'var(--negative)'};` }, signed(row.kind, row.amount)),
    ));
  }
  modal.appendChild(list);

  const addLine = (label, value, total = false) => $('div', { class: `fun-income-add-up-line${total ? ' is-total' : ''}` },
    $('span', null, label),
    $('span', { class: 'display-num' }, value),
  );
  const minus = (cents) => cents > 0 ? `−${fmt(cents / 100)}` : fmt(0);
  modal.appendChild($('div', { class: 'fun-income-add-up' },
    addLine('Income set aside', fmt(history.accrued / 100)),
    addLine('Spent from Fun income', minus(history.spent)),
    addLine('Already moved to Revolut Savings', minus(history.moved)),
    addLine('Waiting to transfer', fmt(history.balance / 100), true),
  ));
  queueMicrotask(() => modal.focus());
}

/** The dashboard reminder, from the 1st until the pot is moved. Can be snoozed until the next 1st. */
function funIncomeBanner() {
  const totals = funIncomeTotals();
  if (!funIncomeReminderDue(totals)) return null;
  const short = funIncomeShort(totals.pot);
  const monthKey = `fun-income-snooze:${today().slice(0, 7)}`; // e.g. 2026-12
  if (alertDismissed(monthKey)) return null;
  return $('div', { class: 'card fun-income-banner', role: 'alert', style: `padding:${isNarrow() ? '14px 16px' : '16px'};margin-bottom:var(--space-6);display:flex;align-items:center;gap:var(--space-3);flex-wrap:wrap;border:1px solid color-mix(in srgb, var(--accent) 40%, transparent);background:color-mix(in srgb, var(--accent) 8%, transparent);` },
    iconSpan('wallet', 'md'),
    $('div', { style: 'flex:1 1 220px;min-width:0;' },
      $('div', { style: 'font-weight:600;font-size:var(--text-md);' }, `Move ${fmt(totals.pot / 100)} to Revolut Savings`),
      $('div', { class: 'muted', style: 'font-size:var(--text-xs);margin-top:2px;' },
        short ? `Your fun income for this month. AIB has ${fmt(balanceAt(FUN_INCOME_FROM))}, so it cannot be moved yet.`
          : 'Your fun income for this month. It stays here until you move it.'),
    ),
    $('div', { style: 'display:flex;gap:var(--space-2);flex-wrap:wrap;align-items:center;flex-shrink:0;' },
      short ? null : $('button', { type: 'button', class: 'btn btn-primary', style: 'padding:6px 14px;font-size:var(--text-xs);', onClick: transferFunIncome }, 'Transfer'),
      $('button', { type: 'button', class: 'btn btn-ghost', style: 'padding:6px 14px;font-size:var(--text-xs);', onClick: () => { setAlertDismissed(monthKey, true); render(); } }, 'Snooze until next 1st'),
    ),
  );
}

/** Settings dialog: the percentage set aside from each income entry. */
function openFunIncomeSettings(onDone) {
  const current = funIncomeRateOn(today());
  const bg = modalBackdrop(() => close);
  const modal = $('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Fun income', tabindex: '-1', style: 'max-width:420px;' });
  bg.appendChild(modal);
  document.body.appendChild(bg);

  const close = () => { document.removeEventListener('keydown', onEsc, true); bg.remove(); render(); if (onDone) onDone(); };
  const onEsc = (ev) => { if (ev.key === 'Escape') { if (!isTopModal(bg)) return; ev.preventDefault(); close(); } };
  document.addEventListener('keydown', onEsc, true);

  const input = $('input', { type: 'text', inputmode: 'decimal', value: String(current), 'aria-label': 'Fun income percentage', autocomplete: 'off', style: 'width:90px;border:1px solid var(--line);border-radius:var(--radius-card);background:transparent;color:inherit;font-family:inherit;font-size:var(--text-base);text-align:center;padding:var(--space-2);' });
  modal.appendChild($('div', { style: COL_10_MB },
    $('div', { class: 'muted', style: 'font-size:var(--text-xs);line-height:1.5;' }, 'The share of each income entry set aside for Revolut Savings. A change applies from today; income already recorded keeps the rate it had.'),
    $('div', { style: 'display:flex;align-items:center;justify-content:center;gap:var(--space-2);padding:var(--space-4) 0;' }, input, $('span', { class: 'muted' }, '%')),
  ));
  modal.appendChild($('div', { style: 'display:flex;gap:var(--space-2);justify-content:flex-end;margin-top:18px;' },
    $('button', { type: 'button', class: 'btn btn-ghost', onClick: close }, 'Cancel'),
    $('button', { type: 'button', class: 'btn btn-primary', onClick: () => {
      const raw = input.value.trim();
      const pct = roundMoney(Number(raw));
      if (!/^\d{1,3}(\.\d{1,2})?$/.test(raw) || pct > 100) { toast('Enter a percentage from 0 to 100, to two decimal places.'); input.focus(); return; }
      if (pct !== current) {
        setFunIncomePct(pct);
        toast(`Fun income is ${pct}% of income from today.`);
      }
      close();
    } }, 'Save'),
  ));

  queueMicrotask(() => { input.focus(); input.select(); });
}
function totalForMonth(key) {
  return entriesForMonth(key).reduce((s, e) => s + (isBudgetSpendingEntry(e) ? e.amount : isBudgetIncomeEntry(e) ? -e.amount : 0), 0);
}
/** The document's per-entry ceiling, worded for a message (fmt() prints a
 *  million as "€1000000.00", which is not how anyone reads it). */
const entryCapText = () => `€${MAX_ENTRY_AMOUNT.toLocaleString('en-IE')}`;

function thursdaysInMonth(year, month) {
  const dates = [];
  const d = new Date(Date.UTC(year, month, 1));
  // Find first Thursday (getUTCDay() 4 = Thursday) using date-only UTC math.
  while (d.getUTCDay() !== 4) d.setUTCDate(d.getUTCDate() + 1);
  while (d.getUTCMonth() === month) {
    dates.push(utcDateKey(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
    d.setUTCDate(d.getUTCDate() + 7);
  }
  return dates;
}

/** Total balance across all account methods at the end of a date (baseline 0). */
function totalAccountBalanceAt(date = today()) {
  return ACCOUNT_METHOD_IDS.reduce((sum, id) => sum + balanceAt(id, date), 0);
}

function computeBalance(asOfDate = today()) {
  const entries = state.entries;
  const accountEntries = entries.filter(e => ACCOUNT_METHOD_IDS.includes(e.method));
  // Dashboard sparkline: one point per distinct date, newest first, capped at 30.
  const points = [];
  const seenDates = new Set();
  for (let index = accountEntries.length - 1; index >= 0 && points.length < 30; index--) {
    const e = accountEntries[index];
    if (seenDates.has(e.date)) continue;
    seenDates.add(e.date);
    points.push({ date: e.date, balance: totalAccountBalanceAt(e.date) });
  }
  points.reverse();
  return { balance: totalAccountBalanceAt(asOfDate), points };
}

/** Running balance immediately after an entry, from the cumulative ledger.
 * Entries are applied in date/created order; the "after entry" balance is the
 * running total at that row. */
// A row's "After entry" figure is the balance after the WHOLE row, and a split
// payment is one row made of several ledger entries. Which of them comes last
// cannot be read off the display order: History renders newest-first, so the
// slice shown first is the last in the ledger  and "Oldest first" turns that
// round, which is how a split row's figure used to flip between the balance
// after the payment and the balance after its first slice. The ledger's own
// order settles it (slices share a date and a creation time, so the tie-break
// is the id), and sortedView() already holds the index this needs.
function lastLedgerEntry(entries) {
  if (entries.length <= 1) return entries[0];
  const { index } = sortedView();
  let last = entries[0];
  let lastIndex = index.get(last.id) ?? -1;
  for (const entry of entries) {
    const at = index.get(entry.id) ?? -1;
    if (at > lastIndex) { last = entry; lastIndex = at; }
  }
  return last;
}

function balanceForEntry(entry, entries = state.entries, checkpointsByMethod = null) {
  if (!entry || !BALANCE_METHOD_IDS.includes(entry.method)) return 0;
  // Fast path: the one-pass running balance covers every row, O(1) lookup.
  if (entries === state.entries) {
    const running = liveRunningBalances();
    const value = running.get(entry.id);
    if (value !== undefined) return value;
  }
  // Fallback for foreign entry lists: cumulative sum up to this entry.
  const ordered = [...entries]
    .filter(e => e.method === entry.method && e.type !== 'note')
    .sort((a, b) => a.date.localeCompare(b.date)
      || ((a.createdAt || '')).localeCompare(b.createdAt || '')
      || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  let balance = 0;
  for (const candidate of ordered) {
    balance += balanceDelta(candidate, entry.method);
    if (candidate.id === entry.id) return balance;
  }
  return 0;
}

/** Gift card balance: loading adds, spending subtracts. A manual Load/Spend
 *  is a movement on the card and counts in the totals; a typed balance
 *  correction moves the balance but is neither a load nor a spend. Both are
 *  still left out of monthly spending by isBalanceAdjustmentEntry above. */
function computeGiftCardBalance(entries, methodId, asOfDate = today()) {
  let loaded = 0;
  let spent = 0;
  let balance = 0;
  for (const entry of entries) {
    if (entry.method !== methodId || entry.date > asOfDate || entry.type === 'note') continue;
    balance += balanceDelta(entry, methodId);
    if (isBalanceCorrectionEntry(entry)) continue;
    if (entry.type === 'credit' || entry.category === 'GC') loaded += entry.amount;
    else if (entry.type === 'expense') spent += entry.amount;
  }
  return { balance, loaded, spent };
}

/** The card a movement belongs to: its own field first, then the digits a note
 *  names (`Tesco gift card •1234`), then - while that brand has an active card
 *  - the active one. The fallback is what lets entries written before per-card
 *  tracking, and quick entries that never chose a card, sit under the current
 *  card without rewriting history; setGiftCard() stamps them explicitly when
 *  the active card changes. */
function giftCardDigits(entry) {
  if (!entry || !GIFT_CARD_IDS.includes(entry.method)) return '';
  if (/^\d{4}$/.test(entry.giftCard || '')) return entry.giftCard;
  const named = /[•]{1,4}\s*(\d{4})\b/.exec(String(entry.note || ''));
  return named ? named[1] : '';
}

function activeGiftCard(methodId) {
  const setting = methodId === 'TG' ? state.settings.tescoGiftCard
    : methodId === 'LG' ? state.settings.lidlGiftCard : null;
  return setting && /^\d{4}$/.test(setting.last4 || '') ? setting : null;
}

function giftCardOf(entry) {
  return giftCardDigits(entry) || activeGiftCard(entry?.method)?.last4 || '';
}

/** One physical card's totals. The brand total (computeGiftCardBalance) still
 *  sums every card; this is the row the balance screen shows. A manual
 *  Load/Spend counts as that card's load/spend; only a typed balance
 *  correction is left out of the two totals but still moves the balance. */
function computeGiftCardCardBalance(entries, methodId, last4, asOfDate = today()) {
  let loaded = 0;
  let spent = 0;
  let balance = 0;
  for (const entry of entries) {
    if (entry.method !== methodId || entry.date > asOfDate || entry.type === 'note') continue;
    if (giftCardOf(entry) !== last4) continue;
    balance += balanceDelta(entry, methodId);
    if (isBalanceCorrectionEntry(entry)) continue;
    if (entry.type === 'credit' || entry.category === 'GC') loaded += entry.amount;
    else if (entry.type === 'expense') spent += entry.amount;
  }
  return { balance, loaded, spent };
}

/** Make `last4` the active card for a brand. Unlabelled movements from the
 *  outgoing card's life are stamped with its digits FIRST, so they cannot
 *  drift onto the new card when the fallback changes. The new card starts at
 *  zero; an old card's leftover stays exactly where it was. */
function setGiftCard(methodId, last4) {
  const key = methodId === 'LG' ? 'lidlGiftCard' : 'tescoGiftCard';
  const prev = state.settings[key] || { ...GIFT_CARD_DEFAULT };
  if (prev.last4 && prev.last4 !== last4) {
    for (const entry of state.entries) {
      if (entry.method !== methodId || entry.giftCard || giftCardDigits(entry)) continue;
      entry.giftCard = prev.last4;
    }
  }
  state.settings[key] = { last4, since: prev.last4 === last4 && prev.since ? prev.since : today() };
  persist();
}

/** Brand-level gift card transaction history modal - every load, spend and
 * balance correction recorded against the card, with running balances. */
function openGiftCardHistoryModal(methodId) {
  const cardName = methodShort(methodId);
  const totals = computeGiftCardBalance(state.entries, methodId);
  const isNarrowView = isNarrow();

  // Gather entries, sorted by date then id
  const cardEntries = state.entries
    .filter(e => e.method === methodId && e.type !== 'note')
    .sort((a, b) => a.date.localeCompare(b.date) || (a.id < b.id ? -1 : 1));

  // Build timeline: entries only, running balance walks forward
  const timeline = [];
  let running = 0;
  for (const entry of cardEntries) {
    const isLoad = entry.type === 'credit' || entry.category === 'GC';
    running += balanceDelta(entry, methodId);
    timeline.push({
      kind: 'entry',
      date: entry.date,
      id: entry.id,
      details: entry.details || '',
      isLoad,
      amount: isLoad ? entry.amount : -entry.amount,
      entryAmount: entry.amount,
      runningBalance: running,
    });
  }

  // Build modal
  const bg = modalBackdrop(() => close);
  const modal = $('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': `${cardName} history`, tabindex: '-1', style: `max-width:${isNarrowView ? '100%' : '540px'};max-height:85vh;overflow-y:auto;` });
  const close = () => { document.removeEventListener('keydown', onKey, true); bg.remove(); };
  const onKey = ev => { if (ev.key === 'Escape') { if (!isTopModal(bg)) return; ev.preventDefault(); close(); } };
  document.addEventListener('keydown', onKey, true);
  bg.appendChild(modal);
  document.body.appendChild(bg);

  // Header
  modal.appendChild($('div', { style: 'display:flex;justify-content:space-between;align-items:center;margin-bottom:var(--space-4);' },
    $('h2', { style: 'font-family:"Space Grotesk","Space Grotesk Fallback","Space Grotesk Fallback Roboto","Space Grotesk Fallback DejaVu",sans-serif;font-weight:400;font-size:var(--text-xl);' }, `${cardName}`),
    $('button', { type: 'button', class: 'btn-link', onClick: close, 'aria-label': 'Close' }, 'Close'),
  ));

  // Summary card
  const summaryGrid = $('div', { style: `display:grid;grid-template-columns:1fr 1fr 1fr;gap:var(--space-3);padding:var(--space-4);background:var(--card);border-radius:var(--radius);margin-bottom:var(--space-5);` });
  const summaryStat = (label, value, color) => $('div', { style: 'text-align:center;' },
    $('div', { class: 'eyebrow' }, label),
    $('div', { class: 'display-num', style: `font-size:var(--text-base);margin-top:var(--space-1);color:${color || 'inherit'};` }, value),
  );
  summaryGrid.appendChild(summaryStat('Balance', fmt(totals.balance), totals.balance >= 0 ? 'var(--positive)' : 'var(--negative)'));
  summaryGrid.appendChild(summaryStat('Loaded', fmt(totals.loaded), 'var(--positive)'));
  summaryGrid.appendChild(summaryStat('Spent', fmt(totals.spent), 'var(--negative)'));
  modal.appendChild(summaryGrid);

  // Timeline header
  modal.appendChild($('div', { class: 'card-title-sm', style: 'margin-bottom:var(--space-4);' }, 'Transaction history'));

  if (timeline.length === 0) {
    modal.appendChild($('p', { class: 'muted', style: 'font-size:var(--text-sm);text-align:center;padding:var(--space-6);' }, 'No transactions yet.'));
    return;
  }

  // Timeline rows - newest first
  const list = $('div', { style: 'display:flex;flex-direction:column;gap:1px;' });
  const sortedTimeline = [...timeline].reverse();

  for (const item of sortedTimeline) {
    const sign = item.isLoad ? '+' : '−';
    const color = item.isLoad ? 'var(--positive)' : 'var(--negative)';
    list.appendChild($('div', { style: `display:flex;align-items:center;justify-content:space-between;gap:var(--space-2);padding:10px var(--space-3);border-bottom:1px solid var(--line);font-size:var(--text-sm);` },
      $('div', { style: ROW_10_GROW },
        $('span', { style: 'font-size:var(--text-xs);color:var(--muted);white-space:nowrap;' }, friendlyDate(item.date)),
        $('div', { style: 'min-width:0;' },
          $('div', { style: 'font-size:var(--text-sm);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;' }, item.details || '-'),
          $('div', { class: 'display-num', style: `font-size:var(--text-xs);color:${color};` }, `${sign}${fmt(item.entryAmount)}`),
        ),
      ),
      $('div', { class: 'display-num', style: `font-size:var(--text-xs);text-align:right;color:${item.runningBalance >= 0 ? 'inherit' : 'var(--negative)'};` }, fmt(item.runningBalance)),
    ));
  }
  modal.appendChild(list);

  queueMicrotask(() => modal.focus());
}

// ---------- cash / coins ----------
// Notes are not counted here: Parth counts cash as coins and €5 notes, so the
// €50, €20 and €10 rows are gone (and storage drops any stored counts for
// them). Five euro down to five cent, largest first for coinsForAmount().
// COINS comes from storage.js so the validator and the counter share one list.
const COINS_DEFAULT = Object.fromEntries(COINS.map(c => [String(c.val), 0]));

function computeCashTotal(coins) {
  let total = 0;
  for (const c of COINS) total += (coins[String(c.val)] || 0) * c.val;
  return roundMoney(total);
}

/** Fewest-piece coin breakdown of a euro amount across the known denominations
 *  (largest first). Used to auto-redistribute the coin counter whenever a cash
 *  entry moves the balance - the "calculator" that recombines denominations.
 *  Only non-zero denominations are emitted so a derived breakdown never
 *  clutters storage with zero-count keys. */
function coinsForAmount(rawTotal) {
  const out = {};
  let remaining = Math.max(0, roundMoney(Number(rawTotal) || 0));
  for (const c of COINS) {
    if (remaining <= 0) break;
    const valCents = Math.round(c.val * 100);
    const budgetCents = Math.round(remaining * 100);
    if (budgetCents < valCents) continue;
    const count = Math.floor(budgetCents / valCents);
    if (count > 0) out[String(c.val)] = count;
    remaining = roundMoney(remaining - count * c.val);
  }
  return out;
}

/** Euro held in the current physical coin counter. */
function cashTotalFromCoins() {
  return computeCashTotal({ ...COINS_DEFAULT, ...(state.settings.coins || {}) });
}

// Net euro move to cash from one entry (credit adds, expense subtracts).
function cashDeltaOf(entry) {
  if (!entry || entry.type === 'note' || entry.method !== 'Cash' || entry.type === 'transfer') return 0;
  return entry.type === 'credit' ? Number(entry.amount) || 0 : -(Number(entry.amount) || 0);
}

/** Net euro move to cash from every cash-tagged entry (credit adds, expense
 *  subtracts) - the running ledger on top of the reconciled base. */
function sumCashDeltas() {
  let sum = 0;
  for (const e of state.entries) sum += cashDeltaOf(e);
  return sum;
}

/** Current cash on hand.
 *  - While the coin counter is operator-maintained (`coinsManual` true - the
 *    user counted their coins), the balance IS the coin total.
 *  - After cash entries start auto-following (`coinsManual` false), the balance
 *    is the anchored `cashBase` plus the running cash-entry delta, and the coins
 *    are re-derived to the fewest-coin breakdown of that balance. */
function cashBalance() {
  if (state.settings.coinsManual !== false) return cashTotalFromCoins();
  const base = Number.isFinite(+state.settings.cashBase) ? Number(state.settings.cashBase) : cashTotalFromCoins();
  return roundMoney(base + sumCashDeltas());
}

/** Keep the coin-counter denominations in step with the cash balance. Runs on
 *  every persist. It only rewrites while coins follow entries (`coinsManual`
 *  is false), and leaves the user's exact counts alone while they are
 *  operator-maintained. */
function ensureCashCoins() {
  if (state.settings.coinsManual !== false) return;
  const derived = coinsForAmount(cashBalance());
  if (JSON.stringify(derived) !== JSON.stringify(state.settings.coins || {})) {
    state.settings.coins = derived;
  }
}

/** The coin counter hands over to the calculator: anchor `cashBase` so the cash
 *  balance equals the counted coins at the moment *before* the change being
 *  made, then let the ledger carry it. `appliedDelta` is the signed cash delta
 *  of that change (negative when paying cash, positive when deleting a payment);
 *  subtracting it is what makes the payment itself move the balance, instead of
 *  being swallowed by its own anchor. */
function cashAutoFollow(appliedDelta = 0) {
  if (state.settings.coinsManual === false) return;
  state.settings.cashBase = roundMoney(cashTotalFromCoins() - (sumCashDeltas() - appliedDelta));
  state.settings.coinsManual = false;
}

/** Cash as an ARBITRARY settings object + entry list reports it  the same two
 *  rules cashBalance() applies to the live document, read off a document that
 *  is not the live one (a backup being restored). Pure: no state, no writes. */
function cashFigureOf(settings, entries) {
  const s = settings && typeof settings === 'object' ? settings : {};
  const coins = computeCashTotal({ ...COINS_DEFAULT, ...(s.coins || {}) });
  if (s.coinsManual !== false) return roundMoney(coins);
  const base = Number.isFinite(+s.cashBase) ? Number(s.cashBase) : coins;
  let delta = 0;
  for (const e of Array.isArray(entries) ? entries : []) delta += cashDeltaOf(e);
  return roundMoney(base + delta);
}

/**
 * Give a freshly merged document its cash figure back.
 *
 * mergeSettings picks scalars by timestamp, so restoring an older export used
 * to adopt its ENTRIES while keeping THIS device's untouched coin counter 
 * and the Cash line then read €0.00 underneath a ledger full of cash spending.
 * Cash follows the file when the file is the side that actually has a number,
 * shifted by whatever cash entries this device holds that the file does not.
 * With no figure anywhere, the ledger itself is the anchor: switch to
 * auto-follow over the merged cash deltas rather than showing an empty counter
 * above a full history.
 *
 * Returns true when it wrote, so a caller (or a test) can see the effect.
 */
function adoptBackupCash(backup) {
  if (cashBalance() !== 0) return false;          // this device already has a figure
  const bSet = backup && typeof backup === 'object' ? backup.settings : null;
  const bEntries = backup && Array.isArray(backup.entries) ? backup.entries : [];
  const fileCash = cashFigureOf(bSet, bEntries);
  const fileDelta = bEntries.reduce((sum, e) => sum + cashDeltaOf(e), 0);
  const hasFileFigure = !!bSet && (fileCash !== 0 || bSet.coinsManual === false || Object.keys(bSet.coins || {}).length > 0);
  if (hasFileFigure) {
    const target = roundMoney(fileCash + (sumCashDeltas() - fileDelta));
    if (bSet.coinsManual === false) {
      state.settings.cashBase = roundMoney(target - sumCashDeltas());
      state.settings.coinsManual = false;
    } else {
      state.settings.coinsManual = true;
      state.settings.coins = coinsForAmount(target);
    }
    return true;
  }
  if (state.entries.some(e => e.method === 'Cash')) {
    cashAutoFollow(sumCashDeltas());
    return true;
  }
  return false;
}

// ---------- Tesco paper vouchers ----------
// Paper vouchers are a reminder of value held as paper, never part of a balance.
// voucherLimit() is the one reader of settings.tescoVoucherLimit: a missing,
// empty or out-of-range value falls back to VOUCHER_LIMIT_DEFAULT for every
// caller (notice, pill colour, editor warning and cross-toast).
function voucherLimit() {
  const n = Number(state.settings.tescoVoucherLimit);
  return Number.isFinite(n) && n >= VOUCHER_LIMIT_MIN && n <= VOUCHER_LIMIT_MAX
    ? n
    : VOUCHER_LIMIT_DEFAULT;
}
function voucherAmount() {
  const n = Number(state.settings.tescoVouchers);
  return Number.isFinite(n) && n > 0 ? roundMoney(n) : 0;
}

// Tesco paper vouchers come as 15c and 25c stamps, in any combination, plus an
// optional custom euro amount. The counts live in `settings.tescoVoucherCounts`
// so the editor shows the same stamps after a reload; `tescoVouchers` stays the
// euro total every other reader (pill, notice, threshold) already uses.
const VOUCHER_DENOMS = [
  { key: '15', cents: 15, label: '15c' },
  { key: '25', cents: 25, label: '25c' },
];
// Quick picks: real 15c/25c combinations. A pick fills both stamp counts and
// clears the custom amount, so the total reads exactly the chip.
const VOUCHER_PRESETS = [
  { cents: 25, parts: ['25'] },
  { cents: 40, parts: ['15', '25'] },
  { cents: 50, parts: ['25', '25'] },
  { cents: 55, parts: ['15', '15', '25'] },
  { cents: 65, parts: ['15', '25', '25'] },
  { cents: 75, parts: ['25', '25', '25'] },
];
function voucherPresetCounts(preset) {
  const out = { custom: 0 };
  for (const d of VOUCHER_DENOMS) out[d.key] = preset.parts.filter(k => k === d.key).length;
  return out;
}
function voucherCounts() {
  const raw = state.settings.tescoVoucherCounts && typeof state.settings.tescoVoucherCounts === 'object'
    ? state.settings.tescoVoucherCounts : {};
  const out = {};
  for (const d of VOUCHER_DENOMS) {
    const n = Number(raw[d.key]);
    out[d.key] = Number.isInteger(n) && n >= 0 ? n : 0;
  }
  const custom = Number(raw.custom);
  out.custom = Number.isFinite(custom) && custom > 0 ? roundMoney(Math.min(custom, MAX_ENTRY_AMOUNT)) : 0;
  return out;
}
function voucherTotalFromCounts(counts) {
  let total = 0;
  for (const d of VOUCHER_DENOMS) total += (Number(counts && counts[d.key]) || 0) * (d.cents / 100);
  total += Number(counts && counts.custom) || 0;
  return roundMoney(total);
}

// ---------- recurring transactions ----------
function utcDateKey(year, monthIndex, day) {
  return `${year}-${String(monthIndex + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}
function daysInMonthParts(year, monthIndex) {
  return new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
}
/** Days a day-anchored cadence steps. Anything not in here is month-anchored
 *  (monthly/yearly) and lands on a day of a month instead. */
const FREQUENCY_STEPS = { daily: 1, weekly: 7, fortnightly: 14 };

function advanceRecurringDate(current, freq, dayOfMonth) {
  const [year, month, day] = current.split('-').map(Number);
  const step = FREQUENCY_STEPS[freq];
  if (step) {
    const d = new Date(Date.UTC(year, month - 1, day + step));
    return utcDateKey(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  }
  if (freq === 'yearly') {
    // The same date a year on, clamped to the month it lands in: a 29 February
    // schedule has to reach 28 February rather than skip a year.
    const targetYear = year + 1;
    const monthIndex = month - 1;
    return utcDateKey(targetYear, monthIndex, Math.min(Number(dayOfMonth) || day, daysInMonthParts(targetYear, monthIndex)));
  }
  if (freq === 'monthly') {
    // `month` from the ISO split is 1-based (8 = August). Advance by one
    // month, then convert back to utcDateKey's 0-based index. The old code
    // passed the 1-based value straight through, so every monthly advance
    // skipped a month (Aug → Oct instead of Sep).
    const rawMonth = month + 1;
    const nextYear = year + Math.floor(rawMonth / 12);
    const normalized1Based = rawMonth % 12 || 12;
    const monthIndex = normalized1Based - 1;
    return utcDateKey(nextYear, monthIndex, Math.min(Number(dayOfMonth) || day, daysInMonthParts(nextYear, monthIndex)));
  }
  return current;
}

/** Human form of a schedule: the day-anchored cadences are just the cadence,
 *  the month-anchored ones carry the day they land on ("Monthly · 1st"). */
function frequencyLabel(freq, dayOfMonth) {
  if (freq === 'monthly' || freq === 'yearly') {
    const day = Number(dayOfMonth) || 1;
    return `${freq === 'monthly' ? 'Monthly' : 'Yearly'}, ${day}${ordinal(day)}`;
  }
  return { daily: 'Daily', weekly: 'Weekly', fortnightly: 'Fortnightly' }[freq] || 'Weekly';
}

/** How far a `while (nextDate <= …)` walk may go before it gives up. A daily
 *  schedule paid six months late needs ~180 steps; a monthly one needs one. An
 *  unbounded guard is how a stalled schedule turns into a hung tab. */
const advanceBudget = (freq) => (freq === 'daily' ? 400 : 48);

function computeInitialNextDate(freq, dayOfMonth) {
  const now = new Date();
  // Due today counts as due: compare dates with the start of today in local
  // time, not with the current clock time. The old `<= now` pushed a schedule
  // set on its own due day to the next period, so it never showed as due.
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const requestedDay = Math.min(31, Math.max(1, Number(dayOfMonth) || 1));
  const step = FREQUENCY_STEPS[freq];
  if (step) {
    // Day-anchored: walk the cadence forward from this month's requested day
    // until it stands on or after today.
    let candidate = new Date(now.getFullYear(), now.getMonth(), Math.min(requestedDay, daysInMonthParts(now.getFullYear(), now.getMonth())));
    candidate.setHours(0, 0, 0, 0);
    while (candidate < startOfToday) candidate.setDate(candidate.getDate() + step);
    return localDateKey(candidate);
  }
  // Month-anchored: this month's day (monthly), or the same date next year
  // (yearly)  either way the next one on or after today.
  const spanMonths = freq === 'yearly' ? 12 : 1;
  let year = now.getFullYear(), month = now.getMonth();
  let day = Math.min(requestedDay, daysInMonthParts(year, month));
  if (new Date(year, month, day) < startOfToday) {
    month += spanMonths;
    year += Math.floor(month / 12);
    month %= 12;
    day = Math.min(requestedDay, daysInMonthParts(year, month));
  }
  return utcDateKey(year, month, day);
}

/**
 * A charge worth putting on the schedule, found in the ledger itself.
 *
 * Three occurrences of the same description at the same amount, spread at
 * least five days apart and regular enough to read as a cadence rather than a
 * coincidence  two gaps have to agree within a few days of each other, or
 * "rent + a one-off + rent" would look monthly. A rule that already covers the
 * description and amount silences it (whatever account it was written for),
 * and so does the reader's own "Not now".
 *
 * Returns `{ key, entry, count, frequency, dayOfMonth }`  the entry is the
 * most recent one, which is what carries the description, amount, account and
 * category the new rule copies.
 */
function recurringSuggestion() {
  const pair = (details, amount) => `${String(details || '').trim().toLowerCase()}|${Math.round((Number(amount) || 0) * 100)}`;
  const rules = Array.isArray(state.settings.recurring) ? state.settings.recurring : [];
  const taken = new Set(rules.map(r => pair(r.details, r.amount)));
  const groups = new Map();
  for (const e of state.entries) {
    if (!e || (e.type !== 'expense' && e.type !== 'credit')) continue;
    const key = pair(e.details, e.amount);
    if (key === '|' || taken.has(key)) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(e);
  }
  const candidates = [];
  for (const [key, list] of groups) {
    if (list.length < 3) continue;
    const dates = list.map(e => e.date).sort();
    const gaps = [];
    for (let i = 1; i < dates.length; i++) {
      gaps.push(Math.round((Date.parse(`${dates[i]}T00:00:00Z`) - Date.parse(`${dates[i - 1]}T00:00:00Z`)) / 86400000));
    }
    if (gaps.some(g => g < 5)) continue;              // a habit, not a bill
    const sorted = [...gaps].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];
    if (Math.max(...gaps) - Math.min(...gaps) > Math.max(3, Math.round(median * 0.5))) continue;
    // Which cadence the gaps describe. Anything that is neither a supported
    // cadence nor within a month of one is left alone rather than filed under
    // the nearest fit: a quarterly bill suggested as yearly would be wrong by
    // nine months, and wrong schedules are worse than no suggestion.
    let frequency;
    if (median <= 45) frequency = median <= 10 ? 'weekly' : median <= 20 ? 'fortnightly' : 'monthly';
    else if (median >= 330 && median <= 400) frequency = 'yearly';
    else continue;
    const last = list.reduce((a, b) => (a.date > b.date ? a : b));
    candidates.push({ key, entry: last, count: list.length, frequency, median, dayOfMonth: Number(last.date.slice(8, 10)) });
  }
  if (!candidates.length) return null;
  candidates.sort((a, b) => b.count - a.count || (b.entry.date > a.entry.date ? 1 : -1));
  return candidates[0];
}

/** The suggestion as a card, or null: silent when there is no pattern, when
 *  one is already scheduled, and once the reader has said "Not now". */
function recurringSuggestionCard() {
  const s = recurringSuggestion();
  if (!s) return null;
  const dismissedKey = `rec-suggest:${s.key}`;
  if (alertDismissed(dismissedKey)) return null;
  const cadence = {
    daily: 'every day',
    weekly: 'every week',
    fortnightly: 'every two weeks',
    monthly: `every month on the ${ordinal(s.dayOfMonth)}`,
    yearly: 'every year',
  }[s.frequency] || `every month on the ${ordinal(s.dayOfMonth)}`;
  const add = () => {
    const rec = {
      id: 'rec_' + uid(),
      type: s.entry.type,
      details: s.entry.details,
      amount: s.entry.amount,
      method: s.entry.method,
      category: s.entry.category,
      frequency: s.frequency,
      dayOfMonth: s.dayOfMonth,
      nextDate: computeInitialNextDate(s.frequency, s.dayOfMonth),
      note: '',
    };
    if (!state.settings.recurring) state.settings.recurring = [];
    state.settings.recurring.push(rec);
    trackAction(() => {
      state.settings.recurring = state.settings.recurring.filter(r => r.id !== rec.id);
      persist();
    }, `Added recurring \u201c${rec.details}\u201d`);
    persist();
    setAlertDismissed(dismissedKey, true);
    toast(`Recurring \u201c${rec.details}\u201d added \u2014 next: ${friendlyDate(rec.nextDate)}.`);
    render();
  };
  return $('div', { class: 'card' },
    $('div', { class: 'card-title-sm', style: 'margin-bottom:10px;' }, 'Looks like a pattern'),
    $('div', { style: 'font-size:var(--text-sm);line-height:1.5;' },
      $('span', { style: 'font-weight:600;' }, s.entry.details || 'That charge'),
      `, ${fmt(s.entry.amount)}, ${methodShort(s.entry.method)}. ${s.count} entries, about ${cadence}.`,
    ),
    $('div', { style: 'display:flex;gap:var(--space-2);justify-content:flex-end;margin-top:14px;flex-wrap:wrap;' },
      $('button', { type: 'button', class: 'btn btn-ghost', onClick: () => { setAlertDismissed(dismissedKey, true); render(); } }, 'Not now'),
      $('button', { type: 'button', class: 'btn btn-primary', onClick: add }, 'Add to recurring'),
    ),
  );
}

function paidRecurring(rec) {
  // The Paid button commits the pending occurrence. Same code path as the
  // upcoming-strip "Add now" button, just without a custom date. A rapid
  // second tap (double click) must not pay the next occurrence: remember the
  // last tap per item and ignore repeats inside the double-click window.
  if (!rec) return false;
  const last = paidRecurring._lastTap || (paidRecurring._lastTap = new Map());
  const now = Date.now();
  if (now - (last.get(rec.id) || 0) < 600) return false;
  last.set(rec.id, now);
  return payRecurringOn(rec, rec.nextDate);
}

/** Log an entry for a recurring item on a specific date, advancing nextDate
 *  only when that occurrence was the pending one. Undo removes the entry and
 *  restores nextDate. */
function payRecurringOn(rec, dateStr) {
  if (!rec || !dateStr) return false;
  // Replay check: an occurrence at or before the pending date that has already
  // been advanced past was paid (or skipped) and must not be logged twice.
  if (dateStr < rec.nextDate) return false;
  const occurrenceKey = r => [r.type, String(r.details || '').trim().toLowerCase(), Math.round(Number(r.amount) * 100), r.method, r.category || 'misc'].join('|');
  if (state.entries.some(e => e.date === dateStr && occurrenceKey(e) === occurrenceKey(rec))) return false;
  const entry = {
    id: uid(), createdAt: nowIso(), date: dateStr, type: rec.type,
    category: rec.category || 'misc', details: rec.details,
    amount: rec.amount, method: rec.method, note: rec.note || '',
  };
  const oldDate = rec.nextDate;
  state.entries.push(entry);
  state.entries.sort((a, b) => a.date.localeCompare(b.date));
  // Advance the schedule past the paid date so the same logical charge can
  // never be paid twice - whether this is the pending occurrence or an early
  // pre-pay from the upcoming strip. ISO dates compare correctly as strings.
  let guard = 0;
  while (rec.nextDate <= dateStr && guard++ < advanceBudget(rec.frequency)) {
    rec.nextDate = advanceRecurringDate(rec.nextDate, rec.frequency, rec.dayOfMonth);
  }
  if (entry.method === 'Cash') cashAutoFollow(cashDeltaOf(entry));
  persist();
  trackAction(() => {
    state.entries = state.entries.filter(e => e.id !== entry.id);
    tombstoneIds([entry.id]);
    rec.nextDate = oldDate;
    persist();
  }, `Paid ${rec.details}`, [entry]);
  toast(`Paid: ${rec.details} - ${fmt(rec.amount)}`);
  render();
  return true;
}

/** Remove a recurring bill, keeping the undo step the row's × used to run. */
function removeRecurring(rec) {
  const removed = state.settings.recurring.filter(x => x.id === rec.id);
  state.settings.recurring = state.settings.recurring.filter(x => x.id !== rec.id);
  trackAction(() => {
    state.settings.recurring.push(...removed);
    persist();
  }, `Removed recurring "${rec.details}"`);
  persist();
  toast(`Removed recurring "${rec.details}".`);
  render();
}

/** The per-row " : " that opens Edit / Skip once / Remove. */
function recurringMenuButton(rec) {
  const btn = $('button', {
    type: 'button',
    class: 'im-trigger rec-menu-btn',
    'aria-label': `Actions for ${rec.details}`,
    onClick: (ev) => ev.stopPropagation(),
  }, ':');
  if (!window.InlineMenu) return btn;
  InlineMenu.attach(btn, {
    label: `Actions for ${rec.details}`,
    items: [
      { id: 'edit', label: 'Edit', onSelect: () => openNewRecurring(rec) },
      { id: 'skip', label: 'Skip this month', onSelect: () => skipRecurring(rec) },
      // No second-press arm here: removal is one tap of the Undo button away,
      // and a menu that asks twice for something reversible reads as a nag.
      { id: 'remove', label: 'Remove', destructive: true, twoStep: false, onSelect: () => removeRecurring(rec) },
    ],
  });
  return btn;
}

/** Skip the next occurrence without logging an entry; undo restores the date. */
function skipRecurring(rec, dateStr = rec.nextDate) {
  if (!rec || !dateStr) return false;
  if (dateStr < rec.nextDate) return false;
  const last = skipRecurring._lastTap || (skipRecurring._lastTap = new Map());
  const now = Date.now();
  if (now - (last.get(rec.id) || 0) < 600) return false;
  last.set(rec.id, now);
  const oldDate = rec.nextDate;
  let guard = 0;
  while (rec.nextDate <= dateStr && guard++ < advanceBudget(rec.frequency)) {
    rec.nextDate = advanceRecurringDate(rec.nextDate, rec.frequency, rec.dayOfMonth);
  }
  persist();
  trackAction(() => { rec.nextDate = oldDate; persist(); }, `Skipped ${rec.details}`);
  toast(`Skipped: ${rec.details} - next ${friendlyDate(rec.nextDate)}`);
  render();
  return true;
}

/** Next occurrences of a recurring item within a horizon (default 30 days),
 *  earliest first. `limit` is how many the CALLER needs: the upcoming strip
 *  reads six, while a projection over the horizon has to count every one of
 *  them  a daily bill capped at six would project a fifth of itself. */
function upcomingOccurrences(rec, horizonDays = 30, limit = 6) {
  const out = [];
  let date = rec.nextDate;
  // The slowest cadence is daily at a step a day, so horizon + 1 walks always
  // reach past the horizon; anything beyond that means the schedule cannot
  // advance (an unknown frequency, a date that does not move) and would spin.
  let guard = 0;
  const budget = horizonDays + 2;
  while (guard++ <= budget) {
    const d = daysUntil(date);
    if (d > horizonDays) break;
    if (d >= 0) out.push(date);
    if (out.length >= limit) break;
    date = advanceRecurringDate(date, rec.frequency, rec.dayOfMonth);
  }
  return out.slice(0, limit);
}

/**
 * What this account looks like in `horizonDays` if every scheduled item on it
 * lands  the recurring list is per method, so a forward projection is per
 * account, and "already committed against this card" is the number that makes
 * a balance readable. Income counts as well as bills (a payday is a projection
 * exactly as much as a bill is), ordinary spending does not: a run-rate is
 * already said elsewhere on screen, and a forward figure that pretended the
 * shopping stops would be worse than no figure at all.
 *
 * Returns null when nothing is scheduled on the account  absence is the
 * answer, not €0.00.
 */
function accountProjection(methodId, horizonDays = 30) {
  const list = (state.settings.recurring || []).filter(r => r && r.method === methodId);
  if (!list.length) return null;
  let net = 0, count = 0;
  for (const r of list) {
    const dates = upcomingOccurrences(r, horizonDays, Infinity);
    if (!dates.length) continue;
    const each = Number(r.amount) * (r.type === 'credit' ? 1 : -1);
    net += each * dates.length;
    count += dates.length;
  }
  if (!count) return null;
  return { amount: roundMoney(net), count, horizonDays };
}

/** The projection as one line of meta text, or '' when there is none. It
 *  names where the account ENDS UP rather than only the change: the row
 *  already prints today's balance to its right, so the pair reads as now →
 *  then. The base is the balance AT THE HORIZON, not at today  an entry
 *  already recorded for a future day (a pre-pay, a payday logged early) is a
 *  fact about that horizon and would otherwise be missing from it  plus every
 *  scheduled item that has not been paid off the schedule yet. Kept short
 *  deliberately: the meta line is 10px nowrap on desktop. */
function accountProjectionText(methodId, horizonDays = 30) {
  const p = accountProjection(methodId, horizonDays);
  if (!p) return '';
  const at = balanceAt(methodId, offsetDateKey(today(), horizonDays));
  const after = roundMoney(at + p.amount);
  return `projected ${fmt(after)} in ${p.horizonDays}d, ${p.count} due`;
}

// ---------- Tesco pay helpers ----------
// The figure the tracker repeated before it could read Tesco Pay: the last Tesco
// pay entry's amount, used only for a Thursday the tab has no recorded week for.
// It finds them by their own label, not by method: the method is where the money
// landed (`TESCO_PAY_METHOD`, the bank), and a ledger that already holds lines
// written when it was the card must keep counting as the fallback, or the amount
// would silently drop to zero for everyone who filled a Thursday before the fix.
/**
 * The dashboard's Tesco card, on demand: re-derive the month and put the tab's
 * recorded pay into the ledger in the same tap.
 *
 * The card itself is computed from `state` on every render, so what a refresh
 * adds is the second half  the Balances lines  plus a repaint that does not
 * depend on a navigation happening in between (the tab's payslip fields settle
 * on a timer, so the last edit is not always followed by a render of its own).
 * Recording is recordTescoPayToLedger, the same call a Tesco commit makes: the
 * two cannot disagree about when a week becomes money, its window and its rules
 * are unchanged, and its undo is one named step. Nothing here writes anything
 * for a week with no recorded figure  that is an estimate, and an estimate in
 * the ledger is a number the user never watches arrive.
 */
function refreshTescoPay() {
  const ledger = recordTescoPayToLedger();
  if (ledger) {
    trackAction(ledger.undo, 'Tesco pay to Balances');
    toast(`${ledger.note} Refreshed from Tesco Pay.`, ledger.undo, 'Undo');
  } else {
    toast('Tesco Pay is in step - no recorded pay is missing from Balances.');
  }
  render();
}

function lastTescoPayAmount() {
  const lastTesco = [...state.entries].reverse().find(e => e.type === 'credit' && e.details === 'Tesco pay' && !isBalanceAdjustmentEntry(e));
  return lastTesco ? lastTesco.amount : 0;
}

/** Tesco Pay's own received figure for every pay date it has one for, keyed by
 *  the Thursday the money lands  `payDateOf` of a week's Sunday, which is the
 *  date the ledger's entry carries, so a Thursday's entry and the tab's Received
 *  for that week are one figure rather than two opinions about one payment.
 *  A week with nothing recorded is absent on purpose: `receivedByPayDate` will
 *  not hand the ledger an estimate to write down as income. */
function tescoReceivedByDate() {
  const t = state.tesco || {};
  const rates = tescoRatesFor(state.settings);
  return receivedByPayDate(t.shifts || [], t.payslips || [], rates, today());
}

/** What a ledger reconciliation did, in words, for the toast that announces it.
 *  One line for the common case (a recording, so money arrived) and a count when
 *  a first run catches up several weeks at once. */
function tescoPayNote(created, updated) {
  const parts = [];
  if (created.length === 1) parts.push(`added ${fmt(created[0].amount)}`);
  else if (created.length) parts.push(`added ${created.length} weeks`);
  if (updated.length === 1) parts.push(`updated ${fmt(updated[0].amount)}`);
  else if (updated.length) parts.push(`updated ${updated.length} lines`);
  const words = parts.join(' and ');
  return `${words.charAt(0).toUpperCase()}${words.slice(1)} to Balances.`;
}

/** The ledger's side of a Tesco recording, so the money reaches Balances without
 *  anyone pressing Fill. The rules  create only where the ledger is silent,
 *  follow the recorded figure while the line is still the one this app wrote,
 *  and never bring a deleted line back  live in tesco-pay.js's
 *  `tescoPayLedgerWrites`. What is here is the write itself: one entry per
 *  pay date, `Tesco pay` on
 *  `TESCO_PAY_METHOD` (the bank the payslip pays into  see the constant's own
 *  note in tesco-pay.js for why it is not the Tesco card) and category misc,
 *  exactly the shape Fill has always written, plus the settings
 *  record of what was written (settings.tescoPayLedger, validated in storage.js
 *  and merged per date in sync-merge.js).
 *
 *  Answers `{ undo, note }` for the caller to fold into its own action  a Tesco
 *  commit makes it ONE undo step, and a payslip typed into the card makes it its
 *  own  or null when the recording told the ledger nothing new. Nothing here
 *  calls trackAction: the caller owns that, and two actions must not be stacked. */
function recordTescoPayToLedger() {
  const t = state.tesco || {};
  const rates = tescoRatesFor(state.settings);
  const recorded = receivedByPayDate(t.shifts || [], t.payslips || [], rates, today());
  const marks = state.settings.tescoPayLedger || {};
  // The window a CREATE may fall in - this month, up to today - which is the set
  // of Thursdays the tracker card below lists and offers to fill. Older pay dates
  // are history the user manages with Fill, and an unbounded catch-up here is
  // what turned a hand-managed balance into a year of back pay in one recording.
  // Only INCOME entries can already have paid a date: a card load or a balance
  // correction is a credit with an adjustment description, and passing it here
  // used to hold the week's Tesco line back forever (app.js's isIncomeEntry is
  // the one definition of "income").
  const plan = tescoPayLedgerWrites(recorded, state.entries.filter(isIncomeEntry), marks, tescoPayWriteWindow(today()));
  if (!plan.create.length && !plan.update.length) return null;
  const wasMarks = { ...marks };
  const wasAmounts = [];
  const nextMarks = { ...marks };
  const created = [];
  for (const write of plan.create) {
    const entry = {
      id: uid(), createdAt: nowIso(), date: write.date, type: 'credit',
      category: 'misc', details: 'Tesco pay', amount: write.amount, method: TESCO_PAY_METHOD, note: '',
    };
    state.entries.push(entry);
    created.push(entry);
    nextMarks[write.date] = { id: entry.id, amount: write.amount };
  }
  const updated = [];
  for (const write of plan.update) {
    const entry = state.entries.find(e => e.id === write.id);
    if (!entry) continue;
    wasAmounts.push([entry.id, entry.amount]);
    entry.amount = write.amount;
    updated.push(entry);
    nextMarks[write.date] = { id: write.id, amount: write.amount };
  }
  state.settings.tescoPayLedger = nextMarks;
  state.entries.sort((a, b) => a.date.localeCompare(b.date));
  persist();
  const undo = () => {
    const gone = new Set(created.map(e => e.id));
    state.entries = state.entries.filter(e => !gone.has(e.id));
    for (const [id, amount] of wasAmounts) {
      const entry = state.entries.find(e => e.id === id);
      if (entry) entry.amount = amount;
    }
    // The record goes back with the line it describes, or undoing and recording
    // again would look like a deletion and write nothing.
    state.settings.tescoPayLedger = wasMarks;
    tombstoneIds([...gone]);
    persist();
  };
  return { undo, note: tescoPayNote(created, updated) };
}

/** The lines THIS app wrote that are still in the ledger: the ids its own record
 *  (settings.tescoPayLedger) holds. The record is what makes the repair exact -
 *  it names the lines rather than hunting for entries that look like the
 *  recorder's work, so a line the user filled by hand is never mistaken for one. */
function appWrittenTescoLines() {
  const marks = state.settings.tescoPayLedger || {};
  // `by: 'fill'` marks are the USER's own lines (withTescoFillMark). This list
  // is what the repair removes and what the menu row counts, and both promise
  // "not by you"  so a fill the user made has to stay out of it even though it
  // is in the very same record.
  const ids = new Set(Object.values(marks)
    .filter(m => m && m.by !== 'fill')
    .map(m => m.id)
    .filter(Boolean));
  return state.entries.filter(e => ids.has(e.id));
}

/** Take back every line the automatic recorder wrote, in one undoable step.
 *  The marks are KEPT and only the entries go, which is the whole of the
 *  repair: a mark whose line is missing reads as "the user deleted this", so not
 *  one of them can be written again at the next recording. Deleting the marks as
 *  well would hand the whole catch-up straight back. */
function removeAppWrittenTescoLines() {
  const removed = appWrittenTescoLines();
  if (!removed.length) { toast('No Tesco pay lines written by this app are left.'); return; }
  const ids = new Set(removed.map(e => e.id));
  state.entries = state.entries.filter(e => !ids.has(e.id));
  tombstoneIds([...ids]);
  persist();
  const undo = () => {
    state.entries.push(...removed);
    state.entries.sort((a, b) => a.date.localeCompare(b.date));
    untombstoneIds(removed.map(e => e.id));
    persist();
  };
  trackAction(undo, `Remove ${removed.length} automatic Tesco pay line${removed.length > 1 ? 's' : ''}`, removed);
  render();
  const total = r2(removed.reduce((sum, e) => sum + e.amount, 0));
  toast(`Removed ${removed.length} automatic Tesco pay line${removed.length > 1 ? 's' : ''} - ${fmt(total)}. Your own fills are untouched.`, undo, 'Undo');
}

/** What a manual Fill leaves in the record of "who wrote this pay date":
 *  `by: 'fill'`, which tescoPayLedgerWrites reads as *the user's own line* 
 *  it will neither create over that date nor move the figure typed into it.
 *
 *  The mark is what makes deleting one's OWN fill stick. Without it the date
 *  looks simply unfilled, and inside the write window the next Tesco commit
 *  would put the money straight back: the recorder could tell "the line I wrote
 *  was deleted" (its own mark) from "there was never a line" only for its own
 *  lines, so a fill the user removed in History came back on the next shift
 *  they added. Only the recorder writes marks, which is why the tag needs to
 *  exist at all  the repair action counts recorder lines and must never touch
 *  the user's.
 *
 *  Returns a NEW record; `marks` is the baseline to build from, which is
 *  exactly what the caller's undo puts back. */
function withTescoFillMark(marks, dateStr, id, amount) {
  return { ...(marks || {}), [dateStr]: { id, amount, by: 'fill' } };
}

function fillThursday(dateStr) {
  if (dateStr && state.settings.tescoPayLedger && state.settings.tescoPayLedger[dateStr]) {
    toast(`Tesco pay for ${friendlyDate(dateStr)} is already filled.`);
    return;
  }
  // Tesco Pay's figure for the week paid on this Thursday beats repeating the
  // last one  that is the whole point of the tracker: the entry records what
  // landed, and the tab already knows it.
  const fromTesco = tescoReceivedByDate()[dateStr];
  const amt = fromTesco ? fromTesco.amount : lastTescoPayAmount();
  if (amt > 0) {
    const eid = uid();
    const tescoEntry = { id: eid, createdAt: nowIso(), date: dateStr, type: 'credit', category: 'misc', details: 'Tesco pay', amount: amt, method: TESCO_PAY_METHOD, note: '' };
    const wasMarks = { ...(state.settings.tescoPayLedger || {}) };
    state.entries.push(tescoEntry);
    state.settings.tescoPayLedger = withTescoFillMark(wasMarks, dateStr, eid, amt);
    state.entries.sort((a, b) => a.date.localeCompare(b.date));
    persist();
    trackAction(() => {
      state.entries = state.entries.filter(e => e.id !== eid);
      tombstoneIds([eid]);
      state.settings.tescoPayLedger = wasMarks;
      persist();
    }, `Tesco ${friendlyDate(dateStr)}`, [tescoEntry]);
    toast(`Filled Tesco pay for ${friendlyDate(dateStr)} - ${fmt(amt)}`);
    render();
  } else {
    openTescoFillModal(dateStr, []);
  }
}

function autoFillAll(unpaidThursdays) {
  const fromTesco = tescoReceivedByDate();
  const fallbackAmt = lastTescoPayAmount();
  const amountFor = d => (fromTesco[d] ? fromTesco[d].amount : fallbackAmt);
  const marks = state.settings.tescoPayLedger || {};
  // Replay check: a second tap with the stale list from before the first fill
  // must not write the Thursdays that are already marked as filled.
  const pending = (unpaidThursdays || []).filter(d => d && !marks[d]);
  // Per Thursday, not one figure for all of them: Tesco Pay knows some of these
  // weeks and not others, and the ones it knows are filled with what that week
  // actually brought rather than with whatever the last entry happened to be.
  const fillable = pending.filter(d => amountFor(d) > 0);
  const unknown = pending.filter(d => !(amountFor(d) > 0));
  if (!fillable.length) {
    if (!pending.length) { toast('All Thursdays are already filled.'); return; }
    // Nothing to read and no previous figure to repeat: ask, as before.
    openTescoFillModal(null, unknown);
    return;
  }
  const created = [];
  const wasMarks = { ...(state.settings.tescoPayLedger || {}) };
  let nextMarks = wasMarks;
  const createdEntries = fillable.map(d => {
    const entry = { id: uid(), createdAt: nowIso(), date: d, type: 'credit', category: 'misc', details: 'Tesco pay', amount: amountFor(d), method: TESCO_PAY_METHOD, note: '' };
    created.push(entry.id);
    nextMarks = withTescoFillMark(nextMarks, d, entry.id, entry.amount);
    state.entries.push(entry);
    return entry;
  });
  state.settings.tescoPayLedger = nextMarks;
  state.entries.sort((a, b) => a.date.localeCompare(b.date));
  persist();
  trackAction(() => {
    state.entries = state.entries.filter(e => !created.includes(e.id));
    tombstoneIds(created);
    state.settings.tescoPayLedger = wasMarks;
    persist();
  }, `Auto-fill ${fillable.length} Tesco pay Thursdays`, createdEntries);
  const total = fillable.reduce((sum, d) => sum + amountFor(d), 0);
  toast(`Auto-filled ${fillable.length} Tesco pay Thursdays - ${fmt(total)}${unknown.length ? ` (${unknown.length} left to fill)` : ''}`);
  render();
}

function openTescoFillModal(prefillDate, unpaidThursdays) {
  const data = { amount: '', date: prefillDate };
  const bg = modalBackdrop(() => close);
  const modal = $('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Set Tesco Pay amount', tabindex: '-1', style: 'max-width:360px;' });
  bg.appendChild(modal);
  document.body.appendChild(bg);
  const close = () => { document.removeEventListener('keydown', onEsc, true); bg.remove(); };
  const onEsc = (ev) => { if (ev.key === 'Escape') { if (!isTopModal(bg)) return; ev.preventDefault(); close(); } };
  document.addEventListener('keydown', onEsc, true);

  const amtInput = $('input', { type: 'text', inputmode: 'decimal', placeholder: '0.00', 'aria-label': 'Amount', autocomplete: 'off', onInput: (e) => data.amount = e.target.value });

  modal.appendChild($('div', { style: 'display:flex;justify-content:space-between;align-items:center;margin-bottom:var(--space-4);' },
    $('h2', { style: 'font-family:"Space Grotesk","Space Grotesk Fallback","Space Grotesk Fallback Roboto","Space Grotesk Fallback DejaVu",sans-serif;font-weight:400;font-size:var(--text-xl);' }, 'Tesco Pay amount'),
    $('button', { type: 'button', class: 'btn-link', onClick: close, 'aria-label': 'Close' }, 'Close'),
  ));
  modal.appendChild($('div', { style: 'margin-bottom:var(--space-5);' },
    $('label', { class: 'eyebrow', style: 'display:block;margin-bottom:var(--space-1);' }, 'Amount per Thursday'),
    amtInput,
  ));
  modal.appendChild($('div', { style: 'display:flex;gap:var(--space-2);justify-content:flex-end;' },
    $('button', { type: 'button', class: 'btn btn-ghost', onClick: close }, 'Cancel'),
    $('button', { type: 'button', class: 'btn btn-primary', onClick: () => {
      const amt = parseAmount(data.amount);
      if (!Number.isFinite(amt) || amt <= 0) { toast('Enter a valid amount.'); return; }
      // The same ceiling every other writer enforces: above it validateEntry
      // drops the line on the next load, so the fill would vanish without a word.
      if (amt > MAX_ENTRY_AMOUNT) { toast(`That is above the ${entryCapText()} limit for one entry.`); return; }
      const marksNow = state.settings.tescoPayLedger || {};
      const pending = data.date ? (marksNow[data.date] ? [] : [data.date]) : (unpaidThursdays || []).filter(d => d && !marksNow[d]);
      if (!pending.length) { toast('Those Thursdays are already filled.'); close(); return; }
      const created = [];
      const createdEntries = [];
      const wasMarks = { ...(state.settings.tescoPayLedger || {}) };
      let nextMarks = wasMarks;
      if (data.date) {
        const entry = { id: uid(), createdAt: nowIso(), date: data.date, type: 'credit', category: 'misc', details: 'Tesco pay', amount: amt, method: TESCO_PAY_METHOD, note: '' };
        created.push(entry.id);
        createdEntries.push(entry);
        nextMarks = withTescoFillMark(nextMarks, data.date, entry.id, entry.amount);
        state.entries.push(entry);
        state.settings.tescoPayLedger = nextMarks;
        state.entries.sort((a, b) => a.date.localeCompare(b.date));
        persist();
        trackAction(() => {
          state.entries = state.entries.filter(e => !created.includes(e.id));
          tombstoneIds(created);
          state.settings.tescoPayLedger = wasMarks;
          persist();
        }, `Filled Tesco pay ${friendlyDate(data.date)}`, createdEntries);
        toast(`Filled Tesco pay for ${friendlyDate(data.date)} - ${fmt(amt)}`);
      } else {
        for (const d of pending) {
          const entry = { id: uid(), createdAt: nowIso(), date: d, type: 'credit', category: 'misc', details: 'Tesco pay', amount: amt, method: TESCO_PAY_METHOD, note: '' };
          created.push(entry.id);
          createdEntries.push(entry);
          nextMarks = withTescoFillMark(nextMarks, d, entry.id, entry.amount);
          state.entries.push(entry);
        }
        state.settings.tescoPayLedger = nextMarks;
        state.entries.sort((a, b) => a.date.localeCompare(b.date));
        persist();
        trackAction(() => {
          state.entries = state.entries.filter(e => !created.includes(e.id));
          tombstoneIds(created);
          state.settings.tescoPayLedger = wasMarks;
          persist();
        }, `Auto-fill ${pending.length} Tesco pay Thursdays`, createdEntries);
        toast(`Auto-filled ${pending.length} Tesco pay Thursdays - ${fmt(amt)} each`);
      }
      close();
      render();
    } }, data.date ? 'Fill' : `Fill ${(unpaidThursdays || []).length} Thursdays`),
  ));
  queueMicrotask(() => amtInput.focus());
}

// ---------- undo system ----------
// A STACK of undo slots: the live closures for the last UNDO_STACK_MAX
// actions, newest first, and the journal in storage.js is their reload-safe
// serialisation  same order, same cap, one record per serialisable action.
// The toast captures the slot at creation time so a later action can't re-wire
// an earlier Undo button; the persistent undo button always reverts the latest.
let _undoStack = [];
function trackAction(undoFn, label, journalEntries) {
  const hasEntries = Array.isArray(journalEntries) && journalEntries.length;
  const serialisable = !!hasEntries;
  _undoStack.unshift({ undo: undoFn, label, serialisable });
  if (_undoStack.length > UNDO_STACK_MAX) _undoStack.length = UNDO_STACK_MAX;
  if (serialisable) {
    saveUndoJournal({
      label,
      at: nowIso(),
      entries: journalEntries.map(e => ({ ...e })),
      checkpoints: [],
    });
  }
  // An action that cannot be serialised no longer WIPES the reload-safe record
  // of the action before it: every journal record restores itself, so the
  // older record is still true after a reload even though this one is not.
}

// Entries from a journal that are still missing from live state.
function missingJournalData(journal) {
  const entries = Array.isArray(journal.entries) ? journal.entries : [];
  return {
    entries: entries.filter(j => j && !state.entries.some(e => e.id === j.id)),
    // The journal carries no checkpoints any more (reconciliation is gone and
    // trackAction writes an empty list), but every reader still asks whether
    // any are missing - and an absent key made `missing.checkpoints.length`
    // throw, so a reload with an undo on offer drew the crash boundary instead
    // of the app. Answer the question with the empty list it actually has.
    checkpoints: [],
  };
}

// Restore the entries captured in a reload-safe journal. Shared by
// the boot offer and the persistent undo button. Returns true if anything was
// actually re-added (false when the data already exists again).
function restoreUndoJournal(journal) {
  const missing = missingJournalData(journal);
  if (missing.entries.length) {
    state.entries.push(...missing.entries);
    state.entries.sort((a, b) => a.date.localeCompare(b.date));
    untombstoneIds(missing.entries.map(e => e.id));
  }
  if (missing.entries.length) persist();
  return !!missing.entries.length;
}

// The most recent undoable action: the live in-memory stack first, then the
// reload-safe journal (so undo still works after a reload). A journal record
// whose data is already back in the document is SPENT  dropped, and the next
// one offered  rather than ending the search, or one stale record would hide
// every action behind it.
function lastUndoDescriptor() {
  if (_undoStack.length) return _undoStack[0];
  for (;;) {
    const journal = loadUndoJournal();
    if (!journal || !(journal.entries?.length || journal.checkpoints?.length)) return null;
    const missing = missingJournalData(journal);
    if (!missing.entries.length && !missing.checkpoints.length) { popUndoJournal(); continue; }
    return {
      label: journal.label || 'that change',
      serialisable: true,
      fromJournal: true,
      journal,
      undo: () => { restoreUndoJournal(journal); },
    };
  }
}

/** Undo one slot and retire it: out of the live stack when it is still the
 *  head, and its journal record spent with it. The head check matters  a
 *  toast's Undo can outlive the action it captured, and popping then would
 *  spend the record of a NEWER action that nothing has undone. */
function undoAction(action) {
  if (!action) return;
  action.undo();
  const wasHead = _undoStack[0] === action;
  // Drop the slot wherever it sits so an undone task never re-appears in the
  // undo menu (previously it lingered unless it was the head of the stack).
  _undoStack = _undoStack.filter(slot => slot !== action);
  if (action.fromJournal) dropUndoJournal(action.journal);
  else if (wasHead && action.serialisable) popUndoJournal();
  toast(`Undone: ${action.label}`);
  render();
}

// Undo menu  bottom right, the last actions you can undo to, newest first,
// capped at the stack's own UNDO_STACK_MAX (five). Rebuilds on every render so
// it always reflects the live stack; an undone task drops out automatically.
// Hidden entirely when nothing is reversible.
function renderUndoMenu() {
  const stack = _undoStack.slice(0, UNDO_STACK_MAX);
  let items = stack;
  if (!items.length) {
    // Fall back to the reload-safe journal so the menu still offers undo after
    // a reload emptied the live stack.
    const journal = lastUndoDescriptor();
    items = journal ? [journal] : [];
  }
  if (!items.length) return null;
  return $('div', { class: 'undo-menu', role: 'menu', 'aria-label': 'Undo recent actions' },
    $('div', { class: 'undo-menu-title' }, 'Undo'),
    ...items.map(action => $('button', {
      type: 'button',
      class: 'undo-menu-item',
      title: `Undo: ${action.label}`,
      'aria-label': `Undo: ${action.label}`,
      onClick: () => undoAction(action),
    },
      $('span', { class: 'undo-menu-label' }, action.label),
      $('span', { class: 'undo-menu-undo' }, 'Undo'),
    )),
  );
}

/** The top bar's notification control. It lives beside the menu button so it
 *  never floats over a card, and the count is a plain numeral of what landed
 *  since the sheet was last opened. */
function notificationTrigger() {
  const unread = unreadNotificationCount();
  return $('button', {
    type: 'button',
    class: 'notif-trigger',
    title: 'Notifications',
    'aria-label': unread ? `Notifications, ${unread} new` : 'Notifications',
    'aria-haspopup': 'dialog',
    onClick: openNotifications,
  }, iconSpan('bell', 'sm'),
    unread ? $('span', { class: 'notif-trigger-count' }, String(unread)) : null);
}

/** The bottom-right stack now holds only the undo list, drawn when there is
 *  something to undo. The notifications control moved to the top bar. */
function renderCornerDock() {
  const undoMenu = renderUndoMenu();
  if (!undoMenu) return null;
  const dock = $('div', { class: 'corner-dock' });
  dock.appendChild(undoMenu);
  return dock;
}

/** Re-draw the dock and the top-bar notification count in place: the managers
 *  that change the undo stack while a modal is open must not wait for a full
 *  render to update the corner. */
function refreshCornerDock() {
  // The host render() uses (`#app`), not the `<main>` element inside it - a
  // second querySelector('main') here appended a SECOND dock rather than
  // replacing the one already drawn.
  const host = document.getElementById('app');
  if (host) {
    const old = host.querySelector('.corner-dock');
    const next = renderCornerDock();
    if (next) { if (old) old.replaceWith(next); else host.appendChild(next); }
    else if (old) old.remove();
  }
  const slot = document.getElementById('header-notif');
  if (slot) slot.replaceChildren(notificationTrigger());
}

// ---------- fuzzy search ----------
function fuzzyMatch(text, query) {
  if (!query) return true;
  const t = text.toLowerCase();
  const q = query.toLowerCase();
  let qi = 0;
  for (let ti = 0; ti < t.length && qi < q.length; ti++) {
    if (t[ti] === q[qi]) qi++;
  }
  return qi === q.length;
}
// ---------- search: Fuse.js, with the local matcher as the floor ----------
// A query runs over what a person actually types  the description, the note, the
// category and account they show under, and the amount as it is printed  and it
// forgives the near-misses a hand-typed query has ("sainsburys", "cofee", letters
// in the wrong order), which the subsequence matcher cannot. Fuse is fetched when a
// search field is first used (23 KB, and most sessions never search) and this file's
// rule holds: a vendored widget never blocks the thing it decorates, so until it
// lands  or if it cannot be fetched at all  the local matcher keeps the field live.
// The result order is Fuse's own score order: a search is read as a ranking, with
// the closest match first under the field. With no query nothing is reordered.
function localSearch(entries, query) {
  return entries.filter(e => fuzzyMatch(
    [e.details, e.note, categoryLabel(e.category), methodShort(e.method), fmt(e.amount)].join(' '), query));
}
// The index is built once per DATA VERSION, not once per keystroke: every
// mutation clears the balance caches, which bumps this counter  so the index
// can never answer for changed entries, while typing (which changes no data)
// reuses the index it already has. `bumpSearchIndex` is called from
// clearBalanceCaches; the pair lives here because the ranker and its cache are
// one unit (scripts/test-ui-libs.mjs lifts this slice whole).
let fuseVersion = 0;
let fuseCache = { version: -1, fuse: null };
function bumpSearchIndex() { fuseVersion += 1; fuseCache = { version: -1, fuse: null }; }
function rankEntries(entries, query) {
  if (typeof Fuse !== 'undefined') {
    try {
      if (!fuseCache.fuse || fuseCache.version !== fuseVersion) {
        const docs = entries.map(e => ({
          entry: e,
          details: e.details || '',
          note: e.note || '',
          categoryLabel: categoryLabel(e.category),
          methodLabel: methodShort(e.method),
          amountText: fmt(e.amount),
        }));
        fuseCache = {
          version: fuseVersion,
          fuse: new Fuse(docs, {
            keys: [
              { name: 'details', weight: 0.5 },
              { name: 'note', weight: 0.25 },
              { name: 'categoryLabel', weight: 0.12 },
              { name: 'methodLabel', weight: 0.08 },
              { name: 'amountText', weight: 0.05 },
            ],
            // 0.3, measured rather than guessed (scripts/test-ui-libs.mjs runs these
            // against the vendored build): it is the loosest setting at which an amount
            // typed in full ("12.40") returns that row and not also €61.50, while "cofee",
            // "electricty", a category, an account and a note all still match. At 0.4 the
            // amount query picks up strangers  the price of a ranking that forgives too
            // much. A transposed word ("trian") is not promised either way; no threshold
            // here matches it.
            threshold: 0.3,
            ignoreLocation: true,    // the match is not expected near the start
            minMatchCharLength: 2,
            includeScore: true,
          }),
        };
      }
      return fuseCache.fuse.search(query).map(r => r.item.entry);
    } catch { /* fall through to the local matcher */ }
  }
  return localSearch(entries, query);
}
// Start fetching the ranker as soon as a search field is touched, so the first
// query of a session is ranked rather than merely matched. Cheap and idempotent:
// loadVendor caches by name and the type check short-circuits every later call.
function ensureSearchLib() {
  if (typeof Fuse !== 'undefined') return;
  loadVendor('fuse', { js: 'vendor/fuse.min.js' }).catch(() => {});
}
function searchEntries(entries, query, filters) {
  if (query) ensureSearchLib();
  const matched = query ? rankEntries(entries, query) : entries;
  return matched.filter(e => {
    if (filters.type && filters.type !== 'all' && e.type !== filters.type) return false;
    if (filters.category && filters.category !== 'all' && e.category !== filters.category) return false;
    if (filters.method && filters.method !== 'all' && e.method !== filters.method) return false;
    return true;
  });
}

// ---------- duplicate nudge ----------
// Same day, same amount, same type and a matching description almost certainly
// means the entry was logged twice. Returns the existing entry, or null.
function findPotentialDuplicate(entry) {
  if (!entry || entry.type === 'note' || entry.type === 'transfer') return null;
  const norm = (s) => (s || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const amt = Math.round(entry.amount * 100);
  return state.entries.find(e =>
    e.type === entry.type &&
    e.date === entry.date &&
    Math.round(e.amount * 100) === amt &&
    norm(e.details) === norm(entry.details)
  ) || null;
}

function openDuplicateConfirm(entry, dup, onConfirm) {
  const bg = modalBackdrop(() => close);
  const modal = $('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Possible duplicate', tabindex: '-1', style: 'max-width:400px;' });
  bg.appendChild(modal);
  document.body.appendChild(bg);
  const close = () => { document.removeEventListener('keydown', onEsc, true); bg.remove(); };
  const onEsc = (ev) => { if (ev.key === 'Escape') { if (!isTopModal(bg)) return; ev.preventDefault(); close(); } };
  document.addEventListener('keydown', onEsc, true);
  modal.appendChild($('h2', { style: 'font-family:"Space Grotesk","Space Grotesk Fallback","Space Grotesk Fallback Roboto","Space Grotesk Fallback DejaVu",sans-serif;font-weight:400;font-size:var(--text-xl);margin-bottom:var(--space-2);' }, 'Possible duplicate'));
  modal.appendChild($('p', { class: 'muted', style: 'font-size:var(--text-sm);line-height:1.5;margin-bottom:var(--space-5);' },
    `You already have “${dup.details}” - ${fmt(dup.amount)} on ${friendlyDate(dup.date)}. Add this one anyway?`));
  modal.appendChild($('div', { style: 'display:flex;gap:var(--space-2);justify-content:flex-end;' },
    $('button', { type: 'button', class: 'btn btn-ghost', onClick: close }, 'Cancel'),
    $('button', { type: 'button', class: 'btn btn-primary', onClick: () => { close(); onConfirm(); } }, 'Add anyway'),
  ));
  queueMicrotask(() => modal.querySelector('button')?.focus());
}

// ---------- receipt parser ----------
/**
 * A description, to a category id. The keyword table for EVERY path that has
 * to guess  the receipt parser, the natural-language entry, and the bank
 * statement importer (which takes it as a dependency rather than keeping a
 * second copy that could drift from this one).
 *
 * "gift.?card|voucher" is checked FIRST so that a "Tesco/Lidl/Aldi gift card"
 * reads as a gift-card purchase (GC) rather than groceries - the store name
 * otherwise masks the gift-card keyword. That matters: for a gift-card method,
 * a GC-category load raises the card's balance, while a plain grocery expense
 * would be counted as spending.
 */
function categoryFromDescription(desc) {
  const d = String(desc || '').toLowerCase();
  if (/gift.?card|voucher/i.test(d)) return 'GC';
  if (/grocer|tesco|lidl|aldi|supervalu|dunnes|spar|centra|m&s|marks|supermarket|shop|market/i.test(d)) return 'gro';
  if (/bus|train|luas|dart|leap|taxi|uber|petrol|diesel|fuel|parking|toll|flight|ferry/i.test(d)) return 'travel';
  if (/rent|lease|mortgage|deposit|landlord/i.test(d)) return 'rent';
  return 'misc';
}

function parseReceiptLine(line) {
  const s = line.trim();
  if (!s) return null;
  // Match: €amount description   or   amount description   or   description €amount
  const m1 = s.match(/^[€$]?([\d,.]+)\s+(.+)/);
  const m2 = s.match(/(.+)\s+[€$]([\d,.]+)$/);
  let amt = null, desc = '';
  if (m1) { amt = parseAmount(m1[1]); desc = m1[2]; }
  else if (m2) { amt = parseAmount(m2[2]); desc = m2[1]; }
  else { desc = s; }
  return { details: desc || s, amount: amt || 0, category: categoryFromDescription(desc) };
}

function previousMonthKey(key) {
  const [year, month] = key.split('-').map(Number);
  const d = new Date(Date.UTC(year, month - 2, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

function daysInMonth(key) {
  const [year, month] = key.split('-').map(Number);
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function parseNaturalLanguage(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  // Money is stored in cents, so a third decimal is refused rather than
  // truncated: the number on the ledger has to be the number that was typed.
  const overPrecise = overPreciseAmount(raw);
  if (overPrecise) return { error: `${overPrecise} has more decimals than euros have cents - round it to two places first.` };
  const lower = raw.toLowerCase();

  // ---- Date: today, yesterday, "N days ago", weekday names ----
  let date = today();
  if (/\byesterday\b|last night/.test(lower)) {
    const d = new Date(); d.setDate(d.getDate() - 1); date = localDateKey(d);
  } else {
    const daysAgo = lower.match(/(\d+)\s+days?\s+ago/);
    if (daysAgo) {
      const d = new Date(); d.setDate(d.getDate() - Math.min(365, +daysAgo[1])); date = localDateKey(d);
    } else {
      const dayNames = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
      for (let i = 0; i < 7; i++) {
        if (new RegExp(`\\b(?:last|this)?\\s*${dayNames[i]}\\b`).test(lower)) {
          const d = new Date();
          let diff = (d.getDay() - i + 7) % 7;
          if (diff === 0) diff = 7; // "monday" on a Monday means last week
          d.setDate(d.getDate() - diff);
          date = localDateKey(d);
          break;
        }
      }
    }
  }

  // ---- Amount: multiplier first ("2 × 4.50" = 9.00), then scored candidates ----
  let amount = NaN;
  let amountText = '';
  const mult = raw.match(/(\d+(?:[.,]\d{1,2})?)\s*[x×@]\s*(?:€|£|\$|euros?\b|eur\b)?\s*(\d+(?:[.,]\d{1,2})?)/i);
  if (mult) {
    const qty = parseAmount(mult[1]);
    const price = parseAmount(mult[2]);
    if (Number.isFinite(qty) && Number.isFinite(price) && qty > 0 && qty <= 1000 && price > 0) {
      amount = roundMoney(qty * price);
      amountText = mult[0];
    }
  }
  if (!Number.isFinite(amount)) {
    // Score every number: currency-tagged / verb-tagged / decimal / trailing
    // numbers win; quantity counts ("2 coffees", "2x") lose.
    // Currency words are word-bounded so "euro" never matches the prefix of
    // a word like "eurovision" (which would otherwise swallow it as text).
    // Grouped thousands are captured whole ("1,200", "1,234.56") so a comma
    // used as a thousands separator is never mistaken for a decimal point,
    // which used to read "rent 1,200" as €1.20.
    const numRe = /(?:€|£|\$|euros?\b|eur\b)?\s*(\d{1,3}(?:[.,]\d{3})+(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?)\s*(?:€|£|\$|euros?\b|eur\b)?/gi;
    const candidates = [];
    let m;
    while ((m = numRe.exec(raw)) !== null) {
      const value = parseAmount(m[1]);
      if (!Number.isFinite(value) || value <= 0) continue;
      const before = raw.slice(Math.max(0, m.index - 30), m.index).toLowerCase();
      const after = raw.slice(m.index + m[0].length, m.index + m[0].length + 30).toLowerCase();
      let score = 0;
      // Currency must be adjacent (symbol or a whole "euro(s)" word), so the
      // bonus never fires on a prefix like the "euro" in "Eurovision".
      if (/[€£$]/.test(m[0]) || /\beuros?\b/.test(m[0])) score += 100;          // currency adjacent
      if (/\b(?:spent|paid|cost|costs|bought|worth|for|at|total|amount|came to|just|only|about|around|approx)\s*$/.test(before)) score += 60; // spending verb before
      if (/[.,]\d{1,2}$/.test(m[1])) score += 30;                                // decimals → price-like
      if (/^(?:st|nd|rd|th)\b/.test(after)) continue;                           // ordinal "1st" → date, never an amount
      if (/^\s*(?:x|×|things|items|coffees|drinks|people|days|times|tickets?|kg|g|ml|litres?|l|pints|bottles|each|per|apiece|of)\b/.test(after)) score -= 80; // quantity count
      if (m.index + m[0].length >= raw.length - 1) score += 10;                  // trailing number is often the total
      candidates.push({ value, score, index: m.index, text: m[0] });
    }
    if (candidates.length) {
      // Best score wins; on ties prefer the LAST number (the trailing total).
      candidates.sort((a, b) => b.score - a.score || b.index - a.index);
      amount = candidates[0].value;
      amountText = candidates[0].text;
    }
  }
  if (!Number.isFinite(amount) || amount <= 0) return { error: 'Include an amount, for example €18.50.' };

  // ---- Method ----
  // A gift-card purchase can name the card's brand AND the payment method used
  // to fund it ("bought a Tesco giftcard worth 24 euros using Revolut"). In that
  // case the money moves from the payment method into the card - a transfer,
  // so the payment account is debited AND the card balance is loaded. When no
  // separate payment method is named, fall back to a single method.
  const detectBrand = () => {
    if (/\b(?:tesco|tesco'?s)\b/.test(lower)) return 'TG';
    if (/\b(?:lidl|lidl'?s)\b/.test(lower)) return 'LG';
    if (/\b(?:aldi|aldi'?s)\b/.test(lower)) return 'AG';
    return null;
  };
  // Which tracked method a fragment of the sentence names ("...from Revolut",
  // "...to Aldi"). Same vocabulary as the source detector, plus the cards - an
  // explicit transfer can land on a gift card just as a load can.
  const detectMethodIn = (fragment) => {
    if (/\brevolut\s+savings\b|\brs(?:\s+account)?\b|\bsavings\s+(?:account|pot|fund)\b|\bfrom\s+savings\b/.test(fragment)) return 'RS';
    if (/\brevolut\b/.test(fragment)) return 'Revolut';
    if (/\baib\b|\bbank\b|current account/.test(fragment)) return 'AIB';
    if (/\bfun\s+income\b/.test(fragment)) return 'FunIncome';
    if (/\bcash\b|notes|wallet|pocket/.test(fragment)) return 'Cash';
    if (/\b(?:tesco|tesco'?s)\b/.test(fragment)) return 'TG';
    if (/\b(?:lidl|lidl'?s)\b/.test(fragment)) return 'LG';
    if (/\b(?:aldi|aldi'?s)\b/.test(fragment)) return 'AG';
    return null;
  };
  // A gift-card load's funding source is an *account* (a card never funds a
  // card), so this stays brand-free - "bought a Tesco giftcard worth 24 euros"
  // must fall back to the primary account, not read Tesco as its own source.
  const detectSource = () => {
    if (/\brevolut\s+savings\b|\brs(?:\s+account)?\b|\bsavings\s+(?:account|pot|fund)\b|\bfrom\s+savings\b/.test(lower)) return 'RS';
    if (/\brevolut\b/.test(lower)) return 'Revolut';
    if (/\baib\b|\bbank\b|current account/.test(lower)) return 'AIB';
    if (/\bfun\s+income\b/.test(lower)) return 'FunIncome';
    if (/\bcash\b|notes|wallet|pocket/.test(lower)) return 'Cash';
    return null;
  };
  const brand = detectBrand();
  const source = detectSource();
  // Only a genuine gift-card/voucher purchase should become a transfer into the
  // card - a plain "at Tesco from Revolut" expense must stay a single entry.
  // Accept natural ways of describing a card top-up: users may say "gift card",
  // "GC", "voucher", "put money on Tesco", or "top up Tesco".
  // A bare gift-card LOAD - "tesco load 20", "lidl loaded", "loaded 20 on aldi"
  // - moves money ONTO the card from some other payment method. The load verb
  // sitting next to the brand (either order) carries the intent, so it fires
  // even when the sentence never says "gift card" - and must not swallow
  // shopping phrasing ("top up my phone at Tesco" stays an expense).
  const isCardLoad = !!brand && (
    /\b(?:tesco|lidl|aldi)(?:'s)?\s+(?:card\s+|gc\s+|gift\s*card\s+)?(?:load(?:ed|s|ing)?|top\s*ups?|topped(?:\s*up)?|reload(?:ed|s|ing)?|recharge(?:d|s)?)\b(?!\s*(?:of|with)\b)/.test(lower)
    || /\b(?:load(?:ed|s|ing)?|top\s*ups?|topped(?:\s*up)?|reload(?:ed|s|ing)?|recharge(?:d|s)?)\s+(?:money\s+|funds\s+|[€$£]?\s*\d+(?:[.,]\d{1,2})?\s+)?(?:on|to|into|onto|in|up)?\s*(?:my\s+|the\s+)?(?:tesco|lidl|aldi)\b/.test(lower));
  const isGiftCardPurchase = isCardLoad
    || /gift.?card|\bgc\b|voucher|(?:put|add|load|top\s*up|topped\s*up|loaded)\s+(?:money\s+)?(?:on|to|into)\s+(?:my\s+)?(?:tesco|lidl|aldi)\b/i.test(lower)
    || /\b(?:top\s*up|top\s+up|add|load|put)\s+(?:my\s+)?(?:tesco|lidl|aldi)\b/i.test(lower)
    || /(?:tesco|lidl|aldi)\b.{0,24}\b(?:gift.?card|\bgc\b|voucher)\b/i.test(lower)
    || /\b(?:tesco|lidl|aldi)(?:'s)?\s+(?:card|voucher)\b/i.test(lower);
  // A load is by definition funded from elsewhere; when no account is named,
  // default to the primary account so the transfer pair is well-formed. The
  // same default applies to any gift-card purchase ("put 20 on my aldi gift
  // card") - money must come from somewhere, and a bare card-side expense
  // would credit the card with no matching debit.
  const fundingSource = source || (isGiftCardPurchase && brand ? 'AIB' : null);
  const isTransferToCard = isGiftCardPurchase && !!brand && !!fundingSource && fundingSource !== brand;
  let method = source || brand || 'AIB';

  // Only unambiguous income signals - bare "pay" or "got" is far too common
  // in expense phrasing ("pay the rent", "got petrol") to imply income. The
  // Fun income payment method is stripped first: its second word is not an
  // income signal, and reading it as one turned "cinema 12.50 fun income" into
  // an Income entry paid with Fun income.
  const isCredit = /\b(income|received|salary|paid into|got paid|paycheck|payday|wage|refund|dividend)\b/.test(lower.replace(/\bfun\s+(?:income|money)\b/g, ' '));

  // "exclude" is an instruction, not part of the description: the entry keeps
  // its place in History and moves the balance, but is left out of the budget
  // and forecast sums - the same flag the edit sheet's "Exclude budget"
  // checkbox writes (budgetExcluded).
  const isBudgetExcluded = /\bexclud(?:e|ed|es|ing)\b/.test(lower);

  // ---- Description: strip values, then classify the leftover words ----
  // Phase 1 removes everything that is provably not descriptive (amount,
  // currency, dates, numbers, payment channels, verbs, articles). Phase 2
  // classifies the survivors: prepositions only survive mid-string (word on
  // both sides), duplicate words collapse, and content words are title-cased
  // - so "Spent €18.50 at Tesco from Revolut yesterday" → "Tesco" while
  // "pint of Guinness" keeps its meaning.
  const details = cleanQuickDescription(raw, amountText);
  const guessed = parseReceiptLine(details);
  // An explicit transfer between two tracked methods - "transfer 50 from AIB
  // to Revolut". Requiring both ends (and a transfer verb) keeps shopping
  // phrasing out: "rent 850 from AIB" has no destination and stays an expense.
  // The budget instruction is stripped first: it may sit after the destination
  // ("...to Revolut exclude"), and the destination is matched at the end.
  const transferText = lower.replace(/\bexclud(?:e|ed|es|ing)\b/g, ' ');
  if (/\b(?:transfer(?:red|ring|s)?|moved?|sent)\b/.test(transferText)) {
    let from = null;
    let to = null;
    // Pattern 1: "to/into/onto X" at end
    const toPart = transferText.match(/\b(?:to|into|onto)\s+([^,;]+)$/);
    if (toPart) {
      to = detectMethodIn(toPart[1]);
    }
    // Pattern 2: "from X to Y" or "from X Y" (two methods after transfer verb)
    const fromToMatch = transferText.match(/\b(?:transfer(?:red|ring|s)?|moved?|sent)\b\s+.*?\bfrom\b\s+([^,;]+?)(?:\bto\b\s+([^,;]+))?$/);
    if (fromToMatch) {
      const fromStr = fromToMatch[1].trim();
      const toStr = fromToMatch[2] ? fromToMatch[2].trim() : '';
      from = detectMethodIn(fromStr) || from;
      to = toStr ? detectMethodIn(toStr) : to;
      // If no "to" but two methods found after "from", try to split them
      if (!to && fromStr) {
        const methods = fromStr.split(/\s+/).filter(Boolean);
        if (methods.length >= 2) {
          const m1 = detectMethodIn(methods[0]);
          const m2 = detectMethodIn(methods[1]);
          if (m1 && m2 && m1 !== m2) {
            from = m1;
            to = m2;
          }
        }
      }
    }
    // Pattern 3: "transfer amount X Y" - two methods after amount (no "from"/"to")
    if (!from || !to) {
      // Simpler regex that works: transfer verb, then amount, then two method words
      const amountMethods = transferText.match(/\b(?:transfer(?:red|ring|s)?|moved?|sent)\b\s+(\d+(?:[.,]\d{1,2})?)\s+(\w+)\s+(\w+)/);
      if (amountMethods) {
        const m1 = detectMethodIn(amountMethods[2]);
        const m2 = detectMethodIn(amountMethods[3]);
        if (m1 && m2 && m1 !== m2) {
          from = m1;
          to = m2;
        }
      }
    }
    // Pattern 4: "transfer X from AIB to Revolut" - amount between transfer and from
    if (!from || !to) {
      const transferFromTo = transferText.match(/\b(?:transfer(?:red|ring|s)?|moved?|sent)\b\s+(\d+(?:[.,]\d{1,2})?)\s+from\s+(\w+)\s+to\s+(\w+)/);
      if (transferFromTo) {
        const m1 = detectMethodIn(transferFromTo[2]);
        const m2 = detectMethodIn(transferFromTo[3]);
        if (m1 && m2 && m1 !== m2) {
          from = m1;
          to = m2;
        }
      }
    }
    if (from && to && from !== to) {
      return { date, type: 'transfer', transfer: { from, to }, amount, details, category: 'misc', method: to };
    }
  }
  if (isTransferToCard) {
    // Move the value from the payment account into the gift card. `method` is
    // kept (the card) so the preview/chips render; addQuick uses `transfer`
    // to build the two-leg transfer pair.
    return { date, type: 'transfer', transfer: { from: fundingSource, to: brand }, amount, details, category: 'GC', method: brand };
  }
  // Mixed payment: “10 cash 14 revolut” etc. - two or more payment methods each
  // next to their own amount. The slices become grouped single-method legs, and
  // the group total is the sum of the slices.
  const splices = tryParseSplitSlices(lower);
  if (splices && splices.length >= 2) {
    const splitTotal = roundMoney(splices.reduce((sum, s) => sum + s.amount, 0));
    // Drop the split methods themselves out of the description, otherwise a
    // split names the paying accounts too ("Pepper 0.49: 0.17 Aldi, 0.32
    // revolut" → "Pepper"). Amounts are already stripped by the cleaner.
    const methodWords = {
      Cash: /\b(?:cash|notes|wallet)\b/gi, RS: /\b(?:revolut\s+savings|\brs\b|savings\s+account)\b/gi,
      Revolut: /\brevolut\b/gi, AIB: /\b(?:aib|bank|current\s+account)\b/gi,
      FunIncome: /\bfun\s+income\b/gi,
      AG: /\b(?:aldi|aldi'?s)\b/gi, LG: /\b(?:lidl|lidl'?s)\b/gi, TG: /\b(?:tesco|tesco'?s)\b/gi,
    };
    let cleanRaw = raw;
    for (const s of splices) { const mv = methodWords[s.method]; if (mv) cleanRaw = cleanRaw.replace(mv, ' '); }
    const splitDetails = cleanQuickDescription(cleanRaw, '') || 'Entry';
    return {
      date, type: isCredit ? 'credit' : 'expense', amount: splitTotal, details: splitDetails,
      category: isCredit ? 'misc' : guessed.category, method: splices[0].method, split: splices,
      ...(isBudgetExcluded ? { budgetExcluded: true } : {}),
    };
  }
  return {
    date, type: isCredit ? 'credit' : 'expense', amount, details,
    category: isCredit ? 'misc' : guessed.category, method,
    ...(isBudgetExcluded ? { budgetExcluded: true } : {}),
  };
}

// ── Quick-entry description cleaner ──
// Two-phase best-effort cleaner: strip provable value-noise first (amount,
// currency, dates, ordinals, numbers, units, payment channels, verbs,
// articles), then keep the meaningful words - prepositions only when they sit
// between two content words, no consecutive duplicates, title-cased.
const QUICK_STOP = new Set([
  'the', 'a', 'an', 'i', 'my', 'our', 'some', 'any', 'just', 'only',
  'about', 'around', 'approx', 'approximately', 'am', 'pm',
  'income', 'received', 'salary', 'paid', 'got', 'paycheck', 'wage', 'wages',
  'refund', 'dividend', 'spent', 'expense', 'expenses', 'bought', 'cost',
  'costs', 'worth', 'total', 'amount', 'came',
]);
// Functional prepositions: pure glue that only survives between two content
// words ("pint of Guinness"). They never start a description on their own.
const QUICK_PREPS = new Set([
  'at', 'from', 'on', 'using', 'via', 'with', 'for', 'in', 'to', 'of', 'by',
  'per', 'each',
]);
// Positional words that double as the first word of real brand names
// ("In & Out", "On The Run", "The Point"). They are preserved at the start of
// a description when what follows looks like a proper noun (capitalised).
const QUICK_BRAND_START = new Set(['the', 'a', 'an', 'in', 'on']);
// Connectors that join two words of a name ("Fish & Chips", "Bar and Grill").
const QUICK_CONNECTORS = new Set(['&', 'and']);
const QUICK_EDGE_PUNCT = /^[,.;:!?()[\]"'\--]+|[,.;:!?()[\]"'\--]+$/g;
// Prepositions and connectors stay lowercase mid-description ("Pint of Guinness").
const QUICK_LOWERCASE = new Set([...QUICK_PREPS, 'and']);
function isContentToken(t) {
  return !!t && /[a-z0-9]/i.test(t) && !QUICK_CONNECTORS.has(t.toLowerCase())
    && !QUICK_STOP.has(t.toLowerCase()) && !QUICK_PREPS.has(t.toLowerCase());
}
function cleanQuickDescription(raw, amountText) {
  let s = String(raw || '')
    .replace(amountText ? amountText : '', ' ')
    .replace(/[€£$]/g, ' ')
    .replace(/\b(?:euro|euros|eur)\b/ig, ' ')
    // Whole date phrases BEFORE standalone numbers, or "3 days ago" → "days ago".
    .replace(/\b(?:\d+\s+days?\s+ago|(?:last|this)\s+(?:night|morning|afternoon|evening|sunday|monday|tuesday|wednesday|thursday|friday|saturday)|today|tonight|yesterday|sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/ig, ' ')
    .replace(/\b\d+(?:st|nd|rd|th)\b/ig, ' ')                                  // ordinals
    .replace(/\b\d+(?:[.,]\d{1,2})?\s*(?:kg|g|ml|litres?|l|pcs)\b/ig, ' ')  // measurement units ("2kg") - but NOT countable nouns like "3 pints", whose noun stays
    .replace(/\b\d+(?:[.,]\d{1,2})?\b/g, ' ')                                  // remaining numbers
    .replace(/\b(?:x|×|@)\s*\d+(?:[.,]\d{1,2})?\b/ig, ' ')                    // "x2"
    .replace(/\b\d+(?:[.,]\d{1,2})?\s*[x×@]\b/ig, ' ')                        // "2x"
    .replace(/\b(aib|revolut(?: savings)?|\brs\b|bank|current account|fun\s+(?:income|money)|cash|notes|wallet|pocket)\b/ig, ' ') // payment channels
    .replace(/\bexclud(?:e|ed|es|ing)\b/ig, ' ')                             // budget instruction, not a description
    .replace(/[()[]"']+/g, ' ');                                             // brackets/quotes

  const tokens = s.split(/\s+/).filter(Boolean);
  const kept = [];
  // Still at the head of the description (no content word kept yet) - the only
  // place a brand-start "In"/"On"/"The" may legitimately appear.
  const atHead = () => !kept.some(isContentToken);
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i].replace(QUICK_EDGE_PUNCT, '');
    const low = t.toLowerCase();

    // Connector: keep when it visibly joins two words ("Fish & Chips",
    // "Bar and Grill"), drop when it dangles ("Dinner &", "& Sons").
    // Checked before the symbol filter so "&" survives. The left neighbour
    // must actually be the last KEPT word - a dropped stop word ("bought &
    // sold") must not let a leading "&" through.
    if (t && QUICK_CONNECTORS.has(low)) {
      const left = tokens[i - 1]?.replace(QUICK_EDGE_PUNCT, '');
      const right = tokens[i + 1]?.replace(QUICK_EDGE_PUNCT, '');
      if (kept.length && kept[kept.length - 1] === left
        && right && /[a-z0-9]/i.test(right)) kept.push(t);
      continue;
    }
    if (!t || !/[a-z0-9]/i.test(t)) continue;                                   // pure-symbol tokens

    if (QUICK_STOP.has(low)) {
      // Verbs and filler always drop. Articles keep their place only when they
      // precede a capitalised proper noun - "The Point", even mid-description
      // ("coffee at The Point") - never for a generic noun ("the rent" →
      // "rent", because "rent" is lowercase).
      const next = nextContentToken(tokens, i);
      if (QUICK_BRAND_START.has(low) && next && /[A-Z]/.test(next.charAt(0))) {
        kept.push(t);
      }
      continue;
    }

    if (QUICK_PREPS.has(low)) {
      // Prepositions survive mid-string between two content words, or at the
      // head of a proper-noun name ("In & Out") - but plain glue like
      // "at Tesco" / "from Revolut" is dropped.
      const prevContent = kept.length > 0 && isContentToken(kept[kept.length - 1]);
      const next = nextContentToken(tokens, i);
      const brandStart = atHead() && QUICK_BRAND_START.has(low) && next && /[A-Z]/.test(next.charAt(0));
      if ((prevContent && next) || brandStart) kept.push(t);
      continue;
    }

    if (kept.length && kept[kept.length - 1].toLowerCase() === low) continue;  // de-dupe
    kept.push(t);
  }

  let details = kept.join(' ')
    .replace(/\s*([,;:.])/g, '$1 ')
    .replace(/\s+/g, ' ')
    .replace(QUICK_EDGE_PUNCT, '')
    .trim();
  if (!details) return 'Entry';
  // Title-case content words; keep prepositions/"and" lowercase mid-string, and
  // never mangle all-caps brands ("M&S", "IKEA", "B&Q").
  return details.split(' ').map((w, idx) => {
    if (idx > 0 && QUICK_LOWERCASE.has(w.toLowerCase())) return w.toLowerCase();
    if (!/[a-z]/.test(w)) return w;                                             // all-caps token stays untouched
    return w.charAt(0).toUpperCase() + w.slice(1);
  }).join(' ');
}
/** Best-effort split-payment detector: finds every payment-method keyword with
 *  an amount immediately before/after it. Returns sampled slices (method +
 *  amount) when two or more distinct methods are found - a strong signal the
 *  line is a mixed payment rather than a single-method entry. */
function tryParseSplitSlices(lower) {
  const rules = [
    { re: /\bfun\s+income\b/g, method: 'FunIncome' },
    { re: /\b(?:cash|notes|wallet)\b/g, method: 'Cash' },
    { re: /\brevolut\s+savings\b|\brs(?:\s+account)?\b|\bsavings\s+account\b|\bfrom\s+savings\b/g, method: 'RS' },
    { re: /\brevolut\b/g, method: 'Revolut' },
    { re: /\baib\b|\bbank\b|\bcurrent\s+account\b/g, method: 'AIB' },
    { re: /\b(?:aldi|aldi'?s)\b/g, method: 'AG' },
    { re: /\b(?:lidl|lidl'?s)\b/g, method: 'LG' },
    { re: /\b(?:tesco|tesco'?s)\b/g, method: 'TG' },
  ];
  // An amount is claimed by ONE method only. Without this, a single number
  // sitting between two method words is read twice  “aldi 12.40 cash” gave Aldi
  // the number after it and Cash the number before it, turning €12.40 into a
  // €24.80 split. A genuine split names a separate amount per method
  // (“10 cash, 14 revolut”), so claiming spans costs nothing real.
  const usedSpans = [];
  const overlaps = (s, e) => usedSpans.some(([a, b]) => s < b && e > a);
  const found = [];
  for (const rule of rules) {
    const rx = new RegExp(rule.re.source, rule.re.flags);
    let m;
    while ((m = rx.exec(lower)) !== null) {
      const beforeStart = Math.max(0, m.index - 60);
      const before = lower.slice(beforeStart, m.index);
      const afterStart = m.index + m[0].length;
      const after = lower.slice(afterStart, afterStart + 60);
      // Amount immediately before (allowing a currency symbol either side) is
      // the stronger signal - “10 cash” → cash:10, else an amount right after.
      const numBefore = /(\d+(?:[.,]\d{1,2})?)\s*[€£$]?\s*$/.exec(before);
      const numAfter = /^\s*[€£$]?\s*(\d+(?:[.,]\d{1,2})?)\b/.exec(after);
      const span = numBefore
        ? [beforeStart + numBefore.index, beforeStart + numBefore.index + numBefore[1].length]
        : (numAfter ? [afterStart + numAfter.index + numAfter[0].indexOf(numAfter[1]), afterStart + numAfter.index + numAfter[0].indexOf(numAfter[1]) + numAfter[1].length] : null);
      rx.lastIndex = m.index + m[0].length;
      if (!span || overlaps(span[0], span[1])) continue;
      const amt = parseAmount(numBefore ? numBefore[1] : numAfter[1]);
      if (!Number.isFinite(amt) || amt <= 0) continue;
      usedSpans.push(span);
      found.push({ method: rule.method, amount: amt });
    }
  }
  // One slice per method (first mention wins), requires at least two methods.
  const byMethod = new Map();
  for (const slice of found) if (!byMethod.has(slice.method)) byMethod.set(slice.method, slice);
  const slices = [...byMethod.values()];
  return slices.length >= 2 ? slices : null;
}

function nextContentToken(tokens, from) {
  for (let j = from + 1; j < tokens.length; j++) {
    const nt = tokens[j].replace(QUICK_EDGE_PUNCT, '');
    if (nt && isContentToken(nt)) return nt;
  }
  return null;
}

/** The first euro-looking token in `raw` that carries more decimals than money
 *  has. Amounts are stored in cents, so a third decimal is not a rounding
 *  detail - it is a typo, and the parser used to TRUNCATE it silently ("lidl
 *  4.477" was read as 4.47) while the storage validator would drop the row it
 *  produced. Callers refuse the line instead. Thousands grouping is not a
 *  fraction: "1,200" and "1,200.50" pass, and a date ("12.07.2026") is never
 *  money. A dot with three digits stays a decimal, which is how parseAmount
 *  itself reads "1.200" - the comma is the thousands separator here. */
function overPreciseAmount(raw) {
  for (const token of String(raw || '').match(/\d[\d.,]*/g) || []) {
    const text = token.replace(/[.,]+$/, '');
    if (/^\d{1,2}[.,]\d{1,2}[.,]\d{2,4}$/.test(text)) continue;       // a date, not money
    if (/^\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?$/.test(text)) continue;   // 1,200 / 1,200.50
    if (/^\d{1,3}(?:\.\d{3}){2,}$/.test(text)) continue;             // 1.200.000
    const cut = Math.max(text.lastIndexOf(','), text.lastIndexOf('.'));
    if (cut < 0) continue;                                           // whole euros
    if (/^\d{3,}$/.test(text.slice(cut + 1))) return text;
  }
  return null;
}

/** The ledger rows a parsed quick entry becomes. Pure, so the two-leg transfer,
 *  the N-leg split and the single entry are asserted directly (see
 *  scripts/test-parity-money.mjs) instead of only being reachable through the
 *  Add screen's DOM: the parser decides what was said, this decides what the
 *  ledger receives, and the two halves are checked apart. */
function quickEntryLegs(parsed) {
  if (!parsed || parsed.error) return [];
  const note = 'Created with natural-language input';
  if (parsed.type === 'transfer') {
    // Funding a gift card with a payment account is a two-leg transfer: the
    // payment account is debited and the card is credited, sharing one id.
    const transferId = uid();
    const base = { createdAt: nowIso(), date: parsed.date, category: 'misc', details: parsed.details, amount: parsed.amount, note, transferId };
    return [
      { ...base, id: uid(), type: 'expense', method: parsed.transfer.from },
      { ...base, id: uid(), type: 'credit', method: parsed.transfer.to },
    ];
  }
  if (parsed.split && parsed.split.length >= 2) {
    // Mixing payment methods produces grouped single-method legs sharing a
    // splitId; they render as one row in history and budget sums them once.
    const splitId = uid();
    const createdAt = nowIso();
    return parsed.split.map(s => ({
      id: uid(), createdAt, date: parsed.date, type: parsed.type,
      category: parsed.category, details: parsed.details, amount: s.amount,
      method: s.method, note, splitId,
      ...(parsed.budgetExcluded ? { budgetExcluded: true } : {}),
    }));
  }
  return [{
    id: uid(), createdAt: nowIso(), date: parsed.date, type: parsed.type,
    category: parsed.category, details: parsed.details, amount: parsed.amount,
    method: parsed.method, note,
    ...(parsed.budgetExcluded ? { budgetExcluded: true } : {}),
  }];
}

/** Split the natural-language entry into non-empty lines, keeping the typed line number. */
function magicEntryLines(text) {
  return String(text || '').split(/\r?\n/)
    .map((raw, i) => ({ lineNo: i + 1, text: raw.trim() }))
    .filter(line => line.text);
}

/** Parse each non-empty line with the same single-entry parser; one line is one entry. */
function parseMagicEntryLines(text) {
  const lines = magicEntryLines(text).map(({ lineNo, text: lineText }) => {
    const parsed = parseNaturalLanguage(lineText);
    if (!parsed || parsed.error) {
      return { lineNo, text: lineText, ok: false, error: parsed?.error || 'Could not read this line.' };
    }
    return { lineNo, text: lineText, ok: true, parsed };
  });
  const good = lines.filter(line => line.ok);
  const failed = lines.filter(line => !line.ok);
  const total = roundMoney(good.reduce((sum, line) => sum + line.parsed.amount, 0));
  return { lines, good, failed, count: good.length, total, ok: failed.length === 0 && good.length > 0 };
}

/** The preview rows: amount, description and category per valid line, or the line's error. */
function magicEntryPreview(text) {
  const result = parseMagicEntryLines(text);
  return {
    ...result,
    rows: result.lines.map(line => line.ok
      ? {
          lineNo: line.lineNo, text: line.text, ok: true, parsed: line.parsed,
          amount: line.parsed.amount, description: line.parsed.details,
          category: line.parsed.category, type: line.parsed.type,
        }
      : { lineNo: line.lineNo, text: line.text, ok: false, error: line.error }),
  };
}

function duplicateGroups(entries = state.entries) {
  const groups = new Map();
  const transferGroups = new Map();
  const consumed = new Set();
  for (const entry of entries) {
    if (!entry.transferId) continue;
    if (!transferGroups.has(entry.transferId)) transferGroups.set(entry.transferId, []);
    transferGroups.get(entry.transferId).push(entry);
  }
  // Treat a complete transfer pair as one logical transaction. Keep one
  // representative per pair so deleting a reported duplicate removes the pair,
  // not just one leg.
  for (const pair of transferGroups.values()) {
    if (pair.length !== 2) continue;
    const debit = pair.find(entry => entry.type === 'expense');
    const credit = pair.find(entry => entry.type === 'credit');
    if (!debit || !credit || debit.amount !== credit.amount || debit.date !== credit.date) continue;
    const methods = [debit.method, credit.method].sort().join('>');
    const key = `transfer|${debit.date}|${debit.amount}|${(debit.details || '').trim().toLowerCase()}|${methods}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(debit);
    pair.forEach(entry => consumed.add(entry.id));
  }
  for (const e of entries) {
    if (consumed.has(e.id) || e.type === 'note') continue;
    const key = `${e.date}|${e.amount}|${(e.details || '').trim().toLowerCase()}|${e.type}|${e.method}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(e);
  }
  return [...groups.values()].filter(group => group.length > 1)
    .sort((a, b) => b[0].date.localeCompare(a[0].date));
}

function accountBalanceHistory() {
  const methods = METHODS.filter(m => ACCOUNT_METHOD_IDS.includes(m.id));
  const todayKey = today();
  const current = monthKey(todayKey);
  // History is what the balance was, not what it might become: a future-dated
  // entry is not counted, and a future month is not a point on the chart. The
  // current month is read as of today rather than projected to month-end - a
  // month-end figure that silently included tomorrow's rent read as history.
  const monthKeys = [...new Set(state.entries.filter(e => e.date <= todayKey).map(e => monthKey(e.date)))];
  if (!monthKeys.includes(current)) monthKeys.push(current);
  monthKeys.sort((a, b) => a.localeCompare(b));
  const points = monthKeys.map(key => {
    const isCurrent = key === current;
    const asOf = isCurrent ? todayKey : `${key}-${String(daysInMonth(key)).padStart(2, '0')}`;
    return {
      key,
      asOf,
      current: isCurrent,
      balances: Object.fromEntries(methods.map(method => [method.id, balanceAt(method.id, asOf)])),
    };
  });
  return { methods, points };
}

/**
 * The identity of a recurring schedule as a line on the ledger.
 *
 * Entries carry no "I came from a schedule" flag, and payRecurringOn writes the
 * schedule's own type/details/amount/method/category verbatim  so that tuple
 * IS the flag. Matched case- and space-insensitively on details, the way the
 * duplicate detector reads them.
 */
function recurringEntryKey(x) {
  return [
    String(x?.type || ''),
    String(x?.details || '').trim().toLowerCase(),
    Math.round((Number(x?.amount) || 0) * 100),
    String(x?.method || ''),
    String(x?.category || ''),
  ].join('|');
}
function recurringKeySet() {
  const list = state.settings.recurring;
  return Array.isArray(list) && list.length ? new Set(list.map(recurringEntryKey)) : null;
}
function isFixedCostEntry(entry, keys) {
  return !!keys && keys.has(recurringEntryKey(entry));
}

// A projection needs a month behind it, not a weekend. Before this many days
// the average is one or two events extrapolated over thirty, and a single
// fixed charge on the 1st made week one read as "projected €5590, remaining
// −€4490".
const PROJECTION_MIN_DAYS = 7;
const PROJECTION_MIN_ENTRIES = 3;

function spendingForecast(key = monthKey(today())) {
  const now = new Date();
  const current = entriesForMonth(key);
  const expenses = current.filter(isBudgetSpendingEntry);
  const spent = expenses.reduce((sum, e) => sum + e.amount, 0);
  const elapsed = key === monthKey(today()) ? now.getDate() : daysInMonth(key);
  const totalDays = daysInMonth(key);
  // The run-rate is VARIABLE spending. A rent a schedule puts on the ledger is
  // the same euros every month, so dividing it by the days elapsed turns day 6
  // into "you burn €850 a day"  the fixed charge is spent, never projected.
  const keys = recurringKeySet();
  const variable = keys ? expenses.filter(e => !isFixedCostEntry(e, keys)) : expenses;
  const variableSpent = variable.reduce((sum, e) => sum + e.amount, 0);
  const dailyAverage = elapsed > 0 ? variableSpent / elapsed : 0;
  const variableCount = variable.length;
  const ready = elapsed >= PROJECTION_MIN_DAYS && variableCount >= PROJECTION_MIN_ENTRIES;
  const projected = ready ? spent + dailyAverage * Math.max(0, totalDays - elapsed) : null;
  const budget = +state.settings.monthlyBudget || 0;
  const previous = entriesForMonth(previousMonthKey(key)).filter(isBudgetSpendingEntry);
  const previousDaily = previous.length ? previous.reduce((sum, e) => sum + e.amount, 0) / daysInMonth(previousMonthKey(key)) : null;
  return {
    spent, projected, projectedReady: ready, budget,
    remaining: projected === null ? null : budget - projected,
    dailyAverage, previousDaily, elapsed, totalDays, variableCount,
  };
}

// What the Projected card is still waiting for. The two gates are independent:
// a week can pass with only two variable entries, or three entries can arrive
// before the week does.
function projectionNeeds(forecast) {
  const days = Math.max(0, PROJECTION_MIN_DAYS - forecast.elapsed);
  const entries = Math.max(0, PROJECTION_MIN_ENTRIES - (forecast.variableCount || 0));
  const parts = [];
  if (days) parts.push(`${days} day${days === 1 ? '' : 's'}`);
  if (entries) parts.push(`${entries} variable entr${entries === 1 ? 'y' : 'ies'}`);
  return parts.join(' and ');
}

function accountStatus(methodId) {
  const hasEntries = state.entries.some(e => e.method === methodId);
  if (!hasEntries) return {
    label: 'Not started',
    hint: 'No entries yet for this account. Add one to start tracking its balance.',
  };
  return {
    label: '',
    hint: 'Balance is the running total of entries dated today or earlier for this account.',
  };
}

function monthComparison(key = monthKey(today())) {
  const current = entriesForMonth(key).filter(isBudgetSpendingEntry).reduce((sum, entry) => sum + entry.amount, 0);
  const previousKey = previousMonthKey(key);
  const previous = entriesForMonth(previousKey).filter(isBudgetSpendingEntry).reduce((sum, entry) => sum + entry.amount, 0);
  // Month-to-date against a COMPLETE previous month is a comparison that can
  // only flatter: on the 6th, spending as usual read as "down 78%". The
  // previous month is prorated to the same number of elapsed days, and every
  // figure below is judged against that fair half.
  const elapsed = key === monthKey(today()) ? new Date().getDate() : daysInMonth(key);
  const proratedPrevious = previous > 0
    ? roundMoney(previous * (elapsed / daysInMonth(previousKey)))
    : 0;
  const difference = roundMoney(current - proratedPrevious);
  const percent = proratedPrevious > 0 ? Math.round((difference / proratedPrevious) * 100) : null;
  return { current, previous, proratedPrevious, previousKey, difference, percent };
}

function computeRunway(balance, key = monthKey(today())) {
  // Callers already hold the running balance (screenDashboard computes it once
  // at the top), so accept it rather than re-running a full balance pass.
  const forecast = spendingForecast(key);
  const dailyAvg = forecast.dailyAverage;
  const daysLeft = Math.max(0, forecast.totalDays - forecast.elapsed);
  const projectedEnd = balance - dailyAvg * daysLeft;
  const daysToZero = balance > 0 && dailyAvg > 0 ? Math.floor(balance / dailyAvg) : null;
  return { balance, dailyAvg, projectedEnd, daysToZero };
}

function computeMilestones() {
  const budget = +state.settings.monthlyBudget || 0;
  let monthsUnderBudget = 0;
  if (budget > 0) {
    for (const key of new Set(state.entries.map(e => monthKey(e.date)))) {
      const spent = entriesForMonth(key).filter(isBudgetSpendingEntry).reduce((s, e) => s + e.amount, 0);
      if (spent > 0 && cents(spent) <= cents(budget)) monthsUnderBudget++;
    }
  }
  return { monthsUnderBudget, entryCount: state.entries.length };
}

function deletionEntriesFor(id) {
  const target = state.entries.find(e => e.id === id);
  if (!target) return [];
  return target.transferId
    ? state.entries.filter(entry => entry.transferId === target.transferId)
    : [target];
}
const HISTORY_COLLAPSE_MS = 220;

/** Collapse the History rows for these entry ids before the ledger is
 *  redrawn: the row fades out and its height closes to zero, so the rows
 *  below slide up to close the gap instead of jumping. On a phone the swipe
 *  wrapper (.sr-row) is the element that collapses. Resolves at once when
 *  reduced motion is requested or when no History row is on screen. */
function collapseHistoryRows(ids) {
  if (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches) return Promise.resolve();
  if (typeof document === 'undefined' || !Array.isArray(ids) || !ids.length) return Promise.resolve();
  const wanted = new Set(ids);
  const rows = [...document.querySelectorAll('.history-row')].filter(el => wanted.has(el.dataset.id));
  if (!rows.length) return Promise.resolve();
  const targets = rows.map(row => (row.parentElement && row.parentElement.classList.contains('sr-row')) ? row.parentElement : row);
  return Promise.all(targets.map(el => new Promise((resolve) => {
    const height = el.getBoundingClientRect().height;
    el.classList.add('is-collapsing');
    el.style.height = `${height}px`;
    void el.offsetHeight;
    el.style.height = '0px';
    let done = false;
    let timer = null;
    const finish = () => {
      if (done) return;
      done = true;
      el.removeEventListener('transitionend', onEnd);
      clearTimeout(timer);
      resolve();
    };
    const onEnd = (ev) => { if (ev.target === el && ev.propertyName === 'height') finish(); };
    el.addEventListener('transitionend', onEnd);
    timer = setTimeout(finish, HISTORY_COLLAPSE_MS + 40);
  })));
}

async function deleteEntryOrTransfer(id) {
  const target = state.entries.find(e => e.id === id);
  if (!target) return false;
  const removed = deletionEntriesFor(id);
  await collapseHistoryRows(removed.map(entry => entry.id));
  const transferId = target.transferId;
  state.entries = transferId
    ? state.entries.filter(entry => entry.transferId !== transferId)
    : state.entries.filter(entry => entry.id !== id);
  // Tombstone the removed ids so the deletion also propagates to other
  // devices through the cloud merge.
  tombstoneIds(removed.map(e => e.id));
  persist();
  render();
  return true;
}

async function removeDuplicateEntry(id) {
  const target = state.entries.find(e => e.id === id);
  if (!target) return;
  if (!(await swalConfirm({ title: 'Delete duplicate?', text: `Delete duplicate “${target.details}” for ${fmt(target.amount)}?`, confirmButtonText: 'Delete', danger: true }))) return;
  const removed = target.transferId
    ? state.entries.filter(e => e.transferId === target.transferId)
    : [target];
  const removedIds = new Set(removed.map(e => e.id));
  state.entries = state.entries.filter(e => !removedIds.has(e.id));
  tombstoneIds([...removedIds]);
  persist();
  render();
  trackAction(() => { state.entries.push(...removed); state.entries.sort((a, b) => a.date.localeCompare(b.date)); untombstoneIds(removed.map(e => e.id)); persist(); }, `Deleted ${target.details}`, removed);
  toast(target.transferId ? 'Duplicate transfer pair deleted.' : 'Duplicate deleted.');
}

function uniqueEntryKey(e) {
  return `${e.date}|${e.amount}|${(e.details || '').trim().toLowerCase()}|${e.type}|${e.method}`;
}
function reviewForMonth(key) {
  // Deduplicate entries by (date|amount|details|type|method) so accidental
  // exact duplicates don't inflate the review totals.
  const uniqueByKey = (list) => {
    const seen = new Set();
    return list.filter(e => {
      const k = uniqueEntryKey(e);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  };
  const current = uniqueByKey(entriesForMonth(key));
  const previous = uniqueByKey(entriesForMonth(previousMonthKey(key)));
  const expenses = current.filter(isBudgetSpendingEntry);
  const previousExpenses = previous.filter(isBudgetSpendingEntry);
  const total = expenses.reduce((s, e) => s + e.amount, 0);
  const previousTotal = previousExpenses.reduce((s, e) => s + e.amount, 0);
  const byCategory = list => list.reduce((out, e) => { out[e.category] = (out[e.category] || 0) + e.amount; return out; }, {});
  const currentCats = byCategory(expenses), previousCats = byCategory(previousExpenses);
  const top = Object.entries(currentCats).sort((a, b) => b[1] - a[1])[0];
  const changes = Object.keys({ ...currentCats, ...previousCats }).map(id => ({ id, diff: (currentCats[id] || 0) - (previousCats[id] || 0) }))
    .sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff));
  const largestChange = changes.find(x => Math.abs(x.diff) >= 0.01);
  // Same fair comparison as monthComparison(): a month that is still running
  // is measured against the same fraction of the month before it, so week one
  // stops reporting "you spent 78% less than last month".
  const elapsed = key === monthKey(today()) ? new Date().getDate() : daysInMonth(key);
  const partial = key === monthKey(today()) && elapsed < daysInMonth(key);
  const proratedPrevious = previousTotal > 0
    ? roundMoney(previousTotal * (elapsed / daysInMonth(previousMonthKey(key))))
    : 0;
  const percent = proratedPrevious ? Math.round(((total - proratedPrevious) / proratedPrevious) * 100) : null;
  const lines = [];
  if (top) lines.push(`Your biggest category was ${categoryLabel(top[0])} at ${fmt(top[1])}.`);
  if (percent !== null) {
    const cmp = partial ? 'last month to date' : 'last month';
    lines.push(percent === 0 ? `You spent the same as ${cmp}.` : `You spent ${Math.abs(percent)}% ${percent < 0 ? 'less' : 'more'} than ${cmp}.`);
  }
  if (largestChange && largestChange.id !== top?.[0]) lines.push(`${categoryLabel(largestChange.id)} spending ${largestChange.diff >= 0 ? 'increased' : 'decreased'} by ${fmt(Math.abs(largestChange.diff))}.`);
  return { lines, total, previousTotal };
}

// ---------- data health ----------
function computeDataHealth(entries) {
  if (entries.length === 0) return { score: 0, issues: ['No entries yet. Start tracking!'] };
  const issues = [];
  let score = 100;
  // Check for entries with no category / default
  const financialEntries = entries.filter(e => e.type !== 'note');
  const uncategorized = financialEntries.filter(e => isSpendingEntry(e) && e.category === 'misc').length;
  if (uncategorized > financialEntries.length * 0.3) { score -= 15; issues.push(`${uncategorized} entries are "Misc" - try categorising them.`); }
  // Large amounts - judged against SPENDING, and never against income or a
  // scheduled bill: a €2,400 payday is not an anomaly in a ledger of coffees,
  // and until now every payday scored the account down 10 points.
  const recKeys = recurringKeySet();
  const outlierPool = financialEntries.filter(e => isSpendingEntry(e) && !isFixedCostEntry(e, recKeys));
  const avg = outlierPool.length ? outlierPool.reduce((s, e) => s + e.amount, 0) / outlierPool.length : 0;
  const outliers = outlierPool.length >= 3 && avg > 0 ? outlierPool.filter(e => e.amount > avg * 5).length : 0;
  if (outliers > 0) { score -= 10; issues.push(`${outliers} entr${outliers===1?'y':'ies'} ${outliers===1?'looks':'look'} unusually large.`); }
  // Duplicates
  const duplicateCount = duplicateGroups(entries).reduce((sum, group) => sum + group.length - 1, 0);
  if (duplicateCount > 0) { score -= 10; issues.push(`${duplicateCount} possible duplicate${duplicateCount===1?'':'s'} found.`); }
  // Gaps
  const dates = [...new Set(financialEntries.map(e => e.date))].sort((a, b) => a.localeCompare(b));
  if (dates.length >= 2) {
    let gaps = 0;
    for (let i = 1; i < dates.length; i++) {
      const d1 = new Date(dates[i-1]+'T00:00:00Z'), d2 = new Date(dates[i]+'T00:00:00Z');
      if ((d2 - d1) / 86400000 > 7) gaps++;
    }
    if (gaps > 0) { score -= 10; issues.push(`${gaps} tracking gap${gaps===1?'':'s'} > 7 days.`); }
  }
  return { score: Math.max(0, score), issues };
}

// ---------- router ----------
const ROUTES = TABS;
const isNarrow = () => typeof window !== 'undefined' && window.innerWidth < 640;
// The layout is decided at render  isNarrow() feeds inline sizes, and the
// History table only adopts its swipe rows in the stacked layout. A phone turned
// on its side crosses the 640px line without a navigation, so the crossing has
// to repaint; otherwise the wide table stays inside the kit's narrow wrapper,
// which clips the columns the card is meant to scroll to.
let narrowAtLastRender = isNarrow();
window.addEventListener('resize', () => {
  if (isNarrow() === narrowAtLastRender) return;
  narrowAtLastRender = isNarrow();
  render();
}, { passive: true });
const isTiny = () => typeof window !== 'undefined' && window.innerWidth < 480;
function currentRoute() {
  const r = (location.hash || '#dashboard').slice(1).split('?')[0];
  return ROUTES.includes(r) ? r : 'dashboard';
}
window.addEventListener('hashchange', renderRoute);

// The dashboard's Recent list and net worth chart are drawn by component
// scripts fetched after boot (see index.html). Repaint once when they are in.
let componentsLoadedRendered = false;
function renderAfterComponents() {
  if (componentsLoadedRendered) return;
  componentsLoadedRendered = true;
  const route = currentRoute();
  if (route === 'dashboard') { render(); return; }
  // History mounts its Account filter only once FilterDisclosure has loaded. A
  // cold open on #history drew the row before the component existed, so repaint
  // once now that it does (the dashboard's Recent list has the same contract).
  if (route === 'history' && window.FilterDisclosure) render();
}
window.addEventListener('cents:components', renderAfterComponents, { once: true });
if (window.__centsComponentsLoaded) renderAfterComponents();

// ---------- DOM helpers ----------
const SVG_NS = 'http://www.w3.org/2000/svg';
const SVG_TAGS = new Set(['svg', 'circle', 'path', 'line', 'rect', 'polyline', 'polygon', 'g', 'text', 'tspan', 'defs', 'use', 'marker', 'ellipse', 'linearGradient', 'stop']);
function $(tag, attrs = {}, ...children) {
  // SVG elements MUST be created in the SVG namespace via createElementNS;
  // document.createElement('circle') yields a plain HTML element that never
  // renders. This one-line distinction is why every chart draws correctly.
  const el = SVG_TAGS.has(tag)
    ? document.createElementNS(SVG_NS, tag)
    : document.createElement(tag);
  // Default `= {}` only applies to `undefined`. The codebase explicitly passes
  // `null` for "no attributes needed" in many places (e.g. `$('div', null, …)`);
  // without this fallback, Object.entries(null) throws and aborts the entire render.
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k === 'class') el.setAttribute('class', v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'data' && typeof v === 'object') Object.assign(el.dataset, v);
    // Only ever markup. `el.innerHTML = undefined` writes the STRING
    // "undefined" into the element, so an icon lookup that misses (e.g. a
    // route with no entry in the menu's icon map) used to render the literal
    // word next to the label instead of failing quietly. Markup is the only
    // thing this key is for; anything else is a miss and means "no content".
    else if (k === 'innerHTML') { if (typeof v === 'string') el.innerHTML = v; }
    else if (v === true) el.setAttribute(k, '');
    else if (v !== false && v != null) el.setAttribute(k, v);
  }
  for (const c of children) {
    if (c == null || c === false) continue;
    el.append(c.nodeType ? c : document.createTextNode(c));
  }
  return el;
}

function showEntry() {
  applySetupLinkIfPresent();
  if (needsOnboarding()) { showOnboarding(); return; }
  if (hasPinLock()) { showPinLock(); return; }
  completeUnlock();
}

function renderHeader() {
  const route = currentRoute();
  const locked = hasPinLock() && !pinUnlocked;
  return $('header', { class: 'app-header', 'aria-label': 'App header' },
    $('div', { class: 'logo' },
      $('div', { class: 'mark' }, $('span', { class: 'mark-icon', 'aria-hidden': 'true', innerHTML: CENTS_MARK_SVG })),
      $('a', { href: '#dashboard', class: 'logo-wordmark', style: 'font-family:"Space Grotesk","Space Grotesk Fallback","Space Grotesk Fallback Roboto","Space Grotesk Fallback DejaVu",sans-serif;font-size:var(--text-2xl);letter-spacing:-0.03em;' }, 'cents.'),
    ),
    $('nav', { class: 'nav', 'aria-label': 'Primary', 'data-gooey-nav': '', style: locked ? 'display:none;' : '' },
      ...ROUTES.map(r => $('a', { href: `#${r}`, class: 'nav-link', 'aria-current': r === route ? 'page' : null },
        $('span', { class: 'nav-link-icon', 'aria-hidden': 'true', innerHTML: MENU_ICONS[ROUTE_ICON[r]] || MENU_ICONS.home }),
        titleFor(r))),
    ),
    $('div', { class: 'header-actions', style: locked ? 'display:none;' : '' },
      $('span', { id: 'sync-indicator', style: 'display:inline-flex;align-items:center;gap:7px;font-family:"Space Grotesk","Space Grotesk Fallback","Space Grotesk Fallback Roboto","Space Grotesk Fallback DejaVu",sans-serif;font-size:var(--text-md);color:var(--muted);' }),
      $('button', { type: 'button', id: 'refresh-button', class: 'refresh-trigger', title: 'Refresh', 'aria-label': 'Refresh data and check for updates', onClick: manualRefresh }, iconSpan('refresh', 'sm')),
      $('span', { class: 'header-notif', id: 'header-notif' }, notificationTrigger()),
      $('button', { type: 'button', class: 'menu-trigger', title: 'Menu', 'aria-label': 'Open menu', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', onClick: toggleAppMenu },
        $('span', { class: 'menu-trigger-icon icon-burger', 'aria-hidden': 'true', innerHTML: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><line x1="4" y1="7" x2="20" y2="7"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="17" x2="20" y2="17"/></svg>' }),
        $('span', { class: 'menu-trigger-icon icon-close', 'aria-hidden': 'true', innerHTML: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><line x1="6" y1="6" x2="18" y2="18"/><line x1="18" y1="6" x2="6" y2="18"/></svg>' }),
      ),
    ),
  );
}

function titleFor(r) {
  return ({ dashboard: 'Overview', add: 'New entry', history: 'History', balances: 'Balances', tesco: 'Tesco Pay', insights: 'Insights' })[r];
}

// ---------- animated drill-down menu ----------
// Hamburger opens a springy, blur-backed panel (drawer on desktop, bottom
// sheet on mobile). Rows with chevrons drill into submenus; each level
// slides with a bounce while rows stagger in. Escape/back chevron pops back.
let appMenu = null;   // { backdrop, panel, track, stack }

const MENU_ICONS = {
  home: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/></svg>',
  plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><line x1="12" y1="8.5" x2="12" y2="15.5"/><line x1="8.5" y1="12" x2="15.5" y2="12"/></svg>',
  clock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14.5"/></svg>',
  chart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><path d="M4 20V10M10 20V4M16 20v-6M22 20H2"/></svg>',
  wallet: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 7H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h12"/><path d="M20 7v13a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7"/><rect x="16" y="11" width="4" height="5" rx="1"/></svg>',
  briefcase: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="7.5" width="18" height="12.5" rx="2"/><path d="M8.5 7.5V6a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v1.5"/><path d="M3 12.5h18"/></svg>',
  lock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="10.5" width="14" height="9" rx="2"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/></svg>',
  cloud: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 10h-1.26A8 8 0 1 0 9 20h9a5 5 0 0 0 0-10z"/></svg>',
  data: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="5" width="16" height="14" rx="2"/><path d="M8 10h8M8 14h5"/></svg>',
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>',
  chevron: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 6 15 12 9 18"/></svg>',
  back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 6 9 12 15 18"/></svg>',
  close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><line x1="6" y1="6" x2="18" y2="18"/><line x1="18" y1="6" x2="6" y2="18"/></svg>',
  download: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>',
  photo: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4.5" width="18" height="15" rx="2.5"/><circle cx="8.6" cy="10" r="1.7"/><path d="M3.5 17l5-4.6 4.2 3.8 3.1-2.4 4.7 4"/></svg>',
};
const ROUTE_ICON = { dashboard: 'home', add: 'plus', history: 'clock', balances: 'wallet', tesco: 'briefcase', insights: 'chart' };

// Full stroke-icon set - Lucide-style 24px grid, currentColor, 1.9 stroke.
// Extends MENU_ICONS so menus, pills, buttons, toasts and headers share one
// visual language (replaces the scattered emoji glyphs).
const ICONS = {
  ...MENU_ICONS,
  // Plain plus for tiny buttons - the menu's circled plus reads as a record
  // button at 12px.
  plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>',
  minus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><line x1="5" y1="12" x2="19" y2="12"/></svg>',
  pencil: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>',
  clipboard: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8" y="2" width="8" height="4" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/></svg>',
  refresh: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/></svg>',
  undo: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5 5.5 5.5 0 0 1-5.5 5.5H11"/></svg>',
  book: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>',
  medal: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="6"/><path d="M15.477 12.89 17 22l-5-3-5 3 1.523-9.11"/></svg>',
  bell: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 8a6 6 0 1 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>',
  info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><line x1="12" y1="11" x2="12" y2="16"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>',
  alert: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4M12 17h.01"/></svg>',
  user: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-6.5 8-6.5s8 2.5 8 6.5"/></svg>',
  mic: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="22"/></svg>',
  search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>',
  'arrow-up': '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5"/><path d="m5 12 7-7 7 7"/></svg>',
  'arrow-right': '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14"/><path d="m12 5 7 7-7 7"/></svg>',
  'chevron-left': '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 18 9 12 15 6"/></svg>',
  'chevron-right': '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>',
  'check-circle': '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><path d="m9 11 3 3L22 4"/></svg>',
  activity: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 12 7 12 10 4 14 20 17 12 21 12"/></svg>',
  target: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.2"/></svg>',
  list: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="9" y1="6" x2="20" y2="6"/><line x1="9" y1="12" x2="20" y2="12"/><line x1="9" y1="18" x2="20" y2="18"/><line x1="4" y1="6" x2="4.01" y2="6"/><line x1="4" y1="12" x2="4.01" y2="12"/><line x1="4" y1="18" x2="4.01" y2="18"/></svg>',
  landmark: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 10 12 4l9 6"/><line x1="4" y1="10" x2="20" y2="10"/><line x1="6" y1="10" x2="6" y2="17"/><line x1="10" y1="10" x2="10" y2="17"/><line x1="14" y1="10" x2="14" y2="17"/><line x1="18" y1="10" x2="18" y2="17"/><line x1="3" y1="20" x2="21" y2="20"/></svg>',
  gear: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1.03 1.56V21a2 2 0 1 1-4 0v-.09A1.7 1.7 0 0 0 8.9 19.35a1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.7 1.7 0 0 0 .34-1.87 1.7 1.7 0 0 0-1.56-1.03H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.65 8.9a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.7 1.7 0 0 0 1.87.34h.08A1.7 1.7 0 0 0 10.12 3V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1.03 1.56 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.7 1.7 0 0 0-.34 1.87v.08a1.7 1.7 0 0 0 1.56 1.03H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.51.88z"/></svg>',
};

/** Return the SVG markup for a named icon ('' when unknown). */
function iconSVG(name) {
  return ICONS[name] || '';
}

/** A decorative icon span. Optional extra class(es) and inline style. */
function iconSpan(name, cls = '', style) {
  const s = $('span', { class: `icon${cls ? ' ' + cls : ''}`, 'aria-hidden': 'true' });
  if (style) s.setAttribute('style', style);
  s.innerHTML = iconSVG(name);
  return s;
}

function menuRowEl({ icon, label, note = null, cls = '', onClick = null, chevron = false, active = false, danger = false, check = false }) {
  return $('button', { type: 'button', class: 'menu-row' + (active ? ' active' : '') + (danger ? ' danger' : '') + (cls ? ' ' + cls : ''), 'aria-label': note ? `${label}. ${note}` : null, onClick },
    // ICONS is the full set (`{ ...MENU_ICONS, …extras }`); looking a name up in
    // the smaller map silently swapped in the home glyph for the extras.
    $('span', { class: 'menu-row-icon', 'aria-hidden': 'true', innerHTML: ICONS[icon] || ICONS.home }),
    note ? $('span', { class: 'menu-row-main' }, $('span', { class: 'menu-row-label' }, label), $('span', { class: 'menu-row-note' }, note))
      : $('span', { class: 'menu-row-label' }, label),
    check ? $('span', { class: 'menu-row-check', 'aria-hidden': 'true', innerHTML: MENU_ICONS.check }) : null,
    chevron ? $('span', { class: 'menu-row-chevron', 'aria-hidden': 'true', innerHTML: MENU_ICONS.chevron }) : null,
  );
}

// A static info row (status display, not clickable).
function menuInfoRow(label, value) {
  return $('div', { class: 'menu-info' },
    $('span', { class: 'muted', style: 'font-size:var(--text-xs);letter-spacing:0;text-transform:none;font-weight:600;' }, label),
    $('span', { class: 'display-num', style: 'font-size:var(--text-xs);' }, value),
  );
}

function buildMenuLevel(id) {
  const level = $('div', { class: 'menu-level', 'data-level': id });
  const title = { root: 'Menu', privacy: 'Privacy & security', sync: 'Cloud sync', data: 'Data' }[id] || 'Menu';
  const head = $('div', { class: 'menu-head' });
  if (id !== 'root') {
    head.append($('button', { type: 'button', class: 'menu-back', 'aria-label': 'Back', onClick: menuBack, innerHTML: MENU_ICONS.back }));
  }
  head.append($('span', { class: 'menu-head-title serif' }, title));
  if (id === 'root') {
    head.append($('button', { type: 'button', class: 'menu-close', 'aria-label': 'Close menu', onClick: closeAppMenu, innerHTML: MENU_ICONS.close }));
  } else {
    head.append($('span', { class: 'menu-head-spacer' }));
  }
  level.append(head);

  const list = $('div', { class: 'menu-list' });
  if (id === 'root') {
    const route = currentRoute();
    ROUTES.forEach(r => list.append($('a', { href: `#${r}`, class: 'menu-row' + (r === route ? ' active' : ''), 'aria-current': r === route ? 'page' : null, onClick: closeAppMenu },
      $('span', { class: 'menu-row-icon', 'aria-hidden': 'true', innerHTML: MENU_ICONS[ROUTE_ICON[r]] || MENU_ICONS.home }),
      $('span', { class: 'menu-row-label' }, titleFor(r)),
    )));
    list.append($('div', { class: 'menu-sep' }));
    list.append(menuRowEl({ icon: 'clock', label: 'Recurring & bills', onClick: () => { closeAppMenu(); openRecurringManager(); } }));
    // Beside "Recurring & bills" because it is the same kind of thing: a list the
    // user owns and keeps, rather than a setting.
    list.append(menuRowEl({ icon: 'wallet', label: 'Payment methods', note: 'Add or remove how you pay', onClick: () => { closeAppMenu(); openMethodManager(); } }));
    // The voucher amount and the threshold it is measured against, in the same
    // modal the dashboard pill and the Balances card open: settings is where a
    // threshold is looked for, and the modal already owns the figure it
    // qualifies, so the two can never be edited apart.
    list.append(menuRowEl({ icon: 'wallet', label: 'Tesco vouchers', note: 'Amount on hand and alert threshold', onClick: () => { closeAppMenu(); openVoucherEditor(); } }));
    list.append(menuRowEl({ icon: 'wallet', label: 'Settings', note: 'Currency, base pay and voucher limit', onClick: () => { closeAppMenu(); openSettings(); } }));
    if (canInstallApp()) {
      list.append(menuRowEl({ icon: 'download', label: 'Install app', onClick: () => { closeAppMenu(); promptInstall(); } }));
    }
    list.append(menuRowEl({ icon: 'lock', label: 'Privacy & security', chevron: true, onClick: () => menuDrill('privacy') }));
    list.append(menuRowEl({ icon: 'cloud', label: 'Cloud sync', chevron: true, onClick: () => menuDrill('sync') }));
    list.append(menuRowEl({ icon: 'data', label: 'Data', chevron: true, onClick: () => menuDrill('data') }));
  } else if (id === 'privacy') {
    list.append(menuInfoRow('Privacy lock', hasPinLock() ? 'On' : 'Off'));
    list.append(menuRowEl({ icon: 'lock', label: hasPinLock() ? 'Change PIN' : 'Set PIN', onClick: () => { closeAppMenu(); openPinSettings(); } }));
    // Nothing to lock with when no PIN is set: the row would be a button that
    // changes nothing, and the state it names would be a lie.
    if (hasPinLock()) list.append(menuRowEl({ icon: 'lock', label: 'Lock app now', onClick: () => { closeAppMenu(); lockApp(); } }));
  } else if (id === 'sync') {
    const s = getSyncSettings();
    const st = syncStatus();
    list.append(menuInfoRow('Status', s.enabled ? st.label : 'Off'));
    list.append(menuRowEl({ icon: 'cloud', label: 'Sync settings', onClick: () => { closeAppMenu(); openSyncSettings(); } }));
    if (s.enabled && s.endpoint && s.password) {
      list.append(menuRowEl({ icon: 'cloud', label: 'Sync now', onClick: () => { scheduleSyncPush(1500, true); toast('Syncing…'); menuRefreshLevel('sync'); } }));
    }
  } else if (id === 'data') {
    list.append(menuInfoRow('Entries', String(state.entries.length)));
    // Filled in when the async storage probe answers; if the menu was closed
    // (or rebuilt) in the meantime the node is gone and this is skipped.
    const storageRow = menuInfoRow('On this device', '\u2026');
    list.append(storageRow);
    void storageFootprint().then(text => {
      if (storageRow.isConnected) storageRow.lastElementChild.textContent = text;
    });
    // Sits with the storage lines because it answers the same question  where
    // the data is  and because this is the one screen a person opens when they
    // are wondering exactly that. The line re-checks on open (see
    // refreshMirrorRow), so it cannot be a verdict from days ago.
    const mirror = mirrorRowEl();
    list.append(mirror.row);
    void refreshMirrorRow(mirror);
    list.append(menuRowEl({ icon: 'data', label: 'Export data', onClick: () => { closeAppMenu(); exportJSON(state); toast('Exported.'); } }));
    // The same ledger as a spreadsheet. The labels are resolved by this file's
    // own categoryLabel/methodLabel, so the file a user opens names a category
    // the way the screen does  including their custom ones.
    // Export CSV with optional date range filter.
    list.append(menuRowEl({ icon: 'download', label: 'Export CSV', note: 'One row per entry, for a spreadsheet', onClick: () => {
      closeAppMenu();
      openExportCsvDialog();
    } }));
    // The export's counterpart. Same merge-and-Undo promise as Restore from
    // backup: parseEntriesCsv() reads the file back (labels resolved to ids by
    // csvCategoryId/csvMethodId, rows already in the ledger skipped) and
    // applyRestore() does the merge as one undoable step.
    list.append(menuRowEl({ icon: 'download', label: 'Import CSV', note: 'Merges a .csv export back in', onClick: () => { closeAppMenu(); openCsvPicker(); } }));
    // A bank's own export, which shares nothing with the format above: the
    // mapper is one screen that makes a file SHAPE readable, and it lives in
    // its own module so a boot never parses it (the menu is the only door).
    list.append(menuRowEl({ icon: 'download', label: 'Import bank statement', note: 'Date, description and amount - mapped once', onClick: () => { closeAppMenu(); openBankImport(); } }));
    list.append(menuRowEl({ icon: 'download', label: 'Restore from backup', note: 'Merges a .json export back in', onClick: () => { closeAppMenu(); openRestorePicker(); } }));
    // Only offered when there IS one: a document loadState could not parse is
    // parked under a quarantine key, and until now nothing could reach it.
    if (unreadableBackup()) {
      list.append(menuRowEl({ icon: 'alert', label: 'Recover unreadable copy', note: 'Kept from a document that would not open', onClick: () => { closeAppMenu(); void recoverQuarantine(); } }));
    }
    // Offered only while such lines exist: the recorder's first run could catch
    // up every recorded pay date at once, and the balance a user had been
    // keeping by hand should be theirs to take back in one step.
    const writtenByApp = appWrittenTescoLines();
    if (writtenByApp.length) {
      list.append(menuRowEl({ icon: 'alert', label: 'Remove automatic Tesco pay lines', note: `${writtenByApp.length} written by the recorder, not by you`, onClick: () => { closeAppMenu(); removeAppWrittenTescoLines(); } }));
    }
    list.append(menuRowEl({ icon: 'data', label: 'Reset all data', danger: true, onClick: async () => {
      closeAppMenu();
      // A slide, not a button: this is the one action in the app that erases
      // everything, and a gesture that can only finish deliberately is a
      // stronger guard than a Confirm that sits under the thumb.
      if (!(await SlideCommit.ask({
        title: 'Reset all data?',
        text: 'This clears every entry, balance and setting on this device. Continue?',
        label: 'Slide to reset',
        busy: 'Resetting\u2026',
        done: 'Reset',
        doneText: 'Every entry cleared.',
      }))) return;
      // One destructive action, one undo step  and the journal carries the
      // whole ledger, because unlike an entry deletion there is no per-item
      // shape to serialise. Written BEFORE the reset (the tombstone it writes
      // is the first thing a crash could land on) and superseded only by the
      // undo itself.
      const before = JSON.parse(JSON.stringify(state));
      const journalEntries = state.entries.map(e => ({ ...e }));
      syncRevision++;
      state = resetToBlank();
      clearBalanceCaches();
      scheduleSyncPush();
      trackAction(() => { state = validateState(before); persist(); clearBalanceCaches(); render(); }, 'reset all data', journalEntries);
      render();
      toast(journalEntries.length
        ? `All data cleared \u2014 ${journalEntries.length} entr${journalEntries.length === 1 ? 'y' : 'ies'} can be brought back with Undo.`
        : 'All data cleared.');
    } }));
  }
  level.append(list);
  return level;
}

function openAppMenu() {
  if (appMenu || (hasPinLock() && !pinUnlocked)) return;
  const trigger = document.querySelector('.menu-trigger');
  const backdrop = $('div', { class: 'menu-backdrop', onClick: ev => { if (ev.target === backdrop) closeAppMenu(); } });
  const panel = $('div', { class: 'menu-panel', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Menu' });
  const track = $('div', { class: 'menu-track' });
  panel.append(track);
  backdrop.append(panel);
  document.body.appendChild(backdrop);
  appMenu = { backdrop, panel, track, stack: [] };
  document.documentElement.classList.add('menu-open');
  if (trigger) trigger.setAttribute('aria-expanded', 'true');
  menuDrill('root');
  document.addEventListener('keydown', onMenuKey, true);
  queueMicrotask(() => { const target = panel.querySelector('.menu-row.active') || panel.querySelector('.menu-row, .menu-back'); if (target) target.focus({ preventScroll: true }); });
}

function closeAppMenu() {
  if (!appMenu) return;
  const { backdrop, panel } = appMenu;
  appMenu = null;
  document.removeEventListener('keydown', onMenuKey, true);
  document.documentElement.classList.remove('menu-open');
  const trigger = document.querySelector('.menu-trigger');
  if (trigger) trigger.setAttribute('aria-expanded', 'false');
  backdrop.classList.add('closing');
  panel.classList.add('closing');
  // 160ms: the closing animations are 0.11s (menuPanelOut / menuSheetOut) and
  // this has to outlast them  removing the panel mid-animation is what would
  // make the menu vanish instead of leave  but not by much, since the window is
  // also how long a stale backdrop can sit in the DOM if the user reopens fast.
  setTimeout(() => backdrop.remove(), 160);
  if (trigger) queueMicrotask(() => trigger.focus({ preventScroll: true }));
}

function toggleAppMenu() {
  if (appMenu) closeAppMenu();
  else openAppMenu();
}

// Any route change (nav rows, bottom tab bar, logo click) dismisses the menu.
window.addEventListener('hashchange', () => closeAppMenu());

function onMenuKey(ev) {
  if (ev.key === 'Escape') {
    ev.preventDefault();
    if (appMenu && appMenu.stack.length > 1) menuBack();
    else closeAppMenu();
  } else if (ev.key === 'Backspace' && appMenu && appMenu.stack.length > 1) {
    ev.preventDefault();
    menuBack();
  } else if (ev.key === 'Tab' && appMenu) {
    // Trap focus inside the dialog, mirroring the existing modal pattern.
    const focusables = Array.from(appMenu.panel.querySelectorAll('button, a[href], [tabindex]:not([tabindex="-1"])'))
      .filter(el => !el.disabled && el.offsetParent !== null);
    if (!focusables.length) return;
    const first = focusables[0], last = focusables[focusables.length - 1];
    const active = document.activeElement;
    if (ev.shiftKey && active === first) { ev.preventDefault(); last.focus(); }
    else if (!ev.shiftKey && active === last) { ev.preventDefault(); first.focus(); }
  }
}

function menuDrill(id) {
  if (!appMenu) return;
  const { track, stack } = appMenu;
  const old = track.querySelector('.menu-level');
  const level = buildMenuLevel(id);
  if (old) {
    old.classList.add('out-left');
    level.classList.add('in-right');
  }
  track.append(level);
  if (stack[stack.length - 1] !== id) stack.push(id);
  // The row that was activated leaves with the old level, so focus has to move
  // into the new one or it falls to <body>; menuBack() does the same.
  requestAnimationFrame(() => {
    if (!level.isConnected) return;
    const target = level.querySelector('.menu-back') || level.querySelector('.menu-row');
    if (target) target.focus({ preventScroll: true });
  });
  // No class to apply here any more. This used to arm the per-row entrance
  // synchronously (so the stagger never showed a blank frame); the rows now
  // arrive with the level, and the level's own slide is the only motion left.
  if (old) setTimeout(() => { if (old.parentNode === track) old.remove(); }, 160);
}

function menuBack() {
  if (!appMenu || appMenu.stack.length <= 1) return;
  appMenu.stack.pop();
  const prevId = appMenu.stack[appMenu.stack.length - 1];
  const { track } = appMenu;
  const current = track.querySelector('.menu-level:last-child');
  if (!current) return;
  const prev = buildMenuLevel(prevId);
  current.classList.add('out-right');
  track.insertBefore(prev, current);
  prev.classList.add('in-left');
  requestAnimationFrame(() => {
    // Keep keyboard/screen-reader users anchored after the level swap.
    const target = prev.querySelector('.menu-back') || prev.querySelector('.menu-row');
    if (target) target.focus({ preventScroll: true });
  });
  setTimeout(() => current.remove(), 160);
}

function menuRefreshLevel(id) {
  if (!appMenu) return;
  const { track, stack } = appMenu;
  const levels = Array.from(track.querySelectorAll('.menu-level'));
  const current = levels[levels.length - 1];
  if (!current || current.dataset.level !== id) return;
  const fresh = buildMenuLevel(id);
  fresh.classList.add('in-right');
  track.replaceChild(fresh, current);
  if (stack[stack.length - 1] !== id) stack.push(id);
}


// ---------- shared form ----------
function formView({ initial = null, onSubmit, onCancel }) {
  const isEdit = !!initial;
  const data = initial ? { ...initial } : {
    type: 'expense', date: today(), details: '', amount: '',
    method: 'AIB', category: 'gro', note: '',
  };
  if (typeof data.amount === 'number') data.amount = String(data.amount);

  // Editing a transfer pair: drive the transfer UI (From/To accounts) instead
  // of the single-method UI, and pre-fill both accounts from the pair's legs.
  const isEditingTransfer = initial?.transferId;
  if (isEditingTransfer) {
    data.type = 'transfer';
    const pair = state.entries.filter(x => x.transferId === initial.transferId);
    const fromLeg = pair.find(x => x.type === 'expense');
    const toLeg = pair.find(x => x.type === 'credit');
    data.transferFrom = fromLeg?.method || 'AIB';
    data.transferTo = toLeg?.method || 'Revolut';
  }

  // Type tabs, adopted by Fluid Tabs (fluid-tabs.js). The host keeps the
  // choice  aria-selected, the labels, and the handler that swaps the sections
  // below  and the kit draws the one fill that travels between them, so
  // changing type is a single move rather than two chips repainting where the
  // eye is not looking. The old inline paint (background, ink, border on every
  // tab, on every click) is gone with it: the chosen tab's ink and the bar's
  // fill are one rule each in styles.css now.
  const tabs = $('div', { class: 'row type-tabs', role: 'tablist', 'aria-label': 'Transaction type', 'data-fluid-tabs': '', style: `gap:${isNarrow() ? '10px' : '24px'};padding-bottom:var(--space-6);border-bottom:1px solid var(--line);margin-bottom:var(--space-7);flex-wrap:wrap;` });
  const expenseTab = pillTab('Expense', 'expense', data.type === 'expense');
  const creditTab  = pillTab('Income', 'credit', data.type === 'credit');
  const transferTab = pillTab('Transfer', 'transfer', data.type === 'transfer');
  const noteTab = pillTab('Note', 'note', data.type === 'note');
  tabs.append(expenseTab, creditTab, transferTab, noteTab);
  // The tablist's own keyboard model: the arrows rove and activate in one step,
  // Home/End jump to the ends. Each move presses the tab's own click handler, so
  // the sections, the method options and the split fields follow exactly as they
  // do for a pointer, and Fluid Tabs follows the state that leaves behind. Only
  // the chosen tab is a tab stop, so Tab enters the bar once and leaves it once.
  const tabButtons = [expenseTab, creditTab, transferTab, noteTab];
  const syncTabStops = () => tabButtons.forEach(t => {
    t.tabIndex = t.getAttribute('aria-selected') === 'true' ? 0 : -1;
  });
  syncTabStops();
  tabs.addEventListener('keydown', (e) => {
    const i = tabButtons.indexOf(document.activeElement);
    if (i < 0) return;
    let next = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = (i + 1) % tabButtons.length;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = (i - 1 + tabButtons.length) % tabButtons.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = tabButtons.length - 1;
    if (next == null) return;
    e.preventDefault();
    tabButtons[next].focus();
    tabButtons[next].click();
  });
  function pillTab(label, type, active) {
    const btn = $('button', { type: 'button', class: 'pill', role: 'tab', 'data-id': label.toLowerCase(), 'aria-selected': active ? 'true' : 'false', onClick: () => {
      data.type = type;
      if (isTransfer()) {
        data.transferFrom = data.transferFrom || 'AIB';
        data.transferTo = data.transferTo || 'Revolut';
      }
      tabs.querySelectorAll('[role=tab]').forEach(t => {
        t.setAttribute('aria-selected', t.dataset.id === label.toLowerCase() ? 'true' : 'false');
      });
      syncTabStops();
      rebuildMethodOpts();
      syncSplit();
      const noteMode = data.type === 'note';
      if (noteMode) data.note = '';
      amountSection.style.display = noteMode ? 'none' : '';
      dateMethodSection.style.display = '';
      catSection.style.display = (isCredit() || isTransfer() || noteMode) ? 'none' : '';
      methodSection.style.display = (isTransfer() || noteMode) ? 'none' : '';
      transferSection.style.display = isTransfer() ? '' : 'none';
      noteFieldSection.style.display = noteMode ? 'none' : '';
      detailsLabel.textContent = noteMode ? 'Note' : 'Description';
      detailsInput.setAttribute('aria-label', noteMode ? 'Note text' : 'Transaction details');
    } }, label);
    return btn;
  }

  const amountInput = $('input', { type: 'text', inputmode: 'decimal', value: data.amount, 'aria-label': 'Amount in euros', placeholder: '0.00', autocomplete: 'off', required: true, onInput: (e) => { data.amount = e.target.value; } });

  const detailsInput = $('input', { type: 'text', value: data.details || '', 'aria-label': 'Transaction details', placeholder: 'e.g. Tesco, Leap Card', autocomplete: 'off', required: true, onInput: (e) => data.details = e.target.value });

  const dateInput = $('input', { type: 'date', value: data.date, 'aria-label': 'Date', required: true, onInput: (e) => data.date = e.target.value });
  wireFlatpickr(dateInput, { defaultDate: data.date, onChange: (dateStr) => { data.date = dateStr; } });

  const creditMethods = METHODS.filter(m => ACCOUNT_METHOD_IDS.includes(m.id));
  const isCredit = () => data.type === 'credit';
  const isTransfer = () => data.type === 'transfer';
  // Ensure transfer defaults exist
  if (isTransfer()) { data.transferFrom = data.transferFrom || 'AIB'; data.transferTo = data.transferTo || 'Revolut'; }

  // Named methodLabelEl so it doesn't shadow the global methodLabel(id) helper.
  const methodLabelEl = $('label', { class: 'eyebrow', for: 'f-method' }, 'Method');
  const methodOpts = () => (isCredit() ? creditMethods : allMethods());
  const methodSel = $('select', { 'aria-label': 'Payment method', id: 'f-method', 'data-glide': true, 'data-glide-menu-width': '220', onChange: (e) => data.method = e.target.value });
  const methodSection = $('div');
  function rebuildMethodOpts() {
    methodLabelEl.textContent = isCredit() ? 'Income sent to' : 'Method';
    // The line below is a silent reassignment, and that is correct for a NEW
    // entry (option 1 is what an unfilled form should say) but destructive for
    // one being edited: the reset would move the money to an account the user
    // never chose the moment they pressed Save. So an existing entry keeps its
    // own method in the list, even when it was removed from the pickers since,
    // or is not one of the credit accounts.
    const ids = initial ? methodPickerIds(data.method, methodOpts()) : methodOpts().map(m => m.id);
    appendMethodOptions(methodSel, ids, data.method);
    if (!ids.includes(data.method)) { data.method = ids[0]; }
  }
  rebuildMethodOpts();

  // Split-payment creation: pay one total across several methods. When active,
  // the single Method select is replaced by a list of (method, amount) rows.
  let splitOn = false;
  const splitRows = [];
  const SLICE_METHODS = allMethods().map(m => m.id);
  const splitToggle = $('button', { type: 'button', class: 'btn-link', style: 'font-size:var(--text-xs);margin-top:var(--space-2);min-height:44px;', onClick: () => {
    splitOn = !splitOn;
    if (splitOn && splitRows.length === 0) {
      splitRows.push({ method: data.method || 'AIB', amount: String(data.amount || '') });
      splitRows.push({ method: (data.method === 'Cash' || data.method === 'AIB') ? 'Revolut' : 'Cash', amount: '' });
      redrawSplit();
    }
    syncSplit();
    if (splitOn) splitWrap.querySelector('input')?.focus();
  } }, 'Split across methods');
  const splitWrap = $('div', { style: 'display:none;margin-top:var(--space-2);' });
  function redrawSplit() {
    splitWrap.innerHTML = '';
    splitRows.forEach((r, i) => {
      // Numbered per row: every slice used to share one aria-label, which is an
      // addressed identity here, not a caption (see the convention in CLAUDE.md).
      const sel = $('select', { 'aria-label': `Split method ${i + 1}`, 'data-glide': true, 'data-glide-size': 'sm', 'data-glide-menu-width': '170' });
      appendMethodOptions(sel, SLICE_METHODS, r.method);
      sel.value = r.method;
      sel.onchange = () => { r.method = sel.value; };
      const amt = $('input', { type: 'text', inputmode: 'decimal', value: r.amount, 'aria-label': `Slice amount ${i + 1}`, placeholder: 'slice €', autocomplete: 'off', style: 'width:106px;text-align:right;' });
      amt.oninput = () => {
        r.amount = amt.value;
        // Auto-fill other slices when there are exactly 2 and total amount is known
        if (splitRows.length === 2) {
          const total = parseAmount(data.amount);
          if (total > 0) {
            const otherIdx = i === 0 ? 1 : 0;
            const thisVal = parseAmount(r.amount) || 0;
            const otherVal = total - thisVal;
            if (otherVal > 0 && otherVal !== parseAmount(splitRows[otherIdx].amount)) {
              splitRows[otherIdx].amount = String(otherVal.toFixed(2));
              // Update the other input if it exists
              const otherInput = splitWrap.querySelectorAll('input[aria-label^="Slice amount"]')[otherIdx];
              if (otherInput) otherInput.value = splitRows[otherIdx].amount;
            }
          }
        }
      };
      const rm = $('button', { type: 'button', class: 'btn-link', style: 'font-size:var(--text-md);min-width:24px;min-height:24px;padding:0;display:inline-flex;align-items:center;justify-content:center;', 'aria-label': `Remove slice ${i + 1}`, onClick: () => { if (splitRows.length > 1) { splitRows.splice(i, 1); redrawSplit(); } } }, '×');
      splitWrap.appendChild($('div', { class: 'split-leg', style: 'display:flex;align-items:center;gap:6px;margin-bottom:var(--space-2);' }, sel, amt, splitRows.length > 1 ? rm : $('span', {})));
    });
    const add = $('button', { type: 'button', class: 'btn-link', style: 'font-size:var(--text-xs);', onClick: () => { splitRows.push({ method: 'Cash', amount: '' }); redrawSplit(); } }, '+ Add slice');
    splitWrap.appendChild($('div', { style: 'text-align:right;' }, add));
  }
  function syncSplit() {
    const noteMode = data.type === 'note';
    const transferMode = data.type === 'transfer';
    if (noteMode || transferMode) splitOn = false;
    const active = splitOn && !noteMode && !transferMode;
    splitWrap.style.display = active ? 'block' : 'none';
    methodSel.style.display = splitOn ? 'none' : '';
    splitToggle.style.display = (noteMode || transferMode) ? 'none' : '';
    splitToggle.textContent = splitOn && splitRows.length >= 2 ? 'Use a single method' : 'Split across methods';
  }
  methodSection.append(methodLabelEl, methodSel, splitToggle, splitWrap);

  // Transfer From / To dropdowns
  const transferFromSel = $('select', { 'aria-label': 'From account', 'data-glide': true, 'data-glide-menu-width': '220', onChange: (e) => data.transferFrom = e.target.value });
  const transferToSel = $('select', { 'aria-label': 'To account', 'data-glide': true, 'data-glide-menu-width': '220', onChange: (e) => data.transferTo = e.target.value });
  function rebuildTransferOpts() {
    const fromIds = methodPickerIds(data.transferFrom);
    const toIds = methodPickerIds(data.transferTo);
    appendMethodOptions(transferFromSel, fromIds, data.transferFrom);
    appendMethodOptions(transferToSel, toIds, data.transferTo);
    if (!fromIds.includes(data.transferFrom)) data.transferFrom = fromIds[0];
    if (!toIds.includes(data.transferTo)) data.transferTo = toIds[0];
  }
  rebuildTransferOpts();
  const transferSection = $('div', { style: 'display:none;' },
    $('div', null, $('label', { class: 'eyebrow', for: 'f-transfer-from' }, 'From'), Object.assign(transferFromSel, { id: 'f-transfer-from' })),
    $('div', null, $('label', { class: 'eyebrow', for: 'f-transfer-to' }, 'To'), Object.assign(transferToSel, { id: 'f-transfer-to' })),
  );

  // Category chips -- rebuilt from allCategories() so custom cats appear immediately.
  const catChips = $('div', { role: 'radiogroup', 'aria-label': 'Category', style: 'display:flex;flex-wrap:wrap;gap:var(--space-2);margin-top:var(--space-2);' });
  let _catAdding = false;
  function rebuildCatChips() {
    catChips.innerHTML = '';
    const all = allCategories();
    const customIds = new Set((state.settings.customCategories || []).map(c => c.id));
    for (const c of all) {
      const btn = $('button', { type: 'button', class: 'pill pill-cat', role: 'radio', 'data-id': c.id, 'data-custom': customIds.has(c.id) ? true : null, 'aria-checked': data.category === c.id ? 'true' : 'false', 'data-active': data.category === c.id ? 'true' : 'false', onClick: () => {
        if (performance.now() - _chipSortLast < 400) return; // ignore the click that ends a drag
        data.category = c.id;
        catChips.querySelectorAll('[role=radio]').forEach(b => { b.setAttribute('aria-checked','false'); b.dataset.active = 'false'; });
        btn.setAttribute('aria-checked','true'); btn.dataset.active = 'true';
        _catAdding = false; rebuildCatChips();
      } }, c.label);
      catChips.appendChild(btn);
    }
    // + Add button (or inline input)
    if (!_catAdding) {
      catChips.appendChild($('button', { type: 'button', class: 'pill pill-cat', style: 'border-style:dashed;opacity:0.55;', title: 'Add custom category', onClick: () => { _catAdding = true; rebuildCatChips(); } }, '+ Add'));
    } else {
      const input = $('input', { type: 'text', placeholder: 'Category name', 'aria-label': 'New category name', autocomplete: 'off', style: 'border:1px solid var(--accent);border-radius:var(--radius);background:transparent;color:inherit;font-family:inherit;padding:var(--space-1) 10px;font-size:var(--text-xs);width:130px;', onKeydown: (ev) => {
        if (ev.key === 'Escape') { _catAdding = false; rebuildCatChips(); return; }
        // preventDefault: the keypress that follows would otherwise click the
        // dialog's Close button once this input has been replaced.
        if (ev.key === 'Enter') { ev.preventDefault(); confirmAdd(ev.target); }
      }, onBlur: (ev) => { setTimeout(() => { if (_catAdding) { _catAdding = false; rebuildCatChips(); } }, 150); } });
      function confirmAdd(el) {
        const raw = (el.value || '').trim();
        if (!raw) { toast('Enter a category name.'); el.focus(); return; }
        // Generate a short slug id
        let id = raw.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'custom';
        if (allCategories().some(c => c.id === id)) id = id + '-' + Date.now().toString(36).slice(-3);
        // A label that already exists selects that category instead of trapping
        // the reader in the inline input with no chip to choose.
        const existing = allCategories().find(c => c.label.toLowerCase() === raw.toLowerCase());
        if (existing) {
          data.category = existing.id;
          _catAdding = false;
          rebuildCatChips();
          toast('Using existing category: ' + existing.label);
          return;
        }
        if (!state.settings.customCategories) state.settings.customCategories = [];
        state.settings.customCategories.push({ id, label: raw });
        updateAllowedCategories(allCategories().map(c => c.id));
        persist();
        data.category = id;
        _catAdding = false;
        rebuildCatChips();
        toast('Added category: ' + raw);
      }
      catChips.appendChild(input);
      queueMicrotask(() => input.focus());
    }
    wireChipSortable(catChips);
  }
  rebuildCatChips();
  const catSection = $('div', { style: 'margin-bottom:var(--space-6);' },
    $('label', { class: 'eyebrow' }, 'Category'), catChips,
  );
  catSection.style.display = isCredit() ? 'none' : '';
  const noteInput = $('input', { type: 'text', value: data.note || '', 'aria-label': 'Optional note', placeholder: 'optional', onInput: (e) => data.note = e.target.value });
  const isNote = data.type === 'note';
  const amountSection = $('div', { style: isNote ? 'display:none;' : 'margin-bottom:var(--space-6);' },
    $('label', { class: 'eyebrow', for: 'f-amount' }, 'Amount'),
    $('div', { style: 'display:flex;align-items:baseline;gap:6px;margin-top:var(--space-1);' },
      $('span', { class: 'serif', style: `font-size:${isNarrow() ? '36px' : '60px'};color:var(--accent);`, 'aria-hidden': 'true' }, '€'),
      Object.assign(amountInput, { id: 'f-amount' }),
    ),
  );
  const dateMethodSection = $('div', { style: `display:grid;grid-template-columns:${isNarrow() ? '1fr' : '1fr 1fr'};gap:${isNarrow() ? '16px' : '24px'};margin-bottom:var(--space-6);` },
    $('div', null, $('label', { class: 'eyebrow', for: 'f-date' }, 'Date'), Object.assign(dateInput, { id: 'f-date' })),
    $('div', null, methodSection),
  );
  if (isNote) {
    catSection.style.display = 'none';
    data.note = '';
    noteInput.value = '';
  }

  let lastSubmitAt = 0;
  const submit = () => {
    // One save per tap: a double click on Save must not create a second note,
    // transfer or split with fresh ids before the first commit closes the form.
    const now = Date.now();
    if (now - lastSubmitAt < 500) return;
    lastSubmitAt = now;
    if (data.type === 'note') {      if (!isRealDate(data.date)) {
        toast('Pick a valid date.');
        dateInput.focus();
        return;
      }
      const noteText = String(data.details || data.note || '').trim();
      if (!noteText) {
        toast('Add a note.');
        detailsInput.focus();
        return;
      }
      if (initial && Array.isArray(initial.mutationHistory) && initial.mutationHistory.length >= MAX_MUTATION_HISTORY) {
        toast('This entry has reached the maximum edit history. Duplicate it as a new entry instead.');
        return;
      }
      const mutationAt = initial ? mutationTimestamp(initial) : null;
      const previousVersion = initial ? {
        at: mutationAt,
        createdAt: initial.createdAt,
        date: initial.date,
        type: initial.type,
        category: initial.category,
        amount: Number(initial.amount),
        method: initial.method,
      } : null;
      onSubmit([{
        ...data,
        id: initial?.id || uid(),
        createdAt: initial?.createdAt || nowIso(),
        ...(mutationAt ? { updatedAt: mutationAt } : {}),
        ...(initial ? { mutationHistory: [...(Array.isArray(initial.mutationHistory) ? initial.mutationHistory : []), previousVersion] } : {}),
        type: 'note',
        category: 'misc',
        details: noteText,
        amount: 0,
        method: data.method || 'AIB',
        note: data.note?.trim() || '',
      }]);
      return;
    }
    const overPrecise = overPreciseAmount(data.amount);
    if (overPrecise) { toast(`${overPrecise} has more decimals than euros have cents - round it to two places first.`); amountInput.focus(); return; }
    const amt = parseAmount(data.amount);
    if (!Number.isFinite(amt) || amt <= 0) { toast('Enter a valid amount.'); amountInput.focus(); return; }
    // The document's own ceiling, not a second, smaller one: this form used to
    // refuse €100,000.01 while validateEntry accepted up to MAX_ENTRY_AMOUNT,
    // so a big figure was refused for no reason the rest of the app shared.
    if (amt > MAX_ENTRY_AMOUNT) { toast(`That is above the ${entryCapText()} limit for one entry.`); amountInput.focus(); return; }
    if (!isRealDate(data.date)) { toast('Pick a valid date.'); dateInput.focus(); return; }
    if (!data.details.trim()) { toast('Add a description.'); detailsInput.focus(); return; }
    if (isTransfer()) {
      if (data.transferFrom === data.transferTo) { toast('From and To cannot be the same account.'); return; }
      // Editing a transfer pair keeps the same transferId so the pair stays
      // grouped; creating one mints a fresh id.
      const pairId = data.transferId || uid();
      const base = { createdAt: nowIso(), date: data.date, amount: amt, details: data.details.trim(), note: data.note?.trim() || '', category: 'misc', transferId: pairId };
      const fromEntry = { ...base, id: uid(), type: 'expense', method: data.transferFrom };
      const toEntry   = { ...base, id: uid(), type: 'credit',  method: data.transferTo };
      if (data.transferFrom === 'Cash' || data.transferTo === 'Cash') cashAutoFollow();
      onSubmit([fromEntry, toEntry]);
      return;
    }
    if (splitOn && splitRows.length >= 2) {
      const slices = splitRows.map(r => ({ method: r.method, amount: parseAmount(r.amount) }));
      // A slice is entered by hand like any other amount, so it is held to the
      // same cent rule instead of arriving pre-rounded.
      const overPreciseSlice = splitRows.map(r => overPreciseAmount(r.amount)).find(Boolean);
      if (overPreciseSlice) { toast(`${overPreciseSlice} has more decimals than euros have cents - round it to two places first.`); return; }
      if (slices.some(s => !Number.isFinite(s.amount) || s.amount <= 0)) { toast('Enter a positive slice amount for every split line.'); return; }
      const sum = roundMoney(slices.reduce((a, s) => a + s.amount, 0));
      if (Math.abs(sum - amt) > 0.001) { toast(`Slices total ${fmt(sum)} but the entry amount is ${fmt(amt)} - make them match.`); return; }
      const splitId = uid();
      const createdAt = nowIso();
      const category = data.type === 'credit' ? 'misc' : data.category;
      const legs = slices.map(s => ({
        id: uid(), createdAt, date: data.date, type: data.type, category,
        details: data.details.trim(), amount: s.amount, method: s.method,
        note: data.note?.trim() || '', splitId,
      }));
      if (legs.some(l => l.method === 'Cash')) cashAutoFollow();
      onSubmit(legs);
      return;
    }
    if (initial && Array.isArray(initial.mutationHistory) && initial.mutationHistory.length >= MAX_MUTATION_HISTORY) {
      toast('This entry has reached the maximum edit history. Duplicate it as a new entry instead.');
      return;
    }
    const mutationAt = initial ? mutationTimestamp(initial) : null;
    const previousVersion = initial ? {
      at: mutationAt,
      createdAt: initial.createdAt,
      date: initial.date,
      type: initial.type,
      category: initial.category,
      amount: Number(initial.amount),
      method: initial.method,
    } : null;
    const mutationHistory = initial
      ? [...(Array.isArray(initial.mutationHistory) ? initial.mutationHistory : []), previousVersion]
      : null;
    const entry = {
      id: initial?.id || uid(),
      // Preserve the original creation moment when editing. Reconciliation
      // checkpoints use mutation history to calculate the net change.
      createdAt: initial?.createdAt || nowIso(),
      ...(mutationAt ? { updatedAt: mutationAt } : {}),
      ...(mutationHistory ? { mutationHistory } : {}),
      date: data.date,
      type: data.type,
      category: data.type === 'credit' ? 'misc' : data.category,
      details: data.details.trim(),
      amount: amt,
      method: data.method,
      note: data.note?.trim() || '',
      // The flag lives ON the entry, and this object is rebuilt from the
      // fields rather than spread from `initial`  so before the row's own
      // toggle moved here, saving an excluded entry silently put it back in
      // the budget.
      ...(data.budgetExcluded ? { budgetExcluded: true } : {}),
      // The card a gift-card purchase was spent from is part of the entry: the
      // rebuilt object is not a spread of `initial`, and dropping this moved
      // the spend to whichever card is active now.
      ...(initial?.giftCard ? { giftCard: initial.giftCard } : {}),
    };
    // No duplicate gate here: commitAdded() is the ONE check on this screen,
    // and a second one below the first would ask the same question twice 
    // confirm once at submit and the committed path confirms again for the
    // same row. The edit sheet never reaches commitAdded as an addition, so
    // its "already have this" check stays where it is (in commitAdded).
    onSubmit([entry]);
  };

  let detailsLabel;
  let noteFieldSection;
  // "Exclude from budget" is a property of a stored entry, so it belongs to
  // the surface that owns that entry: the edit sheet. On the row it was a
  // second control competing with the row's own labels (106px of button in a
  // grid whose middle track is the one that gives), and it lived nowhere else.
  const budgetRow = isEdit && data.type !== 'note'
    ? $('label', { style: 'display:flex;align-items:center;gap:9px;font-size:var(--text-sm);margin-bottom:18px;cursor:pointer;color:var(--muted);' },
        $('input', { type: 'checkbox', checked: !!data.budgetExcluded, onChange: (ev) => { data.budgetExcluded = ev.target.checked; } }),
        $('span', null, 'Exclude from budget calculations'),
      )
    : null;
  const formEl = $('div', { class: 'card', style: `padding:${isNarrow() ? '20px 16px' : '32px 16px'};max-width:540px;margin:0 auto;` },
    tabs,
    amountSection,
    dateMethodSection,
    transferSection,
    catSection,
    $('div', { style: 'margin-bottom:var(--space-6);' },
      detailsLabel = $('label', { class: 'eyebrow' }, isNote ? 'Note' : 'Description'), Object.assign(detailsInput, { id: 'f-details', value: data.details || '' }),
    ),
    noteFieldSection = $('div', { style: isNote ? 'display:none;' : 'margin-bottom:var(--space-7);' },
      $('label', { class: 'eyebrow', for: 'f-note' }, 'Note'), Object.assign(noteInput, { id: 'f-note' }),
    ),
    budgetRow,
    $('div', { style: 'display:flex;gap:var(--space-3);justify-content:flex-end;padding-top:var(--space-6);border-top:1px solid var(--line);' },
      $('button', { type: 'button', class: 'btn btn-ghost', onClick: onCancel || (() => location.hash = '#dashboard') }, 'Cancel'),
      $('button', { type: 'button', class: 'btn btn-primary', onClick: (ev) => {
        const icon = ev.currentTarget.querySelector('.btn-save-icon');
        if (icon) { icon.classList.add('saved'); setTimeout(() => { if (icon) icon.classList.remove('saved'); }, 800); }
        submit();
      } },
        $('span', { class: 'btn-save-icon', style: 'margin-right:6px;', innerHTML: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path class="icon-save-line" d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z" stroke-dasharray="60" stroke-dashoffset="0"/><polyline class="icon-save-line" points="17 21 17 13 7 13 7 21" stroke-dasharray="20" stroke-dashoffset="0"/><polyline class="icon-save-line" points="7 3 7 8 15 8" stroke-dasharray="15" stroke-dashoffset="0"/><polyline class="icon-check" points="20 6 9 17 4 12"/></svg>' }),
        isEdit ? 'Save changes' : 'Save entry',
      ),
    ),
  );

  // First focusable input id for focus management
  formEl.dataset.firstFocus = data.type === 'note' ? 'f-details' : 'f-amount';
  // Enter in a field saves, as it does in the quick entry and the balance
  // editors. The form is a div rather than a <form>, so nothing submitted it
  // before and a keyboard user had to tab past every chip to reach Save.
  // The "+ Add" category box is inside a radiogroup and handles its own Enter.
  formEl.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Enter' || ev.isComposing || ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey) return;
    const field = ev.target;
    if (!(field instanceof HTMLInputElement)) return;
    if (['checkbox', 'radio', 'file', 'button', 'submit'].includes(field.type)) return;
    // composedPath(), not closest(): confirming the new category rebuilds the
    // chip list and detaches this input before the event finishes bubbling.
    if (field.closest('[role="radiogroup"]')
      || ev.composedPath().some((n) => n instanceof Element && n.getAttribute('role') === 'radiogroup')) return;
    ev.preventDefault();
    submit();
  });
  return formEl;
}

// ---------- dashboard ----------
/**
 * The Resync button wrapping doResync(): "Resync" -> "Resyncing…" -> "Resync".
 *
 * dynamic-button.js is what makes that swap worth watching  the working label
 * cross-fades in and the button travels to its width instead of jumping there 
 * and it is optional: without the script the pull runs exactly as it always
 * did, just with the label unchanged. doResync() early-returns with a toast
 * when sync is unconfigured or a sync is already running, so the label goes
 * back on every path (finally, not after the await).
 */
async function resync(button) {
  const kit = window.DynamicButton;
  if (kit && button) kit.say(button, 'Resyncing…');
  try {
    await doResync();
  } finally {
    if (kit && button) kit.restore(button);
  }
}

/** Pull from cloud and re-render - used by both the dashboard resync button and manual sync. */
async function doResync() {
  const s = getSyncSettings();
  if (!s.enabled || !s.endpoint || !s.password) { toast('Sync is not configured.'); return; }
  if (syncInFlight || syncExclusive) { toast('A sync is already in progress.'); return; }
  syncExclusive = true;
  try {
    const r = await syncPull();
    if (!r.ok) {
      toast(syncFailureText(r));
      patchSyncSettings({ lastError: syncFailureText(r), lastErrorAt: new Date().toISOString() });
      notifySyncChange();
      return;
    }
    if (!r.content) {
      if (hasLocalDataToProtect()) { toast('Cloud file is empty - local data was kept and will be pushed.'); scheduleSyncPush(1500, true); }
      else toast('Cloud file is empty - nothing to pull.');
      return;
    }
    await applyReconcile(r, {});
  } finally {
    syncExclusive = false;
  }
}

/**
 * Which of this month's pay Thursdays the Tesco tracker card may claim, and
 * what is recorded against each  the gate that keeps a €2,400 salary on the
 * 1st from being read as "1/5 paid" (and from being copied into the other
 * Thursdays by Auto-fill). See the card for why each rule exists.
 *
 * Returns `{ shown, byDate }`: `shown` is whether the card has anything to
 * track at all, `byDate` the income it recognises as Tesco pay.
 */
function tescoThursdayIncome(thursdays, payDateAmounts) {
  const recordedIds = new Set(Object.values(payDateAmounts || {}).map(m => m && m.id).filter(Boolean));
  const hasTescoShifts = !!((state.tesco && state.tesco.shifts) || []).length;
  const namesTesco = (e) => /tesco/i.test(String(e.details || '')) || /tesco/i.test(String(e.note || ''));
  const shown = hasTescoShifts || Object.keys(payDateAmounts || {}).length > 0
    || state.entries.some(e => isIncomeEntry(e) && namesTesco(e));
  const isTescoPay = (e) => recordedIds.has(e.id) || namesTesco(e)
    || (hasTescoShifts && thursdays.includes(e.date));
  const byDate = {};
  if (shown) {
    // Look across ALL entries (not just this month) so a Thursday matches
    // regardless of when it was entered.
    for (const e of state.entries) {
      if (!isIncomeEntry(e) || !isTescoPay(e)) continue;
      byDate[e.date] = (byDate[e.date] || 0) + e.amount;
    }
  }
  return { shown, byDate };
}

/* ── Month in numbers ──
   The four figures this screen has nowhere else to put. The pulse reads the
   MONTH  average, projection, burn  so a heavy week is invisible inside it,
   and the three questions a home screen actually gets asked (biggest buy, what
   did I keep, did I spend nothing today) were answered nowhere at all.
   Every value arrives already formatted: a raw float at 22px is how a figure
   outgrows its own cell. Every figure reads the same budget-counted rows as the
   budget bar, so excluding a transaction removes it from all four. */
function monthNumbersCard(key, now) {
  const monthRows = entriesForMonth(key);
  const spends = monthRows.filter(isBudgetSpendingEntry);
  const allSpends = monthRows.filter(isSpendingEntry); // includes excluded & savings methods
  const income = monthRows.filter(isBudgetIncomeEntry).reduce((sum, e) => sum + e.amount, 0);
  const spent = spends.reduce((sum, e) => sum + e.amount, 0);
  const allSpent = allSpends.reduce((sum, e) => sum + e.amount, 0);

  // The last seven days against the seven before them  a month's average
  // cannot show this, and it is the pace the budget bar is really reacting to.
  const day = today();
  const sumBetween = (from, to) => state.entries
    .filter(e => isBudgetSpendingEntry(e) && e.date >= from && e.date <= to)
    .reduce((sum, e) => sum + e.amount, 0);
  const weekNow = sumBetween(offsetDateKey(day, -6), day);
  const weekBefore = sumBetween(offsetDateKey(day, -13), offsetDateKey(day, -7));
  const delta = weekBefore > 0 ? Math.round(((weekNow - weekBefore) / weekBefore) * 100) : null;
  // Spending up is the bad direction, so it takes the bad colour  the same
  // rule the pulse uses for its own figures.
  const paceColor = delta === null || delta === 0 ? ''
    : delta > 0 ? 'var(--negative)' : 'var(--positive)';
  const paceText = weekNow === 0 && weekBefore === 0 ? 'nothing spent in either 7-day period'
    : weekBefore === 0 ? 'nothing in the seven days before'
    : delta === 0 ? 'level with the previous 7 days'
    : `${delta > 0 ? '▲' : '▼'} ${Math.abs(delta)}% vs the previous 7 days`;

  const biggest = spends.length
    ? spends.reduce((a, b) => (b.amount > a.amount ? b : a))
    : null;

  const rate = income > 0 ? Math.round(((income - spent) / income) * 100) : null;
  const elapsed = Math.max(1, now.getDate());
  const daysSpent = new Set(spends.filter(e => e.date <= day).map(e => e.date)).size;
  const noSpendDays = Math.max(0, elapsed - daysSpent);

  const cell = (label, value, sub, color, hint) => $('div', { style: 'min-width:0;' },
    stat(label, value, color, hint),
    sub ? $('div', { class: 'muted', style: 'font-size:var(--text-xs);margin-top:3px;line-height:1.35;overflow-wrap:anywhere;' }, sub) : null,
  );

  return $('div', { class: 'card', style: `padding:${isNarrow() ? '18px 16px' : '24px 16px'};margin-bottom:var(--space-6);` },
    $('div', { class: 'row between', style: 'margin-bottom:var(--space-4);' },
      $('span', { class: 'eyebrow' }, 'Month in numbers'),
      // The one link this card carries goes where the rest of the numbers live.
      $('a', { href: '#insights', class: 'btn-link', style: 'font-size:var(--text-xs);display:inline-flex;align-items:center;min-height:44px;' }, 'Full picture in Insights'),
    ),
    // auto-fit, not a fixed count: the card is a half-width column when the row
    // it lands in has a partner and a full-width strip when it closes one, and
    // the cells have to fill whichever it is (132px is the narrowest track a
    // phone's 2-up still fits inside).
    $('div', { style: 'display:grid;grid-template-columns:repeat(auto-fit,minmax(132px,1fr));gap:var(--space-4) 18px;' },
      cell('Last 7 days', fmt(weekNow), paceText, paceColor || null,
        'Everything spent in the last seven days, today included.'),
      cell('Biggest buy', biggest ? fmt(biggest.amount) : '-',
        biggest ? `${biggest.details || categoryLabel(biggest.category)}, ${friendlyDate(biggest.date)}`
          : spends.length ? '' : 'nothing spent yet',
        biggest ? 'var(--negative)' : null,
        'The largest single expense this month.'),
      cell('Savings rate', rate === null ? '-' : `${rate}%`,
        income > 0 ? `${fmt(spent)} of ${fmt(income)} in` : 'no income recorded this month',
        rate === null ? null : rate >= 0 ? 'var(--positive)' : 'var(--negative)',
        'Share of this month\u2019s income that was not spent.'),
      cell('No-spend days', monthRows.length ? `${noSpendDays} of ${elapsed}` : '-',
        monthRows.length ? 'days this month with nothing spent' : 'nothing logged yet',
        null,
        'Days this month on which nothing at all was spent.'),
      cell('Total spent', fmt(allSpent),
        allSpends.length ? `${fmt(spent)} budget + ${fmt(allSpent - spent)} excluded` : 'nothing spent',
        'var(--ink)',
        'Everything spent this month, including excluded transactions and savings.'),
    ),
  );
}

/**
 * Above 960px the dashboard is a two-column grid and DOM order IS reading
 * order, so a run of column cards with an ODD count ends with one card alone
 * and a whole column beside it  measured at 1440px, 462px of empty page next
 * to the Upcoming card, and again beside Bank account balances on a fresh
 * ledger. A card that spans both columns ends a run (the hero, the pulse, any
 * alert, the category/recent grid); every run left odd hands its LAST card the
 * full row, which is what the layout already does with a lone hero. Class-only,
 * so it is a no-op below 960px where there is one column to fill.
 */
function closeOddDashboardRows(screen) {
  const spans = el => el.classList.contains('dashboard-hero')
    || el.classList.contains('financial-pulse')
    || el.classList.contains('dashboard-full')
    || el.classList.contains('dashboard-grid')
    || el.getAttribute('role') === 'alert';
  let run = [];
  const flush = () => {
    if (run.length % 2 === 1) run[run.length - 1].classList.add('dashboard-full');
    run = [];
  };
  for (const child of Array.from(screen.children)) {
    if (spans(child)) flush(); else run.push(child);
  }
  flush();
}

function catBarGradient(catId) {
  const map = {
    gro: 'var(--accent)',
    travel: 'color-mix(in srgb, var(--accent) 72%, var(--ink))',
    rent: 'color-mix(in srgb, var(--accent) 50%, var(--bg))',
    GC: 'color-mix(in srgb, var(--accent) 30%, var(--bg))',
    misc: 'var(--muted)',
  };
  return map[catId] || 'var(--bar-soft)';
}

/** Inline SVG icons for empty states. Returns an HTML string suitable for innerHTML. */
function emptySVG(kind) {
  const icons = {
    receipt: '<svg width="40" height="40" viewBox="0 0 40 40" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><rect x="8" y="4" width="24" height="32" rx="2" stroke="currentColor" stroke-width="1.5"/><line x1="14" y1="12" x2="26" y2="12" stroke="currentColor" stroke-width="1.2"/><line x1="14" y1="18" x2="22" y2="18" stroke="currentColor" stroke-width="1.2"/><line x1="14" y1="24" x2="24" y2="24" stroke="currentColor" stroke-width="1.2"/></svg>',
    chart: '<svg width="40" height="40" viewBox="0 0 40 40" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><rect x="6" y="22" width="7" height="14" rx="1" stroke="currentColor" stroke-width="1.5"/><rect x="16" y="12" width="7" height="24" rx="1" stroke="currentColor" stroke-width="1.5"/><rect x="26" y="6" width="7" height="30" rx="1" stroke="currentColor" stroke-width="1.5"/></svg>',
    coin: '<svg width="40" height="40" viewBox="0 0 40 40" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><circle cx="20" cy="20" r="14" stroke="currentColor" stroke-width="1.5"/><circle cx="20" cy="20" r="10" stroke="currentColor" stroke-width="1.2"/><text x="20" y="24" text-anchor="middle" font-family="Space Grotesk,sans-serif" font-size="12" fill="currentColor">€</text></svg>',
    search: '<svg width="40" height="40" viewBox="0 0 40 40" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><circle cx="18" cy="18" r="10" stroke="currentColor" stroke-width="1.5"/><line x1="25.5" y1="25.5" x2="34" y2="34" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
  };
  return icons[kind] || '';
}

/** Create an empty-state icon span with the SVG rendered via innerHTML. */
function emptyIcon(kind) {
  const span = $('span', { class: 'empty-icon' });
  span.innerHTML = emptySVG(kind);
  return span;
}

/**
 * Empty state (uispace "empty" idea, rebuilt plainly): an icon tile, a title,
 * one line of copy and at most one action. Real, specific words only - no
 * placeholder. `compact` fits an empty panel inside a card; the default is a
 * card-sized state. The card wrapper keeps the `.empty-state` class the print
 * and Insights rules already key on.
 */
function emptyState({ icon = 'receipt', title = '', blurb = '', actionLabel = null, actionHref = null, onAction = null, compact = false } = {}) {
  const iconEl = emptyIcon(icon);
  iconEl.classList.add('es-icon');
  const action = actionLabel && actionHref
    ? $('a', { href: actionHref, class: 'btn btn-ghost es-action' }, actionLabel)
    : actionLabel && typeof onAction === 'function'
      ? $('button', { type: 'button', class: 'btn btn-ghost es-action', onClick: onAction }, actionLabel)
      : null;
  return $('div', { class: `es${compact ? ' is-compact' : ''}` },
    iconEl,
    title ? $('div', { class: 'es-title' }, title) : null,
    blurb ? $('div', { class: 'es-blurb' }, blurb) : null,
    action,
  );
}

function emptyStateCard({ icon = 'receipt', title, blurb, actionLabel = null, actionHref = null }) {
  return $('div', { class: 'card empty-state es-card' },
    emptyState({ icon, title, blurb, actionLabel, actionHref }),
  );
}

/** Read the definition of one KPI. A real dialog rather than a hover-only
 *  title: touch screens have no hover, and Escape/backdrop/Close all dismiss
 *  it through the same pattern every other modal in the app uses. */
function openStatInfo(label, hint, opener) {
  if (!hint) return;
  const bg = modalBackdrop(() => close);
  const modal = $('div', {
    class: 'modal stat-info-modal', role: 'dialog', 'aria-modal': 'true',
    'aria-label': `About ${label}`, tabindex: '-1', style: 'max-width:400px;',
  });
  const close = () => {
    document.removeEventListener('keydown', onEsc, true);
    bg.remove();
    if (opener && opener.isConnected) opener.focus({ preventScroll: true });
  };
  const onEsc = (ev) => {
    if (ev.key === 'Escape') { if (!isTopModal(bg)) return; ev.preventDefault(); close(); }
  };
  document.addEventListener('keydown', onEsc, true);
  modal.append(
    $('div', { style: 'display:flex;justify-content:space-between;align-items:flex-start;gap:var(--space-3);margin-bottom:10px;' },
      $('h2', { style: 'font-family:"Space Grotesk","Space Grotesk Fallback","Space Grotesk Fallback Roboto","Space Grotesk Fallback DejaVu",sans-serif;font-weight:400;font-size:var(--text-xl);line-height:1.25;margin:0;' }, label),
      $('button', { type: 'button', class: 'btn-link', onClick: close, 'aria-label': 'Close' }, 'Close'),
    ),
    $('p', { class: 'muted', style: 'font-size:var(--text-md);line-height:1.6;margin:0;overflow-wrap:anywhere;' }, hint),
  );
  bg.appendChild(modal);
  document.body.appendChild(bg);
}

function stat(label, value, color, hint, note) {
  const infoBtn = hint ? $('button', {
    type: 'button', class: 'stat-info-btn', 'aria-label': `About ${label}`, title: `About ${label}`,
    onClick: () => openStatInfo(label, hint, infoBtn),
  }, iconSpan('info', 'sm')) : null;
  return $('div', null,
    // The title stays as the no-JS hover fallback; the button opens the same
    // hint as a readable dialog on click, tap, Enter or Space.
    $('div', { class: 'eyebrow', title: hint || null, style: hint ? 'cursor:help;' : null },
      label,
      infoBtn,
    ),
    $('div', { class: 'display-num' + (typeof value === 'string' ? ' countup' : ''), 'data-countup-key': typeof value === 'string' ? `stat-${label}` : null, style: `font-size:${isNarrow() ? '18px' : '22px'};margin-top:var(--space-1);${color ? `color:${color};` : ''}` }, value),
    note ? $('div', { class: 'stat-note' }, note) : null,
  );
}

// ---------- cash widget ----------
// The one active window-scroll handler that hides the cash breakdown tooltip
// on scroll; re-renders swap it out instead of stacking duplicates.
let cashTipScrollHandler = null;
function cashWidget() {
  const coins = { ...COINS_DEFAULT, ...(state.settings.coins || {}) };
  const total = computeCashTotal(coins);
  const tipLines = COINS.filter(c => coins[String(c.val)] > 0).map(c =>
    `${coins[String(c.val)]} × ${c.label} = ${fmt(coins[String(c.val)] * c.val)}`
  );
  const hasAny = tipLines.length > 0;

  let tipTimeout;
  const wrapper = $('button', { type: 'button', class: 'dash-context-item dash-context-btn', title: 'Open the cash breakdown' },
    $('span', { class: 'dash-context-label' }, 'Cash'),
    $('span', { class: 'display-num dash-context-value', style: `color:${total > 0 ? 'var(--ink)' : 'var(--muted)'};` }, fmt(total)),
  );

  // The breakdown tooltip is body-attached and fixed-positioned so the hero's
  // overflow:hidden can't clip it, and aligned to the widget's edges instead
  // of centered over the card (where it covered the balance number).
  const oldTip = document.querySelector('.cash-tip');
  if (oldTip) {
    clearTimeout(tipTimeout);
    if (cashTipScrollHandler) {
      window.removeEventListener('scroll', cashTipScrollHandler);
      cashTipScrollHandler = null;
    }
    oldTip.remove();
  }
  if (hasAny) {
    const tip = $('div', { class: 'cash-tip', role: 'tooltip', 'aria-hidden': 'true', style: 'position:fixed;padding:var(--space-3) var(--space-4);background:var(--ink);color:var(--bg);border-radius:var(--radius-lg);font-size:var(--text-xs);line-height:1.7;white-space:nowrap;pointer-events:none;opacity:0;transition:opacity .15s;z-index:200;box-shadow:var(--tip-shadow);' },
      ...tipLines.map(l => $('div', null, l)),
      $('div', { style: 'margin-top:6px;padding-top:6px;border-top:1px solid var(--on-dark-border);font-weight:600;' }, `Total: ${fmt(total)}`),
    );
    document.body.appendChild(tip);
    const positionTip = () => {
      const r = wrapper.getBoundingClientRect();
      const tipW = tip.offsetWidth, tipH = tip.offsetHeight;
      // Right edge of the tip aligns with the right edge of the widget, but
      // never let it drift off either side of the viewport (a nowrap tip can
      // be wider than the space left of the widget on narrow screens).
      const left = Math.max(8, Math.min(Math.round(r.right - tipW), window.innerWidth - tipW - 8));
      tip.style.left = `${left}px`;
      // Prefer opening below; flip above when there isn't room on screen.
      const below = r.bottom + 8;
      tip.style.top = `${below + tipH <= window.innerHeight - 8 ? below : Math.max(8, r.top - tipH - 8)}px`;
    };
    const showTip = () => { positionTip(); tip.style.opacity = '1'; tip.setAttribute('aria-hidden', 'false'); };
    const hideTip = () => { tip.style.opacity = '0'; tip.setAttribute('aria-hidden', 'true'); };
    wrapper.addEventListener('mouseenter', () => { clearTimeout(tipTimeout); showTip(); });
    wrapper.addEventListener('mouseleave', () => { tipTimeout = setTimeout(hideTip, 150); });
    wrapper.addEventListener('focus', () => { clearTimeout(tipTimeout); showTip(); });
    wrapper.addEventListener('blur', () => { clearTimeout(tipTimeout); hideTip(); });
    // Scrolling moves the widget away from under the cursor - never leave the
    // tip floating at a stale position. The handler is module-level so a
    // re-render removes the previous one instead of stacking duplicates.
    cashTipScrollHandler = () => { if (tip.style.opacity === '1') hideTip(); };
    window.addEventListener('scroll', cashTipScrollHandler, { passive: true });
  }

  wrapper.addEventListener('click', () => openCashEditor());

  return wrapper;
}

/** Tesco paper vouchers widget - the euro amount on hand next to Cash. Click
 *  to edit. It never feeds into any balance; over the notice threshold it
 *  turns red and a persistent alert card appears on the dashboard. */
function voucherWidget() {
  const amount = voucherAmount();
  // Present at €0.00, not hidden by it. It used to vanish when the tally was
  // zero  on a phone that left no sign the feature existed at all (the pill is
  // the only place this figure appears on the dashboard), and "not there" read
  // as "not supported" rather than "nothing recorded". A muted €0.00 says which
  // of the two it is, and stays the way into the editor.
  const over = amount > voucherLimit();
  const wrapper = $('button', { type: 'button', class: 'dash-context-item dash-context-btn', title: 'Tesco paper vouchers - click to edit' },
    $('span', { class: 'dash-context-label' }, 'Vouchers'),
    $('span', { class: 'display-num dash-context-value', style: `color:${over ? 'var(--negative)' : amount > 0 ? 'var(--ink)' : 'var(--muted)'};` }, fmt(amount)),
  );
  wrapper.addEventListener('click', () => openVoucherEditor());
  return wrapper;
}

// ---------- modal: manage all recurring ----------
// The dashboard card only lists rules whose next occurrence falls within the
// current month; this modal lists every rule regardless of when it is next
// due, sorted by next occurrence, with edit/remove/new in one place.
// ---------- modal: payment methods ----------
// Add, remove and restore the methods every picker offers. Two rules make this
// safe to use freely, and both exist because the alternative loses money data:
//   1. A built-in cannot be deleted, only hidden. The Balances screen keys a
//      row, a checkpoint series and the account math to 'AIB'/'Revolut'/'RS',
//      the gift-card totals to 'TG'/'LG'/'AG' and the budget filters to 'RS',
//      so removing one would leave those features pointing at nothing.
//   2. Removing anything is a tombstone (settings.methodHidden), never a
//      deletion. validateEntry DROPS an entry whose method storage.js does not
//      know, so a delete that really removed the id would delete that entry the
//      next time the document loaded  and the list a cloud merge unions by id
//      would resurrect it anyway. A tombstone keeps the id valid, keeps history
//      named, and travels both ways (see storage.js / sync-merge.js).
//   3. Hiding takes the method out of the lists too - the pickers and the
//      balance rows on the dashboard and Balances - while the account math
//      keeps counting it. Money is not deleted when a row stops being drawn.
function openMethodManager() {
  const bg = modalBackdrop(() => close);
  const modal = $('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Payment methods', tabindex: '-1', style: 'max-width:520px;display:flex;flex-direction:column;max-height:88vh;' });
  bg.appendChild(modal);
  document.body.appendChild(bg);

  const close = () => { document.removeEventListener('keydown', onEsc, true); bg.remove(); render(); };
  const onEsc = (ev) => { if (ev.key === 'Escape') { if (!isTopModal(bg)) return; ev.preventDefault(); close(); } };
  document.addEventListener('keydown', onEsc, true);

  // How many records name each method  entries, plus a recurring bill, which
  // names one too and would lose its selection if the method went away. This is
  // what the row uses to say whether removing it touches anything.
  const usage = new Map();
  const bump = (id) => usage.set(id, (usage.get(id) || 0) + 1);
  for (const entry of state.entries) bump(entry.method);
  for (const rec of (state.settings.recurring || [])) bump(rec.method);
  const usageText = (id) => {
    const n = usage.get(id) || 0;
    return n === 0 ? 'not used yet' : `used by ${n} record${n === 1 ? '' : 's'}`;
  };
  const isBase = (id) => METHODS.some(m => m.id === id);
  const isRemoved = (id) => (state.settings.methodHidden || {})[id] === true;

  const nameInput = $('input', { type: 'text', placeholder: 'e.g. Credit Union, Apple Pay', 'aria-label': 'New method name', autocomplete: 'off', maxlength: '40', style: 'flex:1;min-width:0;' });
  const addError = $('div', { class: 'muted', style: 'font-size:var(--text-xs);margin-top:var(--space-1);min-height:14px;' }, '');
  function addMethod() {
    const raw = nameInput.value.trim();
    if (!raw) { addError.textContent = 'Enter a name for the method.'; nameInput.focus(); return; }
    if (everyMethod().some(m => m.label.toLowerCase() === raw.toLowerCase())) {
      addError.textContent = 'That method already exists.';
      nameInput.focus();
      return;
    }
    addError.textContent = '';
    let id = raw.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'method';
    if (everyMethod().some(m => m.id.toLowerCase() === id.toLowerCase())) id = `${id}-${uid().slice(-3)}`;
    if (!state.settings.customMethods) state.settings.customMethods = [];
    state.settings.customMethods.push({ id, label: raw });
    // Offered immediately: a name the user just typed is not something a stale
    // flag for the same slug gets to keep out of the pickers. Written as an
    // explicit false for the reason setRemoved() gives.
    if (state.settings.methodHidden?.[id]) {
      state.settings.methodHidden = { ...state.settings.methodHidden, [id]: false };
    }
    updateAllowedMethods(everyMethod().map(m => m.id));
    trackAction(() => { state.settings.customMethods = state.settings.customMethods.filter(m => m.id !== id); persist(); }, `Added method "${raw}"`);
    persist();
    nameInput.value = '';
    toast(`Added method "${raw}".`);
    refresh();
  }
  nameInput.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') { ev.preventDefault(); addMethod(); }
  });

  function setRemoved(id, removed) {
    const before = { ...(state.settings.methodHidden || {}) };
    // `false`, never a deleted key: the cloud merge is a per-key spread, which
    // can overwrite a key but cannot remove one, so a restore written as an
    // absence would lose to the other device's `true` on every sync and the
    // method would come back hidden on its own (see normalizeMethodHidden).
    state.settings.methodHidden = { ...before, [id]: removed };
    // Nothing about which ids are VALID changes here (a removed method stays
    // valid so its history survives), but a stale id in the allowed set is the
    // one way storage.js could accept something it should not.
    updateAllowedMethods(everyMethod().map(m => m.id));
    persist();
    refresh();
    return before;
  }

  const rowFor = (method) => {
    const removed = isRemoved(method.id);
    const n = usage.get(method.id) || 0;
    const verb = removed ? 'Restore' : (isBase(method.id) ? 'Hide' : 'Delete');
    return $('div', { style: 'display:flex;align-items:center;gap:10px;padding:10px var(--space-3);border:1px solid var(--line);border-radius:var(--radius-lg);background-color:color-mix(in srgb, var(--card) 92%, transparent);' },
      $('div', { style: `min-width:0;flex:1;${removed ? 'opacity:0.6;' : ''}` },
        $('div', { style: 'font-size:var(--text-sm);font-weight:500;line-height:1.35;overflow-wrap:anywhere;' }, method.label),
        $('div', { class: 'muted', style: 'font-size:var(--text-xs);margin-top:2px;overflow-wrap:anywhere;' },
          `${isBase(method.id) ? 'Built-in' : 'Your own'}, ${usageText(method.id)}`),
      ),
      $('button', { type: 'button', class: 'btn-link', 'aria-label': `${verb} ${method.label}`, style: `font-size:var(--text-xs);min-height:44px;flex-shrink:0;${removed || isBase(method.id) ? '' : 'color:var(--negative);'}`, onClick: () => {
        const before = setRemoved(method.id, !removed);
        if (removed) {
          trackAction(() => { state.settings.methodHidden = before; persist(); }, `Restored method "${method.label}"`);
          toast(`Restored "${method.label}".`);
        } else {
          trackAction(() => { state.settings.methodHidden = before; persist(); }, `Removed method "${method.label}"`);
          // Say what a delete of a used method actually does, at the moment it
          // is asked for: the records keep it, the lists lose it.
          toast(n === 0 ? `Deleted "${method.label}".`
            : `Removed "${method.label}"  ${n} record${n === 1 ? '' : 's'} still name${n === 1 ? 's' : ''} it.`);
        }
      } }, verb));
  };

  // Fun income lives here, beside the other ways money moves between accounts.
  const funSlot = $('div', { style: 'margin-bottom:var(--space-3);' });
  const drawFunSlot = () => {
    const pct = funIncomeRateOn(today());
    funSlot.textContent = '';
    funSlot.appendChild($('button', { type: 'button', class: 'btn btn-ghost', style: 'width:100%;display:flex;align-items:center;justify-content:space-between;gap:var(--space-3);text-align:left;', onClick: () => openFunIncomeSettings(drawFunSlot) },
      $('span', { style: 'display:flex;flex-direction:column;min-width:0;' },
        $('span', { style: 'font-weight:600;' }, 'Fun income'),
        $('span', { class: 'muted', style: 'font-size:var(--text-xs);margin-top:2px;' }, `${pct}% of income set aside for Revolut Savings`)),
      $('span', { class: 'muted', style: 'font-size:var(--text-xs);flex-shrink:0;' }, 'Change'),
    ));
  };
  drawFunSlot();
  const listEl = $('div', { style: 'overflow-y:auto;flex:1;min-height:0;margin:0 -4px;padding:0 var(--space-1);display:flex;flex-direction:column;gap:var(--space-2);' });
  const refresh = () => {
    listEl.textContent = '';
    const offered = everyMethod().filter(m => !isRemoved(m.id));
    const removed = everyMethod().filter(m => isRemoved(m.id));
    for (const method of offered) listEl.appendChild(rowFor(method));
    if (removed.length) {
      listEl.appendChild($('div', { class: 'eyebrow', style: 'margin-top:10px;' }, 'Hidden'));
      for (const method of removed) listEl.appendChild(rowFor(method));
    }
    // Keep the page beneath the modal in step: the pickers it just changed are
    // re-rendered by close(), but the corner dock is redrawn now.
    refreshCornerDock();
  };

  modal.append(
    $('div', { style: 'display:flex;justify-content:space-between;align-items:flex-start;gap:var(--space-3);margin-bottom:14px;' },
      $('div', null,
        $('h2', { style: 'font-family:"Space Grotesk","Space Grotesk Fallback","Space Grotesk Fallback Roboto","Space Grotesk Fallback DejaVu",sans-serif;font-weight:400;font-size:var(--text-xl);margin:0;' }, 'Payment methods'),
        $('div', { class: 'muted', style: 'font-size:var(--text-xs);margin-top:var(--space-1);line-height:1.45;' },
          'What the entry form offers and what the Balances screen lists. Removing a method hides it from the entry form; accounts and gift cards also leave Balances. Records you already saved keep it.'),
      ),
      $('button', { type: 'button', class: 'btn-link', onClick: close, 'aria-label': 'Close' }, 'Close'),
    ),
    $('div', { style: 'display:flex;gap:var(--space-2);align-items:center;' }, nameInput,
      $('button', { type: 'button', class: 'btn btn-ghost', style: 'flex-shrink:0;', onClick: addMethod }, 'Add')),
    addError,
    funSlot,
    listEl,
  );
  refresh();
  // The add field is the reason this modal is opened; focus it so a method can
  // be typed without a second tap.
  queueMicrotask(() => { if (nameInput.isConnected) nameInput.focus(); });
}

function openRecurringManager() {
  const bg = modalBackdrop(() => close);
  const modal = $('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Manage recurring transactions', tabindex: '-1', style: 'max-width:560px;display:flex;flex-direction:column;max-height:88vh;' });
  // The editor is an inline state of this one dialog, not a second modal.
  let view = 'list';
  let returnToList = () => {};
  bg.appendChild(modal);
  document.body.appendChild(bg);

  const close = () => { document.removeEventListener('keydown', onEsc, true); bg.remove(); render(); };
  const onEsc = (ev) => {
    if (ev.key !== 'Escape') return;
    if (!isTopModal(bg)) return;
    ev.preventDefault();
    if (view === 'form') { returnToList(); return; }
    close();
  };
  document.addEventListener('keydown', onEsc, true);

  const listEl = $('div', { style: 'overflow-y:auto;flex:1;min-height:0;margin:0 -4px;padding:0 var(--space-1);' });
  const emptyState = () => $('div', { class: 'muted', style: 'font-size:var(--text-sm);padding:var(--space-6) var(--space-1);text-align:center;' },
    'No recurring transactions yet. Add rent, subscriptions, or paydays.',
  );

  const freqLabel = (r) => frequencyLabel(r.frequency, r.dayOfMonth);
  const rowFor = (r) => {
    const d = daysUntil(r.nextDate);
    const overdue = d < 0;
    const dueSoon = !overdue && d <= 7;
    const narrow = isNarrow();
    return $('div', { style: `display:flex;flex-direction:${narrow ? 'column' : 'row'};align-items:${narrow ? 'stretch' : 'center'};justify-content:space-between;gap:${narrow ? '12px' : '10px'};padding:${narrow ? '14px' : '12px 14px'};border:1px solid var(--line);border-radius:var(--radius-lg);margin-bottom:${narrow ? '10px' : '8px'};background-color:color-mix(in srgb, var(--card) 92%, transparent);` },
      $('div', { style: `display:flex;align-items:${narrow ? 'flex-start' : 'center'};gap:${narrow ? '8px' : '4px'};min-width:0;flex:1;` },
        $('span', { style: `display:inline-block;width:7px;height:7px;border-radius:50%;background:${overdue ? 'var(--negative)' : dueSoon ? 'var(--accent)' : 'var(--muted)'};flex-shrink:0;margin-top:${narrow ? '6px' : '0'};` }),
        $('div', { style: 'min-width:0;flex:1;' },
          $('div', { style: `font-weight:500;font-size:${narrow ? '14px' : '13px'};line-height:1.35;${narrow ? '' : 'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;'}` }, r.details),
          $('div', { class: 'muted', style: `font-size:var(--text-xs);margin-top:${narrow ? '4px' : '2px'};line-height:1.45;${narrow ? '' : 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;'}` },
            `${r.method}, ${freqLabel(r)}, next ${friendlyDate(r.nextDate)}${overdue ? ` (${Math.abs(d)}d overdue)` : d === 0 ? ' (today)' : dueSoon ? ` (in ${d}d)` : ''}`,
          ),
        ),
      ),
      $('div', { style: `display:flex;align-items:center;gap:var(--space-2);flex-shrink:0;${narrow ? 'padding-left:15px;' : ''}` },
        $('span', { class: 'display-num', style: `font-size:${narrow ? '15px' : '13px'};color:${r.type === 'credit' ? 'var(--positive)' : 'var(--negative)'};${narrow ? 'flex:1 1 auto;text-align:left;' : ''}` }, (r.type === 'credit' ? '+' : '') + fmt(r.amount)),
        $('button', { type: 'button', 'aria-label': `Edit ${r.details}`, title: 'Edit', style: `width:${narrow ? '34px' : '28px'};height:${narrow ? '34px' : '28px'};border:1px solid var(--line);border-radius:var(--radius-card);background:transparent;color:var(--muted);cursor:pointer;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;`, onClick: (ev) => { ev.stopPropagation(); showForm(r); } }, iconSpan('pencil', 'sm')),
        (() => {
          // The row stays on screen for the window: the action is applied at
          // once, the row's own × becomes Cancel, and only the commit removes
          // the line. A cancel restores the stored schedule without a repaint,
          // so the control the reader is pressing cannot disappear under them.
          const removeBtn = $('button', { type: 'button', class: 'rec-remove tu-btn', 'aria-label': `Remove ${r.details}`, title: 'Remove' }, '×');
          let removed = null;
          TimeUndo.mount(removeBtn, {
            seconds: 6,
            onStart: (ev) => {
              ev.stopPropagation();
              removed = state.settings.recurring.filter(x => x.id === r.id);
              state.settings.recurring = state.settings.recurring.filter(x => x.id !== r.id);
              persist();
              return true;
            },
            onCancel: () => {
              if (!removed) return;
              state.settings.recurring.push(...removed);
              removed = null;
              persist();
            },
            onCommit: () => {
              removed = null;
              if (listEl.isConnected) refresh();
            }
          });
          return removeBtn;
        })(),
      ),
    );
  };

  const refresh = () => {
    const list = [...(state.settings.recurring || [])].sort((a, b) => a.nextDate.localeCompare(b.nextDate));
    listEl.textContent = '';
    if (list.length === 0) listEl.appendChild(emptyState());
    else for (const r of list) listEl.appendChild(rowFor(r));
    countEl.textContent = String(list.length);
    // Keep the corner in sync on the page beneath the modal (remove/edit here
    // update the undo slot without a full re-render).
    refreshCornerDock();
  };

  const countEl = $('span', { class: 'pill', style: 'border-color:transparent;font-size:var(--text-xs);flex-shrink:0;' });

  const modalHeader = $('div', { style: 'display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;flex-shrink:0;' },
    $('div', { style: ROW_10 },
      $('h2', { style: 'font-family:"Space Grotesk","Space Grotesk Fallback","Space Grotesk Fallback Roboto","Space Grotesk Fallback DejaVu",sans-serif;font-weight:400;font-size:var(--text-2xl);' }, 'Recurring'),
      countEl,
    ),
    $('button', { type: 'button', class: 'btn-link', onClick: close, 'aria-label': 'Close' }, 'Close'),
  );
  const modalFooter = $('div', { style: 'display:flex;justify-content:flex-end;gap:var(--space-2);margin-top:14px;padding-top:14px;border-top:1px solid var(--line);flex-shrink:0;' },
    $('button', { type: 'button', class: 'btn btn-primary', onClick: () => showForm(null) }, '+ New recurring'),
  );

  function showForm(existing) {
    view = 'form';
    modal.setAttribute('aria-label', existing ? 'Edit recurring transaction' : 'New recurring transaction');
    const form = buildRecurringForm(existing, {
      closeLabel: 'Back',
      onCancel: () => returnToList(),
      onDone: () => { returnToList(); render(); },
    });
    modal.replaceChildren(form.node);
    queueMicrotask(() => form.focus());
  }

  returnToList = () => {
    view = 'list';
    modal.setAttribute('aria-label', 'Manage recurring transactions');
    modal.replaceChildren(modalHeader, listEl, modalFooter);
    refresh();
    queueMicrotask(() => modal.focus());
  };

  returnToList();
}

function ordinal(n) {
  const s = ['th', 'st', 'nd', 'rd'], v = n % 100;
  return s[(v - 20) % 10] || s[v] || s[0];
}

// ---------- modal: new recurring ----------
function openNewRecurring(existing = null) {
  const bg = modalBackdrop(() => close);
  const modal = $('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': existing ? 'Edit recurring transaction' : 'New recurring transaction', tabindex: '-1', style: 'max-width:480px;' });
  bg.appendChild(modal);
  document.body.appendChild(bg);

  const close = () => { document.removeEventListener('keydown', onEsc, true); bg.remove(); };
  const onEsc = (ev) => { if (ev.key === 'Escape') { if (!isTopModal(bg)) return; ev.preventDefault(); close(); } };
  document.addEventListener('keydown', onEsc, true);

  const form = buildRecurringForm(existing, { onCancel: close, onDone: () => { close(); render(); } });
  modal.appendChild(form.node);
  queueMicrotask(() => form.focus());
}

// The form is shared by the standalone modal and the recurring manager's
// inline editor state, so the manager never opens a second modal on top.
function buildRecurringForm(existing = null, { closeLabel = 'Close', onCancel = () => {}, onDone = () => {} } = {}) {
  const data = existing
    ? { type: existing.type, details: existing.details, amount: String(existing.amount), method: existing.method, category: existing.category, frequency: existing.frequency, dayOfMonth: existing.dayOfMonth, note: existing.note || '' }
    : { type: 'expense', details: '', amount: '', method: 'AIB', category: 'gro', frequency: 'monthly', dayOfMonth: 1, note: '' };
  const node = $('div', { class: 'recurring-form', style: 'display:flex;flex-direction:column;min-height:0;flex:1;overflow-y:auto;' });

  const typeTabs = $('div', { style: 'display:flex;gap:0;margin-bottom:var(--space-5);border:1px solid var(--line);border-radius:var(--radius-card);overflow:hidden;' });
  let activeTypeBtn;
  function typeBtn(label, type) {
    const active = data.type === type;
    const btn = $('button', { type: 'button', style: `flex:1;padding:var(--space-2) 0;font-size:var(--text-xs);cursor:pointer;border:none;background:${active ? 'var(--ink)' : 'transparent'};color:${active ? 'var(--bg)' : 'var(--muted)'};transition:background .15s;`, onClick: function() {
      data.type = type;
      if (activeTypeBtn) { activeTypeBtn.style.background = 'transparent'; activeTypeBtn.style.color = 'var(--muted)'; }
      this.style.background = 'var(--ink)'; this.style.color = 'var(--bg)';
      activeTypeBtn = this;
      catRow.style.display = data.type === 'credit' ? 'none' : '';
    } }, label);
    if (active) activeTypeBtn = btn;
    return btn;
  }
  typeTabs.append(typeBtn('Expense', 'expense'), typeBtn('Income', 'credit'));

  const amtInput = $('input', { type: 'text', inputmode: 'decimal', placeholder: '0.00', 'aria-label': 'Amount', onInput: (e) => data.amount = e.target.value });
  const descInput = $('input', { type: 'text', placeholder: 'e.g. Rent, Netflix', 'aria-label': 'Description', onInput: (e) => data.details = e.target.value });
  // data-glide turns these into GlideSelect chips; the <select> is still the
  // control the sheet reads, which is why its onChange above stays untouched.
  const methodSel = $('select', { 'aria-label': 'Method', 'data-glide': true, 'data-glide-menu-width': '240', onChange: (e) => data.method = e.target.value },
    ...methodPickerIds(data.method).map(id => $('option', { value: id }, methodLabel(id))),
  );
  const catSel = $('select', { 'aria-label': 'Category', 'data-glide': true, 'data-glide-menu-width': '240', onChange: (e) => data.category = e.target.value },
    ...allCategories().map(c => $('option', { value: c.id }, c.label)),
  );
  const catRow = $('div', { style: 'margin-bottom:14px;' },
    $('label', { class: 'eyebrow', style: 'display:block;margin-bottom:var(--space-1);' }, 'Category'),
    catSel,
  );
  const freqSel = $('select', { 'aria-label': 'Frequency', 'data-glide': true, 'data-glide-menu-width': '180', onChange: (e) => { data.frequency = e.target.value; dayLabel.textContent = freqDayLabel(e.target.value); } },
    $('option', { value: 'monthly', selected: '' }, 'Monthly'),
    $('option', { value: 'weekly' }, 'Weekly'),
    $('option', { value: 'fortnightly' }, 'Fortnightly'),
    $('option', { value: 'yearly' }, 'Yearly'),
    $('option', { value: 'daily' }, 'Daily'),
  );
  // Month-anchored schedules land ON a day of the month; day-anchored ones
  // start on a day and then step. The row stays for both  a daily bill still
  // needs to know which day its run starts from  but it says which it means.
  const freqDayLabel = (freq) => (freq === 'monthly' || freq === 'yearly') ? 'Day of month' : 'Start day';
  const dayLabel = $('span', null, 'Day of month');
  // The day is a number in a small range, not a list to scroll: the stepper
  // owns the value the form reads and leaves the frequency picker untouched.
  const dayHost = $('div', { class: 'stp-host' });
  if (window.Stepper) {
    Stepper.mount(dayHost, {
      value: data.dayOfMonth,
      min: 1,
      max: 31,
      label: 'Day',
      unit: 'day',
      onChange: (n) => { data.dayOfMonth = n; }
    });
  }
  const noteInput = $('input', { type: 'text', placeholder: 'optional', 'aria-label': 'Note', onInput: (e) => data.note = e.target.value });

  // Prefill for edit mode
  if (existing) {
    amtInput.value = data.amount;
    descInput.value = data.details;
    methodSel.value = data.method;
    catSel.value = data.category;
    freqSel.value = data.frequency;
    noteInput.value = data.note || '';
    dayLabel.textContent = freqDayLabel(data.frequency);
    catRow.style.display = data.type === 'credit' ? 'none' : '';
  }

  node.appendChild($('div', { style: 'display:flex;justify-content:space-between;align-items:center;margin-bottom:var(--space-2);' },
    $('h2', { style: 'font-family:"Space Grotesk","Space Grotesk Fallback","Space Grotesk Fallback Roboto","Space Grotesk Fallback DejaVu",sans-serif;font-weight:400;font-size:var(--text-2xl);' }, existing ? 'Edit recurring' : 'New recurring'),
    $('button', { type: 'button', class: 'btn-link', onClick: onCancel, 'aria-label': closeLabel }, closeLabel),
  ));
  node.appendChild(typeTabs);

  const fields = [
    ['Amount', amtInput],
    ['Description', descInput],
    ['Method', methodSel],
    ['Frequency', freqSel],
    [dayLabel, dayHost],
    ['Note', noteInput],
  ];
  for (const [label, el] of fields) {
    node.appendChild($('div', { style: 'margin-bottom:14px;' },
      $('label', { class: 'eyebrow', style: 'display:block;margin-bottom:var(--space-1);' }, label),
      el,
    ));
  }
  node.appendChild(catRow);

  node.appendChild($('div', { style: 'display:flex;gap:var(--space-2);justify-content:flex-end;margin-top:var(--space-5);padding-top:var(--space-4);border-top:1px solid var(--line);' },
    $('button', { type: 'button', class: 'btn btn-ghost', onClick: onCancel }, 'Cancel'),
    $('button', { type: 'button', class: 'btn btn-primary', onClick: () => {
      const amt = parseAmount(data.amount);
      if (!Number.isFinite(amt) || amt <= 0) { toast('Enter a valid amount.'); return; }
      if (!data.details.trim()) { toast('Add a description.'); return; }
      const rec = {
        id: existing?.id || 'rec_' + uid(),
        type: data.type,
        details: data.details.trim(),
        amount: amt,
        method: data.method,
        category: data.category,
        frequency: data.frequency,
        dayOfMonth: data.dayOfMonth,
        nextDate: (existing && existing.frequency === data.frequency && existing.dayOfMonth === data.dayOfMonth)
          ? existing.nextDate
          : computeInitialNextDate(data.frequency, data.dayOfMonth),
        note: data.note?.trim() || '',
      };
      if (!state.settings.recurring) state.settings.recurring = [];
      if (existing) {
        const idx = state.settings.recurring.findIndex(r => r.id === existing.id);
        if (idx === -1) { toast('That recurring item no longer exists.'); onDone(); return; }
        const prev = { ...state.settings.recurring[idx] };
        state.settings.recurring[idx] = rec;
        trackAction(() => {
          state.settings.recurring = state.settings.recurring.map(r => r.id === existing.id ? prev : r);
          persist();
        }, `Edited recurring "${rec.details}"`);
        persist();
        toast(`Recurring "${rec.details}" updated.`);
      } else {
        state.settings.recurring.push(rec);
        trackAction(() => {
          state.settings.recurring = state.settings.recurring.filter(r => r.id !== rec.id);
          persist();
        }, `Removed recurring "${rec.details}"`);
        persist();
        toast(`Recurring "${rec.details}" added - next: ${friendlyDate(rec.nextDate)}`);
      }
      onDone();
    } }, 'Save'),
  ));

  return { node, focus: () => amtInput.focus() };
}

// ---------- modal: cash editor ----------
function openCashEditor() {
  const coins = { ...COINS_DEFAULT, ...(state.settings.coins || {}) };

  const bg = modalBackdrop(() => close);
  const modal = $('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Cash breakdown', tabindex: '-1', style: 'max-width:420px;' });
  bg.appendChild(modal);
  document.body.appendChild(bg);

  const close = () => { document.removeEventListener('keydown', onEsc, true); bg.remove(); render(); };
  const onEsc = (ev) => { if (ev.key === 'Escape') { if (!isTopModal(bg)) return; ev.preventDefault(); close(); } };
  document.addEventListener('keydown', onEsc, true);

  const totalEl = $('span', { class: 'display-num', style: 'font-size:var(--text-xl);' }, fmt(computeCashTotal(coins)));
  // The one repaint for the whole breakdown: every row's count and subtotal, the
  // total, and whether there is anything left for Clear all to clear. Three
  // places used to be refreshed ad hoc (each row updated the total itself), so a
  // control that moves every row at once had nowhere to say so.
  const rowRefreshers = [];
  const repaint = () => {
    for (const fn of rowRefreshers) fn();
    totalEl.textContent = fmt(computeCashTotal(coins));
    clearAll.disabled = COINS.every(c => !coins[String(c.val)]);
  };
  const rows = COINS.map(c => {
    const key = String(c.val);
    const countEl = $('span', { style: 'min-width:24px;text-align:center;font-weight:500;' }, String(coins[key]));
    // Per-row subtotal must live in a node we can refresh - computing it once
    // at render froze every row at €0.00 while only the total updated.
    const subEl = $('span', { class: 'muted', style: 'font-size:var(--text-xs);width:55px;text-align:right;' }, fmt(coins[key] * c.val));
    rowRefreshers.push(() => {
      countEl.textContent = String(coins[key]);
      subEl.textContent = fmt(coins[key] * c.val);
    });
    const decr = $('button', { type: 'button', style: 'width:28px;height:28px;border:1px solid var(--line);border-radius:var(--radius);background:transparent;cursor:pointer;font-size:var(--text-md);display:inline-flex;align-items:center;justify-content:center;', 'aria-label': `One fewer ${c.label}`, onClick: () => {
      if (coins[key] > 0) { coins[key]--; repaint(); }
    } }, '−');
    const incr = $('button', { type: 'button', style: 'width:28px;height:28px;border:1px solid var(--line);border-radius:var(--radius);background:transparent;cursor:pointer;font-size:var(--text-md);display:inline-flex;align-items:center;justify-content:center;', 'aria-label': `One more ${c.label}`, onClick: () => {
      coins[key]++; repaint();
    } }, '+');
    return $('div', { style: 'display:flex;align-items:center;justify-content:space-between;padding:var(--space-2) 0;border-bottom:1px solid var(--line);' },
      $('span', { style: 'font-size:var(--text-md);font-weight:500;width:50px;' }, c.label),
      $('div', { style: ROW_10 }, decr, countEl, incr),
      subEl,
    );
  });

  modal.appendChild($('div', { style: 'display:flex;justify-content:space-between;align-items:center;margin-bottom:var(--space-3);' },
    $('h2', { style: 'font-family:"Space Grotesk","Space Grotesk Fallback","Space Grotesk Fallback Roboto","Space Grotesk Fallback DejaVu",sans-serif;font-weight:400;font-size:var(--text-2xl);' }, 'Cash breakdown'),
    $('button', { type: 'button', class: 'btn-link', onClick: close, 'aria-label': 'Close' }, 'Close'),
  ));
  const coinList = $('div', { style: 'display:flex;flex-direction:column;margin-bottom:var(--space-3);' }, ...rows);
  modal.appendChild(coinList);
  modal.appendChild($('div', { style: 'display:flex;justify-content:space-between;align-items:center;padding-top:var(--space-3);border-top:1px solid var(--line);' },
    $('span', { class: 'eyebrow' }, 'Total'),
    totalEl,
  ));
  // Clearing every count is a draft action like the steppers: it moves the rows
  // and the total, and Save is still what writes a zero to the document. "Clear"
  // rather than "Reset", because a reset could be read as restoring a count.
  const clearAll = $('button', { type: 'button', class: 'btn btn-ghost', style: 'margin-right:auto;', 'aria-label': 'Clear every coin count', onClick: () => {
    // Disabling it once the last count goes is the honest state (there is
    // nothing left to clear), but a focused button that becomes disabled drops
    // the caret to the document  the keyboard's next Tab would restart from
    // the top of the modal. So the coin list takes the focus instead.
    const hadFocus = document.activeElement === clearAll;
    for (const c of COINS) coins[String(c.val)] = 0;
    repaint();
    if (hadFocus) coinList.querySelector('button')?.focus();
  } }, 'Clear all');
  repaint();

  modal.appendChild($('div', { style: 'display:flex;gap:var(--space-2);justify-content:flex-end;align-items:center;margin-top:18px;' },
    clearAll,
    $('button', { type: 'button', class: 'btn btn-ghost', onClick: close }, 'Cancel'),
    $('button', { type: 'button', class: 'btn btn-primary', onClick: () => {
      const total = computeCashTotal(coins);
      // What the document said before this count. A count is a guess about cash
      // on hand, and Clear all is one tap away from wiping it  so the save is
      // taken back from the toast that confirms it, which is the moment the user
      // sees the figure the hero now reads.
      const before = {
        coins: { ...(state.settings.coins || {}) },
        cashBase: state.settings.cashBase,
        coinsManual: state.settings.coinsManual,
      };
      const beforeCounts = { ...COINS_DEFAULT, ...before.coins };
      const countsChanged = COINS.some(c =>
        (Number(coins[String(c.val)]) || 0) !== (Number(beforeCounts[String(c.val)]) || 0));
      state.settings.coins = { ...coins };
      // Reconcile: pin the stored cash base so the home cash balance equals the
      // freshly counted coins, and stop auto-redistributing until the next cash
      // payment (which hands the calculator back control).
      state.settings.cashBase = roundMoney(total - sumCashDeltas());
      state.settings.coinsManual = true;
      persist();
      const undo = () => {
        state.settings.coins = { ...before.coins };
        state.settings.cashBase = before.cashBase;
        state.settings.coinsManual = before.coinsManual;
        persist();
        render();
      };
      // No Undo on a save that changed no count  a button that puts back what is
      // already there is noise on a toast that is only saying "saved".
      if (countsChanged) toast('Cash counts saved.', undo, 'Undo');
      else toast('Cash counts saved.');
      close();
    } }, 'Save'),
  ));

  queueMicrotask(() => modal.querySelector('button')?.focus());
}

// ---------- modal: Settings (currency and base pay) ----------
// Currency is the symbol shown beside money figures the user sets (the holiday
// Income KPI); base pay is the user's own hourly rate for that KPI. Leaving base
// pay blank saves 0, which the card reads as "not set" and prompts for.
function openSettings() {
  const opener = document.activeElement instanceof HTMLElement && !document.activeElement.closest('.menu-panel') ? document.activeElement : document.querySelector('.menu-trigger');
  const bg = modalBackdrop(() => close);
  const modal = $('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Settings', tabindex: '-1', style: 'max-width:420px;' });
  bg.appendChild(modal);
  stackModal(bg);
  const close = () => {
    document.removeEventListener('keydown', onEsc, true);
    bg.remove();
    render();
    flushNotices();
    requestAnimationFrame(() => (((opener && opener.isConnected) ? opener : document.querySelector('.menu-trigger'))?.focus({ preventScroll: true })));
  };
  const onEsc = (ev) => { if (ev.key === 'Escape') { if (!isTopModal(bg)) return; ev.preventDefault(); close(); } };
  document.addEventListener('keydown', onEsc, true);
  const todayStr = today();
  const savedSettings = state.settings;
  const savedRates = basePayList(savedSettings);
  const savedPay = basePayOn(todayStr, savedSettings);
  const savedLimit = voucherLimit();
  const savedManagerPay = Number(state.settings.managerPayPerHour);
  const nextYearDate = `${Number(todayStr.slice(0, 4)) + 1}-01-01`;
  const plainRateDate = (iso) => (isRealDate(String(iso || ''))
    ? new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-IE', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
    : '');
  let draftRates = savedRates.map(e => ({ ...e }));
  let pastArmed = false;
  const shiftsNow = () => (state.tesco && Array.isArray(state.tesco.shifts) ? state.tesco.shifts : []);
  const curInput = $('input', {
    type: 'text', value: typeof state.settings.currency === 'string' ? state.settings.currency : '€', maxlength: '8',
    'aria-label': 'Currency symbol', autocomplete: 'off',
    style: 'width:84px;border:1px solid var(--line);border-radius:var(--radius-card);background:transparent;color:inherit;font-family:inherit;font-size:var(--text-base);text-align:center;padding:var(--space-2) 10px;transition:border-color .15s;',
    onFocus: (e) => e.target.select(),
  });
  const payInput = $('input', {
    type: 'text', inputmode: 'decimal', value: Number.isFinite(savedPay) && savedPay > 0 ? savedPay.toFixed(2) : '', placeholder: '0.00',
    'aria-label': 'Base pay per hour', autocomplete: 'off',
    style: 'width:120px;border:1px solid var(--line);border-radius:var(--radius-card);background:transparent;color:inherit;font-family:inherit;font-size:var(--text-base);text-align:right;padding:var(--space-2) 10px;transition:border-color .15s;',
    onFocus: (e) => e.target.select(),
    onKeydown: (e) => { if (e.key === 'Enter') e.target.blur(); },
  });
  const limitInput = $('input', {
    type: 'number', inputmode: 'decimal', min: String(VOUCHER_LIMIT_MIN), max: String(VOUCHER_LIMIT_MAX), step: '0.01',
    value: String(savedLimit), 'aria-label': 'Tesco voucher alert threshold', autocomplete: 'off',
    style: 'width:120px;border:1px solid var(--line);border-radius:var(--radius-card);background:transparent;color:inherit;font-family:inherit;font-size:var(--text-base);text-align:right;padding:var(--space-2) 10px;transition:border-color .15s;',
    onFocus: (e) => e.target.select(),
    onKeydown: (e) => { if (e.key === 'Enter') e.target.blur(); },
  });
  const managerPayInput = $('input', {
    type: 'number', inputmode: 'decimal', min: '0', max: String(MANAGER_PAY_MAX), step: '0.01',
    value: Number.isFinite(savedManagerPay) && savedManagerPay > 0 ? String(savedManagerPay) : '', placeholder: '0.00',
    'aria-label': 'Manager pay per hour', autocomplete: 'off',
    style: 'width:120px;border:1px solid var(--line);border-radius:var(--radius-card);background:transparent;color:inherit;font-family:inherit;font-size:var(--text-base);text-align:right;padding:var(--space-2) 10px;transition:border-color .15s;',
    onFocus: (e) => e.target.select(),
    onKeydown: (e) => { if (e.key === 'Enter') e.target.blur(); },
  });
  const managerDefaultInput = $('input', { type: 'checkbox', checked: !!state.settings.managerPayDefault, 'aria-label': 'Manager pay on by default' });
  const suffixEl = $('span', { style: 'font-size:var(--text-sm);color:var(--muted);' }, `${curInput.value.trim() || '€'}/hour`);
  curInput.addEventListener('input', () => { suffixEl.textContent = `${curInput.value.trim() || '€'}/hour`; });
  const errorEl = $('div', { style: 'font-size:var(--text-xs);line-height:1.5;color:var(--negative);min-height:17px;margin-top:var(--space-2);', hidden: true });
  // The small "New base pay from a date" row: the next rate in the same list,
  // start date prefilled 1 January next year. Nothing else to manage.
  const nextRateIn = $('input', {
    type: 'text', inputmode: 'decimal', value: '', placeholder: '0.00',
    'aria-label': 'New base pay per hour', autocomplete: 'off',
    style: 'width:110px;border:1px solid var(--line);border-radius:var(--radius-card);background:transparent;color:inherit;font-family:inherit;font-size:var(--text-base);text-align:right;padding:var(--space-2) 10px;transition:border-color .15s;',
    onFocus: (e) => e.target.select(),
    onKeydown: (e) => { if (e.key === 'Enter') e.target.blur(); },
  });
  const nextDateIn = $('input', {
    type: 'date', value: nextYearDate,
    'aria-label': 'New base pay start date',
    style: 'width:150px;border:1px solid var(--line);border-radius:var(--radius-card);background:transparent;color:inherit;font-family:inherit;font-size:var(--text-md);padding:7px var(--space-2);transition:border-color .15s;',
  });
  const statusEl = $('div', { class: 'muted', style: 'font-size:var(--text-xs);line-height:1.5;' });
  const upcomingWrap = $('div', { style: 'display:flex;flex-direction:column;gap:var(--space-1);' });
  const warningEl = $('div', { hidden: true, style: 'font-size:var(--text-xs);line-height:1.5;color:var(--negative);' });

  // What Save would write, computed once for both the live plain-words status
  // and the save itself. The rate list is append-only: changing the active
  // rate adds an entry dated today; the next-rate row adds the next entry; an
  // entry can be removed only when no shift uses it.
  function computeDraft() {
    const rates = draftRates.map(e => ({ ...e }));
    const rawPay = payInput.value.trim();
    const pay = rawPay === '' ? 0 : roundMoney(Number(rawPay));
    if (!Number.isFinite(pay) || pay < 0 || pay > MAX_ENTRY_AMOUNT) {
      return { ok: false, field: 'pay', error: `Enter a base pay between 0 and ${MAX_ENTRY_AMOUNT}.` };
    }
    const put = (from, rate) => {
      const i = rates.findIndex(e => e.from === from);
      if (i >= 0) rates[i] = { from, rate };
      else rates.push({ from, rate });
    };
    const prevActive = basePayOn(todayStr, savedSettings);
    if (pay !== prevActive) {
      if (pay === 0) {
        const used = rates.some(e => basePayEntryUsage(shiftsNow(), e, { basePayRates: rates }) > 0);
        if (used) return { ok: false, field: 'pay', error: 'Existing shifts use this base pay. Add a new rate instead of clearing it.' };
        rates.length = 0;
      } else {
        put(todayStr, pay);
      }
    }
    const rawNextRate = nextRateIn.value.trim();
    const rawNextDate = nextDateIn.value.trim();
    if (rawNextRate !== '') {
      const nextRate = roundMoney(Number(rawNextRate));
      if (!Number.isFinite(nextRate) || nextRate <= 0 || nextRate > MAX_ENTRY_AMOUNT) {
        return { ok: false, field: 'nextRate', error: `Enter a new base pay rate above 0 and up to ${MAX_ENTRY_AMOUNT}.` };
      }
      if (!isRealDate(rawNextDate)) return { ok: false, field: 'nextDate', error: 'Pick the date the new rate starts.' };
      put(rawNextDate, nextRate);
    } else if (rawNextDate !== '' && !isRealDate(rawNextDate)) {
      return { ok: false, field: 'nextDate', error: 'Pick the date the new rate starts.' };
    }
    const sorted = basePayList(rates);
    const nextPay = basePayOn(todayStr, { basePayRates: sorted, basePay: pay });
    const savedMap = new Map(savedRates.map(e => [e.from, e.rate]));
    const pastChanged = sorted.some(e => e.from < todayStr && savedMap.get(e.from) !== e.rate)
      || savedRates.some(e => e.from < todayStr && !sorted.some(x => x.from === e.from));
    const preview = pastChanged
      ? previewBasePayChange(shiftsNow(), savedSettings, { ...savedSettings, basePayRates: sorted, basePay: nextPay })
      : null;
    return { ok: true, rates: sorted, pay: nextPay, pastChanged, preview };
  }

  function refreshRateUi() {
    const res = computeDraft();
    const planned = res.ok ? res.rates : savedRates;
    const active = basePayOn(todayStr, { basePayRates: planned, basePay: res.ok ? res.pay : savedPay });
    const cur = curInput.value.trim() || '€';
    const upcoming = planned.find(e => e.from > todayStr) || null;
    statusEl.textContent = (active > 0 ? `Active now: ${cur}${active.toFixed(2)}/hour.` : 'Base pay is not set.')
      + (upcoming ? ` Upcoming: ${cur}${upcoming.rate.toFixed(2)}/hour from ${plainRateDate(upcoming.from)}.` : ' No upcoming rate yet.');
    // Existing upcoming entries, each removable only when no shift uses it.
    upcomingWrap.replaceChildren();
    for (const entry of planned.filter(e => e.from > todayStr)) {
      const used = basePayEntryUsage(shiftsNow(), entry, { basePayRates: planned });
      const removeBtn = used
        ? $('span', { class: 'muted', style: 'font-size:var(--text-xs);' }, `used by ${used} shift${used === 1 ? '' : 's'}`)
        : $('button', { type: 'button', class: 'btn-link', style: 'font-size:var(--text-xs);padding:0;', 'aria-label': `Remove rate from ${plainRateDate(entry.from)}`, onClick: () => {
            draftRates = draftRates.filter(e => e.from !== entry.from);
            pastArmed = false;
            refreshRateUi();
          } }, 'Remove');
      upcomingWrap.appendChild($('div', { style: 'display:flex;align-items:center;gap:var(--space-2);font-size:var(--text-xs);' },
        $('span', null, `${cur}${entry.rate.toFixed(2)}/hour from ${plainRateDate(entry.from)}`), removeBtn));
    }
    // Past-dated rate warning with the before/after preview.
    const pastInput = res.ok && res.pastChanged;
    warningEl.hidden = !pastInput;
    if (pastInput) {
      const p = res.preview;
      warningEl.textContent = p && p.count > 0
        ? `This rate date is in the past. ${p.count} shift${p.count === 1 ? '' : 's'} would change by ${fmt(p.delta)} (before ${fmt(p.before)}, after ${fmt(p.after)}). Locked shifts keep their saved pay.`
        : 'This rate date is in the past. Unlocked shifts dated from that day use the new rate; locked shifts keep their saved pay.';
    }
    return res;
  }
  for (const input of [payInput, nextRateIn, nextDateIn, curInput]) {
    input.addEventListener('input', () => {
      if (pastArmed) { pastArmed = false; saveBtn.textContent = 'Save'; }
      refreshRateUi();
    });
  }
  const field = (label, ...content) => $('label', { style: 'display:flex;flex-direction:column;gap:6px;font-size:var(--text-sm);color:var(--muted);' },
    $('span', null, label), ...content);

  modal.appendChild($('div', { style: 'display:flex;justify-content:space-between;align-items:center;margin-bottom:var(--space-3);' },
    $('h2', { style: 'font-family:"Space Grotesk","Space Grotesk Fallback","Space Grotesk Fallback Roboto","Space Grotesk Fallback DejaVu",sans-serif;font-weight:400;font-size:var(--text-2xl);' }, 'Settings'),
    $('button', { type: 'button', class: 'btn-link', onClick: close, 'aria-label': 'Close' }, 'Close'),
  ));
  modal.appendChild($('div', { style: 'display:flex;flex-direction:column;gap:var(--space-4);' },
    $('div', { class: 'muted', style: 'font-size:var(--text-xs);line-height:1.5;' }, 'Base pay uses dated rates, and a shift locks two weeks after its payday.'),
    field('Currency symbol', curInput),
    field('Base pay per hour', $('div', { style: WRAP_2 }, payInput, suffixEl)),
    $('div', { class: 'muted', style: 'font-size:var(--text-xs);line-height:1.5;' }, 'This is the rate in force now. Leave it blank only if base pay is not set.'),
    $('div', { style: 'display:flex;flex-direction:column;gap:6px;' },
      $('span', { style: 'font-size:var(--text-sm);color:var(--muted);' }, 'New base pay from a date'),
      $('div', { style: WRAP_2 }, nextRateIn,
        $('span', { style: 'font-size:var(--text-sm);color:var(--muted);' }, 'per hour from'), nextDateIn),
      $('div', { class: 'muted', style: 'font-size:var(--text-xs);line-height:1.5;' }, 'Leave this blank unless you are adding a new rate. The date starts at 1 January next year; change it if the new rate starts on another day.'),
    ),
    statusEl,
    upcomingWrap,
    warningEl,
    field('Tesco voucher alert threshold', $('div', { style: WRAP_2 }, limitInput,
      $('span', { style: 'font-size:var(--text-sm);color:var(--muted);' }, 'euros'))),
    $('div', { class: 'muted', style: 'font-size:var(--text-xs);line-height:1.5;' }, `Warn when paper vouchers are above this amount (${fmt(VOUCHER_LIMIT_MIN)} to ${fmt(VOUCHER_LIMIT_MAX)}).`),
    field('Manager pay per hour', $('div', { style: WRAP_2 }, managerPayInput,
      $('span', { style: 'font-size:var(--text-sm);color:var(--muted);' }, 'euros/hour'))),
    $('div', { class: 'muted', style: 'font-size:var(--text-xs);line-height:1.5;' }, `Leave manager pay blank if it is not set. When set, a Tesco shift marked as manager adds this amount per hour on top of its shift rate (0 to ${fmt(MANAGER_PAY_MAX)}).`),
    $('label', { style: 'display:flex;align-items:center;gap:var(--space-2);min-height:var(--tap-min);font-size:var(--text-sm);color:var(--muted);cursor:pointer;' },
      managerDefaultInput, $('span', null, 'Manager pay on by default')),
    $('div', { class: 'muted', style: 'font-size:var(--text-xs);line-height:1.5;' }, 'When this is on, every new Tesco shift is marked as manager without ticking it.'),
    errorEl,
  ));
  // Invalid input: show the reason beside the fields, then a short wobble on
  // that line (transform only; shakeError is a no-op under reduced motion).
  const settingsError = (msg) => {
    errorEl.hidden = false;
    errorEl.textContent = msg;
    shakeError(errorEl);
  };
  const saveBtn = $('button', { type: 'button', class: 'btn btn-primary', onClick: () => {
    const cur = curInput.value.trim();
    if (!cur) { settingsError('Enter a currency symbol.'); curInput.focus(); return; }
    if (cur.length > 8) { settingsError('Currency symbol can be up to 8 characters.'); curInput.focus(); return; }
    const rawLimit = limitInput.value.trim();
    const limit = roundMoney(Number(rawLimit));
    if (rawLimit === '' || !Number.isFinite(limit) || limit < VOUCHER_LIMIT_MIN || limit > VOUCHER_LIMIT_MAX) {
      settingsError(`Enter a voucher alert threshold between ${fmt(VOUCHER_LIMIT_MIN)} and ${fmt(VOUCHER_LIMIT_MAX)}.`);
      limitInput.focus();
      return;
    }
    const rawManager = managerPayInput.value.trim();
    const managerPay = rawManager === '' ? 0 : roundMoney(Number(rawManager));
    if (!Number.isFinite(managerPay) || managerPay < 0 || managerPay > MANAGER_PAY_MAX) {
      settingsError(`Enter a manager pay between 0 and ${MANAGER_PAY_MAX}.`);
      managerPayInput.focus();
      return;
    }
    const res = computeDraft();
    if (!res.ok) {
      settingsError(res.error);
      const target = res.field === 'pay' ? payInput : res.field === 'nextRate' ? nextRateIn : res.field === 'nextDate' ? nextDateIn : null;
      if (target) target.focus();
      return;
    }
    // A rate dated in the past needs one clear confirmation; the warning and
    // the before/after preview are already on screen while it is typed.
    if (res.pastChanged && !pastArmed) {
      pastArmed = true;
      saveBtn.textContent = 'Confirm past-dated rate';
      errorEl.hidden = true;
      refreshRateUi();
      return;
    }
    errorEl.hidden = true;
    const pay = res.pay;
    const prev = JSON.parse(JSON.stringify(savedSettings));
    state.settings.currency = cur;
    state.settings.basePay = pay;
    state.settings.basePayRates = res.rates;
    state.settings.tescoVoucherLimit = limit;
    state.settings.managerPayPerHour = managerPay;
    state.settings.managerPayDefault = managerDefaultInput.checked;
    if (persist() === false) {
      Object.assign(state.settings, prev);
      settingsError(SAVE_FAIL_NOTICE);
      return;
    }
    const ratesChanged = JSON.stringify(prev.basePayRates) !== JSON.stringify(res.rates) || prev.basePay !== pay;
    if (ratesChanged) {
      const undo = () => {
        state.settings.basePay = prev.basePay;
        state.settings.basePayRates = prev.basePayRates;
        persist();
        render();
      };
      toast('Settings saved.', undo, 'Undo');
    } else {
      toast('Settings saved.');
    }
    close();
  } }, 'Save');
  refreshRateUi();
  modal.appendChild($('div', { style: 'display:flex;gap:var(--space-2);justify-content:flex-end;margin-top:18px;' },
    $('button', { type: 'button', class: 'btn btn-ghost', onClick: close }, 'Cancel'),
    saveBtn,
  ));
  queueMicrotask(() => curInput.focus());
}

// ---------- modal: Tesco paper vouchers ----------
// Vouchers are 15c and 25c stamps plus one custom euro amount; every counter
// row can be swiped away with an Undo pill inside the modal.
function openVoucherEditor() {
  const counts = voucherCounts();
  // A document saved before the counters existed only has a euro total. Show
  // it in the custom field so the figure the user already had stays on screen.
  if (!counts['15'] && !counts['25'] && !counts.custom) {
    const legacy = voucherAmount();
    if (legacy > 0) counts.custom = legacy;
  }
  let amount = voucherTotalFromCounts(counts);
  let undoTimer = null;

  const bg = modalBackdrop(() => close);
  const modal = $('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Tesco paper vouchers', tabindex: '-1', style: 'max-width:420px;' });
  bg.appendChild(modal);
  document.body.appendChild(bg);

  const close = () => { if (undoTimer) { clearTimeout(undoTimer); undoTimer = null; } document.removeEventListener('keydown', onEsc, true); bg.remove(); render(); };
  const onEsc = (ev) => { if (ev.key === 'Escape') { if (!isTopModal(bg)) return; ev.preventDefault(); close(); } };
  document.addEventListener('keydown', onEsc, true);

  // The alert threshold, editable in the same box as the tally it qualifies.
  // Typed here first and read by the warning line, so the number the screen
  // quotes is the number on screen before it is saved.
  const limitInput = $('input', { type: 'text', inputmode: 'decimal', value: String(voucherLimit()), 'aria-label': 'Alert threshold in euros', autocomplete: 'off', style: 'width:84px;border:1px solid var(--line);border-radius:var(--radius-card);background:transparent;color:inherit;font-family:inherit;font-size:var(--text-md);text-align:center;padding:6px var(--space-2);transition:border-color .15s;', onFocus: (e) => e.target.select(), onInput: () => refresh(), onKeydown: (e) => { if (e.key === 'Enter') e.target.blur(); } });
  const limitMsg = $('div', { style: 'font-size:var(--text-xs);color:var(--negative);text-align:center;', hidden: true });
  // The threshold as TYPED, while the modal is open: a number below the minimum
  // or above the maximum is still the number on the screen, so the warning line
  // quotes what was typed rather than the saved figure it is only clamped to on
  // save. Only a box that is empty or not a number falls back to the saved one.
  const limitDraft = () => {
    const typed = limitInput.value.trim();
    const draft = Number(typed);
    return typed && Number.isFinite(draft) ? roundMoney(draft) : voucherLimit();
  };
  const totalEl = $('span', { class: 'display-num', style: 'font-size:var(--text-xl);', 'aria-live': 'polite' }, fmt(amount));
  const rowRefreshers = [];
  const warnEl = $('div', { style: 'font-size:var(--text-xs);color:var(--negative);text-align:center;', hidden: amount <= limitDraft() }, `You have ${fmt(amount)} of vouchers - that's above the ${fmt(limitDraft())} limit.`);
  const refresh = (before = null) => {
    amount = voucherTotalFromCounts(counts);
    totalEl.textContent = fmt(amount);
    for (const fn of rowRefreshers) fn();
    warnEl.hidden = amount <= limitDraft();
    warnEl.textContent = `You have ${fmt(amount)} of vouchers - that's above the ${fmt(limitDraft())} limit.`;
    // Notify the moment the amount crosses above the threshold, read as it is
    // typed beside it - the warning line and this toast say the same number.
    if (before != null && before <= limitDraft() && amount > limitDraft()) {
      toast(`Heads up: you now have ${fmt(amount)} of Tesco paper vouchers.`);
    }
  };
  const stepBtn = (label, text, onClick) => $('button', { type: 'button', style: 'width:32px;height:32px;border:1px solid var(--line);border-radius:var(--radius);background:transparent;cursor:pointer;font-size:var(--text-base);display:inline-flex;align-items:center;justify-content:center;', 'aria-label': label, onClick }, text);
  const undoBar = $('div', { class: 'toast', role: 'status', style: 'margin:0 auto;display:none;' });
  const showUndo = (text, restore) => {
    if (undoTimer) clearTimeout(undoTimer);
    const undoBtn = $('button', { type: 'button', class: 'toast-undo', onClick: () => {
      if (undoTimer) { clearTimeout(undoTimer); undoTimer = null; }
      undoBar.style.display = 'none';
      restore();
    } }, 'Undo');
    undoBar.replaceChildren($('span', null, text), undoBtn);
    undoBar.style.display = 'flex';
    undoTimer = setTimeout(() => { undoBar.style.display = 'none'; undoTimer = null; }, 6000);
  };
  const rowStyle = 'display:flex;align-items:center;justify-content:space-between;padding:var(--space-2) 0;border-bottom:1px solid var(--line);';
  const labelStyle = 'font-size:var(--text-md);font-weight:500;width:50px;';
  const subStyle = 'font-size:var(--text-xs);width:62px;text-align:right;';
  const swipeProps = (label) => ({ 'data-swipe-row': '', 'data-swipe-label': label });
  const deleteBtn = (label, onClick) => $('button', { type: 'button', 'data-swipe-action': '', 'data-swipe-label': 'Delete', 'data-swipe-tone': 'danger', 'aria-label': `Delete ${label} row`, style: 'display:none;', onClick }, 'Delete');
  const rows = VOUCHER_DENOMS.map(d => {
    const key = d.key;
    const countEl = $('span', { style: 'min-width:24px;text-align:center;font-weight:500;' }, String(counts[key]));
    const subEl = $('span', { class: 'muted', style: subStyle }, fmt(roundMoney(counts[key] * d.cents / 100)));
    rowRefreshers.push(() => {
      countEl.textContent = String(counts[key]);
      subEl.textContent = fmt(roundMoney(counts[key] * d.cents / 100));
    });
    const decr = stepBtn(`One fewer ${d.label} voucher`, '−', () => {
      const before = amount;
      if (counts[key] > 0) { counts[key]--; refresh(before); }
    });
    const incr = stepBtn(`One more ${d.label} voucher`, '+', () => {
      const before = amount;
      counts[key]++;
      refresh(before);
    });
    const row = $('div', { style: rowStyle, ...swipeProps(`${d.label} row actions`) },
      $('span', { style: labelStyle }, d.label),
      $('div', { style: ROW_10 }, decr, countEl, incr),
      subEl,
      deleteBtn(d.label, () => {
        const prev = counts[key];
        const wrap = row.closest('.sr-row') || row;
        wrap.hidden = true;
        counts[key] = 0;
        refresh();
        showUndo(`${d.label} vouchers removed.`, () => {
          counts[key] = prev;
          wrap.hidden = false;
          refresh();
        });
      }),
    );
    return row;
  });
  // Custom row: minus/plus step by one euro; typing still edits it.
  const customInput = $('input', { type: 'text', inputmode: 'decimal', value: counts.custom ? counts.custom.toFixed(2) : '', placeholder: '0.00', 'aria-label': 'Custom voucher amount in euros', autocomplete: 'off', style: 'width:74px;border:1px solid var(--line);border-radius:var(--radius-card);background:transparent;color:inherit;font-family:inherit;font-size:var(--text-md);text-align:center;padding:5px var(--space-1);transition:border-color .15s;', onFocus: (e) => e.target.select(), onInput: (e) => {
    const parsed = parseAmount(e.target.value);
    counts.custom = Number.isFinite(parsed) && parsed > 0 ? roundMoney(Math.min(parsed, MAX_ENTRY_AMOUNT)) : 0;
    refresh();
  }, onKeydown: (e) => { if (e.key === 'Enter') e.target.blur(); } });
  const customSubEl = $('span', { class: 'muted', style: subStyle }, fmt(counts.custom));
  rowRefreshers.push(() => {
    if (document.activeElement !== customInput) customInput.value = counts.custom ? counts.custom.toFixed(2) : '';
    customSubEl.textContent = fmt(counts.custom);
  });
  const customDecr = stepBtn('One euro less custom voucher amount', '−', () => {
    const before = amount;
    if (counts.custom > 0) { counts.custom = roundMoney(Math.max(0, counts.custom - 1)); refresh(before); }
  });
  const customIncr = stepBtn('One euro more custom voucher amount', '+', () => {
    const before = amount;
    counts.custom = roundMoney(Math.min(MAX_ENTRY_AMOUNT, counts.custom + 1));
    refresh(before);
  });
  const customRow = $('div', { style: rowStyle, ...swipeProps('Custom amount row actions') },
    $('span', { style: labelStyle }, 'Custom'),
    $('div', { style: ROW_10 }, customDecr, customInput, customIncr),
    customSubEl,
    deleteBtn('custom amount', () => {
      const prev = counts.custom;
      const wrap = customRow.closest('.sr-row') || customRow;
      wrap.hidden = true;
      counts.custom = 0;
      customInput.value = '';
      refresh();
      showUndo('Custom amount removed.', () => {
        counts.custom = prev;
        customInput.value = prev ? prev.toFixed(2) : '';
        wrap.hidden = false;
        refresh();
      });
    }),
  );
  const presetRow = $('div', { style: 'display:flex;flex-direction:column;gap:6px;', role: 'group', 'aria-label': 'Quick-pick voucher combinations' },
    $('span', { class: 'muted', style: 'font-size:var(--text-xs);' }, 'Quick pick'),
    $('div', { style: 'display:flex;flex-wrap:wrap;gap:6px;' },
      ...VOUCHER_PRESETS.map(p => {
        const combo = p.parts.join('+');
        return $('button', { type: 'button', class: 'pill', style: 'flex-direction:column;gap:1px;padding:5px 10px;line-height:1.2;cursor:pointer;font-family:inherit;', 'aria-label': `Set vouchers to ${p.cents}c${p.parts.length > 1 ? ` (${combo})` : ''}`, onClick: () => {
          const before = amount;
          if (undoTimer) { clearTimeout(undoTimer); undoTimer = null; }
          undoBar.style.display = 'none';
          const next = voucherPresetCounts(p);
          for (const d of VOUCHER_DENOMS) counts[d.key] = next[d.key];
          counts.custom = 0;
          for (const el of [...rows, customRow]) (el.closest('.sr-row') || el).hidden = false;
          refresh(before);
        } },
          $('span', null, `${p.cents}c`),
          p.parts.length > 1 ? $('span', { style: 'font-size:var(--text-xs);font-weight:500;letter-spacing:0;opacity:0.8;' }, combo) : null,
        );
      }),
    ),
  );

  modal.appendChild($('div', { style: 'display:flex;justify-content:space-between;align-items:center;margin-bottom:var(--space-3);' },
    $('h2', { style: 'font-family:"Space Grotesk","Space Grotesk Fallback","Space Grotesk Fallback Roboto","Space Grotesk Fallback DejaVu",sans-serif;font-weight:400;font-size:var(--text-2xl);' }, 'Tesco paper vouchers'),
    $('button', { type: 'button', class: 'btn-link', onClick: close, 'aria-label': 'Close' }, 'Close'),
  ));
  modal.appendChild($('div', { style: COL_10_MB },
    $('div', { class: 'muted', style: 'font-size:var(--text-xs);line-height:1.5;' }, 'Total euro value of paper vouchers on hand. This is only a reminder - it never affects your balance.'),
    presetRow,
    $('div', { style: 'display:flex;flex-direction:column;' }, ...rows, customRow),
    $('div', { style: 'display:flex;justify-content:space-between;align-items:center;padding-top:var(--space-3);border-top:1px solid var(--line);' },
      $('span', { class: 'eyebrow' }, 'Total vouchers'),
      totalEl,
    ),
    undoBar,
    warnEl,
    $('div', { style: 'display:flex;align-items:center;justify-content:center;gap:var(--space-2);flex-wrap:wrap;border-top:1px solid var(--line);padding-top:14px;' },
      $('span', { style: 'font-size:var(--text-xs);color:var(--muted);' }, 'Warn me above'),
      limitInput,
      $('span', { style: 'font-size:var(--text-xs);color:var(--muted);' }, 'euros'),
    ),
    limitMsg,
  ));
  modal.appendChild($('div', { style: 'display:flex;gap:var(--space-2);justify-content:flex-end;margin-top:18px;' },
    $('button', { type: 'button', class: 'btn btn-ghost', onClick: close }, 'Cancel'),
    $('button', { type: 'button', class: 'btn btn-primary', onClick: () => {
      const rawCustom = customInput.value.trim();
      const customParsed = rawCustom === '' ? 0 : parseAmount(rawCustom);
      if (!Number.isFinite(customParsed) || customParsed < 0 || customParsed > MAX_ENTRY_AMOUNT) {
        toast(`Enter a custom amount between 0 and ${MAX_ENTRY_AMOUNT}.`);
        customInput.focus();
        return;
      }
      counts.custom = roundMoney(customParsed);
      const parsed = voucherTotalFromCounts(counts);
      if (!Number.isFinite(parsed) || parsed < 0) { toast('Enter a non-negative amount.'); return; }
      // Refused here rather than saved and quietly normalized later: the load
      // validator would replace a bad threshold with the seed, so the save would
      // report success and change nothing.
      const limit = roundMoney(Number(limitInput.value));
      if (!Number.isFinite(limit) || limit < VOUCHER_LIMIT_MIN || limit > VOUCHER_LIMIT_MAX) {
        limitMsg.hidden = false;
        limitMsg.textContent = `Enter an amount between ${fmt(VOUCHER_LIMIT_MIN)} and ${fmt(VOUCHER_LIMIT_MAX)}.`;
        limitInput.focus();
        limitInput.select();
        return;
      }
      limitMsg.hidden = true;
      state.settings.tescoVoucherCounts = { '15': counts['15'], '25': counts['25'], custom: counts.custom };
      state.settings.tescoVouchers = parsed;
      state.settings.tescoVoucherLimit = limit;
      persist();
      toast('Tesco vouchers saved.');
      close();
    } }, 'Save'),
  ));

  queueMicrotask(() => modal.querySelector('button')?.focus());
}

// Every entry that leaves the Add screen goes through here, and so does every
// line the bank statement import writes  a writer that did not choose its own
// entries gets exactly the duplicate gate, undo slot and tombstones a hand
// entry gets. The slot
// removes exactly the legs that were created and tombstones them, so a later
// cloud merge can't restore them. cashAutoFollow may re-anchor the cash base
// while adding, so its previous values ride along. No journal: undoing an
// addition is a live-session action, and a reload already has the entries.
const commitAdded = (entries, label, onDone) => {
  // Before anything is written: an entry above MAX_ENTRY_AMOUNT passes every
  // check on this screen and is then DROPPED by validateEntry at the next load
  // (silently - the figure is simply gone from the ledger), so the one gate
  // every addition goes through refuses it while the user can still see it.
  if (entries.some(e => !(Math.abs(Number(e.amount)) <= MAX_ENTRY_AMOUNT))) {
    toast(`That is more than one entry can hold (${entryCapText()}).`);
    return;
  }
  const commit = () => {
    // Unique constraint on entry ids: replaying the same commit (double click,
    // retry, second caller with the same batch) adds nothing the ledger already
    // holds. The same rule also drops duplicate ids inside one batch.
    const existingIds = new Set(state.entries.map(e => e.id));
    const seenIds = new Set();
    const fresh = entries.filter(e => {
      if (!e || !e.id || existingIds.has(e.id) || seenIds.has(e.id)) return false;
      seenIds.add(e.id);
      return true;
    });
    if (!fresh.length) return;
    const prevCashBase = state.settings.cashBase;
    const prevCoinsManual = state.settings.coinsManual;
    state.entries.push(...fresh);
    state.entries.sort((a, b) => a.date.localeCompare(b.date));
    if (fresh.some(e => e.method === 'Cash')) cashAutoFollow(fresh.reduce((sum, e) => sum + cashDeltaOf(e), 0));
    const ids = fresh.map(e => e.id);
    trackAction(() => {
      state.entries = state.entries.filter(e => !ids.includes(e.id));
      tombstoneIds(ids);
      state.settings.cashBase = prevCashBase;
      state.settings.coinsManual = prevCoinsManual;
      persist();
    }, label);
    if (persist() === false) return;
    if (onDone) onDone();
  };
  // ONE check for every way onto the ledger  quick entry, split legs,
  // transfers, the structured form, and the bank import  so a duplicate
  // cannot slip in simply because a different button created it. Cancel leaves
  // nothing written (the commit has not started), and the confirm runs before
  // the caller's toast/navigation through onDone.
  const hit = entries.map(e => [e, findPotentialDuplicate(e)]).find(([, dup]) => dup);
  if (hit) openDuplicateConfirm(hit[0], hit[1], commit);
  else commit();
};

// ---------- the bank's own CSV ----------
// Deferred like every screen: the mapping rules, the preview and the mapper UI
// are ~15 KB that a boot which may only show the lock should never parse. The
// modal opens first and asks for the file from inside it, because a page can
// neither see nor dismiss the OS file dialog  which is also what makes this
// surface auditable (it is declared in a11y-harness.html's MODAL_OPENERS).
async function openBankImport() {
  try {
    const mod = await import('./bank-import.js');
    mod.openBankImport({
      $, iconSpan, toast, fmt, friendlyDate, isTopModal, modalBackdrop,
      methods: allMethods().map(m => ({ id: m.id, label: m.label })),
      guessCategory: categoryFromDescription,
      uid, nowIso, commitAdded, render,
      existingEntries: () => state.entries,
    });
  } catch (err) {
    console.warn('Bank statement import could not be loaded:', err);
    toast('The bank statement importer could not be loaded.');
  }
}

// ---------- the receipt photo's own reader ----------
// Deferred like the bank and gift-card mappers: the parser, the OCR engine and
// the reconciliation form are only fetched when the Add screen asks for a
// receipt. The photo and its text stay in that modal; nothing is persisted
// except the entries the person confirms.
async function openReceiptScan() {
  try {
    const mod = await import('./receipt-ocr.js');
    mod.openReceiptScan({
      $, iconSpan, toast, fmt, friendlyDate, isTopModal, modalBackdrop, uid, nowIso,
      commitAdded, render, loadVendor, today, methodShort,
      methods: allMethods().map(method => ({ id: method.id, label: method.label })),
      categories: allCategories().map(category => ({ id: category.id, label: category.label })),
      balanceFor: (method, last4, date) => computeGiftCardCardBalance(state.entries, method, last4, date).balance,
      setGiftCard: (method, last4) => setGiftCard(method, last4),
    });
  } catch (err) {
    console.warn('Receipt scanner could not be loaded:', err);
    toast('The receipt scanner could not be loaded.');
  }
}

// A month-navigation button. `label` is what is shown; when it is an icon rather
// than text it carries no accessible name of its own  the icon span is
// aria-hidden  so the caller passes `ariaLabel` for it. An icon-only button
// without one reads as "button, dimmed" to a screen reader and nothing else,
// which is how the History chevrons shipped (a11y-harness.html reports it per
// surface). aria-label is an ADDRESSED IDENTITY in this app  restoreFocusedField
// looks fields up by it and the harness probes by it  so each one is unique.
function monthNav(label, onClick, disabled, ariaLabel = null) {
  const node = $('button', { type: 'button', class: 'btn btn-ghost', disabled: disabled ? '' : null, style: 'height:28px;padding:0 var(--space-3);font-size:var(--text-sm);line-height:16px;font-weight:500;border-radius:var(--radius);', onClick }, label);
  if (ariaLabel) node.setAttribute('aria-label', ariaLabel);
  return node;
}

// ---------- screens: insights ----------
// Day digits sit on the tinted cell, which is darkest at the top bucket, so the
// ink has to be white there: page ink would read as dark-on-dark. Every other
// bucket is a mid-tint where --ink always works.
function heatDigitInk(pct) {
  if (pct < 0.75) return 'var(--ink)';
  return 'var(--on-accent)';
}

// Heatmap cells tint --accent into --bg. Browsers without color-mix() support
// get a manual blend so the cells never render transparent.
function heatColor(pct) {
  if (window.CSS && CSS.supports && CSS.supports('color', 'color-mix(in srgb, red 50%, blue)')) {
    return `color-mix(in srgb, var(--accent) ${Math.round(pct * 100)}%, var(--bg))`;
  }
  const cs = getComputedStyle(document.documentElement);
  const parseHex = (raw) => {
    const m = (raw || '').trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (!m) return null;
    let h = m[1];
    if (h.length === 3) h = h.split('').map(ch => ch + ch).join('');
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  };
  const accent = parseHex(cs.getPropertyValue('--accent'));
  const bg = parseHex(cs.getPropertyValue('--bg'));
  if (!accent || !bg) return 'var(--accent)';
  // Blend from bg toward accent so pct=0.3 means "30% accent / 70% bg",
  // matching the color-mix() path above.
  const mix = bg.map((v, i) => Math.round(v + (accent[i] - v) * pct));
  return `rgb(${mix[0]}, ${mix[1]}, ${mix[2]})`;
}

// ---------- Insights (deferred) ----------
// The Insights screen, its chart cluster and the Year in review modal are
// ~39 KB of drawing code that a session may never open, so they live in
// insights.js and are fetched on the first visit to #insights  the same
// shape as tescoScreen(), including the warm-up, because a screen that takes
// a frame to arrive should already be there when the tab is clicked. The
// module reaches back for the shell through the exports at the end of this
// file rather than through a context object: it is one module graph, and a
// live binding on `state` is what keeps it reading the current document.
let _insightsModule = null;
let _insightsPromise = null;
function insightsReady() {
  if (_insightsModule) return Promise.resolve(_insightsModule);
  if (!_insightsPromise) {
    _insightsPromise = import('./insights.js')
      .then(mod => {
        _insightsModule = mod;
        // Same rule as the Tesco warm-up: importing on intent must not rebuild a
        // screen the reader is not on (it drops focus and the DOM marks).
        if (currentRoute() === 'insights') render();
        return mod;
      })
      .catch(err => {
        _insightsPromise = null;
        console.warn('cents: the Insights screen could not be loaded', err);
        toast('The Insights screen could not be loaded.');
        throw err;
      });
  }
  return _insightsPromise;
}

/** The module, or null while it is still coming  the route draws its own
 *  placeholder in that case (see insightsLoadingCard). */
function insightsScreen() {
  if (_insightsModule) return _insightsModule;
  void insightsReady().catch(() => {});
  return null;
}

// Intent warm-up: pointing at (or tabbing to) an Insights link starts the
// fetch, so a click on the tab is usually already there. Delegated, because
// every screen rebuilds its own nav  and it is the same call the route
// switch makes.
function warmInsightsScreen(ev) {
  const el = ev.target && ev.target.closest ? ev.target.closest('a[href="#insights"]') : null;
  if (el) void insightsReady().catch(() => {});
}
document.addEventListener('pointerover', warmInsightsScreen);
document.addEventListener('focusin', warmInsightsScreen);

/** Drawn between asking for the module and having it. */
function insightsLoadingCard() {
  return loadingSkeleton('Insights');
}

// ---------- modal: edit entry ----------
function openEdit(id) {
  const e = state.entries.find(x => x.id === id);
  if (!e) return;

  // Split-payment legs are edited together as one group.
  if (e.splitId) {
    const grp = state.entries.filter(x => x.splitId === e.splitId);
    if (grp.length >= 2) { openSplitEditor(grp); return; }
  }

  const openerRow = document.activeElement?.closest?.('.history-row[data-id]');
  const openerId = openerRow?.dataset.id || id;
  const focusHistoryTarget = (rowId) => requestAnimationFrame(() => requestAnimationFrame(() => {
    const row = [...document.querySelectorAll('.history-row')].find(n => n.dataset.id === rowId);
    const target = row || document.querySelector('.history-row') || document.querySelector('.page-title') || document.querySelector('.menu-trigger');
    if (!target) return;
    if (!row) target.tabIndex = -1;
    target.focus({ preventScroll: true });
  }));

  const bg = modalBackdrop(() => close);
  const modal = $('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Edit entry', tabindex: '-1' });
  bg.appendChild(modal);
  document.body.appendChild(bg);

  const dismissModal = () => {
    document.removeEventListener('keydown', onKey, true);
    bg.remove();
  };
  const close = () => {
    dismissModal();
    render();
    focusHistoryTarget(openerId);
  };

  const onKey = (ev) => {
    if (ev.key === 'Escape') { if (!isTopModal(bg)) return; ev.preventDefault(); close(); return; }
    if (ev.key === 'Tab') {
      const focusables = Array.from(modal.querySelectorAll('input, select, button, [tabindex]:not([tabindex="-1"])'))
        .filter(el => !el.disabled && el.offsetParent !== null);
      if (!focusables.length) return;
      const first = focusables[0], last = focusables[focusables.length - 1];
      const active = document.activeElement;
      if (ev.shiftKey && active === first) { ev.preventDefault(); last.focus(); }
      else if (!ev.shiftKey && active === last) { ev.preventDefault(); first.focus(); }
    }
  };
  document.addEventListener('keydown', onKey, true);

  // Edit form (no delete button inside formView - we'll put it as a two-stage below)
  let formNode;
  const formContainer = $('div');
  modal.appendChild($('div', { style: 'display:flex;justify-content:space-between;align-items:center;margin-bottom:var(--space-2);' },
    $('h2', { style: 'font-family:"Space Grotesk","Space Grotesk Fallback","Space Grotesk Fallback Roboto","Space Grotesk Fallback DejaVu",sans-serif;font-weight:400;font-size:var(--text-2xl);' }, 'Edit entry'),
    $('button', { type: 'button', class: 'btn-link', onClick: close, 'aria-label': 'Close' }, 'Close'),
  ));
  formNode = formView({
    initial: e,
    onCancel: close,
    onSubmit: (entryOrEntries) => {
      const entries = Array.isArray(entryOrEntries) ? entryOrEntries : [entryOrEntries];
      // This path replaces an entry rather than adding one, so it does not pass
      // through commitAdded - and an amount above MAX_ENTRY_AMOUNT would be
      // written here and dropped by validateEntry at the next load, silently.
      if (entries.some(x => !(Math.abs(Number(x.amount)) <= MAX_ENTRY_AMOUNT))) {
        toast(`That is more than one entry can hold (${entryCapText()}).`);
        return;
      }
      // A submitted transfer pair carries transferId on both legs: remove every
      // leg of the old pair so the pair is replaced as a whole, not just the
      // single leg that was opened for editing. An ordinary entry replaces
      // only itself by id.
      const transferId = entries.find(x => x.transferId)?.transferId;
      if (transferId) {
        state.entries = state.entries.filter(x => x.transferId !== transferId);
      } else {
        state.entries = state.entries.filter(x => x.id !== id);
      }
      state.entries.push(...entries);
      state.entries.sort((a, b) => a.date.localeCompare(b.date) || (a.id < b.id ? -1 : 1));
      persist();
      toast(entries.length > 1 ? 'Transfer updated.' : 'Updated.');
      close();
    },
  });
  formContainer.appendChild(formNode);
  modal.appendChild(formContainer);

  // Two-stage delete (replaces native confirm)
  const deleteStage1 = $('button', { type: 'button', class: 'btn btn-danger', onClick: () => {
    // Reveal confirm panel
    deletePanel.style.display = '';
    deleteStage1.style.display = 'none';
    confirmDeleteBtn.focus();
  } }, 'Delete entry');
  const cancelDeleteBtn = $('button', { type: 'button', class: 'btn btn-ghost', onClick: () => {
    deletePanel.style.display = 'none';
    deleteStage1.style.display = '';
    deleteStage1.focus();
  } }, 'Cancel');
  const confirmDeleteBtn = $('button', { type: 'button', class: 'btn btn-primary', style: 'background:var(--negative);', onClick: async () => {
    const removed = e.transferId
      ? state.entries.filter(entry => entry.transferId === e.transferId).map(entry => ({ ...entry }))
      : [{ ...e }];
    const rowsBefore = [...document.querySelectorAll('.history-row')];
    const rowIdx = rowsBefore.findIndex(row => row.dataset.id === openerId || row.dataset.id === id);
    const nextRowId = (rowsBefore[rowIdx + 1] || rowsBefore[rowIdx - 1])?.dataset.id || null;
    // Close the sheet without repainting first, so the History row can fade
    // and collapse in place before deleteEntryOrTransfer redraws the ledger.
    dismissModal();
    if (await deleteEntryOrTransfer(id)) {
      trackAction(() => {
        state.entries.push(...removed);
        state.entries.sort((a, b) => a.date.localeCompare(b.date) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
        untombstoneIds(removed.map(e => e.id));
        persist();
      }, e.transferId ? 'Deleted transfer pair' : `Deleted ${e.details}`, removed);
      toast(e.transferId ? 'Transfer pair deleted.' : 'Deleted. Undo it any time with the Undo button.');
      focusHistoryTarget(nextRowId);
    } else {
      render();
      focusHistoryTarget(openerId);
    }
  } }, 'Confirm delete');
  const deletePanel = $('div', { style: 'display:none;margin-top:var(--space-6);padding:var(--space-5);border:1px solid var(--line);border-radius:var(--radius);background:var(--accent-soft);' },
    $('p', { class: 'serif', style: 'font-size:var(--text-lg);margin:0 0 var(--space-3);color:var(--negative);' }, 'Delete this entry? You can undo it with the Undo button.'),
    $('div', { style: 'display:flex;gap:var(--space-2);justify-content:flex-end;' }, cancelDeleteBtn, confirmDeleteBtn),
  );
  modal.appendChild($('div', { style: 'margin-top:var(--space-6);padding-top:var(--space-6);border-top:1px solid var(--line);display:flex;justify-content:flex-end;gap:var(--space-2);' }, deleteStage1));

  modal.appendChild(deletePanel);

  // Initial focus into the first form field
  queueMicrotask(() => {
    const first = modal.querySelector(`#${formNode.dataset.firstFocus || 'f-amount'}`)
      || modal.querySelector('input, select, button');
    if (first) first.focus();
  });
}

// ---------- split leg: the one write ----------
// One slice of a split changes method and/or amount, and cash follows it. Two
// surfaces do that now  the slice edits in the History row, and the slice modal
// still offers the same pair  so the write and its single undo step live here
// instead of in either one. Updates one entry, tracked as one undoable action
// (re-ranks coins when Cash is involved).
function saveSplitLeg(leg, values) {
  const amount = roundMoney(+values.amount || 0);
  if (!Number.isFinite(amount) || amount <= 0) {
    toast('Enter a positive slice amount.');
    return false;
  }
  const current = state.entries.find(x => x.id === leg.id && x.splitId === leg.splitId);
  if (!current) return false;
  const before = { ...current };
  // Both surfaces pass both fields; an absent method still means "keep the
  // slice's method", never "unset it", so a caller that only has an amount
  // cannot blank the account the money came from.
  if (values.method) current.method = values.method;
  current.amount = amount;
  if (current.method === 'Cash' || before.method === 'Cash') cashAutoFollow(cashDeltaOf(current) - cashDeltaOf(before));
  persist();
  trackAction(() => {
    const back = state.entries.find(x => x.id === current.id && x.splitId === leg.splitId);
    if (back) Object.assign(back, before);
    persist();
  }, 'Edited split slice', current);
  toast('Slice updated.');
  return true;
}

function openLegEditor(leg) {
  const splitId = leg.splitId;
  const isCredit = leg.type === 'credit';

  const bg = modalBackdrop(() => close);
  const modal = $('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Edit split slice', tabindex: '-1', style: 'max-width:400px;' });
  bg.appendChild(modal);
  document.body.appendChild(bg);

  const close = () => { document.removeEventListener('keydown', onEsc, true); bg.remove(); render(); };
  const onEsc = ev => { if (ev.key === 'Escape') { if (!isTopModal(bg)) return; ev.preventDefault(); close(); } };
  document.addEventListener('keydown', onEsc, true);

  const sel = $('select', { 'aria-label': 'Slice method', 'data-glide': true, 'data-glide-menu-width': '240', style: 'width:100%;' });
  appendMethodOptions(sel, methodPickerIds(leg.method), leg.method);
  sel.value = leg.method;
  const amt = $('input', { type: 'text', inputmode: 'decimal', value: String(leg.amount), 'aria-label': 'Slice amount', autocomplete: 'off', style: 'width:100%;text-align:right;' });

  modal.append(
    $('div', { style: 'display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;' },
      $('div', null,
        $('h2', { style: 'font-family:"Space Grotesk","Space Grotesk Fallback","Space Grotesk Fallback Roboto","Space Grotesk Fallback DejaVu",sans-serif;font-weight:400;font-size:var(--text-xl);margin:0;' }, 'Edit slice'),
        $('div', { class: 'muted', style: 'font-size:var(--text-xs);' }, 'Adjust just this part of the split. Undoable.'),
      ),
      $('button', { type: 'button', class: 'btn-link', onClick: close, 'aria-label': 'Close' }, 'Close'),
    ),
    $('div', { style: 'display:grid;grid-template-columns:1fr 1fr;gap:var(--space-3);' },
      $('div', null, $('label', { class: 'eyebrow', for: 'leg-method' }, 'Method'), Object.assign(sel, { id: 'leg-method' })),
      $('div', null, $('label', { class: 'eyebrow', for: 'leg-amount' }, isCredit ? 'Amount (in)' : 'Amount (out)'), Object.assign(amt, { id: 'leg-amount' })),
    ),
    $('div', { style: 'display:flex;gap:var(--space-2);justify-content:flex-end;margin-top:18px;' },
      $('button', { type: 'button', class: 'btn btn-ghost', onClick: close }, 'Cancel'),
      $('button', { type: 'button', class: 'btn btn-primary', onClick: save }, 'Save'),
    ),
  );

  function save() {
    if (saveSplitLeg(leg, { amount: parseAmount(amt.value), method: sel.value }) === false) return;
    close();
  }
}

// ---------- modal: split payment editor ----------
// Edit every single-method leg of a split as one group. Adding/removing slices
// rebuilds the group; every mutation keeps single method per leg so balances,
// history and undo behave like ordinary entries.
function openSplitEditor(legs) {
  const splitId = legs[0].splitId;
  const type = legs[0].type || 'expense';
  const isCredit = type === 'credit';
  let rows = legs.map(l => ({ id: l.id, method: l.method, amount: String(l.amount) }));

  const bg = modalBackdrop(() => close);
  const modal = $('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Split payment', tabindex: '-1', style: 'max-width:480px;' });
  bg.appendChild(modal);
  document.body.appendChild(bg);

  const close = () => { document.removeEventListener('keydown', onEsc, true); bg.remove(); render(); };
  const onEsc = ev => { if (ev.key === 'Escape') { if (!isTopModal(bg)) return; ev.preventDefault(); close(); } };
  document.addEventListener('keydown', onEsc, true);

  const detailsInput = $('input', { type: 'text', value: legs[0].details || '', 'aria-label': 'Description', autocomplete: 'off', style: 'width:100%;' });
  const dateInput = $('input', { type: 'date', value: legs[0].date, 'aria-label': 'Date', style: 'width:100%;' });
  wireFlatpickr(dateInput, { defaultDate: legs[0].date });

  const totalEl = $('span', { class: 'display-num', style: 'font-size:var(--text-xl);' }, '');
  // Same flag the single-entry edit sheet carries, applied to every leg: the
  // row used to hold the only control for it, and a group's legs move together.
  const budgetInput = $('input', { type: 'checkbox', checked: legs.every(l => l.budgetExcluded === true), 'aria-label': 'Exclude this split payment from budget calculations' });
  const listWrap = $('div', { style: 'margin-top:10px;display:flex;flex-direction:column;gap:var(--space-2);' });
  function updateTotal() {
    let t = 0;
    for (const r of rows) { const a = parseAmount(r.amount); if (Number.isFinite(a) && a > 0) t += a; }
    totalEl.textContent = fmt(roundMoney(t));
  }
  function redraw() {
    listWrap.innerHTML = '';
    rows.forEach((r, i) => {
      // Numbered per row, like the quick-capture split above: two slices must not
      // answer to one aria-label.
      const sel = $('select', { 'aria-label': `Split method ${i + 1}`, 'data-glide': true, 'data-glide-size': 'sm', 'data-glide-menu-width': '170', onchange: () => { r.method = sel.value; } });
      appendMethodOptions(sel, methodPickerIds(r.method), r.method);
      sel.value = r.method;
      const amt = $('input', { type: 'text', inputmode: 'decimal', value: r.amount, 'aria-label': `Slice amount ${i + 1}`, autocomplete: 'off', style: 'width:110px;text-align:right;', oninput: (ev) => { r.amount = ev.target.value; updateTotal(); } });
      const rm = $('button', { type: 'button', class: 'btn btn-ghost', style: 'padding:5px 9px;font-size:var(--text-xs);', 'aria-label': `Remove slice ${i + 1}`, onClick: () => { if (rows.length <= 1) return; rows = rows.filter(x => x !== r); redraw(); updateTotal(); } }, 'Remove');
      listWrap.appendChild($('div', { class: 'split-leg', style: 'display:flex;align-items:center;gap:var(--space-2);min-width:0;' }, sel, amt, rows.length > 1 ? rm : null));
    });
  }
  redraw();

  modal.append(
    $('div', { style: 'display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;' },
      $('div', null,
        $('h2', { style: 'font-family:"Space Grotesk","Space Grotesk Fallback","Space Grotesk Fallback Roboto","Space Grotesk Fallback DejaVu",sans-serif;font-weight:400;font-size:var(--text-xl);margin:0;' }, isCredit ? 'Split income' : 'Split payment'),
        $('div', { class: 'muted', style: 'font-size:var(--text-xs);' }, 'Pay across several methods at once. Undoable.'),
      ),
      $('button', { type: 'button', class: 'btn-link', onClick: close, 'aria-label': 'Close' }, 'Close'),
    ),
    $('div', { style: 'display:grid;grid-template-columns:1fr 1fr;gap:var(--space-3);' },
      $('div', null, $('label', { class: 'eyebrow', for: 'fs-details' }, 'Description'), Object.assign(detailsInput, { id: 'fs-details' })),
      $('div', null, $('label', { class: 'eyebrow', for: 'fs-date' }, 'Date'), Object.assign(dateInput, { id: 'fs-date' })),
    ),
    $('label', { class: 'eyebrow', style: 'display:block;margin-top:var(--space-4);' }, 'Split'),
    listWrap,
    $('div', null, $('button', { type: 'button', class: 'btn btn-ghost', style: 'font-size:var(--text-xs);', onClick: () => { rows.push({ method: rows.some(r => r.method === 'AIB') ? 'Cash' : 'AIB', amount: '' }); redraw(); } }, '+ Add slice')),
    $('label', { style: 'display:flex;align-items:center;gap:9px;font-size:var(--text-sm);margin-top:14px;cursor:pointer;color:var(--muted);' }, budgetInput, $('span', null, 'Exclude this payment from budget calculations')),
    $('div', { style: 'display:flex;justify-content:space-between;align-items:center;margin-top:14px;padding-top:var(--space-3);border-top:1px solid var(--line);' }, $('span', { class: 'eyebrow' }, 'Total'), totalEl),
    $('div', { style: 'display:flex;gap:var(--space-2);justify-content:flex-end;margin-top:var(--space-4);' },
      $('button', { type: 'button', class: 'btn btn-ghost', onClick: close }, 'Cancel'),
      $('button', { type: 'button', class: 'btn btn-primary', onClick: save }, 'Save changes'),
    ),
  );

  function save() {
    const parsed = rows.map(r => ({ ...r, amount: parseAmount(r.amount) }));
    if (parsed.some(r => !Number.isFinite(r.amount) || r.amount <= 0)) { toast('Enter a positive slice amount for every slice.'); return; }
    if (!isRealDate(dateInput.value)) { toast('Pick a valid date.'); return; }
    const details = detailsInput.value.trim();
    if (!details) { toast('Add a description.'); detailsInput.focus(); return; }
    const before = state.entries.filter(x => x.splitId === splitId).map(x => ({ ...x }));
    const createdAt = legs[0].createdAt || nowIso();
    const note = legs[0].note || '';
    const category = legs[0].category || 'misc';
    // Replace the whole group: surviving rows are rebuilt, and rows removed in
    // the editor are genuinely deleted (they used to survive with their
    // splitId intact, silently keeping their balance effect forever).
    const newLegs = parsed.map(r => {
      const existing = state.entries.find(x => x.id === r.id && x.splitId === splitId);
      const leg = existing
        ? { ...existing, method: r.method, amount: roundMoney(r.amount), details, date: dateInput.value }
        : { id: uid(), createdAt, date: dateInput.value, type, category, details, amount: roundMoney(r.amount), method: r.method, note, splitId };
      // One switch for the whole group  it is one payment, so it is either in
      // the budget or out of it, whatever each leg's old flag happened to say.
      if (budgetInput.checked) leg.budgetExcluded = true; else delete leg.budgetExcluded;
      return leg;
    });
    const removedLegs = before.filter(b => !newLegs.some(l => l.id === b.id));
    state.entries = state.entries
      .filter(x => x.splitId !== splitId)
      .concat(newLegs);
    if (removedLegs.length) tombstoneIds(removedLegs.map(x => x.id));
    state.entries.sort((a, b) => a.date.localeCompare(b.date) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    if (newLegs.some(l => l.method === 'Cash') || removedLegs.some(l => l.method === 'Cash')) cashAutoFollow(newLegs.reduce((sum, l) => sum + cashDeltaOf(l), 0) - before.reduce((sum, l) => sum + cashDeltaOf(l), 0));
    persist();
    trackAction(() => {
      state.entries = state.entries.filter(x => x.splitId !== splitId).concat(before);
      state.entries.sort((a, b) => a.date.localeCompare(b.date) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      if (removedLegs.length) untombstoneIds(removedLegs.map(x => x.id));
      persist();
    }, 'Edited split payment', newLegs);
    toast('Split payment updated.');
    close();
  }

  // Two-stage delete of the whole group
  const delStage1 = $('button', { type: 'button', class: 'btn btn-danger', onClick: () => { delPanel.style.display = ''; delStage1.style.display = 'none'; confirmDel.focus(); } }, 'Delete split');
  const cancelDel = $('button', { type: 'button', class: 'btn btn-ghost', onClick: () => { delPanel.style.display = 'none'; delStage1.style.display = ''; delStage1.focus(); } }, 'Cancel');
  const confirmDel = $('button', { type: 'button', class: 'btn btn-primary', style: 'background:var(--negative);', onClick: () => {
    const removed = state.entries.filter(x => x.splitId === splitId).map(x => ({ ...x }));
    state.entries = state.entries.filter(x => x.splitId !== splitId);
    tombstoneIds(removed.map(x => x.id));
    persist();
    trackAction(() => {
      state.entries.push(...removed);
      state.entries.sort((a, b) => a.date.localeCompare(b.date) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      untombstoneIds(removed.map(x => x.id));
      persist();
    }, 'Deleted split payment', removed);
    toast('Split payment deleted.');
    close();
  } }, 'Confirm delete');
  const delPanel = $('div', { style: 'display:none;margin-top:var(--space-6);padding:var(--space-5);border:1px solid var(--line);border-radius:var(--radius);background:var(--accent-soft);' },
    $('p', { class: 'serif', style: 'font-size:var(--text-base);margin:0 0 var(--space-3);color:var(--negative);' }, 'Delete this split payment? You can undo it.'),
    $('div', { style: 'display:flex;gap:var(--space-2);justify-content:flex-end;' }, cancelDel, confirmDel),
  );
  modal.appendChild($('div', { style: 'margin-top:var(--space-6);padding-top:var(--space-6);border-top:1px solid var(--line);display:flex;justify-content:flex-end;gap:var(--space-2);' }, delStage1));
  modal.appendChild(delPanel);

  updateTotal();
  queueMicrotask(() => modal.querySelector('input, select')?.focus());
}

// ---------- modal: sync settings ----------
function openSyncSettings() {
  const opener = document.activeElement;
  const bg = modalBackdrop(() => close);
  const modal = $('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Sync settings', tabindex: '-1', style: 'max-width:580px;' });
  bg.appendChild(modal);
  document.body.appendChild(bg);

  const close = () => {
    document.removeEventListener('keydown', onKey, true);
    bg.remove();
    renderSyncIndicator();
    if (opener && typeof opener.focus === 'function') opener.focus();
  };
  const onKey = (ev) => {
    if (ev.key === 'Escape') { if (!isTopModal(bg)) return; ev.preventDefault(); close(); return; }
    if (ev.key === 'Tab') {
      const focusables = Array.from(modal.querySelectorAll('input, select, button, [tabindex]:not([tabindex="-1"])'))
        .filter(el => !el.disabled && el.offsetParent !== null);
      if (!focusables.length) return;
      const first = focusables[0], last = focusables[focusables.length - 1];
      const active = document.activeElement;
      if (ev.shiftKey && active === first) { ev.preventDefault(); last.focus(); }
      else if (!ev.shiftKey && active === last) { ev.preventDefault(); first.focus(); }
    }
  };
  document.addEventListener('keydown', onKey, true);

  const renderBody = () => {
    modal.innerHTML = '';
    const s = getSyncSettings();
    const status = syncStatus();

    modal.appendChild($('div', { style: 'display:flex;justify-content:space-between;align-items:center;margin-bottom:var(--space-2);' },
      $('h2', { style: 'font-family:"Space Grotesk","Space Grotesk Fallback","Space Grotesk Fallback Roboto","Space Grotesk Fallback DejaVu",sans-serif;font-weight:400;font-size:var(--text-2xl);' }, 'Sync'),
      $('button', { type: 'button', class: 'btn-link', onClick: close, 'aria-label': 'Close' }, 'Close'),
    ));

    modal.appendChild($('p', { class: 'serif', style: 'color:var(--ink);margin:0 0 var(--space-2);font-size:var(--text-lg);' },
      s.enabled
        ? (s.lastError ? 'Connection issue.' : status.label + '.')
        : 'Sync is off. Paste your password and save.',
    ));
    if (s.lastError) {
      modal.appendChild($('p', { style: 'font-size:var(--text-sm);color:var(--negative);margin:0 0 18px;font-family:"Space Grotesk","Space Grotesk Fallback","Space Grotesk Fallback Roboto","Space Grotesk Fallback DejaVu",sans-serif;' }, 'Last error: ', s.lastError));
    }
    // The merge rule, said where a person setting sync up will read it.
    modal.appendChild($('p', { class: 'muted', style: 'font-size:var(--text-xs);line-height:1.45;margin:0 0 18px;' },
      'Settings merge field by field, and the newest edit wins. Coin counts merge like any other setting.'));

    // Endpoint + password form
    const endpointInput = $('input', { type: 'text', value: s.endpoint, 'aria-label': 'Sync endpoint URL', placeholder: DEFAULT_SYNC_ENDPOINT, autocomplete: 'off' });
    const passwordInput = $('input', { type: 'password', value: s.password || '', 'aria-label': 'App password', placeholder: 'the app password set for this deployment', autocomplete: 'new-password', style: 'padding-right:64px;' });

    const saveBtnLabel = $('span', null, 'Save & test');
    const saveBtn = $('button', { type: 'button', class: 'btn btn-primary', onClick: async () => {
      const newEndpoint = (endpointInput.value || '').trim();
      const typedPassword = passwordInput.value || '';
      // Trimmed here as well as on load, exactly as the endpoint beside it always
      // was: a paste that carries a trailing space can never match  the server
      // compares bytes  and the field is a password field, so the difference is
      // invisible while it is being re-saved faithfully.
      const newPassword = typedPassword.trim();
      // Refuse weak passwords up front: the same credential gates the cloud
      // copy, and the proxy no longer accepts short ones.
      if (newPassword && newPassword.length < 8) {
        toast('The app password must be at least 8 characters.');
        queueMicrotask(() => modal.querySelector('#sync-password')?.focus());
        return;
      }
      saveBtn.disabled = true;
      saveBtnLabel.textContent = 'Testing…';
      const r = await syncTestConnection(newEndpoint, newPassword);
      saveBtn.disabled = false;
      saveBtnLabel.textContent = 'Save & test';
      if (r.ok) {
        patchSyncSettings({ endpoint: newEndpoint, password: newPassword, enabled: true, lastError: null, lastErrorAt: null });
        // Pull once immediately so data flows both ways as soon as the
        // connection is established.
        silentSyncPoll();
        // Say so when the stored value is not quite what was typed: silently
        // keeping a different string than the one on screen is how the next
        // "the password is right and it still fails" starts.
        toast(newPassword === typedPassword ? 'Connected.' : 'Connected. Saved without the space at the end - a password is compared exactly.');
        notifySyncChange();
        renderBody();
        render();
      } else {
        patchSyncSettings({ endpoint: newEndpoint, password: newPassword, enabled: false, lastError: r.message || r.reason || 'error', lastErrorAt: new Date().toISOString() });
        toast('Connection failed: ' + (r.message || r.reason || 'error'));
        notifySyncChange();
        renderBody();
        // Refocus the password field so the user can fix and retry without hunting.
        queueMicrotask(() => modal.querySelector('#sync-password')?.focus());
      }
    } }, saveBtnLabel);

    modal.appendChild($('div', { style: 'display:flex;flex-direction:column;gap:var(--space-6);margin-top:18px;margin-bottom:var(--space-5);' },
      $('div', null,
        $('label', { class: 'eyebrow', for: 'sync-endpoint' }, 'Endpoint'),
        Object.assign(endpointInput, { id: 'sync-endpoint' }),
      ),
      $('div', null,
        $('label', { class: 'eyebrow', for: 'sync-password' }, 'App password'),
        $('div', { style: 'position:relative;' },
          Object.assign(passwordInput, { id: 'sync-password' }),
          $('button', { type: 'button', class: 'btn-link sync-password-toggle', 'aria-label': 'Toggle password visibility', onClick: function() {
            const isHidden = passwordInput.type === 'password';
            passwordInput.type = isHidden ? 'text' : 'password';
            this.textContent = isHidden ? 'hide' : 'show';
          } }, 'show'),
        ),
      ),
      $('div', { style: 'display:flex;justify-content:flex-end;' }, saveBtn),
    ));

    if (s.enabled) {
      // Pull / Push actions row
      const pullLabel = $('span', null, 'Pull');
      const pushLabel = $('span', null, 'Push');
      const pullBtn = $('button', { type: 'button', class: 'btn btn-ghost', onClick: async () => {
        if (syncInFlight || syncExclusive) { toast('A sync is already in progress.'); return; }
        syncExclusive = true;
        try {
        pullBtn.disabled = true; pushBtn.disabled = true;
        pullLabel.textContent = 'Pulling…';
        const r = await syncPull();
        pullBtn.disabled = false; pushBtn.disabled = false;
        pullLabel.textContent = 'Pull';
        // Merge-based: unions local and cloud, never wholesale-replaces.
        await applyReconcile(r, {});
        renderBody();
        } finally {
          syncExclusive = false;
        }
      } }, pullLabel);

      const pushBtn = $('button', { type: 'button', class: 'btn btn-primary', onClick: async () => {
        if (syncInFlight || syncExclusive) { toast('A sync is already in progress.'); return; }
        pullBtn.disabled = true; pushBtn.disabled = true;
        pushLabel.textContent = 'Pushing…';
        // doPushNow handles conflict recovery itself (pull, merge, retry).
        await doPushNow('cents: manual push');
        pullBtn.disabled = false; pushBtn.disabled = false;
        pushLabel.textContent = 'Push';
        renderBody();
      } }, pushLabel);

      modal.appendChild($('div', { style: 'display:flex;gap:var(--space-2);justify-content:flex-end;padding-top:18px;border-top:1px solid var(--line);' }, pullBtn, pushBtn));

      if (s.lastSyncAt) {
        modal.appendChild($('p', { class: 'serif', style: 'color:var(--muted);font-size:var(--text-base);margin-top:14px;' },
          `Last sync ${relativeTime(s.lastSyncAt)}.`,
        ));
      }
      if (s.repoLabel) {
        modal.appendChild($('p', { class: 'muted', style: 'font-size:var(--text-xs);margin-top:var(--space-1);font-family:"IBM Plex Mono",Menlo,monospace;' }, 'Repo: ', s.repoLabel));
      }

      // One-tap onboarding for other devices: a link that configures sync
      // without typing the password. The link carries a signed, expiring
      // setup token minted on demand by the Worker  never the raw
      // password  so nothing secret sits in the address bar or access logs.
      if (s.password) {
        const linkInput = $('input', { type: 'text', readonly: true, value: '', placeholder: 'Tap Copy to generate a link', 'aria-label': 'Sync setup link', style: 'font-size:var(--text-xs);font-family:"IBM Plex Mono",Menlo,monospace;padding:var(--space-2) 10px;border:1px solid var(--line);border-radius:var(--radius);width:100%;min-width:0;color:var(--muted);background:var(--bg-deep);' });
        const copyBtn = $('button', { type: 'button', class: 'btn btn-ghost', style: 'padding:6px 10px;font-size:var(--text-xs);flex-shrink:0;', onClick: async () => {
          if (copyBtn.disabled) return;
          copyBtn.disabled = true;
          const originalLabel = copyBtn.textContent;
          copyBtn.textContent = 'Generating…';
          let link = null;
          try {
            const r = await syncIssueSetupToken();
            if (r.ok) {
              const isDefaultEndpoint = isDefaultSyncEndpoint(s.endpoint);
              // The token from the proxy already carries its own 't2.' prefix.
              const payload = isDefaultEndpoint ? r.token : `${s.endpoint}|${r.token}`;
              link = `${location.origin}${location.pathname}?centsSync=${encodeURIComponent(payload)}`;
            } else {
              toast('Could not create a setup link' + (r.message ? `: ${r.message}` : '') + '.');
            }
          } finally {
            copyBtn.disabled = false;
            copyBtn.textContent = originalLabel;
          }
          if (!link) return;
          linkInput.value = link;
          // Race the clipboard against a short timeout: a browser that
          // neither grants nor rejects the write (permission hang) must
          // still produce feedback, with the link pre-selected so a manual
          // copy is one tap away either way.
          let copied = false;
          try {
            await Promise.race([
              navigator.clipboard.writeText(link),
              new Promise((_, reject) => setTimeout(() => reject(new Error('clipboard timeout')), 900)),
            ]);
            copied = true;
          } catch { copied = false; }
          linkInput.select();
          toast(copied
            ? 'Setup link copied - open it on your other device. It works once and expires after 30 days.'
            : 'Copy the link above to use on your other device.');
        } }, 'Copy');
        modal.appendChild($('div', { style: 'margin-top:var(--space-6);padding-top:18px;border-top:1px solid var(--line);' },
          $('div', { class: 'eyebrow' }, 'Add another device'),
          $('p', { class: 'muted', style: 'font-size:var(--text-xs);margin:6px 0 10px;' }, 'Open this link on your other device and sync starts automatically - no password to type. Each link works once, so generate a fresh one per device. Anyone with an unused link can read and write your synced data, so keep it private. Links expire after 30 days.'),
          $('div', { style: 'display:flex;gap:var(--space-2);align-items:center;' }, linkInput, copyBtn),
        ));
      }

      modal.appendChild($('div', { style: 'margin-top:var(--space-6);padding-top:18px;border-top:1px solid var(--line);display:flex;justify-content:space-between;align-items:center;' },
        $('span', { class: 'muted', style: 'font-size:var(--text-xs);font-family:"Space Grotesk","Space Grotesk Fallback","Space Grotesk Fallback Roboto","Space Grotesk Fallback DejaVu",sans-serif;' }, 'Disconnect to wipe sync settings from this device.'),
        $('button', { type: 'button', class: 'btn btn-danger', onClick: () => {
          // Stop queued automatic pushes before removing credentials. A pending
          // timer must not revive a disconnected sync if the user reconnects
          // quickly; an in-flight request is protected by revision checks.
          cancelScheduledSyncPush();
          syncRevision++;
          clearSyncSettings();
          toast('Sync disabled.');
          notifySyncChange();
          close();
        } }, 'Disconnect'),
      ));
    }
  };

  renderBody();
  queueMicrotask(() => modal.querySelector('input')?.focus());
}

/** Pulse - the dashboard's single "how am I doing?" block.
    It merges the old morning digest, cash runway, financial pulse and spending
    forecast cards into one glance: a headline number, the key figures, and a
    tap-through to Insights for the full picture. */
/**
 * The dashboard's Pulse for a ledger with nothing in it.
 *
 * Every figure on the real pulse is zero on day one, and painting zeros as
 * status is what made a fresh install look like an emergency: a red "watch
 * out", "0/5 paid", empty gift cards, "Vouchers €0.00". A new user gets the
 * three things that actually start the app instead, in the order they matter.
 */
function getStartedCard() {
  const hasRecurring = Array.isArray(state.settings.recurring) && state.settings.recurring.length > 0;
  const step = (index, text, hint, action) => $('div', {
    style: 'display:flex;align-items:center;gap:var(--space-3);padding:var(--space-3) 0;',
  },
    $('span', {
      'aria-hidden': 'true',
      style: `width:22px;height:22px;flex-shrink:0;border-radius:var(--radius-pill);display:inline-flex;align-items:center;justify-content:center;font-size:var(--text-xs);font-weight:600;border:1px solid var(--line);color:var(--muted);`,
    }, String(index)),
    $('div', { style: 'flex:1;min-width:0;' },
      $('div', { style: 'font-size:var(--text-sm);font-weight:600;' }, text),
      $('div', { class: 'muted', style: 'font-size:var(--text-xs);margin-top:var(--space-1);' }, hint),
    ),
    action || null,
  );
  return $('div', { class: 'card financial-pulse', style: CARD_PADDING },
    $('div', { class: 'pulse-heading' },
      $('div', null,
        $('div', { style: 'display:flex;align-items:baseline;gap:var(--space-2);' },
          $('span', { class: 'serif', style: `font-size:${isNarrow() ? '24px' : '28px'};line-height:1.1;color:var(--muted);` }, 'Getting started'),
        ),
        $('div', { class: 'muted', style: 'font-size:var(--text-sm);margin-top:var(--space-1);' }, 'Three things to get started.'),
      ),
    ),
    step(1, 'Add your first entry', 'Use the + New entry button at the top of this page.'),
    step(2, 'Set your main balance', 'What is actually in the account today.',
      $('a', { href: '#balances', class: 'btn btn-ghost', style: 'padding:7px 14px;font-size:var(--text-xs);flex-shrink:0;' }, 'Set balance')),
    step(3, 'Add a recurring bill', hasRecurring ? 'Rent and subscriptions are on the list.' : 'Rent, subscriptions - the charges that arrive on schedule.',
      $('button', { type: 'button', class: 'btn btn-ghost', style: 'padding:7px 14px;font-size:var(--text-xs);flex-shrink:0;', onClick: () => openRecurringManager() }, hasRecurring ? 'Edit' : 'Add a bill')),
  );
}

function dashboardPulse(key, expenseSum, runningBalance) {
  const t = today();
  const todays = state.entries.filter(e => e.date === t && e.type !== 'note');
  const spentToday = todays.filter(isBudgetSpendingEntry).reduce((s, e) => s + e.amount, 0);
  const earnedToday = todays.filter(isBudgetIncomeEntry).reduce((s, e) => s + e.amount, 0);
  const todaySummary = todays.length
    ? `${todays.length} entr${todays.length === 1 ? 'y' : 'ies'}${spentToday ? ', −' + fmt(spentToday) : ''}${earnedToday ? ', +' + fmt(earnedToday) : ''}`
    : 'nothing yet';

  // Nothing recorded yet: the checklist, never the alarm below.
  if (!state.entries.length) return getStartedCard();

  const items = [];
  for (const r of state.settings.recurring || []) for (const date of upcomingOccurrences(r)) items.push({ rec: r, date });
  items.sort((a, b) => a.date.localeCompare(b.date));
  const next = items[0] || null;

  const runway = computeRunway(runningBalance);
  const forecast = spendingForecast(key);
  const projectionNeed = forecast.projectedReady ? '' : projectionNeeds(forecast);
  const comparison = monthComparison(key);
  // Safe to spend today: what's left of the budget divided by the days left
  // in the month. The one number that changes daily behaviour.
  const monthBudget = +state.settings.monthlyBudget || 0;
  const nowP = new Date();
  const daysLeftInMonth = Math.max(1, new Date(nowP.getFullYear(), nowP.getMonth() + 1, 0).getDate() - nowP.getDate() + 1);
  const remainingBudget = Math.max(0, monthBudget - expenseSum);
  const safeToday = monthBudget ? remainingBudget / daysLeftInMonth : null;

  // One headline: the single most important number, plus a plain sentence.
  let headline, caption, message, tone, status;
  if (runningBalance <= 0) {
    headline = fmt(0); caption = 'balance';
    message = 'Your balance is at or below zero.';
    tone = 'var(--negative)'; status = 'Watch out';
  } else if (runway.dailyAvg > 0 && runway.daysToZero !== null && runway.daysToZero <= 30) {
    headline = `${Math.max(1, runway.daysToZero)} days`; caption = 'to €0';
    message = 'At your current pace.';
    tone = 'var(--negative)'; status = 'Watch out';
  } else if (forecast.projectedReady && forecast.budget && forecast.projected > forecast.budget) {
    headline = `${Math.round((forecast.projected / forecast.budget) * 100)}%`; caption = 'of budget';
    message = `Projected ${fmt(forecast.projected)} against ${fmt(forecast.budget)}.`;
    tone = 'var(--negative)'; status = 'Over budget';
  } else if (forecast.budget && forecast.projectedReady) {
    headline = fmt(Math.max(0, forecast.remaining)); caption = 'left this month';
    message = 'You are comfortably within budget.';
    tone = 'var(--positive)'; status = 'On track';
  } else {
    headline = fmt(runningBalance); caption = 'balance';
    message = forecast.budget
      ? `Projection needs ${projectionNeed || 'more entries'}.`
      : 'Set a monthly budget to see your pace.';
    tone = 'var(--muted)'; status = '';
  }

  // Work this week, at a glance: the hours a rota has put in and the gross pay
  // they earn. Summed over the same Sunday→Saturday pay week the Tesco tab
  // uses, so this pill and that tab's week card always agree.
  let tescoWeek = null;
  if (((state.tesco && state.tesco.shifts) || []).length) {
    const rates = tescoRatesFor(state.settings);
    const weekStart = weekStartOf(t);
    let hours = 0, pay = 0;
    for (const s of state.tesco.shifts) {
      if (weekStartOf(s.date) !== weekStart) continue;
      const p = shiftPay(s, rates);
      if (p) { hours += p.hours; pay += p.gross; }
    }
    tescoWeek = stat('Tesco week', `${r2(hours)}h, ${fmt(r2(pay))}`,
      hours > 0 ? 'var(--positive)' : '',
      'Hours and gross pay from rota shifts in this Sunday-to-Saturday pay week.');
  }

  return $('div', { class: 'card financial-pulse', style: CARD_PADDING },
    $('div', { class: 'pulse-heading' },
      $('div', null,
        $('div', { class: 'card-title' }, 'Pulse'),
        $('div', { style: 'display:flex;align-items:baseline;gap:var(--space-2);margin-top:6px;' },
          $('span', { class: 'serif countup', 'data-countup-key': 'pulse-headline', style: `font-size:${isNarrow() ? '24px' : '28px'};line-height:1.1;color:${tone};` }, headline),
          $('span', { class: 'muted', style: 'font-size:var(--text-sm);' }, caption),
        ),
        $('div', { class: 'muted', style: 'font-size:var(--text-sm);margin-top:var(--space-1);' }, message),
      ),
      status ? $('span', { class: 'pulse-status', style: `color:${tone};border-color:${tone};` }, status) : null,
    ),
    $('div', { class: 'pulse-grid' },
      stat('Runway', runway.dailyAvg > 0 && runway.daysToZero !== null ? `${runway.daysToZero} days` : '-', null, 'Days until today\u2019s balance runs out at your current daily pace. Fixed charges like rent are spent, not repeated.'),
      stat('Spent', fmt(forecast.spent), 'var(--negative)', 'Everything this month that counts against your budget.'),
      stat('Projected', forecast.projectedReady ? fmt(forecast.projected) : 'Not yet',
        forecast.projectedReady ? 'var(--negative)' : null,
        'Where the month lands at your current pace. Needs 7 days and 3 variable spending entries.',
        projectionNeed ? `${projectionNeed} to go` : null),
      forecast.budget && forecast.projectedReady
        ? stat('Remaining', fmt(forecast.remaining), null, 'Your monthly budget minus the projected spend for this month.')
        : stat('Balance', fmt(runningBalance), null, 'Today\u2019s total balance across your account methods, from entries dated today or earlier.'),
      monthBudget ? stat('Safe today', fmt(safeToday), remainingBudget <= 0 ? 'var(--negative)' : '', 'What is left of this month\u2019s budget, shared over the days left in it.') : null,
      stat('Avg / day', fmt(forecast.dailyAverage), 'var(--negative)', 'This month\u2019s variable spending divided by the days elapsed \u2014 fixed bills left out.'),
      monthBudget && expenseSum > 0 && forecast.projectedReady ? stat('Burn rate', (() => {
        const pctProj = Math.round((forecast.projected / monthBudget) * 100);
        return pctProj > 100 ? $('span', { style: 'display:inline-flex;align-items:center;gap:5px;' }, iconSpan('alert', 'md'), `${pctProj}%`) : `${pctProj}%`;
      })(), null, 'This month projected at your current pace, as a share of your budget.') : null,
      tescoWeek,
    ),
    $('div', { style: 'display:flex;flex-wrap:wrap;gap:6px var(--space-5);margin-top:18px;font-size:var(--text-xs);color:var(--muted);' },
      $('span', null, 'Today ', $('span', { style: 'color:var(--ink);' }, todaySummary)),
      $('span', null, 'Next due ', $('span', { style: 'color:var(--ink);' }, next ? `${next.rec.details}${daysUntil(next.date) === 0 ? ' today' : ` in ${daysUntil(next.date)}d`}` : '-')),
    ),
    comparison.proratedPrevious > 0 ? $('div', { class: 'pulse-footnote muted' },
      `${comparison.difference <= 0 ? 'Down' : 'Up'} ${fmt(Math.abs(comparison.difference))} vs ${monthLabel(comparison.previousKey)} to date.`,
    ) : null,
    $('a', { href: '#insights', class: 'btn-link', style: 'margin-top:14px;font-size:var(--text-sm);' }, 'See details'),
  );
}

/* ── Monthly budget card ────────────────────────────────────────────────
 * The Pulse above owns the forecast figures; this card owns the budget
 * itself: what is left, the share used, and where the month is against the
 * spend. Its details modal breaks the same spend down by category (and
 * against each category's own target when one is set).
 */
function dashboardBudgetCard({ key, budget, spent, income, pct, cats }) {
  const now = new Date();
  const totalDays = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const daysLeft = Math.max(1, totalDays - now.getDate() + 1);
  const remaining = budget - spent;
  const over = remaining < 0;
  const elapsedPct = Math.min(100, (now.getDate() / totalDays) * 100);
  const usedPct = Math.min(100, pct);
  const detailsBtn = $('button', {
    type: 'button',
    class: 'btn-link budget-details-link',
    'aria-label': `Open ${monthLabel(key)} budget details`,
    onClick: (ev) => openBudgetDetails({
      key, budget, spent, income, cats, daysLeft, totalDays, opener: ev.currentTarget,
    }),
  }, 'Details');

  return $('div', { class: 'card budget-card' },
    $('div', { class: 'row between budget-card-head' },
      $('span', { class: 'eyebrow' }, 'Monthly budget'),
      detailsBtn,
    ),
    $('div', { class: 'budget-card-figure' },
      $('div', null,
        $('div', { class: 'serif budget-card-amount', style: `color:${over ? 'var(--negative)' : 'var(--ink)'};` }, over ? fmt(-remaining) : fmt(remaining)),
        $('div', { class: 'muted budget-card-caption' }, over ? 'over budget' : 'left to spend'),
      ),
      $('div', { class: 'budget-card-share' },
        $('div', { class: 'display-num budget-card-pct', style: `color:${pct > 90 ? 'var(--negative)' : 'var(--ink)'};` }, `${Math.round(pct)}%`),
        $('div', { class: 'muted budget-card-of' }, 'of budget'),
      ),
    ),
    $('div', { class: 'budget-meter', role: 'img', 'aria-label': `${Math.round(pct)}% of the budget spent, ${daysLeft} day${daysLeft === 1 ? '' : 's'} left` },
      $('div', { class: `budget-meter-fill${pct > 90 ? ' is-hot' : ''}`, style: `width:${usedPct}%` }),
      $('div', { class: 'budget-meter-tick', style: `left:${elapsedPct}%`, title: 'Where the month is' }),
    ),
    $('div', { class: 'budget-meter-labels' },
      $('span', null, `${fmt(spent)} of ${fmt(budget)}`),
      $('span', null, `${daysLeft} day${daysLeft === 1 ? '' : 's'} left`),
    ),
    // The Pulse block already carries Spent/Projected/Remaining/Avg-day/Burn;
    // keep only what it doesn't, as one compact line instead of a stat grid.
    $('div', { class: 'budget-card-foot' },
      $('span', null, 'Income ', $('span', { style: 'color:var(--positive);font-weight:600;' }, fmt(income))),
      $('span', null, 'Net ', $('span', { style: 'color:var(--ink);' }, fmt(totalForMonth(key)))),
    ),
  );
}

function openBudgetDetails({ key, budget, spent, income, cats, daysLeft, totalDays, opener }) {
  const now = new Date();
  const remaining = budget - spent;
  const over = remaining < 0;
  const usedPct = Math.min(100, (spent / budget) * 100);
  const elapsedPct = Math.min(100, (now.getDate() / totalDays) * 100);
  const forecast = spendingForecast(key);
  const projectionNeed = forecast.projectedReady ? '' : projectionNeeds(forecast);
  const catTargets = state.settings.categoryBudgets || {};
  const counts = {};
  for (const e of entriesForMonth(key).filter(isBudgetSpendingEntry)) {
    counts[e.category] = (counts[e.category] || 0) + 1;
  }

  const bg = modalBackdrop(() => close);
  const modal = $('div', {
    class: 'modal budget-details',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': `${monthLabel(key)} budget details`,
    tabindex: '-1',
  });
  const close = () => {
    document.removeEventListener('keydown', onEsc, true);
    bg.remove();
    if (opener && typeof opener.focus === 'function') opener.focus();
  };
  const onEsc = (ev) => {
    if (ev.key !== 'Escape') return;
    if (!isTopModal(bg)) return;
    ev.preventDefault();
    close();
  };
  document.addEventListener('keydown', onEsc, true);

  const detailStat = (label, value, tone, note) => $('div', { class: 'budget-detail-stat' },
    $('div', { class: 'eyebrow' }, label),
    $('div', { class: 'display-num', style: `font-size:var(--text-base);margin-top:var(--space-1);${tone ? `color:${tone};` : ''}` }, value),
    note ? $('div', { class: 'stat-note' }, note) : null,
  );

  const catRows = cats.map(([cat, val]) => {
    const target = +catTargets[cat] || 0;
    const catOver = target > 0 && val > target;
    const width = target > 0
      ? Math.min(100, (val / target) * 100)
      : Math.min(100, (val / budget) * 100);
    const right = target > 0
      ? `${fmt(val)} of ${fmt(target)}${catOver ? ' · over' : ''}`
      : `${Math.round((val / budget) * 100)}% of budget`;
    const n = counts[cat] || 0;
    return $('div', { class: 'budget-cat' },
      $('div', { class: 'budget-cat-head' },
        $('div', null,
          $('span', { class: 'budget-cat-name' }, categoryLabel(cat)),
          $('span', { class: 'muted budget-cat-count' }, `${n} entr${n === 1 ? 'y' : 'ies'}`),
        ),
        $('span', { class: 'tnum', style: catOver ? 'color:var(--negative);' : '' }, right),
      ),
      $('div', { class: 'budget-cat-meter' },
        $('div', { class: `budget-cat-fill${catOver ? ' is-over' : ''}`, style: `width:${width}%` }),
      ),
    );
  });

  modal.append(
    $('div', { class: 'row between', style: 'align-items:flex-start;margin-bottom:2px;' },
      $('div', null,
        $('h2', { class: 'serif', style: 'font-size:var(--text-2xl);margin:0;' }, `${monthLabel(key)} budget`),
        $('div', { class: 'muted', style: 'font-size:var(--text-sm);margin-top:var(--space-1);' }, `${fmt(spent)} spent of ${fmt(budget)}`),
      ),
      $('button', { type: 'button', class: 'btn-link', onClick: close, 'aria-label': 'Close budget details' }, 'Close'),
    ),
    $('div', {
      class: 'budget-meter budget-details-meter', role: 'meter',
      'aria-valuemin': '0', 'aria-valuemax': String(budget),
      'aria-valuenow': String(Math.min(budget, roundMoney(spent))),
      'aria-label': 'Monthly budget spent',
      'aria-valuetext': `${fmt(spent)} spent of ${fmt(budget)} budget (${Math.round(usedPct)}%). ${Math.round(elapsedPct)}% of the month has passed.`,
    },
      $('div', { class: `budget-meter-fill${usedPct > 90 ? ' is-hot' : ''}`, style: `width:${usedPct}%` }),
      $('div', { class: 'budget-meter-tick', style: `left:${elapsedPct}%`, 'aria-hidden': 'true' }),
    ),
    $('div', { class: 'budget-meter-labels' },
      $('span', null, over ? `${fmt(-remaining)} over budget` : `${fmt(remaining)} left`),
      $('span', null, `${daysLeft} day${daysLeft === 1 ? '' : 's'} left, ${Math.round(elapsedPct)}% of the month`),
    ),
    $('div', { class: 'budget-detail-stats' },
      detailStat('Projected', forecast.projectedReady ? fmt(forecast.projected) : 'Not yet',
        forecast.projectedReady && forecast.projected > budget ? 'var(--negative)' : null,
        projectionNeed ? `${projectionNeed} to go` : null),
      detailStat('Safe today', fmt(Math.max(0, remaining) / daysLeft), remaining <= 0 ? 'var(--negative)' : null),
      detailStat('Avg / day', fmt(forecast.dailyAverage), 'var(--negative)'),
    ),
    $('div', { class: 'budget-cat-heading' },
      $('span', { class: 'card-title-sm' }, 'By category'),
      $('span', { class: 'muted', style: 'font-size:var(--text-xs);' }, `${cats.length} categor${cats.length === 1 ? 'y' : 'ies'}`),
    ),
    cats.length
      ? $('div', { class: 'budget-cat-list' }, ...catRows)
      : emptyState({ icon: 'receipt', compact: true, title: 'Nothing logged against the budget yet', blurb: 'Spending in a category shows here.' }),
    $('div', { class: 'budget-details-foot' },
      $('span', null, 'Income ', $('span', { style: 'color:var(--positive);font-weight:600;' }, fmt(income))),
      $('span', null, 'Net ', $('span', { style: 'color:var(--ink);' }, fmt(totalForMonth(key)))),
      $('button', {
        type: 'button', class: 'btn-link', style: 'margin-left:auto;',
        onClick: () => {
          close();
          const input = document.getElementById('budget-input');
          if (input) { input.focus(); input.select(); }
        },
      }, 'Edit budget'),
    ),
  );
  bg.appendChild(modal);
  document.body.appendChild(bg);
  modal.focus();
}

// ---------- notifications ----------
// A toast is a message that leaves the screen, and "did that save?" is a
// question people ask a minute later. Every toast is therefore also kept in a
// short log, which the corner's Notifications pill opens - newest first, five
// shown.
//
// The list is DEVICE state, not part of the ledger: it is kept in this
// device's storage (so a reload, or a phone that was closed mid-action,
// still shows what happened), it is never synced, and it is not a second
// account of the data - the ledger holds the durable outcome, this holds the
// notice that pointed at it. A week is as long as a notice can still explain
// something, so anything older is dropped on read.
const NOTIF_SHOWN = 5;
const NOTIF_KEPT = 20;
// A notice is worth keeping while it can still explain something that just
// happened - a week is the same window the feedback route uses for its own
// records, and it is what stops a reload after a long gap from greeting the
// reader with a fortnight of history.
const NOTIF_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const NOTIF_TEXT_MAX = 400;
const NOTIF_KEY = () => PROFILE_KEYS.notifs;

/** The list as this DEVICE last saw it - like a phone's notification shade, not
 *  part of the ledger. Nothing here is ever synced: a notification describes
 *  something that just happened on THIS device. */
function readStoredNotifications() {
  try {
    const raw = JSON.parse(localStorage.getItem(NOTIF_KEY()));
    if (!raw || typeof raw !== 'object') return { items: [], seenAt: 0 };
    const now = Date.now();
    const items = (Array.isArray(raw.items) ? raw.items : [])
      .filter(n => n && typeof n.text === 'string' && n.text.trim()
        && Number.isFinite(n.at) && n.at <= now && now - n.at < NOTIF_MAX_AGE_MS)
      .slice(0, NOTIF_KEPT)
      .map(n => ({ text: String(n.text).slice(0, NOTIF_TEXT_MAX), at: n.at }));
    const seenAt = Number.isFinite(raw.seenAt) ? Math.min(raw.seenAt, now) : 0;
    return { items, seenAt };
  } catch {
    return { items: [], seenAt: 0 };
  }
}

function saveNotifications() {
  try {
    localStorage.setItem(NOTIF_KEY(), JSON.stringify({ items: notificationLog, seenAt: notificationSeenAt }));
  } catch {
    // Quota or blocked storage: this is a convenience list, and the ledger is
    // the thing that must not fail to save. It simply does not survive a reload.
  }
}

let notificationLog = [];
let notificationSeenAt = 0;
{
  const stored = readStoredNotifications();
  notificationLog = stored.items;
  notificationSeenAt = stored.seenAt;
}

function noteNotification(text) {
  const body = String(text == null ? '' : text).trim();
  if (!body) return;
  // One row per notice, even when two in a row read the same: a repeat is two
  // things that happened, and the time beside each is half of what the list is
  // for - collapsing them would keep only the newer timestamp.
  notificationLog.unshift({ text: body.slice(0, NOTIF_TEXT_MAX), at: Date.now() });
  if (notificationLog.length > NOTIF_KEPT) notificationLog.length = NOTIF_KEPT;
  saveNotifications();
}

const unreadNotificationCount = () => notificationLog.filter(n => n.at > notificationSeenAt).length;

function notificationAge(ts) {
  const secs = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (secs < 45) return 'just now';
  const mins = Math.round(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  return hours < 24 ? `${hours}h ago` : friendlyDate(localDateKey(new Date(ts)));
}

function openNotifications() {
  // Opening it is reading it: the badge clears on the way in, and the list
  // below is still what just happened (it is timed, not "seen").
  notificationSeenAt = Date.now();
  saveNotifications();
  const bg = modalBackdrop(() => close);
  const modal = $('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Notifications', tabindex: '-1', style: 'max-width:440px;' });
  bg.appendChild(modal);
  document.body.appendChild(bg);
  const close = () => { document.removeEventListener('keydown', onEsc, true); bg.remove(); render(); };
  const onEsc = (ev) => { if (ev.key === 'Escape') { if (!isTopModal(bg)) return; ev.preventDefault(); close(); } };
  document.addEventListener('keydown', onEsc, true);

  const sub = $('div', { class: 'muted', style: 'font-size:var(--text-xs);margin-top:var(--space-1);line-height:1.45;' });
  const list = $('div', { class: 'notif-list' });
  // Clear all is offered only while there is something to clear - a control
  // that would do nothing is a control that has to be reasoned about.
  const clearAll = $('button', {
    type: 'button', class: 'btn-link notif-clear',
    onClick: () => { notificationLog = []; saveNotifications(); draw(); },
  }, 'Clear all');

  /* Dismissing one row removes that notice, not the list: a notification is a
     thing that happened, and this is the reader saying they are done with it.
     Entries are matched by reference, so two notices with identical text are
     still two rows and only the tapped one goes. */
  function dismiss(entry) {
    // Removing the row destroys the button that was just used, so focus is
    // carried to the row that takes its place (or Clear all when it was the
    // last one) instead of falling back to the document - otherwise a keyboard
    // reader is dropped out of the sheet on every dismissal.
    const before = [...list.querySelectorAll('.notif-dismiss')];
    const from = before.indexOf(document.activeElement);
    notificationLog = notificationLog.filter(n => n !== entry);
    saveNotifications();
    draw();
    if (from < 0) return;
    const after = [...list.querySelectorAll('.notif-dismiss')];
    (after[Math.min(from, after.length - 1)] || clearAll).focus({ preventScroll: true });
  }

  function draw() {
    const rows = notificationLog.slice(0, NOTIF_SHOWN);
    sub.textContent = rows.length
      ? `The last ${rows.length} of this device, newest first.`
      : 'Nothing has happened yet on this device.';
    clearAll.hidden = !rows.length;
    list.replaceChildren(...(rows.length ? rows.map(entry => {
      const row = $('div', { class: 'notif-row' },
        $('span', { class: 'muted notif-row-age' }, notificationAge(entry.at)),
        $('span', { class: 'notif-row-text' }, entry.text),
        $('button', {
          type: 'button', class: 'notif-dismiss',
          'aria-label': `Dismiss notification: ${entry.text}`,
          onClick: () => dismiss(entry),
        }, iconSpan('close', 'sm')),
      );
      // Swipe either way to be rid of it - the same gesture the home screen's
      // notification cards use, so it behaves the way the reader already knows
      // (a drag past a third of the row dismisses, anything less springs back,
      // and a swipe that ends on the × does not also fire it).
      attachSwipeDismiss(row, () => dismiss(entry));
      return row;
    }) : [$('div', { class: 'muted notif-row notif-row-empty' },
      'Nothing yet on this device. Saves, balance changes, imports and deletions are noted here as they happen.')]));
    // The badge is a second view of this list, so it is redrawn with it.
    refreshCornerDock();
  }

  modal.append(
    $('div', { style: 'display:flex;justify-content:space-between;align-items:flex-start;gap:var(--space-3);margin-bottom:6px;' },
      $('div', null,
        $('h2', { style: 'font-family:"Space Grotesk","Space Grotesk Fallback","Space Grotesk Fallback Roboto","Space Grotesk Fallback DejaVu",sans-serif;font-weight:400;font-size:var(--text-xl);margin:0;' }, 'Notifications'),
        sub,
      ),
      $('div', { style: 'display:flex;gap:var(--space-3);flex-shrink:0;' },
        clearAll,
        $('button', { type: 'button', class: 'btn-link', onClick: close, 'aria-label': 'Close' }, 'Close'),
      ),
    ),
    list,
  );
  draw();
  queueMicrotask(() => modal.focus());
}

// ---------- toast ----------
// Toasts stack instead of replacing each other, so a later action can't wipe
// out an earlier toast's Undo button. The undo action is snapshotted at
// creation time (not looked up when clicked), and the stack is capped so a
// rapid burst can't pile up forever.
const MAX_TOASTS = 3;
// durationMs is optional and only for a notice that has to be read rather than
// glimpsed (see the mirror gap's own toast): everything else keeps the defaults,
// which is what keeps a toast from becoming a banner nobody dismisses.
function toastHost() {
  let host = document.querySelector('.toast-host');
  if (!host) host = $('div', { class: 'toast-host' });
  // The host is fixed to the bottom of the viewport, outside the screen flow,
  // so a repaint does not remove it and it never pushes the page content.
  if (host.parentNode !== document.body) document.body.appendChild(host);
  return host;
}

/** Lift the corner undo dock above a visible toast so the two fixed bottom
 *  stacks do not overlap. The 8px gap matches the toast stack's own gap. */
function setToastDockLift(height) {
  if (!document.body) return;
  if (height > 0) document.body.style.setProperty('--toast-dock-lift', `${Math.round(height + 8)}px`);
  else document.body.style.removeProperty('--toast-dock-lift');
}

function toast(text, undoFn, undoLabel, durationMs) {
  // The same message that appears for a moment is kept for the Notifications
  // sheet (see noteNotification), so this is the one place a notice is raised.
  noteNotification(text);
  const host = toastHost();
  // Snapshot the undo at creation: an explicit undoFn wins, otherwise capture
  // the currently-tracked action so an old toast never undoes a newer one.
  const tracked = _undoStack[0];
  const runUndo = undoFn || (tracked ? () => undoAction(tracked) : null);
  const removeToast = () => {
    t.remove();
    if (host.isConnected && !host.children.length) {
      host.remove();
      setToastDockLift(0);
    } else if (host.isConnected) {
      setToastDockLift(host.getBoundingClientRect().height);
    }
  };
  const children = [text];
  if (runUndo) {
    children.push($('button', { type: 'button', class: 'toast-undo', onClick: () => { runUndo(); removeToast(); } }, undoLabel || (runUndo ? 'Undo' : '')));
  }
  const t = $('div', { class: 'toast', role: 'status', 'aria-live': 'polite' }, ...children);
  host.appendChild(t);
  while (host.children.length > MAX_TOASTS) host.firstElementChild.remove();
  setToastDockLift(host.getBoundingClientRect().height);
  // Toasts carrying an Undo button stay long enough to read and act on;
  // plain notifications dismiss quickly.
  setTimeout(removeToast, durationMs || (runUndo ? 5000 : 2200));
}

// ── Swipe-to-dismiss (Android-style) ─────────────────────────────────────────
// Any home-screen notification card can be swiped away horizontally. The page
// keeps vertical scrolling (touch-action: pan-y); only a horizontal drag moves
// the card. A drag past ~a third of the card's width animates it off-screen and
// fires onDismiss once; anything less springs back. Taps on the card's own
// links/buttons still work - only a real dismissal suppresses the click it
// would otherwise trigger.
function attachSwipeDismiss(el, onDismiss) {
  el.style.touchAction = 'pan-y';
  let startX = 0, startY = 0, dx = 0, dragging = false, dismissed = false, activePointerId = null;
  const threshold = () => Math.max(90, el.offsetWidth * 0.32);
  const setX = (x, animate) => {
    el.style.transition = animate ? 'transform .3s cubic-bezier(0.2,0.8,0.2,1), opacity .3s ease' : 'none';
    el.style.transform = `translateX(${x}px)`;
    el.style.opacity = String(Math.max(0, 1 - Math.abs(x) / (el.offsetWidth * 1.3)));
  };
  const springBack = () => {
    setX(0, true);
    setTimeout(() => { el.style.opacity = ''; dx = 0; dragging = false; }, 300);
  };
  const resetInline = () => {
    el.style.transition = 'none';
    el.style.transform = '';
    el.style.opacity = '';
    dx = 0; dragging = false;
  };
  const cleanup = () => {
    activePointerId = null;
    window.removeEventListener('pointermove', onMove, true);
    window.removeEventListener('pointerup', release, true);
    window.removeEventListener('pointercancel', cancel, true);
  };
  const cancel = () => { resetInline(); cleanup(); };
  const onMove = e => {
    if (e.pointerId !== activePointerId) return;
    const curX = e.clientX - startX, curY = e.clientY - startY;
    if (!dragging) {
      // Not a horizontal drag yet - let taps and vertical scroll through.
      if (Math.abs(curX) < 6 || Math.abs(curY) > Math.abs(curX)) return;
      dragging = true;
    }
    dx = curX;
    setX(dx, false);
  };
  const release = () => {
    if (!dragging) { cleanup(); return; }
    dragging = false;
    if (Math.abs(dx) > threshold()) {
      dismissed = true;
      setX((el.offsetWidth + 60) * (dx >= 0 ? 1 : -1), true);
      setTimeout(() => { if (el.parentNode) el.remove(); onDismiss(); }, 280);
    } else {
      springBack();
    }
    cleanup();
  };
  el.addEventListener('pointerdown', e => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (activePointerId !== null) return;
    activePointerId = e.pointerId;
    startX = e.clientX; startY = e.clientY; dx = 0; dragging = false; dismissed = false;
    // Track on window during the drag: the finger can leave the card, and this
    // keeps working even when the browser hasn't granted implicit capture.
    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerup', release, true);
    window.addEventListener('pointercancel', cancel, true);
  });
  // A real swipe ending on the card's link/button must not activate it.
  el.addEventListener('click', e => {
    if (dismissed) { e.preventDefault(); e.stopPropagation(); }
  }, true);
}

// Notification dismissals are device-local (like a phone's notification shade)
// and never sync. An alert
// stays dismissed while its condition holds and re-arms automatically once the
// condition clears, so a genuinely new event notifies again.
const ALERT_DISMISS_KEY = () => PROFILE_KEYS.alerts;
function readAlertDismissals() {
  try { return JSON.parse(localStorage.getItem(ALERT_DISMISS_KEY())) || {}; } catch { return {}; }
}
function alertDismissed(id) {
  return !!readAlertDismissals()[id];
}
function setAlertDismissed(id, dismissed) {
  const map = readAlertDismissals();
  if (dismissed) map[id] = true; else delete map[id];
  try { localStorage.setItem(ALERT_DISMISS_KEY(), JSON.stringify(map)); } catch {}
}

// ---------- the Tesco tab's folded cards ----------
// tesco.js decides WHAT is folded and asks for nothing else: browser storage is
// off limits there (check-receipt-photo pins that this file never touches
// localStorage), and this choice is a view preference anyway 
// device-local, never part of the synced document.
const TESCO_FOLD_PREFIX = 'cents:tesco-fold:';
function foldGet(id, fallback) {
  try {
    const raw = localStorage.getItem(TESCO_FOLD_PREFIX + id);
    if (raw !== null) return raw === '1';
  } catch { /* storage unavailable: fall back to the default */ }
  return fallback;
}
function foldSet(id, open) {
  try { localStorage.setItem(TESCO_FOLD_PREFIX + id, open ? '1' : '0'); } catch { /* ignore */ }
}

// Offer the persisted undo journal after a reload. The toast is transient, but
// the journal is kept until it is actually undone (or superseded) so the
// persistent Undo button keeps offering it after the toast expires.
function offerPersistedUndo() {
  // Walk spent records off the front first: one whose data is already back in
  // the document must not go on hiding the action behind it on every reload.
  let journal = loadUndoJournal();
  while (journal && (journal.entries?.length || journal.checkpoints?.length)) {
    const missing = missingJournalData(journal);
    if (missing.entries.length || missing.checkpoints.length) break;
    popUndoJournal();
    journal = loadUndoJournal();
  }
  if (!journal || !(journal.entries?.length || journal.checkpoints?.length)) return;
  toast(`You can undo “${journal.label || 'that change'}” from before your last reload.`, () => {
    restoreUndoJournal(journal);
    toast(`Undone: ${journal.label || 'that change'}`);
    dropUndoJournal(journal);
    render();
  }, 'Undo');
}

// ---------- render scheduling ----------
function captureFocusedField() {
  const active = document.activeElement;
  const main = document.getElementById('app');
  // Never restore focus from a modal or another surface outside the app mount.
  // Those surfaces own their focus while the underlying app is rebuilt.
  if (!active || !main || !main.contains(active) || !/^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName)) return null;
  return {
    id: active.id || '',
    ariaLabel: active.getAttribute('aria-label') || '',
    type: active.getAttribute('type') || '',
    selectionStart: typeof active.selectionStart === 'number' ? active.selectionStart : null,
    selectionEnd: typeof active.selectionEnd === 'number' ? active.selectionEnd : null,
  };
}

function restoreFocusedField(snapshot) {
  if (!snapshot) return;
  const main = document.getElementById('app');
  if (!main) return;
  const fields = main.querySelectorAll('input, textarea, select');
  const field = [...fields].find(candidate =>
    (snapshot.id && candidate.id === snapshot.id)
    || (snapshot.ariaLabel && candidate.getAttribute('aria-label') === snapshot.ariaLabel
      && (!snapshot.type || candidate.getAttribute('type') === snapshot.type))
  );
  if (!field) return;
  field.focus({ preventScroll: true });
  if (snapshot.selectionStart !== null && typeof field.setSelectionRange === 'function') {
    const end = snapshot.selectionEnd ?? snapshot.selectionStart;
    const length = field.value?.length ?? 0;
    field.setSelectionRange(Math.min(snapshot.selectionStart, length), Math.min(end, length));
  }
}

// ---------- top-level render ----------
function flushRender() {
  libCleanup(); // destroy stale vendor-widget instances (flatpickr / tippy / sortable) before re-render
  try {
    _render();
  } catch (e) {
    // Error boundary: if anything in the render pipeline throws, draw a plain
    // page in place of the screen. The stack goes to the console, never to the
    // reader: a trace is not something a person can act on.
    var mount = document.getElementById('app');
    if (!mount) return;
    mount.innerHTML =
      '<div style="position:fixed;inset:0;display:flex;align-items:center;justify-content:center;padding:var(--space-7);background:var(--bg);font-family:&quot;Space Grotesk&quot;,system-ui,sans-serif;z-index:9999;">' +
        '<div style="max-width:560px;padding:var(--space-7) 36px;border:1px solid var(--line);border-radius:16px;background:var(--card);line-height:1.55;font-size:var(--text-md);box-shadow:var(--shadow-lg);">' +
          '<div style="font-family:&quot;Space Grotesk&quot;,system-ui,sans-serif;font-size:var(--text-xl);color:var(--ink);">cents.</div>' +
          '<h1 style="font-family:&quot;Space Grotesk&quot;,system-ui,sans-serif;font-weight:600;font-size:var(--text-2xl);margin:var(--space-1) 0 var(--space-2);">This screen could not be drawn.</h1>' +
          '<p style="margin:var(--space-3) 0 0;">Your entries are safe on this device. Reload the page to try again.</p>' +
          '<ol style="padding-left:22px;margin:var(--space-3) 0 0;"><li>Reload the page.</li><li>If it happens again, open the menu and choose <strong>Data</strong> &rarr; <strong>Export data</strong> to keep a copy.</li></ol>' +
        '</div>' +
      '</div>';
    console.error('Render crashed:', e);
  }
}

function render() {
  if (renderFrame !== null) return;
  const tick = ++renderTick;
  let flushed = false;
  const flush = () => {
    if (flushed || tick !== renderTick) return;
    flushed = true;
    renderFrame = null;
    flushRender();
  };
  if (typeof window.requestAnimationFrame === 'function') window.requestAnimationFrame(flush);
  // Watchdog: rAF can be throttled or blocked outright (occluded iframe,
  // background tab, embedded webview), which would silently freeze every
  // subsequent navigation since render only ever flushed on the animation
  // frame. Keep a short timer as a guaranteed flush - whichever fires first
  // wins, and the `flushed` guard keeps it idempotent.
  renderFrame = window.setTimeout(flush, 24);
}

/** Render synchronously, for a View Transition update callback. */
function renderNow() {
  renderTick++;
  if (renderFrame !== null) { window.clearTimeout(renderFrame); renderFrame = null; }
  flushRender();
}

/**
 * A route change: one render, wrapped in a View Transition when the browser
 * supports it and motion is not reduced. withViewTransition (motion.js) has
 * a 90ms budget, so a document that cannot capture a frame still renders
 * immediately and skips the transition; without support it falls back to the
 * usual next-frame render. No control is held past that budget.
 */
function renderRoute() {
  withViewTransition(renderNow, render);
}

function _render() {
  const main = document.getElementById('app');
  if (!main) return;
  relDash();
  const focusedField = captureFocusedField();
  const pendingFocusTarget = pendingBalanceFocus;
  pendingBalanceFocus = null;
  // Keep the app mount completely empty while locked. The PIN overlay is
  // deliberately mounted before the first render, so a refresh never paints
  // financial UI behind it or briefly exposes the header/navigation.
  const locked = hasPinLock() && !pinUnlocked;
  const scrollY = window.scrollY;
  // Preserve the header's sticky state across a same-route repaint: the header
  // is rebuilt below, and without is-sticky at a scrolled position it would
  // jump off-screen until the next scroll event.
  const prevHdr = window.__stickyHdr && window.__stickyHdr.isConnected ? window.__stickyHdr : null;
  const keepHdrState = prevHdr ? {
    sticky: prevHdr.classList.contains('is-sticky'),
    hidden: prevHdr.classList.contains('head-hidden'),
  } : null;
  main.innerHTML = '';
  // inert (not aria-hidden): if focus ever lands inside the locked mount the
  // browser would otherwise warn about hiding a focused element, and inert
  // additionally blocks programmatic focus from re-entering it.
  main.toggleAttribute('inert', locked);
  if (locked) {
    document.querySelector('.toast-host')?.remove();
    document.body.style.removeProperty('--toast-dock-lift');
    return;
  }
  main.removeAttribute('inert');
  // Whether this render is a route change or a repaint of the screen already up.
  // It no longer decides an animation  a route change animates nothing  only
  // where the page sits and who holds focus once it has drawn.
  const route = currentRoute();
  const firstRender = lastRenderedRoute === null;
  const routeChanged = route !== lastRenderedRoute;
  lastRenderedRoute = route;
  if (routeChanged && !firstRender) document.title = 'cents. - ' + titleFor(route);
  const headerEl = renderHeader();
  // Apply the old header state before insertion, so a fresh header at a
  // scrolled position starts hidden instead of transitioning in and out.
  if (!routeChanged && keepHdrState) {
    if (keepHdrState.sticky) headerEl.classList.add('is-sticky');
    if (keepHdrState.hidden) headerEl.classList.add('head-hidden');
  }
  main.appendChild(headerEl);
  // The header carries the sync indicator, so repaint it once its node is in
  // the document  a route change would otherwise blank it until the next event.
  renderSyncIndicator();
  // The History table gets the full window width on desktop (>=1024px) so all
  // columns fit without horizontal scrolling; every other route keeps the
  // 980px reading column. The attribute drives .shell/.history-row overrides
  // and the footer width in styles.css.
  if (route === 'history' && state.entries.length > 0 && window.matchMedia && window.matchMedia('(min-width: 1024px)').matches) {
    document.body.setAttribute('data-wide', '');
  } else {
    document.body.removeAttribute('data-wide');
  }
  // The redesigned dashboard carries a desktop sidebar and a wider workspace;
  // the attribute drives the shell width and the two-column layout in CSS.
  if (route === 'dashboard') document.body.setAttribute('data-dashboard', '');
  else document.body.removeAttribute('data-dashboard');
  // Every route carries the desktop sidebar, so every route sets this. Its CSS
  // only applies from 1024px, where the sidebar is shown; phone and tablet stay
  // exactly as they were.
  document.body.setAttribute('data-sidebar', '');
  // The printed History sheet keys on the route, so a direct Ctrl+P gets the same
  // layout as the screen's Print button. No screen rule reads this attribute.
  document.body.setAttribute('data-route', route);
  const screen = $('main', { class: 'shell screen', id: 'screen', tabindex: '-1' });
  // A same-route repaint must not replay the below-the-fold scroll reveal on
  // cards that are already on screen (the History table after a delete would
  // otherwise slide and fade 12px again).
  if (!routeChanged) screen.dataset.noReveal = '1';
  // ONE h1 per page. The routes that draw their own visible page title (New
  // entry, History, Balances, Insights, Tesco Pay) own it; a route drawn
  // without one (Dashboard) gets this hidden heading instead, and it doubles as
  // the skip link's landing target. Adding it unconditionally put two h1
  // elements in the document on every route with a visible title.
  if (!TABS.filter(r => r !== 'dashboard').includes(route)) {
    screen.appendChild($('h1', { class: 'sr-only' }, titleFor(route)));
  }
  // A previous History render may have left its print-only table outside #app.
  document.getElementById('history-print-root')?.remove();
  let view;
  switch (route) {
    case 'add': {
      const mod = screenModule('add');
      view = mod ? mod.screenAdd() : loadingSkeleton('New entry');
      break;
    }
    case 'history': {
      const mod = screenModule('history');
      view = mod ? mod.screenHistory() : loadingSkeleton('History');
      break;
    }
    case 'balances': {
      const mod = screenModule('balances');
      view = mod ? mod.screenBalances() : loadingSkeleton('Balances');
      break;
    }
    case 'tesco': {
      const tesco = tescoScreen();
      if (tesco) {
        view = tesco.screenTesco({
          // loadVendor is handed over too: the workbook import in the Tesco data
          // card is the one thing in tesco.js that fetches a library of its own
          // (SheetJS).
          getState: () => state, $, iconSpan, toast, persist, render, trackAction, swalConfirm, fmt, stackModal, isTopModal, modalBackdrop, loadVendor,
          // Which of its cards are folded, read and written by app.js (see
          // foldGet): tesco.js itself never touches browser storage.
          foldGet, foldSet, openSettings,
          // The ledger's half of a Tesco commit: recording a week's pay writes
          // its Balances entry in the same undo step (see the function above).
          recordTescoPayToLedger,
        });
      } else {
        view = tescoLoadingCard();
      }
      break;
    }
    case 'insights': {
      const insights = insightsScreen();
      view = insights ? insights.screenInsights() : insightsLoadingCard();
      break;
    }
    default:         view = screenDashboard();
  }
  if (route === 'dashboard') {
    screen.appendChild(view);
  } else {
    // Desktop sidebar only (>=1024px); phones skip building its hidden DOM.
    const sideMonth = entriesForMonth(monthKey(localDateKey(new Date()))).filter(isBudgetSpendingEntry);
    const sideSpent = sideMonth.reduce((sum, e) => sum + e.amount, 0);
    screen.appendChild($('div', { class: 'dash-layout' },
      dashboardSidebar({ budget: +state.settings.monthlyBudget || 0, spent: sideSpent, route }),
      $('div', { class: 'page-main' }, view),
    ));
  }
  main.appendChild(screen);
  // Motion polish: scroll reveals, one-time count-ups and chart growth.
  initScreenMotion(screen);

  // Bottom tab bar on mobile
  const route2 = currentRoute();
  const tabIconSVG = (id) => {
    const icons = {
      dashboard: { outline: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg>', filled: '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none" aria-hidden="true"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg>' },
      add: { outline: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="16"/><line x1="8" y1="12" x2="16" y2="12"/></svg>', filled: '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none" aria-hidden="true"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm5 11h-4v4h-2v-4H7v-2h4V7h2v4h4v2z"/></svg>' },
      history: { outline: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>', filled: '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none" aria-hidden="true"><path d="M11.99 2C6.47 2 2 6.48 2 12s4.47 10 9.99 10C17.52 22 22 17.52 22 12S17.52 2 11.99 2zM12 20c-4.42 0-8-3.58-8-8s3.58-8 8-8 8 3.58 8 8-3.58 8-8 8zm.5-13H11v6l5.25 3.15.75-1.23-4.5-2.67z"/></svg>' },
      insights: { outline: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="12" width="4" height="9"/><rect x="10" y="6" width="4" height="15"/><rect x="17" y="3" width="4" height="18"/></svg>', filled: '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none" aria-hidden="true"><path d="M5 9.2h3V19H5zM10.6 5h2.8v14h-2.8zm5.6 8H19v6h-2.8z"/></svg>' },
      balances: { outline: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 7H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h12"/><path d="M20 7v13a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7"/><rect x="16" y="11" width="4" height="5" rx="1"/></svg>', filled: '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none" aria-hidden="true"><path d="M4 4h14a3 3 0 0 1 3 3v1h-4.5a2.5 2.5 0 0 0 0 5H21v3a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V7a3 3 0 0 1 1-2.2A3 3 0 0 1 4 4z"/><rect x="14" y="10" width="4" height="2" rx="1"/></svg>' },
      tesco: { outline: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="7.5" width="18" height="12.5" rx="2"/><path d="M8.5 7.5V6a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v1.5"/><path d="M3 12.5h18"/></svg>', filled: '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none" aria-hidden="true"><path d="M9 4h6a3 3 0 0 1 2.83 2H8.5A2.5 2.5 0 0 0 6 8.5V19H5a2 2 0 0 1-2-2V6.5A1.5 1.5 0 0 1 4.5 5H6a3 3 0 0 1 3-1z"/><rect x="7" y="8" width="14" height="12" rx="2"/></svg>' },
    };
    const set = icons[id] || icons.dashboard;
    return $('span', { class: 'bottom-tab-icon', 'aria-hidden': 'true' },
      $('span', { class: 'tab-icon-outline', innerHTML: set.outline }),
      $('span', { class: 'tab-icon-filled', innerHTML: set.filled }),
    );
  };
  const tabItems = TABS.map((id, index) => ({ id, label: ['Overview', 'New entry', 'History', 'Balances', 'Tesco Pay', 'Insights'][index] }));
  main.appendChild($('nav', { class: 'bottom-tab-bar', 'aria-label': 'Mobile navigation' },
    ...tabItems.map(t => $('a', { href: `#${t.id}`, class: 'bottom-tab', 'aria-current': t.id === route2 ? 'page' : null },
      tabIconSVG(t.id),
      $('span', null, t.label),
    )),
  ));

  // Focus the Add form only when navigation created it. Same-route renders
  // restore the user's existing field/caret instead, so typing never jumps.
  if (routeChanged && route === 'add') {
    const form = main.querySelector('[data-route-initial-focus="true"]');
    const target = form?.querySelector(`#${form.dataset.firstFocus || 'f-amount'}`);
    if (target) {
      // Programmatic arrival focus skips the focus transition: no animation
      // plays before the reader acts (anti-slop rule 15).
      target.classList.add('focus-instant');
      target.focus({ preventScroll: true });
      requestAnimationFrame(() => requestAnimationFrame(() => target.classList.remove('focus-instant')));
    }
  } else if (routeChanged && !firstRender) {
    screen.focus({ preventScroll: true });
  }

  main.appendChild($('footer', { style: 'max-width:var(--shell-max,980px);margin:0 auto;padding:40px 28px calc(96px + env(safe-area-inset-bottom, 0px));color:var(--muted);font-size:var(--text-xs);display:flex;justify-content:space-between;flex-wrap:wrap;gap:var(--space-3);' },
    $('span', null, String(state.entries.length), ` entr${state.entries.length === 1 ? 'y' : 'ies'} `, getSyncSettings().enabled ? 'cloud-synced' : 'stored locally'),
    $('span', { style: 'display:flex;justify-content:flex-end;flex-wrap:wrap;gap:0 var(--space-2);align-items:center;' },
      $('button', { type: 'button', class: 'footer-action', onClick: () => {
        const startY = window.scrollY;
        if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
          window.scrollTo(0, 0);
          return;
        }
        window.scrollTo({ top: 0, behavior: 'smooth' });
        // Some embedded webviews have smooth scrolling disabled and silently
        // ignore the options form of scrollTo; jump instantly when nothing
        // started moving.
        setTimeout(() => { if (window.scrollY === startY && startY > 0) window.scrollTo(0, 0); }, 80);
      } }, iconSpan('arrow-up', 'sm'), 'Top'),
    ),
  ));

  // The corner dock: the undo list, when there is something to undo (see
  // renderCornerDock). Notifications live in the top bar.
  const cornerDock = renderCornerDock();
  if (cornerDock) main.appendChild(cornerDock);

  // Route changes should land at the top of the page; only same-route
  // re-renders restore the user's scroll position.
  window.scrollTo(0, routeChanged ? 0 : scrollY);
  // Rebuilding a same-route screen should not make typing/searching lose focus
  // or move the caret. Newly opened forms still manage their own initial focus.
  if (!routeChanged) restoreFocusedField(focusedField);
  // A saved balance editor asks for its row control back after the repaint,
  // by method id, because the old row element was replaced with the screen.
  if (!routeChanged && pendingFocusTarget) {
    const targetRow = [...main.querySelectorAll('.balance-editor-row[data-balance-method]')]
      .find(candidate => candidate.getAttribute('data-balance-method') === pendingFocusTarget.methodId);
    const targetControl = pendingFocusTarget.control && targetRow
      ? [...targetRow.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === pendingFocusTarget.control)
      : null;
    (targetControl || targetRow)?.focus({ preventScroll: true });
  }

  // Sticky header - register the scroll listener once. The header is rebuilt on
  // every render, so the cached element is refreshed here on each render. The
  // handler is rAF-throttled and only touches the DOM when the state changes.
  if (!window.__stickyInit) {
    window.__stickyInit = true;
    let lastScroll = 0;
    let rafId = null;
    const applySticky = () => {
      rafId = null;
      const hdr = window.__stickyHdr;
      if (!hdr || !hdr.isConnected) return;
      // Idempotent: classList.toggle with a boolean is a DOM no-op when the
      // class already matches, so this still only touches the DOM on change.
      // is-sticky is always ensured - the header is rebuilt on every render
      // and the fresh element never has it.
      if (!hdr.classList.contains('is-sticky')) hdr.classList.add('is-sticky');
      const now = window.scrollY;
      hdr.classList.toggle('head-hidden', now > 80 && now > lastScroll);
      lastScroll = now;
    };
    window.addEventListener('scroll', () => {
      const hdr = window.__stickyHdr;
      if (!hdr || !hdr.isConnected) {
        window.__stickyHdr = document.querySelector('.app-header');
        if (!window.__stickyHdr) return;
        if (!window.__stickyHdr.classList.contains('is-sticky')) window.__stickyHdr.classList.add('is-sticky');
      }
      if (rafId === null) rafId = requestAnimationFrame(applySticky);
    }, { passive: true });
  }
  // Refresh the cached element - the header is rebuilt on every render.
  window.__stickyHdr = document.querySelector('.app-header');
}

// ---- PWA install prompt ----
// Chrome/Edge fire `beforeinstallprompt` once the site is installable. We
// capture it so the in-app "Install app" menu row can trigger the native
// prompt directly (the browser's own install menu stays available too).
let deferredInstallPrompt = null;

function isStandaloneApp() {
  return !!((window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true);
}

function canInstallApp() {
  return !!deferredInstallPrompt && !isStandaloneApp();
}

async function promptInstall() {
  if (!deferredInstallPrompt) return;
  const evt = deferredInstallPrompt;
  deferredInstallPrompt = null;
  evt.prompt();
  const choice = await evt.userChoice;
  if (choice && choice.outcome === 'accepted') toast('App installing…');
}

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
});

window.addEventListener('appinstalled', () => {
  deferredInstallPrompt = null;
  toast('App installed.');
});

window.addEventListener('DOMContentLoaded', () => {
  // Tell the inline boot splash to step aside the moment the app is in
  // control - the lock/onboarding overlays mount on <body>, not #app, so
  // "mount has children" can't be the signal. Set before anything renders.
  // Also clear the "did not start" alarm: the app is running now, so a slow
  // start must never leave that panel over the working app.
  if (typeof window.__centsClearBootFail === 'function') window.__centsClearBootFail();
  window.__centsBooted = true;
  // Booted means the shell is in control, not that the screens are usable:
  // the component scripts still wait for cents:ready (after unlock or after
  // the first-run setup sheet closes), so the lock and onboarding screens do
  // not fetch them. See index.html.
  try { window.dispatchEvent(new Event('cents:booted')); } catch (e) {}
  // Focus follows every modal, from the moment the first one opens (see
  // syncModalFocusTrap)  installed at boot rather than by each modal, so a modal
  // added later is trapped without remembering to ask.
  wireModalFocusTrap();
  // Android's back gesture closes the top sheet, and a line shared into the app
  // is handed to the Add screen. Both are installed here rather than by the
  // sheets themselves, for the reason the focus trap is: a surface added later
  // is covered without anyone remembering to ask.
  wireBackGesture();
  readSharedText();
  // Ask the browser to keep this origin's storage. A no-op once granted (and
  // silent when the browser has no such API): the ledger is the whole of the
  // app's data, so "best-effort" storage is the one thing worth asking for.
  void requestDurableStorage();
  // ── OTA update flow ──────────────────────────────────────────────
  // A redeploy swaps the served index.html; the service worker notices the
  // changed document and asks open, controlled tabs to reload so they leave
  // the old build behind without waiting for a manual refresh. Reloads are
  // skipped while the user is mid-typing or has an overlay open  those tabs
  // get an "Update ready" toast instead, so the update lands on the next
  // refocus/idle moment rather than being silently deferred forever.
  let updateToastShownAt = 0;
  function isBusyWithWork() {
    return (typeof isTypingInApp === 'function' && isTypingInApp())
      || !!(document.activeElement && /input|textarea|select/i.test(document.activeElement.tagName))
      || !!document.body.querySelector('.modal-bg');
  }
  function handleNewBuildMessage() {
    try {
      if (!document.hidden && !isBusyWithWork()) {
        location.reload();
        return;
      }
      const now = Date.now();
      if (now - updateToastShownAt > 15000) {
        updateToastShownAt = now;
        toast($('span', { style: 'display:inline-flex;align-items:center;gap:var(--space-2);' }, iconSpan('cloud', 'sm'), 'Update ready - refresh to get the latest version.'));
      }
    } catch (e) {}
  }
  if ('serviceWorker' in navigator) {
    try {
      if (navigator.serviceWorker.addEventListener) {
        navigator.serviceWorker.addEventListener('message', (ev) => {
          try {
            if (ev.data && ev.data.type === 'centsNewBuild') handleNewBuildMessage();
          } catch (e) {}
        });
      }
      // Ask the worker to re-diff index.html when the tab comes back into use,
      // and when the user taps the header's Refresh button. The 60 s periodic
      // sweep that used to sit here was removed: an idle tab now makes no
      // periodic requests of its own.
      let lastUpdateCheck = 0;
      function askWorkerToCheckForUpdate() {
        if (!navigator.serviceWorker.controller) return;
        lastUpdateCheck = Date.now();
        navigator.serviceWorker.controller.postMessage({ type: 'centsCheckUpdate' });
      }
      requestUpdateCheck = askWorkerToCheckForUpdate;
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && Date.now() - lastUpdateCheck > 30000) {
          askWorkerToCheckForUpdate();
        }
      });
      // Warm the offline shell after first paint, never during install.
      let shellWarmed = false;
      const warmShell = () => {
        if (shellWarmed || !navigator.serviceWorker.controller) return;
        shellWarmed = true;
        navigator.serviceWorker.controller.postMessage({ type: 'centsWarmShell' });
      };
      const warmShellSoon = () => {
        if (typeof window.requestIdleCallback === 'function') {
          window.requestIdleCallback(warmShell, { timeout: 4000 });
        } else {
          setTimeout(warmShell, 1500);
        }
      };
      if (navigator.serviceWorker.controller) warmShellSoon();
      else if (navigator.serviceWorker.addEventListener) {
        navigator.serviceWorker.addEventListener('controllerchange', warmShellSoon, { once: true });
      }
    } catch (e) {}
  }
  // Lock background scroll while any modal (or the pin-lock/onboarding
  // overlay) is open. Each overlay appends a .modal-bg to <body> and removes
  // it on close, so one observer keeps the class in sync without per-modal
  // bookkeeping. SweetAlert2 confirm dialogs (.swal2-container) are covered
  // too - its own body.swal2-shown rule hits the same overflow-propagation
  // trap. The class goes on <html>, not <body>: body already has
  // overflow-x: hidden, which stops its overflow from propagating to the
  // viewport, so a body-level lock never takes effect (mirrors the menu).
  new MutationObserver(() => {
    const open = !!document.body.querySelector('.modal-bg')
      || !!document.body.querySelector('.swal2-container');
    document.documentElement.classList.toggle('modal-open', open);
  }).observe(document.body, { childList: true });
  // Boot: the PIN lock (or first-run onboarding) resolves first. Cloud sync
  // and the persisted-undo offer still start after unlock.
  // First tab stop: moves focus into the screen instead of leaving a keyboard
  // user to tab through the whole header on every navigation.
  const skipLink = document.getElementById('skip-to-main');
  if (skipLink) {
    skipLink.addEventListener('click', () => {
      const target = document.getElementById('screen');
      if (!target) return;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: 'start' });
    });
  }
  // Boot renders once, and only when there is something to render: the PIN
  // lock waits for completeUnlock() to call render(), and first-run setup
  // mounts before any dashboard exists. Building the dashboard behind either
  // overlay blocked their first paint for ~400 ms of work the user could not
  // see yet (measured on a 4x-throttled phone profile). The ready path renders
  // inside completeUnlock(); setup renders the full dashboard in finish().
  showEntry();
  if (document.querySelector('.onboarding-bg')) {
    const bootMount = document.getElementById('app');
    if (bootMount && !bootMount.children.length) bootMount.appendChild(renderHeader());
  }
  // Anything the storage layer could not do (an unreadable document) is
  // reported once the UI is up; raiseNotice defers it behind any overlay.
  const storageNotice = takeStorageNotice();
  if (storageNotice) raiseNotice(storageNotice);
  if (basePaySetupNote) { raiseNotice(basePaySetupNote); basePaySetupNote = null; }
  // A saved voucher threshold the validator had to change is the same class of
  // thing - a number the user set, replaced by the app - so it is said once,
  // beside the storage notice and before anything else is drawn.
  const voucherNotice = takeVoucherLimitNotice();
  if (voucherNotice) raiseNotice(voucherNotice);
  const tescoTrim = takeTescoTrimNotice();
  if (tescoTrim) raiseNotice(tescoTrim);
  flushNotices();
});

// What the deferred Insights module reaches back for (see the top of
// insights.js). Exported rather than passed in a context object: these are
// plain hoisted declarations, so the circular reference is resolved at link
// time and every binding  `state` especially  stays live.
export {
  $, state, today, fmt, friendlyDate, monthKey, monthLabel, offsetDateKey,
  toast, iconSpan, isTopModal, modalBackdrop, methodLabel, methodShort, categoryLabel,
  entriesForMonth, catTotalsForEntries, emptyIcon, emptyState, emptyStateCard,
  heatColor, heatDigitInk, accountBalanceHistory, computeDataHealth,
  duplicateGroups, removeDuplicateEntry, reviewForMonth, wireChartTips,
  wireFlatpickr, isBudgetSpendingEntry,
  isBudgetIncomeEntry, render,
  // screen-balances.js (the #balances screen moved out of this file)
  GIFT_CARD_IDS, visibleAccountSummary, isNarrow, renderAccountBalanceRows,
  accountProjectionText, methodIsHidden, funIncomeRow, methodById,
  computeGiftCardBalance, renderBalanceEditorRow, voucherAmount, openVoucherEditor,
  // screen-add.js (the #add screen moved out of this file)
  openReceiptScan, parseNaturalLanguage, quickEntryLegs, magicEntryPreview, cashAutoFollow,
  commitAdded, formView, takePendingShare,
  // screen-history.js (the #history screen moved out of this file)
  ACCOUNT_GROUPS, accountGroupForKey, allCategories, allMethods, balanceForEntry,
  monthNav, deleteEntryOrTransfer, deletionEntriesFor, collapseHistoryRows, ensureSearchLib, everyMethod,
  exportEntriesCsv, historyTypeOf, lastLedgerEntry, methodPickerIds, openEdit,
  openLegEditor, openSplitEditor, parseAmount, persist, roundMoney, saveSplitLeg,
  searchEntries, tombstoneIds, trackAction, untombstoneIds,
  // screen-dashboard.js (the #dashboard screen moved out of this file)
  openAppMenu,
  MAX_ENTRY_AMOUNT, TESCO_RATE_DEFAULTS, tescoRatesFor, WEEKDAY_FORMATTER, accountStatus, alertDismissed, attachSwipeDismiss,
  autoFillAll, cashWidget, catBarGradient, cents, closeAppMenu, closeOddDashboardRows,
  computeBalance, computeMilestones, dashboardBudgetCard, dashboardPulse, daysUntil,
  fillThursday, funIncomeBanner, getSyncSettings, holidayBalance, isTiny, isoLocal,
  localDateKey, monthNumbersCard, monthSummary, openBudgetDetails, openNewRecurring, openRecurringManager, openSettings,
  paidRecurring, paintFigure, payRecurringOn, recurringMenuButton, recurringSuggestionCard, withViewTransition,
  refreshTescoPay, resync, setAlertDismissed, skipRecurring, tescoReceivedByDate,
  tescoThursdayIncome, thursdaysInMonth, upcomingOccurrences, voucherLimit, voucherWidget,
};

// Expose tiny global for DevTools tinkering
window.__cents = {
  resetToBlank, render, toast,
  initSync, scheduleSyncPush, doAutoPush,
  renderSyncIndicator, openSyncSettings,
  syncPull, syncPush,
  registerBiometric, unlockWithBiometric,
};
if (typeof window.__centsClearBootFail === 'function') window.__centsClearBootFail();
