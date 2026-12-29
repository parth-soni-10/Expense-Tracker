#!/usr/bin/env node
/**
 * Verifies the stylesheet is a closed system: every custom property that is
 * read is somewhere defined, every `@keyframes` is animated by something, the
 * file's braces balance, and no declaration sits outside a rule.
 *
 * Why each of the three is a guard rather than a style rule:
 *
 *   1. **An undefined `var()` fails silently and completely.** There is no
 *      error, no console line and no fallback: `background: var(--surface)`
 *      where `--surface` does not exist computes to the property's initial
 *      value, so the surface renders transparent. This file shipped exactly
 *      that on `.split-leg` for months, and it is the failure mode a rename
 *      leaves behind - the token's consumers are plain strings, and a find and
 *      replace that misses one leaves a declaration that simply stops working.
 *      A use WITH a fallback (`var(--mx, 50%)`) is exempt: that is a value the
 *      code is deliberately allowed to supply at runtime.
 *
 *   2. **A `@keyframes` nothing animates is dead CSS that reads as live.** The
 *      primary button's `btnShine` survived its own rule being overridden, so
 *      the file still described a shine sweep that had not painted since the
 *      ledger skin. Dead motion is the hardest kind to spot by reading, because
 *      the keyframes look like a feature and the thing that would run them is
 *      somewhere else. Both directions are checked: a keyframe with no consumer,
 *      and an `animation:` naming a keyframe that does not exist (which is a
 *      silently dead animation).
 *
 *   3. **Braces balance.** A scripted edit that cuts a block by markers can take
 *      one closing brace too many, and CSS recovers by swallowing every rule
 *      after it as part of the previous declaration block - the app renders
 *      unstyled and the diff looks small. Counting is one line and catches it
 *      before a browser has to.
 *
 * Run standalone:  node scripts/check-css-tokens.mjs
 */
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => readFileSync(join(root, f), 'utf8');

const problems = [];
const fails = [];

/** Every module that can carry an inline style or a class-list lookup. */
const SOURCES = [
  'styles.css', 'index.html', 'app.js', 'insights.js', 'tesco.js', 'screen-balances.js', 'screen-add.js', 'screen-history.js', 'screen-dashboard.js',
  'app/lib/tesco-pay.ts', 'app/lib/storage.ts', 'app/lib/settings.ts',
'app/lib/sync.ts', 'app/lib/sync-merge.ts',
].filter(existsSync);

const css = read('styles.css');

/* Other first-party stylesheets that deliberately read this file's tokens.
   The kit sheets are standalone (their rules cannot live in styles.css) but a
   --sc-* hook declared in :root below is consumed by slide-commit.css, so it is
   live, not a rename that missed its last reader. */
const THEME_CONSUMERS = ['slide-commit.css', 'inline-menu.css', 'inline-table.css', 'glide-select.css', 'jelly-radio.css', 'rubber-segment.css', 'stepper.css', 'number-input.css', 'fluid-tabs.css', 'gooey-nav.css', 'swipe-row.css', 'timeline-calendar.css', 'transaction-list.css', 'filter-disclosure.css', 'analytics-chart.css', '404.css'].filter(existsSync);
const consumerText = THEME_CONSUMERS.map(read).join('\n');

/* ── 1. custom properties ──────────────────────────────────────────────────── */

