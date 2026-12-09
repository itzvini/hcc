// The site's motion layer. One module, so every page moves the same way.
//
// Each export answers one rule of the club's motion standard:
//
//   morph()        shared element transition. A page, a card or a picture animates into
//                  its next state through the View Transitions API.
//   growFrom()     origin awareness. A panel grows out of the point you tapped.
//   roll()         rolling numbers. Only the digits that changed roll, up or down.
//   rollIn()       the same, rolling up from zero the first time a figure shows.
//   revealNew()    staggering. New items in a list rise in one after another; items
//                  already on screen stay still when the list repaints.
//   busy()         morph. The button itself becomes the spinner, then a tick or a shake.
//   celebrate()    exaggeration and peak-end. A burst of club colours at the moment that
//                  matters, so the last thing you see is the best.
//   flyTo()        change blindness. The thing you just got flies to where it now lives.
//   shake()        exaggerated feedback for a refusal.
//   sheet()        fling and rubber banding. Drag a sheet: past its end it stretches and
//                  springs back; a quick flick closes it even if it barely moved.
//   steps()        labour illusion. Shows the work, one check after another, while you wait.
//
// The module also wires three things for the whole page as soon as it loads:
//
//   press          squash and stretch, anticipation and interruptible motion. Every button
//                  squashes under the finger and springs back with a little overshoot when
//                  it fires. Slide off before you let go and it settles without firing:
//                  you changed your mind, and the button shows it.
//   carousels      scroll snap. Every horizontal card row locks on a whole card; a mouse
//                  can drag it, fling it, and pull past its ends.
//   pointer origin where the last tap landed, for growFrom().
//
// Every effect here is transform and opacity only, and every one stands still under
// prefers-reduced-motion: the state still changes, it just doesn't travel.

const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
export const reduced = () => mq.matches;

const EASE_OUT = 'cubic-bezier(.2,.8,.2,1)';
const EASE_SPRING = 'cubic-bezier(.34,1.56,.64,1)';   // a small overshoot, then settle

// ---------------------------------------------------------------------------------------
// Pointer origin
// ---------------------------------------------------------------------------------------

let lastPoint = null;
addEventListener('pointerdown', e => {
  lastPoint = { x: e.clientX, y: e.clientY, at: performance.now() };
}, { capture: true, passive: true });
// A keyboard press has no pointer: the focused control is the origin.
addEventListener('keydown', e => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const r = document.activeElement?.getBoundingClientRect?.();
  if (r && r.width) lastPoint = { x: r.left + r.width / 2, y: r.top + r.height / 2, at: performance.now() };
}, true);

/** Where the last tap or key press landed, if it was recent enough to have caused this. */
export function lastPointer(maxAge = 1200) {
  return lastPoint && performance.now() - lastPoint.at < maxAge ? lastPoint : null;
}

// ---------------------------------------------------------------------------------------
// Shared element and page transitions
// ---------------------------------------------------------------------------------------

const canMorph = typeof document.startViewTransition === 'function';
let current = null;
let live = null;   // the running morph, for a tap that lands mid-flight (see below)
const CSS_NAMED = '.page-tabs';   // named in css/motion.css rather than by morph()

/**
 * Run `update` inside a view transition.
 *
 *   kind   'page' | 'sub' | 'modal' | 'view', published on <html data-vt> for the CSS
 *   dir    'forward' | 'back', published on <html data-vt-dir>
 *   share  [[element, name], ...] named before the old state is captured, unnamed after
 *   to     () => [[element, name], ...] named once the update has run, for the new state
 *
 * Without the API, or under reduced motion, `update` just runs. A transition started
 * while another plays skips the first: motion never queues behind motion.
 */
export function morph(update, { kind = 'view', dir = '', share = [], to = null } = {}) {
  if (!canMorph || reduced() || document.hidden) { update(); return null; }
  const root = document.documentElement;
  const named = [];
  const name = (el, n) => { if (el && n) { el.style.viewTransitionName = n; named.push(el); } };
  // Each name's box in the old state, and the element that carries it in the new one.
  const ctx = { old: new Map(), finals: new Map(), up: false };
  share.forEach(([el, n]) => { name(el, n); if (el && n) ctx.old.set(n, el.getBoundingClientRect()); });
  document.querySelectorAll(CSS_NAMED).forEach(el => {
    const n = getComputedStyle(el).viewTransitionName;
    if (n && n !== 'none') { ctx.old.set(n, el.getBoundingClientRect()); ctx.finals.set(n, el); }
  });
  root.dataset.vt = kind;
  if (dir) root.dataset.vtDir = dir; else delete root.dataset.vtDir;
  let vt;
  try {
    vt = document.startViewTransition(() => {
      share.forEach(([el]) => { if (el) el.style.viewTransitionName = ''; });
      update();
      if (to) (to() || []).forEach(([el, n]) => { name(el, n); if (el && n) ctx.finals.set(n, el); });
    });
  } catch {
    share.forEach(([el]) => { if (el) el.style.viewTransitionName = ''; });
    update();
    return null;
  }
  current = vt;
  live = ctx;
  // A transition is never allowed to make anyone wait: on a slow device a heavy page can
  // stretch one well past its 300ms, and the page takes no taps while it plays.
  const guard = setTimeout(() => { try { vt.skipTransition(); } catch { /* already over */ } }, 650);
  const done = () => {
    clearTimeout(guard);
    named.forEach(el => { el.style.viewTransitionName = ''; });
    if (current === vt) { delete root.dataset.vt; delete root.dataset.vtDir; current = null; live = null; }
  };
  vt.finished.then(done, done);
  // A duplicate name or a hidden tab makes the browser skip; the update still ran.
  vt.ready.then(() => { ctx.up = true; }, () => {});
  return vt;
}

