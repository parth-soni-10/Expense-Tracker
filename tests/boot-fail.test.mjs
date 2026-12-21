#!/usr/bin/env node
/**
 * Real-browser checks for the "cents. did not start." boot alarm.
 *
 * The alarm used to fire from elapsed time alone: on a slow phone connection
 * app.js was still downloading at 2.5 s, the panel appeared, and when app.js
 * finished the panel stayed on top of the working app. These tests run the real
 * index.html and app.js in Chromium, served with the production CSP from
 * _headers, and cover:
 *
 *   1. a normal load: no alarm, the app is running;
 *   2. app.js delayed past the 2.5 s timer: no false alarm while it downloads,
 *      and any stale alarm is gone once the app starts;
 *   3. a real failed script (404): the panel shows the real failure wording;
 *   4. app.js loaded but did not start: the panel shows after the load signal.
 *
 * Run from the repository root:
 *
 *   node --test tests/*.test.mjs
 *
 * Playwright is resolved the same way as scripts/pin-screens.browser.mjs:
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
if (!CSP) throw new Error('_headers carries no Content-Security-Policy - the boot alarm would run without the real policy.');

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

async function openPage(viewport = { width: 390, height: 844 }) {
  const context = await browser.newContext({ viewport, serviceWorkers: 'block' });
  const page = await context.newPage();
  const pageErrors = [];
  const cspRefusals = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('console', message => {
    if (message.type() === 'error' && /Refused to|Content Security Policy/i.test(message.text())) cspRefusals.push(message.text());
  });
  return { context, page, pageErrors, cspRefusals };
}

async function panelState(page) {
  return page.evaluate(() => {
    const panel = document.getElementById('boot-fail');
    if (!panel) return null;
    const style = getComputedStyle(panel);
    return {
      hidden: panel.hidden,
      display: style.display,
      kind: panel.dataset.kind || '',
      text: panel.textContent.replace(/\s+/g, ' ').trim(),
      scriptState: window.__centsScriptState,
      started: !!window.__cents,
      mountChildren: document.getElementById('app')?.children.length || 0,
    };
  });
}

test('normal load starts the app with no boot alarm', { timeout: 30000 }, async () => {
  const { context, page, pageErrors, cspRefusals } = await openPage();
  try {
    await page.goto(`${base}/`, { waitUntil: 'load' });
    await page.waitForFunction(() => !!window.__cents && (document.getElementById('app')?.children.length || 0) > 0, null, { timeout: 15000 });
    const state = await panelState(page);
    assert.equal(state.started, true, 'window.__cents is set');
    assert.ok(state.mountChildren > 0, 'the app mount has children');
    assert.equal(state.scriptState, 'loaded', 'the module script reported load');
    assert.equal(state.hidden, true, 'the boot-fail panel stays hidden');
    assert.equal(state.display, 'none', 'the boot-fail panel is not shown');
    assert.equal(pageErrors.length, 0, `no page error: ${pageErrors.join('; ')}`);
    assert.equal(cspRefusals.length, 0, `no CSP refusal: ${cspRefusals.join('; ')}`);
  } finally {
    await context.close();
  }
});

test('app.js delayed past the timer raises no alarm and leaves no panel over the started app', { timeout: 30000 }, async () => {
  const { context, page, pageErrors, cspRefusals } = await openPage();
  try {
    await page.route('**/app.js', async route => {
      await new Promise(done => setTimeout(done, 4000));
      await route.continue();
    });
    await page.goto(`${base}/`, { waitUntil: 'commit' });
    // Past the 2.5 s timer: app.js is still downloading, so the panel must stay hidden.
    await page.waitForTimeout(3200);
    const during = await panelState(page);
    assert.equal(during.started, false, 'the app has not started yet');
    assert.equal(during.scriptState, 'pending', 'the script is still downloading');
    assert.equal(during.hidden, true, 'no false alarm while the script is still in flight');
    assert.equal(during.display, 'none', 'the boot-fail panel is not drawn on a slow load');

    // Simulate a stale alarm left over before the app starts: the late start must clear it.
    await page.evaluate(() => {
      const panel = document.getElementById('boot-fail');
      panel.dataset.kind = 'boot';
      panel.hidden = false;
      panel.innerHTML = '<div class="bf-card"><div class="bf-title">cents. did not start.</div></div>';
    });
    const stale = await panelState(page);
    assert.equal(stale.hidden, false, 'the stale alarm is visible before the app starts');

    await page.waitForFunction(() => !!window.__cents && (document.getElementById('app')?.children.length || 0) > 0, null, { timeout: 15000 });
    const after = await panelState(page);
    assert.equal(after.started, true, 'the app started after the delay');
    assert.ok(after.mountChildren > 0, 'the app mount has children');
    assert.equal(after.hidden, true, 'the alarm is hidden once the app starts');
    assert.equal(after.display, 'none', 'the panel is not left over the working app');
    assert.equal(after.text, '', 'the stale alarm content is cleared');
    assert.equal(pageErrors.length, 0, `no page error: ${pageErrors.join('; ')}`);
    assert.equal(cspRefusals.length, 0, `no CSP refusal: ${cspRefusals.join('; ')}`);
  } finally {
    await context.close();
  }
});

