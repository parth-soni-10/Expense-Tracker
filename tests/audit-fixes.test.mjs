#!/usr/bin/env node
/**
 * Regression checks for the 16 fixes from the 35-point audit.
 * Each test fails on the code before its fix and passes after it.
 * Real Chromium, served with _headers' CSP and Permissions-Policy.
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
  throw new Error('Could not load Playwright for the audit checks.');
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
let heavy;

before(async () => {
  server = await startServer();
  base = `http://127.0.0.1:${server.address().port}`;
  const { chromium } = await loadPlaywright();
  browser = await chromium.launch();
  fixture = JSON.parse(readFileSync(join(root, 'scripts/fixtures/expense-tracker-v1.schema2.json'), 'utf8'));
  const d = new Date();
  const iso = (offset) => {
    const x = new Date(d.getFullYear(), d.getMonth(), d.getDate() + offset);
    return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
  };
  heavy = JSON.parse(JSON.stringify(fixture));
  heavy.entries.push({
    id: 'audit-long-recent', createdAt: '2026-12-29T00:00:00.000Z', date: iso(0),
    type: 'expense', category: 'fixcat',
    details: 'Very long recent transaction title that should wrap instead of clipping on a narrow phone',
    amount: 9.99, method: 'FXM', note: '',
  });
  heavy.entries.push({
    id: 'audit-second-recent', createdAt: '2026-12-29T00:00:00.000Z', date: iso(-1),
    type: 'expense', category: 'fixcat', details: 'Second recent row', amount: 4.5, method: 'FXM', note: '',
  });
  // Keep both next dates inside the current month so the dashboard's
  // Recurring card lists them on the last days of a month as well.
  const inMonth = (offset) => {
    const x = new Date(d.getFullYear(), d.getMonth(), d.getDate() + offset);
    return x.getMonth() === d.getMonth() ? iso(offset) : iso(0);
  };
  const billDate = inMonth(1);
  const incomeDate = inMonth(2);
  heavy.settings.recurring = [
    { id: 'audit-rec-bill', details: 'Monthly apartment rent and utilities payment with a very long description', amount: 1200, category: 'misc', method: 'AIB', type: 'expense', frequency: 'monthly', dayOfMonth: Number(billDate.slice(8)), nextDate: billDate, note: '' },
    { id: 'audit-rec-income', details: 'Freelance design invoice payment from a very long client company name', amount: 800, category: 'misc', method: 'AIB', type: 'credit', frequency: 'monthly', dayOfMonth: Number(incomeDate.slice(8)), nextDate: incomeDate, note: '' },
  ];
});

after(async () => {
  await browser?.close().catch(() => {});
  server?.closeAllConnections?.();
  await new Promise(done => server?.close(done));
});

async function newContext({ width = 320, height = 800, touch = true, collect } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch, serviceWorkers: 'block' });
  if (collect) context.__collect = collect;
  return context;
}

async function openSeeded(context, hash, data = fixture) {
  const page = await context.newPage();
  await page.goto(`${base}/404.html`, { waitUntil: 'load' });
  await page.evaluate(async raw => {
    const { saveState, validateState } = await import('/storage.js');
    saveState(validateState(JSON.parse(raw)));
  }, JSON.stringify(data));
  await page.goto(`${base}/${hash}`, { waitUntil: 'load' });
  await page.waitForFunction(() => !!window.__cents && (document.getElementById('app')?.children.length || 0) > 0, null, { timeout: 20000 });
  await page.waitForFunction(() => !document.getElementById('splash'), null, { timeout: 15000 });
  await page.waitForTimeout(400);
  return page;
}

async function activeInfo(page) {
  return page.evaluate(() => {
    const el = document.activeElement || document.body;
    return { tag: el.tagName, isBody: el === document.body, cls: typeof el.className === 'string' ? el.className : '', id: el.id || '' };
  });
}

async function failStateWrite(page) {
  await page.evaluate(() => {
    window.__origSetItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === 'expense-tracker:v1') throw new DOMException('quota', 'QuotaExceededError');
      return window.__origSetItem.call(this, key, value);
    };
  });
}

async function restoreStateWrite(page) {
  await page.evaluate(() => { if (window.__origSetItem) Storage.prototype.setItem = window.__origSetItem; });
}

async function toastTexts(page) {
  return page.evaluate(() => [...document.querySelectorAll('.toast')].map(t => t.textContent.replace(/\s+/g, ' ').trim()));
}

test('1. chart hit columns are at least 44 px at 320 px', async () => {
  const ctx = await newContext();
  const page = await openSeeded(ctx, '#dashboard');
  await page.waitForSelector('.cf-hit rect', { timeout: 15000 });
  const rects = await page.evaluate(() => [...document.querySelectorAll('.cf-hit rect')].map(r => {
    const b = r.getBoundingClientRect();
    return { w: b.width, h: b.height };
  }));
  assert.ok(rects.length >= 6, 'six chart hit columns render');
  for (const r of rects) {
    assert.ok(r.w >= 44, `hit column width ${r.w} is at least 44px`);
    assert.ok(r.h >= 44, `hit column height ${r.h} is at least 44px`);
  }
  await ctx.close();
});

test('2. Tesco week input is at least 44 px at 320 px', async () => {
  const ctx = await newContext();
  const page = await openSeeded(ctx, '#tesco');
  await page.waitForSelector('.tesco-weekno', { timeout: 15000 });
  const box = await page.evaluate(() => {
    const b = document.querySelector('.tesco-weekno').getBoundingClientRect();
    return { w: b.width, h: b.height };
  });
  assert.ok(box.w >= 44, `week input width ${box.w} is at least 44px`);
  assert.ok(box.h >= 44, `week input height ${box.h} is at least 44px`);
  await ctx.close();
});

test('3. Tesco Edit and Delete buttons are at least 44 px at 320 px', async () => {
  const ctx = await newContext();
  const page = await openSeeded(ctx, '#tesco');
  await page.waitForSelector('.tesco-edit', { timeout: 15000 });
  const boxes = await page.evaluate(() => ['.tesco-edit', '.tesco-del'].map(sel => {
    const b = document.querySelector(sel).getBoundingClientRect();
    return { sel, w: b.width, h: b.height };
  }));
  for (const b of boxes) {
    assert.ok(b.w >= 44, `${b.sel} width ${b.w} is at least 44px`);
    assert.ok(b.h >= 44, `${b.sel} height ${b.h} is at least 44px`);
  }
  await ctx.close();
});

test('4. Settings checkbox label is at least 44 px tall at 320 px', async () => {
  const ctx = await newContext();
  const page = await openSeeded(ctx, '#dashboard');
  const box = await page.evaluate(async () => {
    const app = await import('/app.js');
    app.openSettings();
    await new Promise(r => setTimeout(r, 500));
    const label = [...document.querySelectorAll('.modal label')].find(l => l.textContent.includes('Manager pay on by default'));
    const b = label?.getBoundingClientRect();
    document.querySelector('.modal-bg button[aria-label="Close"]')?.click();
    return b ? { w: b.width, h: b.height } : null;
  });
  assert.ok(box, 'the manager pay default label exists');
  assert.ok(box.h >= 44, `label height ${box.h} is at least 44px`);
  await ctx.close();
});

test('5. closing Settings returns focus to the Settings opener, not body', async () => {
  const ctx = await newContext();
  const page = await openSeeded(ctx, '#dashboard');
  await page.click('.menu-trigger');
  await page.waitForSelector('.menu-panel');
  await page.click('.menu-row[aria-label^="Settings."]');
  await page.waitForSelector('.modal[aria-label="Settings"]');
  await page.click('.modal[aria-label="Settings"] button[aria-label="Close"]');
  await page.waitForTimeout(250);
  const info = await activeInfo(page);
  assert.equal(info.isBody, false, 'focus is not on body');
  assert.ok(info.cls.includes('menu-trigger'), `focus returned to the Settings opener, got ${info.tag}.${info.cls}`);
  await ctx.close();
});

test('6. closing History edit and confirming delete keep focus off body', async () => {
  const ctx = await newContext();
  const page = await openSeeded(ctx, '#history', heavy);
  await page.waitForSelector('.history-row');
  await page.locator('.history-row').first().click();
  await page.waitForSelector('.modal[aria-label="Edit entry"]');
  await page.click('.modal[aria-label="Edit entry"] button[aria-label="Close"]');
  await page.waitForTimeout(300);
  const afterClose = await activeInfo(page);
  assert.equal(afterClose.isBody, false, 'focus after History edit close is not on body');
  assert.ok(afterClose.cls.includes('history-row'), `focus returned to a History row, got ${afterClose.tag}.${afterClose.cls}`);
  await page.locator('.history-row').first().click();
  await page.waitForSelector('.modal[aria-label="Edit entry"]');
  await page.click('.modal[aria-label="Edit entry"] button:has-text("Delete entry")');
  await page.click('.modal[aria-label="Edit entry"] button:has-text("Confirm delete")');
  await page.waitForTimeout(800);
  const afterDelete = await activeInfo(page);
  assert.equal(afterDelete.isBody, false, 'focus after History delete is not on body');
  await ctx.close();
});

test('7. closing the Tesco edit-shift sheet keeps focus off body', async () => {
  const ctx = await newContext();
  const page = await openSeeded(ctx, '#tesco');
  await page.waitForSelector('.tesco-edit');
  await page.locator('.tesco-edit').first().click();
  await page.waitForSelector('.modal[aria-label="Edit shift"]');
  await page.click('.modal[aria-label="Edit shift"] button:has-text("Close")');
  await page.waitForTimeout(250);
  const info = await activeInfo(page);
  assert.equal(info.isBody, false, 'focus is not on body');
  assert.ok(info.cls.includes('tesco-edit'), `focus returned to the shift opener, got ${info.tag}.${info.cls}`);
  await ctx.close();
});

test('8. failed Settings save shows an inline error and no success toast', async () => {
  const ctx = await newContext();
  const page = await openSeeded(ctx, '#dashboard');
  await page.evaluate(async () => { const app = await import('/app.js'); app.openSettings(); });
  await page.waitForSelector('.modal[aria-label="Settings"]');
  await failStateWrite(page);
  await page.click('.modal[aria-label="Settings"] button:has-text("Save")');
  await page.waitForTimeout(250);
  const state = await page.evaluate(() => ({
    open: !!document.querySelector('.modal[aria-label="Settings"]'),
    inline: [...document.querySelectorAll('.modal[aria-label="Settings"] *')].some(el => /not saved|out of space/i.test(el.textContent || '') && el.children.length === 0),
  }));
  const toasts = await toastTexts(page);
  assert.equal(state.open, true, 'Settings stays open so the error is visible');
  assert.equal(state.inline, true, 'an inline save error is shown');
  assert.equal(toasts.some(t => /Settings saved\./.test(t)), false, `no success toast, got ${JSON.stringify(toasts)}`);
  await restoreStateWrite(page);
  await ctx.close();
});

test('9. failed quick-add save shows an error and no success toast or navigation', async () => {
  const ctx = await newContext();
  const page = await openSeeded(ctx, '#add');
  await page.fill('#f-quick', '5 coffee');
  await page.waitForFunction(() => { const b = document.querySelector('.magic-add-btn'); return b && !b.disabled; });
  await failStateWrite(page);
  await page.click('.magic-add-btn');
  await page.waitForTimeout(250);
  const toasts = await toastTexts(page);
  const hash = await page.evaluate(() => location.hash);
  assert.equal(toasts.some(t => /Entry created from your description\./.test(t)), false, `no quick-add success toast, got ${JSON.stringify(toasts)}`);
  assert.ok(toasts.some(t => /not saved|out of space/i.test(t)), `the save error is shown, got ${JSON.stringify(toasts)}`);
  assert.notEqual(hash, '#dashboard', 'quick-add does not navigate away on a failed write');
  await restoreStateWrite(page);
  await ctx.close();
});

test('10. failed balance save shows an error and no success toast', async () => {
  const ctx = await newContext();
  const page = await openSeeded(ctx, '#balances');
  await page.waitForSelector('.balance-editor-row[data-balance-method="AIB"]');
  await page.click('button[aria-label="Edit AIB bank balance"]');
  await page.waitForSelector('input[aria-label="AIB bank balance"]');
  await page.evaluate(() => {
    const input = document.querySelector('input[aria-label="AIB bank balance"]');
    input.value = (parseFloat(input.value) + 10).toFixed(2);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await failStateWrite(page);
  await page.locator('.balance-editor-row[data-balance-method="AIB"] button', { hasText: 'Save' }).click();
  await page.waitForTimeout(250);
  const toasts = await toastTexts(page);
  assert.equal(toasts.some(t => /bank balance set to/i.test(t)), false, `no balance success toast, got ${JSON.stringify(toasts)}`);
  assert.ok(toasts.some(t => /not saved|out of space/i.test(t)), `the save error is shown, got ${JSON.stringify(toasts)}`);
  await restoreStateWrite(page);
  await ctx.close();
});

test('11. closing Settings flushes its deferred save error', async () => {
  const ctx = await newContext();
  const page = await openSeeded(ctx, '#dashboard');
  await page.evaluate(async () => { const app = await import('/app.js'); app.openSettings(); });
  await page.waitForSelector('.modal[aria-label="Settings"]');
  await failStateWrite(page);
  await page.click('.modal[aria-label="Settings"] button:has-text("Save")');
  await page.waitForTimeout(200);
  if (await page.locator('.modal[aria-label="Settings"] button[aria-label="Close"]').count()) {
    await page.click('.modal[aria-label="Settings"] button[aria-label="Close"]');
  }
  await page.waitForTimeout(350);
  const toasts = await toastTexts(page);
  assert.ok(toasts.some(t => /not saved|out of space/i.test(t)), `closing flushes the save error toast, got ${JSON.stringify(toasts)}`);
  await restoreStateWrite(page);
  await ctx.close();
});

test('12. recent item title and meta do not clip at 320 px', async () => {
  const ctx = await newContext();
  const page = await openSeeded(ctx, '#dashboard', heavy);
  await page.waitForSelector('.dash-recent-table .tl-title', { timeout: 15000 });
  await page.waitForTimeout(300);
  const metrics = await page.evaluate(() => {
    const m = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const cs = getComputedStyle(el);
      return { clientW: el.clientWidth, scrollW: el.scrollWidth, ws: cs.whiteSpace, overflow: cs.overflow };
    };
    return { title: m('.dash-recent-table .tl-title'), meta: m('.dash-recent-table .tl-meta'), docOverflow: document.documentElement.scrollWidth > window.innerWidth };
  });
  assert.ok(metrics.title && metrics.meta, 'recent title and meta exist');
  assert.ok(metrics.title.scrollW <= metrics.title.clientW + 0.5, `title does not clip: ${JSON.stringify(metrics.title)}`);
  assert.ok(metrics.meta.scrollW <= metrics.meta.clientW + 0.5, `meta does not clip: ${JSON.stringify(metrics.meta)}`);
  assert.equal(metrics.title.ws, 'normal', 'title wraps');
  assert.equal(metrics.meta.ws, 'normal', 'meta wraps');
  assert.equal(metrics.docOverflow, false, 'no horizontal page overflow');
  await ctx.close();
});

test('13. recurring bill and income descriptions do not clip at 320 px', async () => {
  const ctx = await newContext();
  const page = await openSeeded(ctx, '#dashboard', heavy);
  await page.waitForSelector('#dash-recurring', { timeout: 15000 });
  await page.waitForTimeout(300);
  const metrics = await page.evaluate(() => {
    const findSpan = (rootSel, needle) => {
      const root = document.querySelector(rootSel);
      if (!root) return null;
      const el = [...root.querySelectorAll('span')].find(s => (s.textContent || '').trim().startsWith(needle));
      if (!el) return null;
      return { clientW: el.clientWidth, scrollW: el.scrollWidth, ws: getComputedStyle(el).whiteSpace };
    };
    const up = [...document.querySelectorAll('.card-title')].find(el => el.textContent.trim() === 'Upcoming');
    if (up) up.closest('.card')?.setAttribute('data-audit-upcoming', '1');
    return {
      bill: findSpan('#dash-recurring', 'Monthly apartment rent'),
      income: findSpan('#dash-recurring', 'Freelance design invoice'),
      upcoming: findSpan('[data-audit-upcoming]', 'Monthly apartment rent'),
      docOverflow: document.documentElement.scrollWidth > window.innerWidth,
    };
  });
  assert.ok(metrics.bill && metrics.income, 'recurring bill and income descriptions exist');
  for (const [name, m] of [['bill', metrics.bill], ['income', metrics.income], ['upcoming', metrics.upcoming]]) {
    if (!m) continue;
    assert.ok(m.scrollW <= m.clientW + 0.5, `${name} description does not clip: ${JSON.stringify(m)}`);
    assert.equal(m.ws, 'normal', `${name} description wraps`);
  }
  assert.equal(metrics.docOverflow, false, 'no horizontal page overflow');
  await ctx.close();
});

test('14. bottom-nav Balances label does not clip at 320 px', async () => {
  const ctx = await newContext();
  const page = await openSeeded(ctx, '#dashboard');
  await page.waitForTimeout(300);
  const m = await page.evaluate(() => {
    const b = [...document.querySelectorAll('.bottom-tab')].find(x => x.textContent.includes('Balances'));
    const spans = b ? [...b.querySelectorAll('span')] : [];
    const label = spans[spans.length - 1];
    if (!label) return null;
    return { clientW: label.clientWidth, scrollW: label.scrollWidth, docOverflow: document.documentElement.scrollWidth > window.innerWidth };
  });
  assert.ok(m, 'Balances label exists');
  assert.ok(m.scrollW <= m.clientW + 0.5, `Balances label does not clip: ${JSON.stringify(m)}`);
  assert.equal(m.docOverflow, false, 'no horizontal page overflow');
  await ctx.close();
});

test('15. #boot-fail is a live region so the boot error is announced', async () => {
  const ctx = await newContext();
  const page = await ctx.newPage();
  await page.goto(`${base}/`, { waitUntil: 'load' });
  const attrs = await page.evaluate(() => {
    const el = document.getElementById('boot-fail');
    if (!el) return null;
    return { role: el.getAttribute('role'), live: el.getAttribute('aria-live'), atomic: el.getAttribute('aria-atomic') };
  });
  assert.ok(attrs, '#boot-fail exists');
  assert.equal(attrs.role, 'alert');
  assert.equal(attrs.live, 'assertive');
  assert.equal(attrs.atomic, 'true');
  await ctx.close();
});

test('16. _headers keeps valid Permissions-Policy features and removes unknown ones with zero console warnings', async () => {
  assert.doesNotMatch(PERM, /bluetooth|browsing-topics|attribution-reporting/i, 'unknown Permissions-Policy features are gone from _headers');
  for (const valid of ['camera=(self)', 'geolocation=()', 'usb=()', 'screen-wake-lock=()']) {
    assert.ok(PERM.includes(valid), `_headers keeps ${valid}`);
  }
  const ctx = await newContext({ width: 390, height: 844, touch: false });
  const page = await ctx.newPage();
  const warnings = [];
  page.on('console', msg => {
    const text = msg.text();
    if (/Unrecognized feature|Permissions policy|Permissions-Policy/i.test(text)) warnings.push({ type: msg.type(), text });
  });
  const response = await page.goto(`${base}/`, { waitUntil: 'load' });
  await page.waitForFunction(() => !!window.__cents, null, { timeout: 15000 });
  await page.waitForTimeout(500);
  const liveHeader = (response?.headers()['permissions-policy'] || '').trim();
  assert.equal(liveHeader, PERM, 'the served Permissions-Policy matches _headers');
  assert.doesNotMatch(liveHeader, /bluetooth|browsing-topics|attribution-reporting/i, 'the served header has no unknown feature');
  assert.deepEqual(warnings, [], 'no Permissions-Policy console warnings');
  await ctx.close();
});
