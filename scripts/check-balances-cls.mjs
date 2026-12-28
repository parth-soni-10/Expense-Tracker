#!/usr/bin/env node
/**
 * Pins the Balances first-paint layout-shift fix.
 *
 * Measured on the served app at a 390px phone viewport, 4x CPU slowdown and
 * 150ms / 1638.4kbps network throttling, 5 runs: the Balances screen had
 * CLS 0.04227 (0.03280 of it the Gift cards card moving down 108px after
 * first paint, plus 0.00948 body). The cause was `.balance-editor-row` using
 * `content-visibility: auto` with `contain-intrinsic-size: auto 54px`: rows
 * below the fold were skipped and reserved at 54px, then laid out at their
 * real stacked phone height (95px for a Gift card row, 133px for the fun
 * income row) after paint, pushing the cards below them down. Removing those
 * two declarations took the median to CLS 0.00948 (body only, no Balance card
 * shift) in the same measurement.
 *
 * This guard is dependency-free so it runs in `scripts/run-guards.mjs` and
 * CI: it fails if any rule for `.balance-editor-row` or `.balances-section`
 * re-introduces `content-visibility` or `contain-intrinsic-size`, or if
 * `screenBalances()` becomes asynchronous or defers a card (the Gift cards
 * card itself must be appended in the same synchronous render as the account
 * card). The browser measurement of the shift budget lives in
 * `scripts/pin-screens.browser.mjs` section 11 (hand-run: it needs Playwright).
 *
 * Run: node scripts/check-balances-cls.mjs
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const css = readFileSync(join(root, 'styles.css'), 'utf8');
const screen = readFileSync(join(root, 'screen-balances.js'), 'utf8');

/** Every declaration block whose selector targets a Balance row or section. */
function balanceRules(source) {
  const clean = source.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [];
  for (const match of clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = match[1].split(',').map(s => s.trim());
    if (selectors.some(s => /\.balance-editor-row\b|\.balances-section\b/.test(s))) {
      rules.push({ selector: match[1].trim().replace(/\s+/g, ' '), body: match[2] });
    }
  }
  return rules;
}

/** Problems with the Balances first paint in a given CSS + screen source. */
function problemsIn(styleSource, screenSource) {
  const problems = [];
  for (const rule of balanceRules(styleSource)) {
    if (/content-visibility\s*:/i.test(rule.body)) {
      problems.push(`styles.css rule "${rule.selector}" sets content-visibility on Balance layout - skipped rows are reserved at an intrinsic height that differs from the stacked phone row (95px / 133px), so the Gift cards card moves after first paint (measured CLS 0.04227).`);
    }
    if (/contain-intrinsic-size\s*:/i.test(rule.body)) {
      problems.push(`styles.css rule "${rule.selector}" sets contain-intrinsic-size on Balance layout - a placeholder height for Balance rows is what lets the cards below them shift after first paint.`);
    }
  }
  const start = screenSource.indexOf('export function screenBalances()');
  if (start < 0) {
    problems.push('screen-balances.js no longer exports screenBalances() as a synchronous function - the Balances first paint is no longer pinned.');
  } else {
    const body = screenSource.slice(start);
    if (!/^export function screenBalances\(\)\s*\{/.test(body.trimStart())) {
      problems.push('screenBalances() is no longer a synchronous function declaration.');
    }
    if (/\bawait\b|\basync\b|setTimeout|setInterval|requestAnimationFrame/.test(body)) {
      problems.push('screenBalances() now defers work (async/await or a timer) - the Gift cards card must be appended in the same synchronous render as the account card or it shifts after paint.');
    }
    if (!body.includes("'Gift cards'") || !body.includes('visibleGiftCards')) {
      problems.push("screenBalances() no longer renders the Gift cards card synchronously from visibleGiftCards.");
    }
  }
  return problems;
}

const problems = problemsIn(css, screen);

/* Mutation self-test: this guard must fail on the exact regression it pins. */
const badCss = css.replace(/\.balance-editor-row\s*\{[^}]*\}/, '.balance-editor-row {\n  min-width: 0;\n  content-visibility: auto;\n  contain-intrinsic-size: auto 54px;\n}');
if (!problemsIn(badCss, screen).some(p => p.includes('content-visibility'))) {
  problems.push('the guard did not catch a re-introduced content-visibility on .balance-editor-row.');
}
if (!problemsIn(badCss, screen).some(p => p.includes('contain-intrinsic-size'))) {
  problems.push('the guard did not catch a re-introduced contain-intrinsic-size on .balance-editor-row.');
}
if (problemsIn(css, screen.replace('export function screenBalances() {', 'export async function screenBalances() {')).length === 0) {
  problems.push('the guard did not catch screenBalances() becoming async.');
}

if (problems.length) {
  console.error(`check-balances-cls: ${problems.length} problem(s)`);
  for (const problem of problems) console.error(`  · ${problem}`);
  process.exit(1);
}
console.log(`check-balances-cls: OK - ${balanceRules(css).length} Balance rule(s) reserve no placeholder height, and screenBalances() renders every card synchronously.`);
