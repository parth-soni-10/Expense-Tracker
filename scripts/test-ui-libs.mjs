#!/usr/bin/env node
/**
 * Vendored-UI harness - the three libraries wired in beside the app's own code.
 *
 * app.js cannot be imported anywhere (it touches the DOM the moment it is
 * evaluated) and this repo has no test framework, so the one piece of pure logic
 * among the integrations is handled the way test-motion handles paintFigure: the
 * search slice is lifted straight out of app.js's own text. The rest is checked
 * where it lives, in the source text, because it is wiring rather than arithmetic
 * and the alternative is a browser.
 *
 * What it pins, and why each one matters:
 *   · the local Fuse-compatible ranker ranks a query the way the search field
 *     promises - a typo ("cofee", "sainsburys") still finds the entry, and the
 *     category, the account and the amount are searchable, not just the
 *     description. The ranker is the local vendored implementation
 *     (require()d out of vendor/fuse.min.js), so a change to it fails here;
 *   · with no library the field is still live - the local matcher answers, and the
 *     filters compose with either;
 *   · a search is a ranking (the closest match first) while an empty field leaves
 *     the month's own newest-first order untouched;
 *   · every vendor path referenced by the app exists on disk and is not empty - a
 *     typo'd path is a widget that silently degrades to nothing;
 *   · the focus trap's two load-order rules and its two Escape rules, plus a
 *     runtime activation/Tab-cycle check against the real vendor files.
 *
 * Run: node scripts/test-ui-libs.mjs
 * Also a step in scripts/run-guards.mjs.
 */
import { readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const root = new URL('../', import.meta.url);
const appSrc = readFileSync(new URL('app.js', root), 'utf8');
const tescoSrc = readFileSync(new URL('tesco.js', root), 'utf8');
const historySrc = readFileSync(new URL('screen-history.js', root), 'utf8');
const screenDashSrc = readFileSync(new URL('screen-dashboard.js', root), 'utf8');
const glideSrc = readFileSync(new URL('glide-select.js', root), 'utf8');
const cssSrc = readFileSync(new URL('styles.css', root), 'utf8');

let pass = 0;
const fails = [];
function ok(label, got, want) {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) { pass++; return; }
  fails.push(`${label}\n     got ${g}\n    want ${w}`);
}

// ============================================================
// 1. The search: app.js's own slice, against the local Fuse-compatible ranker
// ============================================================
const from = appSrc.indexOf('function fuzzyMatch(text, query) {');
const to = appSrc.indexOf('function findPotentialDuplicate(entry) {');
if (from < 0 || to < 0 || to <= from) {
  console.error('test-ui-libs: the search slice is no longer where this harness looks for it in app.js.');
  process.exit(1);
}
const searchCode = appSrc.slice(from, to);
if (!/function searchEntries/.test(searchCode) || !/function rankEntries/.test(searchCode) || searchCode.length > 6000) {
  console.error(`test-ui-libs: lifted an implausible search slice (${searchCode.length} chars) - check the markers in app.js.`);
  process.exit(1);
}

const CATEGORY_LABELS = { food: 'Groceries', travel: 'Travel', bills: 'Bills' };
const METHOD_LABELS = { card: 'Card', cash: 'Cash', revolut: 'Revolut' };
const buildSearch = (Fuse) => new Function(
  'Fuse', 'loadVendor', 'categoryLabel', 'methodShort', 'fmt',
  searchCode + '\nreturn { searchEntries, rankEntries, localSearch, fuzzyMatch, ensureSearchLib, bumpSearchIndex, peekSearchIndex: () => ({ version: fuseVersion, cache: fuseCache }) };'
)(
  Fuse,
  (name, assets) => { buildSearch.loaded.push([name, assets]); return Promise.resolve(); },
  (id) => CATEGORY_LABELS[id] || String(id || ''),
  (id) => METHOD_LABELS[id] || String(id || ''),
  (n) => `€${Number(n).toFixed(2)}`,
);
buildSearch.loaded = [];

const entries = [
  { id: 'a', date: '2026-09-24', amount: 12.4, type: 'expense', details: 'Sainsbury’s run', note: 'weekly shop', category: 'food', method: 'card' },
  { id: 'b', date: '2026-09-23', amount: 4.2, type: 'expense', details: 'Coffee', note: '', category: 'food', method: 'cash' },
  { id: 'c', date: '2026-09-22', amount: 61.5, type: 'expense', details: 'Train ticket', note: 'Dublin', category: 'travel', method: 'card' },
  { id: 'd', date: '2026-09-21', amount: 89.99, type: 'expense', details: 'Electricity', note: '', category: 'bills', method: 'revolut' },
];
const none = buildSearch(undefined);
const withFuse = buildSearch(FuseExport());

