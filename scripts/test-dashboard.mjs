#!/usr/bin/env node
/**
 * Dashboard redesign - the new pieces, pinned.
 *
 * The arithmetic (cash flow periods and the monthly pace ring) lives in
 * dashboard-data.js so it can be run directly here. The DOM wiring is pinned
 * from the screen source the way the other screen guards do it, because
 * screen-dashboard.js reaches back into app.js and cannot be imported in Node.
 *
 * Run: node scripts/test-dashboard.mjs
 * Also a step in scripts/run-guards.mjs.
 */
import { readFileSync } from 'node:fs';
import {
  CASH_FLOW_PERIODS, cashFlowAverages, cashFlowBuckets, cashFlowTotals, hasCashFlow, cashFlowMax, paceState,
} from '../dashboard-data.js';

let pass = 0;
const fails = [];
const ok = (name, actual, expected) => {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { pass++; return; }
  fails.push(`${name}\n      expected ${e}\n      actual   ${a}`);
};
const okTrue = (name, value) => ok(name, !!value, true);

const entry = (date, type, amount, extra = {}) => ({ date, type, amount, ...extra });

// ============================================================
// 1. Period switches and their real buckets
// ============================================================
{
  ok('the switch offers 6 weeks, 6 months and 12 months',
    CASH_FLOW_PERIODS.map((p) => p.id), ['6w', '6m', '12m']);
  ok('each option has a readable label',
    CASH_FLOW_PERIODS.every((p) => typeof p.label === 'string' && p.label.length > 0), true);
}

const sample = [
  entry('2026-12-05', 'expense', 10.5),
  entry('2026-12-10', 'credit', 100),
  entry('2026-12-15', 'expense', 50, { transferId: 't1' }),
  entry('2026-12-21', 'expense', 5),
  entry('2026-12-03', 'note', 0),
  entry('2026-11-30', 'expense', 4.25),
  entry('2026-07-01', 'credit', 20),
  entry('2026-06-30', 'expense', 99),
];

{
  const buckets = cashFlowBuckets(sample, '6m', '2026-12-20');
  ok('6 months ends with today\'s month', buckets.map((b) => b.label), ['Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']);
  ok('a month sums its own income and spending', [buckets[0].income, buckets[5].income, buckets[5].spending], [20, 100, 10.5]);
  ok('a transfer, a note and a future row do not become cash flow', buckets.reduce((s, b) => s + b.spending, 0), 14.75);
  ok('the 6-month window leaves the month before it out', buckets.some((b) => b.spending === 99 || b.income === 99), false);
  ok('each bucket carries its own net (income minus spending)', buckets[5].net, 89.5);
  ok('totals add every bucket', cashFlowTotals(buckets), { income: 120, spending: 14.75, net: 105.25 });
  ok('a populated chart reports data and its highest bar', [hasCashFlow(buckets), cashFlowMax(buckets)], [true, 100]);
  ok('the average lines are per bucket over the selected period', cashFlowAverages(buckets), { income: 20, spending: 2.46 });
  ok('an empty ledger gives zero averages', cashFlowAverages([]), { income: 0, spending: 0 });
  ok('a non-array is safe for the averages', cashFlowAverages(null), { income: 0, spending: 0 });
}

{
  const buckets = cashFlowBuckets(sample, '12m', '2026-12-20');
  ok('12 months spans the year ending with today\'s month', [buckets.length, buckets[0].label, buckets[11].label], [12, 'Jan 26', 'Dec 26']);
  ok('12 months includes June\'s spending', buckets.find((b) => b.key === '2026-06').spending, 99);
  ok('12 months totals match the same ledger', cashFlowTotals(buckets), { income: 120, spending: 113.75, net: 6.25 });
}

{
  const buckets = cashFlowBuckets(sample, '6w', '2026-12-20');
  ok('6 weeks is six rolling 7-day windows', [buckets.length, buckets[0].start, buckets[5].end], [6, '2026-11-09', '2026-12-20']);
  ok('the week starting 30 Nov sums 30 Nov and 5 Dec spending', buckets.find((b) => b.key === 'w:2026-11-30').spending, 14.75);
  ok('a spending-only week reports zero income', buckets.find((b) => b.key === 'w:2026-11-30').income, 0);
  ok('the week containing 10 Dec carries its income', buckets.find((b) => b.key === 'w:2026-12-07').income, 100);
  ok('the 6-week totals match the same ledger', cashFlowTotals(buckets), { income: 100, spending: 14.75, net: 85.25 });
}

