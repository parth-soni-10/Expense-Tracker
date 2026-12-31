#!/usr/bin/env node
/**
 * Repeated performance measurements for cents. with real Lighthouse.
 *
 * Runs four screens (dashboard, history, tesco and settings) on the mobile and
 * desktop Lighthouse presets, three runs each (cold cache, fresh profile,
 * seeded October fixture behind the production PIN), saves every raw Lighthouse
 * JSON report under perf/lighthouse/ and prints the median of each metric.
 *
 * Settings is a modal in this app: there is no #settings route, and `#settings`
 * falls back to the dashboard. The settings runs open the real Settings dialog
 * through the header menu as soon as the app unlocks, so the Lighthouse trace
 * covers the same boot plus the dialog. The report records this.
 *
 * Usage:
 *   npm run perf:lighthouse
 *   node tools/lighthouse-medians.mjs --base https://cents-app.pages.dev
 *   node tools/lighthouse-medians.mjs --out /tmp/lh --routes dashboard --presets mobile --runs 1
 *
 * Default base is the live site so the recorded reports measure the deployed
 * build with CDN compression; a local HTTP/1.1 server distorted LCP and TBT.
 * Needs `lighthouse` (devDependency in package.json) and Playwright (the same
 * loader the other browser scripts use: CENTS_PLAYWRIGHT, @playwright/test,
 * playwright, or ../design-system).
 */
import { createRequire } from 'node:module';
import { pbkdf2Sync, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const DEFAULT_BASE = 'https://cents-app.pages.dev';
const base = flag('base', DEFAULT_BASE).replace(/\/+$/, '');
const outDir = resolve(flag('out', join(root, 'perf/lighthouse')));
const runs = Math.max(1, Number(flag('runs', '3')));
const routeNames = flag('routes', 'dashboard,history,tesco,settings').split(',').map(s => s.trim()).filter(Boolean);
const presetNames = flag('presets', 'mobile,desktop').split(',').map(s => s.trim()).filter(Boolean);
const TBT_BUDGET_MS = 200; // Lighthouse's "good" threshold for lab Total Blocking Time.

const ROUTES = {
  dashboard: { url: '#dashboard', note: 'Overview screen' },
  history: { url: '#history', note: 'History screen' },
  tesco: { url: '#tesco', note: 'Tesco Pay screen' },
  settings: { url: '#dashboard', note: 'Settings modal opened from the header menu; #settings has no route' },
};
for (const name of routeNames) if (!ROUTES[name]) throw new Error(`Unknown route: ${name}`);
for (const name of presetNames) if (!['mobile', 'desktop'].includes(name)) throw new Error(`Unknown preset: ${name}`);

const PRESETS = {
  mobile: {
    formFactor: 'mobile',
    screenEmulation: { mobile: true, width: 412, height: 823, deviceScaleFactor: 1.75, disabled: false },
    throttlingMethod: 'simulate',
    throttling: {
      rttMs: 150, throughputKbps: 1638.4, cpuSlowdownMultiplier: 4,
      requestLatencyMs: 562.5, downloadThroughputKbps: 1474.56, uploadThroughputKbps: 675,
    },
  },
  desktop: {
    formFactor: 'desktop',
    screenEmulation: { mobile: false, width: 1350, height: 940, deviceScaleFactor: 1, disabled: false },
    throttlingMethod: 'simulate',
    throttling: {
      rttMs: 40, throughputKbps: 10240, cpuSlowdownMultiplier: 1,
      requestLatencyMs: 0, downloadThroughputKbps: 0, uploadThroughputKbps: 0,
    },
  },
};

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
  throw new Error('Could not load Playwright for the Lighthouse runs.');
}

async function loadLighthouse() {
  const candidates = [process.env.CENTS_LIGHTHOUSE, 'lighthouse'].filter(Boolean);
  for (const spec of candidates) {
    try {
      const mod = await import(spec);
      const fn = mod.default || mod;
      if (typeof fn === 'function') return fn;
    } catch { /* try the next resolver */ }
  }
  throw new Error('Could not load lighthouse. Run `npm install` in the repo root first.');
}

const fixture = JSON.parse(readFileSync(join(root, 'scripts/fixtures/expense-tracker-v1.schema2.json'), 'utf8'));
const PIN = 'test4242';
const median = values => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};
const round = v => Math.round(v);
const metric = (a, id) => a[id]?.numericValue ?? 0;