/** True while a view transition is playing (used to keep loaders out of its way). */
export const morphing = () => !!current;

// Interruptible motion: a tap or a key during a transition ends it on the spot. Chromium
// hit-tests the transition's overlay as <html> (pointer-events on ::view-transition doesn't
// change that), so the tap that ended it would otherwise be lost. Once the overlay is gone
// it's replayed, as long as the finger didn't move.
//
// Replayed where it was aimed. A tap on something in flight (the nav sliding up as a page
// switch scrolls, a tile growing into its detail) goes to the same spot on that thing's
// final box, not to whatever ends up under the finger. Anywhere else it lands as it fell.
// (<body> carries data-tab, so the list names tappable things only, never bare attributes.)
const TAPPABLE = 'a[href], button, [role="button"], [role="tab"], summary, label, [data-goto]';

function inFlightAt(x, y) {
  const ctx = live;
  if (!ctx) return null;
  let best = null;
  for (const n of new Set([...ctx.old.keys(), ...ctx.finals.keys()])) {
    let p, w, h;
    if (ctx.up) {
      // The overlay is up: read where the group is drawn right now.
      const g = getComputedStyle(document.documentElement, `::view-transition-group(${n})`);
      w = parseFloat(g.width); h = parseFloat(g.height);
      if (!(w > 0 && h > 0)) continue;
      try {
        const [ox = 0, oy = 0] = g.transformOrigin.split(' ').map(parseFloat);
        const m = new DOMMatrix().translate(ox, oy)
          .multiply(new DOMMatrix(g.transform === 'none' ? undefined : g.transform))
          .translate(-ox, -oy);
        p = m.inverse().transformPoint(new DOMPoint(x, y));
      } catch { continue; }
    } else {
      // Not yet: the screen still shows the old frame, so things are where they were.
      const r = ctx.old.get(n);
      if (!r) continue;
      w = r.width; h = r.height;
      if (!(w > 0 && h > 0)) continue;
      p = { x: x - r.left, y: y - r.top };
    }
    if (p.x < 0 || p.y < 0 || p.x > w || p.y > h) continue;
    // The biggest box wins: the nav over the pill inside it, the card over its picture.
    if (!best || w * h > best.area) best = { name: n, fx: p.x / w, fy: p.y / h, area: w * h };
  }
  // The element is looked up at replay time: a tap before the update ran has no new one yet.
  return best && { el: () => ctx.finals.get(best.name), fx: best.fx, fy: best.fy };
}

function replayTap(x, y, aim, tries) {
  requestAnimationFrame(() => {
    if (current) return;   // another transition began: that tap already did something
    let px = x, py = y;
    const target = aim?.el();
    if (target?.isConnected) {
      const r = target.getBoundingClientRect();
      if (r.width && r.height) { px = r.left + aim.fx * r.width; py = r.top + aim.fy * r.height; }
    }
    const el = document.elementFromPoint(px, py)?.closest(TAPPABLE);
    if (el) { if (!el.disabled) el.click(); return; }
    // The page under the finger can take a frame or two to settle after the skip.
    if (tries > 1) replayTap(x, y, aim, tries - 1);
  });
}
addEventListener('pointerdown', e => {
  const vt = current;
  if (!vt) return;
  const lost = e.target === document.documentElement && e.button === 0;
  const x = e.clientX, y = e.clientY;
  // Read where things are drawn before the skip takes the overlay away.
  let aim = null;
  if (lost) try { aim = inFlightAt(x, y); } catch { /* no overlay to read */ }
  try { vt.skipTransition(); } catch { /* already over */ }
  if (!lost) return;
  addEventListener('pointerup', up => {
    if (Math.hypot(up.clientX - x, up.clientY - y) > 10) return;
    vt.finished.catch(() => {}).then(() => replayTap(x, y, aim, 3));
  }, { once: true, capture: true });
}, { capture: true, passive: true });
addEventListener('keydown', () => { try { current?.skipTransition(); } catch { /* already over */ } }, true);

// ---------------------------------------------------------------------------------------
// Origin awareness
// ---------------------------------------------------------------------------------------

/**
 * Grow `el` out of the point that opened it: the last tap, a source element's centre, or
 * the element's own centre when neither is known. Uses the individual `scale` and
 * `translate` properties so it never fights a transform the element already has.
 */
export function growFrom(el, from = null, { duration = 320 } = {}) {
  if (!el || reduced()) return null;
  const r = el.getBoundingClientRect();
  if (!r.width || !r.height) return null;
  let p = from instanceof Element ? centre(from) : from || lastPointer();
  if (!p) p = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  el.style.transformOrigin = `${p.x - r.left}px ${p.y - r.top}px`;
  const a = el.animate([
    { scale: '.55', opacity: 0 },
    { scale: '1.012', opacity: 1, offset: .72 },
    { scale: '1', opacity: 1 },
  ], { duration, easing: EASE_OUT });
  a.finished.then(() => { el.style.transformOrigin = ''; }, () => {});
  return a;
}

