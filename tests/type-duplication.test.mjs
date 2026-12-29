#!/usr/bin/env node
/**
 * Real-browser and module checks for the type-duplication follow-up:
 *   1. Kit hidden-text rules stay inside each kit and share one block per kit.
 *   2. The 11 exact contextual focus rings are one declaration and still paint
 *      the same ring on every control.
 *   3. slide-commit.css uses the shared fadeIn keyframe, not its own sc-fade copy.
 *   4. All 27 modal backdrops use one helper; clicking outside still closes.
 *   5. The three month-name maps use one case-insensitive module.
 *   7. The date helpers use one shared module and the SW shell lists it.
 *
 * Each check fails on the code before its part.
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
const read = name => readFileSync(join(root, name), 'utf8');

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
  throw new Error('Could not load Playwright for the type-duplication checks.');
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
  '.wasm': 'application/wasm', '.txt': 'text/plain; charset=utf-8',
};
const headersSrc = read('_headers');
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
      if (!file.startsWith(root + sep) || !existsSync(file) || !statSync(file).isFile()) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('not found');
        return;
      }
      const body = readFileSync(file);
      res.writeHead(200, {
        'content-type': MIME[extname(file)] || 'application/octet-stream',
        'content-length': body.length, 'cache-control': 'no-store',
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
  fixture = JSON.parse(read('scripts/fixtures/expense-tracker-v1.schema2.json'));
});

after(async () => {
  await browser?.close().catch(() => {});
  server?.closeAllConnections?.();
  await new Promise(done => server?.close(done));
});

async function openSeeded(width = 390) {
  const context = await browser.newContext({ viewport: { width, height: 844 }, serviceWorkers: 'block' });
  const page = await context.newPage();
  await page.goto(`${base}/404.html`, { waitUntil: 'load' });
  await page.evaluate(async raw => {
    const { saveState, validateState } = await import('/storage.js');
    saveState(validateState(JSON.parse(raw)));
  }, JSON.stringify(fixture));
  await page.goto(`${base}/#dashboard`, { waitUntil: 'load' });
  await page.waitForFunction(() => !!window.__cents && (document.getElementById('app')?.children.length || 0) > 0, null, { timeout: 20000 });
  await page.waitForFunction(() => !document.getElementById('splash'), null, { timeout: 15000 });
  await page.waitForTimeout(400);
  return { context, page };
}

test('1. kit visually-hidden rules are shared inside each kit, not across kits', async () => {
  const inlineTable = read('inline-table.css');
  const stepper = read('stepper.css');
  assert.equal((inlineTable.match(/position:\s*absolute;/g) || []).length, 1, 'inline-table keeps one hidden block for label and live');
  assert.match(inlineTable, /\.it-label,\s*\n\.it-live\s*\{/);
  assert.match(stepper, /\.stp-sr,\s*\n\.stp-native\s*\{/);
  assert.equal((stepper.match(/position:\s*absolute\s*!important;/g) || []).length, 1, 'stepper shares its hidden base block');
  for (const file of ['slide-commit.css', 'timeline-calendar.css', 'analytics-chart.css', 'inline-menu.css', 'time-undo.css']) {
    assert.match(read(file), /position:\s*absolute;/, `${file} keeps its own hidden rule so the kit stays independent`);
  }

  const { context, page } = await openSeeded(390);
  const hidden = await page.evaluate(() => {
    const probe = document.createElement('div');
    probe.style.cssText = 'position:fixed;left:-9999px;top:0;';
    const classes = ['it-label', 'it-live', 'stp-sr', 'stp-native'];
    for (const c of classes) { const s = document.createElement('span'); s.className = c; s.textContent = 'x'; probe.appendChild(s); }
    document.body.appendChild(probe);
    const out = {};
    for (const c of classes) {
      const el = probe.querySelector('.' + c); const cs = getComputedStyle(el); const r = el.getBoundingClientRect();
      out[c] = { position: cs.position, w: r.width, h: r.height, clipPath: cs.clipPath, clip: cs.clip, opacity: cs.opacity, pe: cs.pointerEvents, border: cs.border, padding: cs.padding };
    }
    probe.remove();
    return out;
  });
  for (const c of ['it-label', 'it-live']) {
    assert.equal(hidden[c].position, 'absolute');
    assert.deepEqual([hidden[c].w, hidden[c].h], [1, 1]);
    assert.equal(hidden[c].clipPath, 'inset(50%)');
    assert.equal(hidden[c].border, '0px none rgb(22, 23, 18)');
    assert.equal(hidden[c].padding, '0px');
  }
  assert.equal(hidden['stp-sr'].clip, 'rect(0px, 0px, 0px, 0px)');
  assert.equal(hidden['stp-native'].clip, 'rect(0px, 0px, 0px, 0px)');
  assert.equal(hidden['stp-native'].opacity, '0');
  assert.equal(hidden['stp-native'].pe, 'none');
  await context.close();
});

test('2. the exact focus rings are one declaration and paint the same at every width', async () => {
  const css = read('styles.css');
  const declarations = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/\{([^{}]*)\}/g)]
    .filter(m => /outline:\s*2px solid var\(--accent\)/.test(m[1]) && /outline-offset:\s*2px/.test(m[1]))
    .length;
  assert.equal(declarations, 1, 'the 11 exact focus-ring rules share one declaration');
  const selectors = ['quick-chip', 'dash-side-link', 'dash-side-toggle', 'dash-segmented-item', 'dash-context-btn', 'dash-pill-tab', 'dash-filter-btn', 'notif-trigger', 'refresh-trigger', 'undo-menu-item', 'heat-cell', 'stat-info-btn', 'menu-trigger', 'menu-back', 'menu-close', 'menu-row'];
  for (const cls of selectors) assert.ok(css.includes(`.${cls}:focus-visible`), `${cls} stays in the shared focus group`);

  const { context, page } = await openSeeded(390);
  await page.evaluate(selectors => {
    const panel = document.createElement('div');
    panel.id = 'focus-probe';
    panel.style.cssText = 'position:fixed;left:0;top:0;z-index:999999;background:#fff;padding:4px;display:flex;flex-wrap:wrap;gap:3px;max-width:100vw;';
    for (const cls of selectors) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = cls; b.textContent = cls;
      b.style.cssText = 'position:relative;min-width:20px;min-height:20px;font-size:9px;padding:1px;display:inline-flex!important;';
      panel.appendChild(b);
    }
    document.body.appendChild(panel);
  }, selectors);

  await page.keyboard.press('Tab');
  for (const width of [320, 360, 390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await page.waitForTimeout(100);
    for (const cls of selectors) {
      await page.evaluate(c => document.querySelector('#focus-probe .' + c).focus(), cls);
      await page.waitForTimeout(220);
      const ring = await page.evaluate(c => {
        const el = document.querySelector('#focus-probe .' + c); const cs = getComputedStyle(el);
        return { focused: document.activeElement === el, style: cs.outlineStyle, width: cs.outlineWidth, color: cs.outlineColor, offset: cs.outlineOffset, opacity: cs.opacity };
      }, cls);
      assert.equal(ring.focused, true, `${cls} takes focus at ${width}px`);
      assert.deepEqual({ style: ring.style, width: ring.width, color: ring.color, offset: ring.offset }, { style: 'solid', width: '2px', color: 'rgb(21, 122, 74)', offset: '2px' }, `${cls} ring at ${width}px`);
      if (cls === 'stat-info-btn') assert.equal(ring.opacity, '1', 'stat-info-btn keeps its focus opacity');
    }
  }
  await context.close();
});

test('3. slide-commit.css uses the shared fadeIn keyframe sheet', async () => {
  const shared = read('motion-keyframes.css');
  const slide = read('slide-commit.css');
  const styles = read('styles.css');
  assert.match(shared, /@keyframes fadeIn\s*\{/);
  assert.match(slide, /animation:\s*fadeIn 180ms ease-out both/);
  assert.ok(!/@keyframes\s+sc-fade\s*\{/.test(slide), 'sc-fade copy is gone');
  assert.ok(!/@keyframes\s+fadeIn\b/.test(styles), 'fadeIn has one definition');
  assert.match(read('index.html'), /href="motion-keyframes\.css"[^>]*data-async-css/);

  const { context, page } = await openSeeded(390);
  const state = await page.evaluate(() => {
    const el = document.createElement('div'); el.className = 'sc-scrim'; document.body.appendChild(el);
    const cs = getComputedStyle(el);
    const out = { animationName: cs.animationName, duration: cs.animationDuration, timing: cs.animationTimingFunction, fill: cs.animationFillMode };
    el.remove();
    const sheets = [...document.querySelectorAll('link[rel="stylesheet"]')].map(l => l.getAttribute('href'));
    return { ...out, sheets, keyframeFound: [...document.styleSheets].some(s => { try { return [...s.cssRules].some(r => r.type === CSSRule.KEYFRAMES_RULE && r.name === 'fadeIn'); } catch { return false; } }) };
  });
  assert.equal(state.animationName, 'fadeIn');
  assert.equal(state.duration, '0.18s');
  assert.equal(state.timing, 'ease-out');
  assert.equal(state.fill, 'both');
  assert.ok(state.sheets.includes('motion-keyframes.css'));
  assert.equal(state.keyframeFound, true);
  await context.close();
});

test('4. all 27 modal backdrops use one helper and backdrop clicks close', async () => {
  const files = ['app.js', 'screen-history.js', 'insights.js', 'tesco.js', 'bank-import.js', 'receipt-ocr.js'];
  let calls = 0;
  for (const file of files) {
    const src = read(file);
    assert.ok(!src.includes("class: 'modal-bg', onClick"), `${file} has no inline backdrop literal`);
    calls += (src.match(/modalBackdrop\(\(\) => close\)/g) || []).length;
  }
  assert.equal(calls, 27, 'all 27 dialogs call the helper');
  const app = read('app.js');
  assert.match(app, /function modalBackdrop\(lateClose\)/);
  assert.match(app, /modalBackdrop, methodLabel/);

  const { context, page } = await openSeeded(390);
  await page.evaluate(async () => { const mod = await import('/app.js'); mod.openSettings(); });
  await page.waitForSelector('.modal[aria-label="Settings"]');
  const settingsClose = await page.evaluate(() => {
    const bg = document.querySelector('.modal-bg');
    bg.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    return !document.querySelector('.modal[aria-label="Settings"]');
  });
  assert.equal(settingsClose, true, 'clicking the Settings backdrop closes it');

  await page.evaluate(async () => { const mod = await import('/app.js'); mod.openAppMenu(); });
  await page.waitForSelector('.menu-row');
  await page.locator('.menu-row').filter({ hasText: 'Data' }).click();
  await page.waitForSelector('.menu-row:has-text("Import bank statement")');
  await page.locator('.menu-row').filter({ hasText: 'Import bank statement' }).click();
  await page.waitForSelector('.modal[aria-label="Import bank statement"]', { timeout: 15000 });
  const bankClose = await page.evaluate(() => {
    const bg = document.querySelector('.modal-bg');
    bg.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    return !document.querySelector('.modal[aria-label="Import bank statement"]');
  });
  assert.equal(bankClose, true, 'clicking the deferred bank-import backdrop closes it');
  await context.close();
});

test('5. the month-name maps share one case-insensitive module', async () => {
  const bank = read('bank-import.js');
  const tesco = read('tesco.js');
  const receipt = read('receipt-ocr.js');
  assert.ok(!/const MONTHS\s*=\s*\{/.test(bank), 'bank-import has no local month map');
  assert.ok(!/const MONTH_INDEX\s*=\s*\{/.test(tesco), 'tesco has no local month map');
  assert.ok(!/const MONTHS\s*=\s*\{/.test(receipt), 'receipt-ocr has no local month map');
  const { monthIndex } = await import('../months.js');
  assert.equal(monthIndex('JAN'), 1);
  assert.equal(monthIndex('jan'), 1);
  assert.equal(monthIndex('September'), 9);
  assert.equal(monthIndex('SPET'), undefined);
  assert.equal(monthIndex(''), undefined);
  const { bankDate } = await import('../bank-import.js');
  assert.equal(bankDate('12 Sep 2026'), '2026-09-12');
  assert.equal(bankDate('Sep 12, 2026'), '2026-09-12');
  const { receiptDate } = await import('../receipt-ocr.js');
  assert.equal(receiptDate('DATE 12/09/2026'), '2026-09-12');
  assert.ok(read('sw.js').includes("'/months.js'"), 'SW shell warms the month module');
});

test('7. date helpers share dates.js and the SW shell lists it', async () => {
  const { pad2, isoLocal, todayIso } = await import('../dates.js');
  assert.equal(pad2(3), '03');
  assert.equal(pad2(12), '12');
  assert.equal(isoLocal(new Date(2026, 8, 5)), '2026-09-05');
  assert.match(todayIso(), /^\d{4}-\d{2}-\d{2}$/);
  const tescoPay = await import('../tesco-pay.js');
  assert.equal(tescoPay.pad2, pad2);
  assert.equal(tescoPay.isoLocal, isoLocal);
  assert.equal(tescoPay.todayIso, todayIso);
  assert.ok(!/const pad2\s*=/.test(read('dashboard-data.js')), 'dashboard-data imports pad2');
  assert.ok(!/const pad2\s*=/.test(read('receipt-ocr.js')), 'receipt-ocr imports pad2');
  assert.ok(!/todayKey/.test(read('receipt-ocr.js')), 'receipt-ocr uses todayIso');
  assert.ok(read('sw.js').includes("'/dates.js'"), 'SW shell warms the date module');
});
