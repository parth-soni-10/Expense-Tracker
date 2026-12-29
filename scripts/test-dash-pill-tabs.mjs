#!/usr/bin/env node
/**
 * The dashboard pill tab row is a phone/tablet control:
 *
 *   - dashPillTabsVisible (dashboard-data.js, the real predicate the screen
 *     uses) is true below the 1024px desktop breakpoint and false at 1024px
 *     and above;
 *   - screen-dashboard.js gates rendering the pill row on that predicate and
 *     keeps the desktop sidebar's own jumps for every pill target, so every
 *     view stays reachable on desktop;
 *   - styles.css hides .dash-pill-tabs inside @media (min-width: 1024px) and
 *     nowhere below it, while the phone rules (display, spacing, pill size)
 *     stay exactly as they were.
 *
 * Run: node scripts/test-dash-pill-tabs.mjs
 * Also a step in scripts/run-guards.mjs.
 */
import { readFileSync } from 'node:fs';
import { dashPillTabsVisible } from '../dashboard-data.js';

let pass = 0;
const fails = [];
const ok = (label, actual, expected) => {
  const same = JSON.stringify(actual) === JSON.stringify(expected);
  same ? pass++ : fails.push(`${label}\n      expected ${JSON.stringify(expected)}\n      actual   ${JSON.stringify(actual)}`);
};
const okTrue = (label, condition) => condition ? pass++ : fails.push(label);

