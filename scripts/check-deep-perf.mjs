#!/usr/bin/env node
/**
 * Pins the deep-pass performance fixes that have no byte-size guard.
 *
 * 1. Service-worker warm shell. A cold first visit used to call cache.add()
 *    for all 61 SHELL entries in sequence, even though the runtime cache had
 *    already stored the 53 files the page had just loaded. That measured 97
 *    service-worker fetches on a first visit (36 runtime + 61 warm). The warm
 *    must skip entries that are already cached and fetch the missing ones with
 *    bounded concurrency (at most 6 at once) instead of one at a time.
 * 2. Long-session leaks. Every render rebuilt the screen DOM, but detached
 *    pieces stayed reachable: JellyRadio, RubberSegment and GlideSelect kept
 *    window resize / reduced-motion listeners and observers; AnalyticsChart
 *    kept a removed chart's ResizeObserver; the dashboard made a new cash-flow
 *    ResizeObserver per render and kept the recent-list pointerdown listener
 *    alive; TimelineCalendar's destroy tried to filter `m.api` from an array
 *    of API objects, so every old History timeline stayed in `mounted` and
 *    pinned its whole screen. Measured on the 412px phone fixture at 4x CPU
 *    with forced GC: 30 History filter pairs took live DOM nodes from 20,255
 *    to 56,385, listeners from 5,241 to 14,899, and 30 month moves to 91,835
 *    nodes / 23,994 listeners. With the fixes the same soak stays flat
 *    (about 1,095 nodes and 289 listeners after the filters, 1,095 / 289
 *    after the month moves, 1,098 / 297 after 20 edit modals) and the
 *    dashboard ResizeObserver count stays at 11 instead of 313.
 *
 * Run standalone: node scripts/check-deep-perf.mjs
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const fails = [];
const fail = (msg) => fails.push(msg);

const sw = readFileSync(join(root, 'sw.js'), 'utf8');
const limitMatch = sw.match(/const WARM_CONCURRENCY\s*=\s*(\d+)\s*;/);
if (!limitMatch) {
  fail('sw.js is missing const WARM_CONCURRENCY (the bounded warm-shell limit)');
} else {
  const limit = Number(limitMatch[1]);
  if (!Number.isInteger(limit) || limit < 2 || limit > 6) {
    fail(`warm shell concurrency is ${limit}; keep it bounded at 2..6 so it neither serialises every miss nor crowds the page`);
  }
}

const warmStart = sw.indexOf("event.data.type !== 'centsWarmShell'");
const warmEnd = sw.indexOf("self.addEventListener('activate'", warmStart);
const warm = warmStart >= 0 && warmEnd > warmStart ? sw.slice(warmStart, warmEnd) : '';
if (!warm) {
  fail('sw.js has no centsWarmShell message handler');
} else {
  if (!/cache\.match\(\s*url\s*\)/.test(warm)) {
    fail('warm shell no longer checks cache.match(url) before adding; it will re-fetch every cached shell file');
  }
  if (!/Array\.from\(\s*\{\s*length:\s*workers\s*\}\s*,\s*fill\s*\)/.test(warm) || !/Promise\.all\(/.test(warm)) {
    fail('warm shell is no longer a bounded parallel fill (Promise.all of workers)');
  }
  if (/for\s*\(const url of SHELL\)\s*\{\s*try\s*\{\s*await cache\.add\(url\)/.test(warm)) {
    fail('warm shell regressed to sequential cache.add() over every SHELL entry');
  }
}

const componentChecks = [
  ['jelly-radio.js', 'JellyRadio', 'group'],
  ['rubber-segment.js', 'RubberSegment', 'group'],
  ['glide-select.js', 'GlideSelect', 'el'],
];
for (const [file, name, rootProp] of componentChecks) {
  const src = readFileSync(join(root, file), 'utf8');
  if (!/var live = \[\];/.test(src)) fail(`${file}: no live instance list to prune detached ${name} instances`);
  if (!new RegExp(`!live\\[p\\]\\.${rootProp}\\.isConnected`).test(src)) {
    fail(`${file}: autoInit no longer destroys ${name} instances whose ${rootProp} left the DOM`);
  }
  if (!/isConnected[\s\S]{0,80}\.destroy\(\)/.test(src)) fail(`${file}: no prune of detached ${name} instances`);
  if (!/removeEventListener\(\s*['"]resize['"]/.test(src)) {
    fail(`${file}: destroy must remove its resize listener`);
  }
  if (file !== 'glide-select.js') {
    if (!/removeEventListener\(\s*['"]change['"]/.test(src)) {
      fail(`${file}: destroy must remove its reduced-motion change listener`);
    }
  }
  if (!/\.push\(this\)/.test(src)) fail(`${file}: instances are not added to the live list`);
}
const glide = readFileSync(join(root, 'glide-select.js'), 'utf8');
if (!/GlideSelect\.prototype\.destroy = function \(\) \{\s*this\.close\('instant'\);/.test(glide)) {
  fail('glide-select.js: destroy must close an open menu to remove its document/window listeners');
}
const chart = readFileSync(join(root, 'analytics-chart.js'), 'utf8');
if (!/observers\.get\(dead\.el\)[\s\S]{0,120}disconnect\(\)/.test(chart)) {
  fail('analytics-chart.js: removed charts are pruned without disconnecting their ResizeObserver');
}
const dash = readFileSync(join(root, 'screen-dashboard.js'), 'utf8');
if (!/let cfRo, rApi;/.test(dash) || !/cfRo\.disconnect\(\)/.test(dash)) {
  fail('screen-dashboard.js: cash-flow ResizeObserver is no longer disconnected before rebuilding');
}
if (/new ResizeObserver\(placeThumb\)\.observe\(/.test(dash)) {
  fail('screen-dashboard.js: regressed to an unowned ResizeObserver per dashboard render');
}
if (!/rApi\.destroy\(\)/.test(dash) || !/export function relDash\(\)/.test(dash)) {
  fail('screen-dashboard.js: the recent-list instance is no longer owned and destroyed on rebuild');
}
const app = readFileSync(join(root, 'app.js'), 'utf8');
if (!/import \{[^}]*relDash[^}]*\} from '\.\/screen-dashboard\.js'/.test(app) || !/function _render\(\) \{[\s\S]{0,160}relDash\(\);/.test(app)) {
  fail('app.js: _render no longer calls relDash() before replacing the screen');
}
const timeline = readFileSync(join(root, 'timeline-calendar.js'), 'utf8');
if (/m\.api !== api/.test(timeline)) {
  fail('timeline-calendar.js: destroy filters m.api from an array of API objects, so old timelines stay in mounted');
}
if (!/mounted = mounted\.filter\(function \(m\) \{ return m !== api; \}\);/.test(timeline)) {
  fail('timeline-calendar.js: destroy no longer removes its API object from mounted');
}
if (!/!m\.root\.isConnected\) m\.destroy\(\)/.test(timeline)) {
  fail('timeline-calendar.js: prune no longer destroys timelines whose root left the DOM');
}
if (!/if \(window\.innerWidth < 1024\) return null;/.test(dash) || !/matchMedia\('\(min-width: 1024px\)'\)\.addEventListener\('change'/.test(dash)) {
  fail('screen-dashboard.js: the desktop sidebar must be skipped below 1024px and rebuilt on crossing the breakpoint');
}
if (!/function warmModalVendors\(\)/.test(app)
  || !/warmModalVendorsSoon\(\);[\s\S]{0,120}startInitSync\(\);/.test(app)
  || !/requestIdleCallback\(warmModalVendors/.test(app)
  || !/loadVendor\('tabbable'[\s\S]{0,180}loadVendor\('focus-trap'/.test(app)
  || !/loadVendor\('flatpickr', \{ js: 'vendor\/flatpickr\.min\.js', css: 'vendor\/flatpickr\.min\.css' \}\)/.test(app)) {
  fail('app.js: modal vendors (flatpickr, and tabbable before focus-trap) must warm on idle after unlock, not inside the first modal open');
}
const styles = readFileSync(join(root, 'styles.css'), 'utf8');
if (!/\.swal2-container\s*\{[^}]*position:\s*fixed/.test(styles)) {
  fail('styles.css: the SweetAlert confirm container must be a fixed full-screen overlay; a static/relative container puts the first confirm after unlock below the fold');
}
if (!/pendingSetupLink = \{[^}]*\};[\s\S]{0,240}loadVendor\('swal2'/.test(app)) {
  fail("app.js: a sync setup link must warm the SweetAlert2 vendor while the lock screen is up, so the post-unlock confirm does not wait on the download");
}


if (fails.length) {
  console.error('check-deep-perf: FAILED');
  for (const f of fails) console.error('  - ' + f);
  process.exit(1);
}
console.log('check-deep-perf: ok - warm shell skips cached entries with bounded concurrency; modal vendors warm on idle; component, chart, dashboard and timeline resources are pruned on detach');
