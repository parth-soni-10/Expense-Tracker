#!/usr/bin/env node
/**
 * Verifies what the app pays for before it can paint, and that everything it
 * defers actually exists.
 *
 * The boot path used to include Tesco Pay in full - the screen, the roster-photo
 * reader, the pixel pipeline and the workbook importer - because app.js imported
 * tesco.js for the six arithmetic helpers the dashboard's Tesco line needs. That
 * is 240 KB of a 770 KB boot parsed on the lock screen for a session that may
 * never open the tab. The engine now lives in tesco-pay.js (arithmetic only) and
 * tesco.js is fetched on the first visit to #tesco.
 *
 * Nothing enforces that by itself, so this does: it walks the STATIC import graph
 * from index.html's module entry, pins the exact set of modules in it, pins the
 * byte ceiling, and checks that every dynamic import() - the lazy screens, the
 * vendor loaders, the OCR worker's module - names a file that is really on disk.
 * A lazy path that 404s is a screen that never loads, and a heavy module that
 * creeps back onto the boot path is invisible in review; both fail here.
 *
 * Run standalone:
 *
 *   node scripts/check-boot-payload.mjs
 *
 * Also a step in scripts/run-guards.mjs.
 */
import { readFileSync, existsSync, statSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// What the app is allowed to pull before its first paint, by name. Adding a
// module here is a deliberate act: it is parsed on every boot, on the lock
// screen, for every user. Anything heavy belongs behind a dynamic import.
const BOOT_MODULES = [
  '/app.js',
  '/storage.js',
  '/csv.js',
  '/seed.js',
  '/money.js',
  '/settings-shape.js',
  '/tesco-shape.js',
  '/device-keys.js',
  '/settings.js',
  '/sync.js',
  '/sync-merge.js',
  '/dates.js',
  '/icons.js',
  '/ui-styles.js',
  '/tesco-pay.js',
  '/screen-dashboard.js',
  '/dashboard-data.js',
  '/motion.js',
];
// Modules that must NOT be in the boot closure: the ones the lazy paths own.
// Add, History and Balances are route screens the first paint does not need
// (the first screen is Dashboard, the lock or the onboarding sheet), so they
// moved behind import() like Tesco and Insights.
const DEFERRED_MODULES = ['/tesco.js', '/insights.js', '/screen-add.js', '/screen-history.js', '/screen-balances.js'];

// Decoded JS parsed before the first paint. The per-file arithmetic that used to
// be written out here is what this guard prints on every run, so the figure to
// trust is its own line; what matters is the shape. app.js + storage.js + csv.js +
// seed.js + settings.js + sync.js + sync-merge.js + tesco-pay.js is
// "the shell and arithmetic": the GitHub mirror's gap is in here by necessity
// rather than by choice, because the menu it reports in IS app.js, and a mirror
// that fell behind on somebody's phone is not something to fetch on request.
// (The two guards that read it: test-cloud for the comparison and test-sync for
// the wording.) The number to watch is not the ceiling, it is the shape: this
// should stay "the shell and arithmetic", with every screen and every library
// behind import() - so a new EAGER IMPORT still fails loudly (240 KB for tesco.js,
// 39 KB for insights.js).
//
// The ceiling itself moved here, from 810 KB, and the reason is measured rather
// than felt: the closure was 794 KB of that 810 KB before this addition and 810
// after it, so the old number no longer described anything except the last
// change that happened to fit under it. 826 KB leaves a shell-sized change some
// room and is still an order of magnitude below one lazy screen, so the thing
// this guard exists to catch - a new EAGER IMPORT - still fails on the first
// push rather than months later. It moved to 848 KB for the Fenris dashboard
// redesign: screen-dashboard.js (on the boot path) grew 15 KB with the hero,
// goal card, curve chart, transaction table and skeleton markup it draws, so
// the closure measured 841 KB - still "the shell and arithmetic", no new
// module, and the deferred set is unchanged. It moved to 856 KB for the
// component pass (segmented period control, chart tooltip, shared empty state
// and ARIA budget meters): app.js and screen-dashboard.js grew together by
// more than the 7 KB of headroom left, with no new module and the same
// deferred set. It moved to 864 KB for the manager-pay and repeat pass: the
// Settings manager fields in app.js and the manager/repeat arithmetic in
// tesco-pay.js added ~2 KB to the boot closure (858 KB measured), with no new
// module and the same deferred set. It moved to 896 KB for dated base pay: the
// rate-list helpers in tesco-pay.js and the Settings rate controls and lock
// migration in app.js added ~20 KB to the boot closure (884 KB measured), with
// no new module and the same deferred set. It moved to 912 KB for multi-line
// Magic entry: the per-line parser/preview helpers in app.js and the per-line
// preview and save handling in screen-add.js added to the boot closure (900 KB
// measured), with no new module and the same deferred set. The shared-shape
// pass added tesco-shape.js (Tesco bounds shared by storage, the pay engine
// and the cloud endpoint): 18 boot modules, 908 KB measured, ceiling unchanged.
// Moved down to 856 KB for the mobile first-load pass: Add, History and
// Balances moved off the boot path (screen-add.js 14 KB, screen-history.js
// 52 KB, screen-balances.js 5 KB), so the static closure measured 843.3 KB
// (863,544 bytes) with no new module and the same deferred set. The budget
// keeps ~12 KB of room for a shell-sized change and still fails on one eager
// screen. It moved to 872 KB for the Fun income history panel: the ledger
// rules in dashboard-data.js and the panel in app.js added ~8 KB to the boot
// closure (882,212 bytes = 861.5 KB measured), with no new module and the same
// deferred set; the gzipped closure is 268,124 bytes (261.8 KiB), still under
// the 272 KB gzip budget.
const BOOT_JS_BUDGET = 872 * 1024;
// The figure that actually crosses the network is gzip: the 18 boot modules
// measure 262,726 bytes (256.6 KiB) at gzip level 9. This budget keeps ~15 KB
// of room and fails if the boot closure starts carrying real weight even when
// it stays under the raw ceiling. It is a deterministic local gzip sum, not a
// field measurement or a CDN-specific Brotli size.
const BOOT_GZIP_BUDGET = 272 * 1024;

/** Every static dependency of a module's own text: `import … from 'x'`,
 *  `import 'x'` and `export … from 'x'` (a re-export loads the module just as
 *  surely as an import does). */
function staticDeps(source) {
  const out = new Set();
  for (const m of source.matchAll(/(?:^|\n)[ \t]*(?:import|export)[^;'"]*?from\s*['"]([^'"]+)['"]/g)) out.add(m[1]);
  for (const m of source.matchAll(/(?:^|\n)[ \t]*import\s*['"]([^'"]+)['"]/g)) out.add(m[1]);
  return [...out];
}

/** Specifiers handed to import() - the deferred half of the graph. */
function dynamicDeps(source) {
  const out = new Set();
  for (const m of source.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)) out.add(m[1]);
  return [...out];
}

const fails = [];
const fail = (msg) => fails.push(msg);
const read = (rel) => readFileSync(join(root, rel.replace(/^\//, '')), 'utf8');

// ---- the entry: index.html's module script
const html = read('/index.html');
const entry = html.match(/<script[^>]*type=["']module["'][^>]*src=["']([^'"]+)["']/);
if (!entry) {
  fail('index.html no longer has a type="module" script to start from');
}
const entryPath = entry ? '/' + entry[1].replace(/^\/+/, '') : null;

// ---- walk the graph from the entry
const deferred = new Map();   // path -> bytes (reached only through import())
const dynamicSpecs = new Set();
const bytesOf = (p) => statSync(join(root, p.replace(/^\//, ''))).size;
const exists = (p) => existsSync(join(root, p.replace(/^\//, '')));
const resolveFrom = (from, spec) =>
  '/' + resolve(dirname(from.replace(/^\//, '')), spec).replace(/\\/g, '/').replace(root.replace(/\\/g, '/') + '/', '');

// Walk 1 - the BOOT closure: the entry, then static imports only, transitively.
const boot = new Map();
const bootQueue = entryPath ? [entryPath] : [];
while (bootQueue.length) {
  const rel = bootQueue.shift();
  if (boot.has(rel)) continue;
  if (!exists(rel)) {
    fail(`boot module ${rel} is imported but does not exist on disk`);
    continue;
  }
  const source = read(rel);
  boot.set(rel, bytesOf(rel));
  for (const spec of staticDeps(source)) {
    if (!spec.startsWith('.')) continue;   // bare specifiers: none, by design (no bundler)
    bootQueue.push(resolveFrom(rel, spec));
  }
  for (const spec of dynamicDeps(source)) dynamicSpecs.add(spec);
}

// Walk 2 - the DEFERRED closure: every import() target, then ITS static imports
// transitively. Those files are fetched on the first visit to that screen, so an
// offline visit needs them in the shell as much as the screen itself does.
const deferredQueue = [];
for (const spec of dynamicSpecs) {
  if (!spec.startsWith('.')) continue;
  for (const from of boot.keys()) {
    const candidate = resolveFrom(from, spec);
    if (exists(candidate)) { deferredQueue.push(candidate); break; }
  }
}
while (deferredQueue.length) {
  const rel = deferredQueue.shift();
  // A module in the boot closure is a bug the boot assertion below reports; it
  // is not a deferred module, and walking it again would double-count its bytes.
  if (deferred.has(rel) || boot.has(rel) || !exists(rel)) continue;
  const source = read(rel);
  deferred.set(rel, bytesOf(rel));
  for (const spec of staticDeps(source)) {
    if (spec.startsWith('.')) deferredQueue.push(resolveFrom(rel, spec));
  }
  for (const spec of dynamicDeps(source)) dynamicSpecs.add(spec);
}

// ---- what is on the boot path, exactly
const bootList = [...boot.keys()].sort();
const unexpected = bootList.filter(p => !BOOT_MODULES.includes(p));
const absent = BOOT_MODULES.filter(p => !bootList.includes(p));
if (unexpected.length) {
  fail(`on the boot path but not allowed there: ${unexpected.join(', ')}\n`
    + '     A new static import is parsed on every boot. If it is a screen or a\n'
    + '     library, fetch it with import() where it is used and add nothing here.');
}
if (absent.length) fail(`expected on the boot path but not reached: ${absent.join(', ')}`);
for (const mod of DEFERRED_MODULES) {
  if (boot.has(mod)) fail(`${mod} is back on the boot path - it must be reached only through import()`);
}

// ---- the byte ceiling
const bootBytes = [...boot.values()].reduce((a, b) => a + b, 0);
const deferredBytes = [...deferred.values()].reduce((a, b) => a + b, 0);
const bootGzipBytes = [...boot.keys()].reduce((sum, p) => sum + gzipSync(readFileSync(join(root, p.replace(/^\//, ''))), { level: 9 }).length, 0);
if (bootBytes > BOOT_JS_BUDGET) {
  fail(`the boot path is ${Math.round(bootBytes / 1024)} KB, over the ${Math.round(BOOT_JS_BUDGET / 1024)} KB budget`);
}
if (bootGzipBytes > BOOT_GZIP_BUDGET) {
  fail(`the gzipped boot path is ${(bootGzipBytes / 1024).toFixed(1)} KB, over the ${Math.round(BOOT_GZIP_BUDGET / 1024)} KB budget`);
}

// ---- a lazy path must resolve: a 404 here is a screen that never loads
for (const spec of dynamicSpecs) {
  if (!spec.startsWith('.')) continue;
  const found = [...boot.keys(), ...deferred.keys()].some(p => p.endsWith(spec.replace('./', '/')));
  if (!found) fail(`import('${spec}') does not resolve to a file on disk`);
}
// The Tesco module must still be reached lazily - the split's whole point.
if (![...dynamicSpecs].some(s => s.endsWith('./tesco.js'))) {
  fail("nothing imports './tesco.js' dynamically; the screen would never load");
}
// Same for Insights, which split off app.js for the same reason: ~39 KB of
// chart drawing parsed on every boot for a tab most sessions never open.
if (![...dynamicSpecs].some(s => s.endsWith('./insights.js'))) {
  fail("nothing imports './insights.js' dynamically; the screen would never load");
}
for (const lazyScreen of ['./screen-add.js', './screen-history.js', './screen-balances.js']) {
  if (![...dynamicSpecs].some(s => s.endsWith(lazyScreen))) {
    fail(`nothing imports '${lazyScreen}' dynamically; that route screen would sit on the boot path again or never load`);
  }
}
if (!boot.has('/tesco-pay.js')) fail('/tesco-pay.js is not on the boot path; the dashboard figure would lose its engine');

// ---- offline: everything the boot path parses must be in the SW's shell
const sw = read('/sw.js');
const shellMatch = sw.match(/const SHELL = \[([\s\S]*?)\];/);
if (!shellMatch) {
  fail('could not find the SHELL array in sw.js');
} else {
  const shell = new Set([...shellMatch[1].matchAll(/'([^']+)'/g)].map(m => m[1]));
  for (const mod of [...boot.keys(), ...deferred.keys()]) {
    if (!shell.has(mod)) fail(`${mod} is loaded by the app but not listed in sw.js's SHELL, so a cold offline open loses it`);
  }
}

if (fails.length) {
  console.error(`check-boot-payload: ${fails.length} problem(s)`);
  for (const f of fails) console.error('  - ' + f);
  process.exit(1);
}

console.log(`check-boot-payload: OK - ${bootList.length} boot module(s), ${Math.round(bootBytes / 1024)} KB parsed before first paint`
  + ` (budget ${Math.round(BOOT_JS_BUDGET / 1024)} KB), ${(bootGzipBytes / 1024).toFixed(1)} KB gzipped (budget ${Math.round(BOOT_GZIP_BUDGET / 1024)} KB);`
  + ` ${deferred.size} deferred module(s), ${Math.round(deferredBytes / 1024)} KB reached only through import()`);
