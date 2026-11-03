#!/usr/bin/env node
/**
 * Guards the receipt photo promise, now that receipt photos are a feature.
 *
 * The old `check-image-hygiene.mjs` guarded a different product decision:
 * `97fb40f` removed the roster-photo reader, and the guard pinned that no image
 * could enter the app at all. Receipt scanning deliberately reopens one narrow
 * path, so the old guard's tombstones and blanket `tesseract` ban would fail on
 * the feature rather than protect it. What survives is the rule that mattered:
 * pixels are allowed in ONE deferred module, they are read locally, and they
 * are never uploaded or written to device storage.
 *
 * The pins:
 *
 *   1. `receipt-ocr.js` is the only shipped source file allowed to touch pixels
 *      (canvas, image decoding, camera capture, Tesseract). Every other shipped
 *      file is scanned, because a second module is how a second capture path
 *      arrives.
 *   2. That module may not call `fetch`, XHR, `sendBeacon`, `localStorage`,
 *      `sessionStorage` or `indexedDB`. The photo and its text are transient.
 *      It must revoke the preview object URL it creates.
 *   3. The Tesseract assets exist, are vendored same-origin, and `_headers`
 *      labels `.wasm`/`.gz` correctly. The service worker caches them.
 *   4. The module stays deferred: `app.js` reaches it through `import()`, not a
 *      static import, and `sw.js` warms it for an offline Add screen.
 *   5. `tesco.js` still writes no storage - the old guard's one non-image rule,
 *      kept because the screen receives storage through its `ctx`.
 *
 * The inspection functions are exported so `scripts/test-receipt-photo.mjs` can
 * plant fixtures and prove the guard fails in the directions it claims.
 *
 * Run standalone: node scripts/check-receipt-photo.mjs
 * Also a step in scripts/run-guards.mjs.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const root = fileURLToPath(new URL('../', import.meta.url));

export const RECEIPT_FILE = 'receipt-ocr.js';

/** The vendored engine, exactly as `vendor/README.md` documents it. */
export const TESSErACT_FILES = [
  'vendor/tesseract/tesseract.min.js',
  'vendor/tesseract/worker.min.js',
  'vendor/tesseract/tesseract-core-simd-lstm.wasm.js',
  'vendor/tesseract/tesseract-core-simd-lstm.wasm',
  'vendor/tesseract/tesseract-core-lstm.wasm.js',
  'vendor/tesseract/tesseract-core-lstm.wasm',
  'vendor/tesseract/eng.traineddata.gz',
];

/** Calls that mean pixels are being captured or held. Every one is allowed in
 *  the receipt module; none may appear anywhere else. */
export const PIXEL_RULES = [
  ['getUserMedia', 'a live camera'],
  ['capture=', 'the camera attribute on a file input'],
  ['toDataURL', 'an encoded copy of a canvas'],
  ['createObjectURL', 'a URL for an image'],
  ['FileReader', 'an alternate read path for a picked file'],
  ['drawImage', 'a photo drawn into a canvas'],
  ['getImageData', 'a canvas read back as pixels'],
  ['putImageData', 'pixels written into a canvas'],
  ['convertToBlob', 'an encoded image blob'],
  ['OffscreenCanvas', 'a pixel surface off the main thread'],
  ['ImageData', 'a pixel buffer'],
  ['new Worker(', 'a worker holding pixels'],
  ['tesseract', 'the OCR engine'],
];

/** The receipt module may hold pixels, but it may not send or persist them. */
export const LOCAL_ONLY = [
  ['getUserMedia', 'a live camera - this is a one-shot photo, not a stream'],
  ['fetch(', 'a network call - the photo must stay on the device'],
  ['XMLHttpRequest', 'a network call - the photo must stay on the device'],
  ['sendBeacon', 'a network call - the photo must stay on the device'],
  ['localStorage', 'device storage - the photo is transient'],
  ['sessionStorage', 'device storage - the photo is transient'],
  ['indexedDB', 'device storage - the photo is transient'],
];

/** The one text download the app legitimately makes. */
export const ALLOWED_OBJECT_URL = {
  files: ['storage.js'],
  shape: 'URL.createObjectURL(new Blob([text], { type: mime }))',
};

/** The storage rule the old guard also enforced for the Tesco screen. */
export const NO_STORAGE = {
  file: 'tesco.js',
  forbidden: [
    ['localStorage', 'device storage - take it as a function argument instead'],
    ['sessionStorage', 'device storage - take it as a function argument instead'],
    ['indexedDB', 'device storage - take it as a function argument instead'],
    ['fetch(', 'a network call - the screen is handed what it needs by app.js'],
  ],
};

export const SRC_EXTENSIONS = ['.js', '.mjs', '.html'];
export const SKIP_DIRECTORIES = new Set([
  '.git', '.github', 'node_modules', 'scripts', 'vendor', '.pages-dist', '.wrangler', 'docs', 'tests',
]);

export function shippedFiles(directory, skipDirectories = SKIP_DIRECTORIES) {
  const found = [];
  for (const entry of readdirSync(directory).sort()) {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) {
      if (!skipDirectories.has(entry)) found.push(...shippedFiles(path, skipDirectories));
      continue;
    }
    if (SRC_EXTENSIONS.some(extension => entry.endsWith(extension))) found.push(path);
  }
  return found;
}

const stripComments = src => src.replace(/^[ \t]*\/\/.*$/gm, '');
const has = (src, needle) => src.toLowerCase().includes(needle.toLowerCase());

