#!/usr/bin/env node
/**
 * Measures first paint on a slow phone, cold cache - the test the load budget
 * is judged by.
 *
 * Setup, and every part of it matters:
 *   · a FRESH browser per run, so nothing is in the HTTP cache and no service
 *     worker from an earlier visit can answer;
 *   · Chromium's own device metrics at 412x915, DPR 2.625, touch;
 *   · CPU throttled 4x (a mid-range Android against a laptop core);
 *   · network throttled to Slow 4G - 1.6 Mbps down, 750 kbps up, 150 ms RTT.
 *
 * It reports First Contentful Paint (the headline number), Largest Contentful
 * Paint, and the app's own milestones: when the splash was removed, when #app
 * first had children, and when the app said it had booted.
 *
 * Run:
 *   node tools/measure-first-paint.mjs                     # live site, 3 runs
 *   node tools/measure-first-paint.mjs http://127.0.0.1:8080/
 *   RUNS=1 node tools/measure-first-paint.mjs
 */
import { chromium } from 'playwright';

const url = process.argv[2] || 'https://cents-app.pages.dev/';
const runs = Math.max(1, Number(process.env.RUNS) || 3);

const median = values => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};
const round = v => Math.round(v);

async function once(index) {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({
      viewport: { width: 412, height: 915 },
      deviceScaleFactor: 2.625,
      isMobile: true,
      hasTouch: true,
      userAgent: 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
    });
    await context.addInitScript(() => {
      window.__paintMarks = { lcp: 0, splashGone: 0, appDrawn: 0, booted: 0 };
      try {
        new PerformanceObserver(list => {
          for (const entry of list.getEntries()) window.__paintMarks.lcp = entry.startTime;
        }).observe({ type: 'largest-contentful-paint', buffered: true });
      } catch (e) {}
      const started = performance.now();
      let sawSplash = false;
      const poll = () => {
        const marks = window.__paintMarks;
        // The init script runs before the parser has reached the splash, so
        // "it is not there" only means "it left" after it was seen once.
        if (document.getElementById('splash')) sawSplash = true;
        else if (sawSplash && !marks.splashGone) marks.splashGone = performance.now();
        const app = document.getElementById('app');
        if (!marks.appDrawn && app && app.children.length) marks.appDrawn = performance.now();
        if (!marks.booted && window.__centsBooted) marks.booted = performance.now();
        if (performance.now() - started < 60000) setTimeout(poll, 50);
      };
      setTimeout(poll, 0);
    });
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 150,
      downloadThroughput: (1.6 * 1024 * 1024) / 8,
      uploadThroughput: (750 * 1024) / 8,
      connectionType: 'cellular3g',
    });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });

    await page.goto(url, { waitUntil: 'load', timeout: 90000 });
    await page.waitForTimeout(2500);

    const result = await page.evaluate(() => {
      const nav = performance.getEntriesByType('navigation')[0] || {};
      const paints = Object.fromEntries(performance.getEntriesByType('paint').map(p => [p.name, p.startTime]));
      const resources = performance.getEntriesByType('resource');
      const byType = {};
      for (const r of resources) {
        const type = r.initiatorType || 'other';
        byType[type] = byType[type] || { count: 0, bytes: 0 };
        byType[type].count++;
        byType[type].bytes += r.transferSize || 0;
      }
      return {
        fcp: paints['first-contentful-paint'] ?? null,
        fp: paints['first-paint'] ?? null,
        lcp: window.__paintMarks.lcp || null,
        dcl: nav.domContentLoadedEventEnd ?? null,
        load: nav.loadEventEnd ?? null,
        splashGone: window.__paintMarks.splashGone || null,
        appDrawn: window.__paintMarks.appDrawn || null,
        booted: window.__paintMarks.booted || null,
        requests: resources.length,
        bytes: resources.reduce((a, r) => a + (r.transferSize || 0), 0),
        byType,
        resources: resources
          .map(r => ({ name: r.name.replace(location.origin, ''), start: r.startTime, end: r.responseEnd, bytes: r.transferSize || 0, type: r.initiatorType }))
          .sort((a, b) => b.end - a.end)
          .slice(0, 12),
      };
    });
    result.run = index;
    return result;
  } finally {
    await browser.close();
  }
}

const results = [];
for (let i = 1; i <= runs; i++) {
  process.stdout.write(`run ${i}/${runs} ... `);
  const r = await once(i);
  results.push(r);
  console.log(`FCP ${round(r.fcp)} ms, app drawn ${round(r.appDrawn)} ms`);
}
const fcp = results.map(r => r.fcp);
const lcp = results.map(r => r.lcp).filter(v => v != null);
const appDrawn = results.map(r => r.appDrawn).filter(v => v != null);
const splashGone = results.map(r => r.splashGone).filter(v => v != null);
const booted = results.map(r => r.booted).filter(v => v != null);
const bytes = results.map(r => r.bytes);
const requests = results.map(r => r.requests);

console.log(`\n${url}`);
console.log(`  FCP        median ${round(median(fcp))} ms   runs ${fcp.map(round).join(', ')}`);
if (lcp.length) console.log(`  LCP        median ${round(median(lcp))} ms   runs ${lcp.map(round).join(', ')}`);
if (splashGone.length) console.log(`  splash off median ${round(median(splashGone))} ms`);
if (appDrawn.length) console.log(`  app drawn  median ${round(median(appDrawn))} ms   runs ${appDrawn.map(round).join(', ')}`);
if (booted.length) console.log(`  booted     median ${round(median(booted))} ms`);
console.log(`  transfer   median ${round(median(bytes) / 1024)} KB in ${median(requests)} requests`);
const last = results[results.length - 1];
console.log('  slowest resources (end time):');
for (const r of last.resources.slice(0, 8)) console.log(`    ${String(round(r.end)).padStart(6)} ms  ${String(Math.round(r.bytes / 1024)).padStart(4)} KB  ${r.name}`);
console.log('  by type:', Object.entries(last.byType).map(([k, v]) => `${k} ${v.count} (${Math.round(v.bytes / 1024)} KB)`).join(', '));
