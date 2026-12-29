#!/usr/bin/env node
/**
 * UI quality guard for the anti-slop pass.
 *
 * Pins the rules a later edit could quietly undo:
 *   - text/background token pairs still clear WCAG AA (4.5:1 body text);
 *   - selected controls use the one emerald accent, not ink;
 *   - notice details use the secondary text shade, not muted;
 *   - coarse-pointer controls keep the 44 px minimum (including the history
 *     checkbox label, rubber-ring pills and the heatmap);
 *   - disabled, empty, loading skeleton and error states stay present;
 *   - no new raw colour value enters root CSS or inline JS style values.
 *
 * Colour baseline: existing shadows, overlays, glass washes, keyframe flashes
 * and one receipt-scan canvas white are frozen below. They may go away but no
 * new raw colour value may appear. Custom-property definitions, var() fallbacks,
 * 404.css, vendor CSS and sw.js are outside this check (documented in DESIGN.md).
 */
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = (f) => readFileSync(new URL(f, new URL('file://' + root)), 'utf8');
const styles = read('styles.css');
const app = read('app.js');
const history = read('screen-history.js');
const insights = read('insights.js');
const dashboard = read('screen-dashboard.js');

const failures = [];
const fail = (msg) => failures.push(msg);
let assertions = 0;
const check = (ok, msg) => { assertions++; if (!ok) fail(msg); };

// ---- colour helpers -------------------------------------------------------
const hex = (h) => {
  h = h.replace('#', '');
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), 1];
};
const parseColor = (s) => {
  const str = String(s).trim();
  if (str.startsWith('#')) return hex(str);
  let m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\s*\)$/i.exec(str);
  if (m) return [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : +m[4]];
  return null;
};
const lum = ([r, g, b]) => {
  const lin = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
};
const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
const blend = (fg, bg) => fg.slice(0, 3).map((c, i) => fg[3] * c + (1 - fg[3]) * bg[i]);
const token = (name) => {
  const m = new RegExp(`${name.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&')}\\s*:\\s*([^;]+);`).exec(styles);
  return m ? m[1].trim() : null;
};

// 1. Token contrast pairs on their real surfaces.
const pairs = [
  ['--ink', '--bg', 4.5], ['--ink', '--card', 4.5],
  ['--ink-secondary', '--bg', 4.5], ['--ink-secondary', '--card', 4.5],
  ['--muted', '--bg', 4.5], ['--muted', '--card', 4.5],
  ['--on-accent', '--accent', 4.5],
  ['--on-dark', '--dash-dark', 4.5], ['--negative', '--card', 4.5], ['--dash-warm', '--card', 4.5],
];
for (const [fgName, bgName, need] of pairs) {
  const fg = parseColor(token(fgName));
  const bg = parseColor(token(bgName));
  check(fg && bg, `${fgName} or ${bgName} is missing from styles.css tokens.`);
  if (fg && bg) {
    const r = ratio(fg[3] < 1 ? blend(fg, bg) : fg, bg);
    check(r + 0.01 >= need, `${fgName} on ${bgName} is ${r.toFixed(2)}:1, below ${need}:1.`);
  }
}
for (const [name, bgName, need] of [['--on-dark-secondary', '--dash-dark', 4.5], ['--on-dark-muted', '--dash-dark', 4.5]]) {
  const fg = parseColor(token(name));
  const bg = parseColor(token(bgName));
  check(fg && bg, `${name} or ${bgName} is missing from styles.css tokens.`);
  if (fg && bg) {
    const r = ratio(blend(fg, bg), bg);
    check(r + 0.01 >= need, `${name} on ${bgName} is ${r.toFixed(2)}:1, below ${need}:1.`);
  }
}
check(!!token('--ink') && !!token('--ink-secondary') && !!token('--muted'),
  'the three-shade neutral text scale (--ink, --ink-secondary, --muted) must stay defined.');