/** The reverse of growFrom: shrink back toward a point, then resolve. */
export function shrinkTo(el, to = null, { duration = 200 } = {}) {
  if (!el || reduced()) return Promise.resolve();
  const r = el.getBoundingClientRect();
  if (!r.width) return Promise.resolve();
  const p = to instanceof Element ? centre(to) : to || lastPointer() || { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  el.style.transformOrigin = `${p.x - r.left}px ${p.y - r.top}px`;
  const a = el.animate([{ scale: '1', opacity: 1 }, { scale: '.6', opacity: 0 }],
    { duration, easing: 'cubic-bezier(.4,0,1,1)', fill: 'forwards' });
  return a.finished.then(() => a, () => a);
}

function centre(el) {
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

// ---------------------------------------------------------------------------------------
// Rolling numbers
// ---------------------------------------------------------------------------------------

const rolling = new WeakMap();
const digitsOf = s => Number(String(s).replace(/[^\d.-]/g, '')) || 0;

/**
 * Set `el`'s text to `text`, rolling only the characters that changed. A rise rolls up,
 * a fall rolls down, and the change runs right to left the way an odometer carries.
 * Screen readers hear the plain value; the rolling copy is hidden from them.
 */
export function roll(el, text, { from = null, stagger = 34, duration = 460 } = {}) {
  if (!el) return;
  text = String(text);
  const prev = from ?? (el.dataset.rollText ?? el.textContent);
  el.dataset.rollText = text;
  el.classList.add('rolls');
  rolling.get(el)?.forEach(a => a.cancel());
  rolling.delete(el);
  if (prev === text || reduced() || !el.isConnected || document.hidden) { el.textContent = text; return; }

  const up = digitsOf(text) >= digitsOf(prev);
  const len = Math.max(prev.length, text.length);
  const a = prev.padStart(len, ' ');   // figure spaces keep the columns aligned right
  const b = text.padStart(len, ' ');
  const sr = document.createElement('span');
  sr.className = 'roll-sr';
  sr.textContent = text;
  const shown = document.createElement('span');
  shown.className = 'roll';
  shown.setAttribute('aria-hidden', 'true');
  const anims = [];
  let changed = 0;
  for (let i = len - 1; i >= 0; i--) {
    const oldCh = a[i], newCh = b[i];
    const col = document.createElement('span');
    col.className = 'roll-c';
    const n = document.createElement('span');
    n.className = 'roll-n';
    n.textContent = newCh === ' ' ? '' : newCh;
    col.append(n);
    if (oldCh !== newCh) {
      const o = document.createElement('span');
      o.className = 'roll-o';
      o.textContent = oldCh === ' ' ? '' : oldCh;
      col.append(o);
      const delay = changed++ * stagger;
      const opts = { duration, delay, easing: EASE_SPRING, fill: 'backwards' };
      anims.push(n.animate([{ translate: `0 ${up ? 100 : -100}%`, opacity: 0 }, { translate: '0 0', opacity: 1 }], opts));
      anims.push(o.animate([{ translate: '0 0', opacity: 1 }, { translate: `0 ${up ? -100 : 100}%`, opacity: 0 }],
        { duration: duration * .8, delay, easing: EASE_OUT, fill: 'forwards' }));
    }
    shown.prepend(col);
  }
  el.replaceChildren(sr, shown);
  rolling.set(el, anims);
  Promise.all(anims.map(x => x.finished)).then(() => {
    if (rolling.get(el) !== anims) return;
    rolling.delete(el);
    // Someone else rewrote the figure mid-roll (a language switch): theirs stands.
    if (shown.parentNode === el) el.textContent = text;
  }, () => {});
}

/** First appearance: roll every digit up from zero, as if the counter just switched on. */
export function rollIn(el, text, opts = {}) {
  text = String(text);
  roll(el, text, { from: text.replace(/\d/g, '0'), stagger: 55, duration: 720, ...opts });
}

// Figures that live in views rebuilt with innerHTML: the element is new on every paint, so
// the last value shown is remembered here by name.
const lastShown = new Map();

/**
 * Show `text` in a freshly painted `el`. The first time `key` is seen it rolls up from
 * zero; after that only the digits that differ from what was last shown under `key` roll,
 * and a repaint with the same figure moves nothing.
 */
export function rollTo(el, text, key) {
  if (!el) return;
  text = String(text);
  if (key && lastShown.has(key)) {
    const prev = lastShown.get(key);
    lastShown.set(key, text);
    roll(el, text, { from: prev });
    return;
  }
  if (key) lastShown.set(key, text);
  if (/[1-9]/.test(text)) rollIn(el, text); else { el.textContent = text; el.dataset.rollText = text; }
}

// ---------------------------------------------------------------------------------------
// Staggering
// ---------------------------------------------------------------------------------------

const seenById = new Map();      // lists whose container gets replaced on repaint
const seenByEl = new WeakMap();  // lists whose container stays

/**
 * Rise in the items of `container` (matched by `selector`) that weren't there last time,
 * one after another. `key` names each item, so a repaint that rebuilds the same items
 * moves nothing: only a new page of results, a new filter or a first load staggers.
 */
export function revealNew(container, selector, key = el => el.dataset.key || el.textContent, { step = 32, max = 14, id = null } = {}) {
  if (!container) return;
  const items = [...container.querySelectorAll(selector)];
  // `id` remembers the list across repaints that replace the container element itself.
  const store = id ? seenById : seenByEl;
  const memo = id || container;
  const before = store.get(memo) || new Set();
  const now = new Set();
  let n = 0;
  items.forEach(el => {
    const k = key(el);
    now.add(k);
    if (before.has(k) || reduced()) return;
    const r = el.getBoundingClientRect();
    if (r.top > innerHeight + 40 || r.bottom < -40) return;   // off screen: nothing to see
    el.animate([
      { opacity: 0, translate: '0 14px', scale: '.97' },
      { opacity: 1, translate: '0 0', scale: '1' },
    ], { duration: 420, delay: Math.min(n++, max) * step, easing: EASE_OUT, fill: 'backwards' });
  });
  store.set(memo, now);
}

/** Stagger a container's children in once, now (a panel opening, a section arriving). */
export function stagger(els, { step = 45, max = 8, distance = 16 } = {}) {
  if (reduced()) return;
  [...els].forEach((el, i) => {
    if (!el.getClientRects().length) return;
    el.animate([
      { opacity: 0, translate: `0 ${distance}px` },
      { opacity: 1, translate: '0 0' },
    ], { duration: 460, delay: Math.min(i, max) * step, easing: EASE_OUT, fill: 'backwards' });
  });
}

// ---------------------------------------------------------------------------------------
// Morph: the button becomes the spinner
// ---------------------------------------------------------------------------------------

/**
 * Turn `btn` into its own spinner while `on`, keeping its place in the layout. Finish with
 * `result: 'ok'` for a tick that pops, or `'fail'` for a shake, before the label returns.
 * Buttons a module rebuilds while busy get the same look from the `is-busy` class.
 */
export function busy(btn, on, { result = null } = {}) {
  if (!btn) return;
  btn.classList.add('morph-btn');
  if (!btn.querySelector(':scope > .morph-spin')) {
    const s = document.createElement('span');
    s.className = 'morph-spin';
    s.setAttribute('aria-hidden', 'true');
    btn.append(s);
  }
  if (on) {
    // The circle it shrinks to is as tall as the button, whatever the button.
    btn.style.setProperty('--morph-half', `${Math.round(btn.offsetHeight / 2) || 23}px`);
    btn.classList.remove('is-ok', 'is-fail', 'is-growing');
    btn.classList.add('is-busy');
    btn.setAttribute('aria-busy', 'true');
    return;
  }
  btn.removeAttribute('aria-busy');
  const open = () => {
    btn.classList.remove('is-busy', 'is-ok', 'is-fail');
    btn.classList.add('is-growing');
    setTimeout(() => btn.classList.remove('is-growing'), 320);
  };
  if (!result) { open(); return; }
  btn.classList.add(result === 'ok' ? 'is-ok' : 'is-fail');
  if (result === 'fail') shake(btn);
  setTimeout(open, result === 'ok' ? 900 : 380);
}

/** A refusal, said with the whole element: a short exaggerated shake. */
export function shake(el) {
  if (!el || reduced()) return;
  el.animate([
    { translate: '0 0' }, { translate: '-7px 0' }, { translate: '6px 0' },
    { translate: '-4px 0' }, { translate: '2px 0' }, { translate: '0 0' },
  ], { duration: 420, easing: 'ease-out' });
}

/** A pop that says "this changed": up past full size, back under, then home. */
export function pop(el, amount = 1.14) {
  if (!el || reduced()) return;
  el.animate([
    { scale: '1' },
    { scale: `${amount} ${2 - amount}`, offset: .3 },
    { scale: `${2 - amount * .97} ${amount * .97}`, offset: .55 },
    { scale: '1' },
  ], { duration: 520, easing: 'ease-out' });
}

// ---------------------------------------------------------------------------------------
// Exaggeration and peak-end: the celebration
// ---------------------------------------------------------------------------------------

const PARTY = ['var(--hr-primary)', 'var(--hr-secondary)', 'var(--hr-banana)', '#FF5B95', '#0DA6FC'];

/**
 * A burst of club colour out of `anchor` (an element or a point): confetti that falls
 * with weight, a ring that rings out, and the anchor itself popping. Kept for the moments
 * people remember: a vote cast, a purchase landed, an application in.
 */
export function celebrate(anchor, { count = 26, colors = PARTY, ring = true, popAnchor = true } = {}) {
  if (!anchor || reduced()) return;
  const p = anchor instanceof Element ? centre(anchor) : anchor;
  if (anchor instanceof Element && popAnchor) pop(anchor, 1.08);
  const layer = document.createElement('div');
  layer.className = 'fx-layer';
  layer.setAttribute('aria-hidden', 'true');
  document.body.append(layer);
  const anims = [];
  if (ring) {
    const r = document.createElement('i');
    r.className = 'fx-ring';
    r.style.left = `${p.x}px`; r.style.top = `${p.y}px`;
    layer.append(r);
    anims.push(r.animate([{ scale: '.2', opacity: .9 }, { scale: '3.2', opacity: 0 }],
      { duration: 700, easing: 'cubic-bezier(.1,.7,.3,1)', fill: 'forwards' }));
  }
  for (let i = 0; i < count; i++) {
    const bit = document.createElement('i');
    bit.className = `fx-bit${i % 3 === 0 ? ' is-dot' : i % 3 === 1 ? ' is-strip' : ''}`;
    bit.style.left = `${p.x}px`; bit.style.top = `${p.y}px`;
    bit.style.background = colors[i % colors.length];
    layer.append(bit);
    const ang = (Math.PI * 2 * i) / count + (Math.random() - .5) * .6;
    const v = 70 + Math.random() * 110;
    const dx = Math.cos(ang) * v, dy = Math.sin(ang) * v - 40;
    const spin = (Math.random() - .5) * 720;
    anims.push(bit.animate([
      { translate: '0 0', rotate: '0deg', scale: '.4', opacity: 1 },
      { translate: `${dx}px ${dy}px`, rotate: `${spin * .6}deg`, scale: '1', opacity: 1, offset: .45 },
      { translate: `${dx * 1.15}px ${dy + 120}px`, rotate: `${spin}deg`, scale: '.8', opacity: 0 },
    ], { duration: 950 + Math.random() * 450, easing: 'cubic-bezier(.15,.7,.4,1)', fill: 'forwards' }));
  }
  Promise.all(anims.map(a => a.finished)).finally(() => layer.remove());
}

// ---------------------------------------------------------------------------------------
// Change blindness: fly it to where it lives now
// ---------------------------------------------------------------------------------------

/**
 * Fly a copy of `source` (usually a picture) along an arc into `target`, after a small
 * lift to wind up. The target squashes as it lands and its badge, if any, pops. Resolves
 * when it has landed.
 */
export function flyTo(source, target, { size = 56 } = {}) {
  if (!source || !target || reduced()) return Promise.resolve();
  const a = source.getBoundingClientRect();
  const b = target.getBoundingClientRect();
  if (!a.width || !b.width) return Promise.resolve();
  const ghost = document.createElement('div');
  ghost.className = 'fx-fly';
  ghost.setAttribute('aria-hidden', 'true');
  const img = source.tagName === 'IMG' ? source : source.querySelector('img');
  if (img?.currentSrc || img?.src) {
    const im = document.createElement('img');
    im.src = img.currentSrc || img.src;
    im.alt = '';
    ghost.append(im);
  }
  const s = Math.min(a.width, a.height, 220);
  Object.assign(ghost.style, { left: `${a.left + a.width / 2 - s / 2}px`, top: `${a.top + a.height / 2 - s / 2}px`, width: `${s}px`, height: `${s}px` });
  document.body.append(ghost);
  const dx = b.left + b.width / 2 - (a.left + a.width / 2);
  const dy = b.top + b.height / 2 - (a.top + a.height / 2);
  const end = size / s;
  const lift = Math.min(-60, dy * .5 - 90);   // arc over, never a straight slide
  const fly = ghost.animate([
    { translate: '0 0', scale: '1', opacity: 1 },
    { translate: '0 -10px', scale: '1.06', opacity: 1, offset: .14 },                 // wind-up
    { translate: `${dx * .45}px ${lift}px`, scale: `${(1 + end) / 2}`, opacity: 1, offset: .55 },
    { translate: `${dx}px ${dy}px`, scale: `${end * .6}`, opacity: .85 },
  ], { duration: 820, easing: 'cubic-bezier(.45,0,.25,1)', fill: 'forwards' });
  return fly.finished.then(() => {
    ghost.remove();
    target.animate([
      { scale: '1' }, { scale: '1.22 .82' }, { scale: '.92 1.1' }, { scale: '1.04 .98' }, { scale: '1' },
    ], { duration: 520, easing: 'ease-out' });
    const t = target.getBoundingClientRect();
    const halo = document.createElement('i');
    halo.className = 'fx-land';
    Object.assign(halo.style, { left: `${t.left - 4}px`, top: `${t.top - 4}px`, width: `${t.width + 8}px`, height: `${t.height + 8}px` });
    document.body.append(halo);
    halo.animate([{ scale: '.6', opacity: .9 }, { scale: '1.9', opacity: 0 }],
      { duration: 620, easing: EASE_OUT }).finished.finally(() => halo.remove());
  }, () => ghost.remove());
}

// ---------------------------------------------------------------------------------------
// Labour illusion
// ---------------------------------------------------------------------------------------

/**
 * Show the work: tick through `labels` one by one inside `el` while `promise` runs. Each
 * step shows for at least `min` ms so the checks can be read, but never holds up an
 * answer that's already in for more than one more step. Resolves with the promise's value.
 */
export async function steps(el, labels, promise, { min = 380, esc = s => s } = {}) {
  if (!el) return promise;
  let settled = false;
  promise.then(() => { settled = true; }, () => { settled = true; });
  const row = (label, state) => `<li class="fx-step is-${state}"><span class="fx-step-ico" aria-hidden="true"></span><span>${esc(label)}</span></li>`;
  el.innerHTML = `<ol class="fx-steps" role="status" aria-live="polite"></ol>`;
  const list = el.firstElementChild;
  for (let i = 0; i < labels.length; i++) {
    list.insertAdjacentHTML('beforeend', row(labels[i], 'doing'));
    const li = list.lastElementChild;
    const wait = new Promise(r => setTimeout(r, reduced() ? 0 : min));
    // The last step stays "doing" until the real answer lands.
    await (i === labels.length - 1 ? Promise.all([wait, promise.catch(() => {})]) : wait);
    li.classList.replace('is-doing', 'is-done');
    if (settled && i < labels.length - 2) min = Math.min(min, 160);   // answer's in: hurry
  }
  return promise;
}

// ---------------------------------------------------------------------------------------
// Fling and rubber banding: draggable sheets
// ---------------------------------------------------------------------------------------

/**
 * Make `card` a sheet you can drag closed toward `dir` ('down' for a bottom sheet, 'up'
 * for one that drops from the top). Dragging the wrong way rubber-bands: it moves less
 * the further you pull and springs back. Let go past a third of its size, or flick it
 * faster than half a pixel per millisecond, and `onClose` runs, however little it moved.
 * Content that scrolls keeps its scroll: a drag only takes over once that scroll sits at
 * its edge. Returns a function that removes the gesture.
 */
export function sheet(card, { dir = 'down', onClose, enabled = () => true } = {}) {
  if (!card) return () => {};
  const sign = dir === 'down' ? 1 : -1;
  let g = null;      // the gesture in progress

  const scrollerIn = t => {
    for (let n = t; n && n !== card.parentElement; n = n.parentElement) {
      if (n.scrollHeight > n.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(n).overflowY)) return n;
    }
    return null;
  };
  // The further past the end, the less it gives: it never comes loose.
  const rubber = d => Math.sign(d) * 70 * (1 - Math.exp(-Math.abs(d) / 70));

  function begin(x, y, target) {
    if (!enabled() || reduced()) return;
    if (target.closest('input, textarea, select, [contenteditable], .no-drag')) return;
    g = { x, y, t0: performance.now(), sc: scrollerIn(target), on: false, dy: 0, samples: [{ y, t: performance.now() }] };
  }
  // Returns true when the sheet owns this move (the caller then stops the page scrolling).
  function drag(x, y) {
    if (!g) return false;
    const dy = y - g.y;
    if (!g.on) {
      if (Math.abs(dy) < 7) return false;
      if (Math.abs(x - g.x) > Math.abs(dy)) { g = null; return false; }     // a sideways swipe
      const closing = dy * sign > 0;
      const sc = g.sc;
      const atEdge = !sc || (sign > 0 ? sc.scrollTop <= 0 : sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 1);
      if (closing ? !atEdge : !!sc) { g = null; return false; }            // the content scrolls instead
      g.on = true;
      g.y = y - Math.sign(dy) * 7;                                        // no jump at pickup
      card.getAnimations().forEach(a => a.cancel());                       // caught mid-flight
      card.classList.add('is-dragging');
    }
    const d = y - g.y;
    g.dy = d * sign >= 0 ? d : rubber(d);
    card.style.translate = `0 ${g.dy}px`;
    const now = performance.now();
    g.samples.push({ y, t: now });
    while (g.samples.length > 2 && now - g.samples[0].t > 90) g.samples.shift();
    return true;
  }
  function end() {
    const was = g;
    g = null;
    if (!was?.on) return;
    card.classList.remove('is-dragging');
    card.dataset.dragged = '1';
    setTimeout(() => { delete card.dataset.dragged; }, 0);
    // Speed over the last stretch, measured up to the moment of release: a finger that
    // stopped before letting go has no speed left, however fast it moved earlier.
    const now = performance.now();
    const l = was.samples[was.samples.length - 1];
    const f = was.samples.find(p => now - p.t <= 120) || was.samples[Math.max(0, was.samples.length - 2)];
    const v = (l.y - f.y) / Math.max(16, now - f.t);                        // px per ms
    const size = card.getBoundingClientRect().height || 1;
    const dy = was.dy;
    const toward = dy * sign;
    // A flick closes it even if it barely moved: quick and short counts, so does fast, and
    // so does a long slow pull past a third of the sheet.
    const flick = now - was.t0 < 260 && toward > 20;
    if (toward > 0 && (flick || v * sign > .45 || toward > size / 3)) {
      const travel = sign * (size + 48);
      const ms = Math.max(140, Math.min(300, Math.abs(travel - dy) / Math.max(1.2, Math.abs(v))));
      const a = card.animate([{ translate: `0 ${dy}px` }, { translate: `0 ${travel}px` }],
        { duration: ms, easing: 'cubic-bezier(.3,.6,.6,1)', fill: 'forwards' });
      card.style.translate = '';
      a.finished.then(() => { onClose?.(); requestAnimationFrame(() => a.cancel()); }, () => {});
      return;
    }
    // Not far enough, not fast enough: spring home with a little overshoot.
    card.style.translate = '';
    card.animate([{ translate: `0 ${dy}px` }, { translate: '0 0' }], { duration: 440, easing: EASE_SPRING });
  }

  const onTouchStart = e => { unTouch(); if (e.touches.length === 1) begin(e.touches[0].clientX, e.touches[0].clientY, e.target); if (g) holdTouch(e.target); };
  const onTouchMove = e => { if (g && e.touches.length === 1 && drag(e.touches[0].clientX, e.touches[0].clientY) && e.cancelable) e.preventDefault(); };
  const onTouchEnd = () => { unTouch(); end(); };
  // Touch events keep going to the element the finger landed on, even after a repaint takes
  // it out of the page, and from there they no longer reach the card: a drag caught by a
  // repaint would stick halfway. So that element hears the rest of the gesture too, and acts
  // only once it has left the card. (The card keeps its own non-passive touchmove: Chrome
  // decides at touchstart whether the moves can stop the page scrolling.)
  let touchEl = null;
  const lostMove = e => { if (!card.contains(touchEl)) onTouchMove(e); };
  const lostEnd = () => { if (!card.contains(touchEl)) onTouchEnd(); };
  function holdTouch(el) {
    touchEl = el;
    el.addEventListener('touchmove', lostMove, { passive: false });
    el.addEventListener('touchend', lostEnd, { passive: true });
    el.addEventListener('touchcancel', lostEnd, { passive: true });
  }
  function unTouch() {
    if (!touchEl) return;
    touchEl.removeEventListener('touchmove', lostMove);
    touchEl.removeEventListener('touchend', lostEnd);
    touchEl.removeEventListener('touchcancel', lostEnd);
    touchEl = null;
  }
  const onMouseDown = e => { if (e.pointerType === 'mouse' && e.button === 0) begin(e.clientX, e.clientY, e.target); };
  const onMouseMove = e => { if (e.pointerType === 'mouse' && g) drag(e.clientX, e.clientY); };
  const onMouseUp = e => { if (e.pointerType === 'mouse') end(); };
  // A drag must not finish as a click on whatever it started on (or on the backdrop).
  const onClick = e => { if (card.dataset.dragged) { e.stopPropagation(); e.preventDefault(); } };

  card.addEventListener('touchstart', onTouchStart, { passive: true });
  card.addEventListener('touchmove', onTouchMove, { passive: false });
  card.addEventListener('touchend', onTouchEnd, { passive: true });
  card.addEventListener('touchcancel', onTouchEnd, { passive: true });
  card.addEventListener('pointerdown', onMouseDown, { passive: true });
  addEventListener('pointermove', onMouseMove, { passive: true });
  addEventListener('pointerup', onMouseUp, { passive: true });
  card.addEventListener('click', onClick, true);
  return () => {
    card.removeEventListener('touchstart', onTouchStart);
    card.removeEventListener('touchmove', onTouchMove);
    card.removeEventListener('touchend', onTouchEnd);
    card.removeEventListener('touchcancel', onTouchEnd);
    unTouch();
    card.removeEventListener('pointerdown', onMouseDown);
    removeEventListener('pointermove', onMouseMove);
    removeEventListener('pointerup', onMouseUp);
    card.removeEventListener('click', onClick, true);
  };
}

// ---------------------------------------------------------------------------------------
// Press: squash, stretch, anticipation, and a press you can take back
// ---------------------------------------------------------------------------------------

// What counts as pressable. Scripted demo stages and the header pets move themselves.
const PRESSABLE = 'button, [role="button"], [role="tab"], a.btn, a[class*="-btn"], a[class*="-cta"], summary, label.ballot-opt, [data-goto], [data-subgoto]';
const NO_PRESS = '.gdemo-stage, .pet-wrap, [data-no-press], input, textarea, select';
const pressed = new WeakMap();

function squashFor(el) {
  const r = el.getBoundingClientRect();
  // Big targets give less: a card dips, a pill squashes.
  const k = Math.min(.07, 5 / Math.max(24, r.height));
  return { x: 1 - k * .55, y: 1 - k };
}

function pressDown(e) {
  if (e.button !== 0 || reduced()) return;
  const el = e.target.closest?.(PRESSABLE);
  if (!el || el.closest(NO_PRESS) || el.disabled || el.getAttribute('aria-disabled') === 'true' || el.classList.contains('is-busy')) return;
  const { x, y } = squashFor(el);
  pressed.get(el)?.cancel();
  const a = el.animate([{ scale: '1' }, { scale: `${x} ${y}` }],
    { duration: 110, easing: 'cubic-bezier(.3,0,.6,1)', fill: 'forwards' });
  pressed.set(el, a);
  let over = true;
  const leave = () => { over = false; settle(el, false); };
  const end = ev => {
    el.removeEventListener('pointerleave', leave);
    removeEventListener('pointerup', end, true);
    removeEventListener('pointercancel', end, true);
    if (!over) return;
    settle(el, ev.type === 'pointerup');
  };
  el.addEventListener('pointerleave', leave, { once: true });
  addEventListener('pointerup', end, true);
  addEventListener('pointercancel', end, true);
}

/** Let go: a press that fired springs past full size (stretch); one taken back just eases home. */
function settle(el, fired) {
  const held = pressed.get(el);
  const from = held ? getComputedStyle(el).scale : '1';
  held?.cancel();
  pressed.delete(el);
  const start = from === 'none' ? '1' : from;
  el.animate(fired
    ? [{ scale: start }, { scale: '1.035 1.05', offset: .45 }, { scale: '.995 .99', offset: .75 }, { scale: '1' }]
    : [{ scale: start }, { scale: '1' }],
  { duration: fired ? 380 : 220, easing: 'ease-out' });
}

// Keyboard presses get the same answer, inside 100ms of the key going down.
function keyPress(e) {
  if ((e.key !== 'Enter' && e.key !== ' ') || e.repeat || reduced()) return;
  const el = document.activeElement;
  if (!el?.matches?.(PRESSABLE) || el.closest(NO_PRESS) || el.disabled) return;
  const { x, y } = squashFor(el);
  el.animate([{ scale: '1' }, { scale: `${x} ${y}`, offset: .3 }, { scale: '1.03 1.04', offset: .65 }, { scale: '1' }],
    { duration: 360, easing: 'ease-out' });
}

// ---------------------------------------------------------------------------------------
// Carousels: snap, drag, fling, rubber band
// ---------------------------------------------------------------------------------------

/**
 * Give a horizontal card row the touch feel on a mouse: drag it, fling it, and pull past
 * its ends, where it stretches and springs back. Touch keeps the browser's own scrolling,
 * which already snaps (CSS) and already bounces. Returns a remover.
 */
export function carousel(row) {
  if (!row || row.dataset.carousel) return () => {};
  row.dataset.carousel = '1';
  let drag = null;
  function down(e) {
    if (e.pointerType !== 'mouse' || e.button !== 0) return;
    if (row.scrollWidth <= row.clientWidth + 1) return;
    drag = { x: e.clientX, left: row.scrollLeft, moved: false, samples: [{ x: e.clientX, t: performance.now() }], over: 0 };
  }
  function move(e) {
    if (!drag) return;
    const dx = e.clientX - drag.x;
    if (!drag.moved && Math.abs(dx) < 6) return;
    if (!drag.moved) {
      drag.moved = true;
      row.classList.add('is-dragging');
      row.setPointerCapture?.(e.pointerId);
    }
    const max = row.scrollWidth - row.clientWidth;
    const want = drag.left - dx;
    const clamped = Math.max(0, Math.min(max, want));
    row.scrollLeft = clamped;
    // Past an end: stretch, with less give the further it goes.
    const over = want - clamped;
    drag.over = over;
    const lim = 90;
    const give = -Math.sign(over) * lim * (1 - Math.exp(-Math.abs(over) / lim));
    row.style.translate = over ? `${give}px 0` : '';
    const now = performance.now();
    drag.samples.push({ x: e.clientX, t: now });
    while (drag.samples.length > 2 && now - drag.samples[0].t > 90) drag.samples.shift();
  }
  function up() {
    if (!drag) return;
    const d = drag;
    drag = null;
    row.classList.remove('is-dragging');
    if (!d.moved) return;
    row.dataset.dragged = '1';
    setTimeout(() => { delete row.dataset.dragged; }, 0);
    // Spring back from an overpull.
    if (row.style.translate) {
      const from = row.style.translate;
      row.style.translate = '';
      if (!reduced()) row.animate([{ translate: from }, { translate: '0 0' }], { duration: 480, easing: EASE_SPRING });
    }
    // Fling: carry the speed on, and let CSS snap land it on a whole card.
    const f = d.samples[0], l = d.samples[d.samples.length - 1];
    const v = l.t > f.t ? (l.x - f.x) / (l.t - f.t) : 0;
    row.scrollBy({ left: -v * 260, behavior: reduced() ? 'auto' : 'smooth' });
  }
  // A drag must not count as a click on the card it started on.
  function click(e) { if (row.dataset.dragged) { e.preventDefault(); e.stopPropagation(); } }
  row.addEventListener('pointerdown', down);
  row.addEventListener('pointermove', move);
  row.addEventListener('pointerup', up);
  row.addEventListener('pointercancel', up);
  row.addEventListener('click', click, true);
  row.addEventListener('dragstart', e => e.preventDefault());
  return () => {
    row.removeEventListener('pointerdown', down);
    row.removeEventListener('pointermove', move);
    row.removeEventListener('pointerup', up);
    row.removeEventListener('pointercancel', up);
    row.removeEventListener('click', click, true);
    delete row.dataset.carousel;
  };
}

// Rows that are carousels, wherever they render. They're found when they appear, so a
// module that paints one later needs no extra call.
const CAROUSELS = '.g2-road, .trade-mine-row, .poll-refs-track, .trade-chart-stats, .wt-nav.is-mkt';

function wireCarousels(rootEl = document) {
  rootEl.querySelectorAll?.(CAROUSELS).forEach(carousel);
}

// ---------------------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------------------

export function initMotion() {
  if (document.documentElement.dataset.motion) return;
  document.documentElement.dataset.motion = '1';
  addEventListener('pointerdown', pressDown, { passive: true });
  addEventListener('keydown', keyPress, true);
  wireCarousels();
  new MutationObserver(records => {
    for (const r of records) r.addedNodes.forEach(n => {
      if (n.nodeType !== 1) return;
      if (n.matches?.(CAROUSELS)) carousel(n);
      wireCarousels(n);
    });
  }).observe(document.body, { childList: true, subtree: true });
  // Dialogs open from where they were asked for, on every page (collections, traits,
  // polls): the one place they all pass through is showModal.
  const show = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal = function (...args) {
    const p = lastPointer();
    const out = show.apply(this, args);
    const card = this.querySelector(':scope > [class*="-card"], :scope > div') || this;
    if (!matchMedia('(max-width: 620px)').matches) growFrom(card, p);
    else card.animate?.([{ translate: '0 100%' }, { translate: '0 0' }], { duration: reduced() ? 0 : 380, easing: EASE_OUT });
    if (!this.dataset.sheet) {
      this.dataset.sheet = '1';
      sheet(this, { dir: 'down', enabled: () => matchMedia('(max-width: 620px)').matches, onClose: () => this.close() });
    }
    return out;
  };
}
