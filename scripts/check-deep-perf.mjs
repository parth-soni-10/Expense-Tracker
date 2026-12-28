#!/usr/bin/env node
/**
 * Pins the deep-pass performance fixes that have no byte-size guard.
 *
 * 1. Service-worker warm shell. A cold first visit used to call cache.add()
 *    for all 61 SHELL entries in sequence, even though the runtime cache had
 *    already stored the 53 files the page had just loaded. That measured 97
 *    service-worker fetches on a first visit (36 runtime + 61 warm). The warm
 *    must skip entries that are already cached and fetch the missing ones with
 *    bounded concurrency (at most 6 at once) instead of one at a time.
 *
 * Run standalone: node scripts/check-deep-perf.mjs
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const fails = [];
const fail = (msg) => fails.push(msg);

const sw = readFileSync(join(root, 'sw.js'), 'utf8');
const limitMatch = sw.match(/const WARM_CONCURRENCY\s*=\s*(\d+)\s*;/);
if (!limitMatch) {
  fail('sw.js is missing const WARM_CONCURRENCY (the bounded warm-shell limit)');
} else {
  const limit = Number(limitMatch[1]);
  if (!Number.isInteger(limit) || limit < 2 || limit > 6) {
    fail(`warm shell concurrency is ${limit}; keep it bounded at 2..6 so it neither serialises every miss nor crowds the page`);
  }
}

const warmStart = sw.indexOf("event.data.type !== 'centsWarmShell'");
const warmEnd = sw.indexOf("self.addEventListener('activate'", warmStart);
const warm = warmStart >= 0 && warmEnd > warmStart ? sw.slice(warmStart, warmEnd) : '';
if (!warm) {
  fail('sw.js has no centsWarmShell message handler');
} else {
  if (!/cache\.match\(\s*url\s*\)/.test(warm)) {
    fail('warm shell no longer checks cache.match(url) before adding; it will re-fetch every cached shell file');
  }
  if (!/Array\.from\(\s*\{\s*length:\s*workers\s*\}\s*,\s*fill\s*\)/.test(warm) || !/Promise\.all\(/.test(warm)) {
    fail('warm shell is no longer a bounded parallel fill (Promise.all of workers)');
  }
  if (/for\s*\(const url of SHELL\)\s*\{\s*try\s*\{\s*await cache\.add\(url\)/.test(warm)) {
    fail('warm shell regressed to sequential cache.add() over every SHELL entry');
  }
}

if (fails.length) {
  console.error('check-deep-perf: FAILED');
  for (const f of fails) console.error('  - ' + f);
  process.exit(1);
}
console.log('check-deep-perf: ok - service-worker warm shell skips cached entries and fills missing ones with bounded concurrency');