// 2. Notice details use the secondary shade, never muted.
const noticeRule = /\.dash-notice-detail\s*\{([^}]*)\}/.exec(styles);
check(noticeRule && /color:\s*var\(--ink-secondary\)/.test(noticeRule[1]),
  '.dash-notice-detail must use var(--ink-secondary) for the 4.5:1 notice detail text.');
check((dashboard.match(/class:\s*'dash-notice-detail'/g) || []).length >= 2,
  'both notice details in screen-dashboard.js must use .dash-notice-detail.');

// 3. Current selection uses the one accent colour, never ink.
const activeBlocks = [];
for (const m of styles.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
  const sel = m[1].trim();
  const body = m[2];
  if (/(?:is-active|is-selected|\[data-active="true"\]|\[aria-checked="true"\]|\[data-on="true"\])/.test(sel)
      && /background(?:-color)?\s*:\s*var\(--ink\)/.test(body)) {
    activeBlocks.push(sel.replace(/\s+/g, ' ').slice(0, 90));
  }
}
check(activeBlocks.length === 0, `selection rules still paint ink instead of the accent: ${activeBlocks.join(' | ')}`);
check(/\.pill-cat\[data-active="true"\]\s*\{[^}]*background:\s*var\(--accent\)/.test(styles),
  '.pill-cat[data-active="true"] must use var(--accent).');
