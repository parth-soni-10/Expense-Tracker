#!/usr/bin/env node
/**
 * Real-browser checks for the reverted dashboard cash-flow chart.
 *
 * Seeds the fixture with real entries around today:
 *   - today:       income €120 and spending €30
 *   - 30 days ago: income €100 and spending €20 (inside 6m, outside 30d)
 *
 * Checks:
 *   1. The chart is the old two-curve chart again: both real lines, two dashed
 *      averages, no previous-period line, no draw animation, and round y-axis
 *      ticks (not thirds of an odd maximum).
 *   2. Hover/focus and the scrubber show real dates and both real amounts.
 *   3. The Income / Spending chips show and hide each curve, never both off.
 *   4. 30d / 6w / 6m / 12m stay working on real data, including round ticks on 6m.
 *   5. 390 px and 1440 px fit inside the card, with 44 px touch targets.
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

async function openSeeded(width = 1440, height = 900, { phone = false, reducedMotion = 'no-preference' } = {}) {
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
      { id: 'cf-older-in', date: daysAgo(30), type: 'credit', category: 'misc', details: 'Pay earlier', amount: 100, method: 'AIB', note: '', createdAt: at },
      { id: 'cf-older-out', date: daysAgo(30), type: 'expense', category: 'gro', details: 'Shop earlier', amount: 20, method: 'AIB', note: '', createdAt: at },
    ];
    const { saveState, validateState } = await import('/storage.js');
    saveState(validateState(state));
  }, JSON.stringify(fixture));
  await page.goto(`${base}/#dashboard`, { waitUntil: 'load' });
  await page.waitForFunction(() => !!window.__cents && !document.getElementById('splash'), null, { timeout: 25000 });
  await page.waitForSelector('#dash-cashflow .cf-line', { timeout: 15000 });
  return { context, page };
}

test('the chart is the old two-curve chart with round y-axis ticks and no draw animation', async () => {
  const { context, page } = await openSeeded();
  try {
    const state = await page.evaluate(() => {
      const card = document.querySelector('#dash-cashflow');
      const income = card.querySelector('.cf-line.is-income');
      const spending = card.querySelector('.cf-line.is-spending');
      return {
        period: card.querySelector('[data-cashflow-period][aria-checked="true"]')?.textContent,
        incomePath: income?.getAttribute('d')?.length || 0,
        spendingPath: spending?.getAttribute('d')?.length || 0,
        incomeAnimation: income ? getComputedStyle(income).animationName : '',
        prevLines: card.querySelectorAll('.cf-prev-line').length,
        drawLines: card.querySelectorAll('.cf-line.is-draw').length,
        pathLength: card.querySelector('.cf-line')?.getAttribute('pathLength'),
        ticks: [...card.querySelectorAll('.cf-axis')].filter(el => !el.classList.contains('cf-x-label')).map(el => el.textContent),
        avgLines: [...card.querySelectorAll('.cf-avg-line')].map(el => el.getAttribute('class')),
        avgLegend: card.querySelector('.dash-cf-avg')?.textContent,
        summary: card.querySelector('.dash-cf-summary')?.textContent,
      };
    });
    assert.equal(state.period, '30d', 'the chart still opens on the 30d daily view');
    assert.ok(state.incomePath > 20, 'the income line has a real smooth path');
    assert.ok(state.spendingPath > 20, 'the spending line has a real smooth path');
    assert.equal(state.incomeAnimation, 'none', 'the line no longer animates in');
    assert.equal(state.prevLines, 0, 'the previous-period line is gone');
    assert.equal(state.drawLines, 0, 'no draw class is applied');
    assert.equal(state.pathLength, null, 'no pathLength is added for an animation');
    assert.deepEqual(state.ticks, ['€150', '€100', '€50', '€0'], 'the y-axis uses round steps for a €120 maximum');
    assert.equal(state.avgLines.length, 2, 'both series have a dashed average line');
    assert.match(state.avgLines[0], /is-income/);
    assert.match(state.avgLines[1], /is-spending/);
    assert.match(state.avgLegend, /Dashed = average per day/, 'the average legend states the unit');
    assert.match(state.avgLegend, /Income €4\.00/);
    assert.match(state.avgLegend, /Spending €1\.00/);
    assert.equal(state.summary, 'Income €120.00, spending €30.00', 'the summary sentence uses the real totals');
  } finally {
    await context.close();
  }
});

test('hover, focus and the scrubber show real dates and both amounts', async () => {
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
    assert.doesNotMatch(tip.text, /previous/i, 'the tooltip no longer shows a previous-period row');
    assert.match(tip.text, /\d+ [A-Z][a-z]{2}/, 'the tooltip carries a real date');
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => document.querySelector('#dash-cashflow .cf-tip').classList.contains('is-visible')), false, 'Escape hides the readout');

    const scrubState = await page.evaluate(() => {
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
    assert.match(scrubState.readout, /^\d+ [A-Z][a-z]{2}: income €0\.00, spending €0\.00$/, 'the scrubber readout has a real date and both real amounts');
    assert.equal(scrubState.valueText, scrubState.readout, 'the range input exposes the same readout');
    assert.match(scrubState.tip, /\d+ [A-Z][a-z]{2}/, 'scrubbing opens the tooltip on that day');
    assert.equal(scrubState.cursor, 'visible', 'scrubbing shows the cursor line');
  } finally {
    await context.close();
  }
});

test('the Income and Spending chips show and hide each curve and never hide both', async () => {
  const { context, page } = await openSeeded();
  try {
    const state = () => page.evaluate(() => ({
      incomeOn: document.querySelector('[data-cashflow-series="income"]').getAttribute('aria-pressed'),
      spendingOn: document.querySelector('[data-cashflow-series="spending"]').getAttribute('aria-pressed'),
      incomeLine: !!document.querySelector('#dash-cashflow .cf-line.is-income'),
      spendingLine: !!document.querySelector('#dash-cashflow .cf-line.is-spending'),
    }));
    assert.deepEqual(await state(), { incomeOn: 'true', spendingOn: 'true', incomeLine: true, spendingLine: true }, 'both curves start visible');
    await page.locator('[data-cashflow-series="spending"]').click();
    assert.deepEqual(await state(), { incomeOn: 'true', spendingOn: 'false', incomeLine: true, spendingLine: false }, 'the Spending chip hides only the spending curve');
    await page.locator('[data-cashflow-series="spending"]').click();
    assert.deepEqual(await state(), { incomeOn: 'true', spendingOn: 'true', incomeLine: true, spendingLine: true }, 'the Spending chip brings it back');
    await page.locator('[data-cashflow-series="income"]').click();
    assert.deepEqual(await state(), { incomeOn: 'false', spendingOn: 'true', incomeLine: false, spendingLine: true }, 'the Income chip hides only the income curve');
    await page.locator('[data-cashflow-series="spending"]').click();
    assert.deepEqual(await state(), { incomeOn: 'false', spendingOn: 'true', incomeLine: false, spendingLine: true }, 'the last visible curve cannot be hidden');
  } finally {
    await context.close();
  }
});

test('the 30d / 6w / 6m / 12m periods stay working on real data with round ticks', async () => {
  const { context, page } = await openSeeded();
  try {
    for (const id of ['6w', '6m', '12m', '30d']) {
      await page.locator(`[data-cashflow-period="${id}"]`).click();
      await page.waitForTimeout(150);
      const state = await page.evaluate(() => {
        const card = document.querySelector('#dash-cashflow');
        return {
          checked: [...card.querySelectorAll('[data-cashflow-period]')].filter(b => b.getAttribute('aria-checked') === 'true').map(b => b.dataset.cashflowPeriod),
          lines: card.querySelectorAll('.cf-line').length,
          ticks: [...card.querySelectorAll('.cf-axis')].filter(el => !el.classList.contains('cf-x-label')).map(el => el.textContent),
          summary: card.querySelector('.dash-cf-summary')?.textContent,
          hash: location.hash,
        };
      });
      assert.deepEqual(state.checked, [id], `${id} is the one checked period`);
      assert.equal(state.lines, 2, `${id} draws both real curves`);
      assert.match(state.summary, /^Income €\d/, `${id} keeps a real summary sentence`);
      if (id === '6m') {
        assert.deepEqual(state.ticks, ['€300', '€200', '€100', '€0'], '6m ticks are round for the real €220 maximum');
        assert.match(state.summary, /Income €220\.00, spending €50\.00/);
        assert.equal(state.hash, '#dashboard?period=6m');
      }
      if (id === '30d') assert.equal(state.hash, '#dashboard');
    }
  } finally {
    await context.close();
  }
});

for (const [width, height, phone] of [[390, 844, true], [1440, 900, false]]) {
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
          pageFits: document.documentElement.scrollWidth <= innerWidth,
          viewport: r.left >= 0 && r.right <= innerWidth + 0.5,
          scrubInside: inside(scrub),
          scrubHeight: scrub.getBoundingClientRect().height,
          chipsInside: chips.length === 2 && chips.every(inside),
        };
      });
      assert.equal(fit.cardFits, true, 'the card does not overflow horizontally');
      assert.equal(fit.pageFits, true, 'the page does not overflow horizontally');
      assert.equal(fit.viewport, true, 'the card stays in the viewport');
      assert.equal(fit.scrubInside, true, 'the scrubber stays inside the card');
      assert.ok(fit.scrubHeight >= 44, `the scrubber is a 44px touch target (${fit.scrubHeight}px)`);
      assert.equal(fit.chipsInside, true, 'both toggle chips stay inside the card');
      if (phone) {
        await page.locator('[data-cashflow-series="spending"]').tap();
        assert.equal(await page.evaluate(() => document.querySelector('[data-cashflow-series="spending"]').getAttribute('aria-pressed')), 'false', 'tapping the Spending chip hides the curve on the phone');
        await page.locator('[data-cashflow-series="spending"]').tap();
        assert.equal(await page.evaluate(() => document.querySelector('[data-cashflow-series="spending"]').getAttribute('aria-pressed')), 'true', 'tapping it again brings the curve back');
      }
    } finally {
      await context.close();
    }
  });
}