mkdirSync(outDir, { recursive: true });
const chromium = (await loadPlaywright()).chromium;
const lighthouse = await loadLighthouse();
// Prefer the headless-shell build beside Playwright's Chromium: it needs no
// window-system libraries and is what the repo's other browser scripts launch.
const defaultChrome = chromium.executablePath();
const headlessShell = defaultChrome
  .replace(/chromium-([^/]+)[\\/]chrome-linux64[\\/]chrome$/, 'chromium_headless_shell-$1/chrome-headless-shell-linux64/chrome-headless-shell');
const chrome = process.env.CENTS_CHROME || (existsSync(headlessShell) ? headlessShell : defaultChrome);
let portSeq = 9330 + Math.floor(Math.random() * 200);
const results = [];
let lhVersion = null;
let hostUserAgent = null;

for (const presetName of presetNames) {
  const settings = PRESETS[presetName];
  for (const routeName of routeNames) {
    const route = ROUTES[routeName];
    const runsForRoute = [];
    for (let i = 0; i < runs; i++) {
      const port = portSeq++;
      const profile = `/tmp/cents-lh-${presetName}-${routeName}-${i}-${Date.now()}`;
      const launch = await chromium.launchPersistentContext(profile, {
        executablePath: chrome, headless: true,
        args: [`--remote-debugging-port=${port}`, '--no-sandbox'],
        viewport: { width: settings.screenEmulation.width, height: settings.screenEmulation.height },
        deviceScaleFactor: settings.screenEmulation.deviceScaleFactor,
        isMobile: settings.screenEmulation.mobile, hasTouch: settings.screenEmulation.mobile,
      });
      try {
        // Freeze the wall clock inside the fixture's month so every screen has
        // real entries. Elapsed time keeps moving for the splash and timers.
        await launch.addInitScript(() => {
          if (location.protocol !== 'http:' && location.protocol !== 'https:') return;
          const realNow = Date.now.bind(Date);
          const offset = Date.parse('2026-10-13T12:00:00Z') - realNow();
          const RealDate = Date;
          class ShiftedDate extends RealDate {
            constructor(...a) { if (a.length === 0) super(realNow() + offset); else super(...a); }
            static now() { return realNow() + offset; }
          }
          window.Date = ShiftedDate;
        });
        // Enter the device PIN as soon as the lock input appears, so Lighthouse
        // audits the unlocked screen, not the lock overlay.
        await launch.addInitScript(() => {
          const t = setInterval(() => {
            const input = document.querySelector('input[aria-label="PIN"]');
            if (!input) return;
            clearInterval(t);
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
            setter.call(input, 'test4242');
            input.dispatchEvent(new Event('input', { bubbles: true }));
          }, 15);
        });
        const seed = await launch.newPage();
        await seed.goto(`${base}/404.html`, { waitUntil: 'load', timeout: 60000 });
        const salt = randomUUID();
        const hash = pbkdf2Sync(PIN, salt, 310000, 32, 'sha256').toString('hex');
        await seed.evaluate(async raw => {
          const { saveState, validateState } = await import('/storage.js');
          saveState(validateState(JSON.parse(raw)));
        }, JSON.stringify(fixture));
        await seed.evaluate(([k, v]) => localStorage.setItem(k, v), ['cents:privacySettings', JSON.stringify({ hash, salt, kdf: 'pbkdf2' })]);
        await seed.close();

        if (routeName === 'settings') {
          // Settings is a modal: open it through the real header menu as soon
          // as the lock screen lets go. No app code is changed for this.
          await launch.addInitScript(() => {
            // Start before the splash lifts: the lock screen is gone, so the
            // menu and Settings dialog can open while the dashboard finishes
            // booting. Waiting for the splash let Lighthouse finish its trace
            // while the menu was still open and the dialog had not painted.
            let menuClicked = false;
            let done = false;
            const step = () => {
              if (done) return;
              if (document.querySelector('[role="dialog"][aria-label="Settings"]')) { done = true; return; }
              if (document.querySelector('.pin-lock')) return;
              if (!document.querySelector('.app-header')) return;
              if (!menuClicked) {
                const menu = document.querySelector('button[aria-label="Open menu"], .menu-trigger');
                if (menu) { menu.click(); menuClicked = true; }
                return;
              }
              const item = [...document.querySelectorAll('.menu-panel .menu-row')]
                .find(b => /^Settings$/.test((b.querySelector('.menu-row-label')?.textContent || '').trim())
                  || (b.getAttribute('aria-label') || '').startsWith('Settings.'));
              if (item) item.click();
            };
            const t = setInterval(step, 10);
            const mo = new MutationObserver(step);
            mo.observe(document.documentElement, { childList: true, subtree: true });
            step();
          });
        }

        const url = `${base}/${route.url}`;
        const result = await lighthouse(url, {
          port,
          output: 'json',
          logLevel: 'error',
          disableStorageReset: true,
          onlyCategories: ['performance'],
          formFactor: settings.formFactor,
          screenEmulation: settings.screenEmulation,
          throttlingMethod: settings.throttlingMethod,
          throttling: settings.throttling,
        });
        const lhr = result.lhr;
        lhVersion = lhr.lighthouseVersion;
        hostUserAgent = lhr.environment?.hostUserAgent || hostUserAgent;
        const a = lhr.audits;
        const row = {
          preset: presetName,
          route: routeName,
          run: i + 1,
          url,
          finalUrl: lhr.finalDisplayedUrl,
          screen: route.note,
          fetchTime: lhr.fetchTime,
          lighthouseVersion: lhr.lighthouseVersion,
          performance: Math.round(lhr.categories.performance.score * 100),
          fcp: round(metric(a, 'first-contentful-paint')),
          lcp: round(metric(a, 'largest-contentful-paint')),
          tbt: round(metric(a, 'total-blocking-time')),
          cls: +metric(a, 'cumulative-layout-shift').toFixed(5),
          si: round(metric(a, 'speed-index')),
        };
        const file = join(outDir, `${presetName}-${routeName}-${i + 1}.json`);
        writeFileSync(file, result.report);
        runsForRoute.push({ ...row, file: file.startsWith(root + sep) ? file.slice(root.length + 1).split(sep).join('/') : file });
        console.log(`${presetName} ${routeName} run ${i + 1}/${runs}: perf ${row.performance}, FCP ${row.fcp}, LCP ${row.lcp}, TBT ${row.tbt}, CLS ${row.cls}, SI ${row.si}`);
      } finally {
        await launch.close().catch(() => {});
        try { rmSync(profile, { recursive: true, force: true }); } catch { /* profile already gone */ }
      }
    }
    const keys = ['performance', 'fcp', 'lcp', 'tbt', 'cls', 'si'];
    const med = Object.fromEntries(keys.map(k => [k, median(runsForRoute.map(r => r[k]))]));
    med.cls = +med.cls.toFixed(5);
    results.push({
      preset: presetName,
      route: routeName,
      screen: route.note,
      runs: runsForRoute,
      median: med,
      tbtBudgetMs: TBT_BUDGET_MS,
      medianTbtOverBudget: med.tbt > TBT_BUDGET_MS,
    });
  }
}

