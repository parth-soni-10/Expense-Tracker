#!/usr/bin/env node
/**
 * Real-browser checks for the anti-slop UI follow-up:
 *   A. The decorative hero glow and dot field are gone; the card paints no gradient.
 *   B. Raw elevation shadows follow the --shadow-* / --tip-shadow tokens.
 *   C. Off-scale type uses the type scale and mobile inputs stay 16 px.
 *   D. History empty-state copy and confirmation copy are left-aligned.
 *
 * Each measurable check fails on the code before its fix.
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
  throw new Error('Could not load Playwright for the anti-slop checks.');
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

async function openSeeded(width, hash, data = fixture) {
  const context = await browser.newContext({ viewport: { width, height: 844 }, serviceWorkers: 'block' });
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
  return { context, page };
}

test('A. the My balance hero paints no decorative glow or dot field', async () => {
  const { context, page } = await openSeeded(1280, '#dashboard');
  const state = await page.evaluate(() => {
    const card = document.querySelector('.dash-hero-card');
    return {
      card: !!card,
      glow: !!document.querySelector('.dash-hero-glow'),
      dots: !!document.querySelector('.dash-hero-dots'),
      backgroundImage: card ? getComputedStyle(card).backgroundImage : null,
      bg: card ? getComputedStyle(card).backgroundColor : null,
    };
  });
  assert.equal(state.card, true, 'the My balance hero card renders');
  assert.equal(state.glow, false, 'the decorative glow layer is absent');
  assert.equal(state.dots, false, 'the decorative dot field is absent');
  assert.equal(state.backgroundImage, 'none', 'the hero card paints no gradient image');
  await context.close();
});

test('B. raw elevation shadows resolve to the shadow tokens', async () => {
  const { context, page } = await openSeeded(390, '#dashboard');
  const state = await page.evaluate(() => {
    const probe = css => {
      const el = document.createElement('div');
      el.style.cssText = `position:fixed;left:-9999px;top:0;${css}`;
      document.body.appendChild(el);
      const shadow = getComputedStyle(el).boxShadow;
      el.remove();
      return shadow;
    };
    const shadowOf = cls => {
      const el = document.createElement('div');
      el.className = cls;
      el.style.position = 'fixed';
      el.style.left = '-9999px';
      document.body.appendChild(el);
      const shadow = getComputedStyle(el).boxShadow;
      el.remove();
      return shadow;
    };
    return {
      toast: shadowOf('toast'),
      toastToken: probe('box-shadow:var(--shadow-lg)'),
      tip: shadowOf('cf-tip'),
      tipToken: probe('box-shadow:var(--tip-shadow)'),
    };
  });
  assert.ok(state.toastToken && state.toastToken !== 'none', 'the --shadow-lg token resolves to a real shadow');
  assert.equal(state.toast, state.toastToken, 'the toast shadow is exactly var(--shadow-lg)');
  assert.ok(state.tipToken && state.tipToken !== 'none', 'the --tip-shadow token resolves to a real shadow');
  assert.equal(state.tip, state.tipToken, 'the chart tooltip shadow is exactly var(--tip-shadow)');
  await context.close();
});

test('C. off-scale type follows the scale and mobile inputs stay 16px', async () => {
  const history = await openSeeded(390, '#history');
  const typeState = await history.page.evaluate(() => {
    const title = document.querySelector('.page-title');
    const rootStyle = getComputedStyle(document.documentElement);
    return {
      titleSize: title ? parseFloat(getComputedStyle(title).fontSize) : null,
      scale: parseFloat(rootStyle.getPropertyValue('--text-3xl')),
    };
  });
  assert.ok(typeState.titleSize > 0 && typeState.scale > 0, 'the page title and --text-3xl scale resolve');
  assert.equal(typeState.titleSize, typeState.scale, 'the page title uses the --text-3xl step');
  await history.context.close();

  const add = await openSeeded(390, '#add');
  const inputState = await add.page.evaluate(() => {
    const input = [...document.querySelectorAll('input, select, textarea')].find(el => {
      const r = el.getBoundingClientRect();
      return el.type !== 'hidden' && r.width > 0 && r.height > 0;
    });
    return input ? parseFloat(getComputedStyle(input).fontSize) : null;
  });
  assert.ok(inputState > 0, 'a visible form control renders on Add');
  assert.equal(inputState, 16, 'mobile form controls stay at 16px so iOS does not zoom');
  await add.context.close();
});

test('D. History empty state and confirmation copy are left-aligned at 390px', async () => {
  const empty = { ...JSON.parse(JSON.stringify(fixture)), entries: [] };
  empty.settings = { ...empty.settings, onboarded: true };
  const { context, page } = await openSeeded(390, '#history', empty);
  await page.waitForSelector('.es-card', { timeout: 15000 });
  const state = await page.evaluate(() => {
    const info = sel => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return { textAlign: cs.textAlign, alignItems: cs.alignItems, x: r.x, right: r.right, w: r.width };
    };
    const probe = document.createElement('div');
    probe.className = 'swal-html';
    probe.textContent = 'Confirmation copy';
    document.body.appendChild(probe);
    const confirmAlign = getComputedStyle(probe).textAlign;
    probe.remove();
    return {
      es: info('.es-card .es'),
      card: info('.es-card'),
      blurb: info('.es-card .es-blurb'),
      title: info('.es-card .es-title'),
      confirmAlign,
      docW: document.documentElement.scrollWidth,
      innerW: innerWidth,
    };
  });
  assert.ok(state.es && state.card && state.blurb && state.title, 'the History empty state renders');
  assert.ok(['flex-start', 'flow-start', 'start'].includes(state.es.alignItems), `the empty-state column aligns to the left (got ${state.es.alignItems})`);
  assert.equal(state.card.textAlign, 'left', 'the empty-state card copy is left-aligned');
  assert.equal(state.es.textAlign, 'left', 'the empty-state block copy is left-aligned');
  assert.equal(state.blurb.textAlign, 'left', 'the empty-state blurb is left-aligned');
  assert.equal(state.title.textAlign, 'left', 'the empty-state title is left-aligned');
  assert.ok(state.blurb.x >= state.card.x && state.blurb.right <= state.card.x + state.card.w + 0.5,
    'the blurb stays inside the phone card');
  assert.equal(state.docW <= state.innerW, true, 'the empty state has no horizontal overflow at 390px');
  assert.equal(state.confirmAlign, 'left', 'confirmation copy is left-aligned');
  await context.close();
});
