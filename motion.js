/* ============================================================
   motion.js - the small, shared motion layer.

   Plain DOM helpers used by the app shell and the screens:
     · withViewTransition - a View Transition with a short budget and an
       instant fallback, so a browser that cannot capture a frame never
       holds the click or the scroll;
     · initScrollReveal - below-the-fold cards fade and slide in once,
       then lose the classes so hover transforms work normally;
     · initCountUps - summary and KPI figures count up once, when first
       seen, and always end on their exact original text;
     · initChartGrowth - bars, rings and meters grow once on first paint.

   Every helper does nothing when prefers-reduced-motion is set.
   ============================================================ */

/** True when the reader asked for less motion. */
export function prefersReducedMotion() {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

// Anti-slop rule 15: screen arrival motion stays off until the reader acts.
let _userActed = false;
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  const armed = () => {
    _userActed = true;
    for (const ev of ['pointerdown', 'keydown', 'touchstart']) window.removeEventListener(ev, armed, true);
  };
  for (const ev of ['pointerdown', 'keydown', 'touchstart']) window.addEventListener(ev, armed, { capture: true, passive: true });
}

/** One short horizontal wobble on an error line after a refused submit.
 *  Restarts the CSS animation even on a repeat refusal; no-op under reduced
 *  motion. Transform-only, so nothing around the message shifts. */
export function shakeError(el) {
  if (!el || prefersReducedMotion()) return false;
  el.classList.remove('error-shake');
  void el.offsetWidth;
  el.classList.add('error-shake');
  el.addEventListener('animationend', () => el.classList.remove('error-shake'), { once: true });
  return true;
}

/* How long a View Transition may wait for the browser to capture the old
   state before the update runs anyway. The API will not call its callback
   until it has a compositor frame; on a document that cannot produce one,
   that wait used to be the browser's whole fallback budget. */
export const VT_BUDGET = 90;

/* The transition currently running, so a second route change during it can stop
   it first. Leaving the old one live made the browser throw "Transition was
   skipped. New ViewTransition started" on a quick back/forward or two route
   taps - an uncaught error that the shell's error listener saved under
   cents-last-error. Skipping the old transition explicitly is the browser's own
   contract for starting a new one. */
let activeTransition = null;

/** Run an update inside a View Transition when the browser supports it,
 *  with an instant fallback when it does not or motion is reduced. */
export function withViewTransition(update, fallback) {
  const instant = typeof fallback === 'function' ? fallback : update;
  if (typeof document === 'undefined' || typeof document.startViewTransition !== 'function' || prefersReducedMotion()) {
    instant();
    return false;
  }
  let ran = false;
  const runOnce = () => {
    if (ran) return;
    ran = true;
    update();
  };
  try {
    if (activeTransition) {
      try { activeTransition.skipTransition(); } catch (e) { /* already done */ }
      activeTransition = null;
    }
    const transition = document.startViewTransition(runOnce);
    activeTransition = transition;
    const timer = setTimeout(() => {
      if (ran) return;
      // No frame was captured inside the budget: update now and skip.
      try { transition.skipTransition(); } catch (e) { /* nothing to skip */ }
      runOnce();
    }, VT_BUDGET);
    const clear = () => {
      clearTimeout(timer);
      if (activeTransition === transition) activeTransition = null;
    };
    if (transition && transition.finished && typeof transition.finished.then === 'function') {
      transition.finished.then(clear, clear);
    } else {
      clear();
    }
    return true;
  } catch (e) {
    runOnce();
    return false;
  }
}

/* ---------- count-up ---------- */

/** Split formatted text into its non-numeric prefix, number and suffix.
 *  Returns null when the text holds no finite number. */
export function countUpParts(text) {
  const rawText = String(text == null ? '' : text).trim();
  const m = /^([^\d]*?)(\d[\d,]*(?:\.\d+)?)(.*)$/.exec(rawText);
  if (!m) return null;
  const raw = m[2];
  const value = Number(raw.replace(/,/g, ''));
  if (!Number.isFinite(value)) return null;
  return {
    prefix: m[1],
    value,
    suffix: m[3],
    decimals: raw.includes('.') ? raw.split('.')[1].length : 0,
    grouped: raw.includes(','),
  };
}

/** The text at progress k (0..1) for a counted value. */
export function countUpFrame(parts, k) {
  const v = parts.value * k;
  const body = parts.grouped
    ? v.toLocaleString('en-GB', { minimumFractionDigits: parts.decimals, maximumFractionDigits: parts.decimals })
    : v.toFixed(parts.decimals);
  return parts.prefix + body + parts.suffix;
}

const _countedKeys = new Set();

