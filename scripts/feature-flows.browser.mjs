#!/usr/bin/env node
/**
 * Browser leg for the gift-card/reminder flow. The pure guards can prove the
 * data rules; this drives the surfaces the user actually presses:
 *
 *   · the default weekly reminder can be completed with one explicit Done;
 *   · the manager then shows the next due date rather than just the cadence;
 *   · a manual check and a CSV import both write the card's check line;
 *   · an archived card disappears, can be shown, and restore makes it active
 *     again when no other card is active.
 *
 * Like the screen fixture leg, this is deliberately hand-run: Playwright is not
 * a repo dependency. Run:
 *
 *   node scripts/feature-flows.browser.mjs
 *
 * It resolves Playwright from CENTS_PLAYWRIGHT, the repo, or ../design-system.
 * The server is loopback-only and serves this checkout under the production CSP.
 */
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, resolve, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateState } from '../storage.js';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const KEY = 'cents:p/personal/state';
const frozen = new Date('2026-11-04T12:00:00Z');

/* The storage layer's own FNV-1a document checksum. Repeating the four lines
   here keeps this test independent of a browser build of storage.js; the
   guard below would quarantine the document if the two ever disagreed. */
function checksum(state) {
  const json = JSON.stringify(state, (key, value) => (key === '_checksum' ? undefined : value));
  let hash = 2166136261;
  for (let i = 0; i < json.length; i++) {
    hash ^= json.charCodeAt(i);
    hash = (hash + (hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24)) | 0;
  }
  return hash >>> 0;
}

const state = validateState({
  entries: [{
    id: 'gc-load-1',
    createdAt: '2026-11-04T09:00:00.000Z',
    date: '2026-11-04',
    type: 'credit',
    category: 'GC',
    details: 'Gift card load',
    amount: 50,
    method: 'TG',
    giftCard: '1234',
    note: 'Tesco gift card •1234',
  }],
  settings: {
    monthlyBudget: 1000,
    tescoGiftCard: { last4: '1234', since: '2026-11-04' },
    giftCardMeta: { 'TG:1234': { threshold: 5, expiresOn: '2026-11-20' } },
    reminders: {
      'tesco-gc-csv': {
        label: 'Tesco gift card check',
        cadence: 'weekly',
        weekday: 1,
        dayOfMonth: 1,
        action: 'tesco-csv',
        enabled: true,
        deletedAt: '',
      },
    },
  },
});
const fixture = { ...state, _checksum: checksum(state) };

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
};
const csp = /^\s+Content-Security-Policy:\s*(.+)$/m.exec(readFileSync(join(root, '_headers'), 'utf8'))?.[1]?.trim();

function startServer() {
  return new Promise((ready, reject) => {
    const server = createServer((req, res) => {
      let pathname;
      try { pathname = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname); }
      catch { res.writeHead(400).end('bad request'); return; }
      if (pathname === '/') pathname = '/index.html';
      const file = resolve(root, '.' + pathname);
      const inside = file === root || file.startsWith(root + sep);
      if (!inside || !existsSync(file) || !statSync(file).isFile()) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('not found');
        return;
      }
      res.writeHead(200, {
        'content-type': MIME[extname(file)] || 'application/octet-stream',
        'cache-control': 'no-store',
        ...(csp ? { 'content-security-policy': csp } : {}),
      });
      res.end(readFileSync(file));
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => ready(server));
  });
}

async function loadPlaywright() {
  const shape = mod => (mod?.chromium ? mod : mod?.default);
  for (const spec of [process.env.CENTS_PLAYWRIGHT, '@playwright/test', 'playwright'].filter(Boolean)) {
    try {
      const found = shape(await import(spec));
      if (found?.chromium) return found;
    } catch { /* try the next location */ }
  }
  throw new Error('Could not load Playwright. Set CENTS_PLAYWRIGHT to its entry file, or install @playwright/test.');
}

const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok: !!ok, detail });
const includes = (name, haystack, needle) => check(name, String(haystack).includes(needle), `missing ${JSON.stringify(needle)}`);

const server = await startServer();
const base = `http://127.0.0.1:${server.address().port}`;
let browser;
let context;
const pageErrors = [];