const summary = {
  generatedAt: new Date().toISOString(),
  base,
  runsPerPresetRoute: runs,
  lighthouseVersion: lhVersion,
  chrome: basename(chrome),
  hostUserAgent,
  presets: Object.fromEntries(presetNames.map(n => [n, PRESETS[n]])),
  tbtBudgetMs: TBT_BUDGET_MS,
  tbtBudgetSource: "Lighthouse's 'good' threshold for lab Total Blocking Time; the repo has no separate TBT budget",
  results,
};
writeFileSync(join(outDir, 'medians.json'), JSON.stringify(summary, null, 2));

console.log(`\nMedians (${runs} run${runs === 1 ? '' : 's'} per preset/route; middle run of sorted values):`);
console.log('preset   route      perf  FCP ms  LCP ms  TBT ms  CLS      SI ms');
for (const r of results) {
  const m = r.median;
  console.log(`${r.preset.padEnd(8)} ${r.route.padEnd(10)} ${String(m.performance).padStart(4)}  ${String(m.fcp).padStart(6)}  ${String(m.lcp).padStart(6)}  ${String(m.tbt).padStart(6)}  ${String(m.cls).padEnd(7)} ${String(m.si).padStart(5)}${r.medianTbtOverBudget ? `  TBT over ${TBT_BUDGET_MS} ms budget` : ''}`);
}
console.log(`\nRaw reports and medians.json: ${outDir.startsWith(root + sep) ? outDir.slice(root.length + 1) : outDir}`);
