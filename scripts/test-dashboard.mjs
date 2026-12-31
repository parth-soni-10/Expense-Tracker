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
  CASH_FLOW_PERIODS, DEFAULT_CASH_FLOW_PERIOD, cashFlowAverages, cashFlowBuckets, cashFlowChange, cashFlowPreviousBuckets, cashFlowScrubIndex, cashFlowTotals, hasCashFlow, cashFlowMax, paceState, segmentStep, allTimeRange,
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
  ok('the switch offers 30 days, 6 weeks, 6 months and 12 months',
    CASH_FLOW_PERIODS.map((p) => p.id), ['30d', '6w', '6m', '12m']);
  ok('each option has a readable label and a unit',
    CASH_FLOW_PERIODS.every((p) => typeof p.label === 'string' && p.label.length > 0 && ['day', 'week', 'month'].includes(p.unit)), true);
  ok('the daily view is the default', DEFAULT_CASH_FLOW_PERIOD, '30d');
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
  const days = cashFlowBuckets(sample, '30d', '2026-12-20');
  ok('30 days is one bucket per day ending today', [days.length, days[0].start, days[29].start, days[29].end], [30, '2026-11-21', '2026-12-20', '2026-12-20']);
  ok('a daily bucket carries its own label and date', [days.find((b) => b.key === 'd:2026-12-10').label, days.find((b) => b.key === 'd:2026-12-10').income], ['10 Dec', 100]);
  ok('30 days totals match the same ledger', cashFlowTotals(days), { income: 100, spending: 14.75, net: 85.25 });
  const prevDays = cashFlowPreviousBuckets(sample, '30d', '2026-12-20');
  ok('the previous 30 days ends the day before the window starts', [prevDays.length, prevDays[0].start, prevDays[29].end], [30, '2026-10-22', '2026-11-20']);
  ok('the previous 30 days leaves current rows out', cashFlowTotals(prevDays), { income: 0, spending: 0, net: 0 });
  const prevMonths = cashFlowPreviousBuckets(sample, '6m', '2026-12-20');
  ok('the previous 6 months is the six months before the current six', prevMonths.map((b) => b.label), ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun']);
  ok('the previous 6 months keeps June spending in its own bucket', [prevMonths.length, prevMonths[5].spending, cashFlowTotals(prevMonths).income], [6, 99, 0]);
  const prevWeeks = cashFlowPreviousBuckets(sample, '6w', '2026-12-20');
  ok('the previous 6 weeks is six 7-day windows before the current six', [prevWeeks.length, prevWeeks[0].start, prevWeeks[5].end], [6, '2026-09-28', '2026-11-08']);
  ok('previous buckets are aligned one-to-one with current buckets',
    ['30d', '6w', '6m', '12m'].every((id) => cashFlowPreviousBuckets([], id, '2026-12-20').length === cashFlowBuckets([], id, '2026-12-20').length), true);
}