test('a real failed script shows the genuine failure panel', { timeout: 30000 }, async () => {
  const { context, page } = await openPage();
  try {
    await page.route('**/app.js', route => route.fulfill({ status: 404, contentType: 'text/plain', body: 'not found' }));
    await page.goto(`${base}/`, { waitUntil: 'load' });
    await page.waitForFunction(() => {
      const panel = document.getElementById('boot-fail');
      return panel && !panel.hidden;
    }, null, { timeout: 10000 });
    const state = await panelState(page);
    assert.equal(state.scriptState, 'failed', 'the failed script reported error');
    assert.equal(state.started, false, 'the app did not start');
    assert.equal(state.hidden, false, 'the boot-fail panel is shown');
    assert.notEqual(state.display, 'none', 'the boot-fail panel is visible');
    assert.match(state.text, /cents\. did not start\./);
    assert.match(state.text, /The page did not finish loading\. A slow connection or a blocked script can cause this\./);
    assert.match(state.text, /Your saved entries are not affected\./);
    assert.equal(state.kind, 'boot');
  } finally {
    await context.close();
  }
});

test('app.js loaded but did not start shows the panel from the load signal', { timeout: 30000 }, async () => {
  const { context, page } = await openPage();
  try {
    await page.route('**/app.js', route => route.fulfill({ status: 200, contentType: 'text/javascript', body: '/* loaded, starts nothing */\n' }));
    await page.goto(`${base}/`, { waitUntil: 'load' });
    await page.waitForFunction(() => {
      const panel = document.getElementById('boot-fail');
      return panel && !panel.hidden;
    }, null, { timeout: 10000 });
    const state = await panelState(page);
    assert.equal(state.scriptState, 'loaded', 'the module script reported load');
    assert.equal(state.started, false, 'the app never started');
    assert.equal(state.hidden, false, 'the boot-fail panel is shown');
    assert.match(state.text, /cents\. did not start\./);
    assert.match(state.text, /Your saved entries are not affected\./);
  } finally {
    await context.close();
  }
});

test('the render-error panel is not cleared by the started-app clear', { timeout: 30000 }, async () => {
  const { context, page } = await openPage();
  try {
    await page.goto(`${base}/`, { waitUntil: 'load' });
    await page.waitForFunction(() => !!window.__cents, null, { timeout: 15000 });
    const result = await page.evaluate(() => {
      const panel = document.getElementById('boot-fail');
      panel.dataset.kind = 'render';
      panel.hidden = false;
      panel.innerHTML = '<div class="bf-card"><div class="bf-title">cents. could not draw this page.</div></div>';
      window.__centsClearBootFail();
      return { hidden: panel.hidden, text: panel.textContent };
    });
    assert.equal(result.hidden, false, 'the render-error panel stays visible');
    assert.match(result.text, /cents\. could not draw this page\./);
  } finally {
    await context.close();
  }
});