function runCountUp(el, key, duration) {
  if (_countedKeys.has(key) || el.dataset.counted === 'true') return;
  const original = el.textContent;
  const parts = countUpParts(original);
  _countedKeys.add(key);
  el.dataset.counted = 'true';
  // Anti-slop rule 15: first sight arrives at its exact figure; counting only
  // follows a reader action that changed it.
  if (!_userActed || !parts) return;
  const live = el.closest('[aria-live], [role="status"], [role="alert"], [role="log"]');
  if (live) live.setAttribute('aria-busy', 'true');
  const finish = () => {
    el.textContent = original;
    if (live) live.removeAttribute('aria-busy');
  };
  if (prefersReducedMotion() || typeof requestAnimationFrame !== 'function') { finish(); return; }
  const started = performance.now();
  const step = () => {
    const k = Math.min(1, (performance.now() - started) / duration);
    if (k >= 1) { finish(); return; }
    const eased = 1 - Math.pow(1 - k, 3);
    el.textContent = countUpFrame(parts, eased);
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

/** Count up every `.countup` figure once, when it first enters the view. */
export function initCountUps(root, { duration = 520 } = {}) {
  if (!root || typeof root.querySelectorAll !== 'function') return;
  const els = [...root.querySelectorAll('.countup')];
  for (const el of els) {
    const key = el.getAttribute('data-countup-key') || (el.className + '|' + el.textContent.trim());
    if (_countedKeys.has(key) || el.dataset.counted === 'true') { el.dataset.counted = 'true'; continue; }
    const start = () => runCountUp(el, key, duration);
    if (prefersReducedMotion() || typeof requestAnimationFrame !== 'function' || !('IntersectionObserver' in window)) {
      start();
      continue;
    }
    const io = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        io.disconnect();
        start();
      }
    }, { threshold: 0.2 });
    io.observe(el);
  }
}

/* ---------- scroll reveal ---------- */

/** Fade and slide below-the-fold cards in once, then clear the classes. */
export function initScrollReveal(root) {
  if (!root || prefersReducedMotion() || !('IntersectionObserver' in window)) return;
  const cards = [...root.querySelectorAll('.card')].filter((el) => {
    if (el.closest('.motion-reveal')) return false;
    if (el.closest('.modal-bg, .modal, .menu-panel, .toast-host, .menu-backdrop')) return false;
    return true;
  });
  if (!cards.length) return;
  const io = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const el = entry.target;
      if (!entry.isIntersecting) {
        // Below the fold: hide it only once the observer has answered, so the
        // render task never forces a layout read to classify cards.
        if (!el.classList.contains('motion-reveal')) el.classList.add('motion-reveal');
        continue;
      }
      io.unobserve(el);
      if (!el.classList.contains('motion-reveal')) continue;
      el.classList.add('is-revealed');
      let done = false;
      const cleanup = () => {
        if (done) return;
        done = true;
        el.classList.remove('motion-reveal', 'is-revealed');
        el.removeEventListener('transitionend', onEnd);
      };
      const onEnd = (ev) => { if (ev.target === el && ev.propertyName === 'opacity') cleanup(); };
      el.addEventListener('transitionend', onEnd);
      setTimeout(cleanup, 900);
    }
  }, { threshold: 0.08, rootMargin: '0px 0px -6% 0px' });
  for (const el of cards) io.observe(el);
}

/* ---------- chart growth ---------- */

const _grownKeys = new Set();

/** Grow bars, rings and progress meters once on first paint. Builders mark
 *  the elements with data-grow, inside a data-grow-key container. */
export function initChartGrowth(root) {
  if (!root || prefersReducedMotion()) return;
  const groups = new Map();
  for (const el of root.querySelectorAll('[data-grow]')) {
    const holder = el.closest('[data-grow-key]');
    const key = (holder && holder.getAttribute('data-grow-key')) || el.getAttribute('data-grow-key');
    if (!key || _grownKeys.has(key)) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(el);
  }
  for (const [key, els] of groups) {
    _grownKeys.add(key);
    for (const el of els) {
      const kind = el.getAttribute('data-grow');
      if (kind === 'ring') {
        const target = Number(el.getAttribute('stroke-dashoffset') || 0);
        const dash = Number((el.getAttribute('stroke-dasharray') || '').trim().split(/[\s,]+/)[0]);
        if (!Number.isFinite(dash) || !Number.isFinite(target)) continue;
        el.style.transition = 'none';
        el.style.strokeDashoffset = String(dash);
        // Paint the start offset on one frame, then let the CSS transition run
        // on the next, without a synchronous layout read in the render task.
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            el.style.transition = '';
            el.style.strokeDashoffset = String(target);
          });
        });
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          el.style.strokeDashoffset = '';
          el.removeAttribute('data-grow');
        };
        el.addEventListener('transitionend', finish, { once: true });
        setTimeout(finish, 900);
        continue;
      }
      const cls = kind === 'bar-x' ? 'grow-bar-x' : 'grow-bar';
      el.classList.add(cls);
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        el.classList.remove('grow-bar', 'grow-bar-x');
        el.removeAttribute('data-grow');
      };
      el.addEventListener('animationend', finish, { once: true });
      setTimeout(finish, 900);
    }
  }
}

/** Run every motion initialiser after a screen has been mounted. Scroll reveal
 *  runs once per route arrival: a same-route repaint (a delete, filter, edit)
 *  marks the screen data-no-reveal so cards already on screen do not fade and
 *  slide again. */
export function initScreenMotion(root) {
  if (!root) return;
  initCountUps(root);
  if (!_userActed) return;
  if (!root || root.dataset.noReveal !== '1') initScrollReveal(root);
  initChartGrowth(root);
}
