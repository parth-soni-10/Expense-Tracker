#!/usr/bin/env node
/**
 * My balance card colour washes:
 *
 *   - the card itself is the white --card token (no one-off off-white hex);
 *   - the corner washes use only the Material 3 container tokens:
 *       --md-sys-color-primary-container #EADDFF (soft lavender, bottom-left)
 *       --md-sys-color-tertiary-container #C2E7FF (cool blue, top-right)
 *   - the same placement and soft blend into the white card is kept;
 *   - no raw hex/rgb/rgba/hsl colour may sit in the card rule or the wash rule;
 *   - the old orange/green washes are gone;
 *   - DESIGN.md documents both tokens.
 *
 * Run: node scripts/test-balance-card-washes.mjs
 * Also a step in scripts/run-guards.mjs.
 */
import { readFileSync } from 'node:fs';

let pass = 0;
const fails = [];
const okTrue = (label, condition) => condition ? pass++ : fails.push(label);

const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
const design = readFileSync(new URL('../DESIGN.md', import.meta.url), 'utf8');
const screen = readFileSync(new URL('../screen-dashboard.js', import.meta.url), 'utf8');

const ruleBody = (src, selector) => {
  const at = src.indexOf(selector);
  if (at < 0) return '';
  const open = src.indexOf('{', at);
  if (open < 0) return '';
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(open + 1, i);
  }
  return '';
};
const RAW_COLOUR = /(?:#[0-9a-f]{3,8}\b|rgba?\(|hsla?\()/i;

const cardBody = ruleBody(css, '\n.dash-hero-card {');
const glowBody = ruleBody(css, '\n.dash-hero-glow {');

okTrue('the My balance card background is the white --card token', /background:\s*var\(--card\);/.test(cardBody));
okTrue('the My balance card rule carries no one-off hex or raw colour', !!cardBody && !RAW_COLOUR.test(cardBody));
okTrue('the wash rule exists and carries no raw colour value', !!glowBody && !RAW_COLOUR.test(glowBody));
okTrue('the primary container token is defined as Material 3 soft lavender #EADDFF',
  /--md-sys-color-primary-container:\s*#EADDFF;/i.test(css));
okTrue('the tertiary container token is defined as Material 3 cool blue #C2E7FF',
  /--md-sys-color-tertiary-container:\s*#C2E7FF;/i.test(css));
okTrue('the corner washes use the primary container bottom-left and the tertiary container top-right',
  /radial-gradient\(46% 62% at 8% 92%,\s*var\(--md-sys-color-primary-container\),\s*transparent 72%\)/.test(glowBody)
  && /radial-gradient\(48% 64% at 92% 8%,\s*var\(--md-sys-color-tertiary-container\),\s*transparent 72%\)/.test(glowBody));
okTrue('the center still blends softly back into the white card token',
  /radial-gradient\(42% 52% at 54% 54%,\s*var\(--card\),\s*transparent 70%\)/.test(glowBody));
okTrue('the old orange and green washes are gone',
  !/240,\s*124,\s*52/.test(css) && !/43,\s*155,\s*100/.test(css)
  && !/#F07C34|#2B9B64/i.test(css));
okTrue('the card markup still draws the glow layer inside the My balance card',
  /class: 'card dash-hero-card'/.test(screen)
  && /'dash-hero-glow'/.test(screen));
okTrue('DESIGN.md documents both Material 3 container tokens and their corner placement',
  design.includes('--md-sys-color-primary-container') && design.includes('--md-sys-color-tertiary-container')
  && /bottom-left/i.test(design) && /top-right/i.test(design));

if (fails.length) {
  console.error(`test-balance-card-washes: ${fails.length} failed, ${pass} passed`);
  for (const f of fails) console.error(`  ✗ ${f}`);
  process.exit(1);
}
console.log(`test-balance-card-washes: ${pass} assertion(s) passed.`);
