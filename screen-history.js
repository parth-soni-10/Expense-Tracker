/* ============================================================
   screen-history.js - the #history screen: the empty state, the
   filters and month navigation, the ledger list, selection and
   bulk edits.

   Split out of app.js's god screens without changing what it draws.
   It reaches back into app.js for the shell's helpers through the
   export block app.js keeps for it; `state` is a live binding.
   ============================================================ */

import { ENTRY_TYPES } from './seed.js';
import {
  $, ACCOUNT_GROUPS, accountGroupForKey, allCategories, allMethods, balanceForEntry,
  categoryLabel, collapseHistoryRows, deleteEntryOrTransfer, deletionEntriesFor, emptyState, emptyStateCard,
  ensureSearchLib, entriesForMonth, everyMethod, exportEntriesCsv, fmt, friendlyDate,
  heatColor, historyTypeOf, iconSpan, isBudgetSpendingEntry, isNarrow, isTopModal,
  lastLedgerEntry, methodLabel, methodPickerIds, methodShort, monthKey, monthLabel, monthNav,
  openEdit, openLegEditor, openSplitEditor, parseAmount, persist, render, roundMoney,
  saveSplitLeg, searchEntries, state, toast, today, tombstoneIds, trackAction,
  untombstoneIds,
} from './app.js';

/** Move a YYYY-MM-DD date key by whole days in UTC, safe across month ends. */
function shiftDateKey(dateKey, days) {
  const d = new Date(`${dateKey}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return dateKey;
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Whole days from one YYYY-MM-DD date key to another, in UTC. */
function daysBetweenDateKeys(from, to) {
  const ms = Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`);
  return Number.isFinite(ms) ? Math.round(ms / 86400000) : 0;
}

