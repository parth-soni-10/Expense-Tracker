#!/usr/bin/env node
/**
 * Real-browser checks for the anti-slop UI follow-up:
 *   A. The decorative hero glow and dot field are gone; the card paints no gradient.
 *   B. Raw elevation shadows follow the --shadow-* / --tip-shadow tokens.
 *   C. Off-scale type uses the type scale and mobile inputs stay 16 px.
 *   D. History empty-state copy and confirmation copy are left-aligned.
 *   E. The route container draws no focus ring at 768 and 1280 px.
 *   F. The dashboard has one filled primary action; tracker rows are secondary.
 *   G. Insights shows Data health only when it has an issue to report.
 *   H. Dead CSS, unused imports, sparkle icon and split naming stay gone.
 *   I. The second strip pass: one name per screen, no default badges, URL-synced
 *      cash flow period, inline recurring editor, honest empty states.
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

test('E. the route container draws no focus ring at 768 and 1280px', async () => {
  for (const width of [768, 1280]) {
    const { context, page } = await openSeeded(width, '#history');
    const state = await page.evaluate(() => {
      const screen = document.getElementById('screen');
      screen.focus({ focusVisible: true });
      const cs = getComputedStyle(screen);
      return {
        active: document.activeElement === screen,
        focusVisible: screen.matches(':focus-visible'),
        outlineStyle: cs.outlineStyle,
      };
    });
    assert.equal(state.active, true, `#screen takes focus at ${width}px`);
    assert.equal(state.focusVisible, true, `the probe matches :focus-visible at ${width}px`);
    assert.equal(state.outlineStyle, 'none', `no outline on the route container at ${width}px`);
    await context.close();
  }
});

test('F. the dashboard has one filled primary action; tracker rows are secondary', async () => {
  const { context, page } = await openSeeded(1280, '#dashboard');
  const state = await page.evaluate(() => {
    const main = document.querySelector('main');
    const visible = el => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    const primaries = [...main.querySelectorAll('.btn-primary')].filter(visible)
      .map(el => el.textContent.trim().replace(/\s+/g, ' '));
    const tracker = [...main.querySelectorAll('button')]
      .filter(el => visible(el) && /^(Auto-fill \(\d+\)|Fill|Paid|Add now)$/.test(el.textContent.trim()))
      .map(el => ({ label: el.textContent.trim(), cls: el.className }));
    return { primaries, tracker };
  });
  assert.deepEqual(state.primaries, ['New entry'], 'only New entry is a filled primary on the dashboard');
  assert.ok(state.tracker.some(b => b.label.startsWith('Auto-fill')), 'the Auto-fill control renders');
  assert.ok(state.tracker.some(b => b.label === 'Fill'), 'the per-Thursday Fill control renders');
  for (const b of state.tracker) {
    assert.ok(!/\bbtn-primary\b/.test(b.cls), `${b.label} is not a filled primary`);
  }
  await context.close();
});

test('G. Insights shows Data health only when it has an issue to report', async () => {
  const clean = await openSeeded(1280, '#insights');
  const cleanState = await clean.page.evaluate(() => ({
    title: [...document.querySelectorAll('.card-title-sm')]
      .map(el => el.textContent.trim()).includes('Data health'),
    copy: document.body.textContent.includes('Your data looks clean'),
  }));
  assert.equal(cleanState.title, false, 'the clean Data health card is not rendered');
  assert.equal(cleanState.copy, false, 'the default-state praise copy is gone');
  await clean.context.close();

  const messy = JSON.parse(JSON.stringify(fixture));
  const baseEntry = JSON.parse(JSON.stringify(fixture.entries[0]));
  messy.entries = [0, 1, 2, 3].map(i => ({
    ...baseEntry,
    id: `misc-${i}`,
    date: `2026-12-0${i + 1}`,
    type: 'expense',
    category: 'misc',
    details: `Misc item ${i}`,
    amount: 10 + i,
  }));
  const issue = await openSeeded(1280, '#insights', messy);
  const issueState = await issue.page.evaluate(() => {
    const card = [...document.querySelectorAll('.card')]
      .find(el => el.querySelector('.card-title-sm')?.textContent.trim() === 'Data health');
    return { card: !!card, text: card ? card.textContent : '' };
  });
  assert.equal(issueState.card, true, 'the Data health card renders when an issue exists');
  assert.match(issueState.text, /Misc/, 'the issue is listed inside the card');
  await issue.context.close();
});

test('H. dead CSS, unused imports, sparkle icon and split naming stay gone', () => {
  const read = file => readFileSync(join(root, file), 'utf8');
  const app = read('app.js');
  const styles = read('styles.css');
  const insights = read('insights.js');
  const dashboard = read('screen-dashboard.js');
  const tesco = read('tesco.js');
  const add = read('screen-add.js');
  const html = read('index.html');

  assert.ok(!/\bsparkle\b/.test(app), 'app.js has no sparkle icon or toast');
  assert.ok(!/\bsparkle\b/.test(insights), 'insights.js has no sparkle icon');
  assert.ok(!/Your data looks clean/.test(insights), 'the clean-data praise copy is gone');
  assert.ok(!/\.dashboard-total\b/.test(styles), 'dead .dashboard-total rule is removed');
  assert.ok(!/\.dash-mini-list\b/.test(styles), 'dead .dash-mini-list rule is removed');
  assert.ok(/#screen:focus, #screen:focus-visible \{ outline: none; \}/.test(styles), 'the route container focus rule beats the generic ring');
  assert.ok(!/function escapeHtml/.test(html), 'unused escapeHtml in index.html is removed');
  assert.ok(!/TESCO_RATE_DEFAULTS/.test(dashboard), 'unused TESCO_RATE_DEFAULTS import is gone from screen-dashboard.js');
  assert.ok(!/closeAppMenu/.test(dashboard), 'unused closeAppMenu import is gone from screen-dashboard.js');
  assert.ok(!/dashboardBudgetCard/.test(dashboard), 'unused dashboardBudgetCard import is gone');
  assert.ok(!/\bisTiny\b/.test(dashboard), 'unused isTiny import is gone');
  assert.ok(!/parseNaturalLanguage/.test(add), 'unused parseNaturalLanguage import is gone from screen-add.js');
  assert.ok(!/\bisNarrow\b/.test(add), 'unused isNarrow import is gone from screen-add.js');
  assert.ok(!/TESCO_RATE_DEFAULTS/.test(tesco), 'unused TESCO_RATE_DEFAULTS import is gone from tesco.js');
  assert.ok(app.includes('Base pay uses dated rates, and a shift locks two weeks after its payday.'), 'Settings intro is the short copy');
  assert.ok(!app.includes('Currency and base pay feed the holiday income figure'), 'the long Settings intro is removed');
  assert.ok(app.includes("'Tesco Pay amount'"), 'the Tesco Pay amount heading uses one name');
  assert.ok(!app.includes("'Tesco pay amount'"), 'the old Tesco pay amount heading is gone');
  assert.ok(dashboard.includes("$('span', { class: 'card-title' }, 'Tesco Pay')"), 'the dashboard tracker card is titled Tesco Pay');
  assert.ok(!dashboard.includes("$('span', { class: 'card-title' }, 'Tesco pay')"), 'the old Tesco pay card title is gone');
  assert.ok(dashboard.includes("$('div', { class: 'card-title-sm' }, 'Tesco Pay this month')"), 'the dashboard summary card names its month instead of repeating Tesco Pay');
  assert.ok(app.includes("dashboard: 'Overview'"), 'the dashboard keeps one visible name: Overview');
  assert.ok(app.includes("['Overview', 'New entry', 'History', 'Balances', 'Tesco Pay', 'Insights']"), 'the phone tabs use the same screen names');
  assert.ok(app.includes("label: ''"), 'active accounts carry no default Tracking status label');
  assert.ok(!/status = 'Tracking'/.test(app), 'the Pulse card carries no default Tracking badge');
  assert.ok(!/Keep logging transactions/.test(app), 'the placeholder monthly review line is gone');
  assert.ok(dashboard.includes("'Manage recurring'") && !/swal|View.*#settings/.test(dashboard), 'the recurring alert button opens the manager');
  assert.ok(dashboard.includes("'Edit vouchers'"), 'the voucher alert button names its action');
  assert.ok(!/group\('Overview'/.test(dashboard), 'the sidebar does not repeat the Overview heading over its Overview item');
  assert.ok(tesco.includes("const saveBtn = $('button', { type: 'button', class: 'btn btn-ghost'"), 'Save repeat is a secondary button');
  for (const line of dashboard.split('\n')) {
    if (!/btn-primary/.test(line)) continue;
    assert.ok(!/Auto-fill|'Fill'|'Add now'|'Paid'/.test(line), `no tracker action is a filled primary: ${line.trim().slice(0, 80)}`);
  }
  const csp = /^\s+Content-Security-Policy:\s*(.+)$/m.exec(headersSrc)?.[1] || '';
  assert.equal((csp.match(/'sha256-/g) || []).length, 6, 'the CSP still pins six inline script hashes');
});

test('I. the second strip pass: one name, no default badges, URL period, inline recurring editor', async () => {
  const dashboard = await openSeeded(1280, '#dashboard');
  const state = await dashboard.page.evaluate(() => {
    const visible = el => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    const accountRows = [...document.querySelectorAll('#dash-accounts .balance-editor-row')].filter(visible);
    return {
      h1: [...document.querySelectorAll('main h1')].map(el => el.textContent.trim()),
      accountText: accountRows.map(el => el.textContent.replace(/\s+/g, ' ').trim()),
      pulseBadge: [...document.querySelectorAll('.pulse-status')].filter(visible).map(el => el.textContent.trim()),
      titles: [...document.querySelectorAll('.dash-main .card-title, .dash-main .card-title-sm')]
        .filter(visible).map(el => el.textContent.trim()).filter(t => /Tesco Pay/.test(t)),
      sidebarHeadings: [...document.querySelectorAll('.dash-side-heading')].map(el => el.textContent.trim()),
    };
  });
  assert.deepEqual(state.h1, ['Overview'], 'the dashboard heading is Overview');
  assert.ok(state.accountText.length >= 3, 'the account rows render');
  assert.ok(state.accountText.every(t => !/\bTracking\b/.test(t)), 'active account rows carry no default Tracking badge');
  assert.ok(!state.pulseBadge.includes('Tracking'), 'the Pulse card carries no default Tracking badge');
  assert.deepEqual(state.titles, ['Tesco Pay', 'Tesco Pay this month'], 'each Tesco Pay card has a distinct title');
  assert.ok(!state.sidebarHeadings.includes('Overview'), 'the sidebar does not repeat Overview as a heading');

  await dashboard.page.locator('[data-cashflow-period="6w"]').click();
  await dashboard.page.waitForTimeout(200);
  assert.equal(await dashboard.page.evaluate(() => location.hash), '#dashboard?period=6w', 'the cash flow period is written to the URL');
  await dashboard.page.reload({ waitUntil: 'load' });
  await dashboard.page.waitForFunction(() => !!window.__cents && !document.getElementById('splash'), null, { timeout: 20000 });
  await dashboard.page.waitForTimeout(300);
  assert.equal(await dashboard.page.evaluate(() => document.querySelector('[data-cashflow-period="6w"]')?.getAttribute('aria-checked')), 'true',
    'the cash flow period survives reload');
  await dashboard.context.close();

  const manager = await openSeeded(390, '#dashboard');
  await manager.page.evaluate(async () => { const m = await import('/app.js'); m.openRecurringManager(); });
  await manager.page.waitForSelector('.modal-bg .modal[aria-label="Manage recurring transactions"]');
  await manager.page.getByRole('button', { name: '+ New recurring' }).click();
  await manager.page.waitForTimeout(100);
  const editing = await manager.page.evaluate(() => ({
    modals: document.querySelectorAll('.modal-bg').length,
    title: document.querySelector('.modal h2')?.textContent.trim(),
    label: document.querySelector('.modal')?.getAttribute('aria-label'),
  }));
  assert.deepEqual(editing, { modals: 1, title: 'New recurring', label: 'New recurring transaction' },
    'the recurring editor opens inline inside the manager, not as a second modal');
  await manager.page.keyboard.press('Escape');
  await manager.page.waitForTimeout(100);
  assert.equal(await manager.page.locator('.modal h2').textContent(), 'Recurring', 'Escape returns to the manager list');
  await manager.page.keyboard.press('Escape');
  await manager.page.waitForTimeout(100);
  assert.equal(await manager.page.locator('.modal-bg').count(), 0, 'a second Escape closes the manager');
  await manager.context.close();

  const history = await openSeeded(1280, '#history');
  assert.equal(await history.page.locator('.es-title').textContent(), 'Nothing logged this month.',
    'History with no entries and no filters does not blame a filter');
  await history.context.close();

  const insights = await openSeeded(1280, '#insights');
  const insightState = await insights.page.evaluate(() => ({
    monthlyReview: [...document.querySelectorAll('.card-title')].some(el => el.textContent.trim().startsWith('Monthly review')),
    yearInReview: [...document.querySelectorAll('button')].some(el => el.textContent.trim() === 'Year in review'),
  }));
  assert.equal(insightState.monthlyReview, false, 'the placeholder Monthly review card is hidden');
  assert.equal(insightState.yearInReview, true, 'Year in review stays');
  await insights.context.close();
});
