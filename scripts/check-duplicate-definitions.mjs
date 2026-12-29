#!/usr/bin/env node
/**
 * Duplicate-definition guard.
 *
 * The type-duplication audit merged repeated declarations into one definition.
 * This guard keeps them merged:
 *   - CSS has no repeated keyframe name and no repeated keyframe body in
 *     styles.css; the pre-Fenris duplicate rules stay gone; component shadow
 *     and focus aliases reference the one shadow/focus token;
 *   - JS has one local date-key helper, one ISO add-days helper, one
 *     friendly-date formatter call, one cent-rounding helper, one weekday
 *     list, one route/tab list and one storage-key spelling for each key;
 *   - queued duplicates with a known frozen count (the cents mark SVG and the
 *     card padding inline style) cannot grow while they wait for a shared
 *     module.
 *
 * Run standalone: node scripts/check-duplicate-definitions.mjs
 */
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const read = (file) => readFileSync(join(root, file), 'utf8');
const files = {};
for (const name of readdirSync(root)) {
  if (name.endsWith('.css') || name.endsWith('.js') || name === 'index.html') files[name] = read(name);
}

const fails = [];
let pass = 0;
const ok = (label, condition, detail = '') => {
  if (condition) pass += 1;
  else fails.push(`${label}${detail ? ` - ${detail}` : ''}`);
};
const count = (text, needle) => text.split(needle).length - 1;

/* ---------- CSS reader: rules and keyframes, comments stripped ---------- */
function stripComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, '');
}
function parseCss(text) {
  const css = stripComments(text);
  const rules = [];
  const keyframes = [];
  let i = 0;
  let buf = '';
  const stack = [];
  while (i < css.length) {
    const c = css[i];
    if (c === '{') {
      const prelude = buf.replace(/\s+/g, ' ').trim();
      buf = '';
      if (prelude.startsWith('@keyframes')) {
        let depth = 1;
        let j = i + 1;
        while (j < css.length && depth) {
          if (css[j] === '{') depth += 1;
          else if (css[j] === '}') depth -= 1;
          j += 1;
        }
        keyframes.push({
          name: prelude.replace(/^@keyframes\s+/, '').trim(),
          body: css.slice(i + 1, j - 1).replace(/\s+/g, ' ').trim(),
        });
        i = j;
        continue;
      }
      if (prelude.startsWith('@')) {
        stack.push(prelude);
        i += 1;
        continue;
      }
      const end = css.indexOf('}', i + 1);
      if (end < 0) break;
      rules.push({ selector: prelude, body: css.slice(i + 1, end).replace(/\s+/g, ' ').trim() });
      i = end + 1;
      continue;
    }
    if (c === '}') {
      stack.pop();
      buf = '';
      i += 1;
      continue;
    }
    if (c === ';' && stack.length === 0) {
      buf = '';
      i += 1;
      continue;
    }
    buf += c;
    i += 1;
  }
  return { rules, keyframes, css };
}

const styles = parseCss(files['styles.css']);
const allCssFiles = readdirSync(root).filter((f) => f.endsWith('.css') && f !== '404.css');
const keyframeNames = new Map();
for (const file of allCssFiles) {
  const parsed = parseCss(files[file]);
  for (const k of parsed.keyframes) {
    const key = k.name;
    if (!keyframeNames.has(key)) keyframeNames.set(key, []);
    keyframeNames.get(key).push(file);
  }
}
const duplicateKeyframeNames = [...keyframeNames.entries()].filter(([, where]) => where.length > 1);
ok('no @keyframes name is defined twice', duplicateKeyframeNames.length === 0,
  duplicateKeyframeNames.map(([name, where]) => `${name}: ${where.join(', ')}`).join('; '));

const kfBodies = new Map();
for (const k of styles.keyframes) {
  if (!kfBodies.has(k.body)) kfBodies.set(k.body, []);
  kfBodies.get(k.body).push(k.name);
}
const duplicateKeyframeBodies = [...kfBodies.entries()].filter(([, names]) => names.length > 1);
ok('no two keyframes in styles.css have the same body', duplicateKeyframeBodies.length === 0,
  duplicateKeyframeBodies.map(([, names]) => names.join(' = ')).join('; '));

