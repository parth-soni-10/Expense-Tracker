/* ============================================================
   screen-dashboard.js - the #dashboard screen: the hero, the net
   worth strip, the budget and pulse cards, the month grid and the
   Tesco/recurring/voucher cards.

   Split out of app.js's god screens without changing what it draws.
   It reaches back into app.js for the shell's helpers through the
   export block app.js keeps for it; `state` is a live binding.
   ============================================================ */

import {
  $, GIFT_CARD_IDS, MAX_ENTRY_AMOUNT, tescoRatesFor, WEEKDAY_FORMATTER, accountStatus, alertDismissed,
  attachSwipeDismiss, autoFillAll, cashWidget, catBarGradient, categoryLabel, cents,
  closeOddDashboardRows, computeBalance, computeGiftCardBalance,
  computeMilestones, dashboardPulse, daysUntil, emptyState,
  entriesForMonth, fillThursday, fmt, friendlyDate, funIncomeBanner, getSyncSettings,
  holidayBalance, iconSpan, isBudgetIncomeEntry, isBudgetSpendingEntry, isNarrow,
  isoLocal, localDateKey, methodById, methodIsHidden, methodLabel, methodShort, monthKey,
  monthLabel, monthNumbersCard, monthSummary, offsetDateKey, openAppMenu, openBudgetDetails, openEdit, openNewRecurring,
  openRecurringManager, openSettings, openSplitEditor, openVoucherEditor, paidRecurring, paintFigure, withViewTransition,
  parseAmount, payRecurringOn, persist, recurringMenuButton, recurringSuggestionCard,
  refreshTescoPay, render, renderAccountBalanceRows, renderBalanceEditorRow, resync, roundMoney, setAlertDismissed,
  skipRecurring, state, tescoReceivedByDate, tescoThursdayIncome, thursdaysInMonth, toast,
  today, upcomingOccurrences, voucherAmount, voucherLimit, voucherWidget,
} from './app.js';
import { CASH_FLOW_PERIODS, DEFAULT_CASH_FLOW_PERIOD, cashFlowAverages, cashFlowBuckets, cashFlowChange, cashFlowPreviousBuckets, cashFlowScrubIndex, cashFlowTotals, dashPillTabsVisible, hasCashFlow, paceState, segmentStep } from './dashboard-data.js';
import { CENTS_MARK_SVG } from './icons.js';
import { CARD_PADDING, ROW_10, ROW_10_GROW, ROW_10_FIXED, ROW_10_BETWEEN, alertCardStyle } from './ui-styles.js';

let cfRo, rApi;
export function relDash(){if(cfRo)cfRo.disconnect();if(rApi)rApi.destroy();cfRo=rApi=null;}
if (typeof matchMedia === 'function') matchMedia('(min-width: 1024px)').addEventListener('change', () => render());

// ── Fenris dashboard helpers ────────────────────────────────────────────────
// Layout and look rebuild Sheikh Shihab's "Fenris" AI finance dashboard concept
// (Dribbble shot 28000044, 22 Dec 2026) with cents' own real data. Component
// ideas come from uispace.dev (MIT, Zernonia) - pill tabs, sparkline, skeleton,
// the data table, the segmented control, the chart tooltip, the empty state
// and the budget meter - rebuilt here in plain HTML/CSS/SVG: the uispace web
// registry items import @uispace/core, @ui-sdk/web and animejs and need a
// bundler, so no uispace file is copied into this static folder.