{
  ok('a change reports the real delta and percentage', cashFlowChange(120, 100), { current: 120, previous: 100, delta: 20, pct: 20 });
  ok('a fall is a negative delta and percentage', cashFlowChange(50, 100), { current: 50, previous: 100, delta: -50, pct: -50 });
  ok('a previous zero gives a delta and no fake percentage', cashFlowChange(10, 0), { current: 10, previous: 0, delta: 10, pct: null });
  ok('a change rounds to cents', cashFlowChange(10.555, 2.1), { current: 10.56, previous: 2.1, delta: 8.46, pct: 402.9 });
  ok('the scrubber clamps to a real bucket index', [cashFlowScrubIndex(-5, 6), cashFlowScrubIndex(99, 6), cashFlowScrubIndex('3.6', 6), cashFlowScrubIndex('x', 6), cashFlowScrubIndex(2, 0)], [0, 5, 4, 0, -1]);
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
    && ['Money', 'Plan', 'Work', 'Settings'].every((g) => screen.includes(`group('${g}'`))
    && !/group\('Overview'/.test(screen));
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
  okTrue('the real cards paint at once with no fake skeleton and no fade, so nothing shifts',
    !/dash-skeleton/.test(screen) && !/dashRevealDone/.test(screen) && !/dash-enter/.test(screen)
    && /main\.classList\.add\('is-ready'\);/.test(screen)
    && !/\.dash-main\.dash-enter/.test(css) && !/@keyframes dashIn/.test(css)
    && /\.dash-skel::after\s*\{[^}]*animation: dashShimmer/.test(css)
    && /@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?\.dash-skel::after \{ animation: none !important; \}/.test(css));
  okTrue('the transaction history table has a real search field and a filter link to History',
    /dash-recent-search/.test(screen) && /matchRecent\(ev\.target\.value\)/.test(screen)
    && /\.some\(s => String\(s\)\.toLowerCase\(\)\.includes\(needle\)\)/.test(screen)
    && /href: '#history', class: 'dash-filter-btn'/.test(screen)
    && /dash-recent-table/.test(screen));
  okTrue('cash flow reads the real period helper and offers a segmented control',
    /cashFlowBuckets\(state\.entries, period, today\(\)/.test(screen)
    && /data-cashflow-period/.test(screen)
    && /role: 'radiogroup', 'aria-label': 'Cash flow period'/.test(screen)
    && /role: 'radio'/.test(screen)
    && /'aria-checked': p\.id === period \? 'true' : 'false'/.test(screen)
    && !/dash-period-btn/.test(screen));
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
  okTrue('the Fenris styles keep no glass and only the budget hatch, goal bar and skeleton use gradients',
    (() => {
      const fen = css.slice(css.indexOf('Fenris dashboard skin'), css.indexOf('Screen swap'));
      if (!/\.dash-goal-feature\s*\{[^}]*background:\s*var\(--dash-dark\)/.test(fen)) return false;
      if (!/--dash-dark:\s*#111210;/.test(css)) return false;
      if (/backdrop-filter|perspective\s*:/.test(fen)) return false;
      // Remove the three approved decorative rules and their comments: nothing
      // else in the dashboard skin may carry a gradient.
      const stripped = fen
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\.dash-budget-track\s*\{[^}]*\}/g, '')
        .replace(/\.dash-goal-bar\s*\{[^}]*\}/g, '')
        .replace(/\.dash-skel::after\s*\{[^}]*\}/g, '');
      return !/gradient/.test(stripped);
    })(), true);
  okTrue('the dashboard skin still keeps the sidebar, flat budget colours and M3 container tokens without glow layers',
    /\.dash-pace-ring\s*\{/.test(css)
    && /\.dash-sidebar\s*\{\s*display:\s*none;/.test(css)
    && /\.dash-budget-fill\s*\{[^}]*background: var\(--dash-warm\)/.test(css)
    && /--md-sys-color-primary-container:\s*#EADDFF;/i.test(css)
    && /--md-sys-color-tertiary-container:\s*#C2E7FF;/i.test(css)
    && !/\.dash-hero-glow\b/.test(css) && !/\.dash-hero-dots\b/.test(css));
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
    && /\.dash-section-title\s*\{[^}]*font-size:\s*(?:16px|var\(--text-base\))/.test(css));
  okTrue('the cash flow chart draws this period against the previous one in one accent colour',
    /cashFlowAverages\(buckets\)/.test(screen)
    && /cashFlowPreviousBuckets\(state\.entries, period, today\(\), opts\)/.test(screen)
    && /cashFlowChange\(b\[series\], p\[series\]\)/.test(screen)
    && /const currentPath = smoothPath\(curPts, padT, padT \+ plotH\)/.test(screen)
    && /const prevPath = smoothPath\(prevPts, padT, padT \+ plotH\)/.test(screen)
    && /class: 'cf-prev-line', d: prevPath/.test(screen)
    && /pathLength: '1'/.test(screen)
    && /class: `cf-avg-line \$\{cls\}`/.test(screen)
    && /Dashed = average per \$\{unit\}/.test(screen)
    && /\.cf-avg-line\s*\{[^}]*stroke: var\(--accent\)[^}]*stroke-dasharray:\s*5 5/.test(css)
    && /\.cf-line\s*\{[^}]*stroke: var\(--accent\)/.test(css)
    && /\.cf-line\.is-income, \.cf-line\.is-spending\s*\{[^}]*stroke: var\(--accent\)/.test(css)
    && /\.cf-prev-line\s*\{[^}]*stroke: var\(--muted\)/.test(css)
    && /class: 'cf-hit', tabindex: i === 0 \? '0' : '-1', role: 'img'/.test(screen)
    && /const markHitTab = \(idx\) => \{/.test(screen)
    && /hit\.addEventListener\('focus', \(\) => \{ markHitTab\(i\); showTip\(i, hit\); \}\)/.test(screen)
    && screen.includes("income ${fmt(b.income)}, spending ${fmt(b.spending)}")
    && !/\$\('title', null, `\$\{b\.label\}: \$\{tone\}/.test(screen));
  okTrue('the cash flow line draws in on first paint and respects reduced motion',
    /let animateNext = true;/.test(screen)
    && /const shouldDraw = animateNext && !reduceMotion\(\);/.test(screen)
    && /\.cf-line\.is-draw\s*\{[^}]*stroke-dasharray:\s*1;[^}]*animation: cfDraw/.test(css)
    && /@keyframes cfDraw \{ from \{ stroke-dashoffset: 1; \} to \{ stroke-dashoffset: 0; \} \}/.test(css)
    && /@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?\.cf-line\.is-draw \{ animation: none !important; stroke-dasharray: none; stroke-dashoffset: 0; \}/.test(css));
  okTrue('small toggle chips switch the plotted series',
    /\{ id: 'income', label: 'Income' \},\s*\{ id: 'spending', label: 'Spending' \},/.test(screen)
    && /'data-cashflow-series': s\.id/.test(screen)
    && /'aria-pressed': s\.id === series \? 'true' : 'false'/.test(screen)
    && /function selectSeries\(next\)/.test(screen)
    && /class: `dash-cf-legend-item cf-chip is-\$\{s\.id\}`/.test(screen)
    && /\.cf-chip\.is-active\s*\{[^}]*border-color: var\(--accent\)/.test(css));
  okTrue('a day scrubber walks the buckets with a real date and amount readout',
    /type: 'range', class: 'cf-scrub'/.test(screen)
    && /cashFlowScrubIndex\(ev\.target\.value, buckets\.length\)/.test(screen)
    && /const readout = \$\('div', \{ class: 'cf-scrub-readout', 'aria-live': 'polite' \}\)/.test(screen)
    && /return `\$\{rangeText\(b\)\}: \$\{activeLabel\} \$\{fmt\(change\.current\)\} vs \$\{fmt\(change\.previous\)\} previous/.test(screen)
    && /onInput: \(ev\) => \{/.test(screen)
    && /showTip\(idx, hits\[idx\]\)/.test(screen)
    && /\.cf-scrub\s*\{[^}]*min-height: var\(--tap-min\)/.test(css));
  okTrue('the income mini bar chart adds a real comparison line',
    /class: `dash-mini-bars \$\{cls\}`/.test(screen)
    && /class: 'dash-mini-avg'/.test(screen)
    && /Average \$\{fmt\(avg\)\} per month\./.test(screen)
    && /\.dash-mini-avg\s*\{[^}]*stroke-dasharray:\s*3 3/.test(css)
    && /\.dash-mini-bar\.is-now\s*\{[^}]*fill: var\(--accent\)/.test(css));
  okTrue('the cash flow chart switches to a narrow viewBox and compact axis money on phones',
    /const narrowChart = isNarrow\(\);/.test(screen)
    && /const W = narrowChart \? 340 : 720, H = narrowChart \? 214 : 230;/.test(screen)
    && /v >= 1000 \? `\$\{sym\}\$\{\(v \/ 1000\)\.toFixed\(1\)\.replace\(\/\\\.0\$\/, ''\)\}k`/.test(screen)
    && /\.cf-axis \{ fill: var\(--muted\); font-size: (?:14\.5px|var\(--text-md\));/.test(css));
  okTrue('inactive pill tabs use the darker secondary ink so they clear 4.5:1 on the deep-paper track',
    /\.dash-pill-tab \{[^}]*color: var\(--ink-secondary\);/.test(css)
    && /--ink-secondary:\s*#4A4A44;/.test(css)
    && !/\.dash-pill-tab \{[^}]*color: var\(--muted\)/.test(css)
    && /\.dash-pill-tabs \{[^}]*background: var\(--bg-deep\);/.test(css)
    && /--bg-deep:\s*#ECECE7;/.test(css));
  okTrue('the goal bar is a labelled progressbar showing the share left',
    /role: pace\.hasBudget \? 'progressbar' : 'img'/.test(screen)
    && /'aria-valuenow': pace\.hasBudget \? String\(leftPctRounded\) : null/.test(screen)
    && /'aria-label': pace\.hasBudget \? 'Monthly budget left' : 'No monthly budget set'/.test(screen)
    && /\.dash-goal-days \{ white-space: nowrap; \}/.test(css)
    && /\.dash-goal-feature \.dash-pace-ring-center \.muted \{[^}]*white-space: nowrap;[^}]*line-height: 1\.2;/.test(css));
  okTrue('the pace ring scales with its container and its label size follows the ring',
    /\.dash-goal-feature \{[^}]*container-type: inline-size;/.test(css)
    && /\.dash-goal-feature \.dash-pace-ring \{ width: clamp\(110px, 34cqi, 136px\); height: clamp\(110px, 34cqi, 136px\); flex: 0 0 auto; container-type: inline-size; \}/.test(css)
    && /\.dash-goal-feature \.dash-pace-ring-pct \{[^}]*font-size: clamp\(16px, 14\.5cqi, 19px\);/.test(css)
    && /\.dash-goal-feature \.dash-pace-ring-center \.muted \{[^}]*font-size: clamp\(12px, 10\.5cqi, 14px\);[^}]*letter-spacing: -0\.02em;[^}]*white-space: nowrap;[^}]*line-height: 1\.2;/.test(css)
    && !/style: 'font-size:12px;' \}, pace\.hasBudget \? 'of budget'/.test(screen));
  okTrue('the pace bar and ring show the share left, matching the Left this month figure',
    /const leftPct = pace\.hasBudget\s*\?\s*Math\.max\(0, Math\.min\(100, \(Math\.max\(0, pace\.remaining\) \/ budget\) \* 100\)\)\s*:\s*0;/.test(screen)
    && /const leftPctRounded = Math\.round\(leftPct\);/.test(screen)
    && /const ringOffset = RING_C \* \(1 - leftPct \/ 100\);/.test(screen)
    && screen.includes('${leftPctRounded}% of the monthly budget left')
    && screen.includes("pace.hasBudget ? `${leftPctRounded}%` : '—'")
    && screen.includes('style: `width:${leftPct}%`')
    && /class: 'dash-goal-days'/.test(screen)
    && !/of the monthly budget spent/.test(screen));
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