export function screenHistory() {
  if (state.entries.length === 0) {
    const emptyC = $('section', { class: 'page-section', 'aria-label': 'History' });
    emptyC.appendChild($('div', { class: 'page-title-row' }, $('h1', { class: 'page-title' }, 'History')));
    emptyC.appendChild(emptyStateCard({ icon: 'receipt', title: 'Nothing logged yet', blurb: 'Your history will appear here as you track expenses and income.', actionLabel: 'Add your first entry', actionHref: '#add' }));
    return emptyC;
  }
  const params = new URLSearchParams((location.hash.split('?')[1]) || '');
  let activeMonth = params.get('month') || monthKey(today());
  let activeDay = params.get('day') || null;
  if (activeDay && !/^\d{4}-\d{2}-\d{2}$/.test(activeDay)) activeDay = null;
  let activeCat = params.get('cat') || 'all';
  let activeMethod = params.get('method') || 'all';
  let searchQuery = params.get('q') || '';
  // Type, order and an arbitrary date range live in the hash on the same
  // terms as month/day/cat: a link carries them and the back gesture undoes
  // them. The type value is checked against the four types the ledger holds,
  // and the range is only a range when BOTH ends are real dates  normalised
  // here (from <= to) rather than in the filter, where a reversed pair would
  // silently mean "nothing matches".
  const TYPE_FILTERS = ['all', ...ENTRY_TYPES, 'adjustment'];
  const activeType = TYPE_FILTERS.includes(params.get('type')) ? params.get('type') : 'all';
  const orderAsc = params.get('order') === 'asc';
  const dateKeyOk = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v || '');
  let rangeFrom = params.get('from') || '';
  let rangeTo = params.get('to') || '';
  if (!dateKeyOk(rangeFrom) || !dateKeyOk(rangeTo)) { rangeFrom = ''; rangeTo = ''; }
  else if (rangeFrom > rangeTo) { const swap = rangeFrom; rangeFrom = rangeTo; rangeTo = swap; }
  const inRange = !!rangeFrom;

  const months = Array.from(new Set(state.entries.map(e => monthKey(e.date))))
    .sort((a, b) => b.localeCompare(a));
  // A stale URL month falls back to the newest month with entries, but the
  // current month is always honoured even when it's still empty ("Jump").
  if (!months.includes(activeMonth) && months.length && activeMonth !== monthKey(today())) activeMonth = months[0];

  const monthEntries = entriesForMonth(activeMonth);
  // The frame the pills count and the sum reads: the month, or the whole
  // custom range once both ends are set. A range REPLACES the month  the
  // calendar and month nav step aside  so the screen never has two frames
  // at once and every count answers "of what I'm looking at".
  const rangeEntries = inRange ? state.entries.filter(e => e.date >= rangeFrom && e.date <= rangeTo) : null;
  const frameEntries = inRange ? rangeEntries : monthEntries;
  const activeMethodGroup = accountGroupForKey(activeMethod);
  // With a query the search reads ALL entries, not just the visible frame: a
  // query while sitting on the wrong month used to find nothing. The frame
  // stays the frame (title, calendar, expense sum); only the results widen.
  const searchScope = searchQuery ? state.entries : frameEntries;
  // The Type row sorts rows into KINDS (see historyTypeOf), and two of those
  // kinds are not stored types at all, so the raw type goes to the searcher
  // only when it IS one - the kind is then applied below, where the chips
  // counted it.
  const rawType = (activeType === 'transfer' || activeType === 'adjustment') ? 'all' : activeType;
  const filtered = searchEntries(searchScope, searchQuery, { type: rawType, category: activeCat, method: activeMethodGroup ? 'all' : activeMethod })
    .filter(e => !activeMethodGroup || activeMethodGroup.members.includes(e.method))
    .filter(e => activeType === 'all' || historyTypeOf(e) === activeType);
  // Sort a copy so filtering/history presentation never mutates persisted order.
  // A query is read as a ranking and keeps the ranker's order (closest match first,
  // under the field); with the field empty the frame reads newest-first as usual
  //  or oldest-first once the order toggle has been flipped.
  const newestFirst = (a, b) => b.date.localeCompare(a.date)
    || ((b.createdAt || '')).localeCompare(a.createdAt || '')
    || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
  const oldestFirst = (a, b) => a.date.localeCompare(b.date)
    || ((a.createdAt || '')).localeCompare(b.createdAt || '')
    || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  let visible = searchQuery ? [...filtered] : [...filtered].sort(orderAsc ? oldestFirst : newestFirst);
  if (activeDay && !inRange) visible = visible.filter(e => e.date === activeDay);
  const expenseSum = frameEntries.filter(isBudgetSpendingEntry).reduce((s, e) => s + e.amount, 0);
  const update = (next = {}) => {
    // An "All" pill shows every row in the frame. Clearing the list's own
    // filters (including a calendar day and a search) is what makes its count
    // true; the month or date range stays the frame it counted.
    if (next.resetList) {
      params.delete('cat');
      params.delete('type');
      params.delete('method');
      params.delete('q');
      params.delete('day');
    }
    if (next.month !== undefined) { params.set('month', next.month); params.delete('day'); }
    if (next.day !== undefined) {
      if (next.day) params.set('day', next.day);
      else params.delete('day');
    }
    if (next.cat !== undefined) {
      if (next.cat === 'all') params.delete('cat');
      else params.set('cat', next.cat);
    }
    if (next.q !== undefined) {
      if (next.q) params.set('q', next.q);
      else params.delete('q');
    }
    if (next.method !== undefined) {
      if (next.method === 'all') params.delete('method');
      else params.set('method', next.method);
    }
    if (next.type !== undefined) {
      if (next.type === 'all') params.delete('type');
      else params.set('type', next.type);
    }
    if (next.order !== undefined) {
      if (next.order === 'asc') params.set('order', 'asc');
      else params.delete('order');
    }
    if (next.range !== undefined) {
      if (!next.range) {
        params.delete('from');
        params.delete('to');
        params.delete('day');
      } else {
        // Normalise on write too, so the stored pair is always ordered and a
        // reversed pick cannot leave a hash the read side keeps fixing up.
        const { from, to } = next.range;
        const lo = from <= to ? from : to;
        const hi = from <= to ? to : from;
        if (dateKeyOk(lo) && dateKeyOk(hi)) {
          params.set('from', lo);
          params.set('to', hi);
          params.delete('day');
        }
      }
    }
    const qs = params.toString();
    location.hash = qs ? `history?${qs}` : 'history';
  };

  const c = $('section', { class: 'page-section', 'aria-label': 'History' });

  const navRight = $('div', { class: 'row', style: 'gap:var(--space-2);flex-wrap:wrap;justify-content:flex-end;' });
  if (inRange) {
    // A range is its own frame: the month's own nav steps aside rather than
    // silently applying a month on top of a range.
    navRight.appendChild(monthNav('Month view', () => update({ range: null }), false));
  } else {
    navRight.appendChild(monthNav(iconSpan('chevron-left', 'md'), () => { const i = months.indexOf(activeMonth); if (i < months.length - 1) update({ month: months[i + 1] }); }, months.indexOf(activeMonth) >= months.length - 1, 'Previous month'));
    navRight.appendChild(monthNav(monthKey(today()) === activeMonth ? 'Today' : 'Jump', () => update({ month: monthKey(today()) }), false));
    navRight.appendChild(monthNav(iconSpan('chevron-right', 'md'), () => { const i = months.indexOf(activeMonth); if (i > 0) update({ month: months[i - 1] }); }, months.indexOf(activeMonth) <= 0, 'Next month'));
    // "Range" opens the month as a range ending today; the From/To inputs
    // that appear with it are what make it span months afterwards.
    navRight.appendChild(monthNav('Range', () => update({ range: { from: `${activeMonth}-01`, to: today() } }), false));
  }
  // A query has an order of its own  closest match first  so the toggle
  // stands aside there rather than pretending to sort the ranking.
  if (!searchQuery) navRight.appendChild(monthNav(orderAsc ? 'Oldest first' : 'Newest first', () => update({ order: orderAsc ? 'desc' : 'asc' }), false));
  c.appendChild($('div', { class: 'page-title-row' },
    $('h1', { class: 'page-title' }, inRange ? `${friendlyDate(rangeFrom)} – ${friendlyDate(rangeTo)}` : monthLabel(activeMonth)),
    navRight,
  ));

  // Print-only sheet heading: a direct Ctrl+P never runs the Print button's
  // class toggler, so the printed page carries its own title, date frame and
  // the count of rows it is about to print. Hidden on screen.
  const printFrame = inRange ? `${friendlyDate(rangeFrom)} – ${friendlyDate(rangeTo)}` : monthLabel(activeMonth);
  c.appendChild($('div', { class: 'history-print-head', 'aria-hidden': 'true' },
    $('div', { class: 'history-print-title' }, 'History'),
    $('div', { class: 'history-print-meta' }, `${printFrame} · ${visible.length} ${visible.length === 1 ? 'entry' : 'entries'}`),
  ));

  if (!inRange) c.appendChild(calendarCard(activeMonth, activeDay, (ds) => update({ day: activeDay === ds ? '' : ds })));

  // Search bar
  const searchInput = $('input', { type: 'text', value: searchQuery, placeholder: 'Search descriptions, notes…', 'aria-label': 'Search entries', autocomplete: 'off', style: 'width:100%;max-width:320px;', onFocus: () => ensureSearchLib(), onInput: (e) => {
    // Debounced update
    clearTimeout(searchInput._timer);
    searchInput._timer = setTimeout(() => update({ q: e.target.value }), 250);
  } });
  c.appendChild($('div', { class: 'no-print', style: 'margin-bottom:var(--space-4);' },
    $('div', { style: 'display:flex;gap:var(--space-2);align-items:center;' },
      $('span', { style: 'color:var(--muted);', 'aria-hidden': 'true' }, iconSpan('search')),
      searchInput,
      searchQuery ? $('button', { type: 'button', class: 'btn-link', style: 'font-size:var(--text-xs);', onClick: () => { searchInput.value = ''; update({ q: '' }); } }, 'Clear') : null,
    ),
  ));

  // The range's own controls. Both inputs are visible (not one hidden behind
  // the other): a range is two dates, and each edit re-writes the hash, so the
  // back gesture steps through them like any other filter.
  if (inRange) {
    const inputStyle = 'font:inherit;background:transparent;color:inherit;border:1px solid var(--line);border-radius:var(--radius-card);padding:7px 10px;';
    c.appendChild($('div', { class: 'no-print', style: 'display:flex;gap:var(--space-2);align-items:center;flex-wrap:wrap;margin-bottom:var(--space-4);' },
      $('span', { class: 'eyebrow' }, 'Range'),
      $('label', { style: 'font-size:var(--text-xs);color:var(--muted);display:inline-flex;align-items:center;gap:6px;' }, 'From',
        $('input', { type: 'date', value: rangeFrom, 'aria-label': 'Range from', style: inputStyle, onChange: (e) => update({ range: { from: e.target.value || rangeFrom, to: rangeTo } }) })),
      $('label', { style: 'font-size:var(--text-xs);color:var(--muted);display:inline-flex;align-items:center;gap:6px;' }, 'To',
        $('input', { type: 'date', value: rangeTo, 'aria-label': 'Range to', style: inputStyle, onChange: (e) => update({ range: { from: rangeFrom, to: e.target.value || rangeTo } }) })),
      $('button', { type: 'button', class: 'btn-link', style: 'font-size:var(--text-xs);', onClick: () => update({ range: null }) }, 'Clear'),
    ));
  }

  const catCounts = {};
  for (const e of frameEntries) catCounts[e.category] = (catCounts[e.category] || 0) + 1;
  catCounts.all = frameEntries.length;

  const filterRow = $('div', { class: 'no-print', style: 'display:flex;flex-wrap:wrap;gap:var(--space-2);padding:0;margin-bottom:14px;' });
  // The category row is a single-choice group: let Jelly Radio carry the
  // spring, the roving tab stop and the arrow keys; the pills keep their skin.
  filterRow.setAttribute('data-jelly-radio', '');
  filterRow.setAttribute('data-jelly-bare', '');
  filterRow.setAttribute('data-jelly-size', 'sm');
  filterRow.setAttribute('data-jelly-radius', '999');
  filterRow.setAttribute('data-jelly-swell', '0.08');
  filterRow.setAttribute('data-jelly-barge', '2');
  filterRow.setAttribute('data-jelly-shrink', '0.03');
  filterRow.appendChild($('span', { class: 'eyebrow', style: 'align-self:center;margin-right:var(--space-1);' }, 'Category'));
  filterRow.appendChild($('button', { type: 'button', class: 'pill pill-cat', 'data-id': 'all', 'data-active': activeCat === 'all' ? 'true' : 'false', 'aria-pressed': activeCat === 'all' ? 'true' : 'false', onClick: () => update({ resetList: true }) }, `All (${catCounts.all || 0})`));
  for (const c2 of allCategories()) {
    const count = catCounts[c2.id] || 0;
    if (count === 0 && activeCat !== c2.id) continue;
    filterRow.appendChild($('button', { type: 'button', class: 'pill pill-cat', 'data-id': c2.id, 'data-active': activeCat === c2.id ? 'true' : 'false', 'aria-pressed': activeCat === c2.id ? 'true' : 'false', onClick: () => update({ cat: c2.id }) }, `${c2.label} (${count})`));
  }
  const methodCounts = {};
  for (const e of frameEntries) methodCounts[e.method] = (methodCounts[e.method] || 0) + 1;
  // Account used to be a second row of pills that wrapped onto two lines on a
  // busy month. One funnel now holds the same single choice: the counts moved
  // into the panel rows, so nothing the pills said was lost, and the screen
  // keeps one filter row instead of three.
  const methodFilterRow = $('div', { class: 'no-print', style: 'display:flex;align-items:center;gap:10px;padding:0;margin-bottom:14px;' });
  methodFilterRow.appendChild($('span', { class: 'eyebrow' }, 'Account'));
  const methodHost = $('span', { style: 'display:inline-flex;' });
  methodFilterRow.appendChild(methodHost);
  const methodChoices = [{ id: 'all', label: 'All accounts', glyph: 'grid', hint: frameEntries.length }];
  for (const group of ACCOUNT_GROUPS) {
    const key = `group:${group.id}`;
    const count = group.members.reduce((sum, id) => sum + (methodCounts[id] || 0), 0);
    if (count === 0 && activeMethod !== key) continue;
    methodChoices.push({ id: key, label: group.label, glyph: 'list', hint: count });
  }
  for (const method of everyMethod()) {
    const count = methodCounts[method.id] || 0;
    if (count === 0 && activeMethod !== method.id) continue;
    methodChoices.push({ id: method.id, label: methodLabel(method.id), glyph: /cash/i.test(method.id) ? 'tag' : 'card', hint: count });
  }
  if (window.FilterDisclosure) {
    FilterDisclosure.mount(methodHost, {
      label: 'Filter history by account',
      size: 'sm',
      head: 'Account',
      showValue: true,
      // A stale method in the hash (an account the user deleted) must not make
      // the funnel claim a filter the list is not actually applying.
      value: methodChoices.some(choice => choice.id === activeMethod) ? activeMethod : 'all',
      defaultId: 'all',
      choices: methodChoices,
      onChange: (id) => {
        update({ method: id });
        // update() rebuilds this screen, so the trigger that had focus is gone
        // by the time the panel closes. Hand focus to the rebuilt control, or
        // the reader's place is the top of the page again.
        setTimeout(() => {
          const next = document.querySelector('.fd-trigger');
          if (next && next !== document.activeElement) next.focus();
        }, 60);
      },
    });
  }
  c.appendChild(filterRow);
  c.appendChild(methodFilterRow);

  // Type: the filter the function always had and the screen never asked for.
  // Counts read the frame (month or range) like every other pill row, and the
  // row only offers types that actually occur  a pill with 0 on it reads as
  // a broken filter rather than an empty one.
  const typeCounts = { all: frameEntries.length, expense: 0, credit: 0, transfer: 0, note: 0, adjustment: 0 };
  for (const e of frameEntries) typeCounts[historyTypeOf(e)] += 1;
  const typeFilterRow = $('div', { class: 'no-print', style: 'display:flex;flex-wrap:wrap;gap:var(--space-2);padding:0;margin-bottom:14px;' });
  // The type row is the second single-choice group in History, so it takes
  // Rubber Segment: the thumb stretches across the gap before it lands on the
  // new type, instead of springing like the category row above it. The pills
  // keep their skin; the chosen one drops its own fill so the accent thumb
  // shows through (see the rule in styles.css). The row is rebuilt on every
  // filter change, so the key lets the new instance remember the old seat and
  // animate from it.
  typeFilterRow.setAttribute('data-rubber-segment', '');
  typeFilterRow.setAttribute('role', 'group');
  typeFilterRow.setAttribute('aria-label', 'Filter history by type');
  typeFilterRow.setAttribute('data-rs-key', 'history-type');
  typeFilterRow.setAttribute('data-rs-size', 'sm');
  typeFilterRow.setAttribute('data-rs-inset', '0');
  typeFilterRow.setAttribute('data-rs-radius', '6');
  typeFilterRow.setAttribute('data-rs-stretch', '80');
  typeFilterRow.setAttribute('data-rs-squash', '2');
  typeFilterRow.appendChild($('span', { class: 'eyebrow', style: 'align-self:center;margin-right:var(--space-1);' }, 'Type'));
  const TYPE_PILLS = [['all', 'All'], ['expense', 'Spending'], ['credit', 'Income'], ['transfer', 'Transfers'], ['note', 'Notes'], ['adjustment', 'Adjustments']];
  for (const [value, label] of TYPE_PILLS) {
    const count = typeCounts[value] || 0;
    if (count === 0 && activeType !== value) continue;
    typeFilterRow.appendChild($('button', { type: 'button', class: 'pill pill-cat', 'data-id': value, 'data-active': activeType === value ? 'true' : 'false', 'aria-pressed': activeType === value ? 'true' : 'false', onClick: () => (value === 'all' ? update({ resetList: true }) : update({ type: value })) }, `${label} (${count})`));
  }
  c.appendChild(typeFilterRow);

  // The view's own actions. "Export view" writes exactly what is on screen 
  // in the order it is on screen, ranking included  while the full-ledger
  // CSV stays in the Data menu; Print is the year-in-review pattern pointed
  // at this screen (the class is what the @media print block keys on).
  const toolsRow = $('div', { class: 'no-print', style: 'display:flex;gap:var(--space-2);flex-wrap:wrap;padding:0 0 14px;' },
    $('button', { type: 'button', class: 'btn btn-ghost', style: 'height:28px;padding:0 var(--space-3);font-size:var(--text-xs);', onClick: () => {
      exportEntriesCsv(state, { category: categoryLabel, method: methodLabel }, { entries: visible });
    } }, `Export view (${visible.length})`),
    $('button', { type: 'button', class: 'btn btn-ghost', style: 'height:28px;padding:0 var(--space-3);font-size:var(--text-xs);', onClick: () => {
      document.body.classList.add('printing-history');
      const done = () => { document.body.classList.remove('printing-history'); window.removeEventListener('afterprint', done); };
      window.addEventListener('afterprint', done);
      // Some embedded webviews never fire afterprint; the class is harmless
      // there, but a delayed sweep keeps the page from staying hidden.
      setTimeout(done, 30000);
      window.print();
    } }, 'Print'),
  );
  c.appendChild(toolsRow);

  // Bulk selection - checkboxes in the header and each row, plus a toolbar.
  const selected = new Set();
  const bulkBar = $('div', { class: 'bulk-bar no-print', style: 'display:none;margin-bottom:var(--space-3);padding:10px var(--space-4);border:1px solid var(--accent);border-radius:var(--radius);background:var(--accent-soft);align-items:center;justify-content:space-between;gap:var(--space-3);' },
    $('span', { class: 'bulk-count', style: 'font-size:var(--text-sm);font-weight:500;' }, ''),
    $('div', { style: 'display:flex;gap:var(--space-2);flex-wrap:wrap;' },
      $('button', { type: 'button', class: 'btn btn-ghost', style: 'padding:6px var(--space-3);font-size:var(--text-xs);', onClick: () => { selected.clear(); syncBulkBar(); tableWrap.querySelectorAll('input[data-bulk]').forEach(cb => cb.checked = false); } }, 'Clear'),
      $('button', { type: 'button', class: 'btn btn-ghost', style: 'padding:6px var(--space-3);font-size:var(--text-xs);', onClick: bulkChangeCategory }, 'Category'),
      $('button', { type: 'button', class: 'btn btn-ghost', style: 'padding:6px var(--space-3);font-size:var(--text-xs);', onClick: bulkChangeMethod }, 'Account'),
      $('button', { type: 'button', class: 'btn btn-ghost', style: 'padding:6px var(--space-3);font-size:var(--text-xs);', onClick: bulkShiftDates }, 'Shift dates'),
      $('button', { type: 'button', class: 'btn btn-ghost', style: 'padding:6px var(--space-3);font-size:var(--text-xs);', onClick: bulkAdjustAmount }, 'Adjust amounts'),
      $('button', { type: 'button', class: 'btn btn-danger', style: 'padding:6px var(--space-3);font-size:var(--text-xs);', onClick: bulkDeleteSelected }, 'Delete selected'),
    ),
  );
  c.appendChild(bulkBar);
  function syncBulkBar() {
    const n = selected.size;
    bulkBar.style.display = n ? 'flex' : 'none';
    bulkBar.querySelector('.bulk-count').textContent = n ? `${n} selected` : '';
  }
  async function bulkDeleteSelected() {
    const ids = [...selected];
    if (!ids.length) return;
    const affected = [];
    const seen = new Set();
    const addAll = (list) => { for (const e of list) { if (!seen.has(e.id)) { seen.add(e.id); affected.push(e); } } };
    for (const id of ids) {
      const removed = deletionEntriesFor(id);
      addAll(removed);
    }
    if (!affected.length) {
      toast('Nothing was deleted.');
      selected.clear(); syncBulkBar(); render();
      return;
    }
    const removedCopy = affected.map(e => ({ ...e }));
    const removeIds = new Set(removedCopy.map(e => e.id));
    await collapseHistoryRows([...removeIds]);
    state.entries = state.entries.filter(e => !removeIds.has(e.id));
    tombstoneIds([...removeIds]);
    persist();
    trackAction(() => {
      state.entries.push(...removedCopy);
      state.entries.sort((a, b) => a.date.localeCompare(b.date) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      untombstoneIds(removedCopy.map(e => e.id));
      persist();
    }, `Deleted ${removedCopy.length} entr${removedCopy.length === 1 ? 'y' : 'ies'}`, removedCopy);
    toast(`Deleted ${removedCopy.length} entr${removedCopy.length === 1 ? 'y' : 'ies'}.`);
    selected.clear();
    render();
  }

  async function bulkShiftDates() {
    const ids = [...selected];
    if (!ids.length) return;
    const fromInput = $('input', { type: 'date', 'aria-label': 'Shift dates from', style: 'width:130px;font-size:var(--text-xs);padding:var(--space-1) var(--space-2);border:1px solid var(--line);border-radius:var(--radius);' });
    const toInput = $('input', { type: 'date', 'aria-label': 'To date', style: 'width:130px;font-size:var(--text-xs);padding:var(--space-1) var(--space-2);border:1px solid var(--line);border-radius:var(--radius);' });
    const bg = $('div', { class: 'modal-bg', onClick: ev => { if (ev.target === bg) close(); } });
    const modal = $('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Shift dates', tabindex: '-1', style: 'max-width:420px;' });
    bg.appendChild(modal);
    document.body.appendChild(bg);
    const close = () => { document.removeEventListener('keydown', onKey, true); bg.remove(); };
    const onKey = ev => { if (ev.key === 'Escape') { if (!isTopModal(bg)) return; ev.preventDefault(); close(); } };
    document.addEventListener('keydown', onKey, true);
    const apply = () => {
      const from = fromInput.value;
      const to = toInput.value;
      if (!from || !to) { toast('Pick both dates.'); return; }
      if (from > to) { toast('From date must be before to date.'); return; }
      close();
      const ids = [...selected];
      if (!ids.length) return;
      const affected = [];
      const seen = new Set();
      const addAll = (list) => { for (const e of list) { if (!seen.has(e.id)) { seen.add(e.id); affected.push(e); } } };
      for (const id of ids) {
        const removed = deletionEntriesFor(id);
        addAll(removed);
      }
      const removedCopy = affected.map(e => ({ ...e }));
      const removedIds = new Set(removedCopy.map(e => e.id));
      const daysDiff = daysBetweenDateKeys(from, to);
      state.entries = state.entries.filter(e => !removedIds.has(e.id));
      const shifted = affected.map(e => {
        const entry = { ...e };
        entry.date = shiftDateKey(entry.date, daysDiff);
        return entry;
      });
      state.entries = [...state.entries.filter(e => !removedIds.has(e.id)), ...shifted];
      tombstoneIds([...removedIds]);
      persist();
      trackAction(() => {
        state.entries = state.entries.filter(e => !new Set(shifted.map(e => e.id)).has(e.id));
        state.entries.push(...removedCopy);
        state.entries.sort((a, b) => a.date.localeCompare(b.date) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
        untombstoneIds([...removedCopy.map(e => e.id)]);
        persist();
      }, `Shifted ${shifted.length} entr${shifted.length === 1 ? 'y' : 'ies'} by ${daysDiff > 0 ? '+' : ''}${daysDiff} day${Math.abs(daysDiff) !== 1 ? 's' : ''}`);
      toast(`Shifted ${shifted.length} entr${shifted.length === 1 ? 'y' : 'ies'}.`);
      selected.clear();
      render();
    }
    modal.appendChild($('div', { class: 'page-title-row' },
      $('h2', { class: 'page-title' }, 'Shift dates'),
      $('button', { type: 'button', class: 'btn-link', onClick: close, 'aria-label': 'Close' }, 'Close'),
    ));
    modal.appendChild($('div', { style: 'display:flex;gap:var(--space-2);align-items:flex-end;flex-wrap:wrap;margin-bottom:var(--space-6);' },
      $('div', null,
        $('label', { class: 'eyebrow', style: 'display:block;margin-bottom:6px;' }, 'From date'),
        fromInput,
      ),
      $('div', null,
        $('label', { class: 'eyebrow', style: 'display:block;margin-bottom:6px;' }, 'To date'),
        toInput,
      ),
    ));
    modal.appendChild($('div', { style: 'display:flex;justify-content:flex-end;gap:var(--space-2);margin-top:var(--space-6);' },
      $('button', { type: 'button', class: 'btn btn-ghost', onClick: close }, 'Cancel'),
      $('button', { type: 'button', class: 'btn btn-primary', onClick: apply }, 'Shift'),
    ));
  }

  async function bulkAdjustAmount() {
    const ids = [...selected];
    if (!ids.length) return;
    const pctInput = $('input', { type: 'number', placeholder: '100', 'aria-label': 'Percentage of current amount', style: 'width:90px;font-size:var(--text-xs);padding:var(--space-1) var(--space-2);border:1px solid var(--line);border-radius:var(--radius);' });
    pctInput.value = '100';
    const bg = $('div', { class: 'modal-bg', onClick: ev => { if (ev.target === bg) close(); } });
    const modal = $('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Adjust amounts', tabindex: '-1', style: 'max-width:420px;' });
    bg.appendChild(modal);
    document.body.appendChild(bg);
    const close = () => { document.removeEventListener('keydown', onKey, true); bg.remove(); };
    const onKey = ev => { if (ev.key === 'Escape') { if (!isTopModal(bg)) return; ev.preventDefault(); close(); } };
    document.addEventListener('keydown', onKey, true);
    const apply = () => {
      const pct = Number(pctInput.value);
      if (!Number.isFinite(pct) || pct <= 0) { toast('Enter a positive percentage.'); return; }
      close();
      const ids = [...selected];
      if (!ids.length) return;
      const affected = [];
      const seen = new Set();
      const addAll = (list) => { for (const e of list) { if (!seen.has(e.id)) { seen.add(e.id); affected.push(e); } } };
      for (const id of ids) {
        const removed = deletionEntriesFor(id);
        addAll(removed);
      }
      const removedCopy = affected.map(e => ({ ...e }));
      const adjusted = affected.map(e => {
        const entry = { ...e };
        entry.amount = roundMoney(entry.amount * pct);
        return entry;
      });
      state.entries = state.entries.filter(e => !new Set(adjusted.map(e => e.id)).has(e.id));
      state.entries.push(...adjusted);
      tombstoneIds([...removedCopy.map(e => e.id)]);
      persist();
      trackAction(() => {
        state.entries = state.entries.filter(e => !new Set(adjusted.map(e => e.id)).has(e.id));
        state.entries.push(...removedCopy);
        state.entries.sort((a, b) => a.date.localeCompare(b.date) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
        untombstoneIds([...removedCopy.map(e => e.id)]);
        persist();
      }, `Adjusted ${adjusted.length} entr${adjusted.length === 1 ? 'y' : 'ies'} by ${pct}%`);
      toast(`Adjusted ${adjusted.length} entr${adjusted.length === 1 ? 'y' : 'ies'}.`);
      selected.clear();
      render();
    }
    modal.appendChild($('div', { class: 'page-title-row' },
      $('h2', { class: 'page-title' }, 'Adjust amounts'),
      $('button', { type: 'button', class: 'btn-link', onClick: close, 'aria-label': 'Close' }, 'Close'),
    ));
    modal.appendChild($('div', { style: 'display:flex;gap:var(--space-2);align-items:center;margin-bottom:var(--space-6);' },
      $('div', null,
        $('label', { class: 'eyebrow', style: 'display:block;margin-bottom:6px;' }, 'Percentage of current amount'),
        pctInput,
      ),
    ));
    modal.appendChild($('div', { style: 'display:flex;justify-content:flex-end;gap:var(--space-2);margin-top:var(--space-6);' },
      $('button', { type: 'button', class: 'btn btn-ghost', onClick: close }, 'Cancel'),
      $('button', { type: 'button', class: 'btn btn-primary', onClick: apply }, 'Adjust'),
    ));
  }

  function bulkChangeCategory() {
    const ids = [...selected];
    if (!ids.length) return;
    openBulkPickerModal({
      title: `Category for ${ids.length} entr${ids.length === 1 ? 'y' : 'ies'}`,
      options: allCategories().map(c => ({ id: c.id, label: c.label })),
      onPick: (value) => applyBulkField(ids, 'category', value),
    });
  }
  function bulkChangeMethod() {
    const ids = [...selected];
    if (!ids.length) return;
    openBulkPickerModal({
      title: `Account for ${ids.length} entr${ids.length === 1 ? 'y' : 'ies'}`,
      options: allMethods().map(m => ({ id: m.id, label: m.label })),
      onPick: (value) => applyBulkField(ids, 'method', value),
    });
  }
  function applyBulkField(ids, field, value) {
    const idSet = new Set(ids);
    const before = state.entries.filter(e => idSet.has(e.id)).map(e => ({ ...e }));
    // Transfer legs share a pair id - changing one leg's account would split
    // the transfer, so those are skipped for account moves.
    const applicable = field === 'method' ? before.filter(e => !e.transferId) : before;
    if (!applicable.length) { toast('None of those entries can be changed that way.'); selected.clear(); syncBulkBar(); render(); return; }
    const changed = new Set(applicable.map(e => e.id));
    for (const e of state.entries) if (changed.has(e.id)) e[field] = value;
    persist();
    const verb = field === 'category' ? 'Categorised' : 'Moved';
    trackAction(() => {
      for (const prev of before) {
        const cur = state.entries.find(e => e.id === prev.id);
        if (cur) cur[field] = prev[field];
      }
      persist();
    }, `${verb} ${applicable.length} entr${applicable.length === 1 ? 'y' : 'ies'}`, applicable);
    toast(`${verb} ${applicable.length} entr${applicable.length === 1 ? 'y' : 'ies'}.`);
    selected.clear();
    render();
  }
  function openBulkPickerModal({ title, options, onPick }) {
    const bg = $('div', { class: 'modal-bg', onClick: ev => { if (ev.target === bg) close(); } });
    const modal = $('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': title, tabindex: '-1', style: 'max-width:400px;' });
    const close = () => { document.removeEventListener('keydown', onEsc, true); bg.remove(); };
    const onEsc = ev => { if (ev.key === 'Escape') { ev.preventDefault(); close(); } };
    document.addEventListener('keydown', onEsc, true);
    bg.appendChild(modal);
    document.body.appendChild(bg);
    modal.append(
      $('h2', { class: 'serif', style: 'font-size:20px;margin:0 0 var(--space-1);' }, title),
      $('div', { class: 'muted', style: 'font-size:var(--text-xs);margin-bottom:var(--space-4);' }, 'Applies to every selected entry - undoable.'),
      $('div', { style: 'display:flex;flex-wrap:wrap;gap:var(--space-2);' },
        ...options.map(o => $('button', { type: 'button', class: 'pill pill-cat', 'data-active': 'false', onClick: () => { onPick(o.id); close(); } }, o.label)),
      ),
      $('div', { style: 'display:flex;justify-content:flex-end;margin-top:var(--space-4);' }, $('button', { type: 'button', class: 'btn btn-ghost', onClick: close }, 'Cancel')),
    );
    queueMicrotask(() => modal.focus());
  }

  // The phone layout is a stack of cards with swipe wrappers between the rows,
  // so the table role only belongs to the wide layout where rows sit directly
  // inside it. On a phone the row/cell roles would be invalid without a table
  // parent and the header is hidden anyway.
  const tableMode = !isNarrow() && visible.length > 0;
  const tableWrap = $('div', { class: 'card history-table', role: tableMode ? 'table' : null, 'aria-label': tableMode ? 'Transactions' : null, style: 'overflow-x:auto;padding:0;' });
  if (visible.length === 0) {
    const hasFilters = !!(searchQuery || activeDay || rangeFrom || activeType !== 'all' || activeCat !== 'all' || activeMethod !== 'all');
    tableWrap.appendChild($('div', { class: 'es-wrap', role: 'status' }, emptyState({
      icon: 'receipt',
      title: searchQuery ? 'No results for this search.' : activeDay ? `No entries on ${friendlyDate(activeDay)}.` : 'Nothing here for this filter.',
      blurb: searchQuery ? 'Try a different word.' : activeDay ? 'Pick another day or clear the calendar filter.' : 'Try another category, type or account.',
      actionLabel: hasFilters ? 'Clear filters' : null,
      onAction: () => { location.hash = 'history'; },
    })));
  } else {
    const headRole = tableMode ? 'columnheader' : null;
    tableWrap.appendChild($('div', { role: tableMode ? 'row' : null, class: 'history-head-row' },
      $('span', { role: headRole }, $('label', { class: 'history-check-hit', onClick: (ev) => ev.stopPropagation() }, $('input', { type: 'checkbox', 'data-bulk': '', 'aria-label': 'Select all visible', title: 'Select all visible', onChange: (ev) => {
        selected.clear();
        if (ev.target.checked) for (const e of visible) selected.add(e.id);
        tableWrap.querySelectorAll('input[data-bulk]').forEach(cb => { if (cb !== ev.target) cb.checked = ev.target.checked; });
        syncBulkBar();
      } }))),
      $('span', { role: headRole }, 'Date'),
      $('span', { role: headRole }, 'Description'),
      $('span', { role: headRole, style: 'text-align:right;' }, 'Amount'),
      $('span', { role: headRole, style: 'text-align:right;', title: 'Balance immediately after this entry' }, 'After entry'),
      $('span', { role: headRole }, 'Method'),
      $('span', { role: headRole, class: 'sr-only' }, 'Actions'),
    ));

    // Split-payment legs sharing a splitId render as one grouped row so a mixed
    // payment reads as a single transaction instead of N duplicate-looking rows.
    const splitCounts = new Map();
    for (const e of visible) if (e.splitId) splitCounts.set(e.splitId, (splitCounts.get(e.splitId) || 0) + 1);
    const splitGroups = new Map();
    const display = [];
    for (const e of visible) {
      const key = e.splitId && splitCounts.get(e.splitId) > 1 ? e.splitId : null;
      if (!key) { display.push({ type: 'e', e }); continue; }
      if (!splitGroups.has(key)) { splitGroups.set(key, []); display.push({ type: 'g', id: key, first: e }); }
      splitGroups.get(key).push(e);
    }

    for (const item of display) {
      const isGroup = item.type === 'g';
      const legs = isGroup ? splitGroups.get(item.id) : [item.e];
      const e = legs[0];
      const isNote = e.type === 'note';
      const isCredit = e.type === 'credit';
      const totalAmount = isGroup ? roundMoney(legs.reduce((sum, l) => sum + l.amount, 0)) : e.amount;
      // Every slice is part of this one row, so the balance shown is the one
      // after the last of them  not after whichever slice this sort happens
      // to put first (see lastLedgerEntry).
      const rowBalance = balanceForEntry(isGroup ? lastLedgerEntry(legs) : e);
      const rowType = isNote ? 'note-row' : isCredit ? 'income-row' : 'expense-row';
      const openRow = () => {
        if (isGroup) {
          const grp = state.entries.filter(x => x.splitId === item.id);
          if (grp.length >= 2) openSplitEditor(grp); else openEdit(legs[0].id);
        } else openEdit(e.id);
      };
      const selectAll = isGroup ? legs.map(l => l.id) : [e.id];
      // Every control in this row is addressed by this string, so it has to name
      // the row and not just the entry: a bank-to-bank transfer writes two rows
      // with the same details and the same date, and the static 'Toggle budget
      // inclusion' repeated that on *every* row of the screen. The amount and the
      // method are what the two legs of a transfer differ by, so they carry the
      // distinction (and the sign: the money left one account and reached the other).
      const rowLabel = `${e.details || (isNote ? 'note' : 'entry')} \u00b7 ${friendlyDate(e.date)} \u00b7 ${isGroup ? 'split' : methodShort(e.method)} \u00b7 ${(isCredit ? '+' : '') + fmt(totalAmount)}`;
      // The row's inline action is Edit; touch gets Delete from the swipe pane.
      // (A kebab once offered Duplicate and Exclude from the row too. It is gone
      //  excluding from the budget is the editor's checkbox  and the two
      // handlers it was the only caller of went with it.)
      // Delete from the swipe pane. The same tombstone + undo path the editor's
      // confirm uses, so a gesture cannot destroy anything Undo cannot bring
      // back. Split groups and transfers are never swipe rows (see `swipeable`):
      // their delete is a pair or a group, and that choice belongs in the editor
      // they open into.
      const deleteRow = async () => {
        if (isGroup) { openRow(); return; }
        const removed = deletionEntriesFor(e.id).map(entry => ({ ...entry }));
        if (!(await deleteEntryOrTransfer(e.id))) return;
        trackAction(() => {
          state.entries.push(...removed);
          state.entries.sort((a, b) => a.date.localeCompare(b.date) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
          untombstoneIds(removed.map(entry => entry.id));
          persist();
        }, `Deleted ${e.details || 'entry'}`, removed);
        toast('Deleted. Undo it any time with the Undo button.');
      };
      // The gesture is the phone's, not the desk's: the wide table keeps its
      // visible Edit button and its sideways scroll, and only the stacked
      // layout gets a row that slides aside to reveal Delete.
      const swipeable = isNarrow() && !isGroup && !e.transferId;
      // timeline-calendar.js reads this label, so the pinned bar keeps naming
      // the day once its row has scrolled under it.
      // A split row's slices are their own cells. Each one edits in place  the
      // amount and the method  while the row's Edit keeps the whole-split
      // modal, so a small correction never opens a dialog.
      const legCells = isGroup ? legs.map(l => {
        const host = $('span', { class: 'leg-inline' });
        const pill = $('button', { type: 'button', class: 'pill split-leg', title: 'Edit this slice', 'aria-label': `Edit ${fmt(l.amount)} ${methodShort(l.method)} slice`, onClick: ev => { ev.stopPropagation(); if (!window.InlineTable) openLegEditor(l); } }, `${fmt(l.amount)} ${methodShort(l.method)}`);
        host.appendChild(pill);
        return { host, pill, leg: l };
      }) : null;
      const cellRole = tableMode ? 'cell' : null;
      const row = $('div', { class: `history-row ${rowType}`, role: tableMode ? 'row' : null, tabindex: '0', ...(swipeable ? { 'data-swipe-row': '', 'data-swipe-label': 'Entry actions', 'data-swipe-full': 'off' } : null), 'data-id': isGroup ? item.id : e.id, 'data-tl-label': friendlyDate(e.date), 'aria-label': `${isGroup ? 'Edit split payment for' : 'Edit entry'} ${rowLabel}`, onClick: (ev) => { if (ev.target.closest('input[data-bulk]')) return; openRow(); }, onKeydown: (ev) => { if (ev.target.closest('input')) return; if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); openRow(); } } },
        $('span', { role: cellRole, class: 'history-cell-check' }, $('label', { class: 'history-check-hit', onClick: (ev) => ev.stopPropagation() }, $('input', { type: 'checkbox', 'data-bulk': '', checked: selectAll.every(id => selected.has(id)) ? true : null, 'aria-label': `Select ${rowLabel}`, onClick: (ev) => ev.stopPropagation(), onChange: (ev) => {
          for (const id of selectAll) { if (ev.target.checked) selected.add(id); else selected.delete(id); }
          syncBulkBar();
        } }))),
        $('span', { role: cellRole, class: 'muted history-date' }, friendlyDate(e.date)),          $('div', { role: cellRole, class: 'history-details-wrap' },
            $('div', { class: 'history-details' }, e.details || '-',            e.type === 'note' && e.audioData ? $('audio', { controls: '', preload: 'none', src: e.audioData, class: 'history-audio' }) : null,
          ),
          $('div', { class: 'history-category' }, categoryLabel(e.category)),
        ),
        $('span', { role: cellRole, class: `display-num history-amount${isCredit ? ' is-credit' : ''}` }, isNote ? 'Note' : (isCredit ? '+' : '') + fmt(totalAmount)),
        $('span', { role: cellRole, class: `tnum history-balance${rowBalance >= 0 ? ' is-positive' : ' is-negative'}` }, isNote ? '-' : fmt(rowBalance)),
        $('span', { role: cellRole, class: 'history-method-wrap' }, ...(legCells
          ? legCells.map(cell => cell.host)
          : [$('span', { class: 'pill history-method' }, methodShort(e.method))])),
        $('span', { role: cellRole, class: 'history-actions' },
          $('button', { type: 'button', class: 'history-action-btn', title: isGroup ? 'Edit or delete split payment' : 'Edit or delete entry', 'aria-label': (isGroup ? `Edit or delete split ${rowLabel}` : `Edit or delete ${rowLabel}`), onClick: ev => { ev.stopPropagation(); openRow(); } }, 'Edit'),
          swipeable ? $('button', { type: 'button', class: 'history-swipe-delete', 'data-swipe-action': '', 'data-swipe-label': 'Delete', 'data-swipe-tone': 'danger', 'aria-label': `Delete ${rowLabel}`, onClick: ev => { ev.stopPropagation(); void deleteRow(); } }, 'Delete') : null,
        ),
      );

      // Editing in place keeps the row where it is. The save runs through the
      // same undoable path as the slice modal, and the repaint hands focus back
      // to the row so a keyboard run does not fall out of the table.
      if (legCells && window.InlineTable) {
        const rowId = isGroup ? item.id : e.id;
        legCells.forEach(({ host, pill, leg }) => {
          // Amount and method both edit here: the method column carries the
          // width for it (228px, see styles.css), so a slice is corrected without
          // opening the split editor.
          InlineTable.attach(host, {
            trigger: pill,
            row,
            label: `Edit ${fmt(leg.amount)} ${methodShort(leg.method)} slice`,
            fields: [
              { key: 'amount', kind: 'money', label: 'Slice amount', value: String(leg.amount), parse: parseAmount, width: '64px' },
              { key: 'method', kind: 'select', label: 'Slice method', value: leg.method, options: methodPickerIds(leg.method).map(id => ({ value: id, label: methodLabel(id) })), width: '104px' },
            ],
            onSave: values => {
              if (!saveSplitLeg(leg, values)) return false;
              render();
              // render() paints on the next frame (with a 24ms fallback), so the
              // slice to take focus back is the one in the row that exists after
              // that paint  not the node this editor is still standing in.
              setTimeout(() => {
                const again = document.querySelector(`.history-row[data-id="${rowId}"] .split-leg`);
                if (again) again.focus({ preventScroll: true });
              }, 60);
              return true;
            },
          });
        });
      }

      tableWrap.appendChild(row);
    }
  }
  // One pinned date bar over the list: the rows keep their own date cells, but
  // the day you are in stays legible however far down you are.
  c.appendChild($('div', { class: 'history-timeline', 'data-timeline-calendar': '' },
    $('div', { 'data-tl-header': '', 'data-tl-caption': 'History', 'data-tl-noun': 'day' }),
    tableWrap,
  ));

  const histSumEl = $('span', { class: 'display-num', style: 'font-size:30px;' }, fmt(expenseSum));
  c.appendChild($('div', { class: 'summary-row' },
    $('span', { class: 'eyebrow' }, inRange ? 'Expenses in range' : 'Expenses this month'),
    histSumEl,
  ));
  syncHistoryPrintSheet(tableWrap);

  return c;
}