function FuseExport() {
  const mod = require('../vendor/fuse.min.js');
  return mod && mod.default ? mod.default : mod;
}
ok('the local Fuse-compatible ranker is require-able and is a constructor', typeof FuseExport(), 'function');

const ids = list => list.map(e => e.id);

// The fallback: the local subsequence matcher, and the filters it composes with.
ok('with no library the field still answers', ids(none.searchEntries(entries, 'coffee', {})), ['b']);
ok('and matches by subsequence, not by field', ids(none.searchEntries(entries, 'cofee', {})), ['b']);
// The floor reads the SAME fields the ranker does - the description, the note, the
// category, the account and the amount as printed - so searching for an account or
// an amount works before the library lands. What it cannot do is forgive: it is a
// subsequence matcher, so a wrong letter is a miss ("electricety") and a short query
// over-matches (every letter of "elec" appears somewhere in three different rows).
// Those two lines are exactly what the library buys, and they are pinned below.
ok('without the library the same fields still answer',
  [ids(none.searchEntries(entries, 'revolut', {})), ids(none.searchEntries(entries, '12.40', {}))], [['d'], ['a']]);
ok('but a wrong letter is a miss, and a short query over-matches',
  [ids(none.searchEntries(entries, 'electricety', {})), ids(none.searchEntries(entries, 'elec', {}))],
  [[], ['a', 'c', 'd']]);
ok('an empty query returns the entries untouched', ids(none.searchEntries(entries, '', {})), ['a', 'b', 'c', 'd']);
ok('filters apply without a query', ids(none.searchEntries(entries, '', { category: 'food' })), ['a', 'b']);
ok('and with one', ids(none.searchEntries(entries, 'sainsbury', { method: 'card' })), ['a']);
ok('a filter that matches nothing yields nothing', ids(none.searchEntries(entries, 'coffee', { category: 'travel' })), []);

// The real library. A typo, a transposition, a field other than the description,
// and the amount as it is printed.
ok('a typo still finds the entry', ids(withFuse.searchEntries(entries, 'cofee', {})), ['b']);
ok('a missing letter still finds it', ids(withFuse.searchEntries(entries, 'sainsburys', {})), ['a']);
ok('and so does a wrong one', ids(withFuse.searchEntries(entries, 'electricty', {})), ['d']);
ok('the account a row was paid from is searchable', ids(withFuse.searchEntries(entries, 'revolut', {})), ['d']);
ok('the category it shows under is searchable', ids(withFuse.searchEntries(entries, 'travel', {})), ['c']);
ok('the note is searchable', ids(withFuse.searchEntries(entries, 'weekly shop', {})), ['a']);
// The amount is matched by the ranker and stays precise: at threshold 0.4 this query
// also returned the €61.50 row, which is why the setting is 0.3 (see app.js).
ok('the amount as printed finds that row and only it',
  [ids(withFuse.searchEntries(entries, '12.40', {})), ids(withFuse.searchEntries(entries, '89.99', {}))], [['a'], ['d']]);
ok('a partial word still finds it', ids(withFuse.searchEntries(entries, 'elec', {})), ['d']);
ok('a query that matches nothing yields nothing', ids(withFuse.searchEntries(entries, 'zzzzz', {})), []);
ok('the filters still compose with the ranker',
  ids(withFuse.searchEntries(entries, 'coffee', { method: 'card' })), []);
ok('and a query plus a matching filter keeps the match',
  ids(withFuse.searchEntries(entries, 'coffee', { method: 'cash' })), ['b']);
// A ranking, not a calendar: the closest match comes first, whatever its date.
const ranked = withFuse.searchEntries(entries, 'sainsbury', {});
ok('the ranker decides the order of a search', ids(ranked), ['a']);
ok('an exact description outranks a same-word note', ids(withFuse.searchEntries(entries, 'dublin', {})), ['c']);
ok('and an empty query is not ranked at all',
  ids(withFuse.searchEntries(entries, '', {})), ids(entries));

// The lazy fetch: started by a query rather than by a page load, and asked for by
// name only (loadVendor itself is the cache, so a second ask costs nothing).
buildSearch.loaded.length = 0;
withFuse.searchEntries(entries, 'coffee', {});
ok('a search with the library in place fetches nothing', buildSearch.loaded.length, 0);
none.searchEntries(entries, 'coffee', {});
ok('without it, a query fetches the ranker', buildSearch.loaded, [['fuse', { js: 'vendor/fuse.min.js' }]]);
ok('and an empty field never does', (() => { buildSearch.loaded.length = 0; none.searchEntries(entries, '', {}); return buildSearch.loaded.length; })(), 0);