{
  const empty = cashFlowBuckets([], '6m', '2026-12-20');
  ok('an empty ledger gives six zero buckets', [empty.length, hasCashFlow(empty), cashFlowMax(empty)], [6, false, 0]);
  ok('the empty totals are real zeroes', cashFlowTotals(empty), { income: 0, spending: 0, net: 0 });
  ok('no clock and junk entries never throw', cashFlowBuckets(null, '6m', 'not-a-date'), []);
  ok('a custom classifier is honoured', cashFlowTotals(cashFlowBuckets(
    [entry('2026-12-01', 'expense', 10), entry('2026-12-01', 'credit', 20)],
    '6m', '2026-12-20', { isIncome: () => false, isSpending: (e) => e.amount === 10 },
  )), { income: 0, spending: 10, net: -10 });
}

// ============================================================
// 2. The monthly pace ring
// ============================================================
{
  const half = paceState({ spent: 450, budget: 900, day: 15, totalDays: 30 });
  ok('half the budget spent is half the ring', [half.hasBudget, half.pct, half.clampedPct, half.over], [true, 50, 50, false]);
  ok('remaining and days left are the real figures', [half.remaining, half.daysLeft, half.elapsedPct], [450, 16, 50]);
  const over = paceState({ spent: 1100, budget: 900, day: 30, totalDays: 30 });
  ok('over budget caps the ring at 100 and says so', [over.clampedPct, over.over, over.remaining], [100, true, -200]);
  const none = paceState({ spent: 200, budget: 0, day: 10, totalDays: 30 });
  ok('no budget is an honest empty state, not a fake percentage', [none.hasBudget, none.pct, none.clampedPct, none.over], [false, 0, 0, false]);
  ok('a broken clock still returns finite figures',
    Object.values(paceState({ spent: 'x', budget: 'y', day: 0, totalDays: 0 })).every((v) => typeof v === 'boolean' || Number.isFinite(v)), true);
}

