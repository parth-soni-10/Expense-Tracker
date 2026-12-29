#!/usr/bin/env node
/**
 * Real-browser checks for keyboard focus on the balance editor.
 *
 * The balance row is a tab stop (Enter opens the editor), and the row also has
 * Edit / Load / Withdraw buttons that open it. After Save (which repaints the
 * screen through render()) or Cancel (Escape / Cancel button), focus must never
 * be left on <body>: Save returns it to the row (or the opener button), Cancel
 * returns it to the opener, the focus ring is visible, Tab continues in normal
 * page order, and the save result is a status live region for screen readers.
 *
 * Deliberately fails if focus ends on document.body after Save or Cancel.
 *
 * Run from the repository root:
 *
 *   node --test tests/*.test.mjs
 *
 * Playwright is resolved the same way as tests/boot-fail.test.mjs:
 * $CENTS_PLAYWRIGHT, this repo's node_modules, then ../design-system.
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
if (!CSP) throw new Error('_headers carries no Content-Security-Policy - the focus test would run without the real policy.');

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
});

after(async () => {
  await browser?.close().catch(() => {});
  server?.closeAllConnections?.();
  await new Promise(done => server?.close(done));
});

const ROW = '.balance-editor-row[data-balance-method="AIB"]';
const EDIT_BTN = 'Edit AIB bank balance';
const nextControl = { row: EDIT_BTN, button: 'Load AIB bank' };

async function active(page) {
  return page.evaluate(() => {
    const el = document.activeElement || document.body;
    const style = getComputedStyle(el);
    return {
      tag: el.tagName,
      isBody: !el || el === document.body,
      label: el.getAttribute?.('aria-label') || '',
      text: (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 180),
      method: el.getAttribute?.('data-balance-method') || '',
      className: typeof el.className === 'string' ? el.className : '',
      outlineStyle: style.outlineStyle,
      outlineWidth: parseFloat(style.outlineWidth) || 0,
      outlineColor: style.outlineColor,
    };
  });
}

function assertNotBody(state, after) {
  assert.equal(state.isBody, false, `focus ended on <body> after ${after} (got ${state.tag}.${state.className} "${state.label}")`);
}

function assertVisibleRing(state, after) {
  assert.notEqual(state.outlineStyle, 'none', `focus ring outline style missing after ${after}`);
  assert.ok(state.outlineWidth >= 2, `focus ring outline is ${state.outlineWidth}px after ${after}; expected at least 2px`);
  assert.ok(state.outlineColor && state.outlineColor !== 'rgba(0, 0, 0, 0)' && state.outlineColor !== 'transparent',
    `focus ring outline is not painted after ${after} (${state.outlineColor})`);
}

async function pressTabTo(page, predicate, limit = 40) {
  for (let i = 0; i < limit; i++) {
    await page.keyboard.press('Tab');
    if (await predicate()) return await active(page);
  }
  throw new Error(`Tab did not reach the target within ${limit} tabs; ended on ${JSON.stringify(await active(page))}`);
}

async function seed(page) {
  await page.goto(`${base}/`, { waitUntil: 'load' });
  await page.waitForFunction(() => !!window.__cents && (document.getElementById('app')?.children.length || 0) > 0, null, { timeout: 15000 });
  await page.evaluate(async () => {
    const { saveState, validateState } = await import('/storage.js');
    saveState(validateState({
      schemaVersion: 2,
      entries: [{
        id: 'seed-aib', createdAt: '2020-01-01T00:00:00.000Z', date: '2020-01-01',
        type: 'credit', category: 'misc', details: 'Seed opening balance', amount: 100, method: 'AIB', note: '',
      }],
      settings: {},
    }));
  });
  await page.goto(`${base}/#balances`, { waitUntil: 'load' });
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(selector => !!document.querySelector(selector), ROW, { timeout: 15000 });
  await page.waitForTimeout(200);
}

async function openEditorAndCancelByKeyboard(page, opener) {
  if (opener === 'row') {
    await pressTabTo(page, () => page.evaluate(selector => {
      const active = document.activeElement;
      return !!active && active.matches(selector);
    }, ROW));
  } else {
    await pressTabTo(page, () => page.evaluate(label => {
      const active = document.activeElement;
      return !!active && active.tagName === 'BUTTON' && active.getAttribute('aria-label') === label;
    }, EDIT_BTN));
  }
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => {
    const active = document.activeElement;
    return !!active && active.tagName === 'INPUT' && active.getAttribute('aria-label') === 'AIB bank balance';
  }, null, { timeout: 5000 });

  const opened = await active(page);
  assert.equal(opened.label, 'AIB bank balance', 'Enter on the balance control opened and focused the balance input');

  await page.keyboard.press('Escape');
  // Let the row redraw and the focus microtask run, then record what really has
  // focus - including <body>, which the assertion below must name plainly.
  await page.waitForFunction(selector => {
    const row = document.querySelector(selector);
    return !!row && !row.querySelector('input');
  }, ROW, { timeout: 5000 });
  await page.waitForTimeout(80);

  const restored = await active(page);
  assertNotBody(restored, 'Cancel (Escape)');
  if (opener === 'row') {
    assert.equal(restored.method, 'AIB', `Cancel should return focus to the opener row; got ${JSON.stringify(restored)}`);
  } else {
    assert.equal(restored.label, EDIT_BTN, `Cancel should return focus to the opener button; got ${JSON.stringify(restored)}`);
  }
  assertVisibleRing(restored, 'Cancel');
  return restored;
}

async function runSavePath(page, opener, target) {
  if (opener === 'row') {
    await page.evaluate(selector => document.querySelector(selector).focus(), ROW);
  } else {
    await page.evaluate(label => [...document.querySelectorAll('button')]
      .find(button => button.getAttribute('aria-label') === label).focus(), EDIT_BTN);
  }
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => {
    const active = document.activeElement;
    return !!active && active.tagName === 'INPUT' && active.getAttribute('aria-label') === 'AIB bank balance';
  }, null, { timeout: 5000 });
  await page.keyboard.press('Control+A');
  await page.keyboard.type(String(target));
  await page.keyboard.press('Tab');
  const onSave = await active(page);
  assert.equal(onSave.tag, 'BUTTON', 'Tab from the balance input lands on a button');
  assert.equal(onSave.text, 'Save', 'Tab from the balance input lands on Save');
  await page.keyboard.press('Enter');

  // Wait for the repaint and toast, then record the real active element. If the
  // restore failed this is <body>, and assertNotBody names that after Save.
  await page.waitForFunction(target => {
    const row = document.querySelector('.balance-editor-row[data-balance-method="AIB"]');
    return !!row && row.textContent.includes(`€${Number(target).toFixed(2)}`) && !!document.querySelector('.toast');
  }, target, { timeout: 5000 });
  await page.waitForTimeout(80);

  const restored = await active(page);
  assertNotBody(restored, 'Save');
  assertVisibleRing(restored, 'Save');
  if (opener === 'row') {
    assert.equal(restored.method, 'AIB', `Save should land focus on the updated balance row; got ${JSON.stringify(restored)}`);
    assert.match(restored.text, new RegExp(`€${Number(target).toFixed(2)}`), 'the focused row carries the updated balance figure');
  } else {
    assert.equal(restored.label, EDIT_BTN, `Save should return focus to the opener button; got ${JSON.stringify(restored)}`);
  }

  const toast = await page.evaluate(() => {
    const el = document.querySelector('.toast');
    if (!el) return null;
    return {
      role: el.getAttribute('role'),
      live: el.getAttribute('aria-live'),
      text: (el.textContent || '').replace(/\s+/g, ' ').trim(),
    };
  });
  assert.ok(toast, 'Save shows the result toast');
  assert.equal(toast.role, 'status', 'the save result toast has role=status');
  assert.equal(toast.live, 'polite', 'the save result toast is aria-live=polite');
  assert.match(toast.text, new RegExp(`AIB bank balance set to €${Number(target).toFixed(2)}\\.`),
    'the save result toast names the new balance');

  const ax = await page.locator('.toast').ariaSnapshot();
  assert.match(ax, /status:/, 'the save result is exposed to the accessibility tree as a status live region');
  assert.match(ax, new RegExp(`AIB bank balance set to €${Number(target).toFixed(2)}\\.`),
    'the accessibility tree carries the announced new balance');

  await page.keyboard.press('Tab');
  const next = await active(page);
  assertNotBody(next, 'Tab after Save');
  assert.equal(next.label, nextControl[opener], `Tab after Save continues in normal page order, not from the top; got ${JSON.stringify(next)}`);
}

for (const viewport of [{ width: 360, height: 800 }, { width: 1280, height: 900 }]) {
  for (const opener of ['row', 'button']) {
    test(`balance editor keeps focus off <body> after Cancel and Save at ${viewport.width}px (${opener} opener)`, { timeout: 40000 }, async () => {
      const context = await browser.newContext({ viewport, serviceWorkers: 'block' });
      const page = await context.newPage();
      const pageErrors = [];
      page.on('pageerror', error => pageErrors.push(error.message));
      try {
        await seed(page);
        const cancelled = await openEditorAndCancelByKeyboard(page, opener);
        assert.ok(cancelled, 'Cancel recorded an active element');

        await page.keyboard.press('Tab');
        const afterCancel = await active(page);
        assertNotBody(afterCancel, 'Tab after Cancel');
        assert.equal(afterCancel.label, nextControl[opener],
          `Tab after Cancel continues in normal page order, not from the top; got ${JSON.stringify(afterCancel)}`);

        await runSavePath(page, opener, opener === 'row' ? 125 : 130);
        assert.equal(pageErrors.length, 0, `no page error: ${pageErrors.join('; ')}`);
      } finally {
        await context.close();
      }
    });
  }
}