// The index is built once per DATA VERSION, not once per keystroke: every
// mutation clears the balance caches (which bumps the version here), while
// typing changes no data and reuses the index it already has. Two failure modes
// this pins - rebuilding the whole index per keystroke (the felt lag), and
// NEVER rebuilding (a new entry that no query can find because the version guard
// never fires).
const idx = withFuse.peekSearchIndex;
const firstFuse = idx().cache.fuse;
ok('the first ranked query builds one index', !!firstFuse && idx().cache.version === idx().version, true);
withFuse.searchEntries(entries, 'coffee', {});
withFuse.searchEntries(entries, 'train', {});
ok('and the next queries reuse it rather than rebuild it',
  withFuse.peekSearchIndex().cache.fuse === firstFuse, true);
ok('before a bump the index still answers for the entries as they were',
  ids(withFuse.searchEntries(entries, 'bakery', {})), []);
const beforeBump = idx().version;
withFuse.bumpSearchIndex();
const dropped = withFuse.peekSearchIndex();
ok('a data change bumps the version and drops the cached index',
  [dropped.cache.fuse === null, dropped.version === beforeBump + 1], [true, true]);
entries.push({ id: 'e', date: '2026-09-25', amount: 3.5, type: 'expense', details: 'Bakery', note: '', category: 'food', method: 'cash' });
ok('and the next query rebuilds against the entries as they are now',
  ids(withFuse.searchEntries(entries, 'bakery', {})), ['e']);

// ============================================================
// 2. The wiring: paths, order and the focus trap
// ============================================================
// Every vendor path the app can ask for exists, and is a real file rather than an
// empty one. A path spelled wrong is a widget that silently degrades, which is
// exactly the failure this catches.
const vendorPaths = [...new Set([
  ...[...appSrc.matchAll(/'(vendor\/[^']+)'/g)].map(m => m[1]),
  ...[...tescoSrc.matchAll(/'(vendor\/[^']+)'/g)].map(m => m[1]),
])].sort();
ok('the app references the vendor files this harness expects', vendorPaths.length >= 10, true);
ok('every vendor path exists and is not empty',
  vendorPaths.filter(p => {
    try { return statSync(fileURLToPath(new URL(p, root))).size > 0; } catch { return false; }
  }), vendorPaths);

// The guided tour is gone, and the absence is pinned rather than trusted: it was a
// walkthrough for a stranger's first run, which an app with one user does not need,
// so app.js carries no tour wiring, no tour module is imported, and no driver.js
// asset is named. This is where that coverage lived (the steps, the popover hook,
// the advance bound) - a pin that names the thing it lost is how the removal stays
// a decision instead of an accident. The two structural halves are pinned elsewhere
// anyway: a re-imported tour module fails check-boot-payload's boot ledger, and a
// re-named driver path fails the "every vendor path exists" assertion above.
// Both are substring tests rather than word tests on purpose: a re-addition is as
// likely to arrive as `tourSteps` or `loadVendor('driver')` as it is as the word on
// its own, and app.js holds no occurrence of either string today - so the pin is as
// strict as the removal was, and a mutation that appends one identifier fails it.
// It does mean a comment in app.js cannot mention the tour either: that note belongs
// here, in the harness that lost the coverage, rather than in the app's own text.
ok('the walkthrough is not wired into the app', /tour/i.test(appSrc), false);
ok('and no driver.js asset is named anywhere in it', /driver/i.test(appSrc), false);

// The focus trap: tabbable must be fetched BEFORE focus-trap (its UMD reads
// window.tabbable as it loads - the same trap popper → tippy has), the trap must be
// driven by the DOM rather than by each of the twenty call sites, and it must not
// take Escape away from the modals that already handle it.
const tabbableAt = appSrc.indexOf("loadVendor('tabbable'");
const focusTrapAt = appSrc.indexOf("loadVendor('focus-trap'");
ok('focus-trap is fetched (and tabbable before it)',
  [tabbableAt > 0, focusTrapAt > 0, tabbableAt < focusTrapAt], [true, true, true]);
ok('the trap follows the DOM: an observer on .modal-bg',
  /new MutationObserver\(queue\)\.observe\(document\.body, \{ childList: true \}\)/.test(appSrc)
  && /querySelectorAll\('\.modal-bg'\)/.test(appSrc), true);
