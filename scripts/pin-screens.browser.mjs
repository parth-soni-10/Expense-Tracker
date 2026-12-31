#!/usr/bin/env node
/**
 * Gate C, part 2 - the browser leg. Load the frozen document into the real,
 * rendered app behind the test PIN, in a fresh Playwright context, and assert
 * that the screens agree with the document.
 *
 * Part 1 (`scripts/test-load-existing.mjs`) proves the storage contract: the
 * ported core reads, saves and round-trips the fixture unchanged in an
 * in-memory context. This half proves the other end of Gate C: the app a person
 * actually sees renders *that document* - the same net worth, the same eight
 * entries, the same checkpoint, the same categories - rather than merely
 * accepting its bytes.
 *
 * What makes it a fresh context, and why that matters:
 *   · `browser.newContext()` starts with empty storage for this origin, and the
 *     run asserts that before writing anything. No device is read: the browser
 *     is a fresh context with no ledger, no PIN and no credential. The only
 *     things it ever holds are the fixture and its PIN.
 *   · The document is written under `expense-tracker:v1` - the real key -
 *     and a PIN is seeded under `cents:privacySettings` the way the Privacy
 *     lock screen stores one: PBKDF2 with the app's own iteration count. There
 *     is no built-in PIN to unlock with any more, so a leg that wants a lock
 *     has to make one - and a run with no seeded credential is asserted to open
 *     without one.
 *   · The clock is pinned inside the fixture's own month. The fixture is frozen
 *     (October 2026), so a dashboard keyed on "this month" would go blank the
 *     moment the calendar moved past it; `page.clock.setFixedTime` a day after
 *     its newest entry makes every figure deterministic forever. Timers are
 *     untouched - only the wall clock is fixed.
 *   · The page is served with the production `Content-Security-Policy` from
 *     `_headers`, applied to every response, so a figure that renders only when
 *     the policy is relaxed cannot pass here.
 *
 * It uses Playwright, which this repo deliberately does not depend on: the
 * guard suite is twenty-one pure-Node checks with no install step. So this leg is
 * kept out of `run-guards.mjs` (and CI) rather than making every push install a
 * browser. Run it by hand before the cutover:
 *
 *   node scripts/pin-screens.browser.mjs
 *
 * Playwright is resolved from, in order: `$CENTS_PLAYWRIGHT`, this repo's own
 * `node_modules` (if it ever has them), then the shared tooling project's
 * install (`../design-system`), which is where it lives in this workspace.
 *
 * The fixture is `scripts/fixtures/expense-tracker-v1.schema2.json`, built by
 * `scripts/make-cents-fixture.mjs` with the OLD modules. Nothing here writes to
 * it, and nothing here touches the deployed site: the server is a loopback
 * static server over this checkout.
 */
