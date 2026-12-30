#!/usr/bin/env node
/**
 * The UI-details audit guard.
 *
 * The 25-point UI-details list was audited against the real app. Most points
 * were already implemented (rolling headline figures, origin-aware popups,
 * sliding segmented thumb, swipe row actions, a staged modal scrim/sheet,
 * stacked toasts) or were skipped because they do not fit this plain,
 * local-first ledger or would hurt keyboard/touch access, performance or the
 * phone layout. Two clear gaps were fixed here and are pinned:
 *
 *   4. Tabular numbers. Live counters, dates and table-like figures that sat
 *      outside .display-num/.tnum now share tabular digits, so a value change
 *      cannot shift the row it sits in.
 *  24. Error shake. A refused submit in Settings, the Tesco holiday hours
 *      sheet, the shift editor and the locked-shift Edit pay action gives the
 *      visible error line one short horizontal wobble (transform only, 200ms,
 *      --dur-slow) while the plain-text reason stays beside the field.
 *      motion.js's shakeError() is a no-op when prefers-reduced-motion is set.
 *
 * The existing points this guard leans on are pinned too, so a refactor that
 * drops them is caught here: the 120-250ms duration tokens, the reduced-motion
 * switch for the shake, the origin-aware select popup, the sliding segmented
 * thumb, the stack cap on toasts, and the swipe-row + visible Edit action.
 *
 * Run: node scripts/test-ui-details.mjs
 * Also a step in scripts/run-guards.mjs.
 */
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
const cssRules = css.replace(/\/\*[\s\S]*?\*\//g, '');
const motion = readFileSync(new URL('../motion.js', import.meta.url), 'utf8');
const app = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
const tesco = readFileSync(new URL('../tesco.js', import.meta.url), 'utf8');
const dash = readFileSync(new URL('../screen-dashboard.js', import.meta.url), 'utf8');
const history = readFileSync(new URL('../screen-history.js', import.meta.url), 'utf8');
const swipe = readFileSync(new URL('../swipe-row.js', import.meta.url), 'utf8');
const glide = readFileSync(new URL('../glide-select.css', import.meta.url), 'utf8');
const inlineMenu = readFileSync(new URL('../inline-menu.css', import.meta.url), 'utf8');

let pass = 0;
const fails = [];
function ok(name, actual, expected) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a === e) { pass++; return; }
  fails.push(`${name}\n      expected ${e}\n      actual   ${a}`);
}
const okTrue = (name, value) => ok(name, !!value, true);

// ── Motion budget: short and calm (120-250 ms) ──────────────────────────────
{
  const tokens = Object.fromEntries([...css.matchAll(/--dur-(fast|base|slow|page|grow|reveal):\s*([\d.]+)s/g)].map(m => [m[1], Number(m[2])]));
  ok('the six micro-motion tokens are defined', Object.keys(tokens).sort(), ['base', 'fast', 'grow', 'page', 'reveal', 'slow']);
  ok('every micro-motion token is between 0.12s and 0.25s', Object.values(tokens).every(v => v >= 0.12 && v <= 0.25), true);
}