const defined = new Set();
const usedNoFallback = new Map();
for (const file of SOURCES) {
  const text = read(file);
  for (const m of text.matchAll(/(--[a-z0-9-]+)\s*:/gi)) defined.add(m[1]);
  // A use, plus whether it carries a fallback before the closing paren.
  for (const m of text.matchAll(/var\(\s*(--[a-z0-9-]+)\s*(,)?/gi)) {
    if (m[2]) continue;
    if (!usedNoFallback.has(m[1])) usedNoFallback.set(m[1], new Set());
    usedNoFallback.get(m[1]).add(file);
  }
}

const undefinedTokens = [...usedNoFallback.entries()]
  .filter(([name]) => !defined.has(name))
  .map(([name, files]) => `${name} (used in ${[...files].join(', ')})`);
if (undefinedTokens.length) {
  problems.push(`read but never defined - the declaration silently falls back to the property's initial value:\n    ${undefinedTokens.join('\n    ')}`);
}
fails.push(['every custom property the app reads is defined somewhere', undefinedTokens, []]);

/* A token defined in :root that nothing reads is the other half of a rename.
   Only the :root block is checked - a definition inside a rule is local and
   may legitimately be set for one consumer. */
const tokenBlocks = [...css.matchAll(/:root\s*\{([\s\S]*?)\}/g)]
  .map((m) => m[1]);
const declaredInThemes = new Set();
for (const block of tokenBlocks) {
  for (const m of block.matchAll(/(--[a-z0-9-]+)\s*:/gi)) declaredInThemes.add(m[1]);
}
const unreadTokens = [...declaredInThemes].filter((name) => !usedNoFallback.has(name) && !new RegExp(`var\\(\\s*${name}\\s*[,)]`).test(css + '\n' + consumerText));
if (unreadTokens.length) {
  problems.push(`declared in a theme block and never read:\n    ${unreadTokens.join(', ')}`);
}
fails.push(['no theme token is left defined but unread', unreadTokens, []]);

/* ── 2. keyframes, both directions ─────────────────────────────────────────── */

const rules = css.replace(/\/\*[\s\S]*?\*\//g, '');
const motionSheet = existsSync('motion-keyframes.css') ? read('motion-keyframes.css') : '';
const keyframes = new Set([...rules.matchAll(/@keyframes\s+([\w-]+)/g)].map((m) => m[1]));
for (const m of motionSheet.matchAll(/@keyframes\s+([\w-]+)/g)) keyframes.add(m[1]);
const animated = new Set();
for (const m of rules.matchAll(/(?:^|[;{\s])(?:animation|animation-name)\s*:\s*([^;}]+)/g)) {
  for (const part of m[1].split(',')) {
    for (const word of part.trim().split(/\s+/)) {
      if (/^[\w-]+$/.test(word) && !/^\d/.test(word) && !['none', 'infinite', 'linear', 'ease', 'ease-in', 'ease-out', 'ease-in-out', 'both', 'forwards', 'backwards', 'alternate', 'normal', 'reverse', 'paused', 'running'].includes(word)) {
        animated.add(word);
      }
    }
  }
}
// Names that are keyframes but only ever appear in a JS-built inline style are
// still consumers; scan the modules too.
const allText = SOURCES.map(read).join('\n') + '\n' + motionSheet;
const animatedNames = [...animated].filter((n) => keyframes.has(n) || new RegExp(`animation:\\s*${n}\\b`).test(allText));
const orphanKeyframes = [...keyframes].filter((n) => !new RegExp(`(^|[;{\\s])animation(-name)?\\s*:[^;}]*\\b${n}\\b`, 'm').test(rules) && !new RegExp(`animation(-name)?\\s*:[^;"'\`]*\\b${n}\\b`).test(allText));
if (orphanKeyframes.length) {
  problems.push(`@keyframes nothing animates - dead motion that reads as a feature:\n    ${orphanKeyframes.join(', ')}`);
}
fails.push(['every @keyframes is animated by something', orphanKeyframes, []]);

const missingKeyframes = [...animatedNames].filter((n) => !keyframes.has(n) && !new RegExp(`@keyframes\\s+${n}\\b`).test(allText));
if (missingKeyframes.length) {
  problems.push(`animation names with no @keyframes anywhere - a silently dead animation:\n    ${missingKeyframes.join(', ')}`);
}
fails.push(['every animation name has its @keyframes', missingKeyframes, []]);

/* ── 3. braces ─────────────────────────────────────────────────────────────── */

const open = (css.match(/\{/g) || []).length;
const close = (css.match(/\}/g) || []).length;
if (open !== close) {
  problems.push(`styles.css braces do not balance (${open} open, ${close} close) - everything after the unclosed rule is parsed as its declaration value`);
}
fails.push(['styles.css braces balance', open === close ? [] : ['unbalanced'], []]);

/* ── 4. no declaration sits outside a rule ───────────────────────────────────
   Braces balancing is not enough, and the failure this catches is the reason:
   a run of declarations with no selector (a token block pasted after the `}`
   that closed :root) leaves the counts even, so check 3 passes - but the
   browser, looking for a `{` to close the "selector" it is reading, takes the
   NEXT rule's block as that selector's body and discards the whole rule. In
   `d1a4f59` that rule was `* { box-sizing: border-box; }`, so the app silently
   lost the border-box reset: every `width: 100%` field then computed as
   100% + its own padding + border, and the Holiday hours card's three fields
   overlapped each other and spilled out of the card. Nothing logs a discarded
   rule, so this is the only place the mistake can be caught cheaply.
   Comments are blanked to spaces (newlines kept, so line numbers stay true),
   strings likewise so a `content: "}"` cannot shift the depth. */
const stripped = css
  .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ''))
  .replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g, '""');