import { createServer } from 'node:http';
import { pbkdf2Sync, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
/* `CENTS_FIXTURE` exists so a deliberately broken copy can prove the leg fails;
   the frozen document itself is what runs by default. */
const FIXTURE = resolve(here, process.env.CENTS_FIXTURE || 'fixtures/expense-tracker-v1.schema2.json');
/* The ledger's key, imported from storage.js rather than typed here: a leg that
   spells it itself keeps seeding a key the app may have renamed away from. */
const { STATE_KEY: KEY } = await import('../storage.js');
/* The app stamps existing shifts with the rate for their date and locks any
   shift past the pay cutoff at boot, so the stored document is the seeded one
   after that same migration - computed with the app's own helpers. */
const { backfillBasePayRates, lockDueShifts } = await import('../tesco-pay.js');
const PRIVACY_KEY = 'cents:privacySettings';
/* A PIN this run invents. The app ships no credential of its own, so the lock
   this leg exercises is one it seeds exactly as the Privacy lock screen would;
   `check-pin-screens.mjs` holds the iteration count to app.js's. */
const PIN = 'test4242';
const PBKDF2_ITERATIONS = 310_000;
const MINUS = '\u2212';

const fixture = JSON.parse(readFileSync(FIXTURE, 'utf8'));
const entries = fixture.entries;
if (!Array.isArray(entries) || !entries.length) throw new Error(`${FIXTURE}: no entries - the fixture is not usable.`);

/* ── what the fixture says the screens must say ──────────────────────────────
   Every expectation below is derived from the document, not typed from a
   screenshot, so a regenerated fixture moves the expectations with it. The two
   rules that are not obvious are commented where they are used. */
const money = n => '€' + n.toFixed(2);
const grouped = n => '€' + n.toLocaleString('en-IE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/* Transfers move money between the reader's own accounts: the app lists both
   legs but counts neither in the month's spending or income. */
const delta = e => (e.type === 'credit' ? e.amount : e.type === 'expense' ? -e.amount : 0);
const spend = entries.filter(e => e.type === 'expense' && !e.transferId).reduce((s, e) => s + e.amount, 0);
const income = entries.filter(e => e.type === 'credit' && !e.transferId).reduce((s, e) => s + e.amount, 0);
const categoryTotals = {};
for (const e of entries) {
  if (e.type !== 'expense' || e.transferId) continue;
  categoryTotals[e.category] = (categoryTotals[e.category] || 0) + e.amount;
}
const topCategory = Object.entries(categoryTotals).sort((a, b) => b[1] - a[1])[0];
const budget = fixture.settings.monthlyBudget;
const vouchers = fixture.settings.tescoVouchers;
/* Every balance on screen is the running total of that account's own entries
   from zero: reconciliation checkpoints were removed from the app, and the
   document's validator drops a stored `balanceCheckpoints` block on load, so
   the fixture's (inert) one is deliberately not read here. Notes move nothing,
   which is what `delta` already says. */
const methodSum = method => entries.filter(e => e.method === method).reduce((s, e) => s + delta(e), 0);
const aiBalance = methodSum('AIB');
const savingsBalance = methodSum('RS');
const mainBalance = methodSum('Revolut');
const netWorth = aiBalance + savingsBalance + mainBalance;
/* Funded category budgets: the by-category card shows each one beside the
   target it is measured against, so the target is asserted from the document
   rather than from a percentage this leg would have to recompute. */
const fundedBudgets = Object.entries(fixture.settings.categoryBudgets || {})
  .filter(([, limit]) => +limit > 0);
/* A split pair renders as one grouped row, keyed by the shared split id; an
   ordinary entry is its own row. */
const rowKey = e => e.splitId || e.id;
const rowKeys = [...new Set(entries.map(rowKey))];
const splitGroups = [...new Set(entries.filter(e => e.splitId).map(e => e.splitId))];
const rowKeysOfType = type => [...new Set(entries.filter(e => e.type === type).map(rowKey))];
/* The filter chips count every entry in a category, transfers and notes
   included; only the monthly spend excludes transfers. */
const categoryEntryCount = id => entries.filter(e => e.category === id).length;
/* The TYPE chips count kinds, not stored types (app.js's historyTypeOf): a
   transfer leg is saved as expense/credit and is neither, so counting raw
   types would put a chip out of step with the sum beside it. */
const kindOf = e => (e.type === 'note' ? 'note' : (e.type === 'transfer' || e.transferId) ? 'transfer' : e.type);
const typeCount = kind => entries.filter(e => kindOf(e) === kind).length;
const tombstone = fixture.settings.deletedEntryIds?.[0];

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
  'August', 'September', 'October', 'November', 'December'];
/* Pin the clock inside the fixture's month: one day after its newest entry, or
   on that entry when it is already the month's last day. */
const latestDate = entries.map(e => e.date).sort().at(-1);
const frozen = new Date(`${latestDate}T12:00:00Z`);
const nextDay = new Date(frozen);
nextDay.setUTCDate(nextDay.getUTCDate() + 1);
if (nextDay.getUTCMonth() === frozen.getUTCMonth()) frozen.setTime(nextDay.getTime());
const expectedMonth = `${MONTHS[frozen.getUTCMonth()]} ${frozen.getUTCFullYear()}`;

/* Deep equality that does not care about key order: the app re-serialises the
   document it loads, so the stored JSON is not byte-identical to the fixture. */
function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
  }
  return JSON.stringify(value);
}