// ── Point 24: error shake ───────────────────────────────────────────────────
{
  const keyframe = cssRules.match(/@keyframes errorShake \{([\s\S]*?)\n\}/);
  okTrue('the errorShake keyframes exist', !!keyframe);
  okTrue('the shake moves horizontally', !!keyframe && /translateX\(-4px\)/.test(keyframe[1]) && /translateX\(4px\)/.test(keyframe[1]));
  okTrue('the shake uses transform only, never layout properties', !!keyframe
    && !/(?:^|[;{\s])(?:margin|padding|width|height|top|left|right|bottom|font-size)\s*:/.test(keyframe[1]));
  const rule = cssRules.match(/\.error-shake\s*\{([^}]*)\}/);
  okTrue('the error line has one short shake rule', !!rule);
  okTrue('the shake uses the 0.2s token, not a raw duration', !!rule && /animation:\s*errorShake\s+var\(--dur-slow\)/.test(rule[1])
    && !/\d*\.?\d+(?:s|ms)\b/.test(rule[1]));
  okTrue('reduced motion switches the shake off', /@media \(prefers-reduced-motion: reduce\)[\s\S]{0,900}\.error-shake[\s\S]{0,500}animation:\s*none !important/.test(css));
  okTrue('shakeError is a no-op when reduced motion is set',
    /export function shakeError\(el\)\s*\{\s*\n\s*if \(!el \|\| prefersReducedMotion\(\)\) return false;/.test(motion));
  okTrue('shakeError restarts by removing, reflowing and re-adding the class',
    /el\.classList\.remove\('error-shake'\);[\s\S]{0,120}void el\.offsetWidth;[\s\S]{0,80}el\.classList\.add\('error-shake'\);/.test(motion));
  okTrue('shakeError removes the class after the animation', /addEventListener\('animationend'[\s\S]{0,120}classList\.remove\('error-shake'\)/.test(motion));
  okTrue('app.js imports shakeError from motion.js', /import \{[^}]*\bshakeError\b[^}]*\} from '\.\/motion\.js'/.test(app));
  okTrue('tesco.js imports shakeError from motion.js', /import \{ shakeError \} from '\.\/motion\.js'/.test(tesco));
  okTrue('Settings shows its error through the shaking helper', /const settingsError = \(msg\) => \{[\s\S]{0,180}shakeError\(errorEl\)/.test(app)
    && (app.match(/settingsError\(/g) || []).length >= 5);
  okTrue('the holiday hours sheet shakes its error line', (tesco.match(/shakeError\(errorEl\)/g) || []).length >= 3);
  okTrue('the locked-shift Edit pay refusal shakes its own error line', /if \(!res\.ok\) \{ shakeError\(payErrorEl\); toast\(res\.error\); return; \}/.test(tesco));
}

// ── Point 4: tabular figures ────────────────────────────────────────────────
{
  const group = cssRules.match(/\.hero-balance,[\s\S]*?\{[^}]*font-variant-numeric:\s*tabular-nums;\s*\}/);
  okTrue('the live counters and table-like figures share one tabular rule', !!group);
  const text = group ? group[0] : '';
  for (const cls of ['hero-balance', 'dash-goal-figure', 'dash-goal-caption', 'dash-summary-budget', 'notif-trigger-count', 'history-date', 'tlc-item-label', 'cal-num', 'split-leg']) {
    okTrue(`.${cls} uses tabular digits`, new RegExp('\\.' + cls + '\\b').test(text));
  }
  okTrue('the money face still uses tabular digits', /\.display-num \{[\s\S]{0,180}font-variant-numeric:\s*tabular-nums/.test(cssRules));
  okTrue('the dashboard hero balance uses the tabular display face',
    /class: 'display-num dash-hero-balance'/.test(dash)
    && /\.display-num \{[\s\S]{0,180}font-variant-numeric:\s*tabular-nums/.test(cssRules));
}

// ── Existing points the fixes sit beside (kept working) ─────────────────────
{
  // 5. Origin-aware menus: the select popup grows from its trigger; inline
  //    menus grow from their corner. The main menu is a drawer/sheet, not a hover
  //    dropdown.
  okTrue('the select popup scales from its trigger corner', /transform-origin:\s*var\(--gs-origin\)/.test(glide)
    && /transform:\s*scale\(0\.96\)/.test(glide));
  okTrue('inline menus grow from their own corner', /transform-origin:\s*top right/.test(inlineMenu) && /transform-origin:\s*bottom right/.test(inlineMenu));

  // 10. Dialogs stage focus with a dim scrim and a short dialog scale-up.
  okTrue('the modal scrim fades in and the dialog scales up in 0.2s',
    /\.modal-bg \{[\s\S]{0,500}animation: fadeIn var\(--dur-base\)/.test(cssRules)
    && /\.modal \{[\s\S]{0,700}animation: modalIn var\(--dur-slow\)/.test(cssRules)
    && /@keyframes modalIn \{[\s\S]{0,120}scale\(0\.96\)/.test(cssRules));

  // 12. Rolling numbers: a changed headline figure counts from its old value.
  okTrue('a changed headline figure counts from where it was', /function paintFigure/.test(app)
    && /const _figureValues = new Map\(\);/.test(app));

  // 16. Toasts stack instead of replacing each other, capped at three, in a
  //     fixed bottom column clear of the phone tab bar and desktop sidebar.
  okTrue('toasts stack in a capped column', /const MAX_TOASTS = 3;/.test(app)
    && /\.toast-host \{[\s\S]{0,260}flex-direction: column;/.test(cssRules));

  // 17. Swipe actions: narrow history rows reveal Delete on a swipe while the
  //     visible Edit action stays reachable on every width and by keyboard.
  okTrue('narrow history rows are swipe rows with a visible Edit action and a swipe Delete',
    /data-swipe-row/.test(history) && /history-swipe-delete/.test(history) && /'history-action-btn'/.test(history)
    && /\[data-swipe-row\]/.test(swipe));
  okTrue('the swipe row opens the editor on Enter/Space', /ev\.key === 'Enter'[\s\S]{0,80}ev\.key === ' '/.test(history));

  // 21. Sliding tabs: the dashboard period switch moves one measured thumb.
  okTrue('the segmented control slides one measured thumb',
    /\.dash-segmented\.is-settled \.dash-segmented-thumb \{ transition: transform var\(--dur-base\)/.test(cssRules)
    && /function syncSegment\(\)/.test(dash) && /class: 'dash-segmented-thumb'/.test(dash));

  // 11. Dark mode wipe: the app is light-only, so there is no theme flash to wipe.
  okTrue('the app is light only, with no colour-scheme switch to animate', /color-scheme:\s*light;/.test(cssRules)
    && !/prefers-color-scheme/.test(css) && !/prefers-color-scheme/.test(app));

  // 22. Staggered entrance stays off routes: the motion guard's measured rule.
  okTrue('no route or row is staggered', !/nth-child\(\d+\)\s*\{\s*animation-delay/.test(cssRules)
    && !/animation-delay/.test(cssRules));
}

if (fails.length) {
  console.error(`\ntest-ui-details: ${fails.length} failed, ${pass} passed\n`);
  for (const f of fails) console.error(`  ✗ ${f}\n`);
  process.exit(1);
}
console.log(`test-ui-details: ${pass} passed.`);