/** Build a native <table> for paper from the rows the screen table just made.
 *  Chrome repeats a real thead and keeps a real tr whole across pages; a CSS
 *  table made of divs does neither. The table lives outside #app so screen
 *  text, roles and tests see the History screen once, and is hidden on screen;
 *  the History print rules swap it in for the on-screen table. */
function syncHistoryPrintSheet(tableWrap) {
  let host = document.getElementById('history-print-root');
  if (!host) {
    host = document.createElement('div');
    host.id = 'history-print-root';
    host.className = 'history-print-root';
    host.setAttribute('aria-hidden', 'true');
    document.body.appendChild(host);
  }
  host.replaceChildren();
  const rows = [...tableWrap.querySelectorAll('.history-row')];
  if (!rows.length) return;
  const table = document.createElement('table');
  table.className = 'history-print-sheet';
  const thead = document.createElement('thead');
  const headTr = document.createElement('tr');
  for (const [cls, label] of [['hp-date', 'Date'], ['hp-desc', 'Description'], ['hp-amount', 'Amount'], ['hp-balance', 'After entry'], ['hp-method', 'Method']]) {
    const th = document.createElement('th');
    th.className = cls;
    th.textContent = label;
    headTr.appendChild(th);
  }
  thead.appendChild(headTr);
  const tbody = document.createElement('tbody');
  for (const row of rows) {
    const tr = document.createElement('tr');
    const cell = (cls, text) => {
      const td = document.createElement('td');
      td.className = cls;
      td.textContent = text;
      tr.appendChild(td);
      return td;
    };
    cell('hp-date', row.querySelector('.history-date')?.textContent.trim() || '');
    const desc = cell('hp-desc', '');
    const d1 = document.createElement('div');
    d1.className = 'hp-details';
    d1.textContent = row.querySelector('.history-details')?.textContent.trim() || '';
    const d2 = document.createElement('div');
    d2.className = 'hp-category';
    d2.textContent = row.querySelector('.history-category')?.textContent.trim() || '';
    desc.append(d1, d2);
    cell('hp-amount', row.querySelector('.history-amount')?.textContent.trim() || '');
    cell('hp-balance', row.querySelector('.history-balance')?.textContent.trim() || '');
    const methods = [...row.querySelectorAll('.history-method-wrap .history-method, .history-method-wrap .split-leg')]
      .map(el => el.textContent.trim()).filter(Boolean);
    cell('hp-method', methods.length ? methods.join(' + ') : (row.querySelector('.history-method-wrap')?.textContent.trim() || ''));
    tbody.appendChild(tr);
  }
  table.append(thead, tbody);
  host.appendChild(table);
}