// Counted as the CALL, not as the name: prose that mentions the function (the
// back-gesture block cites it as the pattern to follow) is not an installation,
// and a raw name count made this assertion fail on a comment.
ok('and it is installed once, at boot',
  (appSrc.match(/^\s*wireModalFocusTrap\(\);/gm) || []).length, 1);
ok('Escape stays the modals\' own business (isTopModal)',
  /escapeDeactivates: false/.test(appSrc), true);
ok('the trap is built with focus-trap\'s own factory',
  /focusTrap\.createFocusTrap\(top, \{/.test(appSrc), true);
// Tabbing inside a modal must not be able to reach the page behind it, and the two
// modal systems (app.js's and tesco.js's) both produce `.modal-bg` - the class is
// the observer's handle, so a module that swapped it for a class of its own would
// silently escape the trap. The count is a floor, not a census: the OCR removal
// took tesco.js's camera modal with it, leaving the shift editor, and a screen that
// grows another sheet should not fail this.
ok('both modules produce the same modal element for the observer to see',
  /function modalBackdrop\(lateClose\)[\s\S]*?class: 'modal-bg'/.test(appSrc)
  && (appSrc.match(/modalBackdrop\(\(\) => close\)/g) || []).length >= 15
  && (tescoSrc.match(/modalBackdrop\(\(\) => close\)/g) || []).length >= 1, true);
ok('and tesco.js appends them through app.js\'s own stackModal',
  /stackModal\(bg\)/.test(tescoSrc), true);
// The workbook import reaches SheetJS through the one lazy loader, with the path
// this harness checked above, and it is not on the boot path.
ok('the workbook reader uses the app\'s lazy loader',
  /loadVendor\('xlsx', \{ js: 'vendor\/xlsx\.mini\.min\.js' \}\)/.test(tescoSrc), true);
ok('the CSV path does not touch SheetJS at all',
  /workbook = \/\\\.\(xlsx\|xlsm\)\$\/i\.test\(file\.name\)/.test(tescoSrc), true);

// Runtime focus-trap check: load the REAL vendor files in a minimal fake DOM.
// The source checks above cannot see a tabbable shim that lacks the API
// focus-trap calls, so activate a trap and cycle Tab through two buttons.
class FakeElement {
  constructor(tagName, doc, attrs = {}) {
    this.tagName = tagName.toUpperCase();
    this.nodeName = this.tagName;
    this.nodeType = 1;
    this.ownerDocument = doc;
    this.attributes = new Map(Object.entries(attrs));
    this.children = [];
    this.parentNode = null;
    this.parentElement = null;
    this.style = {};
    this.disabled = false;
    this.hidden = false;
    this.type = attrs.type || '';
    const tabAttr = this.getAttribute('tabindex');
    const natural = this.tagName === 'BUTTON' || this.tagName === 'INPUT' || this.tagName === 'A';
    this.tabIndex = tabAttr !== null ? Number(tabAttr) : (natural ? 0 : -1);
  }
  appendChild(child) { child.parentNode = this; child.parentElement = this; child.ownerDocument = this.ownerDocument; this.children.push(child); return child; }
  getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
  hasAttribute(name) { return this.attributes.has(name); }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  removeAttribute(name) { this.attributes.delete(name); }
  contains(node) { let p = node; while (p) { if (p === this) return true; p = p.parentNode; } return false; }
  getRootNode() { return this.ownerDocument; }
  matches(selector) {
    // Candidate selectors are joined by commas; the single details selectors
    // are not. This fake DOM has buttons and inputs, not details.
    if (!selector.includes(',') && selector.startsWith('details')) return false;
    if (selector.includes('button') && this.tagName === 'BUTTON') return true;
    if (selector.includes('input') && this.tagName === 'INPUT') return true;
    if (selector.includes('a[href]') && this.tagName === 'A' && this.hasAttribute('href')) return true;
    if (selector.includes('[tabindex]') && this.hasAttribute('tabindex')) return true;
    return false;
  }
  closest(selector) { let p = this; while (p) { if (p.matches && p.matches(selector)) return p; p = p.parentElement; } return null; }
  querySelectorAll(selector) {
    const out = [];
    const walk = (el) => { for (const c of el.children) { if (c.matches(selector)) out.push(c); walk(c); } };
    walk(this);
    return out;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  getBoundingClientRect() { return { width: 20, height: 20, top: 0, left: 0, right: 20, bottom: 20 }; }
  getClientRects() { return [this.getBoundingClientRect()]; }
  focus() { if (this.ownerDocument) this.ownerDocument.activeElement = this; }
  blur() { if (this.ownerDocument && this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = this.ownerDocument.body; }
  addEventListener() {}
  removeEventListener() {}
}
class FakeDocument extends FakeElement {
  constructor() {
    super('#document', null);
    this.ownerDocument = this;
    this.listeners = new Map();
    this.body = this.createElement('body');
    this.body.parentNode = this;
    this.activeElement = this.body;
  }
  createElement(tag) { return new FakeElement(tag, this); }
  addEventListener(type, fn) { if (!this.listeners.has(type)) this.listeners.set(type, []); this.listeners.get(type).push(fn); }
  removeEventListener(type, fn) { const a = this.listeners.get(type) || []; const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); }
  dispatch(type, event) { for (const fn of [...(this.listeners.get(type) || [])]) fn(event); }
}
const focusDoc = new FakeDocument();
const dialog = focusDoc.createElement('div');
const firstBtn = focusDoc.createElement('button');
const lastBtn = focusDoc.createElement('button');
focusDoc.body.appendChild(dialog);
dialog.appendChild(firstBtn);
dialog.appendChild(lastBtn);
const outsideBtn = focusDoc.createElement('button');
focusDoc.body.appendChild(outsideBtn);
const sandbox = {
  Element: FakeElement,
  document: focusDoc,
  getComputedStyle: () => ({ visibility: 'visible', display: 'block' }),
  console, setTimeout, clearTimeout, Promise,
};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(readFileSync(new URL('vendor/tabbable.umd.min.js', root), 'utf8'), sandbox);
vm.runInContext(readFileSync(new URL('vendor/focus-trap.umd.min.js', root), 'utf8'), sandbox);
ok('the vendored tabbable exposes the API focus-trap 8.2.2 expects',
  ['tabbable', 'focusable', 'isFocusable', 'isTabbable', 'getTabIndex'].map(k => typeof sandbox.tabbable?.[k]),
  Array(5).fill('function'));
let focusTrapError = null;
let trap = null;
try {
  trap = sandbox.focusTrap.createFocusTrap(dialog, {
    escapeDeactivates: false,
    clickOutsideDeactivates: false,
    allowOutsideClick: true,
    returnFocusOnDeactivate: true,
    fallbackFocus: () => dialog,
    tabbableOptions: { displayCheck: 'none' },
    delayInitialFocus: false,
  });
  trap.activate();
} catch (err) {
  focusTrapError = err;
}
ok('createFocusTrap(...).activate() does not throw', focusTrapError, null);
ok('activation focuses the first button inside the dialog', focusDoc.activeElement === firstBtn, true);
const pressTab = (target, shiftKey = false) => {
  const event = {
    key: 'Tab', shiftKey, target, composedPath: () => [target],
    preventDefault() { this.defaultPrevented = true; },
    stopPropagation() {}, stopImmediatePropagation() {},
  };
  focusDoc.dispatch('keydown', event);
  return !!event.defaultPrevented;
};
ok('Tab from the last button cycles to the first', [pressTab(lastBtn), focusDoc.activeElement === firstBtn], [true, true]);
ok('Shift+Tab from the first button cycles to the last', [pressTab(firstBtn, true), focusDoc.activeElement === lastBtn], [true, true]);
if (trap) trap.deactivate();
ok('deactivation returns focus without touching the outside button', focusDoc.activeElement !== outsideBtn, true);

// ============================================================
// 3. KPI info buttons: a real button opens a readable dialog with the hint
// ============================================================
// The old ⓘ was a decorative span inside a titled div, so a click did nothing and
// a touch screen could not hover it. The marker is a button now, and every
// stat() call supplies the hint its dialog shows.
const statAt = appSrc.indexOf('function stat(label, value, color, hint, note) {');
const openInfoAt = appSrc.indexOf('function openStatInfo(label, hint, opener) {');
ok('stat() and openStatInfo() are present in app.js', [statAt > 0, openInfoAt > 0], [true, true]);
ok('openStatInfo() renders a dialog with the hint and Escape handling',
  /role: 'dialog'/.test(appSrc.slice(openInfoAt, statAt))
  && /'aria-modal': 'true'/.test(appSrc.slice(openInfoAt, statAt))
  && /ev\.key === 'Escape'/.test(appSrc.slice(openInfoAt, statAt))
  && /isTopModal\(bg\)/.test(appSrc.slice(openInfoAt, statAt))
  && /class: 'muted'[^}]*},\s*hint\)/.test(appSrc.slice(openInfoAt, statAt)), true);
