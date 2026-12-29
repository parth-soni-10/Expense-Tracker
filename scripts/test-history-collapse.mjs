#!/usr/bin/env node
/**
 * History delete collapse:
 *
 *   - deleting a row fades it out and collapses its height, so the rows below
 *     slide up instead of jumping;
 *   - the collapse runs before the ledger repaints and works on the phone's
 *     swipe wrapper (.sr-row) as well as on a desktop .history-row;
 *   - reduced motion skips the animation (the row just goes);
 *   - the real helper is lifted from app.js and driven against a fake row, its
 *     timer and transitionend, plus source pins for the CSS and the delete
 *     paths (the swipe Delete and the edit sheet's Confirm delete).
 *
 * Run: node scripts/test-history-collapse.mjs
 * Also a step in scripts/run-guards.mjs.
 */
import { readFileSync } from 'node:fs';

let pass = 0;
const fails = [];
const ok = (label, actual, expected) => {
  const same = JSON.stringify(actual) === JSON.stringify(expected);
  same ? pass++ : fails.push(`${label}\n      expected ${JSON.stringify(expected)}\n      actual   ${JSON.stringify(actual)}`);
};
const okTrue = (label, condition) => condition ? pass++ : fails.push(label);

const appSrc = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
const historySrc = readFileSync(new URL('../screen-history.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
const motionSrc = readFileSync(new URL('../motion.js', import.meta.url), 'utf8');

// ---- lift the real helper out of app.js
const start = appSrc.indexOf('const HISTORY_COLLAPSE_MS');
const end = appSrc.indexOf('async function deleteEntryOrTransfer');
if (start < 0 || end < 0 || end <= start) {
  console.error('test-history-collapse: could not find collapseHistoryRows in app.js');
  process.exit(1);
}
const collapseSrc = appSrc.slice(start, end);

function makeEl({ height = 70, id = 'e1' } = {}) {
  const classes = new Set();
  const listeners = new Map();
  const heights = [];
  const style = {
    set height(v) { heights.push(v); },
    get height() { return heights[heights.length - 1]; },
  };
  return {
    dataset: { id },
    parentElement: null,
    style,
    classList: {
      add: (c) => classes.add(c),
      contains: (c) => classes.has(c),
    },
    getBoundingClientRect: () => ({ height }),
    get offsetHeight() { return height; },
    addEventListener: (name, fn) => listeners.set(name, fn),
    removeEventListener: (name) => listeners.delete(name),
    _classes: classes,
    _listeners: listeners,
    _heights: heights,
  };
}

function harness({ reduce = false, rows = [] } = {}) {
  const timers = [];
  let cleared = 0;
  const documentStub = {
    querySelectorAll: (sel) => {
      if (sel !== '.history-row') throw new Error(`unexpected selector ${sel}`);
      return rows;
    },
  };
  const matchMedia = () => ({ matches: reduce });
  const setTimeoutStub = (fn, ms) => {
    const id = timers.length + 1;
    timers.push({ id, fn, ms });
    return id;
  };
  const clearTimeoutStub = () => { cleared += 1; };
  const helpers = new Function(
    'document', 'matchMedia', 'setTimeout', 'clearTimeout', 'Promise',
    `${collapseSrc}\nreturn { collapseHistoryRows, HISTORY_COLLAPSE_MS };`,
  )(documentStub, matchMedia, setTimeoutStub, clearTimeoutStub, Promise);
  return { ...helpers, timers, cleared: () => cleared };
}

// ============================================================
// 1. Normal motion: class added, height 70px -> 0px, resolves on
//    transitionend and clears its fallback timer.
// ============================================================
{
  const row = makeEl({ height: 70 });
  const h = harness({ reduce: false, rows: [row] });
  ok('timing constant is 220ms (matches --dur-page 0.22s)', h.HISTORY_COLLAPSE_MS, 220);
  const p = h.collapseHistoryRows(['e1']);
  ok('the collapse class is added', [...row._classes], ['is-collapsing']);
  ok('height is measured first, then collapsed to 0px', row._heights, ['70px', '0px']);
  ok('a fallback timer is set past the transition', h.timers.map(t => t.ms), [h.HISTORY_COLLAPSE_MS + 40]);
  okTrue('a transitionend listener is registered', row._listeners.has('transitionend'));
  let resolved = false;
  void p.then(() => { resolved = true; });
  await Promise.resolve();
  ok('not resolved before the transition ends', resolved, false);
  row._listeners.get('transitionend')({ target: row, propertyName: 'height' });
  await p;
  ok('resolves when the height transition ends', resolved, true);
  ok('the fallback timer and listener are cleaned up', [h.cleared(), row._listeners.has('transitionend')], [1, false]);
}

// ============================================================
// 2. The fallback timer also resolves the promise (no transitionend).
// ============================================================
{
  const row = makeEl({ height: 54 });
  const h = harness({ reduce: false, rows: [row] });
  const p = h.collapseHistoryRows(['e1']);
  let resolved = false;
  void p.then(() => { resolved = true; });
  await Promise.resolve();
  ok('still pending without transitionend', resolved, false);
  h.timers[0].fn();
  await p;
  ok('the fallback timer finishes the collapse', resolved, true);
}

// ============================================================
// 3. Phone swipe wrapper: the .sr-row wrapper is the element that collapses.
// ============================================================
{
  const row = makeEl({ height: 66 });
  const wrapper = makeEl({ height: 66 });
  wrapper.classList.contains = (c) => c === 'sr-row';
  row.parentElement = wrapper;
  const h = harness({ reduce: false, rows: [row] });
  const p = h.collapseHistoryRows(['e1']);
  ok('the swipe wrapper gets the collapse class, not the inner row',
    [[...wrapper._classes], [...row._classes]], [['is-collapsing'], []]);
  ok('the wrapper height collapses', wrapper._heights, ['66px', '0px']);
  wrapper._listeners.get('transitionend')({ target: wrapper, propertyName: 'height' });
  await p;
}

// ============================================================
// 4. Reduced motion: no animation, no class, no height writes, no timer.
// ============================================================
{
  const row = makeEl({ height: 70 });
  const h = harness({ reduce: true, rows: [row] });
  let resolved = false;
  const p = h.collapseHistoryRows(['e1']).then(() => { resolved = true; });
  await p;
  ok('reduced motion resolves immediately', resolved, true);
  ok('reduced motion adds no class', [...row._classes], []);
  ok('reduced motion writes no height', row._heights, []);
  ok('reduced motion sets no timer', h.timers.length, 0);
}

// ============================================================
// 5. Nothing to animate (row not on screen) resolves at once.
// ============================================================
{
  const h = harness({ reduce: false, rows: [] });
  let resolved = false;
  await h.collapseHistoryRows(['missing']).then(() => { resolved = true; });
  ok('no matching row resolves immediately', resolved, true);
  ok('and sets no timer', h.timers.length, 0);
}

// ============================================================
// 6. Both History delete paths await the collapse before the ledger mutates,
//    and the undo data/actions stay unchanged.
// ============================================================
{
  const deleteBody = appSrc.slice(appSrc.indexOf('async function deleteEntryOrTransfer'), appSrc.indexOf('async function removeDuplicateEntry'));
  okTrue('deleteEntryOrTransfer awaits the collapse of every removed row before mutating state',
    /async function deleteEntryOrTransfer\(id\) \{[\s\S]*?const removed = deletionEntriesFor\(id\);[\s\S]*?await collapseHistoryRows\(removed\.map\(entry => entry\.id\)\);[\s\S]*?state\.entries =/.test(deleteBody));
  okTrue('deleteEntryOrTransfer still tombstones, persists and renders',
    /tombstoneIds\(removed\.map\(e => e\.id\)\);\s*persist\(\);\s*render\(\);\s*return true;/.test(deleteBody));
  okTrue('the edit sheet closes without repainting before the delete, so the collapse is visible',
    /const dismissModal = \(\) => \{\s*document\.removeEventListener\('keydown', onKey, true\);\s*bg\.remove\(\);\s*\};/.test(appSrc)
    && /const close = \(\) => \{\s*dismissModal\(\);\s*render\(\);/.test(appSrc));
  const confirmBody = appSrc.slice(appSrc.indexOf('const confirmDeleteBtn ='), appSrc.indexOf("'Confirm delete'"));
  okTrue('Confirm delete dismisses the sheet, awaits deleteEntryOrTransfer, then tracks undo and toasts as before',
    /onClick: async \(\) => \{[\s\S]*?dismissModal\(\);[\s\S]*?if \(await deleteEntryOrTransfer\(id\)\) \{[\s\S]*?trackAction\([\s\S]*?untombstoneIds\(removed\.map\(e => e\.id\)\);[\s\S]*?persist\(\);[\s\S]*?toast\(/.test(confirmBody));
  okTrue('the swipe Delete keeps its undo action and toast after deleteEntryOrTransfer',
    /if \(!\(await deleteEntryOrTransfer\(e\.id\)\)\) return;[\s\S]*?trackAction\(\(\) => \{[\s\S]*?state\.entries\.push\(\.\.\.removed\);[\s\S]*?untombstoneIds\(removed\.map\(entry => entry\.id\)\);\s*persist\(\);[\s\S]*?toast\('Deleted\. Undo it any time with the Undo button\.', null, null, null, \{ floating: true \}\);/.test(historySrc));
  okTrue('the History delete toasts use the fixed host so the notice does not shift the list',
    /toast\('Deleted\. Undo it any time with the Undo button\.', null, null, null, \{ floating: true \}\);/.test(historySrc)
    && /toast\(e\.transferId \? 'Transfer pair deleted\.' : 'Deleted\. Undo it any time with the Undo button\.', null, null, null, \{ floating: true \}\);/.test(appSrc)
    && /toast\(`Deleted \$\{removedCopy\.length\} entr[\s\S]{0,80}\{ floating: true \}\);/.test(historySrc));
  okTrue('toast() supports a floating host that removes itself when empty, leaving the normal host as it was',
    /function floatingToastHost\(\) \{[\s\S]*?class: 'toast-host is-floating'[\s\S]*?document\.body\.appendChild\(host\);\s*\}\s*return host;\s*\}/.test(appSrc)
    && /const floating = !!\(opts && opts\.floating\);\s*const host = floating \? floatingToastHost\(\) : toastHost\(\);/.test(appSrc)
    && /if \(floating && host\.isConnected && !host\.children\.length\) host\.remove\(\);/.test(appSrc)
    && /toastHost\(\) \{[\s\S]*?querySelector\('\.toast-host:not\(\.is-floating\)'\)[\s\S]*?screen\.insertBefore\(host, screen\.firstChild\)/.test(appSrc));
  okTrue('the floating host CSS is fixed and non-blocking, while the base toast host stays in flow',
    /\.toast-host\.is-floating \{[\s\S]*?position: fixed;[\s\S]*?pointer-events: none;/.test(css)
    && /\.toast-host \{[^}]*display: flex;[^}]*margin: 0 0 var\(--space-5\);/.test(css)
    && !/\.toast-host \{[^}]*position: fixed/.test(css));
  okTrue('a same-route repaint keeps the header sticky state and skips the scroll reveal so nothing moves after the delete',
    /const prevHdr = window\.__stickyHdr[\s\S]*?keepHdrState = prevHdr \? \{[\s\S]*?sticky: prevHdr\.classList\.contains\('is-sticky'\),[\s\S]*?hidden: prevHdr\.classList\.contains\('head-hidden'\)/.test(appSrc)
    && /if \(!routeChanged && keepHdrState\) \{[\s\S]*?if \(keepHdrState\.sticky\) headerEl\.classList\.add\('is-sticky'\);[\s\S]*?if \(keepHdrState\.hidden\) headerEl\.classList\.add\('head-hidden'\);[\s\S]*?main\.appendChild\(headerEl\);/.test(appSrc)
    && /if \(!routeChanged\) screen\.dataset\.noReveal = '1';/.test(appSrc)
    && /if \(!root \|\| root\.dataset\.noReveal !== '1'\) initScrollReveal\(root\);/.test(motionSrc));
  okTrue('bulk Delete selected also collapses its rows before mutating state',
    /async function bulkDeleteSelected\(\) \{[\s\S]*?await collapseHistoryRows\(\[\.\.\.removeIds\]\);[\s\S]*?state\.entries = state\.entries\.filter\(e => !removeIds\.has\(e\.id\)\);/.test(historySrc));
  okTrue('screen-history.js imports collapseHistoryRows from app.js',
    /\bcollapseHistoryRows\b/.test(historySrc.slice(0, 1800)));
  okTrue('app.js exports collapseHistoryRows for screen-history.js',
    /deleteEntryOrTransfer, deletionEntriesFor,[^\n]*\n?[\s\S]{0,2000}collapseHistoryRows/.test(appSrc.slice(appSrc.lastIndexOf('export {'))));
}

// ============================================================
// 7. CSS: the collapse transition, the class reset, and reduced motion off.
// ============================================================
{
  okTrue('the collapse class fades the row and transitions its height, opacity and padding',
    /\.history-row\.is-collapsing,\s*\.sr-row\.is-collapsing \{[\s\S]*?opacity: 0;[\s\S]*?transition: height var\(--dur-page\) var\(--ease-out\), opacity var\(--dur-fast\) ease, padding-top var\(--dur-page\) var\(--ease-out\), padding-bottom var\(--dur-page\) var\(--ease-out\), border-bottom-color var\(--dur-fast\) ease;/.test(css));
  okTrue('the collapsing desktop row zeroes its padding and fades its border',
    /\.history-row\.is-collapsing \{\s*padding-top: 0;\s*padding-bottom: 0;\s*border-bottom-color: transparent;\s*\}/.test(css));
  okTrue('reduced motion explicitly turns the collapse transition off',
    /@media \(prefers-reduced-motion: reduce\) \{\s*\.history-row\.is-collapsing,\s*\.sr-row\.is-collapsing \{ transition: none !important; \}\s*\}/.test(css));
  okTrue('the CSS duration token matches the JS fallback (--dur-page 0.22s, 220ms)',
    /--dur-page: 0\.22s;/.test(css));
  okTrue('the phone swipe wrapper is included (no layout jump on a phone either)',
    /\.sr-row\.is-collapsing/.test(css));
}

if (fails.length) {
  console.error(`test-history-collapse: ${fails.length} failed, ${pass} passed`);
  for (const f of fails) console.error('  ✗ ' + f);
  process.exit(1);
}
console.log(`test-history-collapse: ${pass} assertion(s) passed.`);
