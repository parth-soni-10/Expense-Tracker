#!/usr/bin/env node
/**
 * Runs the whole guard suite, in order, stopping at the first failure.
 *
 * Why it exists: the guards are only as good as the thing that runs them. On
 * Netlify the list lived in netlify.toml's build command, and Netlify parses
 * its config BEFORE it runs that command - so a config mistake failed the deploy
 * with every guard unreported (the `[[functions]]` array form did exactly that
 * for seven commits and froze production). The suite therefore has to be
 * runnable somewhere the failure is visible first: here, before a push, and in
 * CI (.github/workflows/guards.yml).
 *
 * This array IS the list now. Nothing else enumerates the guards: the build step
 * is gone with Netlify's build command, so there is no second copy to drift, and
 * scripts/check-worker-config.mjs fails the suite if a guard file on disk is
 * missing from here or a name here has no file. Adding a guard is one line here
 * plus its entry in CLAUDE.md or README.md (also checked).
 *
 * Run: node scripts/run-guards.mjs      (Node 22+ - see the note below)
 */
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Order matters only for the first guard: check-worker-config explains why the
// others might report nothing at all, so it goes first.
//
// The runtime note is not decoration. Several guards import this repo's plain
// .js modules (seed.js, tesco.js) and this repo has no package.json, so Node
// decides ESM-vs-CommonJS by syntax detection - on by default from 22.7/20.19,
// and on Node 18 it parses them as CommonJS and dies with "Cannot use import
// statement outside a module". CI pins the same version.
const GUARDS = [
  'check-worker-config.mjs',   // the config every other guard reads
  'check-sw-shell.mjs',        // every sw.js SHELL entry exists on disk
  'test-receipt-photo.mjs',    // the receipt-photo guard still catches what it was written to catch
  'check-receipt-photo.mjs',   // receipt pixels stay local, and the Tesseract assets stay same-origin
  'check-csp-hashes.mjs',      // every inline boot script is hashed in the CSP
  'check-freshness.mjs',       // a deploy always reaches the device
  'check-pages-routing.mjs',   // static assets skip the Worker, API routes never do
  'check-noindex.mjs',         // search indexing stays deliberate: noindex shell, no sitemap
  'check-icon-refs.mjs',       // every icon name app.js looks up exists
  'check-boot-payload.mjs',    // the boot path stays the shell and the arithmetic
  'check-css-payload.mjs',     // CSS + font bytes stay pinned and no stylesheet blocks the first paint
  'check-deep-perf.mjs',       // warm shell skips cached files and stays bounded in parallel
  'check-esm-syntax.mjs',      // every module the browser loads parses as a module
  'check-a11y.mjs',            // the accessibility harness still audits everything
  'check-mobile-layout.mjs',   // a figure cannot leave the box it is drawn in
  'check-balances-cls.mjs',    // Balances rows reserve no placeholder height, so the Gift cards card cannot shift after first paint
  'check-css-tokens.mjs',      // the stylesheets' tokens stay in step
  'check-duplicate-definitions.mjs', // same declarations, formatters, routes and keys keep one definition
  'check-pin-screens.mjs',     // the browser leg that loads the app behind the PIN stays honest (it needs Playwright, so it runs by hand)
  'test-cloud.mjs',            // the document store migrates, mirrors, conflicts
  'test-failure-throttle.mjs', // the failed-auth damper sees the caller on this host
  'test-motion.mjs',           // a headline figure only counts when it changed
  'test-ui-details.mjs',       // the UI-details audit: tabular figures, error shake, and the points already in place
  'test-history-print.mjs',    // History's print sheet fits the page, repeats its header, and survives direct Ctrl+P
  'test-history-collapse.mjs', // History delete: row fades and collapses, rows below slide up, reduced motion skips it
  'test-toast-bottom.mjs',     // toast is fixed to the bottom, clear of the phone tab bar/safe area and the desktop sidebar/footer controls
  'test-ui-libs.mjs',          // the vendored UI libraries still behave
  'test-tesco-holiday.mjs',    // holiday hours: 8% a week, posted on the Thursday, and never counted twice
  'test-tesco-rate.mjs',       // a shift's rate override: hours × rate, and an old pay override keeps its pay
  'test-base-pay.mjs',         // dated base pay: the rate in force on a date, stamped shifts, and the two-week pay lock
  'test-tesco-io.mjs',         // Tesco files and rows: two pay runs a week, the net round trip, locale numbers, one week carrier
  'test-app-rules.mjs',        // app.js's money parser and the quiet rules: save failure, fill cap, backup edges, cache edges
  'test-local-safety.mjs',     // three quarantine copies, a loud Tesco cap, and the raised tombstone bound
  'test-settings-shape.mjs',   // one description of the settings shape, and every editor agrees with it
  'test-shared-shapes.mjs',    // method groups, entry types, Tesco bounds and default objects have one source
  'test-money-edges.mjs',      // a 24-hour same-time shift, the form's real cap, cents over floats
  'test-receipt.mjs',          // receipt parser: totals, day-first dates and per-card balance blocks
  'test-dashboard.mjs',        // dashboard redesign: cash flow buckets, pace ring, and the screen still keeps every feature
  'test-balance-card-washes.mjs', // My balance card: white card token and the two M3 container washes, no arbitrary hex
  'test-dash-pill-tabs.mjs',   // dashboard pill tabs show below 1024px only; desktop uses the sidebar jumps
  'test-design-tokens.mjs',    // new raw spacing, radius and font-size values fail; DESIGN.md documents the tokens
  'test-ui-quality.mjs',       // contrast pairs, one accent selection, 44px coarse targets, raw colour baseline, states
  'test-magic-entry.mjs',      // multi-line Magic entry: per-line parse, preview, single total, bad-line block, duplicates
  'test-recurring-due.mjs',    // recurring due today counts as due: nextDate, dashboard filters, today label, Paid
];

const root = fileURLToPath(new URL('../', import.meta.url));
console.log(`run-guards: ${GUARDS.length} guard(s)\n`);

for (const [index, guard] of GUARDS.entries()) {
  // stdio inherited so a failing guard's own output is what the reader sees -
  // it already says which file, which line and why.
  const result = spawnSync(process.execPath, [`scripts/${guard}`], { cwd: root, stdio: 'inherit' });
  if (result.status !== 0) {
    console.error(`\nrun-guards: FAILED at ${index + 1}/${GUARDS.length} (${guard}, exit ${result.status ?? 1})`
      + ` - the ${GUARDS.length - index - 1} guard(s) after it did not run.`);
    process.exit(result.status || 1);
  }
}
console.log(`\nrun-guards: all ${GUARDS.length} guard(s) passed.`);