const statFnSrc = statAt > 0 ? appSrc.slice(statAt, appSrc.indexOf('\n}\n', statAt) + 2) : '';
ok('stat() renders the marker as a type=button with an accessible name',
  /\$\('button',\s*\{[\s\S]{0,180}type: 'button'[\s\S]{0,180}'aria-label': `About \$\{label\}`/.test(statFnSrc), true);
ok('and the button opens the dialog on activation',
  /onClick: \(\) => openStatInfo\(label, hint, infoBtn\)/.test(statFnSrc), true);
ok('the label keeps its native title fallback',
  /class: 'eyebrow', title: hint \|\| null/.test(statFnSrc), true);
ok('stat() no longer renders the old decorative-only marker',
  /'aria-hidden': 'true', style: 'margin-left:4px;opacity:\.65;'/.test(statFnSrc), false);

// Runtime check of stat()'s output: a button with aria-label, click forwarding,
// and no button when there is no hint.
const miniEl = (tag) => ({
  tag, attrs: {}, children: [], append(...kids) { this.children.push(...kids); },
  setAttribute(k, v) { this.attrs[k] = String(v); },
});
const mini$ = (tag, attrs = {}, ...children) => {
  const el = miniEl(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k === 'onClick' && typeof v === 'function') el.onClick = v;
    else if (v != null && v !== false) el.setAttribute(k, v);
  }
  for (const c of children) if (c != null && c !== false) el.children.push(c);
  return el;
};
let opened = [];
const iconCalls = [];
const fakeIconSpan = (name, cls = '') => {
  iconCalls.push([name, cls]);
  return mini$('span', { class: `icon${cls ? ' ' + cls : ''}`, 'aria-hidden': 'true' });
};
const makeStat = new Function('$', 'isNarrow', 'openStatInfo', 'iconSpan', `${statFnSrc}\nreturn stat;`)(
  mini$, () => false, (label, hint, opener) => { opened.push({ label, hint, opener }); }, fakeIconSpan,
);
const rendered = makeStat('Runway', '12 days', null, 'Days until the balance runs out.', null);
const labelEl = rendered.children[0];
const btn = labelEl.children[1];
ok('the rendered marker is a real <button type="button">',
  [btn?.tag, btn?.attrs.type], ['button', 'button']);
ok('with the accessible name About <label>', btn?.attrs['aria-label'], 'About Runway');
ok('and the label keeps the hint as its title', labelEl.attrs.title, 'Days until the balance runs out.');
btn.onClick();
ok('clicking the button opens the dialog with its label and hint',
  opened.map(o => [o.label, o.hint]), [['Runway', 'Days until the balance runs out.']]);
ok('and passes the button back for focus return', opened[0]?.opener === btn, true);
ok('the KPI marker uses the nav line-icon set, not a literal info character',
  iconCalls[0]?.[0] === 'info' && iconCalls[0]?.[1] === 'sm'
  && /iconSpan\('info', 'sm'\)/.test(statFnSrc) && !/\\u24d8|ⓘ/.test(statFnSrc), true);
ok('ICONS.info draws a 1.9-stroke circled i like the nav icons',
  /info:\s*'<svg[^']*stroke-width="1\.9"[^']*><circle cx="12" cy="12" r="9"\/>/.test(appSrc)
  && /\.stat-info-btn \.icon\.sm svg\s*\{[^}]*width:\s*15px;[^}]*height:\s*15px;/.test(cssSrc), true);
