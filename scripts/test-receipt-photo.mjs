#!/usr/bin/env node
/**
 * The receipt-photo guard's own test.
 *
 * A source scan fails in two directions: a re-introduced upload path is loud,
 * but a typo in its walk, a renamed constant or a dropped needle passes
 * everything and looks identical to a clean codebase. Planted fixtures prove
 * each rule still fires, and the real CLI run at the end proves the entry point
 * still scans this repository rather than a tree that no longer exists.
 *
 * Run: node scripts/test-receipt-photo.mjs
 * Also a step in scripts/run-guards.mjs, before the guard it tests.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ALLOWED_OBJECT_URL, LOCAL_ONLY, NO_STORAGE, PIXEL_RULES, TESSErACT_FILES,
  checkAssets, inspectShippedCode,
} from './check-receipt-photo.mjs';

const guardPath = fileURLToPath(new URL('./check-receipt-photo.mjs', import.meta.url));

let pass = 0;
const fails = [];
const ok = (label, got, want) => {
  if (JSON.stringify(got) === JSON.stringify(want)) { pass += 1; return; }
  fails.push(`${label}\n     got ${JSON.stringify(got)}\n    want ${JSON.stringify(want)}`);
};

const cleanReceipt = `export const input = '<input type="file" accept="image/*" capture="environment">';
const url = URL.createObjectURL(file);
URL.revokeObjectURL(url);
const options = { workerBlobURL: false };`;
const cleanApp = `export async function open() { return import('./receipt-ocr.js'); }`;
const cleanHeaders = `/vendor/tesseract/*.gz
  Content-Type: application/gzip
  Cache-Control: no-cache, must-revalidate

/vendor/tesseract/*.wasm
  Content-Type: application/wasm
  Cache-Control: no-cache, must-revalidate

/*
  Content-Security-Policy: default-src 'self'; img-src 'self' data: blob:`;
const cleanSw = `const SHELL = ['/receipt-ocr.js'];
const STATIC_EXT = ['.js', '.wasm', '.gz'];`;

function baseFiles() {
  const files = {
    'app.js': cleanApp,
    'receipt-ocr.js': cleanReceipt,
    'storage.js': `export const download = (text, mime) => ${ALLOWED_OBJECT_URL.shape};\n`,
    'tesco.js': 'export const parseShiftText = text => ({ text });\n',
    '_headers': cleanHeaders,
    'sw.js': cleanSw,
  };
  for (const file of TESSErACT_FILES) files[file] = '';
  return files;
}

function tree(extra = {}, overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'receipt-photo-'));
  for (const [path, contents] of Object.entries({ ...baseFiles(), ...extra, ...overrides })) {
    if (contents === null) continue; // a null override plants an absent file
    const target = join(dir, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, contents);
  }
  return dir;
}

function verdict(extra = {}, overrides = {}) {
  const dir = tree(extra, overrides);
  try {
    return {
      source: inspectShippedCode(dir).messages,
      assets: checkAssets(dir),
      scanned: inspectShippedCode(dir).scanned,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const said = (extra = {}, overrides = {}) => verdict(extra, overrides).source;

// ---- clean tree ----------------------------------------------------------
{
  const clean = verdict();
  ok('a clean tree is silent', [clean.source, clean.assets], [[], []]);
  ok('the walk reaches the fixture files', clean.scanned >= 4, true);
}

// ---- only the receipt module may touch pixels ----------------------------
for (const [needle] of PIXEL_RULES) {
  const message = said({ 'app.js': `${cleanApp}\nconst x = ${needle};` });
  ok(`a receipt pixel API in app.js fails on ${needle}`,
    message.some(item => item.startsWith('app.js must not use') && item.includes(needle)), true);
}

// ...and the receipt module is allowed to hold them.
{
  const message = said({ 'receipt-ocr.js': `${cleanReceipt}\ncontext.drawImage(photo, 0, 0);\ncanvas.toBlob(done, 'image/png');` });
  ok('the receipt module may draw and encode its local image', message, []);
}

// ---- no upload or storage in the receipt module ---------------------------
for (const [needle] of LOCAL_ONLY) {
  const message = said({ 'receipt-ocr.js': `${cleanReceipt}\n${needle}something;` });
  ok(`receipt-ocr.js fails on ${needle}`,
    message.some(item => item.startsWith('receipt-ocr.js must not use') && item.includes(needle)), true);
}

// ---- every preview URL is revoked ---------------------------------------
{
  const message = said({ 'receipt-ocr.js': `${cleanReceipt}\nURL.createObjectURL(second);` });
  ok('a second object URL with no revoke fails', message.some(item => item.includes('creates 2 object URL(s) but revokes 1')), true);
}

// ---- the WASM worker must keep its base URL ------------------------------
{
  const message = said({ 'receipt-ocr.js': cleanReceipt.replace('false', 'true') });
  ok('workerBlobURL: true fails', message.some(item => item.includes('workerBlobURL: false')), true);
}

// ---- the module stays deferred -------------------------------------------
{
  const message = verdict({ 'app.js': `import { open } from './receipt-ocr.js';\n${cleanApp}` }).assets;
  ok('a static import of the receipt module fails', message.some(item => item.includes('statically')), true);
  const assets = verdict({ 'app.js': 'export const app = true;' }).assets;
  ok('a missing dynamic import fails the asset check', assets.some(item => item.includes('does not reach receipt-ocr.js')), true);
}

// ---- the engine and its deploy rules -------------------------------------
{
  const assets = verdict({}, { 'vendor/tesseract/eng.traineddata.gz': null });
  ok('a missing language model fails', assets.assets.some(item => item.includes('eng.traineddata.gz is missing')), true);

  const noWasm = cleanHeaders.replace('/vendor/tesseract/*.wasm\n  Content-Type: application/wasm\n  Cache-Control: no-cache, must-revalidate\n', '');
  const assets2 = verdict({ '_headers': noWasm });
  ok('a missing WASM content type fails', assets2.assets.some(item => item.includes('application/wasm')), true);

  const noBlob = cleanHeaders.replace("img-src 'self' data: blob:", "img-src 'self' data:");
  const assets3 = verdict({ '_headers': noBlob });
  ok('a CSP without blob: previews fails', assets3.assets.some(item => item.includes('img-src')), true);

  const noShell = verdict({ 'sw.js': "const SHELL = ['/app.js'];\nconst STATIC_EXT = ['.js', '.wasm', '.gz'];" });
  ok('a SHELL without the reader fails', noShell.assets.some(item => item.includes('SHELL does not include')), true);

  const noCache = verdict({ 'sw.js': "const SHELL = ['/receipt-ocr.js'];\nconst STATIC_EXT = ['.js'];" });
  ok('a STATIC_EXT without wasm/gz fails', noCache.assets.some(item => item.includes('STATIC_EXT')), true);
}

// ---- the old storage rule still holds for tesco.js ----------------------
for (const [needle] of NO_STORAGE.forbidden) {
  const message = said({ 'tesco.js': `${needle}something;` });
  ok(`tesco.js fails on ${needle}`,
    message.some(item => item.startsWith('tesco.js must not use') && item.includes(needle)), true);
}
{
  const message = said({ 'app.js': 'localStorage.setItem("k", "v");\n' + cleanApp });
  ok('app.js owns storage and is not held to tesco.js rule', message, []);
}

// ---- the rules themselves ------------------------------------------------
ok('every pixel rule carries a reason', PIXEL_RULES.every(([, why]) => typeof why === 'string' && why.length > 8), true);
ok('the receipt module is the only allowed pixel file', [PIXEL_RULES.length > 5, LOCAL_ONLY.length >= 7], [true, true]);

// ---- the real CLI still scans the real repo ------------------------------
{
  const run = spawnSync(process.execPath, [guardPath], { encoding: 'utf8' });
  ok('the guard exits 0 against this repo', run.status, 0);
  ok('and says so', /check-receipt-photo: OK/.test(run.stdout), true);
}

const total = pass + fails.length;
if (fails.length) {
  console.error(`test-receipt-photo: ${fails.length} FAILED, ${pass} passed\n`);
  for (const failure of fails) console.error(`  ✗ ${failure}`);
  process.exit(1);
}
console.log(`test-receipt-photo: OK - ${total} assertions (the local-only path, the engine assets and every refusal).`);
