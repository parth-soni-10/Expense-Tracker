/* Fluid Tabs - one pill that slides and resizes between the tabs of a bar.
 *
 *   <div role="tablist" data-fluid-tabs>
 *     <button role="tab" aria-selected="true">One</button>
 *     <button role="tab" aria-selected="false">Two</button>
 *   </div>
 *
 *   FluidTabs.mount(host, { fill: '…', radius: 8 })
 *
 * The host keeps its buttons, its aria-selected, its keyboard model and its
 * click handling. The kit appends one decorative layer behind them: a single
 * filled pill that covers whichever tab is chosen. Moving it is one motion, not
 * a teleport and not a stretch - the pill's leading edge travels first and its
 * trailing edge follows a beat later, so its width is always catching up to its
 * position. That is what makes the move read as liquid being pushed into the
 * next slot rather than a box hopping the gap.
 *
 * The family it joins: Gooey Nav stretches out to cover the ground and then
 * contracts; Rubber Segment crosses the gap as one shape and squashes into the
 * slot; Fluid Tabs slides through, still changing shape as it lands. Different
 * cues for the same choice, each with its own host.
 *
 * Nothing here changes what the bar means. The layer is aria-hidden, the host's
 * own state is the truth (aria-selected, then aria-current, then .active), the
 * tabs keep their focus and their order, and a reduced-motion visitor gets an
 * instant placement.
 *
 * While the pill is drawn, the kit puts .ft-on on the host and the stylesheet
 * clears the chosen tab's own fill, so the two do not stack. The class comes
 * off whenever the host cannot take a pill - hidden, zero-width, or with no
 * tab to sit under - and the host's own painted state is back in charge.
 */