// ============================================================
// 4. Component pass: segmented control, chart tooltip, empty state, budget meter
// ============================================================
{
  // Segmented control keyboard step: pure, wraps, Home/End, ignores other keys.
  ok('the segmented control moves right and wraps', [segmentStep('ArrowRight', 0, 3), segmentStep('ArrowRight', 2, 3), segmentStep('ArrowDown', 1, 3)], [1, 0, 2]);
  ok('the segmented control moves left and wraps', [segmentStep('ArrowLeft', 0, 3), segmentStep('ArrowLeft', 2, 3), segmentStep('ArrowUp', 1, 3)], [2, 1, 0]);
  ok('Home and End jump to the ends', [segmentStep('Home', 2, 3), segmentStep('End', 0, 3)], [0, 2]);
  ok('other keys do not change the choice', [segmentStep('Enter', 0, 3), segmentStep('Tab', 1, 3), segmentStep('Escape', 2, 3)], [-1, -1, -1]);
  ok('a bad index or count is safe', [segmentStep('ArrowRight', 99, 3), segmentStep('ArrowLeft', -5, 3), segmentStep('ArrowRight', 0, 0), segmentStep('ArrowRight', 0, 'x')], [0, 2, -1, -1]);

  const screen = readFileSync(new URL('../screen-dashboard.js', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
  const app = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
  const history = readFileSync(new URL('../screen-history.js', import.meta.url), 'utf8');

  okTrue('the period switch is a roving radio group with a sliding thumb, driven by the pure step helper',
    /class: 'dash-segmented', role: 'radiogroup'/.test(screen)
    && /class: 'dash-segmented-thumb'/.test(screen)
    && /tabindex: p\.id === period \? '0' : '-1'/.test(screen)
    && /b\.tabIndex = on \? 0 : -1/.test(screen)
    && /segmentStep\(ev\.key, segIndex\(\), CASH_FLOW_PERIODS\.length\)/.test(screen)
    && /periodGroup\.classList\.add\('is-settled'\)/.test(screen)
    && /cfRo = new ResizeObserver\(placeThumb\);\s*cfRo\.observe\(periodGroup\)/.test(screen)
    && !/new ResizeObserver\(placeThumb\)\.observe\(/.test(screen)
    && /\.dash-segmented \{[^}]*border-radius: (?:999px|var\(--radius-pill\)); background: var\(--dash-track\)/.test(css)
    && /--dash-track:\s*#EFEFEC;/.test(css)
    && /\.dash-segmented-item \{[^}]*color: var\(--ink-secondary\)/.test(css)
    && /\.dash-segmented-item\[aria-checked="true"\] \{ color: var\(--on-accent\)/.test(css)
    && /\.dash-segmented\.is-settled \.dash-segmented-thumb \{[^}]*transition: transform/.test(css));
  okTrue('the old period buttons are gone; the period stays a radio group and the chips carry aria-pressed',
    !/dash-period-btn/.test(screen) && !/\.dash-period-btn/.test(css) && !/\.dash-periods\b/.test(css)
    && /role: 'radiogroup', 'aria-label': 'Cash flow period'/.test(screen)
    && /'aria-pressed': s\.id === series \? 'true' : 'false'/.test(screen));

  okTrue('the cash flow chart shows a real-value tooltip on hover and focus, with no native title tooltips',
    /class: 'cf-tip', role: 'tooltip', 'aria-hidden': 'true'/.test(screen)
    && /svg\.addEventListener\('pointermove', \(ev\) => \{ const i = pick\(ev\.clientX\); if \(i >= 0\) showTip\(i, hits\[i\]\); \}\)/.test(screen)
    && /hit\.addEventListener\('pointerenter', \(\) => showTip\(i, hit\)\)/.test(screen)
    && /hit\.addEventListener\('blur', \(\) => hideTip\(\)\)/.test(screen)
    && /if \(ev\.key === 'Escape'\) \{ hideTip\(\); ev\.stopPropagation\(\); return; \}/.test(screen)
    && /const dir = ev\.key === 'ArrowRight' \? 1 : ev\.key === 'ArrowLeft' \? -1 : 0;/.test(screen)
    && /cfTip\.style\.left = `clamp\(85px, \$\{\(\(xAt\(idx\) \/ W\) \* 100\)\.toFixed\(2\)\}%, calc\(100% - 85px\)\)`/.test(screen)
    && /class: 'cf-tip-row is-income'/.test(screen)
    && /class: 'cf-tip-row is-spending'/.test(screen)
    && /class: 'cf-tip-row is-prev'/.test(screen)
    && /class: 'cf-tip-date'/.test(screen)
    && /class: 'cf-cursor'/.test(screen)
    && /\.cf-hit rect \{ fill: transparent; \}/.test(css)
    && /\.cf-hit:focus-visible rect \{ stroke: var\(--ink\)/.test(css)
    && /\.cf-tip \{[\s\S]*?pointer-events: none;/.test(css)
    && /\.cf-tip\.is-visible \{ opacity: 1; visibility: visible; \}/.test(css)
    && /@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?\.dash-segmented-thumb, \.cf-tip \{/.test(css));

  okTrue('the empty state is one shared component: icon tile, title, line and at most one action',
    /function emptyState\(\{ icon = 'receipt', title = '', blurb = '', actionLabel = null, actionHref = null, onAction = null, compact = false \} = \{\}\)/.test(app)
    && /class: `es\$\{compact \? ' is-compact' : ''\}`/.test(app)
    && /class: 'card empty-state es-card'/.test(app)
    && /emptyState, emptyStateCard,/.test(app)
    && /\.es \.empty-icon \{[^}]*width: 52px; height: 52px;/.test(css)
    && /\.es\[hidden\] \{ display: none !important; \}/.test(css)
    && /\.es-card \.es-title \{ font-size: (?:22px|var\(--text-xl\)); \}/.test(css)
    && /search: '<svg width="40" height="40"/.test(app));
  okTrue('the dashboard and History empty panels use the shared empty state with real copy and a recovery action',
    /chartHost\.replaceChildren\(emptyState\(\{\s*icon: 'chart', compact: true,\s*title: 'No income or spending'/.test(screen)
    && /emptyState\(\{\s*icon: 'search', compact: true,\s*title: 'No matching entries',\s*blurb: 'Try another word, or open History for the full ledger\.',\s*actionLabel: 'Open History', actionHref: '#history',/.test(screen)
    && /emptyState\(\{ icon: 'receipt', compact: true, title: 'Nothing logged yet'/.test(screen)
    && /tableWrap\.appendChild\(\$\('div', \{ class: 'es-wrap', role: 'status' \}, emptyState\(\{/.test(history)
    && /actionLabel: hasFilters \? 'Clear filters' : null/.test(history)
    && /onAction: \(\) => \{ location\.hash = 'history'; \}/.test(history)
    && /No results for this search\./.test(history));
  okTrue('the empty-state icon no longer carries inline layout styles, so the shared tile styles own it',
    !/class: 'empty-icon', style:/.test(app) && !/emptyIcon\('(?:receipt|chart|search)'\), ' /.test(screen));

  okTrue('the budget meters are real ARIA meters with a readable value text and a hidden decorative tick',
    /class: 'dash-budget-track', role: 'meter',/.test(screen)
    && /'aria-valuemin': '0', 'aria-valuemax': String\(budget\),/.test(screen)
    && /'aria-valuenow': String\(Math\.min\(budget, roundMoney\(expenseSum\)\)\),/.test(screen)
    && /'aria-label': 'Monthly budget used',/.test(screen)
    && /'aria-valuetext': `\$\{fmt\(expenseSum\)\} spent of \$\{fmt\(budget\)\} budget \(\$\{spentPct\}%\)\. \$\{elapsedPctNow\}% of the month has passed\.`/.test(screen)
    && /class: 'budget-meter budget-details-meter', role: 'meter',/.test(app)
    && /'aria-label': 'Monthly budget spent',/.test(app)
    && /'aria-valuenow': String\(Math\.min\(budget, roundMoney\(spent\)\)\),/.test(app)
    && /class: 'budget-meter-tick', style: `left:\$\{elapsedPct\}%`, 'aria-hidden': 'true'/.test(app)
    && !/class: 'budget-meter budget-details-meter', role: 'img'/.test(app)
    && !/class: 'dash-budget-track', role: 'img'/.test(screen));

  // ── UI check pass: no coloured left bars, no nested modals, badges for exceptions, whole-row taps ──
  const tesco = readFileSync(new URL('../tesco.js', import.meta.url), 'utf8');
  const bank = readFileSync(new URL('../bank-import.js', import.meta.url), 'utf8');
  const insightsFile = readFileSync(new URL('../insights.js', import.meta.url), 'utf8');
  const add = readFileSync(new URL('../screen-add.js', import.meta.url), 'utf8');
  okTrue('history rows carry no coloured left bar',
    !/history-(row|head-row)(\.[a-z-]+)?[^{,]*\{[^}]*border-left/.test(css)
    && !/income-row\s*\{[^}]*border-left/.test(css));
  okTrue('badges are kept for exceptions only',
    !/dash-goal-badge/.test(css) && !/dash-goal-badge/.test(screen)
    && !/class: 'pill', title: 'Total entries logged'/.test(screen)
    && /facts\.join\(', '\)/.test(screen)
    && !/padding:2px 7px;border-radius:var\(--radius\);border:1px solid var\(--line\)[^\n]*'Total'/.test(app));
  okTrue('one skeleton style serves both deferred screens',
    /function loadingSkeleton\(title, \{ heading = 'h1' \} = \{\}\)/.test(app)
    && /function tescoLoadingCard\(\) \{[\s\S]{0,200}?return loadingSkeleton\('Tesco Pay', \{ heading: 'h2' \}\);/.test(app)
    && /function insightsLoadingCard\(\) \{\s*return loadingSkeleton\('Insights'\);/.test(app)
    && !/Opening (Insights|Tesco Pay)/.test(app)
    && /\.dash-skeleton \{/.test(css));
  okTrue('no modal opens a second modal on top of itself', (() => {
    const shift = tesco.slice(tesco.indexOf('function openShiftEditor'), tesco.indexOf('// ================= pay weeks'));
    const manager = app.slice(app.indexOf('function openRecurringManager()'), app.indexOf('// ---------- modal: new recurring ----------'));
    return !/swalConfirm/.test(shift) && /let deleteArmed = false/.test(shift)
      && /deleteBtn\.textContent = 'Confirm delete'/.test(shift)
      && !/swalConfirm/.test(bank) && !/Import this statement\?/.test(bank)
      && /function confirmImport\(result\)/.test(bank)
      && !/openNewRecurring\([^)]*,/.test(app) && !/openNewRecurring/.test(manager)
      && /modal\.replaceChildren\(form\.node\)/.test(manager);
  })());
  okTrue('whole rows are the tap target',
    /class: 'balance-editor-row', style: rowStyle, role: 'button', tabindex: '0',/.test(app)
    && /onClick: \(ev\) => \{ if \(mode \|\| ev\.target\.closest\('button, a, input, select, label'\)\) return; opener = \{ button: null \}; mode = 'balance'; draw\(\); \}/.test(app)
    && /\$\('a', \{ href: '#balances', class: 'balance-editor-row', style: rowStyle \}\)/.test(app)
    && /class: 'tesco-shiftrow', role: 'button', tabindex: '0',/.test(tesco)
    && /onClick: \(ev\) => \{ if \(ev\.target\.closest\('button, a, input, select, label'\)\) return; openShiftEditor\(s\.id\); \}/.test(tesco)
    && /\.tesco-shiftrow \{[^}]*cursor: pointer;/.test(css));
  okTrue('both whole-row buttons are operable by keyboard with a visible focus ring',
    /onKeydown: \(ev\) => \{\s*if \(ev\.target !== ev\.currentTarget\) return;\s*if \(ev\.key === 'Enter' \|\| ev\.key === ' '\) \{ ev\.preventDefault\(\); if \(mode\) return; opener = \{ button: null \}; mode = 'balance'; draw\(\); \}/.test(app)
    && /'aria-label': `Edit balance for \$\{label\}`/.test(app)
    && /onKeydown: \(ev\) => \{\s*if \(ev\.target !== ev\.currentTarget\) return;\s*if \(ev\.key === 'Enter' \|\| ev\.key === ' '\) \{ ev\.preventDefault\(\); openShiftEditor\(s\.id\); \}/.test(tesco)
    && /'aria-label': `Open shift \$\{prettyDate\(s\.date\)\} \$\{times\}\$\{s\.manager \? ', manager pay' : ''\}`/.test(tesco)
    && /\.balance-editor-row\[role="button"\]:focus-visible,\s*\.tesco-shiftrow:focus-visible \{[^}]*outline: 2px solid var\(--accent\);[^}]*outline-offset: -2px;/.test(css));
  okTrue('saving or cancelling a balance editor returns keyboard focus to its row control',
    /let pendingBalanceFocus = null;/.test(app)
    && /'data-balance-method': methodId,/.test(app)
    && /const focusOpener = \(\) => \{[\s\S]{0,420}?\(target \|\| row\)\.focus\(\{ preventScroll: true \}\);/.test(app)
    && /opener = \{ button: `Edit \$\{label\} balance` \}; mode = 'balance'; draw\(\);/.test(app)
    && /const closeEditor = \(\) => \{\s*mode = null;\s*draw\(\);\s*queueMicrotask\(\(\) => \{ if \(row\.isConnected\) focusOpener\(\); \}\);/.test(app)
    && /if \(!delta\) \{ toast\(`\$\{cardName\} is already \$\{fmt\(target\)\}\.`\); closeEditor\(\); return; \}/.test(app)
    && /pendingBalanceFocus = \{ methodId, control: opener\?\.button \|\| null \};[\s\S]{0,160}?render\(\);/.test(app)
    && /const pendingFocusTarget = pendingBalanceFocus;/.test(app)
    && /if \(!routeChanged\) restoreFocusedField\(focusedField\);\s*\/\/ A saved balance editor[\s\S]{0,700}?\(targetControl \|\| targetRow\)\?\.focus\(\{ preventScroll: true \}\);/.test(app)
    && /onClick: closeEditor \}, 'Cancel'\)/.test(app)
    && !/queueMicrotask\(\(\) => \{ if \(row\.isConnected\) row\.focus\(\{ preventScroll: true \}\); \}\);/.test(app));
  okTrue('the check pass deleted filler copy and the empty destructive card',
    !/You’re starting fresh/.test(add)
    && !/Where it goes\./.test(insightsFile) && /\$\('h1', \{ class: 'page-title' \}, 'Insights'\)/.test(insightsFile)
    && /if \(!nShifts && !nSlips\) return null;/.test(tesco)
    && /const clearCard = buildClearCard\(\);\s*if \(clearCard\) screen\.appendChild\(clearCard\);/.test(tesco)
    && /\.upcoming-row > div:first-child \{ flex: 1 1 100% !important;/.test(css));
}

// ============================================================
// 8. Backlog pass: desktop nav, recurring rows, Upcoming account pill, All pill, week header
// ============================================================
{
  const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
  const screen = readFileSync(new URL('../screen-dashboard.js', import.meta.url), 'utf8');
  const history = readFileSync(new URL('../screen-history.js', import.meta.url), 'utf8');
  const tesco = readFileSync(new URL('../tesco.js', import.meta.url), 'utf8');

  ok('the header nav is hidden from 1024px up while the sidebar remains',
    /@media \(min-width: 1024px\) \{\s*\.app-header \.nav \{ display: none; \}/.test(css), true);
  ok('the phone keeps its own header nav rule unchanged',
    /@media \(max-width: 639px\) \{[\s\S]*?\.app-header \.nav \{ display: none; \}/.test(css), true);
  okTrue('a recurring row opens its editor when tapped or keyed',
    /'aria-label': `Edit recurring \$\{r\.details\}`/.test(screen)
    && /onClick: \(ev\) => \{ if \(ev\.target\.closest\('button, a, input, select, label'\)\) return; openNewRecurring\(r\); \}/.test(screen)
    && /if \(ev\.key === 'Enter' \|\| ev\.key === ' '\) \{ ev\.preventDefault\(\); openNewRecurring\(r\); \}/.test(screen));
  okTrue('the Upcoming account pill names the account, not the raw id',
    /class: 'pill'[^}]*\}, methodShort\(item\.rec\.method\)\)/.test(screen)
    && !/\}, item\.rec\.method\)/.test(screen));
  okTrue('both All pills reset the list, including a calendar day and a search',
    /if \(next\.resetList\) \{[\s\S]*?params\.delete\('day'\);/.test(history)
    && (history.match(/update\(\{ resetList: true \}\)/g) || []).length >= 2);
  okTrue('the Tesco week header draws the week-number field instead of the object',
    /\$\('span', null, `Pay date \$\{prettyDateLong\(payDateOf\(w\.weekStart\)\)\}, week `\), weekNo\)/.test(tesco)
    && !/week \$\{weekNo\}/.test(tesco));
}

// ============================================================
// 9. All time with future entries, and balance history as of today
// ============================================================
{
  const insightsFile = readFileSync(new URL('../insights.js', import.meta.url), 'utf8');
  const appFile = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
  ok('All time starts at the earliest entry and ends at today for a past ledger',
    allTimeRange([{ date: '2026-10-01' }, { date: '2026-12-20' }], '2026-12-26'), { from: '2026-10-01', to: '2026-12-26' });
  ok('All time covers a ledger whose entries are all future dated',
    allTimeRange([{ date: '2027-01-05' }, { date: '2027-02-01' }], '2026-12-26'), { from: '2027-01-05', to: '2027-02-01' });
  ok('All time spans past and future entries together',
    allTimeRange([{ date: '2026-10-01' }, { date: '2027-02-01' }], '2026-12-26'), { from: '2026-10-01', to: '2027-02-01' });
  ok('All time with no usable dates stays on today',
    allTimeRange([{ date: 'not-a-date' }], '2026-12-26'), { from: '2026-12-26', to: '2026-12-26' });
  okTrue('the All time pill uses the whole-ledger range helper, not a today-seeded minimum',
    /import \{ allTimeRange \} from '\.\/dashboard-data\.js'/.test(insightsFile)
    && /label: 'All time', \.\.\.allTimeRange\(state\.entries, today\(\)\)/.test(insightsFile)
    && !/label: 'All time', from: state\.entries\.reduce/.test(insightsFile));
  const start = appFile.indexOf('function accountBalanceHistory() {');
  const end = start < 0 ? -1 : appFile.indexOf('\n}\n', start);
  const historySrc = start < 0 || end < 0 ? '' : appFile.slice(start, end + 2);
  okTrue('account balance history ignores future-dated entries and future months',
    historySrc.includes("state.entries.filter(e => e.date <= todayKey)")
    && !historySrc.includes('monthEnd'));
  okTrue('the current month reads as of today, not month-end, and says so on the chart',
    /const asOf = isCurrent \? todayKey :/.test(historySrc)
    && /current: isCurrent,/.test(historySrc)
    && /This month is shown as of today\./.test(insightsFile)
    && /point\.current \? ' \(as of today\)' : ''/.test(insightsFile));
}

const total = pass + fails.length;
if (fails.length) {
  console.error(`test-dashboard: ${fails.length} FAILED, ${pass} passed\n`);
  for (const failure of fails) console.error(`  ✗ ${failure}`);
  process.exit(1);
}
console.log(`test-dashboard: OK - ${total} assertions (cash flow buckets, pace ring, and the redesigned screen wiring)`);
