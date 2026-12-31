#!/usr/bin/env node
/**
 * Real-browser check for the bottom toast pill (Parth's 27 Dec finding: the
 * dark notice used to sit at the top and cover the page and tabs). Runs in
 * Chromium under the production CSP from _headers, with the frozen fixture.
 *
 * Checked at phone (390x844) and desktop (1280x900):
 *   - the toast stack is fixed to the bottom half of the viewport, inside the
 *     viewport and centred in the content column on desktop;
 *   - on the phone it clears the bottom tab bar instead of covering it;
 *   - the Undo button is visible, reachable and works;
 *   - two toasts stack above each other without overlap (newest at the bottom).
 * And at 390px:
 *   - a plain toast still auto-dismisses after 2.2s and one with Undo after 5s.
 *
 * Run: node --test tests/toast-position.test.mjs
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
  throw new Error('Could not load Playwright for the toast position checks.');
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

async function openSeeded(width, height, phone) {
  const context = await browser.newContext({
    viewport: { width, height },
    ...(phone ? { isMobile: true, hasTouch: true } : {}),
    serviceWorkers: 'block',
  });
  const page = await context.newPage();
  await page.goto(`${base}/404.html`, { waitUntil: 'load' });
  await page.evaluate(async raw => {
    const { saveState, validateState } = await import('/storage.js');
    saveState(validateState(JSON.parse(raw)));
  }, JSON.stringify(fixture));
  await page.goto(`${base}/#dashboard`, { waitUntil: 'load' });
  await page.waitForFunction(() => !!window.__cents && !document.getElementById('splash'), null, { timeout: 25000 });
  await page.waitForTimeout(350);
  // The fixture's boot can raise its own toast; start each case clean.
  await page.evaluate(() => { document.querySelector('.toast-host')?.remove(); });
  return { context, page };
}

const measure = page => page.evaluate(() => {
  const rect = el => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height };
  };
  const hits = el => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return !!hit && (hit === el || el.contains(hit));
  };
  const undoEl = document.querySelector('.toast-undo');
  const tabs = [...document.querySelectorAll('.bottom-tab')];
  return {
    innerWidth, innerHeight,
    host: rect(document.querySelector('.toast-host')),
    toasts: [...document.querySelectorAll('.toast')].map(rect),
    undo: rect(undoEl),
    undoHit: hits(undoEl),
    tabbar: rect(document.querySelector('.bottom-tab-bar')),
    tabsHit: tabs.length > 0 && tabs.every(hits),
  };
});

for (const [width, height, phone] of [[390, 844, true], [1280, 900, false]]) {
  test(`toast sits at the bottom, clears the tab bar and stacks at ${width}px`, async () => {
    const { context, page } = await openSeeded(width, height, phone);
    try {
      await page.evaluate(() => {
        window.__toastUndone = false;
        window.__cents.toast('Gift card loaded - transfer created from your description.', () => { window.__toastUndone = true; }, 'Undo');
      });
      await page.waitForSelector('.toast');
      const one = await measure(page);
      assert.ok(one.host.top > one.innerHeight / 2, `toast sits in the bottom half (host top ${one.host.top} of ${one.innerHeight})`);
      assert.ok(one.host.bottom <= one.innerHeight + 0.5, `toast stays inside the viewport (bottom ${one.host.bottom} of ${one.innerHeight})`);
      if (phone) {
        assert.ok(one.tabbar.width > 0 && one.tabbar.height > 0, 'the bottom tab bar is visible on the phone');
        assert.ok(one.host.bottom <= one.tabbar.top, `toast clears the bottom tab bar (toast bottom ${one.host.bottom}, tab bar top ${one.tabbar.top})`);
        assert.equal(one.tabsHit, true, 'every bottom nav tab is still hit-testable while the toast is up');
        assert.ok(one.undo.width >= 44 && one.undo.height >= 44, `Undo has a 44px touch target on the phone (${one.undo.width}x${one.undo.height})`);
      } else {
        assert.ok(!one.tabbar || one.tabbar.width === 0, 'no bottom tab bar on desktop');
        const centre = one.host.left + one.host.width / 2;
        assert.ok(Math.abs(centre - (one.innerWidth / 2 + 130)) <= 1, `toast is centred in the content column (centre ${centre})`);
        assert.ok(one.host.left >= 268, `toast clears the 236px sidebar (left ${one.host.left})`);
      }
      assert.ok(one.undo && one.undo.width > 0 && one.undo.height > 0, 'Undo button has a real hit box');
      assert.ok(one.undo.top >= one.toasts[0].top && one.undo.bottom <= one.toasts[0].bottom + 0.5
        && one.undo.left >= one.toasts[0].left && one.undo.right <= one.toasts[0].right + 0.5, 'Undo button sits inside the toast');
      assert.ok(one.undo.top >= 0 && one.undo.bottom <= one.innerHeight, 'Undo button is inside the viewport');
      assert.equal(one.undoHit, true, 'Undo button is hit-testable at its centre');

      await page.locator('.toast-undo').click();
      await page.waitForFunction(() => !document.querySelector('.toast'), null, { timeout: 2000 });
      assert.equal(await page.evaluate(() => window.__toastUndone), true, 'Undo button runs its action');
      assert.equal(await page.evaluate(() => !!document.querySelector('.toast-host')), false, 'empty host is removed');

      await page.evaluate(() => {
        window.__cents.toast('First notice.');
        window.__cents.toast('Second notice while the first is still up.', () => {}, 'Undo');
      });
      await page.waitForFunction(() => document.querySelectorAll('.toast').length === 2, null, { timeout: 2000 });
      await page.waitForTimeout(120);
      const two = await measure(page);
      const [first, second] = two.toasts;
      assert.equal(two.toasts.length, 2, 'both toasts are shown');
      assert.ok(second.top >= first.bottom, `second toast stacks above the first without overlap (first bottom ${first.bottom}, second top ${second.top})`);
      assert.ok(first.top >= 0 && second.bottom <= two.innerHeight, 'both toasts stay inside the viewport');
      assert.ok(two.host.bottom <= (phone ? two.tabbar.top : two.innerHeight), 'the stack still clears the bottom edge');
      assert.ok(two.toasts.every(t => t.left >= 0 && t.right <= two.innerWidth + 0.5), 'no toast overflows sideways');
      if (phone) assert.equal(two.tabsHit, true, 'the bottom nav stays hit-testable with two toasts up');
      assert.equal(two.undoHit, true, 'Undo on the second toast is hit-testable');
    } finally {
      await context.close();
    }
  });
}

test('toast still auto-dismisses with the 2.2s plain and 5s Undo defaults', async () => {
  const { context, page } = await openSeeded(390, 844, true);
  try {
    await page.evaluate(() => { window.__cents.toast('Plain notice.'); });
    await page.waitForSelector('.toast');
    assert.equal(await page.evaluate(() => !!document.querySelector('.toast .toast-undo')), false, 'plain toast has no Undo');
    await page.waitForTimeout(1200);
    assert.equal(await page.evaluate(() => document.querySelectorAll('.toast').length), 1, 'plain toast is still visible after 1.2s');
    await page.waitForFunction(() => !document.querySelector('.toast'), null, { timeout: 2000 });
    assert.equal(await page.evaluate(() => !!document.querySelector('.toast-host')), false, 'plain toast is gone after 2.2s');

    await page.evaluate(() => { window.__cents.toast('Undo notice.', () => {}, 'Undo'); });
    await page.waitForSelector('.toast');
    await page.waitForTimeout(2600);
    assert.equal(await page.evaluate(() => document.querySelectorAll('.toast').length), 1, 'Undo toast is still visible after 2.6s');
    await page.waitForFunction(() => !document.querySelector('.toast'), null, { timeout: 4000 });
    assert.equal(await page.evaluate(() => !!document.querySelector('.toast-host')), false, 'Undo toast is gone after 5s');
  } finally {
    await context.close();
  }
});