(function (global) {
  'use strict';

  var doc = global.document;
  var seq = 0;
  var mounted = [];

  function reduced() {
    return !!(global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  function tabsOf(host) {
    return Array.prototype.filter.call(
      host.querySelectorAll('[role="tab"], a[href], button'),
      // getClientRects, not offsetParent: a tab bar inside a fixed dock has no
      // offsetParent even though every tab in it is on screen.
      function (el) { return el.getClientRects().length > 0; }
    );
  }

  /* The host's own state, in the order the platforms name it. Only the first
     pass is the ARIA tabs contract; the other two let a plain nav bar adopt the
     kit without learning a new attribute. */
  function activeOf(tabs) {
    var i;
    for (i = 0; i < tabs.length; i++) {
      if (tabs[i].getAttribute('aria-selected') === 'true') return tabs[i];
    }
    for (i = 0; i < tabs.length; i++) {
      var cur = tabs[i].getAttribute('aria-current');
      if (cur === 'page' || cur === 'true' || cur === 'location') return tabs[i];
    }
    for (i = 0; i < tabs.length; i++) {
      if (tabs[i].classList.contains('active')) return tabs[i];
    }
    return tabs[0] || null;
  }

  function mount(host, opts) {
    if (!host) return null;
    if (host.__fluidTabs) return host.__fluidTabs;
    opts = opts || {};

    // Bleed around the tab's box. Zero by default: an indicator that is the
    // tab's own size needs no extra room, and a host with a border would show
    // the pill's edge outside it at any other value.
    var padAttr = host.getAttribute('data-ft-pad');
    var pad = padAttr == null ? (opts.pad == null ? 0 : Number(opts.pad)) : Number(padAttr);
    if (!isFinite(pad)) pad = 0;

    var pill = doc.createElement('span');
    pill.className = 'ft-pill';
    pill.setAttribute('aria-hidden', 'true');
    host.appendChild(pill);
    host.classList.add('fluid-tabs');
    if (opts.fill) host.style.setProperty('--ft-fill', opts.fill);
    if (opts.radius != null) host.style.setProperty('--ft-radius', opts.radius + 'px');

    var last = '';
    var placed = false;

    function box(tab) {
      var hr = host.getBoundingClientRect();
      var tr = tab.getBoundingClientRect();
      return {
        left: tr.left - hr.left - host.clientLeft - pad,
        top: tr.top - hr.top - host.clientTop - pad,
        width: tr.width + pad * 2,
        height: tr.height + pad * 2,
      };
    }

    function place(r) {
      pill.style.left = r.left + 'px';
      pill.style.top = r.top + 'px';
      pill.style.width = r.width + 'px';
      pill.style.height = r.height + 'px';
    }

    function instant(r) {
      pill.classList.add('is-instant');
      place(r);
      // Reading a layout property flushes the "no transition" frame, so the
      // next class removal animates from this position rather than the old one.
      void pill.offsetWidth;
      pill.classList.remove('is-instant');
    }

    /* quiet: a re-measure, not a move. A font settling, a resize or the window
       coming back must not run the travel - the pill is already in the right
       place, it has just been told where that is. */
    function refresh(quiet) {
      var tabs = tabsOf(host);
      var target = activeOf(tabs);
      if (!target || !host.clientWidth || !target.getBoundingClientRect().width) {
        host.classList.remove('ft-on');
        last = '';
        return;
      }

      var r = box(target);
      var key = [target.textContent, Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)].join('|');
      if (key === last) return;

      var hadOne = placed;
      last = key;
      placed = true;
      host.classList.add('ft-on');
      if (!hadOne || quiet || reduced()) instant(r);
      else place(r);
    }

    /* Watch what the host changes, never what this refresh writes. The pill and
       the host's own class flips are inside the observed subtree, so feeding
       them straight back into refresh() made every pass schedule the next one -
       a renderer that never goes idle. */
    var raf = 0;
    function isKitOwned(record) {
      var t = record.target;
      if (t === pill || pill.contains(t)) return true;
      return record.type === 'attributes' && t === host && record.attributeName === 'class';
    }
    function onMutations(records) {
      var fromHost = false;
      for (var i = 0; i < records.length; i++) {
        if (!isKitOwned(records[i])) { fromHost = true; break; }
      }
      if (!fromHost || raf) return;
      raf = global.requestAnimationFrame(function () { raf = 0; refresh(false); });
    }
    var mo = global.MutationObserver ? new global.MutationObserver(onMutations) : null;
    if (mo) mo.observe(host, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'aria-selected', 'aria-current', 'hidden'] });

    var ro = global.ResizeObserver ? new global.ResizeObserver(function () { refresh(true); }) : null;
    if (ro) {
      ro.observe(host);
      Array.prototype.forEach.call(host.children, function (child) {
        if (child !== pill) ro.observe(child);
      });
    }
    if (doc.fonts && doc.fonts.ready) doc.fonts.ready.then(function () { refresh(true); });

    var onResize = function () { refresh(true); };
    global.addEventListener('resize', onResize, { passive: true });

    refresh(true);

    var api = {
      host: host,
      refresh: function () { refresh(false); },
      remeasure: function () { refresh(true); },
      destroy: function () {
        if (mo) mo.disconnect();
        if (ro) ro.disconnect();
        if (raf) { global.cancelAnimationFrame(raf); raf = 0; }
        global.removeEventListener('resize', onResize);
        if (pill.parentNode) pill.parentNode.removeChild(pill);
        host.classList.remove('fluid-tabs', 'ft-on');
        host.__fluidTabs = null;
        mounted = mounted.filter(function (m) { return m !== api; });
      },
    };
    host.__fluidTabs = api;
    mounted.push(api);
    return api;
  }

  function scan(root) {
    // A host that rebuilds its bar (cents. repaints the whole screen on a route
    // change) leaves the old mount observing a detached node, and its window
    // resize listener registered for the life of the page - one per render.
    // Drop the dead mounts before adding the new one.
    mounted.slice().forEach(function (m) {
      if (!m.host.isConnected) m.destroy();
    });

    var list = [];
    if (root.matches && root.matches('[data-fluid-tabs]')) list.push(root);
    if (root.querySelectorAll) {
      list = list.concat(Array.prototype.slice.call(root.querySelectorAll('[data-fluid-tabs]')));
    }
    list.forEach(function (host) { mount(host); });
  }

  function boot() {
    scan(doc.body);
    if (!global.MutationObserver) return;
    var queued = [];
    var raf = 0;
    new global.MutationObserver(function (records) {
      Array.prototype.forEach.call(records, function (r) {
        Array.prototype.forEach.call(r.addedNodes, function (node) {
          if (node.nodeType === 1) queued.push(node);
        });
      });
      if (!queued.length || raf) return;
      raf = global.requestAnimationFrame(function () {
        raf = 0;
        var batch = queued;
        queued = [];
        batch.forEach(scan);
      });
    }).observe(doc.body, { childList: true, subtree: true });
  }

  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', boot);
  else boot();

  global.FluidTabs = {
    mount: mount,
    refresh: function () { mounted.forEach(function (m) { m.refresh(); }); },
  };
})(window);
