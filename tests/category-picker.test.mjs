#!/usr/bin/env node
/**
 * Real-browser checks for the Category picker and the custom-category path.
 *
 * Bug reproduced before the fix: at 1440x1200 the Category menu in the New
 * recurring dialog opened downward past the dialog's bottom edge, so only
 * Groceries, Travel and Misc were visible and Rent could not be picked. The
 * menu checked window.innerHeight but not the dialog's overflow clip.
 *
 * Checks:
 *   1. 1440x1200: the open Category menu stays inside the dialog, every option
 *      (including Rent) is reachable, and clicking Rent selects it.
 *   2. 390x844: the same on a phone width with a tap.
 *   3. Typing an existing category (Rent) in the Add form's "+ Add" selects
 *      that real category instead of leaving a dead-end input.
 *   4. A new custom category (Housing) is added, selected, saved on an entry,
 *      survives a reload, and appears in the recurring Category picker.
 *
 * Run from the repository root:
 *   node --test tests/category-picker.test.mjs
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
  throw new Error('Could not load Playwright for the category picker checks.');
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

async function openSeeded(width, height, { phone = false } = {}) {
  const context = await browser.newContext({
    viewport: { width, height },
    ...(phone ? { isMobile: true, hasTouch: true } : {}),
    serviceWorkers: 'block',
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(`${base}/404.html`, { waitUntil: 'load' });
  await page.evaluate(async raw => {
    const state = JSON.parse(raw);
    const { saveState, validateState } = await import('/storage.js');
    saveState(validateState(state));
  }, JSON.stringify(fixture));
  await page.goto(`${base}/#dashboard`, { waitUntil: 'load' });
  await page.waitForFunction(() => !!window.__cents && !document.getElementById('splash'), null, { timeout: 25000 });
  return { context, page, errors };
}

async function openRecurringCategory(page, phone = false) {
  await page.evaluate(async () => { const m = await import('/app.js'); m.openRecurringManager(); });
  await page.waitForSelector('.modal-bg .modal');
  const newBtn = page.getByRole('button', { name: '+ New recurring' });
  if (phone) await newBtn.tap(); else await newBtn.click();
  await page.waitForTimeout(250);
  const trigger = page.locator('.glide-select__trigger[aria-label="Category"]');
  // Put the trigger in the middle of the dialog's scroll area before tapping,
  // so the test's input does not trigger the dialog's own scroll-close handler.
  await trigger.evaluate(el => el.scrollIntoView({ block: 'center' }));
  await page.waitForTimeout(200);
  if (phone) await trigger.tap(); else await trigger.click();
  await page.waitForTimeout(250);
  return trigger;
}

async function pickerGeometry(page) {
  return page.evaluate(() => {
    const rootEl = [...document.querySelectorAll('.glide-select')]
      .find(r => r.querySelector('.glide-select__trigger')?.getAttribute('aria-label') === 'Category');
    const menu = rootEl?.querySelector('.glide-select__menu');
    const modal = document.querySelector('.modal');
    if (!menu || !modal) return null;
    const m = menu.getBoundingClientRect();
    const d = modal.getBoundingClientRect();
    const opts = [...menu.querySelectorAll('.glide-select__option')].map(o => {
      const r = o.getBoundingClientRect();
      return { text: o.textContent.trim(), top: r.top, bottom: r.bottom, left: r.left, right: r.right };
    });
    const rootRect = rootEl.getBoundingClientRect();
    const form = rootEl.closest('.recurring-form')?.getBoundingClientRect();
    const state = menu.dataset.state;
    const display = getComputedStyle(menu).display;
    return {
      side: menu.dataset.side,
      state,
      display,
      rootRect: { top: rootRect.top, bottom: rootRect.bottom },
      formRect: form ? { top: form.top, bottom: form.bottom } : null,
      menu: { top: m.top, bottom: m.bottom, left: m.left, right: m.right, scrollHeight: menu.scrollHeight, clientHeight: menu.clientHeight },
      modal: { top: d.top, bottom: d.bottom, left: d.left, right: d.right },
      opts,
      pageOverflow: document.documentElement.scrollWidth > innerWidth,
    };
  });
}

for (const [width, height, phone] of [[1440, 1200, false], [390, 844, true]]) {
  test(`the open Category picker stays inside the dialog at ${width}px and Rent is selectable`, async () => {
    const { context, page, errors } = await openSeeded(width, height, { phone });
    try {
      const trigger = await openRecurringCategory(page, phone);
      const geo = await pickerGeometry(page);
      assert.ok(geo, 'the Category menu is open');
      assert.equal(geo.pageOverflow, false, 'the page has no horizontal overflow');
      assert.ok(geo.menu.top >= geo.modal.top - 0.5, `the menu does not spill past the dialog top (${JSON.stringify({ side: geo.side, state: geo.state, display: geo.display, rootRect: geo.rootRect, formRect: geo.formRect, menu: geo.menu, modal: geo.modal })})`);
      assert.ok(geo.menu.bottom <= geo.modal.bottom + 0.5, 'the menu does not spill past the dialog bottom');
      assert.ok(geo.menu.left >= geo.modal.left - 0.5 && geo.menu.right <= geo.modal.right + 0.5, 'the menu stays inside the dialog width');
      const names = geo.opts.map(o => o.text);
      assert.ok(names.includes('Rent'), 'Rent is one of the real options');
      // Every option must be reachable: either fully inside the open menu, or
      // the menu scrolls and the option can be brought inside the dialog.
      for (const o of geo.opts) {
        const visible = o.top >= Math.max(geo.menu.top, geo.modal.top) - 0.5 && o.bottom <= Math.min(geo.menu.bottom, geo.modal.bottom) + 0.5;
        if (!visible && geo.menu.scrollHeight > geo.menu.clientHeight) {
          await page.locator('.glide-select__option', { hasText: o.text }).scrollIntoViewIfNeeded();
          const after = await page.locator('.glide-select__option', { hasText: o.text }).boundingBox();
          const modalBox = await page.locator('.modal').boundingBox();
          assert.ok(after && after.y >= modalBox.y - 0.5 && after.y + after.height <= modalBox.y + modalBox.height + 0.5,
            `${o.text} can be scrolled into the dialog`);
        } else {
          assert.equal(visible, true, `${o.text} is visible inside the dialog when the menu opens`);
        }
      }
      const rentOption = page.locator('.glide-select__option', { hasText: /^Rent$/ });
      if (phone) await rentOption.tap(); else await rentOption.click();
      await page.waitForTimeout(150);
      assert.equal((await trigger.textContent()).trim(), 'Rent', 'clicking Rent selects the real Rent category');
      assert.deepEqual(errors, [], 'no console errors');
    } finally {
      await context.close();
    }
  });
}

test('typing Rent in + Add selects the existing Rent category and a rent entry saves', async () => {
  const { context, page, errors } = await openSeeded(390, 844, { phone: true });
  try {
    await page.goto(`${base}/#add`, { waitUntil: 'load' });
    await page.waitForFunction(() => !!window.__cents && !document.getElementById('splash'), null, { timeout: 25000 });
    await page.getByRole('button', { name: 'More options' }).click();
    await page.waitForTimeout(300);
    await page.getByRole('button', { name: '+ Add' }).click();
    const input = page.getByLabel('New category name');
    await input.fill('Rent');
    await input.press('Enter');
    await page.waitForTimeout(250);
    const afterType = await page.evaluate(() => ({
      checked: document.querySelector('[role="radiogroup"][aria-label="Category"] button[aria-checked="true"]')?.textContent.trim(),
      addButton: [...document.querySelectorAll('[role="radiogroup"][aria-label="Category"] button')].some(b => b.textContent.trim() === '+ Add'),
      input: !!document.querySelector('input[aria-label="New category name"]'),
    }));
    assert.equal(afterType.checked, 'Rent', 'typing Rent selects the real Rent chip');
    assert.equal(afterType.addButton, true, 'the + Add button returns');
    assert.equal(afterType.input, false, 'the inline input closes');

    await page.fill('#f-amount', '850');
    await page.fill('#f-details', 'Rent payment');
    await page.getByRole('button', { name: 'Save entry' }).click();
    await page.waitForFunction(() => location.hash.startsWith('#dashboard'), null, { timeout: 10000 });
    await page.waitForFunction(() => !!window.__cents && !document.getElementById('splash'), null, { timeout: 25000 });
    const stored = await page.evaluate(async () => {
      const { loadState } = await import('/storage.js');
      return loadState().entries.find(e => e.details === 'Rent payment');
    });
    assert.equal(stored?.category, 'rent', 'the saved entry carries the real rent category');
    assert.equal(stored?.amount, 850);
    assert.deepEqual(errors, [], 'no console errors');
  } finally {
    await context.close();
  }
});

test('a new custom category saves on an entry, survives a reload and reaches the recurring picker', async () => {
  const { context, page, errors } = await openSeeded(1440, 900);
  try {
    await page.goto(`${base}/#add`, { waitUntil: 'load' });
    await page.waitForFunction(() => !!window.__cents && !document.getElementById('splash'), null, { timeout: 25000 });
    await page.getByRole('button', { name: 'More options' }).click();
    await page.waitForTimeout(300);
    await page.getByRole('button', { name: '+ Add' }).click();
    const input = page.getByLabel('New category name');
    await input.fill('Housing');
    await input.press('Enter');
    await page.waitForTimeout(250);
    const chip = await page.evaluate(() => ({
      labels: [...document.querySelectorAll('[role="radiogroup"][aria-label="Category"] button')].map(b => b.textContent.trim()),
      checked: document.querySelector('[role="radiogroup"][aria-label="Category"] button[aria-checked="true"]')?.textContent.trim(),
    }));
    assert.ok(chip.labels.includes('Housing'), 'the new Housing chip appears');
    assert.equal(chip.checked, 'Housing', 'the new category is selected');
    await page.fill('#f-amount', '100');
    await page.fill('#f-details', 'Housing fund');
    await page.getByRole('button', { name: 'Save entry' }).click();
    await page.waitForFunction(() => location.hash.startsWith('#dashboard'), null, { timeout: 10000 });
    await page.waitForFunction(() => !!window.__cents && !document.getElementById('splash'), null, { timeout: 25000 });

    await page.reload({ waitUntil: 'load' });
    await page.waitForFunction(() => !!window.__cents && !document.getElementById('splash'), null, { timeout: 25000 });
    const stored = await page.evaluate(async () => {
      const { loadState } = await import('/storage.js');
      const s = loadState();
      return {
        custom: s.settings.customCategories,
        entry: s.entries.find(e => e.details === 'Housing fund'),
      };
    });
    assert.ok(stored.custom.some(c => c.label === 'Housing'), 'Housing is saved as a custom category after reload');
    assert.equal(stored.entry?.category, 'housing', 'the entry keeps the custom category id after reload');

    // The same saved category is offered in the recurring dialog's picker.
    await page.evaluate(async () => { const m = await import('/app.js'); m.openRecurringManager(); });
    await page.waitForSelector('.modal-bg .modal');
    await page.getByRole('button', { name: '+ New recurring' }).click();
    await page.waitForTimeout(250);
    await page.locator('.glide-select__trigger[aria-label="Category"]').click();
    await page.waitForTimeout(250);
    const geo = await pickerGeometry(page);
    assert.ok(geo.opts.some(o => o.text === 'Housing'), 'the recurring Category picker offers the saved custom category');
    await page.locator('.glide-select__option', { hasText: /^Housing$/ }).click();
    await page.waitForTimeout(150);
    assert.equal((await page.locator('.glide-select__trigger[aria-label="Category"]').textContent()).trim(), 'Housing', 'Housing can be picked in the recurring dialog');
    assert.deepEqual(errors, [], 'no console errors');
  } finally {
    await context.close();
  }
});