const noHint = makeStat('Quiet', '€1.00', null, null, null);
ok('a KPI with no hint renders no marker', noHint.children[0].children.length, 1);

// Every stat call site must carry a hint, so no KPI renders an unclickable or
// missing help affordance. Calls are parsed on depth-0 commas like the other
// guards, and the declaration itself is skipped.
const statCalls = [];
{
  const re = /(^|[^-\w.])stat\(/g;
  let m;
  while ((m = re.exec(appSrc))) {
    const open = m.index + m[0].length - 1;
    if (/function\s+$/.test(appSrc.slice(Math.max(0, open - 20), open))) continue;
    let i = open + 1, depth = 1, arg = '', args = [], quote = null;
    for (; i < appSrc.length && depth > 0; i++) {
      const ch = appSrc[i];
      if (quote) {
        if (ch === '\\') { arg += ch + (appSrc[++i] ?? ''); continue; }
        if (ch === quote) quote = null;
        arg += ch; continue;
      }
      if (ch === "'" || ch === '"' || ch === '`') { quote = ch; arg += ch; continue; }
      if (ch === '(' || ch === '[' || ch === '{') depth++;
      else if (ch === ')' || ch === ']' || ch === '}') { depth--; if (depth === 0) break; }
      if (ch === ',' && depth === 1) { args.push(arg.trim()); arg = ''; continue; }
      arg += ch;
    }
    args.push(arg.trim());
    statCalls.push({ line: appSrc.slice(0, open).split('\n').length, args });
  }
}
ok('stat() call sites are found', statCalls.length >= 10, true);
ok('and every one passes a hint for the info dialog',
  statCalls.filter(c => !c.args[3]).map(c => `app.js:${c.line}`), []);
ok('Tesco week and Remaining/Balance carry hints',
  ['Tesco week', 'Remaining', 'Balance'].map(label => {
    const call = statCalls.find(c => c.args[0] === `'${label}'`);
    return !!(call && call.args[3]);
  }), [true, true, true]);
ok('the info button has a visible focus ring and a 24px minimum target',
  /\.stat-info-btn\s*\{[^}]*min-width:\s*24px;[^}]*min-height:\s*24px;/.test(cssSrc)
  && /\.stat-info-btn:focus-visible,/.test(cssSrc)
  && /\{[^}]*outline:\s*2px solid var\(--accent\);\s*outline-offset:\s*2px;\s*\}/.test(cssSrc), true);

