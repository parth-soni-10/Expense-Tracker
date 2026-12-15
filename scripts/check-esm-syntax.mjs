#!/usr/bin/env node
/**
 * Parses every module the browser loads with the MODULE goal.
 *
 * Why this exists: `node --check app.js` does not do that. This repository has
 * no package.json, so Node parses a .js file as CommonJS - and CommonJS permits
 * a top-level `return`. A duplicated `}` that closes a screen function 600 lines
 * early therefore parses clean locally, imports clean in every test that pulls
 * the file in, and still fails in the browser, which parses app.js as a module
 * where a top-level `return` is a SyntaxError. The app does not start at all.
 *
 * That is not hypothetical. A stray `}` in screenDashboard() (commit 9a7c3a2,
 * "Draw the net worth trend with the shared chart") shipped with all 17 guards
 * green, and the deployed site answered
 *
 *     app.js:7224:3  SyntaxError: Illegal return statement
 *
 * for days. Every diagnosis blamed the service worker and the CDN because every
 * local check said the file was fine.
 *
 * So this walks the import graph from index.html's `type="module"` entry -
 * static imports, re-exports and import() alike - and checks each module with
 * the module goal. The extension is the whole trick: `node --check` decides
 * script-vs-module from the file name, so each source is written to a .mjs
 * temporary and checked there.
 *
 * It also resolves every named import and named re-export against the target
 * module's own exports. A screen split can parse cleanly and still stop the app
 * when an import or an export was left out of a list; `node --check` cannot see
 * that link error, because the browser fails while linking the modules.
 *
 * Run standalone:
 *
 *   node scripts/check-esm-syntax.mjs
 *
 * Also a step in scripts/run-guards.mjs.
 */
