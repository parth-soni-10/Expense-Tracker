#!/usr/bin/env node
/**
 * Design-token guard.
 *
 * Covers: every root *.css except 404.css (standalone page without
 * styles.css tokens), and inline CSS declarations in every root *.js except
 * sw.js. Properties checked: margin*, padding* (including logical sides),
 * gap, row-gap, column-gap, border-radius (including corner-specific forms),
 * font-size.
 *
 * It fails when:
 *  - a raw positive px value for those properties equals an existing token
 *    value (use var(--...)); or
 *  - a raw off-scale px value/expression is new, or exceeds its frozen count
 *    in BASELINE below.
 *
 * Not covered: colours, shadows, width/height sizes, font shorthand, motion,
 * breakpoints, custom-property definitions, var() fallbacks, dynamic JS
 * template values containing ${...}, 404.css, vendor CSS and HTML fixtures.
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

const TOKEN_MAPS = {
  spacing: { '4px': '--space-1', '8px': '--space-2', '12px': '--space-3', '16px': '--space-4', '20px': '--space-5', '24px': '--space-6', '32px': '--space-7' },
  radius: { '6px': '--radius', '8px': '--radius-card', '10px': '--radius-lg', '12px': '--radius-xl', '999px': '--radius-pill' },
  font: { '12px': '--text-xs', '13px': '--text-sm', '14px': '--text-md', '15px': '--text-base', '18px': '--text-lg', '22px': '--text-xl', '28px': '--text-2xl', '32px': '--text-3xl' },
};

// Frozen off-scale raw values left after the token pass. Counts may go down
// (when a value is replaced by a token) but never up, and no new key is allowed.
const BASELINE = {
  spacing: {
    '-23px': 1, '-22px': 1, '-8px': 1, '-4px': 4, '-2px': 2, '-1px': 13,
    '1px': 14, '2px': 59, '3px': 19, '5px': 42, '6px': 118, '7px': 17,
    '9px': 15, '10px': 171, '11px': 11, '13px': 4, '14px': 79, '15px': 9,
    '18px': 63, '22px': 19, '26px': 2, '28px': 21, '30px': 4, '34px': 1,
    '36px': 2, '40px': 8, '44px': 1, '48px': 1, '52px': 2, '56px': 1,
    '60px': 1, '62px': 1, '64px': 6, '80px': 1, '96px': 2, '100px': 1,
  },
  radius: {
    '1px': 2, '2px': 9, '3px': 5, '4px': 1, '5px': 1, '7px': 3, '9px': 5,
    '11px': 1, '13px': 1, '14px': 1, '16px': 5, '18px': 3, '20px': 1,
    '22px': 2, '26px': 2, '99px': 15,
  },
  font: {
    '12.5px': 6, '13.5px': 5, '14.5px': 1, '16px': 22, '17px': 7, '19px': 2,
    '20px': 7, '21px': 1, '24px': 12, '26px': 10, '30px': 3, '38px': 1,
    'expr:.6em': 1, 'expr:1.12em': 1, 'expr:calc(var(--gs-font) - 1px)': 2,
    'expr:clamp(12px, 10.5cqi, 14px)': 1,
    'expr:clamp(16px, 14.5cqi, 19px)': 1,
    'expr:clamp(24px, 2.4vw, 30px)': 1,
    'expr:clamp(24px, 3vw, 32px)': 1,
    'expr:clamp(26px, 2.6vw, 34px)': 1,
    'expr:clamp(28px, 3vw, 36px)': 1,
    'expr:clamp(28px, 5vw, 36px)': 1,
    'expr:clamp(34px, 4.2vw, 52px)': 1,
  },
};

const SPACING_RE = /^(?:margin|padding)(?:-(?:top|right|bottom|left|inline|block|start|end))*$|^gap$|^row-gap$|^column-gap$/;
const RADIUS_RE = /^border(?:-(?:top|bottom)-(?:left|right))?-radius$/;
const kindOf = (prop) => (SPACING_RE.test(prop) ? 'spacing' : RADIUS_RE.test(prop) ? 'radius' : prop === 'font-size' ? 'font' : null);

function maskCss(src) {
  const chars = src.split('');
  let i = 0;
  while (i < src.length) {
    if (src[i] === '/' && src[i + 1] === '*') {
      const endIdx = src.indexOf('*/', i + 2);
      const end = endIdx < 0 ? src.length : endIdx + 2;
      for (let j = i; j < end; j++) if (chars[j] !== '\n') chars[j] = ' ';
      i = end;
      continue;
    }
    if (src[i] === "'" || src[i] === '"') {
      const quote = src[i];
      let j = i + 1;
      for (; j < src.length; j++) {
        if (src[j] === '\\') { j++; continue; }
        if (src[j] === quote) { j++; break; }
        if (src[j] !== '\n') chars[j] = ' ';
      }
      i = j;
      continue;
    }
    i++;
  }
  return chars.join('');
}

