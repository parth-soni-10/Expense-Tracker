#!/usr/bin/env node
/**
 * Toast bottom placement:
 *
 *   - the toast host is fixed to the bottom of the viewport, not in the screen
 *     flow at the top;
 *   - on a phone it sits above the bottom tab bar (85px bottom offset, which
 *     clears the 12px inset + 65px bar) and includes the bottom safe area;
 *   - on desktop it is centred in the content column to the right of the
 *     sidebar and capped so it does not reach the footer controls;
 *   - the toast element, Undo button and auto-dismiss durations are unchanged;
 *   - the corner undo dock is lifted above a visible toast so the two fixed
 *     bottom stacks do not overlap;
 *   - there is no separate floating/top toast host left behind.
 *
 * Run: node scripts/test-toast-bottom.mjs
 * Also a step in scripts/run-guards.mjs.
 */
import { readFileSync } from 'node:fs';

let pass = 0;
const fails = [];
const okTrue = (label, condition) => condition ? pass++ : fails.push(label);

const appSrc = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
const historySrc = readFileSync(new URL('../screen-history.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');

const ruleBody = (src, selector) => {
  const at = src.indexOf(selector);
  if (at < 0) return '';
  const open = src.indexOf('{', at);
  if (open < 0) return '';
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(open + 1, i);
  }
  return '';
};

// ---- app.js: one bottom host in <body>, not carried inside the screen ----
const toastHostBody = ruleBody(appSrc, 'function toastHost()');
okTrue('toastHost() creates one host and appends it to document.body (outside the screen flow)',
  /querySelector\('\.toast-host'\)/.test(toastHostBody)
  && /document\.body\.appendChild\(host\)/.test(toastHostBody)
  && !/screen\.insertBefore/.test(toastHostBody)
  && !/screen\.firstChild/.test(toastHostBody));