const screen = readFileSync(new URL('../screen-dashboard.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
const data = readFileSync(new URL('../dashboard-data.js', import.meta.url), 'utf8');

// ============================================================
// 1. The real predicate: hidden at desktop widths, shown at phone/tablet.
// ============================================================
{
  ok('360px keeps the pill row', dashPillTabsVisible(360), true);
  ok('390px keeps the pill row', dashPillTabsVisible(390), true);
  ok('430px keeps the pill row', dashPillTabsVisible(430), true);
  ok('640px keeps the pill row', dashPillTabsVisible(640), true);
  ok('768px keeps the pill row', dashPillTabsVisible(768), true);
  ok('900px keeps the pill row', dashPillTabsVisible(900), true);
  ok('1023px keeps the pill row', dashPillTabsVisible(1023), true);
  ok('1024px does not render the pill row', dashPillTabsVisible(1024), false);
  ok('1280px does not render the pill row', dashPillTabsVisible(1280), false);
  ok('1440px does not render the pill row', dashPillTabsVisible(1440), false);
  ok('1920px does not render the pill row', dashPillTabsVisible(1920), false);
  okTrue('the predicate is exported and documented in dashboard-data.js',
    /export function dashPillTabsVisible\(viewportWidth\) \{\s*return Number\(viewportWidth\) < 1024;\s*\}/.test(data));
}

// ============================================================
// 2. The screen gates the pill row on the predicate and keeps the desktop
//    sidebar jumps for every view the pills offered.
// ============================================================
{
  okTrue('screen-dashboard imports dashPillTabsVisible from dashboard-data.js',
    /import \{[^}]*\bdashPillTabsVisible\b[^}]*\} from '\.\/dashboard-data\.js';/.test(screen));
  okTrue('the pill row is rendered only when dashPillTabsVisible(window.innerWidth) is true',
    /const pillTabs = dashPillTabsVisible\(window\.innerWidth\)\s*\? \$?\('nav', \{ class: 'dash-pill-tabs', 'aria-label': 'Dashboard sections' \}[\s\S]*?: null;/.test(screen));
  okTrue('the topbar still receives pillTabs (null on desktop is skipped by the $ helper)',
    /const topbar = \$\('div', \{ class: 'dash-topbar' \},[\s\S]*?pillTabs,[\s\S]*?\$?\('div', \{ class: 'dash-topbar-actions' \}/.test(screen));
  okTrue('crossing the 1024px breakpoint re-renders so the pill row appears/leaves on resize',
    /matchMedia\('\(min-width: 1024px\)'\)\.addEventListener\('change', \(\) => render\(\)\)/.test(screen));
  okTrue('the desktop sidebar is rendered on the dashboard and only from 1024px up',
    /dashboardSidebar\(\{ budget, spent: expenseSum, route: 'dashboard' \}\)/.test(screen)
    && /if \(window\.innerWidth < 1024\) return null;/.test(screen));
  const sidebarJumps = ['dash-cashflow', 'dash-pace', 'dash-recent', 'dash-accounts'];
  for (const id of sidebarJumps) {
    okTrue(`the desktop sidebar still has a jump for ${id}`,
      new RegExp(`jump\\([^)]*'${id}'`).test(screen));
  }
  okTrue('the sidebar has the Overview dashboard link (the pill row\'s first target)',
    /link\('home', 'Overview', '#dashboard'/.test(screen));
  okTrue('the pill row still targets the same five sections on phone widths',
    ['dash-overview', 'dash-cashflow', 'dash-pace', 'dash-recent', 'dash-accounts']
      .every((id) => screen.includes(`'${id}'`)));
}

// ============================================================
// 3. CSS: hidden at >=1024px only; phone rules unchanged.
// ============================================================
{
  // Walk all @media blocks with balanced braces so a hide rule can be tied to
  // its actual media prelude.
  const mediaBlocks = [];
  const re = /@media([^{]+)\{/g;
  let m;
  while ((m = re.exec(css))) {
    let depth = 1, i = re.lastIndex;
    while (i < css.length && depth > 0) {
      if (css[i] === '{') depth++;
      else if (css[i] === '}') depth--;
      i++;
    }
    mediaBlocks.push({ prelude: m[1].trim(), body: css.slice(re.lastIndex, i - 1) });
    // Continue after the block so a nested @media is not double-read.
    re.lastIndex = i;
  }
  const withoutMedia = css.replace(/@media[^{]+\{[\s\S]*?\n\}/g, '');
  const hidesPills = (body) => /\.dash-pill-tabs\s*\{[^}]*display:\s*none/.test(body);
  const hidingBlocks = mediaBlocks.filter(b => hidesPills(b.body));

  ok('exactly one media block hides the pill row', hidingBlocks.length, 1);
  if (hidingBlocks.length === 1) {
    const prelude = hidingBlocks[0].prelude;
    const min = prelude.match(/min-width:\s*(\d+)px/);
    okTrue(`the hide rule sits in a min-width >= 1024px block (got "${prelude}")`,
      !!min && Number(min[1]) >= 1024 && !/max-width/.test(prelude));
  }
  okTrue('the base (phone) pill row rule keeps display: flex and its spacing',
    /\.dash-pill-tabs \{\s*grid-column: 2; justify-self: center;\s*display: flex; align-items: center; gap: 2px; padding: var\(--space-1\);\s*max-width: 100%; overflow-x: auto; scrollbar-width: none;\s*border-radius: var\(--radius-pill\); background: var\(--bg-deep\);\s*\}/.test(withoutMedia)
    && /--bg-deep:\s*#ECECE7;/.test(withoutMedia));
  okTrue('the phone pill buttons keep their size and spacing',
    /\.dash-pill-tab \{\s*flex: 0 0 auto; min-height: 36px; padding: 7px 14px;/.test(withoutMedia));
  okTrue('no rule outside a media block hides the pill row',
    !/\.dash-pill-tabs\s*\{[^}]*display:\s*none/.test(withoutMedia));
  okTrue('the phone topbar media rules (max-width: 900px) still lay out the pill row in column 1',
    /@media \(max-width: 900px\) \{[\s\S]*?body\[data-dashboard\] \.dash-pill-tabs,[\s\S]*?body\[data-dashboard\] \.dash-pill-tabs \{ justify-self: stretch; justify-content: flex-start; \}/.test(css));
  okTrue('the desktop hide uses the same 1024px breakpoint as the sidebar',
    /@media \(min-width: 1024px\) \{\s*body\[data-dashboard\] \.dash-pill-tabs \{ display: none; \}\s*\}/.test(css));
}

if (fails.length) {
  console.error(`test-dash-pill-tabs: ${fails.length} failed, ${pass} passed`);
  for (const f of fails) console.error('  ✗ ' + f);
  process.exit(1);
}
console.log(`test-dash-pill-tabs: ${pass} assertion(s) passed.`);