try {
  const { chromium } = await loadPlaywright();
  browser = await chromium.launch();
  context = await browser.newContext({ viewport: { width: 1200, height: 900 } });
  const page = await context.newPage();
  page.on('pageerror', error => { pageErrors.push(error.message); console.error('PAGE ERROR:', error.message); });
  page.on('console', message => { if (message.type() === 'error') console.error('CONSOLE:', message.text()); });
  await page.clock.setFixedTime(frozen);

  await page.goto(`${base}/404.html`, { waitUntil: 'load' });
  await page.evaluate(([key, raw]) => localStorage.setItem(key, raw), [KEY, JSON.stringify(fixture)]);
  await page.goto(`${base}/`, { waitUntil: 'networkidle' });
  try {
    await page.locator('.financial-pulse').waitFor({ timeout: 15000 });
    // A headless tab can keep the decorative splash in front of the app; the
    // flow tests the app, not the splash, so remove the inert overlay here.
    await page.evaluate(() => document.querySelector('#splash')?.remove());
  } catch (error) {
    console.error('BODY:', (await page.locator('body').innerText()).slice(0, 1200));
    console.error('STORED:', (await page.evaluate(key => localStorage.getItem(key), KEY) || '').slice(0, 240));
    throw error;
  }
  const appText = async () => (await page.locator('#app').innerText()).replace(/\s+/g, ' ').trim();
  const go = async (hash, marker) => {
    await page.evaluate(value => { location.hash = value; }, hash);
    await page.waitForFunction(text => document.querySelector('#app')?.innerText.includes(text), marker, { timeout: 15000 });
  };
  const openMenu = async () => {
    await page.locator('.menu-trigger').click();
    await page.locator('.menu-backdrop').waitFor({ timeout: 5000 });
  };

  /* 1. One explicit completion clears the default weekly reminder. */
  await go('#dashboard', 'Tesco gift card check');
  check('the default Tesco reminder is due on a Wednesday', (await appText()).includes('Tesco gift card check'));
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('#app')?.innerText.includes('Tesco gift card check'), null, { timeout: 5000 });
  check('Done removes the reminder from the dashboard', !(await appText()).includes('Tesco gift card check'));

  /* 2. The manager previews the next due date, not just the cadence. */
  await openMenu();
  await page.getByText('Reminders', { exact: true }).click();
  await page.getByRole('dialog', { name: 'Reminders' }).waitFor({ timeout: 5000 });
  const manager = (await page.getByRole('dialog', { name: 'Reminders' }).innerText()).replace(/\s+/g, ' ');
  includes('the reminder manager shows the next Monday', manager, 'Next Monday');
  includes('the next due preview names 9 Nov', manager, '9 Nov');
  await page.getByRole('button', { name: 'Close', exact: true }).click();

  /* 3. A manual check writes a check line and a history row. */
  await go('#balances', 'Tesco •1234');
  await page.locator('button[aria-label="Tesco •1234 history"]').click();
  await page.getByRole('button', { name: 'Mark checked', exact: true }).click();
  await page.getByRole('dialog').waitFor({ timeout: 5000 });
  const manualDialog = (await page.getByRole('dialog').innerText()).replace(/\s+/g, ' ');
  includes('the manual check is in the check history', manualDialog, 'Manual check');
  includes('the manual check updates the status line', manualDialog, 'Checked manually');
  await page.getByRole('button', { name: 'Close', exact: true }).click();

  /* 4. A CSV import adds a spend and records the weekly check. */
  await openMenu();
  await page.getByText('Data', { exact: true }).click();
  await page.getByText('Import Tesco gift card', { exact: true }).click();
  const importDialog = page.getByRole('dialog', { name: 'Import Tesco gift card' });
  await importDialog.waitFor({ timeout: 5000 });
  await importDialog.getByLabel('Gift card last 4 digits').fill('1234');
  // The importer body-attaches its file input so opening the OS picker is not
  // inside the dialog's focus trap; target it by its own label.
  await page.locator('input[type=file][aria-label="Choose a Tesco gift card CSV"]').setInputFiles({
    name: 'tesco.csv', mimeType: 'text/csv',
    buffer: Buffer.from('Date,Amount\n04/11/2026,7.77\n'),
  });
  await page.getByText('1 transaction ready', { exact: false }).waitFor({ timeout: 5000 });
  await page.getByRole('button', { name: 'Add 1', exact: true }).click();
  await page.locator('.swal2-confirm').click();
  try {
    await page.waitForFunction(() => document.querySelector('#app')?.innerText.includes('CSV checked'), null, { timeout: 10000 });
  } catch (error) {
    console.error('AFTER IMPORT:', await appText());
    console.error('CHECKS:', await page.evaluate(key => JSON.parse(localStorage.getItem(key) || '{}').settings?.giftCardChecks, KEY));
    throw error;
  }
  includes('the imported spend is on the card row', await appText(), '7.77');
  includes('the CSV import records its source', await appText(), 'CSV checked');

  /* 5. Archive, show archived, and restore to the active slot. */
  await page.locator('button[aria-label="Tesco •1234 history"]').click();
  await page.getByRole('button', { name: 'Archive card', exact: true }).click();
  await page.locator('.swal2-confirm').click();
  await page.waitForFunction(() => !document.querySelector('#app')?.innerText.includes('Tesco •1234'), null, { timeout: 5000 });
  includes('the archived card is out of the active list', await appText(), 'Show archived (1)');
  await page.getByText('Show archived (1)', { exact: true }).click();
  await page.getByText('no longer active', { exact: true }).waitFor({ timeout: 5000 });
  await page.locator('button[aria-label="Restore Tesco •1234"]').click();
  await page.getByRole('button', { name: 'New Tesco gift card' }).waitFor({ timeout: 5000 });
  check('restoring with no active card makes the card active again',
    await page.getByRole('button', { name: 'New Tesco gift card' }).count() === 1);

  check('no page error', pageErrors.length === 0, pageErrors.join('; '));
} finally {
  await context?.close().catch(() => {});
  await browser?.close().catch(() => {});
  server.closeAllConnections?.();
  await new Promise(done => server.close(done));
}

for (const result of results) {
  console.log(`${result.ok ? 'ok  ' : 'FAIL'}  ${result.name}${result.ok || !result.detail ? '' : ` - ${result.detail}`}`);
}
const failed = results.filter(result => !result.ok);
if (failed.length) {
  console.error(`\nfeature-flows: ${failed.length} of ${results.length} check(s) failed`);
  process.exit(1);
}
console.log(`feature-flows: OK - ${results.length} browser checks`);