const strays = [];
let depth = 0;
stripped.split('\n').forEach((line, i) => {
  const atTop = depth === 0;
  // A property line, not a selector: it ends in `;`, has no block, and starts
  // with a property name (`--token` or `prop-name`). `a:hover` ends in `,`/`{`
  // or is followed by a declaration, so it cannot match.
  if (atTop && /^\s*(?:--[a-z0-9-]+|[a-z-]+)\s*:\s*[^{}]*;\s*$/i.test(line)) strays.push(`line ${i + 1}: ${line.trim()}`);
  depth += (line.match(/\{/g) || []).length - (line.match(/\}/g) || []).length;
});
if (strays.length) {
  problems.push(`declarations outside any rule - the browser reads them as a selector and discards the next rule with them:\n    ${strays.join('\n    ')}`);
}
fails.push(['no declaration sits outside a rule', strays, []]);

/* ── 5. font fallbacks cover the phones and desktops the first face misses ──
   Space Grotesk Fallback lists Windows and Apple local faces only. Android
   ships Roboto and Linux ships DejaVu Sans; with no metric-matched face for
   those, the swap from system-ui to Space Grotesk moved the dashboard's
   hero and cards (0.061 CLS on a real phone). Pin the three fallback faces
   with their size-adjust/ascent/descent overrides and that every font stack
   uses them before system-ui. */
const fontProblems = [];
const faceBlock = (name) => {
  const at = css.indexOf(`font-family: '${name}';`);
  return at < 0 ? '' : css.slice(Math.max(0, css.lastIndexOf('@font-face', at)), css.indexOf('}', at) + 1);
};
for (const [name, local, adjust] of [
  ['Space Grotesk Fallback Roboto', "local('Roboto')", '109.7%'],
  ['Space Grotesk Fallback DejaVu', "local('DejaVu Sans')", '96.8%'],
]) {
  const block = faceBlock(name);
  if (!block.includes(local) || !block.includes(`size-adjust: ${adjust};`)
    || !/ascent-override: [\d.]+%;/.test(block) || !/descent-override: [\d.]+%;/.test(block)) {
    fontProblems.push(`${name} is missing its local face (${local}) or metric overrides`);
  }
}
const stackNeedle = "'Space Grotesk', 'Space Grotesk Fallback', 'Space Grotesk Fallback Roboto', 'Space Grotesk Fallback DejaVu', system-ui";
if (!css.includes(stackNeedle)) fontProblems.push('styles.css has no font stack that reaches both new fallback faces before system-ui');
if (/font-family:\s*'Space Grotesk', 'Space Grotesk Fallback', system-ui/.test(css)) {
  fontProblems.push("a styles.css font stack still stops at the Windows/Apple fallback and falls through to unadjusted system-ui");
}
const appMatches = read('app.js').match(/"Space Grotesk","Space Grotesk Fallback",/g) || [];
const appCovered = read('app.js').match(/"Space Grotesk","Space Grotesk Fallback","Space Grotesk Fallback Roboto","Space Grotesk Fallback DejaVu",sans-serif/g) || [];
if (appMatches.length !== appCovered.length) fontProblems.push('an app.js inline Space Grotesk stack skips the Roboto/DejaVu fallback faces');
if (fontProblems.length) problems.push(`font fallback faces:\n    ${fontProblems.join('\n    ')}`);
fails.push(['Roboto and DejaVu fallback faces cover stacks the first face misses', fontProblems, []]);

/* ── report ────────────────────────────────────────────────────────────────── */

let pass = 0;
console.log('check-css-tokens: stylesheet closure\n');
for (const [label, got, want] of fails) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (ok) pass += 1;
  else console.error(`  FAIL  ${label}`);
}
if (problems.length) {
  console.error(`\ncheck-css-tokens: ${problems.length} problem(s)\n  ${problems.join('\n  ')}\n`);
  process.exitCode = 1;
} else {
  console.log(`check-css-tokens: OK - ${pass} assertions passed (${defined.size} custom properties read and defined, ${keyframes.size} keyframes all in use, braces balanced, nothing declared outside a rule)`);
}