import { readFileSync, writeFileSync, unlinkSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve, relative, isAbsolute } from 'node:path';
import { tmpdir } from 'node:os';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(root, rel.replace(/^\//, '')), 'utf8');

/** Every static dependency: `import … from 'x'`, `import 'x'`, `export … from 'x'`. */
function staticDeps(source) {
  const out = new Set();
  for (const m of source.matchAll(/(?:^|\n)[ \t]*(?:import|export)[^;'"]*?from\s*['"]([^'"]+)['"]/g)) out.add(m[1]);
  for (const m of source.matchAll(/(?:^|\n)[ \t]*import\s*['"]([^'"]+)['"]/g)) out.add(m[1]);
  return [...out];
}

/** Every import() target - the lazy screens and vendor loaders. */
function dynamicDeps(source) {
  const out = new Set();
  for (const m of source.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)) out.add(m[1]);
  return [...out];
}

/** Parse the `a`, `a as b` items inside an import or export list. */
function namedList(raw) {
  const body = raw.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  const out = [];
  for (const part of body.split(',')) {
    const text = part.trim();
    if (!text) continue;
    const m = /^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/.exec(text);
    if (m) out.push({ imported: m[1], exported: m[2] || m[1] });
  }
  return out;
}

/** Names a module exports: declarations, `export { ... }`, and re-exports. */
function exportNames(source) {
  const out = new Set();
  for (const m of source.matchAll(/^[ \t]*export\s+(?:async\s+)?(?:function|class|const|let|var)\s+([A-Za-z_$][\w$]*)/gm)) out.add(m[1]);
  if (/^[ \t]*export\s+default\b/m.test(source)) out.add('default');
  for (const m of source.matchAll(/^[ \t]*export\s*\{([\s\S]*?)\}/gm)) {
    for (const item of namedList(m[1])) out.add(item.exported);
  }
  return out;
}

/** Named bindings imported by a module, with the line each import starts on. */
function namedImports(source) {
  const out = [];
  const re = /^[ \t]*import\s+(?:[A-Za-z_$][\w$]*\s*,\s*)?\{([\s\S]*?)\}\s*from\s*['"]([^'"]+)['"]/gm;
  for (const m of source.matchAll(re)) {
    for (const item of namedList(m[1])) out.push({ name: item.imported, spec: m[2], index: m.index });
  }
  return out;
}

/** Named bindings a module re-exports from another module. */
function namedReexports(source) {
  const out = [];
  const re = /^[ \t]*export\s*\{([\s\S]*?)\}\s*from\s*['"]([^'"]+)['"]/gm;
  for (const m of source.matchAll(re)) {
    for (const item of namedList(m[1])) out.push({ name: item.imported, spec: m[2], index: m.index });
  }
  return out;
}

function lineAt(source, index) {
  return source.slice(0, index).split('\n').length;
}

const fails = [];
const fail = (msg) => fails.push(msg);

// ---- the entry: index.html's module script --------------------------------
const html = read('/index.html');
const entry = html.match(/<script[^>]*type=["']module["'][^>]*src=["']([^'"]+)["']/);
if (!entry) fail('index.html no longer has a type="module" script to start from');
const entryPath = entry ? resolve(root, entry[1].replace(/^\/+/, '')) : null;

// ---- walk the graph -------------------------------------------------------
const modules = new Map(); // absolute path -> source
const queue = entryPath ? [entryPath] : [];
while (queue.length) {
  const abs = queue.shift();
  if (modules.has(abs)) continue;
  if (!existsSync(abs)) {
    fail(`${relative(root, abs)} is imported but does not exist on disk`);
    continue;
  }
  const source = readFileSync(abs, 'utf8');
  modules.set(abs, source);
  for (const spec of [...staticDeps(source), ...dynamicDeps(source)]) {
    // Bare specifiers have no bundler to resolve them; this app has none by
    // design, so a bare one is a dependency the browser cannot fetch either.
    if (!spec.startsWith('.')) continue;
    queue.push(resolve(dirname(abs), spec));
  }
}

// ---- parse each one with the module goal ----------------------------------
// `node --check` picks the goal from the extension, so the source is checked as
// a .mjs temporary. One spawn per module: a parse error names the file and line
// exactly as the browser would, which is the point.
const parsed = new Set();
for (const [abs, source] of modules) {
  const tmp = join(tmpdir(), `cents-esm-check-${process.pid}-${modules.size}-${relative(root, abs).replace(/[\\/]/g, '_')}.mjs`);
  try {
    writeFileSync(tmp, source);
    const result = spawnSync(process.execPath, ['--check', tmp], { encoding: 'utf8' });
    if (result.status !== 0) {
      const detail = (result.stderr || '')
        .split('\n')
        .filter((line) => line && !line.includes(tmp))
        .slice(0, 6)
        .join('\n     ');
      fail(`${relative(root, abs)} does not parse as an ES module:\n     ${detail}`);
    } else {
      parsed.add(abs);
    }
  } finally {
    try { unlinkSync(tmp); } catch (_) { /* already gone */ }
  }
}

// ---- resolve every named import and re-export against the target's exports
const exportsByModule = new Map();
const exportsOf = (abs) => {
  if (!exportsByModule.has(abs)) exportsByModule.set(abs, exportNames(modules.get(abs)));
  return exportsByModule.get(abs);
};
for (const [abs, source] of modules) {
  if (!parsed.has(abs)) continue;
  for (const item of [...namedImports(source), ...namedReexports(source)]) {
    if (!item.spec.startsWith('.')) continue;
    const targetAbs = resolve(dirname(abs), item.spec);
    if (!modules.has(targetAbs) || exportsOf(targetAbs).has(item.name)) continue;
    fail(`${relative(root, abs)}:${lineAt(source, item.index)} imports '${item.name}' from '${item.spec}', but ${relative(root, targetAbs)} does not export it`);
  }
}

if (fails.length) {
  console.error(`check-esm-syntax: ${fails.length} problem(s)`);
  for (const f of fails) console.error('  - ' + f);
  console.error('\n  These files are loaded with <script type="module"> or imported by one, so the browser'
    + '\n  parses them with the module goal. `node --check file.js` parses them as CommonJS, which'
    + '\n  accepts a top-level return and will NOT catch this. Check a copy named .mjs instead.'
    + '\n  A named import or re-export missing from its target stops the browser while linking,'
    + '\n  so every imported name must also exist in the target module\'s exports.');
  process.exit(1);
}

const names = [...modules.keys()].map((abs) => '/' + relative(root, abs).replace(/\\/g, '/')).sort();
console.log(`check-esm-syntax: OK - ${names.length} module(s) parse with the module goal and every named import resolves to an export (${names.join(', ')})`);
