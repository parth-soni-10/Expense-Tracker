#!/usr/bin/env node
/**
 * Real-browser checks for the upgraded dashboard cash-flow chart.
 *
 * Seeds the fixture with real entries around today, so the daily view, the
 * previous-period comparison and the scrubber all carry real cents data:
 *   - today:            income €120 and spending €30
 *   - 30 days ago:      income €100 and spending €20 (the previous period's last day)
 *
 * Checks:
 *   1. First paint draws the current line with the cfDraw animation (no
 *      reduced motion), and the previous-period line is drawn too.
 *   2. Hover/focus readout shows real amounts and dates; the day scrubber
 *      moves through the buckets and updates its readout.
 *   3. Toggle chips switch the plotted series (Income / Spending).
 *   4. prefers-reduced-motion shows the final chart with no draw animation.
 *   5. 390 px and 1280 px stay inside the card with no clipping.
 *
 * Run from the repository root:
 *   node --test tests/dashboard-chart.test.mjs
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');

async function loadPlaywright() {
  const shape = mod => (mod && mod.chromium ? mod : mod?.default);
  for (const spec of [process.env.CENTS_PLAYWRIGHT, '@playwright/test', 'playwright'].filter(Boolean)) {
    try {
      const found = shape(await import(spec));
      if (found?.chromium) return found;
    } catch { /* try the next resolver */ }
  }
  const shared = resolve(root, '../design-system/package.json');
  if (existsSync(shared)) {
    const found = shape(createRequire(shared)('@playwright/test'));
    if (found?.chromium) return found;
  }
  throw new Error('Could not load Playwright for the dashboard chart checks.');
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2',
  '.wasm': 'application/wasm', '.txt': 'text/plain; charset=utf-8', '.map': 'application/json',
};
const headersSrc = readFileSync(join(root, '_headers'), 'utf8');
const CSP = /^\s+Content-Security-Policy:\s*(.+)$/m.exec(headersSrc)?.[1].trim() || null;
const PERM = /^\s+Permissions-Policy:\s*(.+)$/m.exec(headersSrc)?.[1].trim() || '';