// Item 507 audit fixes: the four axe failures and the two small safe cleanups.
ok('the fun-income banner carries its own contrast class',
  /class: 'card fun-income-banner'/.test(appSrc)
  && /\.fun-income-banner \.muted\s*\{[^}]*color:\s*color-mix\(in srgb, var\(--ink\) 30%, var\(--muted\)\)/.test(cssSrc), true);
ok('the history table exposes a table role only in the wide layout with rows',
  /const tableMode = !isNarrow\(\) && visible\.length > 0;/.test(historySrc)
  && /role: tableMode \? 'table' : null, 'aria-label': tableMode \? 'Transactions' : null/.test(historySrc)
  && /role: tableMode \? 'row' : null/.test(historySrc)
  && /role: cellRole/.test(historySrc), true);
ok('the Tesco row edit/delete controls meet the 24px target',
  /\.tesco-edit, \.tesco-del\s*\{[^}]*width:\s*24px;[^}]*height:\s*24px;[^}]*min-width:\s*24px;[^}]*min-height:\s*24px;/.test(cssSrc)
  && /\.tesco-shift-actions\s*\{[^}]*gap:\s*(?:8px|var\(--space-2\));/.test(cssSrc), true);
ok('the holiday ledger pencil meets the 24px target at every width',
  /\.tesco-ledger-edit\s*\{[^}]*width:\s*24px;[^}]*height:\s*24px;[^}]*min-width:\s*24px;[^}]*min-height:\s*24px;/.test(cssSrc)
  && !/\.tesco-ledger-edit\s*\{[^}]*width:\s*20px;/.test(cssSrc), true);
ok('the sync password toggle has a 24px target and the field leaves room for it',
  /\.sync-password-toggle\s*\{[^}]*min-width:\s*44px;[^}]*min-height:\s*24px;/.test(cssSrc)
  && /class: 'btn-link sync-password-toggle'/.test(appSrc)
  && /style: 'padding-right:64px;'/.test(appSrc), true);
ok('the Tesco ledger toggle has a fallback name even while hidden',
  /'aria-controls': ledgerBody\.id, 'aria-expanded': 'true',[\s\S]*?\}, 'Show the holiday ledger'\);/.test(tescoSrc), true);
const onboardAt = appSrc.indexOf('function showOnboarding() {');
const onboardEnd = appSrc.indexOf('function lockApp() {');
const onboardSrc = onboardAt >= 0 && onboardEnd > onboardAt ? appSrc.slice(onboardAt, onboardEnd) : '';
ok('first-run setup is one optional sheet with a visible Set up later',
  ['Set up later', 'Save setup', 'New PIN (optional)', 'Monthly budget (optional)'].every(s => onboardSrc.includes(s))
  && !/onboarding-dot|step ===|'Account'|"Account"/.test(onboardSrc), true);
ok('and saving a PIN still hashes and stores it, while Set up later writes no PIN',
  /setPrivacyPin\(await hashPin\(pinValue, salt\), salt, 'pbkdf2'\)/.test(onboardSrc)
  && /forgetPinLock\(\)/.test(onboardSrc)
  && /laterEl\.onclick = finish/.test(onboardSrc)
  && /state\.settings\.onboarded = true/.test(onboardSrc), true);