okTrue('render() no longer carries a toast host inside the screen',
  !/keptToastHost/.test(appSrc) && !/screen\.insertBefore\(keptToastHost/.test(appSrc));
okTrue('there is no floating/top toast host any more',
  !/floatingToastHost/.test(appSrc) && !/is-floating/.test(css)
  && !/floating:\s*true/.test(appSrc) && !/floating:\s*true/.test(historySrc));
okTrue('toast still stacks at most three, in the same capped column',
  /const MAX_TOASTS = 3;/.test(appSrc)
  && /while \(host\.children\.length > MAX_TOASTS\) host\.firstElementChild\.remove\(\);/.test(appSrc));
okTrue('the toast element, text and Undo button are unchanged',
  /const runUndo = undoFn \|\| \(tracked \? \(\) => undoAction\(tracked\) : null\);/.test(appSrc)
  && /children\.push\(\$\('button', \{ type: 'button', class: 'toast-undo', onClick: \(\) => \{ runUndo\(\); removeToast\(\); \} \}, undoLabel \|\| \(runUndo \? 'Undo' : ''\)\)\);/.test(appSrc));
okTrue('auto-dismiss keeps the same durations (5s with Undo, 2.2s plain)',
  /setTimeout\(removeToast, durationMs \|\| \(runUndo \? 5000 : 2200\)\);/.test(appSrc));
okTrue('toast() removes the host when its last toast goes and updates the corner dock lift',
  /const removeToast = \(\) => \{[\s\S]*?t\.remove\(\);[\s\S]*?!host\.children\.length[\s\S]*?host\.remove\(\);[\s\S]*?setToastDockLift\(/.test(appSrc)
  && /setToastDockLift\(host\.getBoundingClientRect\(\)\.height\);/.test(appSrc));
okTrue('toast() and the corner dock use a bottom lift variable while a toast is visible',
  /function setToastDockLift\(/.test(appSrc)
  && /--toast-dock-lift/.test(appSrc)
  && /height \+ 8/.test(appSrc));
okTrue('the locked render clears any toast host and lift',
  /if \(locked\) \{[\s\S]{0,160}querySelector\('\.toast-host'\)\?\.remove\(\);[\s\S]{0,160}removeProperty\('--toast-dock-lift'\);[\s\S]{0,80}return;/.test(appSrc));

// ---- styles.css: fixed to the bottom, phone clearance, desktop alignment ----
const hostBody = ruleBody(css, '\n.toast-host {');
okTrue('the base toast host is fixed to the bottom, centred and non-blocking',
  /position:\s*fixed;/.test(hostBody)
  && /left:\s*50%;/.test(hostBody)
  && /transform:\s*translateX\(-50%\);/.test(hostBody)
  && /bottom:\s*calc\(85px \+ env\(safe-area-inset-bottom,\s*0px\)\);/.test(hostBody)
  && /z-index:\s*65;/.test(hostBody)
  && /display:\s*flex;[^}]*flex-direction:\s*column;/.test(hostBody)
  && /pointer-events:\s*none;/.test(hostBody)
  && /width:\s*min\(100%,\s*520px\);/.test(hostBody));
okTrue('the toast itself receives pointer events and cannot overflow the host',
  /\n\.toast \{[\s\S]*?pointer-events:\s*auto;[\s\S]*?max-width:\s*100%;/.test(css)
  && /box-sizing:\s*border-box;/.test(ruleBody(css, '\n.toast {')));
okTrue('the phone media rule keeps the toast above the bottom tab bar and the safe area',
  /@media \(max-width: 639px\) \{[^}]*\.toast-host \{ bottom: calc\(85px \+ env\(safe-area-inset-bottom, 0px\)\); \}/.test(css));
okTrue('the phone bottom tab bar is pinned at its 12px inset and the 85px toast offset clears its 65px height',
  /\.bottom-tab-bar \{\s*display: flex;\s*position: fixed;\s*bottom: 12px;/.test(css)
  && (85 - 12) >= 65);
okTrue('on desktop the toast sits in the content column to the right of the 236px sidebar',
  /@media \(min-width: 1024px\) \{\s*body\[data-sidebar\] \.toast-host \{\s*left: calc\(50% \+ 130px\);\s*right: auto;\s*bottom: calc\(var\(--space-6\) \+ env\(safe-area-inset-bottom, 0px\)\);\s*width: min\(520px, calc\(100vw - 324px\)\);\s*padding: 0;\s*transform: translateX\(-50%\);\s*\}\s*\}/.test(css)
  && /\.dash-layout \{ display: grid; grid-template-columns: 236px minmax\(0, 1fr\); gap: var\(--space-6\);/.test(css));
{
  const vw = 1024;
  const toastHalf = Math.min(520, vw - 324) / 2;
  const toastLeft = vw / 2 + 130 - toastHalf;
  const sidebarRight = 32 + 236;
  okTrue('at 1024px the toast left edge clears the sidebar', toastLeft > sidebarRight);
}
okTrue('at 1280px the toast right edge stays clear of the footer action controls',
  (1280 / 2 + 130 + 260) < (1280 - 28 - 40)
  && /padding:40px 28px calc\(96px \+ env\(safe-area-inset-bottom, 0px\)\)/.test(appSrc)
  && /\.footer-action \{/.test(css));
okTrue('tablet widths (640-1023px) anchor the toast to the bottom above the safe area',
  /@media \(min-width: 640px\) \{\s*\.toast-host \{\s*bottom: calc\(var\(--space-6\) \+ env\(safe-area-inset-bottom, 0px\)\);\s*\}\s*\}/.test(css));
okTrue('the corner undo dock lifts by the toast height so they do not overlap at the bottom',
  /\.corner-dock \{[\s\S]*?bottom: calc\(var\(--space-4\) \+ var\(--toast-dock-lift, 0px\)\);/.test(css)
  && /\.corner-dock \{ right: 10px; bottom: calc\(85px \+ env\(safe-area-inset-bottom, 0px\) \+ var\(--toast-dock-lift, 0px\)\); \}/.test(css));
okTrue('the Undo control is a real <button> and the coarse-pointer rule gives it the 44px minimum touch target',
  /--tap-min:\s*44px;/.test(css)
  && /@media \(pointer: coarse\) \{[\s\S]{0,300}?\bbutton,/.test(css)
  && /min-height:\s*var\(--tap-min\) !important;/.test(css)
  && /\$\('button', \{ type: 'button', class: 'toast-undo'/.test(appSrc));
okTrue('the toast host layers above the bottom tab bar (65 > 40) and clears it geometrically',
  /z-index:\s*65;/.test(hostBody)
  && /\.bottom-tab-bar \{\s*display: flex;\s*position: fixed;\s*bottom: 12px; left: 12px; right: 12px; z-index: 40;/.test(css)
  && /bottom: calc\(85px \+ env\(safe-area-inset-bottom, 0px\)\);/.test(hostBody));
okTrue('print still hides the toast host', /\.toast-host,[\s\S]{0,200}display: none !important;/.test(css)
  || /\.toast-host[^}]*display: none !important;/.test(css));

if (fails.length) {
  console.error(`test-toast-bottom: ${fails.length} failed, ${pass} passed`);
  for (const f of fails) console.error(`  ✗ ${f}`);
  process.exit(1);
}
console.log(`test-toast-bottom: ${pass} assertion(s) passed.`);
