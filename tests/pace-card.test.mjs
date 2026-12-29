#!/usr/bin/env node
/**
 * Real-browser checks for the Monthly pace card on the dashboard.
 *
 * Real state: 26 Dec 2026, €950 monthly budget, €96.06 spent, so the headline
 * says "Left this month €853.94" with 6 days left. The bar and ring must show
 * that same share left (about 90%), not the ~10% spent. The ring label must
 * stay inside the ring at 320 px, the ring must scale between its minimum and
 * maximum with its text, and "6 days left" must not break across lines.
 *
 * Also saves 360 px screenshots (and the pace card at the other checked widths)
 * to $CENTS_PACE_SHOTS (or the OS temp folder when the variable is unset).
 *
 * Run from the repository root:
 *
 *   node --test tests/pace-card.test.mjs
 *
 * Playwright is resolved the same way as tests/boot-fail.test.mjs.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const SHOT_DIR = process.env.CENTS_PACE_SHOTS || join(tmpdir(), 'cents-pace-shots');

async function loadPlaywright() {
  const tried = [];
  const shape = mod => (mod && mod.chromium ? mod : mod?.default);
  for (const spec of [process.env.CENTS_PLAYWRIGHT, '@playwright/test', 'playwright'].filter(Boolean)) {
    try {
      const found = shape(await import(spec));
      if (found?.chromium) return found;
      tried.push(`${spec}: no chromium export`);
    } catch (error) {
      tried.push(`${spec}: ${error.code || error.message}`);
    }
  }
  const shared = resolve(root, '../design-system/package.json');
  if (existsSync(shared)) {
    try {
      const found = shape(createRequire(shared)('@playwright/test'));
      if (found?.chromium) return found;
      tried.push('../design-system @playwright/test: no chromium export');
    } catch (error) {
      tried.push(`../design-system @playwright/test: ${error.code || error.message}`);
    }
  }
  throw new Error('Could not load Playwright. Install it or point CENTS_PLAYWRIGHT at its entry file.\n  ' + tried.join('\n  '));
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2',
  '.wasm': 'application/wasm', '.txt': 'text/plain; charset=utf-8', '.map': 'application/json',
};
const cspMatch = /^\s+Content-Security-Policy:\s*(.+)$/m.exec(readFileSync(join(root, '_headers'), 'utf8'));
const CSP = cspMatch ? cspMatch[1].trim() : null;
if (!CSP) throw new Error('_headers carries no Content-Security-Policy - the pace test would run without the real policy.');

function startServer() {
  return new Promise((ready, reject) => {
    const server = createServer((req, res) => {
      let path;
      try {
        path = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
      } catch {
        res.writeHead(400).end('bad request');
        return;
      }
      if (path === '/') path = '/index.html';
      const file = resolve(root, '.' + path);
      const inside = file === root || file.startsWith(root + sep);
      if (!inside || !existsSync(file) || !statSync(file).isFile()) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', 'content-security-policy': CSP }).end('not found');
        return;
      }
      const body = readFileSync(file);
      res.writeHead(200, {
        'content-type': MIME[extname(file)] || 'application/octet-stream',
        'content-length': body.length,
        'cache-control': 'no-store',
        'content-security-policy': CSP,
      });
      res.end(body);
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => ready(server));
  });
}

let server;
let base;
let browser;

before(async () => {
  server = await startServer();
  base = `http://127.0.0.1:${server.address().port}`;
  const { chromium } = await loadPlaywright();
  browser = await chromium.launch();
  mkdirSync(SHOT_DIR, { recursive: true });
});

after(async () => {
  await browser?.close().catch(() => {});
  server?.closeAllConnections?.();
  await new Promise(done => server?.close(done));
});

const FIXED_TIME = new Date('2026-12-26T12:00:00Z');
const BUDGET = 950;
const SPENT = 96.06;
const LEFT = 853.94;
const LEFT_PCT = (LEFT / BUDGET) * 100;

function pngSize(buffer) {
  assert.ok(buffer.length >= 24, 'screenshot is a real PNG');
  assert.deepEqual([...buffer.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], 'screenshot has the PNG signature');
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20), bytes: buffer.length };
}

async function seed(page) {
  // Install the clock at the fixed date but let it advance, so the splash
  // handoff clock (Date.now() - shownAt) finishes normally.
  await page.clock.install({ time: FIXED_TIME });
  await page.goto(`${base}/404.html`, { waitUntil: 'load' });
  await page.evaluate(async ({ budget, spent }) => {
    const { saveState, validateState } = await import('/storage.js');
    saveState(validateState({
      schemaVersion: 2,
      entries: [{
        id: 'seed-spend', createdAt: '2026-12-02T00:00:00.000Z', date: '2026-12-02',
        type: 'expense', category: 'misc', details: 'Groceries', amount: spent, method: 'AIB', note: '',
      }],
      settings: { monthlyBudget: budget, onboarded: true },
    }));
  }, { budget: BUDGET, spent: SPENT });
  await page.goto(`${base}/#dashboard`, { waitUntil: 'load' });
  await page.waitForSelector('.dash-goal-feature', { timeout: 15000 });
  // The boot splash covers the whole viewport for its animated handoff; wait
  // for it to leave before measuring or taking screenshots of the card.
  await page.waitForFunction(() => !document.getElementById('splash'), null, { timeout: 15000 });
  // Bring the card into view so its count-up and growth animations start and
  // finish before measuring or screenshotting.
  await page.locator('#dash-pace').scrollIntoViewIfNeeded();
  await page.waitForFunction(() => {
    const pct = document.querySelector('.dash-pace-ring-pct');
    return !!pct && pct.textContent.trim() === '90%' && pct.dataset.counted === 'true';
  }, null, { timeout: 5000 });
  await page.waitForTimeout(900);
}

async function paceState(page) {
  return page.evaluate(() => {
    const q = s => document.querySelector(s);
    const goal = q('.dash-goal-feature');
    const bar = q('.dash-goal-bar');
    const fill = q('.dash-goal-bar-fill');
    const ring = q('.dash-pace-ring');
    const ringFill = q('.dash-ring-fill');
    const pct = q('.dash-pace-ring-pct');
    const centerLabel = q('.dash-pace-ring-center .muted');
    const foot = q('.dash-goal-foot');
    const footText = foot.firstElementChild;
    const days = q('.dash-goal-days');
    const rect = el => el.getBoundingClientRect();
    const wordLines = el => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      const words = [];
      let node;
      while ((node = walker.nextNode())) {
        const re = /\S+/g;
        let match;
        while ((match = re.exec(node.textContent))) {
          range.setStart(node, match.index);
          range.setEnd(node, match.index + match[0].length);
          const r = range.getBoundingClientRect();
          words.push({ word: match[0], y: Math.round(r.y) });
        }
      }
      return words;
    };
    const ringRect = rect(ring);
    const pctRect = rect(pct);
    const centerLabelRect = rect(centerLabel);
    const contentRect = rect(q('.dash-pace-card'));
    const featureRect = rect(goal);
    const innerR = ((42 - 4.5) / 120) * ringRect.width;
    const cx = ringRect.x + ringRect.width / 2;
    const cy = ringRect.y + ringRect.height / 2;
    const corner = r => Math.max(...[[r.x, r.y], [r.right, r.y], [r.x, r.bottom], [r.right, r.bottom]]
      .map(([x, y]) => Math.hypot(x - cx, y - cy)));
    const dash = ringFill ? ringFill.getAttribute('stroke-dasharray').split(' ').map(Number) : null;
    const offset = ringFill ? Number(ringFill.getAttribute('stroke-dashoffset')) : null;
    const style = el => getComputedStyle(el);
    return {
      viewport: innerWidth,
      docWidth: document.documentElement.scrollWidth,
      label: q('.dash-goal-label').textContent.trim(),
      figure: q('.dash-goal-figure').textContent.trim(),
      caption: q('.dash-goal-caption').textContent.trim(),
      barRole: bar.getAttribute('role'),
      barNow: bar.getAttribute('aria-valuenow'),
      barMin: bar.getAttribute('aria-valuemin'),
      barMax: bar.getAttribute('aria-valuemax'),
      barLabel: bar.getAttribute('aria-label'),
      barFillWidthPct: parseFloat(fill.style.width),
      barFillPx: rect(fill).width,
      barTrackPx: rect(bar).width,
      barOver: fill.classList.contains('is-over'),
      ringWidth: ringRect.width,
      ringHeight: ringRect.height,
      ringPct: pct.textContent.trim(),
      ringCenterLabel: centerLabel.textContent.trim(),
      ringSvgLabel: ring.querySelector('svg').getAttribute('aria-label'),
      ringPctFont: parseFloat(style(pct).fontSize),
      ringCenterFont: parseFloat(style(centerLabel).fontSize),
      ringInnerR: innerR,
      ringTextCorner: Math.max(corner(pctRect), corner(centerLabelRect)),
      ringInsideCard: ringRect.x >= featureRect.x - 0.05 && ringRect.right <= featureRect.right + 0.05
        && ringRect.y >= featureRect.y - 0.05 && ringRect.bottom <= featureRect.bottom + 0.05
        && contentRect.x >= 0 && contentRect.right <= innerWidth + 0.05,
      ringDashOffset: offset,
      ringDashArray: dash,
      ringFillRatio: dash && dash[0] > 0 ? 1 - offset / dash[0] : null,
      footText: foot.textContent.replace(/\s+/g, ' ').trim(),
      footTextWidth: rect(footText).width,
      footTextHeight: rect(footText).height,
      daysText: days.textContent.trim(),
      daysWords: wordLines(days),
      leadWords: wordLines(footText),
      daysWhiteSpace: style(days).whiteSpace,
    };
  });
}

for (const viewport of [
  { width: 320, height: 844 },
  { width: 360, height: 844 },
  { width: 390, height: 844 },
  { width: 480, height: 844 },
  { width: 1280, height: 900 },
]) {
  test(`Monthly pace card agrees with its headline and stays readable at ${viewport.width}px`, { timeout: 40000 }, async () => {
    const context = await browser.newContext({ viewport, serviceWorkers: 'block' });
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    try {
      await seed(page);
      const state = await paceState(page);

      // 1. The card agrees with the "Left this month" headline.
      assert.equal(state.label, 'Left this month');
      assert.equal(state.figure, `€${LEFT.toFixed(2)}`);
      assert.equal(state.caption, `of €${BUDGET.toFixed(2)} monthly budget`);

      // 2. The bar shows the share left (~90%), not the share spent (~10%).
      assert.equal(state.barRole, 'progressbar');
      assert.equal(state.barLabel, 'Monthly budget left');
      assert.equal(state.barMin, '0');
      assert.equal(state.barMax, '100');
      assert.equal(state.barNow, '90');
      assert.ok(Math.abs(state.barFillWidthPct - LEFT_PCT) < 0.05,
        `bar width ${state.barFillWidthPct}% should equal the ${LEFT_PCT.toFixed(3)}% left, not the spent share`);
      assert.ok(Math.abs(state.barFillPx / state.barTrackPx - LEFT / BUDGET) < 0.01,
        `bar paints ${(state.barFillPx / state.barTrackPx * 100).toFixed(1)}% of its track; expected ${(LEFT / BUDGET * 100).toFixed(1)}%`);
      assert.equal(state.barOver, false);

      // 3. The ring shows the same share left and its label stays inside the ring.
      assert.equal(state.ringPct, '90%');
      assert.equal(state.ringCenterLabel, 'of budget');
      assert.equal(state.ringSvgLabel, '90% of the monthly budget left');
      assert.ok(Math.abs(state.ringFillRatio - LEFT / BUDGET) < 0.002,
        `ring fill ${(state.ringFillRatio * 100).toFixed(2)}% should equal the ${(LEFT / BUDGET * 100).toFixed(2)}% left`);
      assert.ok(state.ringWidth >= 110 && state.ringWidth <= 136,
        `ring width ${state.ringWidth}px should stay between its 110px and 136px bounds`);
      assert.ok(Math.abs(state.ringWidth - state.ringHeight) < 0.05, 'ring is square');
      assert.ok(state.ringTextCorner <= state.ringInnerR + 0.05,
        `ring label corner ${state.ringTextCorner.toFixed(1)}px escapes the ${state.ringInnerR.toFixed(1)}px inner radius at ${viewport.width}px`);
      assert.ok(state.ringPctFont >= 16 && state.ringCenterFont >= 12,
        'ring percentage and label keep their minimum readable type sizes');
      assert.ok(state.ringInsideCard, 'ring stays inside the goal card and the page has no horizontal overflow');

      // 4. The foot line keeps "6 days left" together at every width.
      assert.equal(state.daysText, '6 days left');
      assert.equal(state.daysWhiteSpace, 'nowrap');
      const dayLines = new Set(state.daysWords.map(w => w.y));
      assert.equal(dayLines.size, 1,
        `"6 days left" broke across ${dayLines.size} lines at ${viewport.width}px: ${JSON.stringify(state.daysWords)}`);
      assert.equal(state.daysWords.map(w => w.word).join(' '), '6 days left');

      // 5. Ring text and foot text are not clipped by the card.
      assert.ok(state.docWidth <= state.viewport, `page overflows horizontally: ${state.docWidth}px > ${state.viewport}px`);
      assert.ok(state.footTextWidth > 0 && state.footTextHeight >= 14, 'foot text has a real measured box');
      if (viewport.width === 1280) {
        const lead = state.leadWords.filter(w => w.word === `€${LEFT.toFixed(2)}` || w.word === 'left,');
        assert.equal(lead.length, 2, 'the lead amount and "left," both render in the foot line');
        assert.equal(new Set(lead.map(w => w.y)).size, 1,
          `"€${LEFT.toFixed(2)}" and "left," share one line at 1280px: ${JSON.stringify(state.leadWords)}`);
      }

      // 6. Screenshots: always save a 360 px check, plus the card at each width.
      const card = page.locator('#dash-pace');
      const cardPath = join(SHOT_DIR, `${viewport.width}-pace-card.png`);
      await card.screenshot({ path: cardPath });
      const cardPng = pngSize(readFileSync(cardPath));
      assert.ok(cardPng.bytes > 2000, `pace card screenshot at ${viewport.width}px is a real image (${cardPng.bytes} bytes)`);
      assert.ok(cardPng.width >= 280 && cardPng.width <= viewport.width,
        `pace card screenshot width ${cardPng.width}px fits the ${viewport.width}px viewport`);
      if (viewport.width === 360) {
        const fullPath = join(SHOT_DIR, '360-dashboard.png');
        await page.screenshot({ path: fullPath, fullPage: true });
        const fullPng = pngSize(readFileSync(fullPath));
        assert.equal(fullPng.width, 360, 'the 360px dashboard screenshot is exactly 360px wide');
        assert.ok(fullPng.height >= 1000, 'the 360px dashboard screenshot shows the full dashboard page');
        assert.ok(fullPng.bytes > 10000, 'the 360px dashboard screenshot is a real image');
      }
      assert.equal(pageErrors.length, 0, `no page error: ${pageErrors.join('; ')}`);
    } finally {
      await context.close();
    }
  });
}

test('the pace ring scales up at 480px while still fitting its label', { timeout: 40000 }, async () => {
  const context = await browser.newContext({ viewport: { width: 480, height: 844 }, serviceWorkers: 'block' });
  const page = await context.newPage();
  try {
    await seed(page);
    const state = await paceState(page);
    assert.ok(state.ringWidth > 110, `ring should grow past its 110px floor at 480px; got ${state.ringWidth}px`);
    assert.ok(state.ringWidth <= 136, `ring should stay within its 136px ceiling; got ${state.ringWidth}px`);
    assert.ok(state.ringTextCorner <= state.ringInnerR + 0.05, 'ring label stays inside at the enlarged ring size');
    assert.ok(state.ringPctFont > 16 && state.ringCenterFont > 12,
      `ring text follows the enlarged ring; got ${state.ringPctFont}px / ${state.ringCenterFont}px`);
  } finally {
    await context.close();
  }
});