ok('the nav uses a 6px radius, not a capsule',
  /\.nav-link\s*\{[^}]*border-radius:\s*(?:6px|var\(--radius\));/.test(cssSrc) && /--gn-radius:\s*(?:6px|var\(--radius\));/.test(cssSrc), true);
ok('the hero balance is plain text, not a pill',
  /class: `hero-balance \$\{/.test(screenDashSrc) && !/signed-chip/.test(screenDashSrc)
  && /\.hero-balance\s*\{[^}]*font-weight:\s*600;/.test(cssSrc)
  && !/\.hero-balance[^{]*\{[^}]*border-radius/.test(cssSrc), true);
ok('the getting-started card has no NEW badge',
  !/pulse-status is-quiet/.test(appSrc) && !/\.pulse-status\.is-quiet/.test(cssSrc), true);
ok('the notification count is a plain numeral, not a badge pill',
  /\.notif-trigger-count\s*\{[^}]*font-size:\s*(?:12px|var\(--text-xs\));[^}]*font-weight:\s*700;[^}]*color:\s*inherit;[^}]*display:\s*inline;/.test(cssSrc)
  && !/\.notif-trigger-count\s*\{[^}]*border-radius/.test(cssSrc)
  && !/\.notif-trigger-count\s*\{[^}]*background/.test(cssSrc), true);
const tinyFiles = ['styles.css', 'app.js', 'screen-dashboard.js', 'screen-history.js', 'screen-balances.js',
  'screen-add.js', 'insights.js', 'tesco.js', 'bank-import.js', 'receipt-ocr.js', 'analytics-chart.css',
  'filter-disclosure.css', 'timeline-calendar.css', 'number-input.css', 'inline-menu.css',
  'transaction-list.css', 'glide-select.css', 'slide-commit.css'];
const tinyDecls = [];
for (const file of tinyFiles) {
  const src = readFileSync(new URL(file, root), 'utf8');
  for (const m of src.matchAll(/font-size\s*:\s*([0-9.]+)px/g)) {
    if (parseFloat(m[1]) < 12) tinyDecls.push(`${file}: ${m[0]}`);
  }
}
ok('no shipped stylesheet or module declares visible text under 12px', tinyDecls, []);
ok('the eyebrow label is sentence case at 13px',
  /\.eyebrow\s*\{[^}]*font-size:\s*(?:13px|var\(--text-sm\));[^}]*letter-spacing:\s*0;[^}]*text-transform:\s*none;/.test(cssSrc), true);
ok('the toast host is fixed to the bottom of the viewport, outside the screen flow',
  /\.toast-host\s*\{[^}]*position:\s*fixed;[^}]*bottom:\s*calc\(85px/.test(cssSrc)
  && /function toastHost\(\)/.test(appSrc)
  && /document\.body\.appendChild\(host\)/.test(appSrc)
  && !/screen\.insertBefore\(host/.test(appSrc), true);
ok('the split slice remove control has a 24px target',
  /Remove slice \$\{i \+ 1\}`, onClick: \(\) => \{ if \(splitRows\.length > 1\)[\s\S]*?'×'\);/.test(appSrc)
  && /style: '(?:font-size:14px|font-size:var\(--text-md\));min-width:24px;min-height:24px;padding:0;display:inline-flex;align-items:center;justify-content:center;'/.test(appSrc), true);
ok('danger button text is deepened to clear its tinted background',
  /\.btn-danger\s*\{[^}]*color:\s*color-mix\(in srgb, var\(--negative\) 82%, var\(--ink\)\)/.test(cssSrc), true);
ok('GlideSelect does not repeat its accessible name on the hidden native select or listbox',
  /aria-labelledby['"], this\.trigger\.id/.test(glideSrc)
  && /if \(this\._nativeLabel\) el\.removeAttribute\('aria-label'\)/.test(glideSrc)
  && /if \(this\._nativeLabel\) this\.el\.setAttribute\('aria-label', this\._nativeLabel\)/.test(glideSrc), true);

// ============================================================
const total = pass + fails.length;
if (fails.length) {
  console.error(`test-ui-libs: ${fails.length} FAILED, ${pass} passed\n`);
  for (const f of fails) console.error(`  ✗ ${f}`);
  process.exit(1);
}
console.log(`test-ui-libs: OK - ${total} assertions passed (the search ranks through the local Fuse-compatible implementation, every vendor path resolves, and the focus trap activates)`);