check(/\.dash-pill-tab\.is-active[^{]*\{[^}]*background:\s*var\(--accent\)/.test(styles),
  '.dash-pill-tab.is-active must use var(--accent).');
check(/\.dash-side-link\.is-active[^{]*\{[^}]*background:\s*var\(--accent\)/.test(styles),
  '.dash-side-link.is-active must use var(--accent).');
check(/\.dash-segmented-thumb\s*\{[^}]*background:\s*var\(--accent\)/.test(styles),
  '.dash-segmented-thumb must use var(--accent).');
check(/\[data-rubber-segment\]\s*\{\s*--rs-thumb:\s*var\(--accent\);\s*\}/.test(styles),
  '[data-rubber-segment] must set --rs-thumb to var(--accent).');

// 4. Coarse-pointer hit targets and focus/heading contracts.
check(/--tap-min:\s*44px;/.test(styles), '--tap-min must stay 44px.');
check(/@media\s*\(pointer:\s*coarse\)\s*\{[\s\S]*?\.logo-wordmark[\s\S]*?\.im-trigger\.rec-menu-btn[\s\S]*?\.heat-grid[\s\S]*?\.heat-cell[\s\S]*?\}/.test(styles),
  'the coarse-pointer block must cover header controls, the menu trigger, heatmap grid and heat cells.');
check(/\.history-check-hit\s*\{[^}]*min-width:\s*var\(--tap-min\)[^}]*min-height:\s*var\(--tap-min\)/.test(styles),
  '.history-check-hit must give row checkboxes a 44 px label target.');
check((history.match(/class:\s*'history-check-hit'[\s\S]{0,180}?type:\s*'checkbox'/g) || []).length >= 2,
  'history select-all and row checkboxes must both be wrapped in label.history-check-hit.');
check(/\.jelly-radio\s+\.pill-cat\s*\{[^}]*min-height:\s*calc\(var\(--tap-min\)\s*\*\s*1\.05\)/.test(styles),
  'jelly-radio scaling must be compensated so pill-cat targets stay >= 44 px.');
check(/const minHit = 46;/.test(insights) && /chartW - minHit/.test(insights),
  'account-balance chart month hit rects must keep a 46-unit minimum width.');
check(/class: 'mom-scroll'/.test(insights) && /\.mom-scroll\s*\{[^}]*overflow-x:\s*auto/.test(styles)
  && /@media\s*\(pointer:\s*coarse\)\s*\{\s*\.mom-scroll svg\s*\{\s*min-width:\s*560px;\s*\}\s*\}/.test(styles),
  'the monthly bar chart must scroll horizontally on coarse pointers so its 12 month buttons are >= 44 px wide.');
check((styles.match(/:focus-visible/g) || []).length >= 10,
  'visible :focus-visible rules must stay in place across controls.');

// 5. States: disabled, loading skeleton, empty and error.
check(/button:disabled[\s\S]{0,240}?cursor:\s*not-allowed/.test(styles),
  'a shared :disabled state (dimmed, not-allowed) must exist for controls.');
check(/input:disabled,\s*select:disabled,\s*textarea:disabled\s*\{/.test(styles),
  'disabled input/select/textarea styling must exist.');
check(/\.dash-skeleton\s*\{/.test(styles) && /'dash-skeleton'/.test(app),
  'the loading skeleton .dash-skeleton must stay defined and used.');
check(/function emptyState\(/.test(app) && /function emptyStateCard\(/.test(app),
  'empty state components must stay present.');
check(/This screen could not be drawn\./.test(app),
  'the error boundary copy must stay present.');

// 6. Raw colour guard with a frozen baseline.
const CSS_COLOR_BASELINE = {
  'analytics-chart.css|rgba(0,0,0,.45)': 1, 'analytics-chart.css|rgba(0,0,0,.08)': 1,
  'filter-disclosure.css|rgba(0,0,0,0.04)': 1, 'filter-disclosure.css|rgba(0,0,0,0.08)': 1,
  'filter-disclosure.css|rgba(0,0,0,0.16)': 1, 'filter-disclosure.css|rgba(0,0,0,0.05)': 1,
  'filter-disclosure.css|rgba(0,0,0,0.1)': 1,
  'glide-select.css|rgba(0,0,0,0.22)': 1, 'glide-select.css|rgba(0,0,0,0.12)': 1,
  'inline-table.css|rgba(0,0,0,0.28)': 1, 'inline-table.css|rgba(0,0,0,0.3)': 1,
  'slide-commit.css|rgba(16,14,11,0.44)': 1, 'slide-commit.css|rgba(10,8,6,0.5)': 1,
  'slide-commit.css|rgba(255,255,255,0.6)': 1, 'slide-commit.css|rgba(12,9,6,0.28)': 1,
  'slide-commit.css|rgba(255,255,255,0.35)': 2,
  'styles.css|#ddd': 3, 'styles.css|#bbb': 1, 'styles.css|#333': 1, 'styles.css|#555': 1,
  'styles.css|rgba(16,16,12,0.05)': 2, 'styles.css|rgba(22,23,18,0.32)': 1,
  'styles.css|rgba(255,255,255,0.72)': 1, 'styles.css|rgba(255,255,255,0.62)': 1,
  'styles.css|rgba(255,255,255,0.10)': 1, 'styles.css|rgba(255,255,255,0.18)': 2,
  'styles.css|rgba(16,16,12,0.045)': 1, 'styles.css|rgba(16,16,12,0.18)': 1,
  'styles.css|rgba(255,255,255,0.55)': 1, 'styles.css|rgba(16,18,16,0.5)': 1,
  'styles.css|rgba(255,255,255,0.15)': 1, 'styles.css|rgba(255,255,255,0.08)': 1,
  'styles.css|rgba(255,255,255,0.16)': 1, 'styles.css|rgba(16,18,16,0.02)': 1,
  'styles.css|rgba(21,128,61,0.2)': 1, 'styles.css|rgba(21,128,61,0.08)': 1,
  'styles.css|rgba(16,18,16,0.45)': 1, 'styles.css|rgba(22,23,18,0.16)': 1,
  'swipe-row.css|rgba(12,10,8,0.35)': 1, 'swipe-row.css|rgba(255,255,255,0.55)': 1,
  'timeline-calendar.css|rgba(0,0,0,.38)': 1, 'timeline-calendar.css|rgba(0,0,0,.08)': 1,
};
const JS_COLOR_BASELINE = { 'receipt-ocr.js|#ffffff': 1 };
const COLOR_RE = /#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)|hsla?\([^)]*\)/g;
const stripVar = (text) => {
  let s = '', j = 0;
  while (j < text.length) {
    if (text.startsWith('var(', j)) {
      let depth = 0, k = j;
      for (; k < text.length; k++) {
        if (text[k] === '(') depth++;
        else if (text[k] === ')') { depth--; if (depth === 0) { k++; break; } }
      }
      j = k; s += ' ';
    } else s += text[j++];
  }
  return s;
};
const cssCounts = {};
for (const f of readdirSync(root).filter((f) => f.endsWith('.css') && f !== '404.css').sort()) {
  let src = readFileSync(new URL(f, new URL('file://' + root)), 'utf8');
  src = src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
  for (const line of src.split('\n')) {
    if (/^\s*--[\w-]+\s*:/.test(line)) continue; // token definition
    const m = stripVar(line).match(COLOR_RE);
    if (m) for (const c of m) {
      const k = `${f}|${c.replace(/\s+/g, '').toLowerCase()}`;
      cssCounts[k] = (cssCounts[k] || 0) + 1;
    }
  }
}
const jsCounts = {};
for (const f of readdirSync(root).filter((f) => f.endsWith('.js') && f !== 'sw.js').sort()) {
  let src = readFileSync(new URL(f, new URL('file://' + root)), 'utf8');
  src = src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/(^|\s)\/\/.*$/gm, '$1');
  for (const line of src.split('\n')) {
    if (!/(?:color|background|border|boxShadow|box-shadow|fillStyle|strokeStyle|outline|fill\s*:|stroke\s*:)/i.test(line)) continue;
    const m = stripVar(line).match(COLOR_RE);
    if (m) for (const c of m) {
      if (c.includes('${') || c === '#add') continue; // dynamic rgb() or route anchor
      const k = `${f}|${c.toLowerCase()}`;
      jsCounts[k] = (jsCounts[k] || 0) + 1;
    }
  }
}
const compareBaseline = (label, counts, baseline) => {
  const over = [];
  for (const [k, n] of Object.entries(counts)) {
    if (n > (baseline[k] || 0)) over.push(`${k} (${n}, baseline ${baseline[k] || 0})`);
  }
  check(over.length === 0, `${label} raw colour value(s) over the frozen baseline: ${over.slice(0, 8).join(', ')}`);
};
compareBaseline('CSS', cssCounts, CSS_COLOR_BASELINE);
compareBaseline('JS', jsCounts, JS_COLOR_BASELINE);

// No raw colour in a regular styles.css declaration may match a root token hex.
const rootHexes = new Set([...styles.matchAll(/--[\w-]+\s*:\s*(#[0-9a-fA-F]{3,8})\s*;/g)].map((m) => m[1].toLowerCase()));
const matchingToken = [];
for (const line of styles.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).split('\n')) {
  if (/^\s*--[\w-]+\s*:/.test(line)) continue;
  for (const m of stripVar(line).matchAll(/#[0-9a-fA-F]{3,8}\b/g)) {
    if (rootHexes.has(m[0].toLowerCase())) matchingToken.push(m[0]);
  }
}
check(matchingToken.length === 0,
  `styles.css has raw colour(s) equal to a token (${[...new Set(matchingToken)].join(', ')}); use var(--token).`);

if (failures.length) {
  console.error(`test-ui-quality: ${failures.length} failure(s)\n`);
  for (const f of failures) console.error(`  ✗ ${f}`);
  process.exit(1);
}
console.log(`test-ui-quality: OK - ${assertions} assertions passed `
  + `(contrast pairs, accent selection, notice detail shade, ${Object.keys(cssCounts).length} frozen CSS + ${Object.keys(jsCounts).length} frozen JS raw colour baseline keys, `
  + `44px coarse targets, disabled/loading/empty/error states)`);