function lineAt(text, index) {
  return text.slice(0, index).split('\n').length;
}

function cssDeclarations(src) {
  const masked = maskCss(src);
  const out = [];
  for (const m of masked.matchAll(/([-\w]+)\s*:\s*([^;{}]+?)(?=\s*[;}])/g)) {
    const prop = m[1];
    if (prop.startsWith('--') || !kindOf(prop)) continue;
    out.push({ prop, val: m[2].replace(/\s+/g, ' ').trim(), line: lineAt(masked, m.index) });
  }
  return out;
}

const JS_DECL_RE = /(?<![-\w])((?:margin|padding)(?:-(?:top|right|bottom|left|inline|block|start|end))*|gap|row-gap|column-gap|border(?:-(?:top|bottom)-(?:left|right))?-radius|font-size)\s*:\s*([^;'"`<>{}\n]+)/g;
function jsDeclarations(src) {
  const out = [];
  for (const m of src.matchAll(JS_DECL_RE)) {
    if (!kindOf(m[1])) continue;
    out.push({ prop: m[1], val: m[2].replace(/\s+/g, ' ').trim(), line: lineAt(src, m.index) });
  }
  return out;
}

const cssFiles = readdirSync(root).filter((f) => f.endsWith('.css') && f !== '404.css').sort();
const jsFiles = readdirSync(root).filter((f) => f.endsWith('.js') && f !== 'sw.js').sort();

const declarations = [];
for (const file of cssFiles) {
  const src = readFileSync(new URL(file, new URL('file://' + root)), 'utf8');
  for (const d of cssDeclarations(src)) declarations.push({ ...d, file });
}
for (const file of jsFiles) {
  const src = readFileSync(new URL(file, new URL('file://' + root)), 'utf8');
  for (const d of jsDeclarations(src)) declarations.push({ ...d, file });
}

const failures = [];

// 1. The guard's token maps must match the real token definitions in styles.css.
const styles = readFileSync(new URL('styles.css', new URL('file://' + root)), 'utf8');
const baseTokens = {};
for (const kind of Object.keys(TOKEN_MAPS)) {
  for (const token of Object.values(TOKEN_MAPS[kind])) {
    const re = new RegExp(`${token.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&')}\\s*:\\s*([^;]+);`);
    const m = re.exec(styles);
    if (!m) failures.push(`${token} is missing from styles.css; the guard token map is out of date.`);
    else baseTokens[token] = m[1].trim();
  }
}
const mapChecks = [];
for (const [kind, map] of Object.entries(TOKEN_MAPS)) {
  for (const [px, token] of Object.entries(map)) {
    mapChecks.push([kind, px, token, baseTokens[token] === px]);
    if (baseTokens[token] !== undefined && baseTokens[token] !== px) {
      failures.push(`${token} in styles.css is ${baseTokens[token]}, but the guard map expects ${px}.`);
    }
  }
}

// 2. Scan raw declarations against tokens and the frozen baseline.
const counts = { spacing: {}, radius: {}, font: {} };
const tokenizedLeft = [];
const overBaseline = [];

for (const d of declarations) {
  const kind = kindOf(d.prop);
  const val = d.val;
  if (val.includes('$')) continue; // dynamic JS template value: not statically measurable

  if (kind === 'font') {
    if (/^var\(--[a-z0-9-]+\)(?:\s*!important)?$/.test(val)) continue;
    const simple = /^(-?\d+(?:\.\d+)?px)(?:\s*!important)?$/.exec(val);
    let key;
    if (simple) {
      const px = simple[1].toLowerCase();
      if (TOKEN_MAPS.font[px]) {
        tokenizedLeft.push(`${d.file}:${d.line} ${d.prop}: ${val} — use var(${TOKEN_MAPS.font[px]}) instead of ${px}`);
        continue;
      }
      key = px;
    } else {
      key = `expr:${val}`;
    }
    counts.font[key] = (counts.font[key] || 0) + 1;
    if ((counts.font[key] || 0) > (BASELINE.font[key] || 0)) overBaseline.push(`${d.file}:${d.line} ${d.prop}: ${val}`);
    continue;
  }

  const stripped = val.replace(/var\([^()]*(?:\([^()]*\)[^()]*)*\)/g, ' ');
  for (const m of stripped.matchAll(/(?<![\w.-])(-?\d+(?:\.\d+)?px)\b/g)) {
    const px = m[1].toLowerCase();
    if (px === '0px') continue;
    if (px.startsWith('-')) {
      counts[kind][px] = (counts[kind][px] || 0) + 1;
      if ((counts[kind][px] || 0) > (BASELINE[kind][px] || 0)) overBaseline.push(`${d.file}:${d.line} ${d.prop}: ${val}`);
      continue;
    }
    if (TOKEN_MAPS[kind][px]) {
      tokenizedLeft.push(`${d.file}:${d.line} ${d.prop}: ${val} — use var(${TOKEN_MAPS[kind][px]}) instead of ${px}`);
      continue;
    }
    counts[kind][px] = (counts[kind][px] || 0) + 1;
    if ((counts[kind][px] || 0) > (BASELINE[kind][px] || 0)) overBaseline.push(`${d.file}:${d.line} ${d.prop}: ${val}`);
  }
}

if (tokenizedLeft.length) failures.push(...tokenizedLeft);
if (overBaseline.length) failures.push(...overBaseline.slice(0, 25));

// 3. DESIGN.md must exist and name every core token the guard knows.
const designPath = new URL('DESIGN.md', new URL('file://' + root));
const design = existsSync(designPath) ? readFileSync(designPath, 'utf8') : '';
const missingDocs = [];
if (!design) failures.push('DESIGN.md is missing from the repo root.');
else {
  for (const map of Object.values(TOKEN_MAPS)) {
    for (const token of Object.values(map)) {
      if (!design.includes(token)) missingDocs.push(token);
    }
  }
  if (missingDocs.length) failures.push(`DESIGN.md does not document: ${[...new Set(missingDocs)].join(', ')}`);
}

// 4. The My balance hero washes stay on the Material 3 container tokens.
//    A raw orange/green hex or rgba value coming back to this card fails here.
const glowMatch = /\.dash-hero-glow\s*\{([^}]*)\}/.exec(styles);
const glowBody = glowMatch ? glowMatch[1] : '';
const heroTokens = ['--md-sys-color-primary-container', '--md-sys-color-tertiary-container'];
if (!glowMatch) {
  failures.push('styles.css is missing the .dash-hero-glow rule for the My balance card washes.');
} else {
  if (/(?:#[0-9a-f]{3,8}\b|rgba?\(|hsla?\()/i.test(glowBody)) {
    failures.push('.dash-hero-glow carries a raw colour value; use the Material 3 container tokens only.');
  }
  for (const token of heroTokens) {
    if (!new RegExp(`var\\(${token.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&')}\\)`).test(glowBody)) {
      failures.push(`.dash-hero-glow must use var(${token}) for its corner washes.`);
    }
    if (!new RegExp(`${token.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&')}\\s*:\\s*#[0-9a-f]{6}\\s*;`, 'i').test(styles)) {
      failures.push(`${token} is not defined as a hex colour in styles.css.`);
    }
    if (!design.includes(token)) failures.push(`DESIGN.md does not document ${token}.`);
  }
}

const spacingTotal = Object.values(counts.spacing).reduce((a, b) => a + b, 0);
const radiusTotal = Object.values(counts.radius).reduce((a, b) => a + b, 0);
const fontTotal = Object.values(counts.font).reduce((a, b) => a + b, 0);

if (failures.length) {
  console.error(`test-design-tokens: ${failures.length} failure(s)\n`);
  for (const f of failures.slice(0, 40)) console.error(`  ✗ ${f}`);
  if (overBaseline.length > 25) console.error(`  … and ${overBaseline.length - 25} more over-baseline value(s).`);
  process.exit(1);
}

console.log(`test-design-tokens: OK - 4 assertions passed (${cssFiles.length} stylesheets + ${jsFiles.length} JS files scanned; `
  + `${mapChecks.length} core tokens match styles.css; ${tokenizedLeft.length} raw tokenizable values left; `
  + `frozen baseline: ${spacingTotal} spacing, ${radiusTotal} radius, ${fontTotal} font-size raw value(s); DESIGN.md documents all core tokens)`);
