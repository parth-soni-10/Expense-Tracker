#!/usr/bin/env node
/**
 * Fun income: the ledger arithmetic and the history panel on its card.
 *
 * The card is the "Fun income" row in the Balances screen's Account balances
 * card (funIncomeRow in app.js). It reads e.g. "€49.66 waiting to transfer ·
 * current rate 2% · income counted from 25 Nov 2026". Before this change the
 * row was plain text; a click or tap did nothing.
 *
 * Checks:
 *   1. Pure arithmetic (funIncomeLedger): the rate in force per date, one
 *      rounding per income row, the 25 Nov 2026 start, future rows excluded,
 *      Fun income expenses reduced, already-moved legs recorded, newest-first
 *      order, and an empty ledger.
 *   2. Desktop 1440px: the card is a real button. A click opens the dialog with
 *      the same summary figures, the real entries behind the figure (date, base
 *      amount, rate, share) newest first, and the sum that lands on the
 *      waiting figure. No horizontal overflow, no console errors.
 *   3. Escape, the Close button and a click outside all close it and focus
 *      returns to the card. Enter and Space open it from the keyboard.
 *   4. Phone 390px: a tap opens it, the dialog fits the 390px width with no
 *      horizontal scroll.
 *   5. No entries yet: one plain empty-state line instead of a list.
 *
 * Run from the repository root:
 *   node --test tests/fun-income.test.mjs
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { funIncomeLedger, funIncomeRateAt, FUN_INCOME_START } from '../dashboard-data.js';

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
  throw new Error('Could not load Playwright for the fun income checks.');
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

const pad2 = n => String(n).padStart(2, '0');
const isoOf = d => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const shiftDays = n => { const d = new Date(); d.setDate(d.getDate() + n); return isoOf(d); };
const TODAY = isoOf(new Date());
const DAY_1 = shiftDays(-1);
const RATE_STEP_FROM = shiftDays(-3);

const RATES = [{ from: FUN_INCOME_START, pct: 1 }, { from: RATE_STEP_FROM, pct: 2 }];

// The real records the browser checks seed. Both predicates match app.js:
// a credit is income unless it is a transfer leg; an expense is spending
// unless it is a transfer leg.
const isIncome = e => e.type === 'credit' && !e.transferId;
const isSpending = e => e.type === 'expense' && !e.transferId;
const entry = (id, date, type, amount, extra = {}) => ({
  id, date, type, amount, category: 'misc', details: id, method: 'AIB', note: '',
  createdAt: `${date}T09:00:00.000Z`, ...extra,
});
const SAMPLE = [
  entry('salary', '2026-11-26', 'credit', 1000.55, { details: 'November salary', createdAt: '2026-11-26T09:00:00.000Z' }),
  entry('bonus', TODAY, 'credit', 500, { details: 'Bonus', createdAt: `${TODAY}T10:00:00.000Z` }),
  entry('cinema', DAY_1, 'expense', 3.5, { details: 'Cinema', method: 'FunIncome' }),
  entry('moved', '2026-12-15', 'expense', 5, { details: 'Fun income to Revolut Savings', method: 'AIB', funIncome: true }),
  // Rows that must never move the pot:
  entry('before', '2026-11-20', 'credit', 999, { details: 'Before the start' }),
  entry('future', shiftDays(1), 'credit', 999, { details: 'Future income' }),
  entry('funcredit', '2026-12-10', 'credit', 300, { details: 'Fun income credit', method: 'FunIncome' }),
  entry('transfercredit', '2026-12-11', 'credit', 400, { details: 'Transfer credit', transferId: 'tr1' }),
  entry('transferexpense', '2026-12-11', 'expense', 400, { details: 'Transfer expense', method: 'Revolut', transferId: 'tr1' }),
  entry('aibspend', '2026-12-31', 'expense', 2, { details: 'AIB spending', method: 'AIB' }),
];
const SAMPLE_TODAY = TODAY;
const SAMPLE_LEDGER = funIncomeLedger(SAMPLE, { todayIso: SAMPLE_TODAY, rates: RATES, isIncome, isSpending });

// ============================================================
// 1. The calculation (pure)
// ============================================================
test('fun income rate: the latest dated step on or before the entry, default 1%', () => {
  assert.equal(funIncomeRateAt([], '2026-12-31'), 1);
  assert.equal(funIncomeRateAt(RATES, '2026-11-24'), 1, 'a date before the first step keeps the 1% default');
  assert.equal(funIncomeRateAt(RATES, '2026-11-25'), 1);
  assert.equal(funIncomeRateAt(RATES, RATE_STEP_FROM), 2);
  assert.equal(funIncomeRateAt(RATES, '2027-01-01'), 2, 'the last step stays in force after it');
});

test('fun income ledger: real rules, per-row rounding and newest-first rows', () => {
  assert.deepEqual(
    { accrued: SAMPLE_LEDGER.accrued, moved: SAMPLE_LEDGER.moved, spent: SAMPLE_LEDGER.spent, balance: SAMPLE_LEDGER.balance, pot: SAMPLE_LEDGER.pot },
    { accrued: 2001, moved: 500, spent: 350, balance: 1151, pot: 1151 },
  );
  assert.deepEqual(SAMPLE_LEDGER.rows.map(r => r.id), ['bonus', 'cinema', 'moved', 'salary'],
    'newest first; excluded rows are not in the list');
  const salary = SAMPLE_LEDGER.rows.find(r => r.id === 'salary');
  assert.deepEqual({ base: salary.base, rate: salary.rate, amount: salary.amount }, { base: 100055, rate: 1, amount: 1001 },
    '€1000.55 at 1% rounds once on the row to €10.01');
  const bonus = SAMPLE_LEDGER.rows.find(r => r.id === 'bonus');
  assert.deepEqual({ base: bonus.base, rate: bonus.rate, amount: bonus.amount }, { base: 50000, rate: 2, amount: 1000 });
  assert.equal(SAMPLE_LEDGER.rows.find(r => r.id === 'cinema').kind, 'spent');
  assert.equal(SAMPLE_LEDGER.rows.find(r => r.id === 'moved').kind, 'moved');
  assert.equal(SAMPLE_LEDGER.rows.some(r => ['before', 'future', 'funcredit', 'transfercredit', 'transferexpense', 'aibspend'].includes(r.id)), false);
});

test('fun income ledger: rows tie on date keep a stable order and an empty ledger is one zero sum', () => {
  const same = [
    entry('a', '2026-12-31', 'credit', 100, { createdAt: '2026-12-31T08:00:00.000Z' }),
    entry('b', '2026-12-31', 'credit', 200, { createdAt: '2026-12-31T09:00:00.000Z' }),
  ];
  const led = funIncomeLedger(same, { todayIso: '2026-12-31', rates: [{ from: '2026-11-25', pct: 2 }], isIncome, isSpending });
  assert.deepEqual(led.rows.map(r => r.id), ['b', 'a']);
  assert.equal(led.balance, 600);
  const empty = funIncomeLedger([], { todayIso: '2026-12-31', rates: [], isIncome, isSpending });
  assert.deepEqual({ rows: empty.rows, accrued: empty.accrued, moved: empty.moved, spent: empty.spent, balance: empty.balance }, { rows: [], accrued: 0, moved: 0, spent: 0, balance: 0 });
  const over = funIncomeLedger([entry('x', '2026-12-30', 'expense', 50, { funIncome: true })], { todayIso: '2026-12-31', rates: [], isIncome, isSpending });
  assert.equal(over.balance, -5000, 'a transfer bigger than the set-aside leaves a negative balance');
  assert.equal(over.pot, -5000, 'pot is the same balance the card prints');
});

// ============================================================
// Browser harness
// ============================================================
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

async function openSeeded(width, height, { phone = false, entries = SAMPLE, rates = RATES } = {}) {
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
  }, JSON.stringify({ ...fixture, entries, settings: { ...fixture.settings, funIncomeRates: rates } }));
  await page.goto(`${base}/#balances`, { waitUntil: 'load' });
  await page.waitForFunction(() => !!window.__cents && !document.getElementById('splash'), null, { timeout: 25000 });
  await page.waitForSelector('.fun-income-open', { timeout: 15000 });
  return { context, page, errors };
}

const dialog = page => page.locator('.modal-bg .modal[role="dialog"][aria-label="Fun income history"]');

async function panelState(page) {
  return page.evaluate(() => {
    const modal = document.querySelector('.modal-bg .modal[role="dialog"][aria-label="Fun income history"]');
    if (!modal) return null;
    const r = modal.getBoundingClientRect();
    return {
      stats: [...modal.querySelectorAll('.fun-income-stat')].map(el => ({
        label: el.querySelector('.eyebrow')?.textContent || '',
        value: el.querySelector('.fun-income-stat-value')?.textContent || '',
      })),
      summary: modal.querySelector('.fun-income-history-summary')?.textContent || '',
      rows: [...modal.querySelectorAll('.fun-income-history-row')].map(el => ({
        kind: el.dataset.kind,
        date: el.querySelector('.fun-income-history-date')?.textContent || '',
        detail: el.querySelector('.fun-income-history-detail')?.textContent || '',
        meta: el.querySelector('.fun-income-history-meta')?.textContent || '',
        amount: el.querySelector('.fun-income-history-amount')?.textContent || '',
      })),
      addUp: [...modal.querySelectorAll('.fun-income-add-up-line')].map(el => [...el.children].map(c => c.textContent).join(' ')),
      empty: modal.querySelector('.fun-income-empty')?.textContent || null,
      rect: { left: r.left, right: r.right, top: r.top, bottom: r.bottom },
      vw: innerWidth, vh: innerHeight,
      pageOverflow: document.documentElement.scrollWidth > innerWidth,
      modalOverflow: modal.scrollWidth > modal.clientWidth + 1,
    };
  });
}

// ============================================================
// 2. Desktop: the panel shows the real records and the sum
// ============================================================
test('1440px: clicking the Fun income card opens its history with the same figures and real entries', async () => {
  const { context, page, errors } = await openSeeded(1440, 1000);
  try {
    const cardText = (await page.locator('.fun-income-row').textContent()).replace(/\s+/g, ' ');
    assert.ok(cardText.includes('Fun income'), 'the Fun income card is on screen');
    assert.ok(cardText.includes('€11.51 waiting to transfer · current rate 2% · income counted from 25 Nov 2026'), `the card keeps its summary line (${cardText})`);
    const opener = page.locator('.fun-income-open');
    assert.equal(await opener.evaluate(el => el.tagName), 'BUTTON', 'the card opens from a real button');
    assert.equal(await page.getByRole('button', { name: 'Move €11.51 fun income to Revolut Savings' }).count(), 1, 'the Transfer button is still separate');

    await opener.click();
    await page.waitForSelector('.modal-bg .modal[aria-label="Fun income history"]');
    const p = await panelState(page);
    assert.ok(p, 'the dialog is open');
    assert.ok(p.summary.includes('€11.51 waiting to transfer · current rate 2% · income counted from 25 Nov 2026'), 'the same summary as the card');
    assert.deepEqual(p.stats, [
      { label: 'Waiting to transfer', value: '€11.51' },
      { label: 'Current rate', value: '2%' },
      { label: 'Counted from', value: '25 Nov 2026' },
    ]);
    assert.deepEqual(p.rows.map(r => r.kind), ['income', 'spent', 'moved', 'income'], 'real entries, newest first');
    assert.deepEqual(p.rows[0], { kind: 'income', date: `${p.rows[0].date}`, detail: 'Bonus', meta: '€500.00 × 2%', amount: '+€10.00' });
    assert.match(p.rows[0].date, /\d{1,2} \w{3} \d{4}$/u, 'each row shows a full date');
    assert.deepEqual([p.rows[1].detail, p.rows[1].meta, p.rows[1].amount], ['Cinema', 'Paid from Fun income', '−€3.50']);
    assert.deepEqual([p.rows[2].detail, p.rows[2].meta, p.rows[2].amount], ['Fun income to Revolut Savings', 'Already moved to Revolut Savings', '−€5.00']);
    assert.deepEqual([p.rows[3].detail, p.rows[3].meta, p.rows[3].amount], ['November salary', '€1000.55 × 1%', '+€10.01']);
    assert.deepEqual(p.addUp, [
      'Income set aside €20.01',
      'Spent from Fun income −€3.50',
      'Already moved to Revolut Savings −€5.00',
      'Waiting to transfer €11.51',
    ], 'the sum lands on the waiting figure');
    assert.equal(p.empty, null, 'a populated ledger has no empty-state line');
    assert.equal(p.pageOverflow, false, 'no horizontal overflow on the page');
    assert.equal(p.modalOverflow, false, 'no horizontal overflow inside the dialog');
    assert.deepEqual(errors, [], 'no console errors');
  } finally {
    await context.close();
  }
});

// ============================================================
// 3. Closing every way, focus return, Enter and Space
// ============================================================
test('Escape, Close and a click outside close the panel and return focus to the card; Enter and Space open it', async () => {
  const { context, page, errors } = await openSeeded(1440, 1000);
  try {
    const opener = page.locator('.fun-income-open');
    const focusOnCard = () => opener.evaluate(el => document.activeElement === el);

    await opener.focus();
    assert.equal(await focusOnCard(), true);
    await page.keyboard.press('Enter');
    await page.waitForSelector('.modal-bg .modal[aria-label="Fun income history"]');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.modal-bg'));
    assert.equal(await focusOnCard(), true, 'Escape closes and focus returns to the card');

    await page.keyboard.press('Space');
    await page.waitForSelector('.modal-bg .modal[aria-label="Fun income history"]');
    await page.locator('.modal[aria-label="Fun income history"]').getByRole('button', { name: 'Close' }).click();
    await page.waitForFunction(() => !document.querySelector('.modal-bg'));
    assert.equal(await focusOnCard(), true, 'the Close button closes and focus returns to the card');

    await opener.click();
    await page.waitForSelector('.modal-bg .modal[aria-label="Fun income history"]');
    // Click outside: the backdrop itself, away from the dialog card.
    await page.locator('.modal-bg').click({ position: { x: 8, y: 8 } });
    await page.waitForFunction(() => !document.querySelector('.modal-bg'));
    assert.equal(await focusOnCard(), true, 'a click outside closes and focus returns to the card');
    assert.deepEqual(errors, [], 'no console errors');
  } finally {
    await context.close();
  }
});

// ============================================================
// 4. Phone width
// ============================================================
test('390px: a tap opens the panel and it fits the 390px width with no horizontal scroll', async () => {
  const { context, page, errors } = await openSeeded(390, 844, { phone: true });
  try {
    await page.locator('.fun-income-open').tap();
    await page.waitForSelector('.modal-bg .modal[aria-label="Fun income history"]');
    const p = await panelState(page);
    assert.ok(p, 'the dialog is open');
    assert.ok(p.rect.left >= -0.5 && p.rect.right <= p.vw + 0.5, `the dialog fits the viewport (${JSON.stringify(p.rect)} in ${p.vw})`);
    assert.ok(p.rect.right - p.rect.left <= 390, 'the dialog width is at most the 390px viewport');
    assert.equal(p.pageOverflow, false, 'the page has no horizontal overflow');
    assert.equal(p.modalOverflow, false, 'the dialog has no horizontal overflow');
    assert.equal(p.rows.length, 4, 'the real entries are listed');
    assert.ok(p.stats.length === 3, 'the summary figures are shown');
    assert.deepEqual(errors, [], 'no console errors');
  } finally {
    await context.close();
  }
});

// ============================================================
// 5. Empty state
// ============================================================
test('no fun income entries yet: the panel shows one plain empty-state line instead of a list', async () => {
  // One ordinary expense keeps the app out of first-run setup; it does not touch Fun income.
  const { context, page, errors } = await openSeeded(1440, 1000, {
    entries: [entry('coffee', TODAY, 'expense', 3, { details: 'Coffee', method: 'AIB' })],
    rates: [],
  });
  try {
    await page.locator('.fun-income-open').click();
    await page.waitForSelector('.modal-bg .modal[aria-label="Fun income history"]');
    const p = await panelState(page);
    assert.equal(p.empty, 'No fun income entries yet.', 'one plain empty-state line');
    assert.equal(p.rows.length, 0, 'no entry rows');
    assert.equal(p.addUp.length, 0, 'no sum of nothing');
    assert.deepEqual(p.stats, [
      { label: 'Waiting to transfer', value: '€0.00' },
      { label: 'Current rate', value: '1%' },
      { label: 'Counted from', value: '25 Nov 2026' },
    ]);
    assert.deepEqual(errors, [], 'no console errors');
  } finally {
    await context.close();
  }
});