const duplicateRuleMap = new Map();
for (const r of styles.rules) {
  if (!(r.body.includes(';') || (r.body.match(/:/g) || []).length >= 2)) continue;
  const key = `${r.selector}\n${r.body}`;
  if (!duplicateRuleMap.has(key)) duplicateRuleMap.set(key, { ...r, copies: 0 });
  duplicateRuleMap.get(key).copies += 1;
}
const duplicateRules = [...duplicateRuleMap.values()].filter((r) => r.copies > 1);
const allowedDuplicateSelectors = new Set(['.page-main', '.app-header .nav']);
ok('no new exact duplicate CSS rule block in styles.css',
  duplicateRules.every((r) => allowedDuplicateSelectors.has(r.selector)) && duplicateRules.length <= 2,
  duplicateRules.map((r) => `${r.selector} ×${r.copies}`).join('; '));

const css = styles.css;
for (const [selector, expected] of [
  ['.dash-summary-budget', 1], ['.dash-summary-note', 1], ['.dash-cf-legend-item', 1],
  ['.dash-cf-avg[hidden]', 1], ['.dash-cf-avg-item', 1], ['.dash-cf-avg-val', 1],
]) {
  const re = new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{`, 'g');
  ok(`${selector} appears once at the start of a line`, (css.match(re) || []).length === expected);
}
ok('duplicate .dash-pace-body base rule stays removed',
  count(css, '.dash-pace-body { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--space-5); }') === 1);
ok('removed .dash-hero-glow and .dash-hero-dots rules stay removed',
  !css.includes('.dash-hero-glow') && !css.includes('.dash-hero-dots'));
ok('duplicate [data-rubber-segment] accent rule stays removed',
  (css.match(/\[data-rubber-segment\]\s*\{\s*--rs-thumb:\s*var\(--accent\);\s*\}/g) || []).length === 1);
ok('no chartFade or menuBackdropIn duplicate keyframes return',
  !/@keyframes\s+(chartFade|menuBackdropIn)\b/.test(css));
ok('chart-fade has no auto entrance animation and menu backdrop reuses fadeIn',
  !/\.chart-fade\s*\{[^}]*animation/.test(css)
  && /\.menu-backdrop::before\s*\{[^}]*animation:\s*fadeIn\b/.test(css));
ok('component shadow and focus aliases point at the one token',
  /--comp-focus-ring-dark:\s*var\(--comp-focus-ring\);/.test(css)
  && /--comp-shadow-md:\s*var\(--shadow-md\);/.test(css)
  && /--comp-shadow-lg:\s*var\(--shadow-lg\);/.test(css));

const mq480 = [...css.matchAll(/@media\s*\(max-width:\s*480px\)\s*\{([\s\S]*?)\n\}/g)].map((m) => m[1]);
ok('the 480px media block does not repeat Tesco stats rules',
  mq480.length > 0 && mq480.every((block) => !/\.tesco-(?:stats-grid|stat-value)\b/.test(block)));

/* ---------- JS: one definition per helper, shape, route and key ---------- */
ok('storage exports PROFILE_KEYS and app reads the alert/notif keys from it',
  /export const PROFILE_KEYS = Object\.freeze\(\{/.test(files['storage.js'])
  && /STATE_KEY, PROFILE_KEYS,/.test(files['app.js'])
  && /const NOTIF_KEY = \(\) => PROFILE_KEYS\.notifs;/.test(files['app.js'])
  && /const ALERT_DISMISS_KEY = \(\) => PROFILE_KEYS\.alerts;/.test(files['app.js']));

ok('each device storage key literal has one definition',
  count(files['storage.js'], "'cents:notifs'") === 1
  && count(files['app.js'], "'cents:notifs'") === 0
  && count(files['storage.js'], "'cents-dismissed-alerts'") === 1
  && count(files['app.js'], "'cents-dismissed-alerts'") === 0
  && count(files['app.js'], "'cents-last-error'") === 1
  && count(files['app.js'], "'cents-pending-setup'") === 1);

ok('app localDateKey delegates to the one isoLocal helper',
  /function localDateKey\(date = new Date\(\)\) \{\s*return isoLocal\(date\);\s*\}/.test(files['app.js'])
  && !/String\(date\.getMonth\(\) \+ 1\)\.padStart\(2, '0'\)/.test(files['app.js']));

ok('History uses the app offsetDateKey instead of a second date shifter',
  /offsetDateKey, openEdit/.test(files['screen-history.js'])
  && !/function shiftDateKey\(/.test(files['screen-history.js'])
  && /offsetDateKey\(entry\.date, daysDiff\)/.test(files['screen-history.js']));

ok('tesco-pay and tesco.js share one ISO add-days helper',
  /export function isoPlusDays\(iso, days\)/.test(files['tesco-pay.js'])
  && !/function isoAddDays\(/.test(files['tesco-pay.js'])
  && !/function isoAddDays\(/.test(files['tesco.js'])
  && /isoPlusDays as isoAddDays/.test(files['tesco.js'])
  && /isoPlusDays\(payDate, -PAY_LAG_DAYS\)/.test(files['tesco-pay.js']));

for (const file of ['bank-import.js', 'dashboard-data.js', 'receipt-ocr.js']) {
  ok(`${file} uses roundMoney instead of a local round2`,
    /import \{ roundMoney \} from '\.\/money\.js';/.test(files[file])
    && !/const round2\b/.test(files[file])
    && !/Math\.round\([^)]*\*\s*100\)\s*\/\s*100/.test(files[file]));
}
ok('storage uses roundMoney instead of inline cent rounding',
  !/Math\.round\([^)]*\*\s*100\)\s*\/\s*100/.test(files['storage.js']));

ok('screen-dashboard uses friendlyDate for the net-worth sparkline labels',
  /label: friendlyDate\(p\.date\)/.test(files['screen-dashboard.js'])
  && !/toLocaleDateString\('en-GB', \{ day: 'numeric', month: 'short' \}\)/.test(files['screen-dashboard.js']));

const weekdayLiteral = "['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']";
ok('tesco.js defines the weekday name list once',
  count(files['tesco.js'], weekdayLiteral) === 1
  && /const REPEAT_DAYS = \['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'\];/.test(files['tesco.js'])
  && /const dayButtons = REPEAT_DAYS\.map\(\(label, day\) =>/.test(files['tesco.js'])
  && /return REPEAT_DAYS\[isoToUtcMidnight\(dateStr\)\.getUTCDay\(\)\];/.test(files['tesco.js']));

ok('app keeps one ROUTE_ICON map and derives the tab list from seed TABS',
  count(files['app.js'], "{ dashboard: 'home'") === 1
  && /const ROUTE_ICON = \{ dashboard: 'home'/.test(files['app.js'])
  && /const tabItems = TABS\.map\(/.test(files['app.js'])
  && !/\{ id: 'dashboard', label: 'Home' \}/.test(files['app.js'])
  && !/\['add', 'history', 'balances', 'insights', 'tesco'\]\.includes\(route\)/.test(files['app.js']));

ok('History derives its type pills from the ENTRY_TYPES filter list',
  /const TYPE_PILLS = TYPE_FILTERS\.map\(value => \[value, TYPE_LABELS\[value\]\]\);/.test(files['screen-history.js'])
  && !/\[\['all', 'All'\]/.test(files['screen-history.js']));

/* Leftover type-audit items stay merged. */
const markPath = 'M17 6.5A7 7 0 1 0 17 17.5';
ok('the cents mark SVG lives once in icons.js and is imported by both callers',
  count(files['icons.js'], markPath) === 1
  && count(files['app.js'], markPath) === 0
  && count(files['screen-dashboard.js'], markPath) === 0
  && /import \{ CENTS_MARK_SVG \} from '\.\/icons\.js';/.test(files['app.js'])
  && /import \{ CENTS_MARK_SVG \} from '\.\/icons\.js';/.test(files['screen-dashboard.js'])
  && !/^import .*from '\.\/(app|screen-dashboard)\.js';/m.test(files['icons.js']));

const cardPad = 'padding:clamp(var(--space-5), 3vw, 28px) clamp(18px, 3vw, var(--space-6))';
ok('the card padding inline style lives once in ui-styles.js and all eight call sites use CARD_PADDING',
  count(files['ui-styles.js'], cardPad) === 1
  && count(files['app.js'], cardPad) === 0
  && count(files['screen-dashboard.js'], cardPad) === 0
  && count(files['app.js'], 'style: CARD_PADDING') === 2
  && count(files['screen-dashboard.js'], 'style: CARD_PADDING') === 6);

const sharedStyles = {
  ROW_10: 'display:flex;align-items:center;gap:10px;',
  ROW_10_GROW: 'display:flex;align-items:center;gap:10px;min-width:0;flex:1;',
  ROW_10_FIXED: 'display:flex;align-items:center;gap:10px;flex-shrink:0;',
  COL_10: 'display:flex;flex-direction:column;gap:10px;',
  COL_10_MB: 'display:flex;flex-direction:column;gap:10px;margin-bottom:var(--space-3);',
  ROW_10_BETWEEN: 'display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 0;font-size:var(--text-sm);',
  WRAP_2: 'display:flex;align-items:center;gap:var(--space-2);flex-wrap:wrap;',
  WRAP_ROW_BALANCE: 'display:flex;align-items:center;justify-content:space-between;gap:6px var(--space-3);flex-wrap:wrap;min-width:0;',
  WRAP_CONTROLS_BALANCE: 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;justify-content:flex-end;min-width:0;',
  WRAP_END: 'display:flex;gap:var(--space-2);justify-content:flex-end;margin-top:var(--space-4);flex-wrap:wrap;',
  WRAP_END_TIGHT: 'gap:var(--space-2);flex-wrap:wrap;justify-content:flex-end;',
  WRAP_FILTER_ROW: 'display:flex;flex-wrap:wrap;gap:var(--space-2);padding:0;margin-bottom:14px;',
};
const otherJs = Object.keys(files).filter(name => name.endsWith('.js') && name !== 'ui-styles.js');
ok('the shared 10px and flex-wrap style strings live once in ui-styles.js',
  Object.entries(sharedStyles).every(([name, literal]) =>
    count(files['ui-styles.js'], `export const ${name} = '${literal}';`) === 1
    && otherJs.every(file => count(files[file], `'${literal}'`) === 0))
  && /export function alertCardStyle\(/.test(files['ui-styles.js'])
  && count(files['screen-dashboard.js'], 'alertCardStyle(isNarrow()') === 3
  && !files['screen-dashboard.js'].includes('padding:${isNarrow() ? \'14px 16px\' : \'16px\'};margin-bottom:var(--space-6);display:flex;align-items:center;gap:var(--space-3);flex-wrap:wrap;'));

ok('client coin keys come from storage COINS and the legacy server keys are unchanged',
  /export const COINS = Object\.freeze\(\[/.test(files['storage.js'])
  && /const CLIENT_COIN_KEYS = new Set\(COINS\.map\(c => String\(c\.val\)\)\);/.test(files['storage.js'])
  && /downloadText, cents, COINS \} from '\.\/storage\.js';/.test(files['app.js'])
  && !/^const COINS = \[/m.test(files['app.js'])
  && !/new Set\(\['5', '2', '1', '0\.5', '0\.2', '0\.1', '0\.05'\]\)/.test(files['storage.js'])
  && /const VALID_COIN_KEYS = new Set\(\['50', '20', '10', '5', '2', '1', '0\.5', '0\.2', '0\.1', '0\.05'\]\);/.test(read('netlify/functions/sync.mjs')));

ok('inline-table and transaction-list share one kit DOM helper',
  count(files['kit-dom.js'], 'function el(tag, cls, text)') === 1
  && /global\.CentsKitDOM = \{ el: el \};/.test(files['kit-dom.js'])
  && count(files['inline-table.js'], 'function el(tag, cls, text)') === 0
  && count(files['transaction-list.js'], 'function el(tag, cls, text)') === 0
  && /var el = global\.CentsKitDOM\.el;/.test(files['inline-table.js'])
  && /var el = global\.CentsKitDOM\.el;/.test(files['transaction-list.js'])
  && files['index.html'].indexOf("'kit-dom.js'") > 0
  && files['index.html'].indexOf("'kit-dom.js'") < files['index.html'].indexOf("'inline-table.js'")
  && files['index.html'].indexOf("'kit-dom.js'") < files['index.html'].indexOf("'transaction-list.js'"));

ok('the boot-failure card has one markup builder in index.html',
  count(files['index.html'], "'<div class=\"bf-card\">'") === 1
  && /function paintBootCard\(panel, headline, blurb, steps\)/.test(files['index.html'])
  && count(files['index.html'], 'paintBootCard(') === 3);

if (fails.length) {
  console.error(`\ncheck-duplicate-definitions: ${fails.length} failed, ${pass} passed\n`);
  for (const f of fails) console.error(`  ✗ ${f}`);
  process.exit(1);
}
console.log(`check-duplicate-definitions: OK - ${pass} assertions passed (${duplicateRules.length} frozen exact duplicate rule block(s), ${styles.keyframes.length} styles.css keyframes with no duplicate name or body, 2 queued duplicate groups frozen)`);