function calendarCard(activeMonth, activeDay, onDayChange) {
  const [y, m] = activeMonth.split('-').map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const monAdjusted = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7;
  const byDay = {};
  for (const e of entriesForMonth(activeMonth)) if (isBudgetSpendingEntry(e)) byDay[e.date] = (byDay[e.date] || 0) + e.amount;
  const maxDay = Math.max(1, ...Object.values(byDay));
  const cells = [];
  for (let i = 0; i < monAdjusted; i++) cells.push($('div', { class: 'cal-cell cal-empty' }));
  for (let d = 1; d <= lastDay; d++) {
    const ds = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const val = byDay[ds] || 0;
    const size = val ? 4 + Math.round((val / maxDay) * 8) : 0;
    cells.push($('button', { type: 'button', class: 'cal-cell cal-day', ...(ds === activeDay ? { 'data-selected': '' } : null), ...(ds === today() ? { 'data-today': '' } : null), 'aria-label': `${friendlyDate(ds)}${val ? `, spent ${fmt(val)}` : ''}`, title: val ? `${friendlyDate(ds)}, ${fmt(val)}` : friendlyDate(ds), onClick: () => onDayChange(ds) },
      $('span', { class: 'cal-num' }, String(d)),
      val ? $('span', { class: 'cal-dot', style: `width:${size}px;height:${size}px;` }) : null,
    ));
  }
  // The card's own content is one centred column (`.cal-inner`): the History
  // route widens the shell to 1,780px for the table below, and a month grid that
  // tracked that width was 1,083px tall with 184px cells. Capping only the grid
  // would leave its header at the card's far left and the grid in the middle 
  // an alignment nobody asked for  so the header, the grid and the legend move
  // together. A phone's width is under the cap, so nothing changes there.
  return $('div', { class: 'card cal-card' },
    $('div', { class: 'cal-inner' },
    $('div', { class: 'row between', style: 'margin-bottom:18px;' },
      $('div', null,
        $('div', { class: 'card-title' }, 'Calendar'),
        activeDay ? $('div', { class: 'muted card-sub' }, `Showing ${friendlyDate(activeDay)}.`) : null,
      ),
      activeDay ? $('button', { type: 'button', class: 'btn-link', style: 'font-size:var(--text-xs);', onClick: () => onDayChange('') }, 'Clear') : null,
    ),
    $('div', { class: 'cal-grid' },
      ...['M', 'T', 'W', 'T', 'F', 'S', 'S'].map(l => $('div', { class: 'cal-dow' }, l)),
      ...cells,
    ),
    $('div', { class: 'cal-legend' },
      $('span', null, 'Less'), ...[0.2, 0.4, 0.6, 0.8, 1].map(p => $('span', { class: 'heat-swatch', style: `display:inline-block;width:10px;height:10px;border-radius:50%;background:${heatColor(p)};opacity:0.85;` })), $('span', null, 'More'),
    ),
    ),
  );
}