// ============================================================
// 3. The screen wires the new pieces and keeps the old features
// ============================================================
{
  const screen = readFileSync(new URL('../screen-dashboard.js', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
  const app = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
  const data = readFileSync(new URL('../dashboard-data.js', import.meta.url), 'utf8');

  okTrue('the sidebar has grouped sections', /class: 'dash-sidebar'/.test(screen) && /dash-side-group/.test(screen)
    && ['Overview', 'Money', 'Plan', 'Work', 'Settings'].every((g) => screen.includes(`group('${g}'`)));
  okTrue('row 1 is the Fenris balance hero plus Income and Expense, from real data only',
    /class: 'dash-summary-grid'/.test(screen)
    && /class: 'card dash-hero-card'/.test(screen)
    && (screen.match(/class: 'card dash-summary-card/g) || []).length === 2
    && /paintFigure\(heroBalanceEl, 'dashboard-balance', runningBalance\)/.test(screen)
    && /miniBars\(cashBuckets\.map\(b => b\.income\)/.test(screen)
    && /expenseArea\(monthCumulative\(state\.entries, now\)\)/.test(screen)
    && /dotSparkline\(sparkPoints/.test(screen));
  okTrue('row 2 is the black goal feature card beside the cash flow chart',
    /class: 'dash-row-2'/.test(screen) && /class: 'dash-goal-feature'/.test(screen)
    && /class: 'dash-goal-figure'/.test(screen) && /class: 'dash-goal-bar'/.test(screen)
    && /ring,/.test(screen) && /dash-pace-ring/.test(screen));
  okTrue('the Fenris pill tab bar jumps to real dashboard sections',
    /class: 'dash-pill-tabs', 'aria-label': 'Dashboard sections'/.test(screen)
    && ['Overview', 'Cash flow', 'Goals', 'Recent', 'Balances'].every((t) => screen.includes(`['${t}', 'dash-`))
    && ['dash-overview', 'dash-cashflow', 'dash-pace', 'dash-recent', 'dash-accounts'].every((id) => screen.includes(`'${id}'`)));
  okTrue('the skeleton shows once, then the cards fade in once, and reduced motion skips it',
    /dash-skeleton/.test(screen) && /dashRevealDone/.test(screen)
    && /dash-enter/.test(screen) && /prefers-reduced-motion: reduce/.test(screen)
    && /\.dash-skel::after\s*\{[^}]*animation: dashShimmer/.test(css)
    && /\.dash-main\.dash-enter > :not\(\.dash-skeleton\)\s*\{[^}]*animation: dashIn/.test(css)
    && /@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?\.dash-skel::after \{ animation: none !important; \}/.test(css));
  okTrue('the transaction history table has a real search field and a filter link to History',
    /dash-recent-search/.test(screen) && /matchRecent\(ev\.target\.value\)/.test(screen)
    && /\.some\(s => String\(s\)\.toLowerCase\(\)\.includes\(needle\)\)/.test(screen)
    && /href: '#history', class: 'dash-filter-btn'/.test(screen)
    && /dash-recent-table/.test(screen));
  okTrue('cash flow reads the real period helper and offers a switch',
    /cashFlowBuckets\(state\.entries, period, today\(\)/.test(screen)
    && /data-cashflow-period/.test(screen)
    && /aria-pressed/.test(screen));
  okTrue('the rate ring and category bars sit in one pace card',
    /paceState\(\{ spent: expenseSum, budget, day: now\.getDate\(\), totalDays \}\)/.test(screen)
    && /class: 'card dash-pace-card'/.test(screen)
    && /dash-pace-ring/.test(screen)
    && /dash-pace-cats/.test(screen)
    && /cats\.map\(\(\[cat, val\]\) => catRow\(cat, val\)\)/.test(screen));
  okTrue('recent transactions keep the TransactionList and its edit hand-off',
    /id: 'dash-recent'/.test(screen) && /globalThis\.TransactionList\.mount\(recentListHost/.test(screen)
    && /openEdit\(item\.id\)/.test(screen));
  okTrue('the budget details modal opens from the pace card', /openBudgetDetails\(\{ key, budget, spent: expenseSum/.test(screen));
  okTrue('existing dashboard features are still in the screen',
    ['dashboardPulse(', 'recurringSuggestionCard(', 'openRecurringManager', 'openNewRecurring', 'payRecurringOn(',
      'skipRecurring(', 'autoFillAll(', 'refreshTescoPay', 'renderAccountBalanceRows(', 'monthNumbersCard(',
      'renderBalanceEditorRow(', 'openVoucherEditor', 'openSplitEditor(', 'catRow(', 'setAlertDismissed(']
      .every((token) => screen.includes(token)));
  okTrue('the voucher pill still sits beside Cash', /cashWidget\(\),\s*voucherWidget\(\),/.test(screen));
  okTrue('the topbar keeps the budget field and New entry action',
    /id: 'budget-input'/.test(screen) && /href: '#add', class: 'btn btn-primary'/.test(screen));
  okTrue('the dashboard route carries its own shell width attribute',
    /route === 'dashboard'/.test(app) && /setAttribute\('data-dashboard'/.test(app));
  okTrue('the Fenris styles keep no glass and only the hero glow, dot field, hatch and skeleton use gradients',
    (() => {
      const fen = css.slice(css.indexOf('Fenris dashboard skin'), css.indexOf('Screen swap'));
      if (!/\.dash-goal-feature\s*\{[^}]*background:\s*#111210/.test(fen)) return false;
      if (/backdrop-filter|perspective\s*:/.test(fen)) return false;
      // Remove the four approved decorative rules and their comments: nothing
      // else in the dashboard skin may carry a gradient.
      const stripped = fen
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\.dash-hero-glow\s*\{[^}]*\}/g, '')
        .replace(/\.dash-hero-dots\s*\{[^}]*\}/g, '')
        .replace(/\.dash-budget-track\s*\{[^}]*\}/g, '')
        .replace(/\.dash-goal-bar\s*\{[^}]*\}/g, '')
        .replace(/\.dash-skel::after\s*\{[^}]*\}/g, '');
      return !/gradient/.test(stripped);
    })(), true);
  okTrue('the dashboard skin still keeps the sidebar and the flat budget colours',
    /\.dash-pace-ring\s*\{/.test(css)
    && /\.dash-sidebar\s*\{\s*display:\s*none;/.test(css)
    && /\.dash-budget-fill\s*\{[^}]*background: var\(--dash-warm\)/.test(css)
    && /\.dash-hero-glow\s*\{[^}]*radial-gradient[^}]*rgba\(43, 155, 100/.test(css));
  okTrue('the helpers stay pure (no DOM, no storage)', !/\bdocument\.|\blocalStorage\b|\bwindow\./.test(data));

  // ── Homepage cleanup and the sidebar reference ──
  okTrue('the desktop top bar hides the horizontal nav row',
    /@media \(min-width: 1024px\) \{\s*\.app-header \.nav \{ display: none; \}/.test(css));
  okTrue('the pace card no longer repeats the Income and Net footer',
    !/budget-card-foot/.test(screen.slice(screen.indexOf("class: 'card dash-pace-card'"), screen.indexOf('// Row 3, Fenris'))));
  okTrue('Getting started points at the header New entry button instead of a fourth button',
    /Use the \+ New entry button at the top of this page\./.test(app)
    && !/'Add entry'/.test(app.slice(app.indexOf('function getStartedCard()'), app.indexOf('function dashboardPulse(')))
    && !/\$\('div', \{ class: 'eyebrow' \}, 'Pulse'\)/.test(app.slice(app.indexOf('function getStartedCard()'), app.indexOf('function dashboardPulse('))));
  okTrue('an empty ledger hides the placeholder cards Getting started covers',
    /const isEmptyLedger = state\.entries\.length === 0;/.test(screen)
    && /const story = isEmptyLedger\s*\? \[[^\]]*\]\s*: \[/.test(screen)
    && !/isEmptyLedger\) main\.appendChild\(/.test(screen)
    && !/isEmptyLedger\) main\.prepend\(/.test(screen));
  {
    const head = screen.indexOf('  const story = isEmptyLedger');
    const story = screen.slice(screen.indexOf('    : [', head));
    const at = (needle) => story.indexOf(needle);
    const order = [
      "section('Money in & out', summaryGrid)",
      "section('Needs attention', ...notices)",
      "section('Goals & cash flow', $('div', { class: 'dash-row-2' }, paceCard, cashFlowCard))",
      "section('Recent activity', recentCard)",
      "section(\"What's left\", pulseCard, netWorthCard, numbersCard, chipsRow)",
      "section('Bills & recurring', patternCard, recCard, upcomingCard)",
      "section('Balances & pay', accountsCard, gcCard, payTracker.shown ? payCard : null, tescoCard)",
    ];
    okTrue('the homepage story runs the Fenris rows first (hero, goals + cash flow, history), then the remaining cents cards',
      order.every((s, i) => at(s) > -1 && (i === 0 || at(s) > at(order[i - 1]))), true);
  }
  okTrue('section headings have their own spacing and type, not a card eyebrow',
    /\.dash-section\s*\{[^}]*display:\s*flex;[^}]*gap:\s*var\(--space-3\)/.test(css)
    && /\.dash-section-title\s*\{[^}]*font-size:\s*16px/.test(css));
  okTrue('the cash flow chart draws two smooth real curves and dashed average lines with a period legend',
    /cashFlowAverages\(buckets\)/.test(screen)
    && /smoothPath\(incPts, padT, padT \+ plotH\)/.test(screen)
    && /smoothPath\(spdPts, padT, padT \+ plotH\)/.test(screen)
    && /class: `cf-avg-line \$\{cls\}`/.test(screen)
    && /Dashed = average per \$\{unit\}/.test(screen)
    && /\.cf-avg-line\s*\{[^}]*stroke-dasharray:\s*5 5/.test(css)
    && /\.cf-line\.is-income\s*\{[^}]*stroke: var\(--positive\)/.test(css)
    && /\.cf-line\.is-spending\s*\{[^}]*stroke: var\(--dash-warm\)/.test(css)
    && /\$\('title', null, `\$\{b\.label\}: \$\{tone\} \$\{fmt\(p\.v\)\}`\)/.test(screen));
  okTrue('the cash flow chart switches to a narrow viewBox and compact axis money on phones',
    /const narrowChart = isNarrow\(\);/.test(screen)
    && /const W = narrowChart \? 340 : 720, H = narrowChart \? 214 : 230;/.test(screen)
    && /v >= 1000 \? `\$\{sym\}\$\{\(v \/ 1000\)\.toFixed\(1\)\.replace\(\/\\\.0\$\/, ''\)\}k`/.test(screen)
    && /\.cf-axis \{ fill: var\(--muted\); font-size: 14\.5px;/.test(css));
  okTrue('inactive pill tabs use the darker #4A4A44 ink so they clear 4.5:1 on the #ECECE7 track',
    /\.dash-pill-tab \{[^}]*color: #4A4A44;/.test(css)
    && !/\.dash-pill-tab \{[^}]*color: var\(--muted\)/.test(css)
    && /\.dash-pill-tabs \{[^}]*background: #ECECE7;/.test(css));
  okTrue('the goal bar is a labelled progressbar so it does not repeat the pace ring label',
    /role: pace\.hasBudget \? 'progressbar' : 'img'/.test(screen)
    && /'aria-valuenow': pace\.hasBudget \? String\(Math\.round\(pace\.pct\)\) : null/.test(screen)
    && /'aria-label': pace\.hasBudget \? 'Monthly budget used' : 'No monthly budget set'/.test(screen)
    && /\.dash-goal-feature \.dash-pace-ring \{ width: 92px; height: 92px;/.test(css));
  okTrue('the balance, cash and voucher figures share one summary chip style',
    /class: 'dash-context'/.test(screen)
    && /class: 'dash-context-item dash-context-btn'/.test(app)
    && /dash-context-label/.test(app) && /dash-context-value/.test(app)
    && /\.dash-context-item\s*\{[^}]*border:\s*1px solid var\(--line\)/.test(css));
  okTrue('the dashboard shell is wider and tighter than the reading column',
    /body\[data-dashboard\]\s*\{\s*--shell-max:\s*1560px;\s*\}/.test(css)
    && /body\[data-dashboard\]\s+\.app-header\s*\{[^}]*margin-bottom:\s*18px/.test(css)
    && /\.dash-side-inner\s*\{[^}]*max-height:\s*calc\(100vh - 96px\)/.test(css));
  okTrue('the sidebar has a brand row, collapse toggle, search, summary card and profile',
    ['dash-side-brand', 'dash-side-toggle', 'dash-side-search', 'dash-side-card', 'dash-side-profile', 'dash-side-avatar', 'dash-side-count', "iconSpan(icon, 'dash-side-icon')"]
      .every((token) => screen.includes(token))
    && /\.dash-side-link\.is-active \{[^}]*background: var\(--accent\)/.test(css));
  okTrue('notifications sit in the top bar, not floating over cards',
    /id: 'header-notif' \}, notificationTrigger\(\)/.test(app)
    && /function renderCornerDock\(\) \{\s*const undoMenu = renderUndoMenu\(\);\s*if \(!undoMenu\) return null;/.test(app));

  // ── The desktop sidebar on every page ──
  okTrue('every non-dashboard route is wrapped in the sidebar layout',
    /if \(route === 'dashboard'\) \{\s*screen\.appendChild\(view\);\s*\} else \{/.test(app)
    && /screen\.appendChild\(\$\('div', \{ class: 'dash-layout' \},\s*dashboardSidebar\(\{ budget: \+state\.settings\.monthlyBudget \|\| 0, spent: sideSpent, route \}\),\s*\$\('div', \{ class: 'page-main' \}, view\),/.test(app)
    && /setAttribute\('data-sidebar'/.test(app));
  okTrue('the sidebar marks the current route active and links every page',
    ['dashboard', 'add', 'history', 'balances', 'tesco', 'insights'].every((r) =>
      new RegExp(`active: route === '${r}'`).test(screen))
    && /export function dashboardSidebar\(\{ budget = 0, spent = 0, route = 'dashboard' \} = \{\}\)/.test(screen));
  okTrue('a section jump from another page opens the dashboard and scrolls to the card',
    /pendingSideJump = id;/.test(screen)
    && /location\.hash = '#dashboard';/.test(screen)
    && /if \(pendingSideJump\)/.test(screen)
    && /getElementById\(jumpId\)/.test(screen));
  okTrue('the header menu button is hidden on desktop and the sidebar opens the same menu',
    /@media \(min-width: 1024px\) \{[\s\S]*?body\[data-sidebar\] \.menu-trigger \{ display: none; \}/.test(css)
    && /item\('list', 'Menu', \$\('button', \{[^}]*onClick: \(\) => openAppMenu\(\)/.test(screen)
    && /openAppMenu,/.test(app));
  okTrue('the desktop sidebar styles apply only from 1024px up, so phone and tablet stay as they were',
    /@media \(min-width: 1024px\) \{\s*body\[data-sidebar\]:not\(\[data-dashboard\]\) \{ --shell-max: 1560px; \}/.test(css)
    && /\.dash-sidebar \{ display: none; \}/.test(css)
    && /\.page-main \{ min-width: 0; \}/.test(css)
    && /\.dash-sidebar \{ display: block; min-width: 0; align-self: stretch; \}/.test(css));
}

const total = pass + fails.length;
if (fails.length) {
  console.error(`test-dashboard: ${fails.length} FAILED, ${pass} passed\n`);
  for (const failure of fails) console.error(`  ✗ ${failure}`);
  process.exit(1);
}
console.log(`test-dashboard: OK - ${total} assertions (cash flow buckets, pace ring, and the redesigned screen wiring)`);
