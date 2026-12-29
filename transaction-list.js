/* Transaction List - a compact list that opens each row into its own detail.
 *
 *   TransactionList.mount(host, {
 *     label: 'Recent entries',
 *     items: [{
 *       id: 'e1',
 *       date: '12 Oct',
 *       title: 'Tesco',
 *       meta: 'Groceries · AIB',
 *       amount: '-€24.30',
 *       tone: 'out',                       // 'in' | 'out' | nothing
 *       detail: [                          // label/value pairs, in order
 *         { label: 'Category', value: 'Groceries' },
 *         { label: 'Method', value: 'AIB · Current' }
 *       ],
 *       note: 'Weekly shop',               // optional, under the facts
 *       actions: [{ label: 'Edit', value: 'edit' }]
 *     }],
 *     onAction: function (item, value) { ... }   // the host's own write path
 *   });
 *
 * A row is one line: date, what it was, what it cost. Pressing it opens the row
 * into the detail it was already carrying - the card grows where it stands
 * instead of pushing a dialog over the list or a page onto the history. One row
 * is open at a time, because the list is scanned, not compared.
 *
 * The kit writes no domain. Opening, closing, focus and the height animation
 * are its job; an `actions` button hands its `value` back to the host, so the
 * editor that already exists stays the only editor. A row with no actions is a
 * read-only detail, which is the normal case for a list you look at.
 *
 * Rows are rebuilt by refresh(items) - a host that re-renders its month hands
 * the new array over and the open row stays open if it is still in the list.
 *
 * CSP-safe: classes, attributes and CSS custom properties only. No injected
 * style element, no inline handler, no network.
 */