/** Catmull-Rom → cubic Bézier smooth path through points `{x, y}`. */
function smoothPath(pts, top = 0, bottom = Infinity) {
  if (!pts.length) return '';
  const fmt1 = (n) => n.toFixed(1);
  if (pts.length === 1) return `M${fmt1(pts[0].x)} ${fmt1(pts[0].y)}`;
  const clampY = (n) => Math.max(top, Math.min(bottom, n));
  let d = `M${fmt1(pts[0].x)} ${fmt1(pts[0].y)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(pts.length - 1, i + 2)];
    const c1x = p1.x + (p2.x - p0.x) / 6, c1y = clampY(p1.y + (p2.y - p0.y) / 6);
    const c2x = p2.x - (p3.x - p1.x) / 6, c2y = clampY(p2.y - (p3.y - p1.y) / 6);
    d += ` C${fmt1(c1x)} ${fmt1(c1y)} ${fmt1(c2x)} ${fmt1(c2y)} ${fmt1(p2.x)} ${fmt1(p2.y)}`;
  }
  return d;
}

/** Dotted balance sparkline (uispace sparkline idea): real balance points only. */
function dotSparkline(pts, { label = 'Balance trend', width = 190, height = 52 } = {}) {
  const vals = pts.map((p) => p.balance);
  const n = vals.length;
  if (n < 2) return null;
  const min = Math.min(...vals), max = Math.max(...vals);
  const span = max - min || 1;
  const pad = 7;
  const xy = vals.map((v, i) => ({
    x: pad + (i / (n - 1)) * (width - pad * 2),
    y: pad + (1 - (v - min) / span) * (height - pad * 2),
  }));
  const line = xy.map((p, i) => `${i ? 'L' : 'M'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
  return $('svg', {
    class: 'dash-hero-spark', viewBox: `0 0 ${width} ${height}`, role: 'img',
    'aria-label': `${label}: from ${fmt(vals[0])} on ${friendlyDate(pts[0].date)} to ${fmt(vals[n - 1])} on ${friendlyDate(pts[n - 1].date)}.`,
  },
    $('path', { d: line, fill: 'none', stroke: 'currentColor', 'stroke-width': '1.6', 'stroke-dasharray': '0.5 5', 'stroke-linecap': 'round' }),
    ...xy.map((p, i) => $('circle', {
      cx: p.x.toFixed(1), cy: p.y.toFixed(1), r: i === n - 1 ? '3.2' : '1.7',
      fill: 'currentColor', opacity: i === n - 1 ? '1' : (0.60 + 0.20 * (i / (n - 1))).toFixed(2),
    })),
  );
}

/**
 * Small SVG bar chart for the income card: real income per bucket (newest last)
 * with a quiet comparison line at the average per bucket. One accent colour:
 * the current bar is the accent, earlier bars are the hairline, the line is ink.
 */
function miniBars(values, cls) {
  const vals = (Array.isArray(values) ? values : []).map((v) => Math.max(0, Number(v) || 0));
  const n = vals.length || 1;
  const W = 118, H = 44, pad = 2, gap = 3;
  const max = Math.max(...vals, 0) || 1;
  const avg = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
  const bw = Math.max(3, (W - pad * 2 - gap * (n - 1)) / n);
  const y = (v) => H - pad - (v / max) * (H - pad * 2);
  const avgY = y(avg);
  const svg = $('svg', {
    class: `dash-mini-bars ${cls}`, viewBox: `0 0 ${W} ${H}`, role: 'img',
    'aria-label': `Income per month, last ${vals.length}: ${vals.map((v, i) => fmt(v)).join(', ')}. Average ${fmt(avg)} per month.`,
  },
    vals.map((v, i) => $('rect', {
      class: 'dash-mini-bar' + (i === n - 1 ? ' is-now' : ''),
      x: (pad + i * (bw + gap)).toFixed(1), y: Math.min(H - pad - 2, y(v)).toFixed(1),
      width: bw.toFixed(1), height: Math.max(2, H - pad - y(v)).toFixed(1), rx: '2',
    })),
    avg > 0 ? $('line', { class: 'dash-mini-avg', x1: pad, x2: W - pad, y1: avgY.toFixed(1), y2: avgY.toFixed(1) }) : null,
  );
  return svg;
}

/** Cumulative budget spending for each day of the current month, up to today. */
function monthCumulative(entries, now) {
  const y = now.getFullYear(), m = now.getMonth();
  const days = now.getDate();
  const tot = new Array(days).fill(0);
  for (const e of entries) {
    if (!isBudgetSpendingEntry(e)) continue;
    const d = new Date(e.date + 'T00:00:00');
    if (d.getFullYear() === y && d.getMonth() === m) {
      const day = d.getDate();
      if (day >= 1 && day <= days) tot[day - 1] += e.amount;
    }
  }
  let run = 0;
  return tot.map((v) => (run += v));
}

/** Rising area line for the expense card: real cumulative spend this month. */
function expenseArea(vals, width = 118, height = 44) {
  if (!vals.length || vals[vals.length - 1] <= 0) return null;
  const max = Math.max(...vals) || 1;
  const pad = 4;
  const pts = vals.map((v, i) => ({
    x: pad + (vals.length === 1 ? (width - pad * 2) / 2 : (i / (vals.length - 1)) * (width - pad * 2)),
    y: height - pad - (v / max) * (height - pad * 2),
  }));
  const line = smoothPath(pts, pad, height - pad);
  const area = `${line} L${pts[pts.length - 1].x.toFixed(1)} ${height} L${pts[0].x.toFixed(1)} ${height} Z`;
  return $('svg', { class: 'dash-expense-area', viewBox: `0 0 ${width} ${height}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' },
    $('path', { d: area, fill: 'var(--dash-warm-fade)' }),
    $('path', { d: line, fill: 'none', stroke: 'var(--dash-warm)', 'stroke-width': '2', 'vector-effect': 'non-scaling-stroke', 'stroke-linecap': 'round' }),
  );
}


// A jump to a dashboard section from another page lands on the dashboard and
// then scrolls to the card. The dashboard build reads this once it has drawn.
let pendingSideJump = null;

export function dashboardSidebar({ budget = 0, spent = 0, route = 'dashboard' } = {}) {
  if (window.innerWidth < 1024) return null;
  const entryCount = state.entries.length;
  const recurringCount = (Array.isArray(state.settings.recurring) ? state.settings.recurring : []).length;
  const item = (icon, label, el, { count = null, active = false } = {}) => {
    el.classList.add('dash-side-link', 'dash-side-item');
    if (active) el.classList.add('is-active');
    el.dataset.label = label.toLowerCase();
    el.append(
      iconSpan(icon, 'dash-side-icon'),
      $('span', { class: 'dash-side-label' }, label),
      ...(count != null ? [$('span', { class: 'dash-side-count' }, String(count))] : []),
    );
    return el;
  };
  const jump = (icon, label, id, opts) => item(icon, label, $('button', { type: 'button', onClick: () => {
    const target = document.getElementById(id);
    if (target) {
      const reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
      target.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
      return;
    }
    // On any other page the section is not on screen: open the dashboard and
    // let that build scroll to the card.
    pendingSideJump = id;
    if (currentHash() === '#dashboard') render();
    else location.hash = '#dashboard';
  } }), opts);
  const currentHash = () => (location.hash || '#dashboard');
  const link = (icon, label, href, opts = {}) => item(icon, label, $('a', {
    href, 'aria-current': opts.active ? 'page' : null,
  }), opts);
  const group = (title, ...items) => $('div', { class: 'dash-side-group' },
    title ? $('span', { class: 'dash-side-heading' }, title) : null, ...items);

  const toggle = $('button', {
    type: 'button', class: 'dash-side-toggle', title: 'Collapse sidebar',
    'aria-label': 'Collapse sidebar', 'aria-expanded': 'true',
    onClick: () => {
      const layout = toggle.closest('.dash-layout');
      if (!layout) return;
      const collapsed = layout.classList.toggle('is-collapsed');
      toggle.setAttribute('aria-expanded', String(!collapsed));
      toggle.setAttribute('aria-label', collapsed ? 'Expand sidebar' : 'Collapse sidebar');
      toggle.title = collapsed ? 'Expand sidebar' : 'Collapse sidebar';
    },
  }, iconSpan('chevron-left', 'sm'));

  const search = $('input', {
    type: 'search', class: 'dash-side-search-input', placeholder: 'Search or jump to\u2026',
    'aria-label': 'Search sidebar', autocomplete: 'off',
  });
  const searchWrap = $('div', { class: 'dash-side-search' }, iconSpan('search', 'sm'), search);

  const groups = [
    group('',
      link('home', 'Overview', '#dashboard', { active: route === 'dashboard' }),
      jump('activity', 'Cash flow', 'dash-cashflow'),
      jump('target', 'Monthly pace', 'dash-pace'),
      jump('list', 'Recent', 'dash-recent')),
    group('Money',
      link('plus', 'New entry', '#add', { active: route === 'add' }),
      link('clock', 'History', '#history', { count: entryCount > 0 ? entryCount : null, active: route === 'history' }),
      link('wallet', 'Balances', '#balances', { active: route === 'balances' })),
    group('Plan',
      jump('refresh', 'Recurring', 'dash-recurring', { count: recurringCount > 0 ? recurringCount : null }),
      jump('landmark', 'Accounts', 'dash-accounts')),
    group('Work',
      link('briefcase', 'Tesco Pay', '#tesco', { active: route === 'tesco' }),
      link('chart', 'Insights', '#insights', { active: route === 'insights' })),
    group('Settings',
      item('gear', 'Settings', $('button', { type: 'button', onClick: () => openSettings() })),
      // The header's menu button is hidden on desktop where the sidebar is up,
      // so the same menu (privacy, sync, data, feedback) opens from here.
      item('list', 'Menu', $('button', { type: 'button', 'aria-haspopup': 'dialog', 'aria-label': 'Open menu', onClick: () => openAppMenu() }))),
  ];
  const nav = $('nav', { class: 'dash-side-nav', 'aria-label': 'App sections' }, ...groups);

  const filter = (raw) => {
    const q = raw.trim().toLowerCase();
    for (const g of groups) {
      let shown = 0;
      for (const el of g.querySelectorAll('.dash-side-item')) {
        const match = !q || (el.dataset.label || '').includes(q);
        el.hidden = !match;
        if (match) shown += 1;
      }
      g.hidden = shown === 0;
    }
  };
  search.addEventListener('input', () => filter(search.value));
  search.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { search.value = ''; filter(''); }
    else if (e.key === 'Enter') {
      const first = nav.querySelector('.dash-side-item:not([hidden])');
      if (first) { e.preventDefault(); first.click(); }
    }
  });

  const pct = budget > 0 ? Math.min(100, Math.round((spent / budget) * 100)) : 0;
  const summaryCard = budget > 0 && entryCount > 0
    ? $('div', { class: 'dash-side-card' },
        $('div', { class: 'dash-side-card-top' },
          $('span', { class: 'dash-side-card-label' }, 'This month'),
          $('span', { class: 'dash-side-card-pct' }, `${pct}%`),
        ),
        $('div', { class: 'dash-side-card-figure' }, fmt(spent), $('span', { class: 'dash-side-card-of' }, ` of ${fmt(budget)}`)),
        $('div', { class: 'dash-side-bar', 'aria-hidden': 'true' },
          $('span', { class: 'dash-side-bar-fill' + (pct >= 100 ? ' is-over' : ''), style: `width:${pct}%` }),
        ),
      )
    : null;

  return $('aside', { class: 'dash-sidebar', 'aria-label': 'Dashboard sidebar' },
    $('div', { class: 'dash-side-inner' },
      $('div', { class: 'dash-side-brand' },
        $('a', { href: '#dashboard', class: 'dash-side-logo', 'aria-label': 'cents. Dashboard' },
          $('span', { class: 'dash-side-mark', 'aria-hidden': 'true', innerHTML: CENTS_MARK_SVG }),
          $('span', { class: 'dash-side-wordmark' }, 'cents.'),
        ),
        toggle,
      ),
      searchWrap,
      nav,
      $('div', { class: 'dash-side-foot' },
        summaryCard,
        $('div', { class: 'dash-side-profile' },
          $('span', { class: 'dash-side-avatar', 'aria-hidden': 'true' }, 'PS'),
          $('span', { class: 'dash-side-profile-text' },
            $('span', { class: 'dash-side-profile-name' }, 'Parth Soni'),
            $('span', { class: 'dash-side-profile-role' }, 'Personal ledger'),
          ),
        ),
      ),
    ),
  );
}

function buildCashFlowCard() {
  const periodParams = new URLSearchParams((location.hash.split('?')[1]) || '');
  const requestedPeriod = periodParams.get('period');
  // Daily view by default, but a ledger with nothing in the last 30 days opens
  // on the 6-month view instead of an empty card; an explicit URL period wins.
  let period = CASH_FLOW_PERIODS.some((p) => p.id === requestedPeriod) ? requestedPeriod : DEFAULT_CASH_FLOW_PERIOD;
  if (!CASH_FLOW_PERIODS.some((p) => p.id === requestedPeriod)
    && !hasCashFlow(cashFlowBuckets(state.entries, period, today(), { isIncome: isBudgetIncomeEntry, isSpending: isBudgetSpendingEntry }))) {
    period = '6m';
  }
  let series = 'income';
  let scrubSel = null;
  let animateNext = true;
  const reduceMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  // Segmented control (uispace segmented-control idea): one radio group, a
  // sliding thumb behind the chosen period, roving tab stop, arrow keys walk
  // the options. Rebuilt plainly; no uispace code is copied.
  const periodGroup = $('div', { class: 'dash-segmented', role: 'radiogroup', 'aria-label': 'Cash flow period' });
  const segThumb = $('span', { class: 'dash-segmented-thumb', 'aria-hidden': 'true' });
  const buttons = CASH_FLOW_PERIODS.map((p) => $('button', {
    type: 'button', class: 'dash-segmented-item', role: 'radio',
    'data-cashflow-period': p.id, title: p.title,
    'aria-checked': p.id === period ? 'true' : 'false',
    tabindex: p.id === period ? '0' : '-1',
    onClick: () => selectPeriod(p.id, false),
  }, p.label));
  periodGroup.append(segThumb, ...buttons);
  const segIndex = () => Math.max(0, CASH_FLOW_PERIODS.findIndex((p) => p.id === period));
  function placeThumb() {
    const active = buttons.find((b) => b.dataset.cashflowPeriod === period);
    if (!active || !active.offsetWidth) return;
    segThumb.style.width = `${active.offsetWidth}px`;
    segThumb.style.transform = `translateX(${active.offsetLeft}px)`;
    requestAnimationFrame(() => periodGroup.classList.add('is-settled'));
  }
  function syncSegment() {
    for (const b of buttons) {
      const on = b.dataset.cashflowPeriod === period;
      b.setAttribute('aria-checked', on ? 'true' : 'false');
      b.tabIndex = on ? 0 : -1;
    }
    placeThumb();
  }
  function selectPeriod(next, moveFocus) {
    if (next !== period) {
      period = next;
      syncSegment();
      withViewTransition(() => paint());
      const params = new URLSearchParams((location.hash.split('?')[1]) || '');
      if (next === DEFAULT_CASH_FLOW_PERIOD) params.delete('period');
      else params.set('period', next);
      const qs = params.toString();
      try { history.replaceState(null, '', location.pathname + (qs ? `#dashboard?${qs}` : '#dashboard')); } catch {}
    }
    if (moveFocus) {
      const b = buttons.find((x) => x.dataset.cashflowPeriod === next);
      if (b) b.focus({ preventScroll: true });
    }
  }
  periodGroup.addEventListener('keydown', (ev) => {
    if (ev.altKey || ev.ctrlKey || ev.metaKey) return;
    const next = segmentStep(ev.key, segIndex(), CASH_FLOW_PERIODS.length);
    if (next < 0) return;
    ev.preventDefault();
    selectPeriod(CASH_FLOW_PERIODS[next].id, true);
  });
  if (cfRo) cfRo.disconnect();
  if (typeof ResizeObserver === 'function') {
    cfRo = new ResizeObserver(placeThumb);
    cfRo.observe(periodGroup);
  }

  const chartHost = $('div', { class: 'dash-cf-chart' });
  // Chart tooltip (uispace tooltip idea): one real-value popup per bucket,
  // shown on hover, focus or the day scrubber. The SVG keeps its
  // screen-reader table; the popup is a pointer/keyboard aid and stays out of
  // the accessibility tree.
  const cfTip = $('div', { class: 'cf-tip', role: 'tooltip', 'aria-hidden': 'true' });
  const scrubHost = $('div', { class: 'cf-scrub-host' });
  const summaryEl = $('div', { class: 'muted dash-cf-summary', style: 'font-size:var(--text-xs);margin-top:var(--space-3);line-height:1.5;' });
  // Small toggle chips switch which series the chart plots: Income or
  // Spending. One accent colour, so the chart never needs a second hue.
  const seriesButtons = [
    { id: 'income', label: 'Income' },
    { id: 'spending', label: 'Spending' },
  ].map((s) => $('button', {
    type: 'button', class: `dash-cf-legend-item cf-chip is-${s.id}`, 'data-cashflow-series': s.id,
    'aria-pressed': s.id === series ? 'true' : 'false',
    onClick: () => selectSeries(s.id),
  }, $('span', { class: 'dash-cf-dot is-' + s.id }), s.label));
  const seriesRow = $('div', { class: 'dash-cf-legend cf-series', role: 'group', 'aria-label': 'Cash flow series' }, ...seriesButtons);
  function syncSeries() {
    for (const b of seriesButtons) {
      const on = b.dataset.cashflowSeries === series;
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      b.classList.toggle('is-active', on);
    }
  }
  function selectSeries(next) {
    if (next === series) return;
    series = next;
    syncSeries();
    paint();
  }
  // Dashed average legend, repainted with the selected period and series.
  const avgLabelEl = $('span', { class: 'dash-cf-avg-label' });
  const avgSeriesName = $('span', { class: 'cf-avg-series' });
  const avgValue = $('span', { class: 'dash-cf-avg-val' });
  const avgLegend = $('div', { class: 'dash-cf-avg' },
    avgLabelEl,
    $('span', { class: 'dash-cf-avg-item' }, $('span', { class: 'dash-cf-dash' }), avgSeriesName, ' ', avgValue),
  );

  function paint() {
    const opts = { isIncome: isBudgetIncomeEntry, isSpending: isBudgetSpendingEntry };
    const buckets = cashFlowBuckets(state.entries, period, today(), opts);
    const previous = cashFlowPreviousBuckets(state.entries, period, today(), opts);
    const totals = cashFlowTotals(buckets);
    const hasData = hasCashFlow(buckets);
    const avg = cashFlowAverages(buckets);
    const unit = CASH_FLOW_PERIODS.find((p) => p.id === period)?.unit || 'month';
    const activeLabel = series === 'income' ? 'Income' : 'Spending';
    const rangeText = (b) => b.start === b.end ? friendlyDate(b.start) : `${friendlyDate(b.start)} – ${friendlyDate(b.end)}`;
    summaryEl.textContent = hasData ? `Income ${fmt(totals.income)}, spending ${fmt(totals.spending)}` : '';
    avgLabelEl.textContent = `Dashed = average per ${unit}`;
    avgSeriesName.textContent = activeLabel;
    avgValue.textContent = fmt(avg[series]);
    avgLegend.hidden = !hasData;
    if (!hasData) {
      scrubHost.replaceChildren();
      chartHost.replaceChildren(emptyState({
        icon: 'chart', compact: true,
        title: 'No income or spending',
        blurb: 'Nothing logged in this period. Pick another period or add an entry.',
      }));
      return;
    }
    // This period against the previous one, on one scale. The line is drawn in
    // the single accent colour; the previous period is a muted dashed line.
    const curVals = buckets.map((b) => Number(b[series]) || 0);
    const prevVals = buckets.map((b, i) => Number((previous[i] || {})[series]) || 0);
    const max = Math.max(...curVals, ...prevVals, avg[series] || 0, 0) || 1;
    const shouldDraw = animateNext && !reduceMotion();
    animateNext = false;
    // Phone widths get a narrow viewBox so the SVG's axis text stays readable
    // (a 720-wide viewBox scaled into a 322px column drew ~5px labels).
    const narrowChart = isNarrow();
    const sym = fmt(0).replace(/[\d.,\s]/g, '') || '\u20ac';
    const compact = (v) => (v >= 1000 ? `${sym}${(v / 1000).toFixed(1).replace(/\.0$/, '')}k` : fmt(v).replace(/\.00$/, ''));
    const W = narrowChart ? 340 : 720, H = narrowChart ? 214 : 230;
    const padL = narrowChart ? 56 : 62, padR = narrowChart ? 12 : 14, padT = 16, padB = narrowChart ? 28 : 30;
    const plotW = W - padL - padR, plotH = H - padT - padB;
    const xAt = (i) => padL + (buckets.length === 1 ? plotW / 2 : (i / (buckets.length - 1)) * plotW);
    const yAt = (v) => padT + plotH * (1 - v / max);
    const curPts = curVals.map((v, i) => ({ x: xAt(i), y: yAt(v), v, label: buckets[i].label }));
    const prevPts = prevVals.map((v, i) => ({ x: xAt(i), y: yAt(v), v, label: buckets[i].label }));
    const grid = [];
    for (let g = 0; g <= 3; g++) {
      const v = (max * (3 - g)) / 3;
      const y = yAt(v);
      grid.push(
        $('line', { class: 'cf-grid', x1: padL, y1: y, x2: W - padR, y2: y }),
        $('text', { class: 'cf-axis', x: padL - 8, y: y + 4, 'text-anchor': 'end' }, compact(v)),
      );
    }
    const avgLine = (value, cls) => value > 0
      ? $('line', { class: `cf-avg-line ${cls}`, x1: padL, x2: W - padR, y1: yAt(value), y2: yAt(value) })
      : null;
    // 30 days and 12 months would crowd the axis: label a subset, and only add
    // the last bucket when it has room from the previous label.
    const every = buckets.length > 20 ? 10 : buckets.length > 8 ? 3 : 1;
    const lastIdx = buckets.length - 1;
    const lastHasRoom = lastIdx % every === 0 || (lastIdx % every) * (plotW / Math.max(1, lastIdx)) >= 44;
    const xLabels = buckets.map((b, i) => (i % every === 0 || (i === lastIdx && lastHasRoom && i % every !== 0))
      ? $('text', { class: 'cf-axis cf-x-label', x: xAt(i), y: H - 8, 'text-anchor': 'middle' }, b.label)
      : null);
    const cursor = $('line', { class: 'cf-cursor', x1: padL, x2: padL, y1: padT - 2, y2: padT + plotH, visibility: 'hidden' });

    const hideTip = () => {
      cfTip.classList.remove('is-visible');
      cfTip.setAttribute('aria-hidden', 'true');
      cursor.setAttribute('visibility', 'hidden');
      for (const h of chartHost.querySelectorAll('.cf-hit.is-active')) h.classList.remove('is-active');
    };
    const showTip = (idx, hit) => {
      const b = buckets[idx];
      if (!b) return;
      const p = previous[idx] || {};
      const change = cashFlowChange(b[series], p[series]);
      cfTip.replaceChildren(
        $('span', { class: 'cf-tip-label' }, b.label),
        $('span', { class: 'cf-tip-date' }, rangeText(b)),
        $('span', { class: 'cf-tip-row is-income' },
          $('span', { class: 'cf-tip-key' }, 'Income'),
          $('span', { class: 'cf-tip-val' }, fmt(b.income))),
        $('span', { class: 'cf-tip-row is-spending' },
          $('span', { class: 'cf-tip-key' }, 'Spending'),
          $('span', { class: 'cf-tip-val' }, fmt(b.spending))),
        $('span', { class: 'cf-tip-row is-prev' },
          $('span', { class: 'cf-tip-key' }, `${activeLabel} previous`),
          $('span', { class: 'cf-tip-val' }, fmt(change.previous))),
      );
      cfTip.style.left = `clamp(85px, ${((xAt(idx) / W) * 100).toFixed(2)}%, calc(100% - 85px))`;
      cfTip.classList.add('is-visible');
      cfTip.setAttribute('aria-hidden', 'false');
      cursor.setAttribute('x1', xAt(idx).toFixed(1));
      cursor.setAttribute('x2', xAt(idx).toFixed(1));
      cursor.setAttribute('visibility', 'visible');
      for (const h of chartHost.querySelectorAll('.cf-hit.is-active')) h.classList.remove('is-active');
      if (hit) hit.classList.add('is-active');
    };
    // One focusable hit column per bucket, over the plot, carries both real
    // figures for that period. A roving tab stop keeps the chart to one Tab
    // stop; arrow keys walk the columns, Escape closes. Pointer hover is read
    // from the SVG's x position so a 30-day chart never picks the wrong day.
    const markHitTab = (idx) => {
      for (const [k, h] of [...chartHost.querySelectorAll('.cf-hit')].entries()) {
        h.setAttribute('tabindex', k === idx ? '0' : '-1');
      }
    };
    const hits = buckets.map((b, i) => {
      const centre = xAt(i);
      const half = buckets.length > 1 ? plotW / (buckets.length - 1) / 2 : plotW / 2;
      const x0 = Math.max(0, centre - half);
      const x1 = Math.min(W, centre + half);
      const hitW = Math.min(W, Math.max(1, x1 - x0, 60));
      const hx0 = Math.max(0, Math.min(W - hitW, centre - hitW / 2));
      const hit = $('g', {
        class: 'cf-hit', tabindex: i === 0 ? '0' : '-1', role: 'img',
        'aria-label': `${b.label} (${b.start === b.end ? b.start : `${b.start} to ${b.end}`}): income ${fmt(b.income)}, spending ${fmt(b.spending)}`,
      }, $('rect', { x: hx0.toFixed(1), y: (padT - 6).toFixed(1), width: hitW.toFixed(1), height: (plotH + 12).toFixed(1), rx: '8' }));
      hit.addEventListener('pointerenter', () => showTip(i, hit));
      hit.addEventListener('pointerleave', () => { if (document.activeElement !== hit) hideTip(); });
      hit.addEventListener('focus', () => { markHitTab(i); showTip(i, hit); });
      hit.addEventListener('blur', () => hideTip());
      hit.addEventListener('click', () => { if (typeof hit.focus === 'function') hit.focus({ preventScroll: true }); showTip(i, hit); });
      hit.addEventListener('keydown', (ev) => {
        if (ev.key === 'Escape') { hideTip(); ev.stopPropagation(); return; }
        const dir = ev.key === 'ArrowRight' ? 1 : ev.key === 'ArrowLeft' ? -1 : 0;
        if (!dir) return;
        ev.preventDefault();
        const nextHit = chartHost.querySelectorAll('.cf-hit')[(i + dir + buckets.length) % buckets.length];
        if (nextHit) nextHit.focus({ preventScroll: true });
      });
      return hit;
    });

    const currentPath = smoothPath(curPts, padT, padT + plotH);
    const prevPath = smoothPath(prevPts, padT, padT + plotH);
    const svg = $('svg', {
      class: 'cf-curves', viewBox: `0 0 ${W} ${H}`, role: 'img',
      'aria-label': `Cash flow by ${unit} from ${buckets[0].label} to ${buckets[buckets.length - 1].label}. ${activeLabel} this period ${fmt(curVals.reduce((a, b) => a + b, 0))}, previous period ${fmt(prevVals.reduce((a, b) => a + b, 0))}. Income ${fmt(totals.income)}, spending ${fmt(totals.spending)}.`,
    },
      ...grid,
      avgLine(avg[series], 'is-' + series),
      $('path', { class: 'cf-line is-' + series + (shouldDraw ? ' is-draw' : ''), d: currentPath, pathLength: '1' }),
      $('path', { class: 'cf-prev-line', d: prevPath }),
      ...curPts.map((p, i) => (p.v > 0 || i === curPts.length - 1) ? $('g', { class: `cf-point is-${series}` },
        $('circle', { cx: p.x.toFixed(1), cy: p.y.toFixed(1), r: '3.6' })) : null),
      ...xLabels,
      cursor,
      ...hits,
    );
    // Pointer hover reads the nearest day from the x position (so the 30-day
    // view never resolves to a neighbouring hit column); touch/click too.
    const pick = (clientX) => {
      const r = svg.getBoundingClientRect();
      if (!r.width) return -1;
      const x = ((clientX - r.left) / r.width) * W;
      let best = 0, bestD = Infinity;
      for (let i = 0; i < buckets.length; i++) {
        const d = Math.abs(xAt(i) - x);
        if (d < bestD) { bestD = d; best = i; }
      }
      return best;
    };
    svg.addEventListener('pointermove', (ev) => { const i = pick(ev.clientX); if (i >= 0) showTip(i, hits[i]); });
    svg.addEventListener('pointerleave', () => { if (!chartHost.contains(document.activeElement)) hideTip(); });
    svg.addEventListener('click', (ev) => { const i = pick(ev.clientX); if (i >= 0) showTip(i, hits[i]); });
    const table = $('table', { class: 'sr-only' },
      $('caption', null, `Cash flow by ${unit}`),
      $('tr', null, $('th', null, 'Period'), $('th', null, 'Income'), $('th', null, 'Spending')),
      ...buckets.map((b) => $('tr', null, $('th', null, b.label), $('td', null, fmt(b.income)), $('td', null, fmt(b.spending)))),
    );
    chartHost.replaceChildren(svg, table, cfTip);

    // Day scrubber: native range input so keyboard arrows, Home/End and touch
    // all work, plus a readout with the real date and amounts for that point.
    scrubSel = cashFlowScrubIndex(scrubSel == null ? buckets.length - 1 : scrubSel, buckets.length);
    const readout = $('div', { class: 'cf-scrub-readout', 'aria-live': 'polite' });
    const describe = (idx) => {
      const b = buckets[idx], p = previous[idx] || {};
      const change = cashFlowChange(b[series], p[series]);
      const pct = change.pct == null ? '' : ` (${change.pct >= 0 ? '+' : ''}${change.pct}%)`;
      return `${rangeText(b)}: ${activeLabel} ${fmt(change.current)} vs ${fmt(change.previous)} previous, ${change.delta >= 0 ? '+' : '−'}${fmt(Math.abs(change.delta))}${pct}`;
    };
    const range = $('input', {
      type: 'range', class: 'cf-scrub', min: '0', max: String(buckets.length - 1), step: '1',
      value: String(scrubSel), 'aria-label': `Scrub through the ${unit}s`,
      'aria-valuetext': describe(scrubSel),
      onInput: (ev) => {
        const idx = cashFlowScrubIndex(ev.target.value, buckets.length);
        if (idx < 0) return;
        scrubSel = idx;
        ev.target.setAttribute('aria-valuetext', describe(idx));
        readout.textContent = describe(idx);
        showTip(idx, hits[idx]);
      },
      onBlur: () => { if (!chartHost.contains(document.activeElement)) hideTip(); },
    });
    readout.textContent = describe(scrubSel);
    scrubHost.replaceChildren($('label', { class: 'cf-scrub-label', for: 'cf-scrub' }, unit === 'day' ? 'Day' : unit === 'week' ? 'Week' : 'Month', range, readout));
    range.id = 'cf-scrub';
  }
  syncSeries();
  syncSegment();
  paint();
  return $('div', { class: 'card dash-cashflow', id: 'dash-cashflow' },
    $('div', { class: 'dash-card-head' },
      $('div', { class: 'card-title' }, 'Cash flow'),
      periodGroup,
    ),
    seriesRow,
    avgLegend,
    chartHost,
    scrubHost,
    summaryEl,
  );
}

export function screenDashboard() {
  const now = new Date();
  const key = monthKey(localDateKey(now));
  const monthEntries = entriesForMonth(key);
  const isEmptyLedger = state.entries.length === 0;
  const budget = +state.settings.monthlyBudget || 0;
  const { balance: runningBalance, points } = computeBalance();
  let budgetSaveTimer = null;
  const commitBudget = raw => {
    const value = parseAmount(raw);
    if (!Number.isFinite(value) || value < 0) return false;
    clearTimeout(budgetSaveTimer);
    budgetSaveTimer = setTimeout(() => {
      // In cents, not floats: a sum of cent amounts is not exact in binary, and
      // this equality is what decides whether a budget edit is a change at all.
      if (cents(value) === cents(state.settings.monthlyBudget)) return;
      state.settings.monthlyBudget = value;
      persist();
      toast(value > 0 ? 'Budget updated.' : 'Budget cleared.');
      render();
    }, 250);
    return true;
  };

  const expensesOnly = monthEntries.filter(isBudgetSpendingEntry);
  const incomeOnly = monthEntries.filter(isBudgetIncomeEntry);
  const catTotals = {};
  for (const e of expensesOnly) {
    catTotals[e.category] = (catTotals[e.category] || 0) + e.amount;
  }
  const cats = Object.entries(catTotals).sort((a, b) => b[1] - a[1]);
  const expenseSum = expensesOnly.reduce((s, e) => s + e.amount, 0);
  const incomeSum = incomeOnly.reduce((s, e) => s + e.amount, 0);
  const pct = budget ? Math.min(100, (expenseSum / budget) * 100) : 0;
  // Top-overspend nudge: when a single category dominates the month's spend,
  // surface it as a constraint rather than just a bar on the chart.
  const topShare = expenseSum > 0 && cats.length ? Math.round((cats[0][1] / expenseSum) * 100) : 0;

  // Recent 5 - stable order: date desc, then id desc as tiebreaker
  const recent = [...state.entries]
    .filter(entry => entry.type !== 'note')
    .sort((a, b) => b.date.localeCompare(a.date) || (a.id < b.id ? 1 : -1))
    .slice(0, 5);

  const screen = $('section', { class: 'page-section dashboard-section', 'aria-label': 'Dashboard' });
  const layout = $('div', { class: 'dash-layout' }, dashboardSidebar({ budget, spent: expenseSum, route: 'dashboard' }), $('div', { class: 'dash-main' }));
  const main = layout.lastElementChild;
  const notices = [];
  screen.appendChild(layout);

  // Net worth sparkline card (if enough data) - points already computed above.
  // A point is the balance at an ENTRY's date, so the last one equals today's
  // total only when the last account entry IS today. The figure is today's
  // total, and the trend gets a final point at today so the line lands on the
  // number it labels and the up/down colour judges the real direction.
  let netWorthCard = null;
  let sparkPoints = null;
  if (points.length >= 2) {
    const trend = points.at(-1).date < today()
      ? [...points, { date: today(), balance: runningBalance }]
      : points;
    // Rolling one month: only points within the last 30 days, not all time.
    const oneMonthAgo = offsetDateKey(today(), -30);
    const last30 = trend.filter(p => p.date >= oneMonthAgo).slice(-30);
    sparkPoints = last30;
    const vals = last30.map(p => p.balance);
    const isUp = vals[vals.length - 1] >= vals[0];
    const lastVal = runningBalance;
    const sparkHost = $('div', { class: 'net-worth-chart' });
    const netWorthEl = $('div', { class: 'display-num', style: `font-size:${isNarrow() ? '16px' : '18px'};color:${lastVal >= 0 ? 'var(--positive)' : 'var(--negative)'};` });
    paintFigure(netWorthEl, 'dashboard-net-worth', lastVal);
    // Read as one card header: the figure it labels on the left, the trend
    // beside it. The sparkline's own width is capped because its viewBox is 300
    // wide  stretched into a full-width shell the default `meet` scaling kept
    // the 300px line centred in a 1,200px box, and that letterboxing is the dead
    // space this card used to be. Below 640px the same flex box stacks, so the
    // trend sits under the figure at the card's own width (a phone's width is
    // the viewBox's, so nothing is letterboxed there at all).
    netWorthCard = $('div', { class: 'card net-worth-strip', style: `padding:${isNarrow() ? '18px 20px' : '22px 24px'};margin-bottom:var(--space-6);` },
      $('div', { class: 'net-worth-head' },
        $('div', { class: 'card-title-sm' }, 'Net worth'),
        netWorthEl,
      ),
      sparkHost,
    );
    /* The trend is the design system's analytics-chart, not a second sparkline
       drawn by hand: one series, a tooltip per point, and the same line the other
       sites use. It colours by direction  the one thing this card's trend was
       already saying with its stroke  and the kit measures the host itself, so
       the card being built before it is mounted is not a problem. */
    if (window.AnalyticsChart) {
      AnalyticsChart.render(sparkHost, last30.map(p => ({
        label: friendlyDate(p.date),
        value: p.balance,
      })), {
        label: 'net worth',
        format: fmt,
      });
      sparkHost.style.setProperty('--ac-accent', isUp ? 'var(--positive)' : 'var(--negative)');
      sparkHost.style.setProperty('--ac-area', isUp ? 'color-mix(in srgb, var(--positive) 12%, transparent)' : 'color-mix(in srgb, var(--negative) 12%, transparent)');
    }
  }

  // Resync button - only shown when sync is configured
  const syncS = getSyncSettings();
  const resyncBtn = (syncS.enabled && syncS.endpoint && syncS.password)
    ? $('button', { type: 'button', class: 'btn btn-ghost', style: 'font-size:var(--text-sm);gap:6px;', onClick: event => resync(event.currentTarget) },
        iconSpan('refresh'),
        'Resync',
      )
    : null;

  // Top bar: month, the Fenris pill tab bar (jump links within the dashboard),
  // the budget field, New entry and the balance/cash/voucher context chips.
  const heroTotalEl = $('span', { class: 'serif' });
  paintFigure(heroTotalEl, 'dashboard-month-total', expenseSum);
  const heroBalanceEl = $('span', { class: 'display-num dash-hero-balance' + (runningBalance < 0 ? ' is-negative' : '') });
  paintFigure(heroBalanceEl, 'dashboard-balance', runningBalance);
  const pillTargets = [
    ['Overview', 'dash-overview'],
    ['Cash flow', 'dash-cashflow'],
    ['Goals', 'dash-pace'],
    ['Recent', 'dash-recent'],
    ['Balances', 'dash-accounts'],
  ];
  // From the desktop breakpoint up the sidebar carries the same section jumps
  // (Overview, Cash flow, Monthly pace, Recent, Accounts), so the pill row is
  // not rendered there. Below 1024px it stays the phone/tablet section control.
  const pillTabs = dashPillTabsVisible(window.innerWidth)
    ? $('nav', { class: 'dash-pill-tabs', 'aria-label': 'Dashboard sections' },
      ...pillTargets.map(([label, id], i) => $('button', {
        type: 'button', class: 'dash-pill-tab' + (i === 0 ? ' is-active' : ''), 'aria-current': i === 0 ? 'true' : null,
        onClick: (ev) => {
          for (const b of ev.currentTarget.parentElement.querySelectorAll('.dash-pill-tab')) {
            b.classList.remove('is-active');
            b.removeAttribute('aria-current');
          }
          ev.currentTarget.classList.add('is-active');
          ev.currentTarget.setAttribute('aria-current', 'true');
          const reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
          if (id === 'dash-overview') window.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' });
          else {
            const target = document.getElementById(id);
            if (target) target.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
          }
        },
      }, label)),
    )
    : null;
  const topbar = $('div', { class: 'dash-topbar' },
    $('div', { class: 'dash-topbar-head' },
      $('h2', { class: 'dash-title' }, 'Overview'),
    ),
    pillTabs,
    $('div', { class: 'dash-topbar-actions' },
      $('label', { class: 'eyebrow', for: 'budget-input', style: 'margin:0;' }, 'Budget'),
      $('input', { id: 'budget-input', type: 'text', inputmode: 'decimal', 'data-number-input': '', value: String(budget || ''), placeholder: '-', 'aria-label': 'Monthly budget in euros', autocomplete: 'off', style: `width:${isNarrow() ? '72px' : '92px'};border:1px solid var(--line);border-radius:var(--radius);background:transparent;color:inherit;font-family:inherit;padding:7px 10px;font-size:var(--text-sm);text-align:right;transition:border-color .15s;`, onFocus: (e) => e.target.style.borderColor = 'var(--accent)', onBlur: (e) => {
        e.target.style.borderColor = 'var(--line)';
        if (!commitBudget(e.target.value)) { e.target.value = String(budget || ''); toast('Enter a non-negative number.'); }
      }, onKeydown: (e) => { if (e.key === 'Enter') e.target.blur(); } }),
      $('a', { href: '#add', class: 'btn btn-primary' },
        $('span', { class: 'btn-new-icon', style: 'margin-right:6px;', innerHTML: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><line class="icon-plus-h" x1="5" y1="12" x2="19" y2="12"/><line class="icon-plus-v" x1="12" y1="5" x2="12" y2="19"/></svg>' }),
        'New entry',
      ),
      resyncBtn,
    ),
    $('div', { class: 'dash-context' },
      $('div', { class: 'dash-context-item' },
        $('span', { class: 'dash-context-label' }, 'Balance'),
        $('span', { class: `hero-balance ${runningBalance >= 0 ? 'is-positive' : 'is-negative'}` }, fmt(runningBalance)),
      ),
      cashWidget(),
      voucherWidget(),
    ),
  );

  // Row 1: the Fenris balance hero (one big real figure and a real balance
  // sparkline), then the Income and Expense cards
  // with their real month figures, mini bars, budget meter and spend line.
  const heroCard = $('div', { class: 'card dash-hero-card', id: 'dash-overview' },
    $('div', { class: 'dash-hero-top' },
      $('span', { class: 'dash-hero-label' },
        $('span', { class: 'dash-hero-mark', 'aria-hidden': 'true', innerHTML: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.5" y="5.5" width="19" height="13" rx="3"/><path d="M2.5 10h19"/></svg>' }),
        'My balance'),
      $('span', { class: 'dash-hero-chip' }, monthLabel(key)),
    ),
    $('div', { class: 'dash-hero-figure' }, heroBalanceEl),
    $('div', { class: 'dash-hero-sub' }, runningBalance < 0 ? 'Overdrawn across your accounts' : 'Across your accounts, today'),
    sparkPoints ? dotSparkline(sparkPoints, { label: 'Balance trend, last 30 days' }) : null,
  );

  const cashBuckets = cashFlowBuckets(state.entries, '6m', today(), {
    isIncome: isBudgetIncomeEntry, isSpending: isBudgetSpendingEntry,
  });
  const moneyInOut = incomeSum + expenseSum;
  const incomeShare = moneyInOut > 0 ? Math.round((incomeSum / moneyInOut) * 100) : null;
  const incomeCard = $('div', { class: 'card dash-summary-card dash-income-card' },
    $('div', { class: 'dash-mini-head' },
      $('span', { class: 'dash-card-icon is-income', 'aria-hidden': 'true', innerHTML: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5"/><path d="m5 12 7 7 7-7"/></svg>' }),
      $('span', { class: 'dash-mini-title' }, 'Income'),
      $('span', { class: 'dash-mini-period' }, monthLabel(key)),
    ),
    $('div', { class: 'dash-mini-figure' }, $('span', { class: 'countup', 'data-countup-key': 'dash-income' }, fmt(incomeSum))),
    $('div', { class: 'dash-mini-row' },
      $('span', { class: 'dash-mini-pct' }, incomeShare === null ? '\u2014' : `${incomeShare}%`),
      $('span', { class: 'muted dash-mini-pct-label' }, 'of money in & out'),
      miniBars(cashBuckets.map(b => b.income), 'is-income'),
    ),
    $('div', { class: 'muted dash-summary-note' }, incomeOnly.length ? `${incomeOnly.length} income entr${incomeOnly.length === 1 ? 'y' : 'ies'} this month` : 'No income logged this month'),
  );

  const spentPct = budget > 0 ? Math.round((expenseSum / budget) * 100) : null;
  const overMonthBudget = budget > 0 && expenseSum > budget;
  const budgetBarPct = budget > 0 ? Math.min(100, (expenseSum / budget) * 100) : 0;
  const monthDaysNow = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const elapsedPctNow = Math.min(100, Math.round((now.getDate() / monthDaysNow) * 100));
  const expenseCard = $('div', { class: 'card dash-summary-card dash-expense-card' },
    $('div', { class: 'dash-mini-head' },
      $('span', { class: 'dash-card-icon is-expense', 'aria-hidden': 'true', innerHTML: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14"/><path d="m19 12-7-7-7 7"/></svg>' }),
      $('span', { class: 'dash-mini-title' }, 'Expense'),
      $('span', { class: 'dash-mini-period' }, monthLabel(key)),
    ),
    $('div', { class: 'dash-mini-figure' },
      heroTotalEl,
      budget ? $('span', { class: 'dash-summary-budget' }, `/ ${fmt(budget)}`) : null,
    ),
    $('div', { class: 'dash-mini-row' },
      $('span', { class: 'dash-mini-pct' }, spentPct === null ? '\u2014' : `${spentPct}%`),
      $('span', { class: 'muted dash-mini-pct-label' }, budget ? 'of budget used' : 'no budget set'),
      expenseArea(monthCumulative(state.entries, now)),
    ),
    budget > 0
      ? $('div', { class: 'dash-budget-meter' },
          $('div', {
            class: 'dash-budget-track', role: 'meter',
            'aria-valuemin': '0', 'aria-valuemax': String(budget),
            'aria-valuenow': String(Math.min(budget, roundMoney(expenseSum))),
            'aria-label': 'Monthly budget used',
            'aria-valuetext': `${fmt(expenseSum)} spent of ${fmt(budget)} budget (${spentPct}%). ${elapsedPctNow}% of the month has passed.`,
          },
            $('span', { class: 'dash-budget-fill' + (overMonthBudget ? ' is-over' : ''), style: `width:${budgetBarPct}%` }),
            $('span', { class: 'dash-budget-marker', style: `left:${budgetBarPct}%` }),
          ),
          $('div', { class: 'dash-budget-foot' },
            $('span', { class: 'dash-budget-state' + (overMonthBudget ? ' is-over' : '') },
              iconSpan(overMonthBudget ? 'alert' : 'check-circle', 'sm'),
              overMonthBudget ? `Over by ${fmt(expenseSum - budget)}` : 'Within budget'),
            $('span', { class: 'muted' }, `Budget ${fmt(budget)}`),
          ),
        )
      : $('div', { class: 'dash-budget-foot' }, $('span', { class: 'muted' }, 'Set a monthly budget above to track this.')),
  );

  // Three cards across the top row: the balance hero, Income and Expense.
  const summaryGrid = $('div', { class: 'dash-summary-grid' }, heroCard, incomeCard, expenseCard);
  const cashFlowCard = buildCashFlowCard();

  // Gift-card low-balance notice - when a Tesco/Lidl card's current balance
  // drops below €5 it shows here on the home screen with a tap-through to the
  // Balances screen to top it up. Swipe it away on touch like a phone
  // notification; it re-arms once the card is topped back up.
  // Only a card that has actually been used can be "running low": a brand-new
  // account legitimately sits at €0.00, and alerting on every untouched card
  // would greet a fresh install with two warnings about money it never had.
  const giftCardUsed = (id) => state.entries.some(e => e.method === id);
  const lowGiftCards = ['TG', 'LG']
    .map(id => ({ id, label: methodShort(id), balance: computeGiftCardBalance(state.entries, id).balance }))
    .filter(card => giftCardUsed(card.id) && !methodIsHidden(card.id));
  for (const card of lowGiftCards) {
    if (card.balance >= 5) setAlertDismissed(`gift-low:${card.id}`, false);
  }
  const lowGiftVisible = lowGiftCards.filter(card => card.balance < 5 && !alertDismissed(`gift-low:${card.id}`));
  if (lowGiftVisible.length) {
    const giftCard = $('div', { class: 'card', role: 'alert', style: alertCardStyle(isNarrow(), 'negative') },
      iconSpan('alert', 'md'),
      $('div', { style: 'flex:1;min-width:0;' },
        $('div', { style: 'font-weight:600;font-size:var(--text-sm);' },
          lowGiftVisible.some(c => c.balance > 0) || !lowGiftVisible.some(c => c.balance <= 0)
            ? 'Gift card running low'
            : 'Gift card over its balance'),
        $('div', { class: 'dash-notice-detail' },
          lowGiftVisible.map(card => card.balance > 0
            ? `${card.label} has ${fmt(card.balance)} left`
            : `${card.label} is ${fmt(Math.abs(card.balance))} over its balance`).join('. '),
        ),
      ),
      // One tap per card lands straight in that card's pre-focused load
      // editor on Balances - the whole top-up flow is two taps from home.
      ...lowGiftVisible.map(card =>
        $('a', { href: `#balances?load=${card.id}`, class: 'btn btn-ghost', style: 'padding:6px 14px;font-size:var(--text-xs);flex-shrink:0;' }, `Top up ${card.label}`)),
    );
    notices.push(giftCard);
    attachSwipeDismiss(giftCard, () => {
      const ids = lowGiftVisible.map(c => `gift-low:${c.id}`);
      ids.forEach(id => setAlertDismissed(id, true));
      toast('Notification dismissed', () => { ids.forEach(id => setAlertDismissed(id, false)); render(); }, 'Undo');
    });
  }

  // Upcoming recurring bills - any recurring schedule whose next date falls
  // within the next 7 days gets a row here. Dismissible like the gift-card
  // notice; dismissing snoozes it for 24 hours.
  const upcomingRecurring = (() => {
    const now = new Date();
    const todayStr = localDateKey(now);
    const limit = offsetDateKey(todayStr, 7);
    const rules = Array.isArray(state.settings.recurring) ? state.settings.recurring : [];
    const upcoming = [];
    for (const r of rules) {
      if (!r.nextDate) continue;
      if (r.nextDate >= todayStr && r.nextDate <= limit) upcoming.push(r);
    }
    upcoming.sort((a, b) => a.nextDate.localeCompare(b.nextDate));
    return upcoming;
  })();
  if (upcomingRecurring.length && !alertDismissed('upcoming-recurring')) {
    const recurringCard = $('div', { class: 'card', role: 'alert', style: alertCardStyle(isNarrow(), 'negative') },
      iconSpan('alert', 'md'),
      $('div', { style: 'flex:1;min-width:0;' },
        $('div', { style: 'font-weight:600;font-size:var(--text-sm);' }, 'Recurring bills due soon'),
        $('div', { style: 'font-size:var(--text-xs);line-height:1.5;margin-top:2px;' },
          upcomingRecurring.map(r => `${
            friendlyDate(r.nextDate)}, ${methodShort(r.method)}, ${fmt(r.amount)}`
          ).join('; ')
        ),
      ),
      $('button', { type: 'button', class: 'btn btn-ghost', style: 'padding:6px 14px;font-size:var(--text-xs);flex-shrink:0;', onClick: () => openRecurringManager() }, 'Manage recurring'),
      $('button', { type: 'button', class: 'btn btn-ghost', style: 'padding:6px 14px;font-size:var(--text-xs);flex-shrink:0;', onClick: () => {
        setAlertDismissed('upcoming-recurring', true);
        toast('Snoozed for 24 hours', () => { setAlertDismissed('upcoming-recurring', false); render(); }, 'Undo');
      } }, 'Snooze 24h'),
    );
    notices.push(recurringCard);
    attachSwipeDismiss(recurringCard, () => {
      setAlertDismissed('upcoming-recurring', true);
      toast('Notification dismissed', () => { setAlertDismissed('upcoming-recurring', false); render(); }, 'Undo');
    });
  }

  // Tesco paper vouchers notice - when the amount sits above the threshold it
  // stays visible on the home screen (plus the one-time toast when it crossed
  // in the editor). Purely informational: vouchers never touch the balance.
  // Swipeable like the gift-card notice; re-arms once the tally drops.
  const voucherTally = voucherAmount();
  if (voucherTally <= voucherLimit()) setAlertDismissed('voucher-notice', false);
  if (voucherTally > voucherLimit() && !alertDismissed('voucher-notice')) {
    const voucherCard = $('div', { class: 'card', role: 'alert', style: alertCardStyle(isNarrow(), 'accent', 40) },
      iconSpan('alert', 'md'),
      $('div', { style: 'flex:1;min-width:0;' },
        $('div', { style: 'font-weight:600;font-size:var(--text-sm);' }, 'Tesco paper vouchers piling up'),
        $('div', { class: 'dash-notice-detail' }, `You have ${fmt(voucherTally)} of vouchers - that's above the ${fmt(voucherLimit())} limit.`),
      ),
      $('button', { type: 'button', class: 'btn btn-ghost', style: 'padding:6px 14px;font-size:var(--text-xs);flex-shrink:0;', onClick: () => openVoucherEditor() }, 'Edit vouchers'),
    );
    notices.push(voucherCard);
    attachSwipeDismiss(voucherCard, () => {
      setAlertDismissed('voucher-notice', true);
      toast('Notification dismissed', () => { setAlertDismissed('voucher-notice', false); render(); }, 'Undo');
    });
  }

  // Fun income - the reminder for the pot, shown from the 1st until it is moved.
  if (!methodIsHidden('RS')) {
    const funBanner = funIncomeBanner();
    if (funBanner) notices.push(funBanner);
  }

  // Milestones are plain facts, not badges: only exceptions earn a badge.
  const ms = computeMilestones();
  const facts = [];
  if (ms.entryCount > 0) facts.push(`${ms.entryCount} entr${ms.entryCount === 1 ? 'y' : 'ies'} logged`);
  if (ms.monthsUnderBudget >= 1) facts.push(`${ms.monthsUnderBudget} month${ms.monthsUnderBudget === 1 ? '' : 's'} under budget`);
  const chipsRow = facts.length ? $('div', { class: 'muted', style: 'font-size:var(--text-xs);' }, facts.join(', ')) : null;

  // Pulse - the single "how am I doing?" glance: headline number, key figures,
  // and a tap-through to Insights for the full picture.
  const pulseCard = dashboardPulse(key, expenseSum, runningBalance);

  // A pattern the ledger has already proven, offered once. It sits directly
  // under the pulse because it is the one thing on this screen that changes
  // the NEXT month rather than describing this one.
  const patternCard = recurringSuggestionCard();

  // The budget card's figures moved into the Monthly pace card below; its
  // details modal opens from that card's Budget details button.

  // Tesco Pay - the pay-month snapshot from the #tesco tab, one tap away.
  // Only rendered once there are shifts, so it never clutters the dashboard
  // for anyone who isn't on a Tesco rota.
  const tescoShifts = (state.tesco && state.tesco.shifts) || [];
  let tescoCard = null;
  if (tescoShifts.length) {
    const tescoRates = tescoRatesFor(state.settings);
    // Both figures are nets (see monthSummary): what the month's hours should pay
    // after tax, and what the bank has paid in so far. The words match the tab's
    // own stat card, because they are the same three figures.
    const tescoMonth = monthSummary(tescoShifts, (state.tesco && state.tesco.payslips) || [], tescoRates, now.getFullYear(), now.getMonth(), isoLocal(now));
    // The holiday balance the tab's card computes, from the same engine and the
    // same stored tables  so the dashboard cannot disagree with the screen it
    // links to about a figure the user reads off a payslip. Only once a balance
    // is set up: an unconfigured document has nothing to show, not a 0.00h that
    // would read as "no holiday earned".
    const tescoHoliday = holidayBalance(tescoShifts, state.settings.tescoHoliday, tescoRates, isoLocal(now));
    // The card is a link and a control, so it is a div holding both: a button
    // inside an anchor is invalid HTML and its click would navigate instead of
    // running. The whole left side is still one tap to the tab.
    tescoCard = $('div', { class: 'card', style: 'display:flex;align-items:center;gap:var(--space-3);margin-bottom:var(--space-6);' },
      $('a', { href: '#tesco', style: 'display:flex;align-items:center;gap:var(--space-3);flex:1;min-width:0;text-decoration:none;color:inherit;' },
        iconSpan('briefcase', 'md'),
        $('div', { style: 'flex:1;min-width:0;' },
          $('div', { class: 'card-title-sm' }, 'Tesco Pay this month'),
          $('div', { class: 'muted', style: 'font-size:var(--text-xs);margin-top:var(--space-1);' },
            `${tescoMonth.hours}h this month, ${fmt(tescoMonth.anticipated)} anticipated (est. net), ${fmt(tescoMonth.received)} received`,
            tescoHoliday.configured ? `, ${Number(tescoHoliday.outstanding).toFixed(2)}h holiday` : ''),
        ),
      ),
      // Refresh re-derives this line from the tab's own tables and runs the
      // ledger recording, so a week that was recorded over there is money in
      // Balances without waiting for another Tesco edit.
      $('button', {
        type: 'button', class: 'btn btn-ghost',
        style: 'font-size:var(--text-xs);padding:var(--space-1) 10px;gap:5px;flex-shrink:0;',
        'aria-label': 'Refresh Tesco Pay',
        title: 'Recompute this card from Tesco Pay, and write any recorded pay to Balances',
        onClick: refreshTescoPay,
      }, iconSpan('refresh', 'sm'), 'Refresh'),
    );
  }

  // Recurring transactions - always show card so "+ New" is accessible
  const allRecurring = state.settings.recurring || [];
  const recurring = allRecurring.filter(r => r.nextDate <= key + '-31');
  const dueSoonCount = allRecurring.filter(r => {
    const d = daysUntil(r.nextDate);
    return d >= 0 && d <= 7;
  }).length;
  // Compact "due this week" strip: everything due within 7 days (including
  // overdue) as one-tap mark-paid chips, each undoable.
  const dueThisWeek = allRecurring.filter(r => daysUntil(r.nextDate) <= 7);
  const recCard = $('div', { class: 'card', id: 'dash-recurring', style: CARD_PADDING },
    $('div', { class: 'row between', style: 'margin-bottom:18px;' },
      $('div', { style: ROW_10 },
        $('span', { class: 'card-title' }, `Recurring (${allRecurring.length})`),
        dueSoonCount > 0 ? $('span', { class: 'pill', style: 'border-color:var(--accent);color:var(--accent);font-size:var(--text-xs);' }, `${dueSoonCount} due soon`) : null,
      ),
      $('div', { style: 'display:flex;align-items:center;gap:var(--space-3);' },
        allRecurring.length > 0 ? $('button', { type: 'button', style: 'font-size:var(--text-xs);color:var(--muted);cursor:pointer;background:none;border:none;padding:0;text-decoration:underline;text-underline-offset:2px;', onClick: () => openRecurringManager() }, 'Manage all') : null,
        // 44×24 hit area (WCAG 2.2 AA target size) without moving the visual
        // baseline: padding plus a matching negative margin keeps the text
        // where it sat while the tappable box grows around it.
        $('button', { type: 'button', class: 'btn-link', style: 'font-size:var(--text-xs);min-height:44px;display:inline-flex;align-items:center;', onClick: () => openNewRecurring() }, 'Add'),
      ),
    ),
    dueThisWeek.length > 0 ? $('div', { style: 'display:flex;flex-wrap:wrap;gap:6px;margin-bottom:14px;' },
      ...dueThisWeek.slice(0, 5).map(r => {
        const d = daysUntil(r.nextDate);
        const overdue = d < 0;
        const label = overdue ? 'overdue' : d === 0 ? 'today' : `in ${d}d`;
        return $('button', { type: 'button', class: 'pill', title: `Mark "${r.details}" as paid`, 'aria-label': `Mark ${r.details} as paid (${label})`, style: `border-color:${overdue ? 'var(--negative)' : 'var(--accent)'};color:${overdue ? 'var(--negative)' : 'var(--accent)'};font-size:var(--text-xs);cursor:pointer;background:transparent;`, onClick: () => paidRecurring(r) },
          iconSpan('check-circle', 'sm'),
          `${r.details}, ${label}`,
        );
      }),
      dueThisWeek.length > 5 ? $('span', { class: 'muted', style: 'font-size:var(--text-xs);align-self:center;' }, `+${dueThisWeek.length - 5} more`) : null,
    ) : null,
    recurring.length === 0
      ? $('div', { class: 'muted', style: 'font-size:var(--text-sm);' }, allRecurring.length ? 'No items due this month. See all in Manage all.' : 'No recurring items yet. Add your rent, subscriptions, or paydays.')
      : $('div', { style: 'display:flex;flex-direction:column;gap:var(--space-1);' },
        ...recurring.map(r => {
          const isOverdue = r.nextDate < today();
          const daysAway = daysUntil(r.nextDate);
          const isDueSoon = !isOverdue && daysAway >= 0 && daysAway <= 7;
          return $('div', { 'data-rec-id': r.id, class: 'rec-row', role: 'button', tabindex: '0', 'aria-label': `Edit recurring ${r.details}`,
            style: 'display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 0;font-size:var(--text-sm);cursor:pointer;',
            onClick: (ev) => { if (ev.target.closest('button, a, input, select, label')) return; openNewRecurring(r); },
            onKeydown: (ev) => { if (ev.target.closest('button, a, input, select, label')) return; if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); openNewRecurring(r); } } },
            $('div', { style: 'display:flex;align-items:center;gap:10px;flex:1;min-width:0;' },
              // Edit and Remove live behind one " : " per row instead of two 20px
              // glyphs that had to be hit between the name and the amount.
              recurringMenuButton(r),
              $('span', { style: `display:inline-block;width:7px;height:7px;border-radius:50%;background:${isOverdue ? 'var(--negative)' : isDueSoon ? 'var(--accent)' : 'var(--muted)'};flex-shrink:0;box-shadow:${isDueSoon ? '0 0 0 3px var(--accent-fade)' : 'none'};` }),
              $('span', { style: 'font-weight:500;white-space:normal;overflow-wrap:anywhere;' }, r.details),
              $('span', { class: 'rec-meta', style: 'display:flex;align-items:center;gap:var(--space-2);flex-wrap:wrap;min-width:0;' },
                $('span', { class: 'pill', style: 'border-color:transparent;font-size:var(--text-xs);flex-shrink:0;' }, methodShort(r.method)),
                $('span', { class: 'muted', style: 'font-size:var(--text-xs);flex-shrink:0;' }, friendlyDate(r.nextDate)),
                isDueSoon ? $('span', { class: 'pill', style: 'border-color:var(--accent);color:var(--accent);font-size:var(--text-xs);flex-shrink:0;' }, daysAway === 0 ? 'today' : `in ${daysAway}d`) : null,
              ),
            ),
            $('div', { style: ROW_10_FIXED },
              $('span', { class: 'display-num', style: `font-size:var(--text-sm);color:${r.type === 'credit' ? 'var(--positive)' : 'var(--negative)'};` }, (r.type === 'credit' ? '+' : '') + fmt(r.amount)),
              $('button', { type: 'button', class: 'btn btn-ghost', style: 'padding:var(--space-1) var(--space-3);font-size:var(--text-xs);', onClick: (ev) => {
        const rowEl = ev.target.closest('[data-rec-id]');
        if (rowEl) { rowEl.classList.add('paid-anim'); setTimeout(() => paidRecurring(r), 500); }
        else paidRecurring(r);
      } }, $('span', { class: 'btn-paid-icon', style: 'margin-right:5px;', innerHTML: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><polyline class="icon-paid-check" points="9 12 11 14 15 10"/></svg>' }), 'Paid'),
            ),
          );
        }),
      ),
  );


  // Upcoming strip - the next 30 days of scheduled recurring charges, each
  // payable one-tap without waiting for the due date.
  const upcoming = [];
  for (const r of allRecurring) for (const date of upcomingOccurrences(r)) upcoming.push({ rec: r, date });
  upcoming.sort((a, b) => a.date.localeCompare(b.date));
  let upcomingCard = null;
  if (upcoming.length) {
    upcomingCard = $('div', { class: 'card', style: CARD_PADDING },
      $('div', { class: 'row between', style: 'margin-bottom:14px;gap:10px;flex-wrap:wrap;' },
        $('span', { class: 'card-title' }, 'Upcoming'),
        $('span', { class: 'muted', style: 'font-size:var(--text-xs);' }, 'Next 30 days'),
      ),
      $('div', { style: 'display:flex;flex-direction:column;gap:var(--space-1);' },
        ...upcoming.slice(0, 6).map(item => $('div', { class: 'upcoming-row', style: ROW_10_BETWEEN },
          $('div', { style: ROW_10_GROW },
            $('span', { style: 'font-weight:500;white-space:normal;overflow-wrap:anywhere;' }, item.rec.details),
            $('span', { class: 'pill', style: 'border-color:transparent;font-size:var(--text-xs);flex-shrink:0;' }, methodShort(item.rec.method)),
            $('span', { class: 'muted', style: 'font-size:var(--text-xs);flex-shrink:0;' }, friendlyDate(item.date)),
          ),
          $('div', { style: ROW_10_FIXED },
            $('span', { class: 'display-num', style: `font-size:var(--text-sm);color:${item.rec.type === 'credit' ? 'var(--positive)' : 'var(--negative)'};` }, (item.rec.type === 'credit' ? '+' : '') + fmt(item.rec.amount)),
            $('button', { type: 'button', class: 'btn btn-ghost', style: 'padding:var(--space-1) var(--space-3);font-size:var(--text-xs);', onClick: () => skipRecurring(item.rec, item.date) }, 'Skip'),
            $('button', { type: 'button', class: 'btn btn-ghost', style: 'padding:var(--space-1) var(--space-3);font-size:var(--text-xs);', onClick: () => payRecurringOn(item.rec, item.date) }, 'Add now'),
          ),
        )),
      ),
      upcoming.length > 6 ? $('div', { class: 'muted', style: 'font-size:var(--text-xs);margin-top:10px;' }, `And ${upcoming.length - 6} more in the next 30 days.`) : null,
    );
  }

  // Monthly pace + category bars; the recent transactions list is built below.

  // Per-category budget targets: optional monthly caps per category, edited
  // inline in this card. When a target is set, the bar fills toward the target
  // (turning red when over) instead of toward the top category.
  const catTargets = state.settings.categoryBudgets || (state.settings.categoryBudgets = {});
  const overBudgetCat = cats
    .map(([cat, val]) => ({ cat, val, target: +catTargets[cat] || 0 }))
    .filter(c => c.target > 0 && c.val > c.target)
    .sort((a, b) => (b.val - b.target) - (a.val - a.target))[0];
  const catCallout = overBudgetCat
    ? $('div', { style: 'display:flex;align-items:center;gap:7px;font-size:var(--text-xs);margin-bottom:14px;color:var(--negative);' },
        iconSpan('alert', 'sm'),
        $('span', null, `${categoryLabel(overBudgetCat.cat)} is ${fmt(overBudgetCat.val - overBudgetCat.target)} over its ${fmt(overBudgetCat.target)} target.`),
      )
    : (topShare >= 50 && Object.keys(catTargets).length === 0
        ? $('div', { style: 'display:flex;align-items:center;gap:7px;font-size:var(--text-xs);margin-bottom:14px;color:var(--negative);' },
            iconSpan('alert', 'sm'),
            $('span', null, `${categoryLabel(cats[0][0])} is ${topShare}% of this month's spend.`),
          )
        : null);
  const catRow = (cat, val) => {
    const target = +catTargets[cat] || 0;
    const over = target > 0 && cents(val) > cents(target);
    const rightEl = $('div', { style: 'display:flex;align-items:center;gap:var(--space-2);' });
    const barEl = $('div', { class: 'dash-cat-fill', 'data-grow': 'bar-x', style: 'height:100%;border-radius:99px;transition:width .5s cubic-bezier(0.2,0.8,0.2,1);' });
    const paintBar = () => {
      barEl.style.width = (target > 0 ? Math.min(100, (val / target) * 100) : cats[0][1] > 0 ? (val / cats[0][1]) * 100 : 0) + '%';
      barEl.style.background = over ? 'var(--negative)' : catBarGradient(cat);
    };
    const startEdit = () => {
      const input = $('input', { type: 'text', inputmode: 'decimal', 'data-number-input': '', value: target ? String(target) : '', 'aria-label': `Monthly target for ${categoryLabel(cat)}`, autocomplete: 'off', style: 'width:62px;border:1px solid var(--accent);border-radius:var(--radius);background:transparent;color:inherit;font-family:inherit;padding:3px var(--space-2);font-size:var(--text-xs);text-align:right;' });
      const commit = raw => {
        const v = parseAmount(raw);
        if (!Number.isFinite(v) || v < 0) { toast('Enter a non-negative number.'); paintDisplay(); return; }
        if (v === 0) delete catTargets[cat]; else catTargets[cat] = Math.min(roundMoney(v), MAX_ENTRY_AMOUNT);
        persist();
        toast(v === 0 ? `Target cleared for ${categoryLabel(cat)}.` : `Target set for ${categoryLabel(cat)}.`);
        render();
      };
      input.onkeydown = e => {
        if (e.key === 'Enter') input.blur();
        else if (e.key === 'Escape') { input.onblur = null; paintDisplay(); }
      };
      input.onblur = () => commit(input.value);
      const clearBtn = target > 0
        ? $('button', { type: 'button', title: 'Clear this category\'s target', style: 'border:none;background:none;color:var(--negative);font-size:var(--text-xs);cursor:pointer;padding:0;', onMouseDown: (e) => { e.preventDefault(); input.onblur = null; delete catTargets[cat]; persist(); toast(`Target cleared for ${categoryLabel(cat)}.`); render(); } }, 'Clear')
        : null;
      // replaceChildren() turns a null argument into the text "null", so the
      // button has to be spread in rather than passed as one.
      rightEl.replaceChildren(...[input, clearBtn].filter(Boolean));
      // The kit wraps the field in its mirror; do that before focus, because
      // re-parenting a focused field blurs it  and blur here commits the
      // target, so opening the editor would save it untouched.
      if (window.NumberInput) window.NumberInput.mount(input);
      input.focus();
      input.select();
    };
    const paintDisplay = () => {
      rightEl.replaceChildren(
        $('span', { class: 'tnum' }, fmt(val)),
        target > 0
          ? $('button', { type: 'button', title: 'Edit this category\'s monthly target', 'aria-label': `Edit target for ${categoryLabel(cat)}`, style: `border:1px solid ${over ? 'var(--negative)' : 'var(--line)'};border-radius:99px;background:transparent;color:${over ? 'var(--negative)' : 'var(--muted)'};font-size:var(--text-xs);padding:2px var(--space-2);cursor:pointer;`, onClick: startEdit },
              `${Math.round((val / target) * 100)}% of ${fmt(target)}`,
            )
          : $('button', { type: 'button', title: 'Set a monthly target for this category', 'aria-label': `Set target for ${categoryLabel(cat)}`, style: 'border:1px dashed var(--line);border-radius:99px;background:transparent;color:var(--muted);font-size:var(--text-xs);padding:2px var(--space-2);cursor:pointer;', onClick: startEdit },
              '+ target',
            ),
      );
      paintBar();
    };
    paintDisplay();
    return $('div', { class: 'dash-cat-row' },
      $('div', { class: 'row between', style: 'font-size:var(--text-sm);margin-bottom:6px;' },
        $('span', { style: 'font-weight:500;' }, categoryLabel(cat)),
        rightEl,
      ),
      $('div', { class: 'dash-cat-track' }, barEl),
    );
  };

  const totalDays = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const daysLeft = Math.max(1, totalDays - now.getDate() + 1);
  const pace = paceState({ spent: expenseSum, budget, day: now.getDate(), totalDays });
  // The headline is what is LEFT this month, so the bar and ring both show
  // that share. paceState keeps its spent share for the budget details; over
  // budget means nothing is left (0%).
  const leftPct = pace.hasBudget
    ? Math.max(0, Math.min(100, (Math.max(0, pace.remaining) / budget) * 100))
    : 0;
  const leftPctRounded = Math.round(leftPct);
  const RING_R = 42;
  const RING_C = 2 * Math.PI * RING_R;
  const ringOffset = RING_C * (1 - leftPct / 100);
  const ring = $('div', { class: 'dash-pace-ring', 'data-grow-key': 'pace-ring' },
    $('svg', { viewBox: '0 0 120 120', role: 'img', 'aria-label': pace.hasBudget ? `${leftPctRounded}% of the monthly budget left` : 'No monthly budget set' },
      $('circle', { class: 'dash-ring-track', cx: '60', cy: '60', r: String(RING_R), fill: 'none' }),
      pace.hasBudget ? $('circle', {
        class: 'dash-ring-fill' + (pace.over ? ' is-over' : ''), 'data-grow': 'ring', cx: '60', cy: '60', r: String(RING_R), fill: 'none',
        transform: 'rotate(-90 60 60)', 'stroke-dasharray': `${RING_C} ${RING_C}`, 'stroke-dashoffset': String(ringOffset),
      }) : null,
    ),
    $('div', { class: 'dash-pace-ring-center' },
      $('div', { class: 'dash-pace-ring-pct display-num countup', 'data-countup-key': 'dash-pace-pct' }, pace.hasBudget ? `${leftPctRounded}%` : '—'),
      $('div', { class: 'muted' }, pace.hasBudget ? 'of budget' : 'No budget'),
    ),
  );
  const paceLead = pace.hasBudget
    ? `${pace.over ? `${fmt(-pace.remaining)} over budget` : `${fmt(pace.remaining)} left`}, `
    : 'Set a monthly budget in the field above to see your pace.';
  const paceDays = `${daysLeft} day${daysLeft === 1 ? '' : 's'} left`;
  const budgetDetailsBtn = pace.hasBudget
    ? $('button', {
      type: 'button', class: 'btn btn-ghost', style: 'padding:6px var(--space-3);font-size:var(--text-xs);',
      'aria-label': `Open ${monthLabel(key)} budget details`,
      onClick: (ev) => openBudgetDetails({ key, budget, spent: expenseSum, income: incomeSum, cats, daysLeft, totalDays, opener: ev.currentTarget }),
    }, 'Budget details')
    : null;
  const paceCard = $('div', { class: 'card dash-pace-card', id: 'dash-pace', 'data-grow-key': 'pace-chart' },
    $('div', { class: 'dash-card-head' },
      $('div', { class: 'card-title' }, 'Monthly pace'),
      budgetDetailsBtn,
    ),
    $('div', { class: 'dash-pace-body' },
      // Fenris's one black featured card, filled with the real budget pace.
      $('div', { class: 'dash-goal-feature' },
        $('div', { class: 'dash-goal-top' },
          $('span', { class: 'dash-goal-label' }, pace.hasBudget ? (pace.over ? 'Over budget' : 'Left this month') : 'Monthly budget'),
        ),
        $('div', { class: 'dash-goal-figure' }, pace.hasBudget ? fmt(Math.abs(pace.remaining)) : '\u2014'),
        $('div', { class: 'dash-goal-caption' }, pace.hasBudget
          ? (pace.over ? `over the ${fmt(budget)} budget` : `of ${fmt(budget)} monthly budget`)
          : 'Set a monthly budget in the field above to see your pace.'),
        $('div', {
          class: 'dash-goal-bar',
          role: pace.hasBudget ? 'progressbar' : 'img',
          'aria-valuemin': pace.hasBudget ? '0' : null,
          'aria-valuemax': pace.hasBudget ? '100' : null,
          'aria-valuenow': pace.hasBudget ? String(leftPctRounded) : null,
          'aria-label': pace.hasBudget ? 'Monthly budget left' : 'No monthly budget set',
        },
          $('span', { class: 'dash-goal-bar-fill' + (pace.over ? ' is-over' : ''), style: `width:${leftPct}%` }),
        ),
        $('div', { class: 'dash-goal-foot' },
          $('span', null,
            paceLead,
            pace.hasBudget ? $('span', { class: 'dash-goal-days' }, paceDays) : null,
          ),
          ring,
        ),
      ),
      $('div', { class: 'dash-pace-cats' },
        $('div', { class: 'row between', style: 'margin-bottom:14px;align-items:baseline;gap:var(--space-2);' },
          $('span', { class: 'card-title-sm' }, 'By category'),
          $('span', { class: 'muted', style: 'font-size:var(--text-xs);' }, 'This month'),
        ),
        catCallout,
        cats.length === 0
          ? emptyState({ icon: 'receipt', compact: true, title: 'Nothing logged yet', blurb: 'Categories appear here as you spend this month.' })
          : $('div', { class: 'dash-cat-list' },
              ...cats.map(([cat, val]) => catRow(cat, val)),
            ),
      ),
    ),
  );

  // Row 3, Fenris's transaction history table: the same TransactionList rows
  // (name, date, category pill, amount) with a search field that filters the
  // recent entries and a filter button that opens History's own filters.
  const recentListHost = $('div', { class: 'recent-list dash-recent-table' });
  const recentEmpty = $('div', { class: 'dash-recent-empty', hidden: true }, emptyState({
    icon: 'search', compact: true,
    title: 'No matching entries',
    blurb: 'Try another word, or open History for the full ledger.',
    actionLabel: 'Open History', actionHref: '#history',
  }));
  const recentItems = recent.map(e => ({
    id: e.id,
    splitId: e.splitId || null,
    date: friendlyDate(e.date),
    title: e.details || 'Entry',
    meta: `${categoryLabel(e.category)}, ${methodLabel(e.method)}`,
    amount: (e.type === 'credit' ? '+' : '') + fmt(e.amount),
    tone: e.type === 'credit' ? 'in' : 'out',
    detail: [
      { label: 'Category', value: categoryLabel(e.category) },
      { label: 'Method', value: methodLabel(e.method) },
      { label: 'Split', value: e.splitId ? 'One slice of a split payment' : '' },
    ],
    note: e.note || '',
    actions: [{ label: e.splitId ? 'Edit split' : 'Edit', value: 'edit' }],
  }));
  const mountRecent = (items) => {
    if (rApi) { rApi.destroy(); rApi = null; }
    if (!globalThis.TransactionList) return;
    rApi = globalThis.TransactionList.mount(recentListHost, {
      label: 'Recent entries',
      items,
      onAction: (item) => {
        if (item.splitId) {
          const grp = state.entries.filter(x => x.splitId === item.splitId);
          if (grp.length >= 2) { openSplitEditor(grp); return; }
        }
        openEdit(item.id);
      },
    });
  };
  const matchRecent = (q) => {
    const needle = q.trim().toLowerCase();
    if (!needle) return recentItems;
    return recentItems.filter(it => [it.title, it.meta, it.date, it.amount].some(s => String(s).toLowerCase().includes(needle)));
  };
  const recentSearch = $('input', {
    type: 'search', class: 'dash-recent-search-input', id: 'dash-recent-search',
    placeholder: 'Search recent entries', 'aria-label': 'Search recent entries', autocomplete: 'off',
    onInput: (ev) => {
      const list = matchRecent(ev.target.value);
      recentEmpty.hidden = list.length > 0 || recentItems.length === 0;
      recentListHost.hidden = list.length === 0;
      mountRecent(list);
    },
  });
  const recentCard = $('div', { class: 'card dash-recent-card', id: 'dash-recent', style: CARD_PADDING },
    $('div', { class: 'dash-recent-head' },
      $('div', { class: 'card-title' }, 'Recent entries'),
      $('a', { href: '#history', class: 'btn-link dash-recent-all' }, 'See all'),
    ),
    recent.length === 0
      ? emptyState({ icon: 'chart', compact: true, title: 'No entries yet', blurb: 'Your latest entries will appear here.', actionLabel: 'Add entry', actionHref: '#add' })
      : $('div', { class: 'dash-recent-toolbar' },
          $('label', { class: 'dash-recent-search', for: 'dash-recent-search' }, iconSpan('search', 'sm'), recentSearch),
          $('a', { href: '#history', class: 'dash-filter-btn', 'aria-label': 'Open History filters', title: 'Filter in History' },
            $('span', { class: 'icon', 'aria-hidden': 'true', innerHTML: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="4" y1="7" x2="20" y2="7"/><line x1="7" y1="12" x2="17" y2="12"/><line x1="10" y1="17" x2="14" y2="17"/></svg>' }),
            'Filters'),
        ),
    recent.length === 0 ? null : recentListHost,
    recentEmpty,
  );
  if (recent.length) mountRecent(recentItems);

  // All tracked balances share one inline editor: money in, money out, and a
  // correction that writes the difference as an entry dated today.
  const secondaryFor = (id) => accountStatus(id).label;
  const accountsCard = $('div', { class: 'card', id: 'dash-accounts', style: CARD_PADDING },
    $('div', { style: 'display:flex;justify-content:space-between;align-items:baseline;gap:var(--space-3);margin-bottom:18px;' },
      $('div', { class: 'card-title' }, 'Bank accounts'),
      $('a', { href: '#balances', class: 'btn-link', style: 'font-size:var(--text-xs);' }, 'Manage'),
    ),
    $('div', { style: 'display:flex;flex-direction:column;gap:2px;' },
      ...renderAccountBalanceRows({ secondaryFor }),
    ),
  );

  // Only a gift card with a history or a reconciliation earns a row here: three
  // untouched €0.00 cards were the first thing a fresh install showed. The
  // Balances screen keeps every card, editable, so nothing is unreachable.
  const activeGiftCards = GIFT_CARD_IDS.filter(id => giftCardUsed(id) && !methodIsHidden(id));
  let gcCard = null;
  if (activeGiftCards.length) {
    gcCard = $('div', { class: 'card', style: CARD_PADDING },
      $('div', { style: 'display:flex;justify-content:space-between;align-items:baseline;gap:var(--space-3);margin-bottom:18px;' },
        $('div', { class: 'card-title' }, 'Gift cards'),
        $('a', { href: '#balances', class: 'btn-link', style: 'font-size:var(--text-xs);' }, 'Manage'),
      ),
      $('div', { style: 'display:flex;flex-direction:column;gap:2px;' },     ...activeGiftCards.map(id => {
         const m = methodById(id);
         const totals = computeGiftCardBalance(state.entries, id);
         return renderBalanceEditorRow(id, {
           label: m?.label?.includes(' · ') ? m.label.split(' · ')[1] : (m?.label || id),            secondary: totals.loaded || totals.spent
              ? `recorded loads ${fmt(totals.loaded)}, spending ${fmt(totals.spent)}`
              : '',
           secondaryHint: 'Loads are what went ON the card, spending what came off it.',
           editable: false,
         });
       }),
      ),
    );
  }

  // Tesco Pay - Thursdays tracker.
  //
  // This card is titled "Tesco Pay", so only Tesco pay may fill it. It used to
  // sum EVERY income entry by date, which made a €2,400 salary on the 1st read
  // as "1/5 paid" and sent Auto-fill copying it into the remaining Thursdays.
  // The rules live in tescoThursdayIncome() so the card is one call: a line
  // this app recorded always counts; other income counts only when the Tesco
  // tab has shifts (or names Tesco) to explain why it belongs here; with
  // neither signal there is nothing to track and the card is not shown at all
  //  which is also what keeps a fresh ledger from greeting a new user with
  // "0/5 paid" and an Auto-fill button.
  const thursdays = thursdaysInMonth(now.getFullYear(), now.getMonth());
  // Build local today string the same way thursdaysInMonth does (no UTC shift)
  const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  // What Tesco Pay recorded for each pay date: the key IS the date the entry
  // carries  a week's Sunday + 11, the Thursday it lands.
  const payDateAmounts = tescoReceivedByDate();
  const payTracker = tescoThursdayIncome(thursdays, payDateAmounts);
  const incomeByDate = payTracker.byDate;
  const unpaidThursdays = thursdays.filter(d => !incomeByDate[d] && d <= todayStr);
  const paidTotal = thursdays.reduce((sum, d) => sum + (incomeByDate[d] || 0), 0);

  const payCard = $('div', { class: 'card', style: CARD_PADDING },
    $('div', { class: 'row between', style: 'margin-bottom:18px;gap:10px;flex-wrap:wrap;' },
      $('span', { class: 'card-title' }, 'Tesco Pay'),
      $('div', { style: ROW_10 },
        $('span', { class: 'muted', style: 'font-size:var(--text-xs);' }, `${thursdays.filter(d => !!incomeByDate[d]).length}/${thursdays.length} paid`),
        unpaidThursdays.length > 0 ? $('button', { type: 'button', class: 'btn btn-ghost', style: 'padding:var(--space-1) var(--space-3);font-size:var(--text-xs);', title: 'Fill each unpaid Thursday with what Tesco Pay recorded for the week that was paid on it, and with the last amount where it has nothing', onClick: () => autoFillAll(unpaidThursdays) }, `Auto-fill (${unpaidThursdays.length})`) : null,
      ),
    ),
    thursdays.length === 0
      ? $('div', { class: 'empty' }, 'No Thursdays this month.')
      : $('div', { style: 'display:flex;flex-direction:column;gap:var(--space-1);' },
          $('div', { style: 'display:flex;align-items:center;justify-content:space-between;padding:10px 0;font-size:var(--text-sm);font-weight:600;' },
            $('span', { class: 'eyebrow', style: 'margin:0;' }, 'Total'),
            $('span', { class: 'display-num', style: 'font-size:var(--text-base);color:var(--positive);' }, `+${fmt(paidTotal)}`),
          ),
          ...thursdays.map(d => {
            const paid = incomeByDate[d] != null;
            const isPast = d < todayStr;
            const isToday = d === todayStr;
            const isFuture = d > todayStr;
            const [dy, dm, dd] = d.split('-').map(Number);
            const dt = new Date(Date.UTC(dy, dm - 1, dd));
            const dayName = WEEKDAY_FORMATTER.format(dt);
            const dayNum = dt.getDate();
            const statusColor = paid ? 'var(--positive)' : isFuture ? 'var(--muted)' : 'var(--negative)';
            const canFill = !paid && (isPast || isToday);
            // The line this card is counting for the day, when it is one it wrote.
            // A paid Thursday used to print its figure and nothing else, so a
            // wrong amount  the reason anyone opens this card on pay day  could
            // only be fixed in History by finding the row there. Anything that
            // merely lands on a Thursday (a salary, a refund) is not Tesco pay and
            // stays out of reach: the card offers to fix what it recognises.
            const payLine = paid
              ? state.entries.find(e => e.date === d && e.type === 'credit' && e.details === 'Tesco pay')
              : null;
            return $('div', { style: ROW_10_BETWEEN },
              $('div', { style: 'display:flex;align-items:center;gap:var(--space-3);' },
                $('span', { style: `display:inline-block;width:8px;height:8px;border-radius:50%;background:${statusColor};flex-shrink:0;` }),
                $('span', { style: 'font-weight:500;' }, `${dayName} ${dayNum}`),
                isToday ? $('span', { class: 'pill', style: 'border-color:transparent;font-size:var(--text-xs);padding:2px var(--space-2);' }, 'today') : null,
              ),
              $('div', { style: 'display:flex;align-items:center;gap:var(--space-2);' },
                $('span', { class: 'display-num', style: `font-size:var(--text-md);color:${paid ? 'var(--positive)' : 'var(--muted)'};` },
                  paid ? `+${fmt(incomeByDate[d])}` : '-',
                ),
                // What Fill will use, shown before it is used: Tesco Pay's figure
                // for the week this Thursday pays, when it has one to read.
                canFill && payDateAmounts[d] ? $('span', {
                  class: 'muted', style: 'font-size:var(--text-xs);',
                  title: payDateAmounts[d].source === 'bank'
                    ? 'Tesco Pay: the final bank pay recorded for the week that was paid on this Thursday'
                    : "Tesco Pay: that week's gross minus the tax its payslips withheld",
                }, fmt(payDateAmounts[d].amount)) : null,
                canFill ? $('button', { type: 'button', class: 'btn btn-ghost', style: 'padding:3px 10px;font-size:var(--text-xs);min-height:24px;', onClick: () => fillThursday(d) }, 'Fill') : null,
                // Editing goes through the ledger's own editor, so the line is
                // changed where every other entry is changed (one undo step, the
                // duplicate gate, the tombstones and a sync revision included).
                payLine ? $('button', { type: 'button', class: 'btn btn-ghost', style: 'padding:3px 10px;font-size:var(--text-xs);min-height:24px;', 'aria-label': `Edit Tesco pay for ${friendlyDate(d)}`, title: 'Edit this Tesco pay line', onClick: () => openEdit(payLine.id) }, 'Edit') : null,
              ),
            );
          }),
        ),
  );


  // The four numbers close the story: the month's savings rate, biggest buy,
  // last seven days and no-spend days.
  const numbersCard = monthNumbersCard(key, now);

  // The homepage story in reading order, now Fenris's three rows first: money
  // in and out, then the goal pace beside the cash-flow chart, then the
  // transaction table. Every existing cents card follows, in the same order.
  const section = (title, ...kids) => {
    const cards = kids.filter(Boolean);
    if (!cards.length) return null;
    return $('section', { class: 'dash-section', 'aria-label': title },
      $('h3', { class: 'dash-section-title' }, title),
      ...cards,
    );
  };
  const story = isEmptyLedger
    ? [
        topbar,
        section('Money in & out', summaryGrid),
        section('Needs attention', ...notices),
        pulseCard,
        section('Month in numbers', numbersCard),
        section('Balances & pay', accountsCard, payTracker.shown ? payCard : null),
      ]
    : [
        topbar,
        section('Money in & out', summaryGrid),
        section('Needs attention', ...notices),
        section('Goals & cash flow', $('div', { class: 'dash-row-2' }, paceCard, cashFlowCard)),
        section('Recent activity', recentCard),
        section("What's left", pulseCard, netWorthCard, numbersCard, chipsRow),
        section('Bills & recurring', patternCard, recCard, upcomingCard),
        section('Balances & pay', accountsCard, gcCard, payTracker.shown ? payCard : null, tescoCard),
      ];
  // The ledger is local, so the real cards paint at once: no fake skeleton
  // and no fade, so nothing moves after first paint.
  main.classList.add('is-ready');
  for (const node of story) if (node) main.appendChild(node);
  closeOddDashboardRows(main);

  if (pendingSideJump) {
    const jumpId = pendingSideJump;
    pendingSideJump = null;
    // Runs after _render() has put this screen in the document.
    requestAnimationFrame(() => {
      const el = document.getElementById(jumpId);
      if (!el) return;
      const reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
      el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
    });
  }

  return screen;
}