/* ── Playwright, wherever it lives ─────────────────────────────────────────── */
async function loadPlaywright() {
  const tried = [];
  /* `import()` of Playwright's CommonJS entry can put the API on `.default`
     depending on how the module is detected, so normalise both shapes. */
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
  throw new Error('Could not load Playwright. Install it (`npm i -D @playwright/test`) or point CENTS_PLAYWRIGHT at its entry file.\n  ' + tried.join('\n  '));
}

/* ── the checkout's own static server, under the production CSP ───────────── */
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
if (!CSP) throw new Error('_headers carries no Content-Security-Policy - the leg would run without the policy the site is served under.');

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

/* ── checks ───────────────────────────────────────────────────────────────── */
const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok: !!ok, detail });
const equal = (name, actual, expected) => check(name, actual === expected, `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
const includes = (name, haystack, needle) => check(name, String(haystack).includes(needle), `missing ${JSON.stringify(needle)}`);

const server = await startServer();
const base = `http://127.0.0.1:${server.address().port}`;
let browser;
let context;
const pageErrors = [];
const cspRefusals = [];

try {
  const { chromium } = await loadPlaywright();
  browser = await chromium.launch();
  context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('console', message => {
    if (message.type() === 'error' && /Refused to|Content Security Policy/i.test(message.text())) cspRefusals.push(message.text());
  });
  await page.clock.setFixedTime(frozen);

  /* 1. A fresh context: empty storage, on the app's own origin, before the
        fixture goes in. */
  await page.goto(`${base}/404.html`, { waitUntil: 'load' });
  equal('a fresh context starts with empty storage', (await page.evaluate(() => Object.keys(localStorage))).length, 0);
  equal('no ledger exists before the fixture is loaded', await page.evaluate(key => localStorage.getItem(key), KEY), null);

  /* 2. Load the frozen document under the real key, through the app's own
        save path so the document carries the integrity checksum this build
        verifies on load - a raw fixture predates that field and is quarantined
        as corrupt. Then seed a PIN of this run's own; the app has no
        credential to fall back on. */
  const salt = randomUUID();
  const hash = pbkdf2Sync(PIN, salt, PBKDF2_ITERATIONS, 32, 'sha256').toString('hex');
  const seededDocument = await page.evaluate(async raw => {
    const { saveState, validateState } = await import('/storage.js');
    const document = validateState(JSON.parse(raw));
    // Storage is JSON: an undefined property is absent, so compare the same
    // shape the app will read back rather than a live object that still carries
    // validator-created `undefined` fields.
    return saveState(document) ? JSON.parse(JSON.stringify(document)) : null;
  }, JSON.stringify(fixture));
  check('the fixture is written through the app save path', !!seededDocument);
  check('the seeded document carries an integrity checksum', await page.evaluate(key => {
    const document = JSON.parse(localStorage.getItem(key) || 'null');
    return !!document && Number.isInteger(document._checksum);
  }, KEY));
  await page.evaluate(([key, raw]) => localStorage.setItem(key, raw), [PRIVACY_KEY, JSON.stringify({ hash, salt, kdf: 'pbkdf2' })]);
  await page.goto(`${base}/`, { waitUntil: 'networkidle' });
  await page.locator('input[aria-label="PIN"]').waitFor({ timeout: 15000 });
  equal('the app opens locked when a PIN is set', await page.locator('.pin-lock').count(), 1);
  check('the lock screen does not print any PIN', !(await page.locator('.pin-lock').innerText()).includes(PIN));
  await page.locator('input[aria-label="PIN"]').fill(PIN);
  await page.locator('.pin-lock').waitFor({ state: 'detached', timeout: 15000 });
  await page.locator('.net-worth-head .display-num').waitFor({ timeout: 15000 });
  /* The figure counts up to its value; wait for it to come to rest so the
     assertion below reads the settled figure, not a frame of the count. */
  await page.waitForFunction(m => document.querySelector('.net-worth-head .display-num')?.innerText.trim() === m, money(netWorth), { timeout: 8000 });

  const appText = async () => (await page.locator('#app').innerText()).replace(/\s+/g, ' ').trim();
  const openScreen = async (hash, marker) => {
    await page.evaluate(h => { location.hash = h; }, hash);
    await page.waitForFunction(m => document.querySelector('#app')?.innerText.includes(m), marker, { timeout: 15000 });
  };

  /* 3. Dashboard - the figures the document holds, in the fixture's month. */
  /* The summary figures count up to their values; let them settle before
     reading the screen, or a check can catch a frame of the count. */
  await page.waitForFunction(([m, v]) => (document.querySelector('#app')?.innerText || '').replace(/\s+/g, ' ').includes(`Income ${m} ${v}`), [expectedMonth, money(income)], { timeout: 8000 });
  const dash = await appText();
  equal("net worth is the document's net worth", (await page.locator('.net-worth-head .display-num').innerText()).trim(), money(netWorth));
  includes("the dashboard is in the fixture's month", dash, expectedMonth);
  includes("budget spent is the month's spending, of the stored budget", dash, `${money(spend)} / ${money(budget)}`);
  includes("the ledger count is the document's entry count", dash, `${entries.length} entries stored locally`);
  includes("income is the month's non-transfer credits", dash, `Income ${expectedMonth} ${money(income)}`);
  includes("expense is the month's non-transfer spending", dash, `Expense ${expectedMonth} ${money(spend)}`);
  includes("the number of income entries is the month's non-transfer credits", dash,
    `${entries.filter(e => e.type === 'credit' && !e.transferId).length} income entries this month`);
  includes('paper vouchers are the stored count', dash, `Vouchers ${money(vouchers)}`);
  includes('the leading category total is on the dashboard', dash, money(topCategory[1]));

  /* The read-outs: one Pulse card, whose spent figure is the month's spending
     and whose runway figure is a whole number of days. (These used to check
     the Hairline three-figure strip, removed with the redesign - the card that
     carries the same job is checked instead of the surface that no longer
     exists.) */
  const pulse = page.locator('.financial-pulse');
  equal('one pulse card mounts', await pulse.count(), 1);
  const pulseText = (await pulse.innerText()).replace(/\s+/g, ' ').trim();
  check("the pulse card's spent figure is the month's spending",
    pulseText.includes(`Spent ${money(spend)}`) && /Runway \d+ days/.test(pulseText),
    `got ${JSON.stringify(pulseText.slice(0, 220))}, expected ${money(spend)} spent and a runway in whole days`);
  includes('the by-category card measures a funded category against its own target',
    dash, `of ${money(fundedBudgets[0][1])}`);

  /* 4. History - the same rows, with the split pair grouped and the tombstone
        gone. */
  await openScreen('#history', 'Expenses this month');
  const hist = await appText();
  /* Rows are laid out in a scrolling table whose `innerText` is empty, so the
     text of the rows themselves is read with `textContent`. */
  const histText = (await page.locator('#app').evaluate(el => el.textContent)).replace(/\s+/g, ' ').trim();
  const rows = await page.evaluate(() => [...document.querySelectorAll('#app .history-row')].map(el => ({
    key: el.dataset.id,
    type: [...el.classList].find(name => name !== 'history-row' && name.endsWith('-row')),
  })));
  equal('one row per entry, with the split pair grouped', rows.length, rowKeys.length);
  equal("history rows are the document's entries", JSON.stringify(rows.map(r => r.key).sort()), JSON.stringify(rowKeys.slice().sort()));
  for (const id of splitGroups) {
    equal(`split group ${id.slice(0, 8)} is one row`, rows.filter(r => r.key === id).length, 1);
    check('the split legs are not rows of their own', !rows.some(r => entries.some(e => e.splitId === id && e.id === r.key)));
  }
  check('the tombstoned entry is not on screen', !tombstone || !(await page.locator('#app').innerHTML()).includes(tombstone));
  equal("spending rows are the document's expenses", rows.filter(r => r.type === 'expense-row').length, rowKeysOfType('expense').length);
  equal("income rows are the document's credits", rows.filter(r => r.type === 'income-row').length, rowKeysOfType('credit').length);
  equal("the note row is the document's note", rows.filter(r => r.type === 'note-row').length, rowKeysOfType('note').length);
  for (const chip of [
    `All (${entries.length})`,
    `Groceries (${categoryEntryCount('gro')})`,
    `Misc (${categoryEntryCount('misc')})`,
    `Spending (${typeCount('expense')})`,
    `Income (${typeCount('credit')})`,
    `Transfers (${typeCount('transfer')})`,
  ]) includes(`history filter "${chip}"`, hist, chip);
  includes("the month sum is the document's spending", hist, `Expenses this month ${money(spend)}`);
  equal('both transfer legs are listed', (histText.match(/To savings/g) || []).length, 2);
  includes('the split entries are on the ledger', histText, 'Dinner split');
  const transfers = entries.filter(e => e.transferId);
  includes('the transfer in credits the receiving account', histText, `+${money(transfers.find(e => e.type === 'credit').amount)}`);

  /* 5. Balances - each account's running total, and nothing about a checkpoint. */
  await openScreen('#balances', 'Account balances');
  const balanceRows = await page.evaluate(() => [...document.querySelectorAll('.balance-editor-row')]
    .map(el => el.textContent.replace(/\s+/g, ' ').trim()));
  const balanceRow = label => balanceRows.find(text => text.startsWith(label)) || '';
  includes("the AIB balance is the running total of its entries", balanceRow('AIB bank'), money(aiBalance));
  check('no reconciliation copy is left on the row', !/reconcil/i.test(balanceRow('AIB bank')), balanceRow('AIB bank'));
  /* The row is the only place a balance is set now: a pencil that edits the
     figure itself, and Load/Withdraw beside it, on every editable account. */
  for (const label of ['AIB bank', 'Revolut Main', 'Revolut Savings']) {
    check(`${label} carries its pencil, Load and Withdraw`,
      await page.evaluate(l => {
        const row = [...document.querySelectorAll('.balance-editor-row')]
          .find(el => el.textContent.replace(/\s+/g, ' ').trim().startsWith(l));
        if (!row) return false;
        const labels = [...row.querySelectorAll('button')]
          .map(b => `${b.getAttribute('aria-label') || ''} ${b.textContent || ''}`.replace(/\s+/g, ' ').trim());
        return labels.some(t => /^edit\b.*\bbalance/i.test(t))
          && labels.some(t => /^load\b/i.test(t))
          && labels.some(t => /^(withdraw|spend)\b/i.test(t));
      }, label), true);
  }
  includes("Revolut Main holds the document's main-account movement", balanceRow('Revolut Main'),
    `${mainBalance < 0 ? MINUS : ''}${money(Math.abs(mainBalance))}`);
  includes('Revolut Savings holds the transfer in', balanceRow('Revolut Savings'), money(savingsBalance));
  includes('paper vouchers are on the balances screen', await appText(), money(vouchers));

  /* 6. Insights - the month's totals from the same entries. */
  await openScreen('#insights', 'You spent');
  const insights = await appText();
  const led = /led by (.+?) at €([\d,]+\.\d{2})/.exec(insights);
  check("insights names the month's spend and its leading category",
    !!led && Number(led[2].replace(/,/g, '')) === topCategory[1] && insights.includes(`You spent ${money(spend)} in this range`),
    `got ${JSON.stringify(led ? led[0] : insights.slice(0, 160))}, expected the leading total ${money(topCategory[1])}`);
  includes('insights counts the spending entries', insights, `Spending entries ${entries.filter(e => e.type === 'expense' && !e.transferId).length}`);
  includes("insights totals the month's spend", insights, `By category ${money(spend)} spent`);

  /* 7. Tesco - the shift the document stores. */
  await openScreen('#tesco', 'Holiday hours');
  const tesco = await appText();
  const shift = fixture.tesco?.shifts?.[0];
  if (shift) includes('the Tesco shift is on its week', tesco, `${shift.start}`);
  includes('the Tesco screen reads the stored shift end', tesco, `${shift.end.replace('-', '\u2013')}`);

  /* 8. Add - the document's custom category and method reach the form. */
  await openScreen('#add', 'From a photo');
  const customCategory = fixture.settings.customCategories?.[0];
  const customMethod = fixture.settings.customMethods?.[0];
  if (customCategory) equal(`the custom category "${customCategory.label}" is offered`, await page.locator('.pill-cat', { hasText: customCategory.label }).count(), 1);
  if (customMethod) {
    const option = page.locator(`option[value="${customMethod.id}"]`).first();
    equal(`the custom method "${customMethod.label}" is offered`, await option.count() ? await option.innerText() : '', customMethod.label);
  }

  /* 9. Nothing else was written, and the document was not altered. */
  const keys = (await page.evaluate(() => Object.keys(localStorage))).sort();
  equal('the context holds only the document, its PIN and the migration notice',
    JSON.stringify(keys), JSON.stringify([KEY, PRIVACY_KEY, 'cents:notifs'].sort()));
  const stored = await page.evaluate(key => localStorage.getItem(key), KEY);
  const storedDocument = JSON.parse(stored);
  delete storedDocument._checksum;
  /* Expected: the validated fixture after the boot backfill and pay lock. */
  const expectedDocument = JSON.parse(JSON.stringify(seededDocument));
  if (expectedDocument.tesco && Array.isArray(expectedDocument.tesco.shifts)) {
    const shifted = backfillBasePayRates(expectedDocument.tesco.shifts, expectedDocument.settings);
    const day = `${frozen.getFullYear()}-${String(frozen.getMonth() + 1).padStart(2, '0')}-${String(frozen.getDate()).padStart(2, '0')}`;
    expectedDocument.tesco.shifts = lockDueShifts(shifted.shifts, expectedDocument.settings, day).shifts;
  }
  equal('the stored document deep-equals the fixture after the dated-base-pay backfill',
    canonical(storedDocument), canonical(expectedDocument));

  /* 10. The Monthly pace ring scales with its container at the narrowest and
     widest phone widths and on desktop, and its text stays inside the stroke. */
  await page.evaluate(() => { location.hash = '#dashboard'; });
  await page.waitForTimeout(500);
  for (const width of [320, 480, 1280]) {
    await page.setViewportSize({ width, height: 1200 });
    await page.waitForTimeout(400);
    const pace = await page.evaluate(() => {
      const q = s => document.querySelector(s);
      const ring = q('#dash-pace .dash-goal-feature .dash-pace-ring');
      const pct = q('#dash-pace .dash-goal-feature .dash-pace-ring-pct');
      const small = pct?.nextElementSibling;
      const feature = q('#dash-pace .dash-goal-feature');
      const card = q('#dash-pace');
      const r = ring.getBoundingClientRect(), pr = pct.getBoundingClientRect(), sr = small.getBoundingClientRect();
      const fr = feature.getBoundingClientRect(), cr = card.getBoundingClientRect();
      const cx = r.x + r.width / 2, cy = r.y + r.height / 2;
      const innerR = (42 - 4.5) / 120 * r.width;
      const corner = x => Math.max(...[[x.x, x.y], [x.right, x.y], [x.x, x.bottom], [x.right, x.bottom]]
        .map(([px, py]) => Math.hypot(px - cx, py - cy)));
      return {
        width: innerWidth, doc: document.documentElement.scrollWidth,
        ring: r.width,
        ringInside: r.x >= fr.x - 0.05 && r.right <= fr.right + 0.05 && r.y >= fr.y - 0.05 && r.bottom <= fr.bottom + 0.05
          && cr.x >= 0 && cr.right <= innerWidth + 0.05,
        innerR, text: Math.max(corner(pr), corner(sr)),
        pctFont: parseFloat(getComputedStyle(pct).fontSize), smallFont: parseFloat(getComputedStyle(small).fontSize),
      };
    });
    check(`pace ring at ${width}px stays within its card and scales 110..136px`,
      pace.ring >= 110 - 0.05 && pace.ring <= 136 + 0.05 && pace.ringInside && pace.doc <= width, JSON.stringify(pace));
    check(`pace ring text at ${width}px stays inside the stroke`,
      pace.text <= pace.innerR + 0.05 && pace.smallFont >= 12 && pace.pctFont >= 16, JSON.stringify(pace));
  }

  /* 11. Toast bottom placement on phone (390x844) and desktop (1280x900): the
     stack sits at the bottom, clears the phone bottom tab bar, stays inside the
     content column on desktop, stacks two toasts without overlap, keeps Undo
     reachable, and saves a screenshot of each rendered state. */
  mkdirSync(join(root, 'ui-check-shots'), { recursive: true });
  for (const [width, height, phone] of [[390, 844, true], [1280, 900, false]]) {
    const toastContext = await browser.newContext({
      viewport: { width, height },
      ...(phone ? { isMobile: true, hasTouch: true } : {}),
    });
    const toastPage = await toastContext.newPage();
    const toastErrors = [];
    toastPage.on('pageerror', error => toastErrors.push(error.message));
    await toastPage.goto(`${base}/404.html`, { waitUntil: 'load' });
    await toastPage.evaluate(async raw => {
      const { saveState, validateState } = await import('/storage.js');
      saveState(validateState(JSON.parse(raw)));
    }, JSON.stringify(fixture));
    await toastPage.goto(`${base}/#dashboard`, { waitUntil: 'load' });
    await toastPage.waitForFunction(() => !!window.__cents && !document.getElementById('splash'), null, { timeout: 25000 });
    await toastPage.waitForTimeout(350);
    await toastPage.evaluate(() => {
      document.querySelector('.toast-host')?.remove();
      window.__cents.toast('Gift card loaded - transfer created from your description.', () => {}, 'Undo');
      window.__cents.toast('Second notice while the first is still up.', () => {}, 'Undo');
    });
    await toastPage.waitForFunction(() => document.querySelectorAll('.toast').length === 2, null, { timeout: 5000 });
    await toastPage.waitForTimeout(150);
    const box = await toastPage.evaluate(() => {
      const rect = el => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height };
      };
      const hits = el => {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return !!hit && (hit === el || el.contains(hit));
      };
      const undoEl = document.querySelector('.toast-undo');
      const tabs = [...document.querySelectorAll('.bottom-tab')];
      return {
        innerWidth, innerHeight,
        host: rect(document.querySelector('.toast-host')),
        toasts: [...document.querySelectorAll('.toast')].map(rect),
        undo: rect(undoEl),
        undoHit: hits(undoEl),
        tabbar: rect(document.querySelector('.bottom-tab-bar')),
        tabsHit: tabs.length > 0 && tabs.every(hits),
      };
    });
    const [first, second] = box.toasts;
    const bottomOk = box.host.top > box.innerHeight / 2 && box.host.bottom <= box.innerHeight + 0.5
      && (phone
        ? box.tabbar.width > 0 && box.host.bottom <= box.tabbar.top
        : Math.abs((box.host.left + box.host.width / 2) - (box.innerWidth / 2 + 130)) <= 1);
    check(`toast stack is at the bottom, clear of the ${phone ? 'phone tab bar' : 'desktop sidebar'} at ${width}px`,
      bottomOk, JSON.stringify(box));
    check(`two toasts stack without overlap at ${width}px`,
      box.toasts.length === 2 && second.top >= first.bottom && first.top >= 0
      && second.bottom <= box.host.bottom + 0.5, JSON.stringify(box.toasts));
    check(`Undo stays inside the toast and the viewport at ${width}px`,
      !!box.undo && box.undo.width > 0 && box.undo.height > 0
      && box.undo.top >= first.top && box.undo.bottom <= first.bottom + 0.5
      && box.undo.left >= 0 && box.undo.right <= box.innerWidth, JSON.stringify(box.undo));
    check(`Undo is hit-testable at its centre at ${width}px`,
      box.undoHit === true, JSON.stringify(box.undo));
    if (phone) {
      check(`Undo has a 44px touch target on the phone (${box.undo.width}x${box.undo.height})`,
        box.undo.width >= 44 && box.undo.height >= 44, JSON.stringify(box.undo));
      check('the toast does not cover any bottom nav tab on the phone',
        box.tabsHit === true, JSON.stringify({ host: box.host, tabbar: box.tabbar }));
    }
    await toastPage.screenshot({ path: join(root, 'ui-check-shots', `toast-${width}.png`) });
    equal(`no page error while showing the toast stack at ${width}px`, toastErrors.length, 0);
    await toastContext.close();
  }

  /* 12. Balances first paint at a 390px phone: the screen's own content must
     not shift after paint. Measured before the fix: CLS 0.04227, of which
     0.03280 was the Gift cards card moving down 108px because `.balance-
     editor-row` used `content-visibility: auto` with a 54px intrinsic size
     while table rows stack to 95px/133px on a phone. The boot opens without
     a PIN here so the Balances screen is the very first paint. */
  const paintContext = await browser.newContext({
    viewport: { width: 390, height: 844 }, deviceScaleFactor: 1.75, isMobile: true, hasTouch: true,
  });
  const paintPage = await paintContext.newPage();
  const paintErrors = [];
  paintPage.on('pageerror', error => paintErrors.push(error.message));
  await paintPage.addInitScript(() => {
    window.__balanceShifts = [];
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (entry.hadRecentInput) continue;
        const inBalances = (entry.sources || []).some((source) => {
          const node = source.node;
          return node && node.nodeType === 1 && !!(node.closest && node.closest('.balances-section'));
        });
        if (inBalances) window.__balanceShifts.push(entry.value);
      }
    }).observe({ type: 'layout-shift', buffered: true });
  });
  await paintPage.clock.setFixedTime(frozen);
  const paintCdp = await paintContext.newCDPSession(paintPage);
  await paintCdp.send('Network.enable');
  await paintCdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await paintPage.goto(`${base}/404.html`, { waitUntil: 'load' });
  await paintPage.evaluate(async raw => {
    const { saveState, validateState } = await import('/storage.js');
    const document = validateState(JSON.parse(raw));
    if (!saveState(document)) throw new Error('could not seed the first-paint document');
  }, JSON.stringify(fixture));
  // Same phone throttling as the measurement: 150ms RTT, 1638.4kbps down,
  // 750kbps up, 4x CPU. Without it the row layout finishes before first paint
  // and the shift the guard exists to catch never gets a chance to happen.
  await paintCdp.send('Network.emulateNetworkConditions', {
    offline: false, latency: 150, downloadThroughput: 1638.4 * 1024 / 8, uploadThroughput: 750 * 1024 / 8,
  });
  await paintPage.goto(`${base}/#balances`, { waitUntil: 'load', timeout: 60000 });
  await paintPage.waitForSelector('.balances-section', { timeout: 15000 });
  await paintPage.waitForTimeout(4000);
  const balanceShift = await paintPage.evaluate(() => window.__balanceShifts.reduce((sum, value) => sum + value, 0));
  check('Balances first paint at 390px shifts its own content by no more than 0.01', balanceShift <= 0.01,
    `got ${balanceShift.toFixed(5)}`);
  equal('no page error on the Balances first paint', paintErrors.length, 0);
  await paintContext.close();

  equal('no page error', pageErrors.length, 0);
  equal('no CSP refusal', cspRefusals.length, 0);
} finally {
  await context?.close().catch(() => {});
  await browser?.close().catch(() => {});
  server.closeAllConnections?.();
  await new Promise(done => server.close(done));
}

const failed = results.filter(r => !r.ok);
for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'}  ${r.name}${r.ok || !r.detail ? '' : ` - ${r.detail}`}`);
if (pageErrors.length) console.error(`page errors:\n  ${pageErrors.join('\n  ')}`);
if (cspRefusals.length) console.error(`CSP refusals:\n  ${cspRefusals.join('\n  ')}`);
if (failed.length) {
  console.error(`\npin-screens: ${failed.length} of ${results.length} check(s) failed`);
  process.exit(1);
}
console.log(`\npin-screens: OK - ${results.length} checks, ${entries.length} entries, PIN ${PIN}, ${expectedMonth}`);