(function (global) {
  'use strict';

  var doc = global.document;
  var seq = 0;
  var openState = null;

  var CHEVRON = 'M6 9l6 6 6-6';

  function reduced() {
    return !!(global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  function el(tag, cls, text) {
    var node = doc.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function chevron() {
    var svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'tl-chev');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.9');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    var path = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', CHEVRON);
    svg.appendChild(path);
    return svg;
  }

  function mount(host, options) {
    if (!host) throw new Error('TransactionList.mount needs a host element');
    var cfg = Object.assign({ label: 'Transactions', items: [], onAction: null }, options || {});
    var uid = 'tl' + (++seq);
    var items = [];
    var open = null;

    var root = el('div', 'tl');
    root.setAttribute('role', 'list');
    root.setAttribute('aria-label', cfg.label);
    host.appendChild(root);

    // ---- one row ---------------------------------------------------------

    function build(item, index) {
      var record = null;
      var node = el('div', 'tl-item');
      node.setAttribute('role', 'listitem');
      node.setAttribute('data-tl-id', String(item.id));

      var detailId = uid + '-' + index + '-detail';
      var titleId = uid + '-' + index + '-title';

      var sum = el('button', 'tl-sum');
      sum.type = 'button';
      sum.setAttribute('aria-expanded', 'false');
      sum.setAttribute('aria-controls', detailId);

      sum.appendChild(el('span', 'tl-date', item.date || ''));
      var main = el('span', 'tl-main');
      var title = el('span', 'tl-title', item.title || '');
      title.id = titleId;
      main.appendChild(title);
      if (item.meta) main.appendChild(el('span', 'tl-meta', item.meta));
      sum.appendChild(main);
      sum.appendChild(el('span', 'tl-amount' + (item.tone ? ' is-' + item.tone : ''), item.amount || ''));
      sum.appendChild(chevron());
      node.appendChild(sum);

      var cut = el('div', 'tl-cut');
      cut.id = detailId;
      cut.hidden = true;
      var inner = el('div', 'tl-inner');
      var body = el('div', 'tl-body');
      body.setAttribute('role', 'group');
      body.setAttribute('aria-labelledby', titleId);

      if (item.detail && item.detail.length) {
        var dl = el('dl', 'tl-facts');
        item.detail.forEach(function (fact) {
          if (!fact || fact.value == null || fact.value === '') return;
          dl.appendChild(el('dt', 'tl-fact-label', fact.label || ''));
          dl.appendChild(el('dd', 'tl-fact-value', String(fact.value)));
        });
        if (dl.children.length) body.appendChild(dl);
      }
      if (item.note) body.appendChild(el('p', 'tl-note', item.note));

      if (item.actions && item.actions.length) {
        var acts = el('div', 'tl-actions');
        item.actions.forEach(function (action) {
          var btn = el('button', 'tl-act' + (action.tone ? ' is-' + action.tone : ''), action.label);
          btn.type = 'button';
          btn.setAttribute('data-tl-action', String(action.value));
          btn.addEventListener('click', function (ev) {
            ev.stopPropagation();
            // The action is the host taking over: the detail is read, so it
            // shuts before the editor opens, and closing it here keeps that
            // true whichever host is wired in.
            if (record) hide(record, false);
            if (typeof cfg.onAction === 'function') cfg.onAction(item, action.value, node);
          });
          acts.appendChild(btn);
        });
        body.appendChild(acts);
      }

      inner.appendChild(body);
      cut.appendChild(inner);
      node.appendChild(cut);

      sum.addEventListener('click', function () {
        if (open && open.id === String(item.id)) close(true);
        else show(String(item.id), true);
      });

      record = { id: String(item.id), item: item, node: node, sum: sum, cut: cut };
      return record;
    }

    // ---- opening ---------------------------------------------------------

    function settle(record, isOpen) {
      record.node.setAttribute('data-tl-open', isOpen ? 'true' : 'false');
      record.sum.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    }

    function show(id, viaFocus) {
      if (open && open.id === id) return;
      if (open) hide(open, false);
      var record = items.filter(function (r) { return r.id === id; })[0];
      if (!record) return;
      open = record;
      openState = api;
      record.cut.hidden = false;
      if (reduced()) settle(record, true);
      else global.requestAnimationFrame(function () { settle(record, true); });
      if (viaFocus && record.node.scrollIntoView) {
        // Keep the row the reader pressed where it was on screen: opening a
        // card that sits near the foot of the list should not yank the page.
        var box = record.node.getBoundingClientRect();
        if (box.top < 0 || box.bottom > global.innerHeight) {
          record.node.scrollIntoView({ block: 'nearest' });
        }
      }
    }

    function hide(record, returnFocus) {
      record.node.setAttribute('data-tl-open', 'false');
      record.sum.setAttribute('aria-expanded', 'false');
      if (open === record) {
        open = null;
        if (openState === api) openState = null;
      }
      if (returnFocus) record.sum.focus({ preventScroll: true });
      if (reduced()) {
        record.cut.hidden = true;
        return;
      }
      var done = false;
      var finish = function () {
        if (done) return;
        done = true;
        if (record.node.getAttribute('data-tl-open') !== 'true') record.cut.hidden = true;
      };
      record.cut.addEventListener('transitionend', function onEnd(ev) {
        if (ev.target !== record.cut) return;
        record.cut.removeEventListener('transitionend', onEnd);
        finish();
      });
      global.setTimeout(finish, 340);
    }

    function close(returnFocus) {
      if (open) hide(open, !!returnFocus);
    }

    // ---- keyboard --------------------------------------------------------

    root.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape' && open) {
        ev.preventDefault();
        close(true);
      }
    });

    // A press anywhere outside the open card closes it. The list is a detail
    // the reader opened; leaving it open while they work elsewhere would make
    // the card's height a memory of a choice they have moved on from.
    doc.addEventListener('pointerdown', onDocDown, true);
    function onDocDown(ev) {
      if (!open) return;
      if (open.node.contains(ev.target)) return;
      close(false);
    }

    // ---- lifecycle -------------------------------------------------------

    function clear() {
      while (root.firstChild) root.removeChild(root.firstChild);
      items = [];
      open = null;
      if (openState === api) openState = null;
    }

    function render(list) {
      var wasOpen = open ? open.id : null;
      clear();
      (list || []).forEach(function (item, i) {
        var record = build(item, i);
        items.push(record);
        root.appendChild(record.node);
      });
      if (wasOpen && items.some(function (r) { return r.id === wasOpen; })) {
        show(wasOpen, false);
      }
      root.setAttribute('data-tl-empty', items.length ? 'false' : 'true');
    }

    var api = {
      element: root,
      refresh: function (list) { render(list); },
      open: function (id) { show(String(id), false); },
      close: function () { close(true); },
      destroy: function () {
        doc.removeEventListener('pointerdown', onDocDown, true);
        clear();
        if (root.parentNode) root.remove();
      }
    };

    render(cfg.items);
    return api;
  }

  function closeOpen() {
    if (openState) openState.close();
  }

  global.TransactionList = { mount: mount, close: closeOpen };
  doc.addEventListener('visibilitychange', function () {
    if (doc.hidden) closeOpen();
  });
})(typeof window !== 'undefined' ? window : this);