function startServer() {
  return new Promise((ready, reject) => {
    const server = createServer((req, res) => {
      let path;
      try { path = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname); }
      catch { res.writeHead(400).end('bad request'); return; }
      if (path === '/') path = '/index.html';
      const file = resolve(root, '.' + path);
      const inside = file === root || file.startsWith(root + sep);
      if (!inside || !existsSync(file) || !statSync(file).isFile()) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('not found');
        return;
      }
      const body = readFileSync(file);
      res.writeHead(200, {
        'content-type': MIME[extname(file)] || 'application/octet-stream',
        'content-length': body.length,
        'cache-control': 'no-store',
        ...(PERM ? { 'permissions-policy': PERM } : {}),
        ...(CSP ? { 'content-security-policy': CSP } : {}),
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
let fixture;

before(async () => {
  server = await startServer();
  base = `http://127.0.0.1:${server.address().port}`;
  const { chromium } = await loadPlaywright();
  browser = await chromium.launch();
  fixture = JSON.parse(readFileSync(join(root, 'scripts/fixtures/expense-tracker-v1.schema2.json'), 'utf8'));
});

after(async () => {
  await browser?.close().catch(() => {});
  server?.closeAllConnections?.();
  await new Promise(done => server?.close(done));
});

async function openSeeded(width = 1280, height = 900, { phone = false, reducedMotion = 'no-preference' } = {}) {
  const context = await browser.newContext({
    viewport: { width, height },
    ...(phone ? { isMobile: true, hasTouch: true } : {}),
    reducedMotion,
    serviceWorkers: 'block',
  });
  const page = await context.newPage();
  await page.goto(`${base}/404.html`, { waitUntil: 'load' });
  await page.evaluate(async raw => {
    const state = JSON.parse(raw);
    const pad = n => String(n).padStart(2, '0');
    const iso = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const daysAgo = n => { const d = new Date(); d.setDate(d.getDate() - n); return iso(d); };
    const at = new Date().toISOString();
    state.entries = [
      { id: 'cf-today-in', date: daysAgo(0), type: 'credit', category: 'misc', details: 'Pay today', amount: 120, method: 'AIB', note: '', createdAt: at },
      { id: 'cf-recent-out', date: daysAgo(0), type: 'expense', category: 'gro', details: 'Shop', amount: 30, method: 'AIB', note: '', createdAt: at },
      { id: 'cf-prev-in', date: daysAgo(30), type: 'credit', category: 'misc', details: 'Pay previous', amount: 100, method: 'AIB', note: '', createdAt: at },
      { id: 'cf-prev-out', date: daysAgo(30), type: 'expense', category: 'gro', details: 'Shop previous', amount: 20, method: 'AIB', note: '', createdAt: at },
    ];
    const { saveState, validateState } = await import('/storage.js');
    saveState(validateState(state));
  }, JSON.stringify(fixture));
  await page.goto(`${base}/#dashboard`, { waitUntil: 'load' });
  await page.waitForFunction(() => !!window.__cents && !document.getElementById('splash'), null, { timeout: 25000 });
  await page.waitForSelector('#dash-cashflow .cf-line', { timeout: 15000 });
  return { context, page };
}

test('first paint draws the current and previous lines with the draw animation', async () => {
  const { context, page } = await openSeeded();
  try {
    const state = await page.evaluate(() => {
      const line = document.querySelector('#dash-cashflow .cf-line');
      const prev = document.querySelector('#dash-cashflow .cf-prev-line');
      const cs = line ? getComputedStyle(line) : null;
      const scrub = document.querySelector('#dash-cashflow .cf-scrub');
      return {
        lineClass: line?.getAttribute('class'),
        linePath: line?.getAttribute('d')?.length || 0,
        pathLength: line?.getAttribute('pathLength'),
        animation: cs?.animationName,
        prevClass: prev?.getAttribute('class'),
        prevPath: prev?.getAttribute('d')?.length || 0,
        scrubMax: scrub?.getAttribute('max'),
        scrubValue: scrub?.value,
        readout: document.querySelector('#dash-cashflow .cf-scrub-readout')?.textContent,
      };
    });
    assert.match(state.lineClass, /cf-line is-income is-draw/);
    assert.ok(state.linePath > 20, 'the current line has a real smooth path');
    assert.equal(state.pathLength, '1', 'the path is normalised for the draw animation');
    assert.match(state.animation, /cfDraw/, 'first paint runs the cfDraw animation');
    assert.equal(state.prevClass, 'cf-prev-line');
    assert.ok(state.prevPath > 20, 'the previous-period line has a real path');
    assert.equal(state.scrubMax, '29', '30 days gives 30 scrubber steps');
    assert.equal(state.scrubValue, '29', 'the scrubber starts on the latest day');
    assert.match(state.readout, /Income €120\.00 vs €100\.00 previous/, 'the readout shows today against the previous period');
    assert.match(state.readout, /\+€20\.00 \(\+20%\)/, 'the readout shows the real change');
  } finally {
    await context.close();
  }
});

test('hover, focus and the scrubber show real dates and amounts', async () => {
  const { context, page } = await openSeeded();
  try {
    await page.locator('#dash-cashflow .cf-hit').last().focus();
    const tip = await page.evaluate(() => {
      const el = document.querySelector('#dash-cashflow .cf-tip');
      return { cls: el.className, text: el.textContent, hidden: el.getAttribute('aria-hidden') };
    });
    assert.match(tip.cls, /is-visible/);
    assert.equal(tip.hidden, 'false');
    assert.match(tip.text, /Income€120\.00/, 'the tooltip shows the real income');
    assert.match(tip.text, /Spending€30\.00/, 'the tooltip shows the real spending');
    assert.match(tip.text, /Income previous€100\.00/, 'the tooltip shows the previous-period figure');
    assert.match(tip.text, /\d+ [A-Z][a-z]{2}/, 'the tooltip carries a real date');
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => document.querySelector('#dash-cashflow .cf-tip').classList.contains('is-visible')), false, 'Escape hides the readout');

    await page.evaluate(() => {
      const range = document.querySelector('#dash-cashflow .cf-scrub');
      range.value = '29';
      range.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const nowState = await page.evaluate(() => {
      const range = document.querySelector('#dash-cashflow .cf-scrub');
      range.value = '0';
      range.dispatchEvent(new Event('input', { bubbles: true }));
      return {
        readout: document.querySelector('#dash-cashflow .cf-scrub-readout').textContent,
        valueText: range.getAttribute('aria-valuetext'),
        tip: document.querySelector('#dash-cashflow .cf-tip').textContent,
        cursor: document.querySelector('#dash-cashflow .cf-cursor')?.getAttribute('visibility'),
      };
    });
    assert.match(nowState.readout, /\d+ [A-Z][a-z]{2}: (Income|Spending) €/, 'the scrubber readout has a real date and amount');
    assert.match(nowState.readout, /vs €\d/, 'the scrubber readout has the previous-period amount');
    assert.match(nowState.valueText, /previous/, 'the range input exposes the same readout');
    assert.match(nowState.tip, /\d+ [A-Z][a-z]{2}/, 'scrubbing opens the tooltip on that day');
    assert.equal(nowState.cursor, 'visible', 'scrubbing shows the cursor line');
  } finally {
    await context.close();
  }
});

test('toggle chips switch the plotted series', async () => {
  const { context, page } = await openSeeded();
  try {
    const before = await page.evaluate(() => ({
      income: document.querySelector('[data-cashflow-series="income"]').getAttribute('aria-pressed'),
      line: document.querySelector('#dash-cashflow .cf-line').getAttribute('class'),
    }));
    assert.equal(before.income, 'true');
    assert.match(before.line, /is-income/);
    await page.locator('[data-cashflow-series="spending"]').click();
    const after = await page.evaluate(() => ({
      income: document.querySelector('[data-cashflow-series="income"]').getAttribute('aria-pressed'),
      spending: document.querySelector('[data-cashflow-series="spending"]').getAttribute('aria-pressed'),
      line: document.querySelector('#dash-cashflow .cf-line').getAttribute('class'),
      readout: document.querySelector('#dash-cashflow .cf-scrub-readout').textContent,
    }));
    assert.equal(after.income, 'false');
    assert.equal(after.spending, 'true');
    assert.match(after.line, /is-spending/);
    assert.match(after.readout, /Spending €30\.00 vs €20\.00 previous/, 'the readout switches to real spending');
  } finally {
    await context.close();
  }
});

test('prefers-reduced-motion shows the final chart with no draw animation', async () => {
  const { context, page } = await openSeeded(1280, 900, { reducedMotion: 'reduce' });
  try {
    const state = await page.evaluate(() => {
      const line = document.querySelector('#dash-cashflow .cf-line');
      return {
        cls: line.getAttribute('class'),
        animation: getComputedStyle(line).animationName,
        d: line.getAttribute('d')?.length || 0,
      };
    });
    assert.doesNotMatch(state.cls, /is-draw/, 'no draw class is added with reduced motion');
    assert.equal(state.animation, 'none', 'no animation runs with reduced motion');
    assert.ok(state.d > 20, 'the final line is still drawn');
  } finally {
    await context.close();
  }
});

for (const [width, height, phone] of [[390, 844, true], [1280, 900, false]]) {
  test(`the cash flow card stays inside the viewport at ${width}px`, async () => {
    const { context, page } = await openSeeded(width, height, { phone });
    try {
      const fit = await page.evaluate(() => {
        const card = document.querySelector('#dash-cashflow');
        const r = card.getBoundingClientRect();
        const inside = el => {
          const b = el.getBoundingClientRect();
          return b.left >= r.left - 0.5 && b.right <= r.right + 0.5 && b.width > 0 && b.height > 0;
        };
        const scrub = document.querySelector('#dash-cashflow .cf-scrub');
        const chips = [...document.querySelectorAll('#dash-cashflow [data-cashflow-series]')];
        return {
          cardFits: card.scrollWidth <= card.clientWidth + 1,
          viewport: r.left >= 0 && r.right <= innerWidth + 0.5,
          scrubInside: inside(scrub),
          scrubHeight: scrub.getBoundingClientRect().height,
          chipsInside: chips.length === 2 && chips.every(inside),
        };
      });
      assert.equal(fit.cardFits, true, 'the card does not overflow horizontally');
      assert.equal(fit.viewport, true, 'the card stays in the viewport');
      assert.equal(fit.scrubInside, true, 'the scrubber stays inside the card');
      assert.ok(fit.scrubHeight >= 44, `the scrubber is a 44px touch target (${fit.scrubHeight}px)`);
      assert.equal(fit.chipsInside, true, 'both toggle chips stay inside the card');
      if (phone) {
        await page.locator('[data-cashflow-series="spending"]').tap();
        assert.equal(await page.evaluate(() => document.querySelector('[data-cashflow-series="spending"]').getAttribute('aria-pressed')), 'true', 'tapping a chip switches the series on the phone');
      }
    } finally {
      await context.close();
    }
  });
}
