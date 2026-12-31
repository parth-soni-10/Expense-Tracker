#!/usr/bin/env node
/**
 * Pins the first-modal latency budget on desktop and phone.
 *
 * Unlock the real app (seeded fixture, production PIN, frozen fixture month):
 *   1. A sync setup link opens the "Enable cloud sync?" confirm straight after
 *      unlock. It must be in the viewport, hit-testable and interactive within
 *      200 ms of the lock overlay leaving.
 *   2. On a normal unlock the first modal a user opens by tapping is the entry
 *      editor from a History row. It must be visible and hit-testable within
 *      200 ms of the row tap.
 *
 * These checks fail on the old `.swal2-container { position: relative }` build:
 * the confirm dialog rendered at the end of the document, below the fold.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { pbkdf2Sync, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const BUDGET_MS = 200;
const PIN = 'test4242';
const VIEWPORTS = [
  { name: 'desktop', viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
  { name: 'phone', viewport: { width: 390, height: 844 }, deviceScaleFactor: 1.75, isMobile: true, hasTouch: true },
];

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
  throw new Error('Could not load Playwright for the first-modal checks.');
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

// Shared in-page probe: stamps unlock, insertion and the first frame where the
// modal is on-screen and its primary button is the hit-test target.
function installProbe() {
  window.__fm = { tapAt: null, unlockAt: null, insertAt: null, visAt: null, modal: null, sawLock: false };
  document.addEventListener('click', ev => {
    const b = ev.target && ev.target.closest ? ev.target.closest('button') : null;
    if (window.__fm.tapAt === null && b && /^Unlock$/.test((b.textContent || '').trim())) window.__fm.tapAt = performance.now();
  }, true);
  const hitok = el => {
    if (!el || !el.isConnected) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 10 || r.height < 10) return false;
    if (r.bottom <= 0 || r.top >= innerHeight || r.right <= 0 || r.left >= innerWidth) return false;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) < 0.05) return false;
    const btns = [...el.querySelectorAll('button:not([disabled])')].filter(b => {
      if (b.offsetParent === null) return false;
      const r = b.getBoundingClientRect();
      return r.width >= 4 && r.height >= 4 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth;
    });
    const btn = btns.find(b => b.matches('.swal2-confirm, .btn-primary')) || btns[0];
    if (!btn) return false;
    const br = btn.getBoundingClientRect();
    if (br.bottom <= 0 || br.top >= innerHeight || br.right <= 0 || br.left >= innerWidth) return false;
    const hit = document.elementFromPoint(br.left + br.width / 2, br.top + br.height / 2);
    return !!(hit && el.contains(hit) && (hit === btn || btn.contains(hit)) && getComputedStyle(btn).pointerEvents !== 'none');
  };
  window.__fmHits = hitok;
  const tick = () => {
    try {
      const m = window.__fm;
      if (document.querySelector('.pin-lock')) m.sawLock = true;
      if (m.sawLock && m.unlockAt === null && !document.querySelector('.pin-lock') && !document.querySelector('.pin-lock-bg')) m.unlockAt = performance.now();
      const kind = window.__fmKind || 'auto';
      const el = kind === 'auto'
        ? document.querySelector('.swal2-popup')
        : document.querySelector('.modal-bg .modal:not(.pin-lock)');
      // Both modes are timed from the user's tap: the Unlock button for the
      // sync confirm, the History row for the entry editor.
      const start = m.tapAt;
      if (start !== null && m.insertAt === null && el) m.insertAt = performance.now();
      if (start !== null && m.visAt === null && el && hitok(el)) {
        m.visAt = performance.now();
        m.modal = el.getAttribute('aria-label') || (el.innerText || '').replace(/\s+/g, ' ').slice(0, 60);
      }
    } catch (e) { window.__fm.err = String(e && e.stack || e); }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

function shiftDate() {
  const realNow = Date.now.bind(Date);
  const offset = Date.parse('2026-10-13T12:00:00Z') - realNow();
  const RealDate = Date;
  class ShiftedDate extends RealDate {
    constructor(...a) { if (a.length === 0) super(realNow() + offset); else super(...a); }
    static now() { return realNow() + offset; }
  }
  window.Date = ShiftedDate;
}

async function seed(page) {
  await page.goto(`${base}/404.html`, { waitUntil: 'load', timeout: 60000 });
  const fixture = JSON.parse(readFileSync(join(root, 'scripts/fixtures/expense-tracker-v1.schema2.json'), 'utf8'));
  const salt = randomUUID();
  const hash = pbkdf2Sync(PIN, salt, 310000, 32, 'sha256').toString('hex');
  await page.evaluate(async raw => {
    const { saveState, validateState } = await import('/storage.js');
    saveState(validateState(JSON.parse(raw)));
  }, JSON.stringify(fixture));
  await page.evaluate(([k, v]) => localStorage.setItem(k, v), ['cents:privacySettings', JSON.stringify({ hash, salt, kdf: 'pbkdf2' })]);
}

async function unlock(page) {
  await page.locator('input[aria-label="PIN"]').waitFor({ timeout: 20000 });
  await page.locator('#splash').waitFor({ state: 'detached', timeout: 10000 }).catch(() => {});
  await page.waitForTimeout(80);
  await page.evaluate(pin => {
    const input = document.querySelector('input[aria-label="PIN"]');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, pin);
  }, PIN);
  await page.locator('.pin-lock button', { hasText: 'Unlock' }).click();
}

let server;
let base;
let browser;

before(async () => {
  server = await startServer();
  base = `http://127.0.0.1:${server.address().port}`;
  const { chromium } = await loadPlaywright();
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close().catch(() => {});
  server?.closeAllConnections?.();
  await new Promise(done => server?.close(done));
});

for (const vp of VIEWPORTS) {
  test(`the post-unlock sync confirm is visible and interactive within ${BUDGET_MS} ms on ${vp.name}`, async () => {
    const context = await browser.newContext({
      viewport: vp.viewport, deviceScaleFactor: vp.deviceScaleFactor,
      isMobile: vp.isMobile, hasTouch: vp.hasTouch, serviceWorkers: 'block',
    });
    try {
      await context.addInitScript(shiftDate);
      await context.addInitScript(installProbe);
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await seed(page);
      await page.goto(`${base}/?centsSync=password123`, { waitUntil: 'load', timeout: 60000 });
      await unlock(page);
      await page.waitForFunction(() => window.__fm.visAt !== null, null, { timeout: 5000 });
      const m = await page.evaluate(() => {
        const fm = window.__fm;
        const popup = document.querySelector('.swal2-popup');
        const r = popup.getBoundingClientRect();
        const btn = popup.querySelector('.swal2-confirm');
        const br = btn.getBoundingClientRect();
        const hit = document.elementFromPoint(br.left + br.width / 2, br.top + br.height / 2);
        return {
          unlockToVisibleMs: fm.unlockAt === null ? null : +(fm.visAt - fm.unlockAt).toFixed(1),
          tapToVisibleMs: +(fm.visAt - fm.tapAt).toFixed(1),
          unlockToInsertMs: +(fm.insertAt - fm.unlockAt).toFixed(1),
          modal: fm.modal, err: fm.err || null,
          inViewport: r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth,
          popupBox: { top: Math.round(r.top), bottom: Math.round(r.bottom), height: Math.round(r.height) },
          viewportHeight: innerHeight,
          hitConfirm: !!(hit && (hit === btn || btn.contains(hit))),
          containerPosition: getComputedStyle(popup.parentElement).position,
        };
      });
      assert.deepEqual(errors, []);
      assert.equal(m.err, null, `probe error: ${m.err}`);
      assert.match(m.modal, /Enable cloud sync\?/, `expected the sync confirm modal, got ${m.modal}`);
      assert.equal(m.containerPosition, 'fixed', 'the SweetAlert container must be a fixed overlay');
      assert.ok(m.inViewport, `the modal card must be in the viewport: ${JSON.stringify(m.popupBox)} in ${m.viewportHeight}px`);
      assert.ok(m.hitConfirm, 'the confirm button must be the hit-test target');
      assert.ok(m.tapToVisibleMs <= BUDGET_MS, `unlock tap to visible/interactive took ${m.tapToVisibleMs} ms (budget ${BUDGET_MS} ms); unlock-complete to visible ${m.unlockToVisibleMs} ms, insert ${m.unlockToInsertMs} ms`);
      // Prove it is interactive: a real pointer click on Enable closes the dialog.
      await page.locator('.swal2-confirm').click({ timeout: 3000 });
      await page.waitForFunction(() => !document.querySelector('.swal2-container'), null, { timeout: 5000 });
    } finally {
      await context.close();
    }
  });

  test(`the first user-opened modal (Edit entry from a History row) is visible and interactive within ${BUDGET_MS} ms on ${vp.name}`, async () => {
    const context = await browser.newContext({
      viewport: vp.viewport, deviceScaleFactor: vp.deviceScaleFactor,
      isMobile: vp.isMobile, hasTouch: vp.hasTouch, serviceWorkers: 'block',
    });
    try {
      await context.addInitScript(shiftDate);
      await context.addInitScript(installProbe);
      const page = await context.newPage();
      await seed(page);
      await page.goto(`${base}/#history`, { waitUntil: 'load', timeout: 60000 });
      await unlock(page);
      await page.locator('.history-row').first().waitFor({ timeout: 15000 });
      await page.waitForTimeout(600);
      await page.evaluate(() => {
        window.__fmKind = 'modal';
        window.__fm.tapAt = null;
        window.__fm.insertAt = null;
        window.__fm.visAt = null;
        window.__fm.modal = null;
        document.addEventListener('click', ev => {
          const t = ev.target;
          if (window.__fm.tapAt === null && t && t.closest && t.closest('.history-row')) window.__fm.tapAt = performance.now();
        }, true);
      });
      await page.locator('.history-row').first().click();
      await page.waitForFunction(() => window.__fm.visAt !== null, null, { timeout: 5000 });
      const m = await page.evaluate(() => {
        const fm = window.__fm;
        return {
          tapToVisibleMs: +(fm.visAt - fm.tapAt).toFixed(1),
          tapToInsertMs: +(fm.insertAt - fm.tapAt).toFixed(1),
          modal: fm.modal, err: fm.err || null,
        };
      });
      assert.equal(m.err, null, `probe error: ${m.err}`);
      assert.equal(m.modal, 'Edit entry');
      assert.ok(m.tapToVisibleMs <= BUDGET_MS, `tap to visible/interactive took ${m.tapToVisibleMs} ms (budget ${BUDGET_MS} ms), inserted at ${m.tapToInsertMs} ms`);
    } finally {
      await context.close();
    }
  });
}
