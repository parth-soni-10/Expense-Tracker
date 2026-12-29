#!/usr/bin/env node
/**
 * Pins the raw bytes of the CSS and fonts loaded for the app shell.
 *
 * The speed pass measured 17 stylesheets and 3 self-hosted woff2 files on every
 * route. They are kept off the render-blocking path (media="print" until the
 * inline apply script flips them), but they still travel on every cold open,
 * so this guard pins their combined raw size and keeps a render-blocking
 * stylesheet from creeping back into index.html.
 *
 * What it covers: the stylesheet links in index.html (each must exist and keep
 * data-async-css + media="print"), the woff2 fonts referenced by url() in
 * styles.css (each must exist), the metric-matched IBM Plex Mono fallback face
 * and its use in the mono figure stacks; their combined raw byte total must
 * stay at or below the pinned figure.
 * What it does not cover: compressed transfer size, JS bundle size (the boot
 * guard pins that), unused CSS rules, images, or runtime layout/timing.
 *
 * The budget is the measured current figure, not headroom: any growth is a
 * deliberate update to this line with the reason.
 *
 * Run standalone: node scripts/check-css-payload.mjs
 */
import { readFileSync, existsSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const STYLE_FONT_BUDGET = 310549; // measured 2026-12-29: 258665 CSS + 51884 fonts (UI quality pass: text/inverse tokens, notice detail shade, coarse-pointer target rules, monthly chart scroll, disabled states; notice-detail spacing token)

const fails = [];
const fail = (msg) => fails.push(msg);
const html = readFileSync(join(root, 'index.html'), 'utf8');

const links = [...html.matchAll(/<link\b[^>]*rel=["']stylesheet["'][^>]*>/g)].map(m => m[0]);
if (!links.length) fail('index.html has no stylesheet links to measure');

let cssBytes = 0;
for (const tag of links) {
  const href = tag.match(/href=["']([^"']+)["']/)?.[1];
  if (!href) { fail(`stylesheet link has no href: ${tag.slice(0, 80)}`); continue; }
  const rel = href.replace(/^\/+/, '');
  const file = join(root, rel);
  if (!existsSync(file)) { fail(`stylesheet ${href} is linked but missing on disk`); continue; }
  if (!/data-async-css\b/.test(tag) || !/media=["']print["']/.test(tag)) {
    fail(`stylesheet ${href} is render-blocking: keep media="print" and data-async-css`);
  }
  cssBytes += statSync(file).size;
}

const css = readFileSync(join(root, 'styles.css'), 'utf8');
const fontHrefs = [...new Set([...css.matchAll(/url\(\s*['"]?(fonts\/[^'")\s]+)['"]?\s*\)/g)].map(m => m[1]))].sort();
if (!fontHrefs.length) fail('styles.css references no fonts/ files');
if (!/@font-face\s*\{[^}]*font-family:\s*['"]IBM Plex Mono Fallback['"]/.test(css)) {
  fail('styles.css is missing the metric-matched IBM Plex Mono Fallback face');
}
if (!/font-family:\s*'IBM Plex Mono',\s*'IBM Plex Mono Fallback'/.test(css)) {
  fail('the mono figure stacks no longer list IBM Plex Mono Fallback');
}
let fontBytes = 0;
for (const href of fontHrefs) {
  const file = join(root, href);
  if (!existsSync(file)) { fail(`font ${href} is referenced but missing on disk`); continue; }
  fontBytes += statSync(file).size;
}

const total = cssBytes + fontBytes;
if (total > STYLE_FONT_BUDGET) {
  fail(`CSS + font payload is ${total} bytes (${cssBytes} CSS + ${fontBytes} fonts), over the pinned ${STYLE_FONT_BUDGET} bytes`);
}

if (fails.length) {
  console.error('check-css-payload: FAILED');
  for (const f of fails) console.error('  - ' + f);
  process.exit(1);
}
console.log(`check-css-payload: ok - ${links.length} stylesheets (${cssBytes} B) + ${fontHrefs.length} fonts (${fontBytes} B) = ${total} B, pinned at ${STYLE_FONT_BUDGET} B`);