/** A `_headers` rule's indented body, from its pattern line to the next rule. */
function headerBlock(headers, pattern) {
  const at = headers.indexOf(pattern);
  if (at < 0) return '';
  const rest = headers.slice(at + pattern.length);
  const end = rest.search(/\n(?=\S)/);
  return end < 0 ? rest : rest.slice(0, end);
}

/** The non-source half: the engine files and the deploy's asset rules. */
export function checkAssets(treeRoot = root) {
  const messages = [];
  for (const file of TESSErACT_FILES) {
    if (!existsSync(join(treeRoot, file))) messages.push(`${file} is missing - the receipt reader would have no engine/core/model.`);
  }
  const headers = existsSync(join(treeRoot, '_headers')) ? readFileSync(join(treeRoot, '_headers'), 'utf8') : '';
  if (!/\/vendor\/tesseract\/\*\.wasm[\s\S]{0,200}Content-Type:\s*application\/wasm/i.test(headers)) {
    messages.push('_headers has no Content-Type: application/wasm rule for /vendor/tesseract/*.wasm; the streaming compiler refuses a mislabelled core.');
  }
  if (!/\/vendor\/tesseract\/\*\.gz[\s\S]{0,200}Content-Type:\s*application\/gzip/i.test(headers)) {
    messages.push('_headers has no Content-Type: application/gzip rule for /vendor/tesseract/*.gz.');
  }
  if (!/img-src[^;]*\bblob:/i.test(headers)) {
    messages.push("_headers' img-src must include blob: so the local receipt preview can be shown.");
  }
  const sw = existsSync(join(treeRoot, 'sw.js')) ? readFileSync(join(treeRoot, 'sw.js'), 'utf8') : '';
  if (!/const SHELL = \[[\s\S]*?['"]\/receipt-ocr\.js['"]/.test(sw)) {
    messages.push("sw.js's SHELL does not include /receipt-ocr.js, so a cold offline Add screen loses the reader.");
  }
  if (!/STATIC_EXT[\s\S]*?['"]\.wasm['"]/.test(sw) || !/STATIC_EXT[\s\S]*?['"]\.gz['"]/.test(sw)) {
    messages.push("sw.js's STATIC_EXT does not cache .wasm and .gz, so the engine downloads again every scan.");
  }
  const app = existsSync(join(treeRoot, 'app.js')) ? readFileSync(join(treeRoot, 'app.js'), 'utf8') : '';
  if (!/import\(\s*['"]\.\/receipt-ocr\.js['"]\s*\)/.test(app)) {
    messages.push("app.js does not reach receipt-ocr.js through import(); the Add screen would never load it, or it would be on boot.");
  }
  if (/\bfrom\s*['"]\.\/receipt-ocr\.js['"]/.test(app)) {
    messages.push('app.js imports receipt-ocr.js statically; the whole OCR path must stay deferred.');
  }
  return messages;
}

/** The source half: only the receipt module may touch pixels, and it may not
 *  upload or persist them. */
export function inspectShippedCode(treeRoot = root) {
  const messages = [];
  const files = shippedFiles(treeRoot);
  for (const path of files) {
    const name = relative(treeRoot, path).replace(/\\/g, '/');
    let src = stripComments(readFileSync(path, 'utf8'));
    if (name === RECEIPT_FILE) {
      for (const [needle, why] of LOCAL_ONLY) {
        if (has(src, needle)) messages.push(`${name} must not use ${needle} (${why}).`);
      }
      const creates = src.split('URL.createObjectURL').length - 1;
      const revokes = src.split('URL.revokeObjectURL').length - 1;
      if (creates < 1) messages.push(`${name} no longer creates the receipt preview URL.`);
      if (creates !== revokes) {
        messages.push(`${name} creates ${creates} object URL(s) but revokes ${revokes}; the receipt preview would outlive the modal.`);
      }
      if (!/workerBlobURL\s*:\s*false/.test(src)) {
        messages.push(`${name} must pass workerBlobURL: false so the split WASM core can resolve its .wasm sibling.`);
      }
      // Either spelling: the `$()` helper's object property (`capture: 'environment'`)
      // or a raw attribute string. The feature needs both a camera input and a
      // plain picker, so neither half may disappear.
      if (!/capture\s*[=:]\s*['"]environment['"]/.test(src) || !/accept\s*[=:]\s*['"]image\/\*['"]/.test(src)) {
        messages.push(`${name} no longer offers a same-origin image capture/pick input.`);
      }
      continue;
    }
    if (ALLOWED_OBJECT_URL.files.includes(name)) {
      const allowed = src.split(ALLOWED_OBJECT_URL.shape).length - 1;
      const calls = src.split('createObjectURL').length - 1;
      if (allowed !== calls) {
        messages.push(`${name} builds an object URL that is not the text download; an image URL must stay in ${RECEIPT_FILE}.`);
      }
      src = src.split(ALLOWED_OBJECT_URL.shape).join('');
    }
    for (const [needle, why] of PIXEL_RULES) {
      if (has(src, needle)) messages.push(`${name} must not use ${needle} (${why}); receipt pixels belong only in ${RECEIPT_FILE}.`);
    }
    if (name === NO_STORAGE.file) {
      for (const [needle, why] of NO_STORAGE.forbidden) {
        if (has(src, needle)) messages.push(`${name} must not use ${needle} (${why}).`);
      }
    }
  }
  return { messages, scanned: files.length };
}

function main() {
  const failures = [...inspectShippedCode(root).messages, ...checkAssets(root)];
  if (failures.length) {
    for (const failure of failures) console.error(`check-receipt-photo: ${failure}`);
    process.exit(1);
  }
  console.log(`check-receipt-photo: OK - receipt pixels are read only in ${RECEIPT_FILE}, never uploaded or stored; the Tesseract assets and headers are present.`);
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) main();
