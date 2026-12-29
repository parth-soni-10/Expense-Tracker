#!/usr/bin/env node
/**
 * My balance hero card:
 *
 *   - the card itself is the white --card token (no one-off off-white hex);
 *   - the old orange/green washes are gone;
 *   - the decorative glow and dot field are removed (they carried no data);
 *   - the Material 3 container tokens stay defined and documented for the
 *     approved palette, without painting a gradient on the card;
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

okTrue('the My balance card background is the white --card token', /background:\s*var\(--card\);/.test(cardBody));
okTrue('the My balance card rule carries no one-off hex or raw colour', !!cardBody && !RAW_COLOUR.test(cardBody));
okTrue('the decorative glow and dot field rules are removed',
  !/\.dash-hero-glow\b/.test(css) && !/\.dash-hero-dots\b/.test(css));
okTrue('the primary container token stays defined as Material 3 soft lavender #EADDFF',
  /--md-sys-color-primary-container:\s*#EADDFF;/i.test(css));
okTrue('the tertiary container token stays defined as Material 3 cool blue #C2E7FF',
  /--md-sys-color-tertiary-container:\s*#C2E7FF;/i.test(css));
okTrue('the old orange and green washes are gone',
  !/240,\s*124,\s*52/.test(css) && !/43,\s*155,\s*100/.test(css)
  && !/#F07C34|#2B9B64/i.test(css));
okTrue('the card markup no longer draws the glow or dot layers',
  /class: 'card dash-hero-card'/.test(screen)
  && !/'dash-hero-glow'/.test(screen) && !/'dash-hero-dots'/.test(screen));
okTrue('DESIGN.md documents both Material 3 container tokens and the hero mark/chip use them',
  design.includes('--md-sys-color-primary-container') && design.includes('--md-sys-color-tertiary-container')
  && /solid soft lavender mark/i.test(design) && /solid cool blue chip/i.test(design)
  && /\.dash-hero-mark\s*\{[^}]*background:\s*var\(--md-sys-color-primary-container\)/.test(css)
  && /\.dash-hero-chip\s*\{[^}]*background:\s*var\(--md-sys-color-tertiary-container\)/.test(css));

if (fails.length) {
  console.error(`test-balance-card-washes: ${fails.length} failed, ${pass} passed`);
  for (const f of fails) console.error(`  ✗ ${f}`);
  process.exit(1);
}
console.log(`test-balance-card-washes: ${pass} assertion(s) passed.`);
