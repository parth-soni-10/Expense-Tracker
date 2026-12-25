#!/usr/bin/env node
/**
 * Guards `_routes.json` - the file that keeps static assets off the Pages
 * Function (the site's only Worker request surface).
 *
 * Every request to the site used to reach `functions/[[path]].js` (the
 * catch-all) even for CSS, JS, fonts, icons and images, because the router
 * handed every non-API path to `env.ASSETS.fetch`. `_routes.json` excludes
 * static paths from the Function so the asset layer answers them directly.
 *
 * A mistake here fails silently in the worst direction: an exclude pattern that
 * matches a real API route removes that route from the Function and the request
 * becomes a 404, and a shipped asset type with no exclude keeps costing a
 * Worker request. So this guard:
 *
 *   1. Reads the REAL build output by running `tools/deploy-pages.mjs` into a
 *      temporary directory - the same staging the deploy does - and fails if
 *      any shipped file is not matched by an exclude pattern (the platform
 *      directives `_headers` / `_redirects` / `_routes.json` are not served).
 *   2. Fails if the root path `/` or a `.html` file could still reach the
 *      Worker as a static page.
 *   3. Reads every route out of `functions/_router.js` (both `/api/*` and the
 *      legacy `/.netlify/functions/*` spellings) and fails if any exclude
 *      pattern matches it, or if an unknown path would be excluded (unknown
 *      paths must still reach the router so Pages answers its 404.html).
 *
 * Run: node scripts/check-pages-routing.mjs
 * Also a step in scripts/run-guards.mjs.
 */
import { readFileSync, readdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep, extname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = p => readFileSync(join(root, p), 'utf8');
const problems = [];
const fail = msg => problems.push(msg);

let config;
try {
  config = JSON.parse(read('_routes.json'));
} catch (error) {
  console.error(`check-pages-routing: _routes.json is missing or not valid JSON (${error.message})`);
  process.exit(1);
}

// ---- 1. the shape the platform accepts -------------------------------------
const keys = Object.keys(config).sort();
if (keys.join(',') !== 'exclude,include,version') {
  fail(`_routes.json must have exactly version, include and exclude - found: ${keys.join(', ') || 'nothing'}.`);
}
if (config.version !== 1) fail(`_routes.json version must be 1 - found ${JSON.stringify(config.version)}.`);
if (!Array.isArray(config.include) || config.include.join(',') !== '/*') {
  fail(`_routes.json include must be ["/*"] so the Worker stays the catch-all - found ${JSON.stringify(config.include)}.`);
}
if (!Array.isArray(config.exclude) || !config.exclude.length) {
  fail('_routes.json has no exclude list - every static request would still run the Worker.');
}
const exclude = Array.isArray(config.exclude) ? config.exclude : [];
const seen = new Set();
for (const pattern of exclude) {
  if (typeof pattern !== 'string' || !pattern.startsWith('/')) {
    fail(`_routes.json exclude entry ${JSON.stringify(pattern)} must be a path starting with "/".`);
    continue;
  }
  if (seen.has(pattern)) fail(`_routes.json exclude lists ${pattern} twice.`);
  seen.add(pattern);
  if (pattern.includes('?')) fail(`_routes.json exclude ${pattern} contains a query string - patterns match the path only.`);
}

const escapeRx = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wildcard = pattern => new RegExp(`^${pattern.split('*').map(escapeRx).join('.*')}$`);
const excludedBy = path => exclude.find(pattern => wildcard(pattern).test(path)) || null;

// ---- 2. the real staged build output is fully excluded ----------------------
const stage = mkdtempSync(join(tmpdir(), 'cents-routes-'));
let shipped;
try {
  execFileSync(process.execPath, [join(root, 'tools/deploy-pages.mjs'), '--assets', root, '--out', stage], {
    cwd: root,
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  shipped = [];
  (function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else shipped.push('/' + relative(stage, full).split(sep).join('/'));
    }
  })(stage);
} finally {
  rmSync(stage, { recursive: true, force: true });
}

// Platform directives are consumed, never served as files.
const DIRECTIVES = new Set(['/_headers', '/_redirects', '/_routes.json']);
const served = shipped.filter(path => !DIRECTIVES.has(path));
if (!served.length) fail('the staged build output has no files - the deploy would serve nothing.');
const notExcluded = served.filter(path => !excludedBy(path));
if (notExcluded.length) {
  fail('static file(s) the site serves would still run the Worker because no _routes.json exclude matches them: '
    + notExcluded.join(', '));
}
if (!excludedBy('/')) fail('_routes.json does not exclude "/" - the root index.html page would still invoke the Worker on every load.');

// ---- 3. no real Worker route is excluded ------------------------------------
const router = read('functions/_router.js');
const routesBlock = /const ROUTES = \{([\s\S]*?)\n\};/.exec(router)?.[1] || '';
const workerRoutes = [...routesBlock.matchAll(/'([\w./-]+)'\s*:\s*(\w+)/g)].map(m => m[1]);
if (!workerRoutes.length) fail('functions/_router.js declares no ROUTES - there is nothing for _routes.json to leave open.');
for (const required of [
  '/api/sync', '/api/setup-token', '/api/feedback',
  '/.netlify/functions/sync', '/.netlify/functions/setup-token', '/.netlify/functions/feedback',
]) {
  if (!workerRoutes.includes(required)) {
    fail(`functions/_router.js no longer routes ${required} - this guard cannot prove the exclude list leaves it open.`);
  }
}
for (const route of workerRoutes) {
  const hit = excludedBy(route);
  if (hit) {
    fail(`_routes.json exclude "${hit}" matches the Worker route ${route} - that endpoint would stop reaching its function and answer from the asset layer instead.`);
  }
}
for (const apiProbe of ['/api/anything', '/.netlify/functions/anything']) {
  const hit = excludedBy(apiProbe);
  if (hit) fail(`_routes.json exclude "${hit}" matches ${apiProbe} - the API prefixes must never be excluded.`);
}
const unknown = '/this-path-is-not-a-static-file';
const unknownHit = excludedBy(unknown);
if (unknownHit) {
  fail(`_routes.json exclude "${unknownHit}" matches the unknown path ${unknown} - unknown paths must still reach the router so Pages answers the 404 page.`);
}

if (problems.length) {
  console.error(`check-pages-routing: ${problems.length} problem(s):`);
  for (const problem of problems) console.error('  ' + problem);
  process.exit(1);
}
const extensions = [...new Set(served.map(path => extname(path) || '(none)'))].sort().join(', ');
console.log(`check-pages-routing: OK - all ${served.length} staged file(s) (${extensions}) excluded from the Worker; `
  + `${workerRoutes.length} route(s) still handled; unknown paths still reach the 404 page.`);
