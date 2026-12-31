#!/usr/bin/env node
/**
 * Guards the deliberate search policy for cents.:
 *
 *   - cents. is a private expense tracker, not a public site. The ledger stays
 *     on the device unless the user turns on optional cloud sync, so the app is
 *     deliberately kept out of search indexes.
 *   - `index.html` carries `<meta name="robots" content="noindex,follow" />`
 *     and `404.html` carries `noindex`.
 *   - `robots.txt` allows crawling so a crawler can fetch the app shell and
 *     read that noindex directive. It has no `Sitemap:` line.
 *   - There is deliberately no `sitemap.xml`: a sitemap would advertise a
 *     single-page, noindex app that asks not to be indexed. This matches the
 *     revert of the 27 Oct 2026 SEO change (commit 80b8a97), which removed the
 *     sitemap, the `Sitemap:` line, JSON-LD, H1 and the indexable robots meta.
 *   - Preview deployments get `X-Robots-Tag: noindex` from `_headers`; the
 *     production host relies on the page's own meta tag.
 *
 * Run: node scripts/check-noindex.mjs
 * Also a step in scripts/run-guards.mjs.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = rel => readFileSync(join(root, rel), 'utf8');
const problems = [];
const fail = message => problems.push(message);
const ok = (label, condition) => { if (!condition) fail(label); };

const index = read('index.html');
const robots = read('robots.txt');
const headers = read('_headers');
const notFound = read('404.html');
const sw = read('sw.js');
const routes = read('_routes.json');

// 1. The app shell asks not to be indexed, and still lets links be followed.
const robotsMetas = [...index.matchAll(/<meta\s+name="robots"\s+content="([^"]*)"\s*\/?>/gi)].map(m => m[1]);
ok(`index.html must carry exactly one <meta name="robots"> tag with "noindex,follow" - found ${JSON.stringify(robotsMetas)}.`,
  robotsMetas.length === 1 && robotsMetas[0] === 'noindex,follow');
ok('index.html must not ask search engines to index the page.',
  !/<meta\s+name="robots"\s+content="[^"]*\bindex(?!\s*,\s*no)/i.test(index.replace(/noindex/gi, '')));

// 2. The 404 page is outside the index too.
ok('404.html must carry <meta name="robots" content="noindex" />.',
  /<meta\s+name="robots"\s+content="noindex"/i.test(notFound));

// 3. robots.txt is deliberately crawlable and deliberately has no sitemap.
const robotsDirectives = robots.split(/\r?\n/).map(line => line.replace(/#.*$/, '').trim()).filter(Boolean);
ok('robots.txt must allow crawlers so they can fetch the shell and read its noindex meta.',
  robotsDirectives.includes('User-agent: *') && robotsDirectives.includes('Allow: /'));
ok('robots.txt must not Disallow crawling: a crawler that cannot fetch the page cannot read its noindex meta.',
  !robotsDirectives.some(line => /^Disallow\s*:/i.test(line)));
ok('robots.txt must not carry a Sitemap: line (no sitemap by design).',
  !robotsDirectives.some(line => /^Sitemap\s*:/i.test(line)));
ok('robots.txt must state why there is no sitemap.',
  /no sitemap/i.test(robots) && /noindex/i.test(robots));
ok('robots.txt must state that this is deliberate.',
  /deliberate/i.test(robots));
ok('index.html must state why its noindex tag is deliberate.',
  /deliberate/i.test(index) && /noindex/i.test(index));

// 4. There is no sitemap file or reference to one.
ok('sitemap.xml must not exist in the repo: the site is deliberately noindex and has no sitemap.',
  !existsSync(join(root, 'sitemap.xml')));
ok('sw.js must not cache a sitemap.', !/sitemap/i.test(sw));
ok('_routes.json must not list a sitemap.', !/sitemap/i.test(routes));
ok('index.html must not link a sitemap.', !/<link[^>]+rel=["']sitemap["']/i.test(index));

// 5. The staged upload (.pages-dist, the directory wrangler deploys) must keep
//    the policy too. It is gitignored build output, so CI has no copy; when it
//    is staged locally (tools/deploy-pages.mjs), every built page and the built
//    robots.txt are checked, and a built sitemap fails the guard.
const dist = join(root, '.pages-dist');
if (existsSync(dist)) {
  const distHtml = readdirSync(dist).filter(name => /\.html$/i.test(name));
  ok('.pages-dist must contain index.html and 404.html once staged.',
    distHtml.includes('index.html') && distHtml.includes('404.html'));
  for (const name of distHtml) {
    const page = readFileSync(join(dist, name), 'utf8');
    const metas = [...page.matchAll(/<meta\s+name="robots"\s+content="([^"]*)"\s*\/?>/gi)].map(m => m[1]);
    ok(`built .pages-dist/${name} must carry exactly one robots meta with noindex - found ${JSON.stringify(metas)}.`,
      metas.length === 1 && /\bnoindex\b/i.test(metas[0]));
  }
  ok('built .pages-dist must not contain a sitemap.xml.',
    !existsSync(join(dist, 'sitemap.xml')));
  const distRobotsPath = join(dist, 'robots.txt');
  if (existsSync(distRobotsPath)) {
    const distRobots = readFileSync(distRobotsPath, 'utf8');
    const distDirectives = distRobots.split(/\r?\n/).map(line => line.replace(/#.*$/, '').trim()).filter(Boolean);
    ok('built .pages-dist/robots.txt must not carry a Sitemap: line.',
      !distDirectives.some(line => /^Sitemap\s*:/i.test(line)));
  }
} else {
  console.log('check-noindex: .pages-dist is not staged; skipped the built-page checks (stage it with tools/deploy-pages.mjs).');
}

// 6. Preview deployments carry X-Robots-Tag; the production rules do not.
const headerLines = headers.split(/\r?\n/).filter(line => !/^\s*#/.test(line));
const xRobots = headerLines.filter(line => /^\s*X-Robots-Tag\s*:/i.test(line));
ok('_headers must send X-Robots-Tag: noindex to preview deployments only.',
  xRobots.length === 1 && /https:\/\/:version\.:project\.pages\.dev\/\*\s*$/.test(headerLines[headerLines.indexOf(xRobots[0]) - 1] || '')
  && /noindex/i.test(xRobots[0]));

if (problems.length) {
  console.error(`check-noindex: ${problems.length} problem(s):`);
  for (const p of problems) console.error('  ' + p);
  process.exit(1);
}
console.log('check-noindex: OK - index.html and 404.html are deliberately noindex, robots.txt allows crawling without a sitemap, and no sitemap.xml exists.');
