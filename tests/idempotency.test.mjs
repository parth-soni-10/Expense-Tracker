#!/usr/bin/env node
/**
 * Idempotency pass: every real write path is fired twice, at the same instant
 * where the runtime allows it, plus the real user cases (double click, retry,
 * sync replay, two tabs).
 *
 * Server paths are called directly (sync PUT, setup-token issue + concurrent
 * redeem, feedback POST with one Idempotency-Key). Client paths run in real
 * Chromium against the real app and storage modules.
 *
 * Run from the repository root:
 *
 *   node --test tests/*.test.mjs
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
if (!CSP) throw new Error('_headers carries no Content-Security-Policy.');

const fixture = readFileSync(join(root, 'scripts/fixtures/expense-tracker-v1.schema2.json'), 'utf8');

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

async function openPage(hash = '#add') {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto(`${base}/404.html`, { waitUntil: 'load' });
  await page.evaluate(async raw => {
    const { saveState, validateState } = await import('/storage.js');
    saveState(validateState(JSON.parse(raw)));
  }, fixture);
  await page.goto(`${base}/${hash}`, { waitUntil: 'load' });
  await page.waitForFunction(() => !!window.__cents && (document.getElementById('app')?.children.length || 0) > 0, null, { timeout: 20000 });
  await page.waitForFunction(() => !document.getElementById('splash'), null, { timeout: 15000 });
  await page.waitForTimeout(200);
  return { context, page, pageErrors };
}

async function withPage(hash, fn) {
  const { context, page, pageErrors } = await openPage(hash);
  try {
    await fn(page);
    assert.deepEqual(pageErrors, [], 'no uncaught page errors');
  } finally {
    await context.close().catch(() => {});
  }
}

// ---- 1. Server routes: sync PUT, setup-token, feedback ----------------------
test('server write routes: concurrent sync PUT, token redeem and feedback replay each keep one result', async () => {
  process.env.APP_PASSWORD = 'test-password-1234';
  process.env.CENTS_SECRET = 'cents-root-secret-for-tests';
  delete process.env.GITHUB_TOKEN;
  delete process.env.REPO_OWNER;
  delete process.env.REPO_NAME;

  const { useBlobsModule } = await import('../netlify/functions/lib/store.mjs');
  const backing = new Map();
  useBlobsModule({
    getStore(name) {
      return {
        async get(key) { const value = backing.get(name + ':' + key); return value === undefined ? null : value; },
        async set(key, value) { backing.set(name + ':' + key, String(value)); return { modified: true }; },
        async delete(key) { backing.delete(name + ':' + key); return { deleted: true }; },
        async list() { return { blobs: [] }; },
      };
    },
  });

  const { default: sync } = await import('../netlify/functions/sync.mjs');
  const callSync = (method, body) => sync(new Request('https://cents.test/api/sync', {
    method,
    headers: { 'content-type': 'application/json', 'x-cents-password': 'test-password-1234' },
    body: body ? JSON.stringify(body) : undefined,
  }), {});

  const doc = {
    version: 2,
    entries: [{ id: 'e1', date: '2026-09-20', type: 'expense', method: 'AIB', category: 'gro', amount: 12.5, details: 'milk', note: '' }],
    settings: { monthlyBudget: 750 },
  };
  const seed = await callSync('PUT', { content: doc, sha: null });
  const seedBody = await seed.json();
  assert.equal(seed.status, 200);
  assert.ok(seedBody.sha, 'seed write returns a version');

  // Two saves from the same version, at the same instant: exactly one winner.
  const [syncA, syncB] = await Promise.all([
    callSync('PUT', { content: { ...doc, settings: { monthlyBudget: 1201 } }, sha: seedBody.sha }),
    callSync('PUT', { content: { ...doc, settings: { monthlyBudget: 1202 } }, sha: seedBody.sha }),
  ]);
  const [bodyA, bodyB] = [await syncA.json(), await syncB.json()];
  const winners = [bodyA, bodyB].filter(body => body.sha && !body.conflict);
  const losers = [bodyA, bodyB].filter(body => body.conflict);
  assert.equal(winners.length, 1, 'one concurrent save wins');
  assert.equal(losers.length, 1, 'the other is told to merge, not silently lost');
  const afterRace = await (await callSync('GET')).json();
  assert.equal(afterRace.sha, winners[0].sha, 'stored version is the winner');
  assert.equal(afterRace.content.entries.length, 1, 'the ledger was not duplicated');

  // Sync replay: re-pushing identical content with the current version is a
  // clean no-op, not a duplicate or a conflict.
  const replayContent = afterRace.content;
  const replay = await callSync('PUT', { content: replayContent, sha: afterRace.sha });
  const replayBody = await replay.json();
  assert.equal(replay.status, 200);
  assert.ok(!replayBody.conflict, 'identical replay is not a conflict');
  assert.equal(replayBody.sha, afterRace.sha, 'identical replay keeps the same version');
  const afterReplay = await (await callSync('GET')).json();
  assert.equal(afterReplay.content.entries.length, 1, 'replay adds no entries');

  // Setup token: issue once, redeem twice concurrently: one success, one 410.
  const { default: setupToken } = await import('../netlify/functions/setup-token.mjs');
  const issued = await setupToken(new Request('https://cents.test/api/setup-token', {
    method: 'POST', headers: { 'x-cents-password': 'test-password-1234' },
  }), {});
  assert.equal(issued.status, 200);
  const { token } = await issued.json();
  const redeem = () => setupToken(new Request('https://cents.test/api/setup-token', {
    method: 'POST', headers: { 'x-cents-setup-token': token },
  }), {});
  const [redeemA, redeemB] = await Promise.all([redeem(), redeem()]);
  assert.deepEqual([redeemA.status, redeemB.status].sort(), [200, 410], 'a setup token redeems exactly once');

  // Feedback: two identical POSTs with one Idempotency-Key map to one KV key.
  const { useFeedbackKv } = await import('../netlify/functions/lib/feedback-kv.mjs');
  const { default: feedback } = await import('../netlify/functions/feedback.mjs');
  const puts = [];
  useFeedbackKv({ async put(key, value, options) { puts.push({ key, value, options }); } });
  const postFeedback = () => feedback(new Request('https://cents.test/api/feedback', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': 'idem-feedback-1', 'cf-connecting-ip': '198.51.100.77' },
    body: JSON.stringify({ message: 'same note, once' }),
  }), {});
  const [fbA, fbB] = await Promise.all([postFeedback(), postFeedback()]);
  assert.equal(fbA.status, 201);
  assert.equal(fbB.status, 201);
  assert.equal(new Set(puts.map(p => p.key)).size, 1, 'both retries stored under one feedback key');
  useFeedbackKv(null);
});

// ---- 2. Client ledger writes ------------------------------------------------
test('client write paths: double fire and real double clicks create no duplicate', async () => {
  await withPage('#add', async page => {
    const result = await page.evaluate(async () => {
      const { saveState, validateState } = await import('/storage.js');
      const app = await import('/app.js');
      const s = app.state;
      const before = s.entries.length;

      // Local save: same document saved twice at once.
      const doc = validateState(JSON.parse(localStorage.getItem('expense-tracker:v1')));
      saveState(doc);
      saveState(doc);
      const savedEntries = JSON.parse(localStorage.getItem('expense-tracker:v1')).entries.length;

      // commitAdded replay: same batch (same ids) called twice at once.
      const note = { id: 'idem-note-1', createdAt: '2026-12-29T00:00:00.000Z', date: '2026-12-29', type: 'note', category: 'misc', details: 'idem replay note', amount: 0, method: 'AIB', note: '' };
      app.commitAdded([note], 'Idem note');
      app.commitAdded([note], 'Idem note');
      const noteCopies = s.entries.filter(e => e.id === 'idem-note-1').length;

      // First real expense, then a same-content duplicate with a new id; the
      // duplicate-confirm "Add anyway" button is double clicked.
      const base = { createdAt: '2026-12-29T00:00:00.000Z', date: '2026-12-29', type: 'expense', category: 'gro', amount: 4.5, method: 'AIB', details: 'Idem Coffee', note: '' };
      app.commitAdded([{ ...base, id: 'idem-c1' }], 'First coffee');
      app.commitAdded([{ ...base, id: 'idem-c2' }], 'Duplicate coffee');
      return { before, savedEntries, noteCopies };
    });
    assert.equal(result.savedEntries, result.before, 'saving the same document twice stores one copy');
    assert.equal(result.noteCopies, 1, 'replaying the same commit adds one note');

    const confirmClick = await page.evaluate(() => {
      const buttons = [...document.querySelectorAll('button')];
      const btn = buttons.find(b => /Add anyway/i.test(b.textContent || ''));
      if (!btn) return { found: false, labels: buttons.map(b => (b.textContent || '').trim()).filter(Boolean).slice(-8) };
      btn.click();
      btn.click();
      return { found: true };
    });
    assert.equal(confirmClick.found, true, `duplicate confirm has an Add anyway button: ${JSON.stringify(confirmClick)}`);
    const coffee = await page.evaluate(async () => {
      const { state } = await import('/app.js');
      return state.entries.filter(e => e.details === 'Idem Coffee' && e.amount === 4.5).map(e => e.id);
    });
    assert.equal(coffee.length, 2, 'Add anyway adds the duplicate once (first + confirmed)');
    assert.equal(new Set(coffee).size, 2, 'the double clicked confirm did not push the same id twice');
  });

  await withPage('#add', async page => {
    // Real UI double click on Save: a Note used to bypass the duplicate gate
    // and create two notes with fresh ids.
    const result = await page.evaluate(async () => {
      const { state } = await import('/app.js');
      const before = state.entries.length;
      document.querySelector('button[aria-controls="add-structured"]').click();
      const form = document.querySelector('#add-structured');
      [...form.querySelectorAll('button')].find(b => b.textContent.trim() === 'Note').click();
      await new Promise(r => setTimeout(r, 30));
      const desc = form.querySelector('#f-details');
      desc.value = 'idem structured note';
      desc.dispatchEvent(new Event('input', { bubbles: true }));
      const save = [...form.querySelectorAll('button')].find(b => /Save entry/.test(b.textContent));
      save.click();
      save.click();
      return { before, after: state.entries.length, notes: state.entries.filter(e => e.details === 'idem structured note').length };
    });
    assert.equal(result.notes, 1, 'double clicking Save creates one structured note');
    assert.equal(result.after, result.before + 1, 'only one entry was added');
  });
});

// ---- 3. Recurring payments and skips ---------------------------------------
test('recurring: Paid double click, pay replay and Skip double fire advance once', async () => {
  await withPage('#dashboard', async page => {
    const direct = await page.evaluate(async () => {
      const app = await import('/app.js');
      const s = app.state;
      const rec = { id: 'rec-idem-direct', details: 'Idem Direct Bill', amount: 30, category: 'misc', method: 'AIB', type: 'expense', frequency: 'monthly', dayOfMonth: 13, nextDate: '2026-10-13', note: '' };
      s.settings.recurring = [rec];
      app.payRecurringOn(rec, '2026-10-13');
      app.payRecurringOn(rec, '2026-10-13');
      const payRows = s.entries.filter(e => e.details === 'Idem Direct Bill').map(e => e.date);
      const afterPayNext = rec.nextDate;
      const skipRec = { ...rec, id: 'rec-idem-skip', details: 'Idem Skip Bill', nextDate: '2026-10-13' };
      s.settings.recurring.push(skipRec);
      app.skipRecurring(skipRec, skipRec.nextDate);
      app.skipRecurring(skipRec, skipRec.nextDate);
      return { payRows, afterPayNext, afterSkipNext: skipRec.nextDate };
    });
    assert.deepEqual(direct.payRows, ['2026-10-13'], 'paying the same occurrence twice logs one row');
    assert.equal(direct.afterPayNext, '2026-11-13', 'the schedule advances one month');
    assert.equal(direct.afterSkipNext, '2026-11-13', 'double Skip moves one month, not two');
  });

  await withPage('#dashboard', async page => {
    const ui = await page.evaluate(async () => {
      const app = await import('/app.js');
      const s = app.state;
      const rec = { id: 'rec-idem-ui', details: 'Idem UI Bill', amount: 45, category: 'misc', method: 'AIB', type: 'expense', frequency: 'monthly', dayOfMonth: 29, nextDate: '2026-12-29', note: '' };
      s.settings.recurring = [rec];
      app.render();
      await new Promise(r => setTimeout(r, 120));
      const row = document.querySelector('[data-rec-id="rec-idem-ui"]');
      const btn = row && [...row.querySelectorAll('button')].find(b => /Paid/.test(b.textContent || ''));
      if (!btn) return { found: false };
      btn.click();
      btn.click();
      await new Promise(r => setTimeout(r, 750));
      return { found: true, rows: s.entries.filter(e => e.details === 'Idem UI Bill').map(e => e.date), next: rec.nextDate };
    });
    assert.equal(ui.found, true, 'Paid button exists');
    assert.deepEqual(ui.rows, ['2026-12-29'], 'double clicking Paid logs one occurrence');
    assert.equal(ui.next, '2027-01-29', 'double clicking Paid advances the schedule once');
  });
});

// ---- 4. Tesco pay fills -----------------------------------------------------
test('Tesco fill: Fill, Auto-fill and manual fill each write one row per Thursday', async () => {
  await withPage('#dashboard', async page => {
    const fill = await page.evaluate(async () => {
      const app = await import('/app.js');
      const s = app.state;
      const seed = { id: 'seed-tesco-pay', createdAt: '2026-09-03T00:00:00.000Z', date: '2026-09-03', type: 'credit', category: 'misc', details: 'Tesco pay', amount: 300, method: 'AIB', note: '' };
      s.entries.push(seed);
      s.entries.sort((a, b) => a.date.localeCompare(b.date));
      app.fillThursday('2026-10-08');
      app.fillThursday('2026-10-08');
      return {
        rows: s.entries.filter(e => e.date === '2026-10-08' && e.details === 'Tesco pay').length,
        marked: !!(s.settings.tescoPayLedger && s.settings.tescoPayLedger['2026-10-08']),
      };
    });
    assert.equal(fill.rows, 1, 'firing Fill twice writes one Thursday row');
    assert.equal(fill.marked, true, 'the filled Thursday is marked');
  });

  await withPage('#dashboard', async page => {
    const auto = await page.evaluate(async () => {
      const app = await import('/app.js');
      const s = app.state;
      const seed = { id: 'seed-tesco-auto', createdAt: '2026-09-03T00:00:00.000Z', date: '2026-09-03', type: 'credit', category: 'misc', details: 'Tesco pay', amount: 300, method: 'AIB', note: '' };
      s.entries.push(seed);
      s.entries.sort((a, b) => a.date.localeCompare(b.date));
      app.autoFillAll(['2026-10-01', '2026-10-08']);
      app.autoFillAll(['2026-10-01', '2026-10-08']);
      return ['2026-10-01', '2026-10-08'].map(d => s.entries.filter(e => e.date === d && e.details === 'Tesco pay').length);
    });
    assert.deepEqual(auto, [1, 1], 'firing Auto-fill twice writes one row per Thursday');
  });

  await withPage('#dashboard', async page => {
    const manual = await page.evaluate(async () => {
      const app = await import('/app.js');
      const s = app.state;
      // No previous Tesco pay: fillThursday opens the amount modal.
      app.fillThursday('2026-10-15');
      const input = document.querySelector('input[aria-label="Amount"]');
      if (!input) return { modal: false };
      input.value = '120';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      const fillBtn = [...document.querySelectorAll('.modal button')].find(b => /^Fill/.test((b.textContent || '').trim()));
      if (!fillBtn) return { modal: true, button: false };
      fillBtn.click();
      fillBtn.click();
      return { modal: true, button: true, rows: s.entries.filter(e => e.date === '2026-10-15' && e.details === 'Tesco pay').length };
    });
    assert.equal(manual.modal, true, 'manual Tesco fill modal opened');
    assert.equal(manual.button, true, 'manual fill button exists');
    assert.equal(manual.rows, 1, 'double clicking manual Fill writes one row');
  });
});

// ---- 5. Balance Load/Withdraw and Save -------------------------------------
test('balances: double clicking Load and Save writes one adjustment each', async () => {
  await withPage('#balances', async page => {
    const load = await page.evaluate(async () => {
      const { state } = await import('/app.js');
      const before = state.entries.length;
      const opener = [...document.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') || '') === 'Load AIB bank');
      if (!opener) return { opened: false };
      opener.click();
      await new Promise(r => setTimeout(r, 30));
      const input = [...document.querySelectorAll('input')].find(i => (i.getAttribute('aria-label') || '').includes('load amount'));
      if (!input) return { opened: true, input: false };
      input.value = '25';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      const btn = [...document.querySelectorAll('.balance-editor-row[data-balance-method="AIB"] button')]
        .find(b => (b.textContent || '').trim() === 'Load' && !b.getAttribute('aria-label'));
      if (!btn) return { opened: true, input: true, button: false };
      btn.click();
      btn.click();
      const added = state.entries.slice().filter(e => e.method === 'AIB' && e.type === 'credit' && Number(e.amount) === 25);
      return { opened: true, input: true, button: true, before, after: state.entries.length, loads: added.length };
    });
    assert.equal(load.opened, true, 'Load opener exists');
    assert.equal(load.input, true, 'Load amount input opens');
    assert.equal(load.button, true, 'Load save button exists');
    assert.equal(load.loads, 1, 'double clicking Load writes one load entry');
    assert.equal(load.after, load.before + 1, 'only one entry was added by Load');
  });

  await withPage('#balances', async page => {
    const save = await page.evaluate(async () => {
      const { state } = await import('/app.js');
      const before = state.entries.length;
      const edit = [...document.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') || '') === 'Edit AIB bank balance');
      if (!edit) return { edit: false };
      edit.click();
      await new Promise(r => setTimeout(r, 30));
      const input = [...document.querySelectorAll('input')].find(i => (i.getAttribute('aria-label') || '') === 'AIB bank balance');
      if (!input) return { edit: true, input: false };
      const target = (parseFloat(input.value) || 0) + 10;
      input.value = target.toFixed(2);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      const btn = [...document.querySelectorAll('.balance-editor-row[data-balance-method="AIB"] button')]
        .find(b => (b.textContent || '').trim() === 'Save');
      if (!btn) return { edit: true, input: true, button: false };
      btn.click();
      btn.click();
      return { edit: true, input: true, button: true, before, after: state.entries.length };
    });
    assert.equal(save.edit, true, 'Edit balance opener exists');
    assert.equal(save.input, true, 'balance input opens');
    assert.equal(save.button, true, 'balance Save button exists');
    assert.equal(save.after, save.before + 1, 'double clicking Save writes one adjustment entry');
  });
});

// ---- 6. Two tabs and merge replay ------------------------------------------
test('two tabs write at once and converge with no lost or duplicated entry', async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  try {
    const pageA = await context.newPage();
    const pageB = await context.newPage();
    const errors = [];
    pageA.on('pageerror', error => errors.push('A: ' + error.message));
    pageB.on('pageerror', error => errors.push('B: ' + error.message));

    await pageA.goto(`${base}/404.html`, { waitUntil: 'load' });
    await pageA.evaluate(async raw => {
      const { saveState, validateState } = await import('/storage.js');
      saveState(validateState(JSON.parse(raw)));
    }, fixture);
    await Promise.all([
      pageA.goto(`${base}/#add`, { waitUntil: 'load' }),
      pageB.goto(`${base}/#add`, { waitUntil: 'load' }),
    ]);
    await Promise.all([pageA, pageB].map(page => page.waitForFunction(
      () => !!window.__cents && (document.getElementById('app')?.children.length || 0) > 0,
      null, { timeout: 20000 },
    )));

    await Promise.all([
      pageA.evaluate(async () => {
        const app = await import('/app.js');
        const e = { id: 'idem-tab-a', createdAt: '2026-12-29T00:00:00.000Z', date: '2026-12-29', type: 'expense', category: 'gro', amount: 3, method: 'AIB', details: 'Tab A entry', note: '' };
        app.commitAdded([e], 'Tab A');
        return app.state.entries.filter(x => x.id === 'idem-tab-a').length;
      }),
      pageB.evaluate(async () => {
        const app = await import('/app.js');
        const e = { id: 'idem-tab-b', createdAt: '2026-12-29T00:00:00.000Z', date: '2026-12-29', type: 'expense', category: 'gro', amount: 4, method: 'AIB', details: 'Tab B entry', note: '' };
        app.commitAdded([e], 'Tab B');
        return app.state.entries.filter(x => x.id === 'idem-tab-b').length;
      }),
    ]);
    await pageA.waitForTimeout(600);
    const readIds = page => page.evaluate(() => JSON.parse(localStorage.getItem('expense-tracker:v1')).entries.map(e => e.id));
    const idsA = await readIds(pageA);
    const idsB = await readIds(pageB);
    for (const [label, ids] of [['A', idsA], ['B', idsB]]) {
      assert.ok(ids.includes('idem-tab-a'), `tab ${label} keeps tab A entry: ${ids.join(',')}`);
      assert.ok(ids.includes('idem-tab-b'), `tab ${label} keeps tab B entry: ${ids.join(',')}`);
      assert.equal(new Set(ids).size, ids.length, `tab ${label} has no duplicate ids`);
    }
    assert.deepEqual(errors, [], 'no uncaught page errors');
  } finally {
    await context.close().catch(() => {});
  }
});

test('merge replay: merging the same local and cloud document twice does not duplicate entries', async () => {
  const { mergeStates } = await import('../sync-merge.js');
  const local = {
    schemaVersion: 2,
    entries: [{ id: 'local-1', createdAt: '2026-12-29T00:00:00.000Z', date: '2026-12-29', type: 'expense', category: 'gro', amount: 5, method: 'AIB', details: 'Local', note: '' }],
    settings: {},
  };
  const cloud = {
    schemaVersion: 2,
    entries: [{ id: 'cloud-1', createdAt: '2026-12-29T00:00:00.000Z', date: '2026-12-29', type: 'expense', category: 'gro', amount: 6, method: 'AIB', details: 'Cloud', note: '' }],
    settings: {},
  };
  const once = mergeStates(local, cloud);
  const twice = mergeStates(once, cloud);
  assert.equal(once.entries.length, 2, 'merge unions both entries');
  assert.equal(twice.entries.length, 2, 'replaying merge keeps two entries');
  assert.deepEqual(twice.entries.map(e => e.id).sort(), ['cloud-1', 'local-1']);
});
