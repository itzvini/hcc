// The party feedback form, at /feedback. Guests reach it by link; the server decides who
// is a guest (lib/feedback.js) and sends the questions, so this file only has to make
// answering them feel like one more walk through the club.
//
// How it works on screen: one wide picture of the club, one canvas, one camera. Every
// question has a place in the club, and answering flies the camera to the next one. A
// slime stands on the question card and wears your answer as you slide along the scale.
// Answers save as you go, so closing the page loses nothing.
//
// The parts: STEPS (which question, where in the club), the scene (camera, pictures, snow
// and sparks on the canvas), the card (one question at a time), and the frame loop that
// moves the lot. Under prefers-reduced-motion nothing flies: places and faces just change.

import { t, getCurrentLang } from './i18n.js';
import { DISCORD_SVG } from './apply.js';
import { liveSlime, stillSlime, MOOD_COLORS } from './feedback-slime.js';

const app = () => document.getElementById('feedback-app');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fill = (key, vars) => Object.entries(vars).reduce((s, [k, v]) => s.split(`{${k}}`).join(v), t(key));
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const rnd = (a, b) => a + Math.random() * (b - a);
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const WORLD_URL = 'https://high.rs/world?id=6b2b214d1b0bd0c79abd66a2';
const ART = '/assets/feedback/';
const PARTY = ['#51FFA5', '#8561FF', '#FFF95F', '#FF5B95', '#5AD7E8'];

// Places in the club: x and y on the wide picture (2400 by 1700), then half the height the
// close-up shows, in world units. The wide picture has 25 pixels to a unit.
const BASE_W = 2400, BASE_H = 1700, UNIT = 25;
const TILES = {
  floor: [1200, 866, 9.5], deck: [1200, 785, 5.2], podium: [1200, 514, 4.6], door: [1200, 449, 3.6],
  sign: [1200, 285, 7.4], sofas: [857, 669, 7], gears: [638, 579, 4.4], totem: [1200, 1179, 3.6],
  store: [1431, 437, 3.3], whack: [2067, 1221, 3.6], dragon: [1200, 106, 8], hearth: [471, 1306, 7.6],
  sky: [163, 806, 9.5], pool: [1200, 1551, 6.4],
};
const WIDE = [1200, 800, 30];

// One screen each. `tile` is the close-up drawn there; `at` overrides where the camera
// stops; `mood` is the face the slime waits with when there's no scale to wear.
const STEPS = [
  { q: ['fun'], tile: 'floor' },
  { q: ['music'], tile: 'deck' },
  { q: ['hosts'], tile: 'podium' },
  { q: ['rooms'], tile: 'door', at: [1200, 490, 4.4] },
  { q: ['creature'], tile: 'sign', at: [1200, 292, 9.6] },
  { q: ['look'], at: [1200, 540, 23] },
  { q: ['calm'], tile: 'sofas' },
  { q: ['device'], tile: 'gears' },
  { q: ['fair'], tile: 'totem' },
  { q: ['gift'], tile: 'totem', at: [1200, 1160, 2.7] },
  { q: ['items'], tile: 'store', props: ['caramel', 'blackice', 'whiteout'] },
  { q: ['whack'], tile: 'whack' },
  { q: ['again'], tile: 'dragon' },
  { q: ['best'], at: [1200, 830, 15], tile: 'floor', mood: 3.4 },
  { q: ['work'], at: [700, 760, 13], mood: 1.7 },
  { q: ['next'], tile: 'hearth', mood: 3 },
  { q: ['when'], tile: 'sky', mood: 2.6 },
  { q: ['keep', 'change'], tile: 'pool', mood: 2.6 },
];

// A picture behind each choice, where the club has one that says it.
const PICS = {
  best: { music: 'deck', people: 'floor', whack: 'whack', prizes: 'totem', club: 'sign', dressup: 'store', items: 'combo-whiteout', hosts: 'podium' },
  next: { cozy: 'hearth', trivia: 'podium', games: 'whack', dressup: 'store', dj: 'deck', team: 'floor' },
};
// First and last hour of each part of the day, written the way the reader's language does.
const HOURS = { morning: [6, 11], afternoon: [12, 17], evening: [18, 23], night: [0, 5] };
function hours([from, to]) {
  try {
    const say = opts => new Intl.DateTimeFormat(getCurrentLang(), opts).formatRange(new Date(2026, 0, 1, from), new Date(2026, 0, 1, to, 59));
    const short = say({ hour: 'numeric' });                       // "6 – 11 AM", "06–11 Uhr"
    return /\p{L}/u.test(short) ? short : say({ hour: '2-digit', minute: '2-digit' });   // bare numbers read as a score
  } catch { return `${from}:00 – ${to}:59`; }
}

const ICONS = {
  music: '<path d="M9 18V6l11-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="17.5" cy="16" r="2.5"/>',
  people: '<circle cx="9" cy="8" r="3.2"/><path d="M3 20c0-3.6 2.7-6 6-6s6 2.4 6 6"/><path d="M15.5 5.2a3.2 3.2 0 0 1 0 5.6M17.5 14.4c2.100.8 3.5 2.900 3.5 5.6"/>',
  whack: '<rect x="4" y="4" width="13" height="7" rx="2"/><path d="M10.500 11 13 20.500M20 13l-1.500 1.500M21 17h-2"/>',
  prizes: '<rect x="4" y="10" width="16" height="10" rx="2"/><path d="M3 10V7h18v3M12 7v13M12 7C9 7 7.500 5.800 7.500 4.500S9.500 2.500 12 7c2.500-4.500 4.500-3.800 4.500-2.500S15 7 12 7Z"/>',
  club: '<path d="M4 21V10l8-6 8 6v11M9 21v-6a3 3 0 0 1 6 0v6"/>',
  dressup: '<path d="M12 9V7.500a2 2 0 1 1 2-2M12 9l9 6.500c.8.6.4 2-.6 2H3.600c-1 0-1.400-1.400-.6-2Z"/>',
  items: '<path d="M12 3l2.600 5.600 6 .7-4.500 4.100 1.200 6L12 16.400 6.700 19.400l1.200-6L3.400 9.300l6-.7Z"/>',
  hosts: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.500 11.500a6.500 6.500 0 0 0 13 0M12 18v3"/>',
  winners: '<path d="M7 4h10v5a5 5 0 0 1-10 0ZM7 6H4c0 3 1 4.500 3.500 5M17 6h3c0 3-1 4.500-3.500 5M12 14v4M8 20.500h8"/>',
  rooms: '<rect x="3" y="5" width="7.500" height="15" rx="1.500"/><rect x="13.500" y="5" width="7.500" height="15" rx="1.500"/><path d="M8 13h.01M18.500 13h.01"/>',
  time: '<circle cx="12" cy="12" r="8.500"/><path d="M12 7v5l3.500 2"/>',
  lag: '<path d="M13 3 5 13.500h6L10 21l8-10.500h-6Z"/>',
  crowd: '<circle cx="12" cy="7" r="2.600"/><circle cx="5.500" cy="9.500" r="2.100"/><circle cx="18.500" cy="9.500" r="2.100"/><path d="M7.500 20c0-4 1.800-6.500 4.500-6.500s4.500 2.500 4.500 6.500M2 18.500c0-2.900 1.300-4.600 3.500-4.600M22 18.500c0-2.900-1.300-4.600-3.500-4.600"/>',
  length: '<path d="M7 3h10M7 21h10M8 3c0 5 8 5 8 9s-8 4-8 9M16 3c0 5-8 5-8 9s8 4 8 9"/>',
  nothing: '<path d="M12 20S3.500 15 3.500 9.200A4.700 4.700 0 0 1 12 6.500a4.700 4.700 0 0 1 8.500 2.700C20.500 15 12 20 12 20Z"/>',
  cozy: '<path d="M12 3c.5 3.500 5.500 5.500 5.500 11a5.500 5.500 0 0 1-11 0c0-2 1-3.500 2-4.500.3 1.500 1 2 1.800 2.200C10 8.500 10.500 5.500 12 3Z"/>',
  trivia: '<circle cx="12" cy="12" r="9"/><path d="M9.300 9.500a2.700 2.700 0 1 1 3.900 2.600c-.8.4-1.200.9-1.200 1.900M12 17h.01"/>',
  games: '<path d="M7.500 7h9a5 5 0 0 1 4.900 6l-.7 3.300a2.500 2.500 0 0 1-4.300 1.200L14.500 15h-5l-1.900 2.500a2.500 2.500 0 0 1-4.300-1.200L2.600 13a5 5 0 0 1 4.900-6ZM8 9.500v3M6.500 11h3M15.500 10h.01M17.500 12h.01"/>',
  dj: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2.500"/><path d="M6 12a6 6 0 0 1 6-6"/>',
  team: '<path d="M5 21V4l7 2.500L5 9.500M19 21V4l-7 2.500 7 3"/>',
  morning: '<path d="M3 18h18M7 18a5 5 0 0 1 10 0M12 9V5M5.600 11.600 4 10M18.400 11.600 20 10M9.500 6.500 12 4l2.500 2.500"/>',
  afternoon: '<circle cx="12" cy="12" r="4.200"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.600 5.600 7 7M17 17l1.400 1.400M18.400 5.600 17 7M7 17l-1.400 1.400"/>',
  evening: '<path d="M3 18h18M7 18a5 5 0 0 1 10 0M12 5v4M5.600 11.600 4 10M18.400 11.600 20 10M9.500 6.500 12 9l2.500-2.500"/>',
  night: '<path d="M19.500 14.500A8 8 0 0 1 9.500 4.500a8 8 0 1 0 10 10ZM17 4v4M15 6h4"/>',
  back: '<path d="M15 5l-7 7 7 7"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  check: '<path d="M5 12.500 10 17 19 7"/>',
};
const icon = name => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;

// ---------------------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------------------

let state = null;        // the last GET /api/feedback
let answers = {};        // what this guest has said so far
let view = 'load';       // load, error, gate, intro, q, done
let step = 0;
let ui = null;           // the elements of the page, once built
let slime = null;
let turn = 0;            // goes up on every change of screen, so late timers can tell
let mo = null;           // js/motion.js: the shared shake, spinner and confetti
import('./motion.js').then(m => { mo = m; }).catch(() => {});

const later = (ms, run) => { const mine = turn; return setTimeout(() => { if (mine === turn) run(); }, ms); };
const has = key => Object.hasOwn(answers, key);
const stepDone = s => s.q.every(has);

// Answers that haven't reached the server yet survive a reload of this tab.
const spareKey = () => `hcc-fb:${state?.form?.id}`;
const spare = {
  read() { try { return JSON.parse(sessionStorage.getItem(spareKey())) || {}; } catch { return {}; } },
  keep() { try { sessionStorage.setItem(spareKey(), JSON.stringify(answers)); } catch { /* private mode */ } },
  drop() { try { sessionStorage.removeItem(spareKey()); } catch { /* private mode */ } },
};

// One save in flight at a time, and the newest answers always go last.
let saving = null, dirty = false;
function save(done = false) {
  spare.keep();
  dirty = true;
  if (!saving) saving = push(done).finally(() => { saving = null; });
  else if (done) saving = saving.then(() => push(true)).finally(() => { saving = null; });
  return saving;
}
async function push(done) {
  let ok = true;
  while (dirty || done) {
    dirty = false;
    ok = await fetch('/api/feedback', {
      method: 'POST', keepalive: true, credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ answers: { ...answers, zone: -new Date().getTimezoneOffset() }, lang: getCurrentLang(), done }),
    }).then(r => r.ok, () => false);
    if (!ok) break;
    done = false;
  }
  if (ok) spare.drop();
  return ok;
}

// ---------------------------------------------------------------------------------------
// The scene: one canvas, one camera
// ---------------------------------------------------------------------------------------

const art = new Map();   // name → { img, ready, a } where `a` is how visible it is, 0 to 1
function loadArt(name) {
  if (art.has(name)) return art.get(name);
  const pic = document.createElement('picture');
  const src = document.createElement('source');
  src.type = 'image/avif'; src.srcset = `${ART}${name}.avif`;
  const img = new Image();
  img.decoding = 'async';
  pic.append(src, img);
  const it = { img, ready: false, a: 0 };
  art.set(name, it);
  img.src = `${ART}${name}.webp`;
  const ok = () => { it.ready = img.naturalWidth > 0; draw(0); };
  img.decode().then(ok, () => { if (img.complete) ok(); else img.onload = ok; });
  return it;
}

// Camera: the point of the picture under the focus, and how many screen pixels one picture
// pixel takes. The focus is where on screen that point sits: the middle of whatever the
// card and the slime leave free.
const cam = { x: WIDE[0], y: WIDE[1], s: .3, vx: 0, vy: 0 };
const focus = { x: 0, y: 0, tx: 0, ty: 0 };
let size = { w: 0, h: 0, dpr: 1, k: 400 };
let flight = null, place = WIDE, night = 0, nightTo = 0, tileNow = null;
let bits = [], snow = [], sway = { x: 0, y: 0, tx: 0, ty: 0 };

const scaleFor = p => size.k / (p[2] * 2 * UNIT);

// The smooth zoom-and-pan path of van Wijk and Nuij: pull back, travel, close in, with the
// picture always seeming to move at the same speed.
function path(a, b) {
  const rho = 1.3, r2 = rho * rho, r4 = r2 * r2;
  const dx = b[0] - a[0], dy = b[1] - a[1], d2 = dx * dx + dy * dy;
  if (d2 < 1) {
    const S = Math.log(b[2] / a[2]) / rho;
    return { S: Math.abs(S), at: k => [a[0] + k * dx, a[1] + k * dy, a[2] * Math.exp(rho * k * S)] };
  }
  const d1 = Math.sqrt(d2);
  const b0 = (b[2] * b[2] - a[2] * a[2] + r4 * d2) / (2 * a[2] * r2 * d1);
  const b1 = (b[2] * b[2] - a[2] * a[2] - r4 * d2) / (2 * b[2] * r2 * d1);
  const r0 = Math.log(Math.sqrt(b0 * b0 + 1) - b0), r1 = Math.log(Math.sqrt(b1 * b1 + 1) - b1);
  const S = (r1 - r0) / rho, c0 = Math.cosh(r0);
  return {
    S: Math.abs(S),
    at(k) {
      const s = k * S, u = a[2] / (r2 * d1) * (c0 * Math.tanh(rho * s + r0) - Math.sinh(r0));
      return [a[0] + u * dx, a[1] + u * dy, a[2] * c0 / Math.cosh(rho * s + r0)];
    },
  };
}

function flyTo(target, { slow = 1 } = {}) {
  place = target;
  const s = scaleFor(target);
  if (calm() || !size.w) { cam.x = target[0]; cam.y = target[1]; cam.s = s; flight = null; draw(0); return; }
  const p = path([cam.x, cam.y, size.w / cam.s], [target[0], target[1], size.w / s]);
  flight = { p, t: 0, d: clamp(p.S * .34 + .35, .6, 1.25) * slow };
}

function measure() {
  if (!ui) return;
  const nav = document.querySelector('.page-tabs');
  const live = view === 'q';
  ui.root.style.setProperty('--fb-top', live || !nav ? '0px' : `${Math.max(0, Math.round(nav.getBoundingClientRect().bottom))}px`);
  const vv = window.visualViewport;
  const keys = vv ? Math.max(0, Math.round(innerHeight - vv.height - vv.offsetTop)) : 0;   // on-screen keyboard
  ui.root.style.setProperty('--fb-keys', `${keys > 90 ? keys : 0}px`);
  ui.root.classList.toggle('has-keys', keys > 90);
  const w = ui.root.clientWidth, h = ui.root.clientHeight;
  if (!w || !h) return;
  const dpr = Math.min(devicePixelRatio || 1, slowDevice ? 1 : 2, Math.sqrt(2.6e6 / (w * h)));
  const cw = Math.round(w * dpr), ch = Math.round(h * dpr);
  if (ui.canvas.width !== cw || ui.canvas.height !== ch) { ui.canvas.width = cw; ui.canvas.height = ch; }
  const c = ui.card, side = c.offsetLeft > w * .3;
  const cardTop = c.offsetTop, hero = ui.hero.offsetHeight;
  ui.heroW = ui.hero.offsetWidth;
  ui.root.style.setProperty('--fb-free', `${cardTop}px`);
  const freeW = side ? c.offsetLeft : w, freeH = side ? h : cardTop;
  const k = Math.max(freeH * (side ? 1.05 : 1.14), freeW * .69);
  const first = !size.w, was = size.k;
  size = { w, h, dpr, k };
  focus.tx = side ? freeW / 2 : w / 2;
  focus.ty = side ? h * .42 : Math.max(freeH * .36, 40 + (freeH - 40 - hero * .55) / 2);
  heroAt.tx = side ? freeW / 2 : w / 2;
  heroAt.ty = side ? h - 18 : cardTop + 10;
  if (first || calm()) { focus.x = focus.tx; focus.y = focus.ty; heroAt.x = heroAt.tx; heroAt.y = heroAt.ty; }
  if (first || (was !== k && !flight)) { cam.x = place[0]; cam.y = place[1]; cam.s = scaleFor(place); }
  drawLights();
  draw(0);
}

const heroAt = { x: 0, y: 0, tx: 0, ty: 0, vy: 0 };

function draw(dt) {
  if (!ui || !size.w) return;
  const g = ui.canvas.getContext('2d');
  g.setTransform(size.dpr, 0, 0, size.dpr, 0, 0);
  g.fillStyle = '#0c0816';
  g.fillRect(0, 0, size.w, size.h);
  const s = cam.s, ox = focus.x + sway.x - cam.x * s, oy = focus.y + sway.y - cam.y * s;
  const put = (it, a, x, y, w, h) => {
    if (!it?.ready || a <= .01) return;
    g.globalAlpha = a;
    g.drawImage(it.img, ox + x * s, oy + y * s, w * s, h * s);
  };
  const base = art.get('club');
  if (base) { base.a = Math.min(1, base.a + (dt ? dt * 2.4 : 1)); put(base, base.ready ? base.a : 0, 0, 0, BASE_W, BASE_H); }
  put(art.get('night'), night, 0, 0, BASE_W, BASE_H);
  // The picture ends in open sky: fade its edges so nobody sees where.
  g.globalAlpha = 1;
  const edge = (x, y, w, h, x0, y0, x1, y1) => {
    const f = g.createLinearGradient(ox + x0 * s, oy + y0 * s, ox + x1 * s, oy + y1 * s);
    f.addColorStop(0, '#0c0816'); f.addColorStop(1, 'rgba(12,8,22,0)');
    g.fillStyle = f; g.fillRect(ox + x * s - 1, oy + y * s - 1, w * s + 2, h * s + 2);
  };
  edge(0, 0, BASE_W, 150, 0, 0, 0, 150); edge(0, BASE_H - 150, BASE_W, 150, 0, BASE_H, 0, BASE_H - 150);
  edge(0, 0, 150, BASE_H, 0, 0, 150, 0); edge(BASE_W - 150, 0, 150, BASE_H, BASE_W, 0, BASE_W - 150, 0);
  for (const [name, it] of art) {
    const p = TILES[name];
    if (!p) continue;
    const to = name === tileNow && it.ready ? 1 : 0;
    it.a = dt ? clamp(it.a + Math.sign(to - it.a) * dt * 3, 0, 1) : (calm() ? to : it.a);
    const h = p[2] * 2 * UNIT, w = h * 4 / 3;
    put(it, it.a * (1 - night), p[0] - w / 2, p[1] - h / 2, w, h);
  }
  g.globalAlpha = 1;
  for (const f of snow) {
    g.globalAlpha = f.a;
    g.fillStyle = '#fff';
    g.beginPath(); g.arc(f.x, f.y, f.r, 0, 6.3); g.fill();
  }
  for (const b of bits) drawBit(g, b);
  g.globalAlpha = 1;
}

function drawBit(g, b) {
  if (b.wait > 0) return;
  const k = b.t / b.life, a = clamp((1 - k) * 2.2, 0, 1);
  g.globalAlpha = a * (b.a || 1);
  if (b.kind === 'light') {
    const f = g.createRadialGradient(b.x, b.y, 0, b.x, b.y, b.r);
    f.addColorStop(0, '#fff'); f.addColorStop(.3, b.c); f.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = f; g.beginPath(); g.arc(b.x, b.y, b.r, 0, 6.3); g.fill();
    return;
  }
  g.fillStyle = b.c;
  if (b.kind === 'dot' || b.kind === 'puff') {
    g.beginPath(); g.arc(b.x, b.y, b.kind === 'puff' ? b.r * (.5 + k) : b.r, 0, 6.3); g.fill();
  } else if (b.kind === 'drop') {
    g.beginPath(); g.moveTo(b.x, b.y - b.r * 2.1);
    g.bezierCurveTo(b.x + b.r * 1.5, b.y, b.x + b.r, b.y + b.r, b.x, b.y + b.r);
    g.bezierCurveTo(b.x - b.r, b.y + b.r, b.x - b.r * 1.5, b.y, b.x, b.y - b.r * 2.1); g.fill();
  } else {
    g.save(); g.translate(b.x, b.y); g.rotate(b.spin * b.t);
    g.scale(1, Math.cos(b.t * b.flip)); g.fillRect(-b.r, -b.r * .55, b.r * 2, b.r * 1.1); g.restore();
  }
}

// --- sparks, one kind for each mood ---

const bit = o => bits.push({ t: 0, wait: 0, life: 1, vx: 0, vy: 0, g: 0, drag: 0, spin: rnd(-9, 9), flip: rnd(4, 11), ...o });
function burst(x, y, n, speed, colors = PARTY) {
  for (let i = 0; i < n; i++) {
    const a = rnd(0, 6.283), v = speed * rnd(.35, 1);
    bit({ kind: i % 3 ? 'paper' : 'dot', x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - speed * .45, g: 620, drag: 1.6, r: rnd(2.6, 5.4), life: rnd(.9, 1.7), c: colors[i % colors.length] });
  }
}
function feel(v) {
  if (calm()) return;
  const x = heroAt.x, y = heroAt.y - ui.hero.offsetHeight * .72, w = ui.hero.offsetWidth;
  if (v === 5) burst(x, y, 44, 520);
  else if (v === 4) for (let i = 0; i < 9; i++) bit({ kind: 'dot', x: x + rnd(-.4, .4) * w, y: y + rnd(-10, 30), vy: rnd(-150, -70), vx: rnd(-26, 26), r: rnd(2, 4.6), life: rnd(.7, 1.2), c: i % 2 ? MOOD_COLORS[3] : '#fff', wait: i * .03 });
  else if (v === 2) for (const s of [-1, 1]) bit({ kind: 'drop', x: x + s * w * .36, y: y + 26, vx: s * 26, vy: -40, g: 520, r: 5, life: .8, c: '#8FD8FF', wait: .12 });
  else if (v === 1) for (let i = 0; i < 8; i++) { const s = i % 2 ? 1 : -1; bit({ kind: 'puff', x: x + s * w * .3, y: y + 14, vx: s * rnd(60, 150), vy: rnd(-90, -30), drag: 2.4, r: rnd(6, 12), a: .5, life: rnd(.5, .9), c: '#FFD9E0', wait: .04 * i }); }
}
// The answer flies up and lights its bulb.
function lightBulb(i, color) {
  const to = bulbAt(i);
  if (calm() || !to) { drawLights(); return; }
  const from = { x: heroAt.x, y: heroAt.y - ui.hero.offsetHeight * .6 };
  bit({ kind: 'light', from, to, x: from.x, y: from.y, r: 17, life: .52, c: color, end: () => { drawLights(); burst(to.x, to.y, 7, 150, [color, '#fff']); } });
}
let rocket = 0;
function firework() {
  const x = rnd(.12, .88) * size.w, y = rnd(.08, .4) * size.h, c = PARTY[Math.floor(rnd(0, 5))];
  for (let i = 0; i < 46; i++) {
    const a = i / 46 * 6.283, v = rnd(130, 270) * (i % 2 ? 1 : .55);
    bit({ kind: 'dot', x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, g: 120, drag: 1.5, r: rnd(1.4, 2.9), life: rnd(.9, 1.6), c: i % 5 ? c : '#fff' });
  }
}

// ---------------------------------------------------------------------------------------
// The frame loop
// ---------------------------------------------------------------------------------------

let running = false, last = 0, clock = 0, slowDevice = false, slowFrames = 0;
function loop(now) {
  if (!running) return;
  const raw = (now - last) / 1000;
  last = now;
  requestAnimationFrame(loop);
  if (document.hidden || !raw) return;
  // A phone that can't keep up gets a smaller canvas and no snow, once.
  if (!slowDevice && raw < .2) {
    slowFrames = raw > .03 ? slowFrames + 1 : Math.max(0, slowFrames - .5);
    if (slowFrames > 45) { slowDevice = true; snow = []; measure(); }
  }
  const dt = Math.min(raw, .05);
  clock += dt;
  const px = cam.x, py = cam.y;
  if (flight) {
    flight.t += dt / flight.d;
    const k = clamp(flight.t, 0, 1);
    const [x, y, w] = flight.p.at(.5 - .5 * Math.cos(Math.PI * Math.pow(k, .86)));   // off quickly, in gently
    cam.x = x; cam.y = y; cam.s = size.w / w;
    if (k >= 1) flight = null;
  }
  cam.vx = (cam.x - px) * cam.s; cam.vy = (cam.y - py) * cam.s;
  const ease = 1 - Math.exp(-dt * 5);
  focus.x += (focus.tx - focus.x) * ease; focus.y += (focus.ty - focus.y) * ease;
  sway.x += (sway.tx + Math.sin(clock * .31) * 7 - sway.x) * ease * .5;
  sway.y += (sway.ty + Math.sin(clock * .23 + 1) * 5 - sway.y) * ease * .5;
  night += clamp(nightTo - night, -dt * 1.8, dt * 1.8);
  heroAt.vy += ((heroAt.ty - heroAt.y) * 190 - heroAt.vy * 24) * dt;
  heroAt.y += heroAt.vy * dt; heroAt.x += (heroAt.tx - heroAt.x) * ease * 1.6;
  ui.hero.style.transform = `translate3d(${heroAt.x.toFixed(1)}px, ${heroAt.y.toFixed(1)}px, 0) translate(-50%, -100%)`;
  for (const f of snow) {
    f.y += f.v * dt - cam.vy * f.d; f.x += Math.sin(clock * f.w + f.p) * 9 * dt - cam.vx * f.d;
    if (f.y > size.h + 6) { f.y = -6; f.x = rnd(0, size.w); } else if (f.y < -8) f.y = size.h + 5;
    if (f.x > size.w + 6) f.x = -5; else if (f.x < -6) f.x = size.w + 5;
  }
  if (view === 'done' && nightTo) { rocket -= dt; if (rocket < 0) { firework(); rocket = rnd(.7, 1.3); } }
  for (const b of bits) {
    if (b.wait > 0) { b.wait -= dt; continue; }
    b.t += dt;
    if (b.from) {
      const k = clamp(b.t / b.life, 0, 1), e = k * k * (3 - 2 * k), my = Math.min(b.from.y, b.to.y) + (b.from.y - b.to.y) * .35;
      b.x = (1 - e) * (1 - e) * b.from.x + 2 * (1 - e) * e * (b.from.x + (b.to.x - b.from.x) * .1) + e * e * b.to.x;
      b.y = (1 - e) * (1 - e) * b.from.y + 2 * (1 - e) * e * my + e * e * b.to.y;
      if (k >= 1) b.end?.();
    } else {
      b.vy += b.g * dt;
      const d = Math.exp(-b.drag * dt); b.vx *= d; b.vy *= d;
      b.x += b.vx * dt; b.y += b.vy * dt;
    }
  }
  bits = bits.filter(b => b.t < b.life);
  slime.step(dt);
  ui.say.style.translate = `0 ${(-slime.lift * ui.heroW).toFixed(1)}px`;   // its words go up with it
  draw(dt);
}
function start() {
  if (calm()) {
    ui.hero.style.transform = `translate3d(${heroAt.tx}px, ${heroAt.ty}px, 0) translate(-50%, -100%)`;
    return;
  }
  if (running) return;
  running = true; last = performance.now();
  if (!snow.length && !slowDevice) {
    snow = Array.from({ length: size.w < 700 ? 46 : 90 }, () => { const d = rnd(.35, 1.2); return { x: rnd(0, size.w), y: rnd(0, size.h), r: d * 1.9, v: d * 34, d: d * .9, a: .25 + d * .35, w: rnd(.5, 1.4), p: rnd(0, 6) }; });
  }
  requestAnimationFrame(loop);
}
const stop = () => { running = false; };

// ---------------------------------------------------------------------------------------
// The string of lights: one bulb a question, lit in the colour of the answer
// ---------------------------------------------------------------------------------------

const bulbColor = s => {
  const v = answers[s.q[0]];
  if (Number.isInteger(v)) return MOOD_COLORS[v - 1];
  return s.q.some(k => answers[k] !== null && has(k)) ? '#A98BFF' : has(s.q[0]) ? '#7D7C88' : null;
};
function bulbXY(i, w) {
  const n = STEPS.length, x = 9 + (w - 18) * i / (n - 1);
  return [x, 9 + Math.sin(i / (n - 1) * Math.PI * 3) ** 2 * 7];
}
function bulbAt(i) {
  const r = ui.lights.getBoundingClientRect(), o = ui.root.getBoundingClientRect();
  if (!r.width) return null;
  const [x, y] = bulbXY(i, r.width);
  return { x: r.left - o.left + x, y: r.top - o.top + y + 5 };
}
function drawLights() {
  if (!ui || (view !== 'q' && view !== 'done')) return;
  const w = ui.lights.clientWidth;
  if (!w) return;
  let wire = '', dots = '';
  STEPS.forEach((s, i) => {
    // At the end every bulb is lit, the skipped ones too.
    const [x, y] = bulbXY(i, w), c = view === 'done' && !(answers[s.q[0]] > 0) ? '#A98BFF' : bulbColor(s), here = view === 'q' && i === step;
    wire += `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`;
    dots += `<g class="fb-bulb${c ? ' is-lit' : ''}${here ? ' is-here' : ''}" style="--c:${c || '#fff'};--i:${i}" transform="translate(${x.toFixed(1)} ${(y + 6).toFixed(1)})"><circle class="fb-bulb-glow" r="8"/><circle class="fb-bulb-dot" r="${here ? 4.6 : 3.7}"/></g>`;
  });
  ui.lights.innerHTML = `<svg width="${w}" height="30" aria-hidden="true"><path class="fb-wire" d="${wire}"/>${dots}</svg>`;
}

// ---------------------------------------------------------------------------------------
// The page
// ---------------------------------------------------------------------------------------

function build() {
  app().innerHTML = `
    <div class="fb">
      <canvas class="fb-scene" aria-hidden="true"></canvas>
      <div class="fb-shade" aria-hidden="true"></div>
      <div class="fb-bar">
        <button type="button" class="fb-round" data-act="back">${icon('back')}</button>
        <div class="fb-prog"><div class="fb-lights"></div><p class="fb-count"></p></div>
        <a class="fb-round" data-act="leave" href="/">${icon('close')}</a>
      </div>
      <div class="fb-props" aria-hidden="true"></div>
      <div class="fb-hero" aria-hidden="true"><div class="fb-slime"></div><p class="fb-say"></p></div>
      <section class="fb-card" aria-busy="true"></section>
    </div>`;
  const root = app().firstElementChild, q = s => root.querySelector(s);
  ui = { root, canvas: q('.fb-scene'), lights: q('.fb-lights'), count: q('.fb-count'), card: q('.fb-card'), hero: q('.fb-hero'), say: q('.fb-say'), props: q('.fb-props'), back: q('[data-act="back"]'), leave: q('[data-act="leave"]') };
  slime = liveSlime(q('.fb-slime'), { calm: calm() });
  slime.feel(2);
  ui.back.addEventListener('click', () => { if (step > 0) go(step - 1); else home(); });
  root.addEventListener('keydown', onKey);
  root.addEventListener('pointermove', e => {
    if (e.pointerType !== 'mouse') return;
    sway.tx = (.5 - e.clientX / innerWidth) * 26; sway.ty = (.5 - e.clientY / innerHeight) * 18;
    if (view !== 'q' || STEPS[step].q.length > 1) slime.look((e.clientX - heroAt.x) / 320, (e.clientY - heroAt.y) / 320);
  });
  addEventListener('resize', measure);
  window.visualViewport?.addEventListener('resize', measure);
  // Another tab of the site hides this panel: stop drawing, and give the nav back.
  new MutationObserver(() => {
    const hidden = document.getElementById('panel-feedback').hidden;
    if (hidden) { stop(); hush(false); } else { hush(view === 'q'); measure(); start(); }
  }).observe(document.getElementById('panel-feedback'), { attributes: true, attributeFilter: ['hidden'] });
}

// While the questions are up the site's own bar is under the page: keep Tab out of it too.
function hush(on) {
  const nav = document.querySelector('.page-tabs');
  if (nav) nav.inert = on;
}

const mood = v => ui.root.style.setProperty('--mood', v == null ? 'var(--hr-secondary)' : MOOD_COLORS[v]);
function say(text) {
  ui.say.textContent = text || '';
  ui.say.classList.toggle('is-on', !!text);
}

// Swap the card: the old one ducks, the slime jumps, and the new one rises under it.
function swap(html, wire, { first = false } = {}) {
  turn++;
  const show = () => {
    ui.root.dataset.view = view;
    ui.card.innerHTML = html;
    ui.card.removeAttribute('aria-busy');
    ui.card.classList.remove('is-out');
    ui.card.classList.remove('is-in');
    void ui.card.offsetWidth;
    ui.card.classList.add('is-in');
    wire?.();
    measure();
    if (!first) ui.card.querySelector('h2')?.focus({ preventScroll: true });
  };
  if (first || calm()) { show(); start(); return; }
  ui.card.classList.add('is-out');
  slime.hop(560);
  later(170, show);
}

function props(list) {
  ui.props.innerHTML = (list || []).map((p, i) => `<img src="${ART}combo-${p}.webp" alt="" style="--i:${i}" width="420" height="440">`).join('');
}

// --- first screen, gates and thanks ---

const who = () => state?.viewer?.profile?.name || state?.viewer?.profile?.username || '';
function closesOn() {
  try { return new Date(state.form.closesAt).toLocaleString(getCurrentLang(), { day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit' }); }
  catch { return ''; }
}

// What the OAuth callback says when a sign-in didn't finish.
function signinError() {
  const code = new URLSearchParams(location.search).get('auth');
  if (!code) return '';
  const key = ['denied', 'state', 'failed', 'highrise', 'discord'].includes(code) ? code : 'failed';
  return `<p class="fb-alert" role="alert">${esc(t(`apply.err.${key}`))}</p>`;
}

const head = (h, p) => `<p class="fb-eyebrow">${esc(t('fb.intro.eyebrow'))}</p><h2 tabindex="-1">${esc(h)}</h2>${p ? `<p class="fb-lead">${esc(p)}</p>` : ''}`;

// One guest who sends the form wins the nine party items: said before they sign in, before
// they start, and again once they're in the draw.
const PRIZE = ['caramel', 'blackice', 'whiteout'];
const prize = (key, more) => `<p class="fb-prize"><span class="fb-prize-pics" aria-hidden="true">${PRIZE.map(p => `<img src="${ART}combo-${p}.webp" alt="" width="420" height="440">`).join('')}</span><span>${esc(t(key))}${more ? `<small>${esc(t(more))}</small>` : ''}</span></p>`;

function homeCard() {
  const v = state.viewer, status = state.form.status;
  if (status !== 'open') return head(t(status === 'closed' ? 'fb.closed.h' : 'fb.soon.h'), t(status === 'closed' ? 'fb.closed.p' : 'fb.soon.p'));
  if (!v.authenticated) {
    return `${head(t('fb.intro.h'), t('fb.signin.p'))}${signinError() || prize('fb.prize.p')}
      <a class="apply-discord-btn fb-discord" href="/api/auth/discord/login?return=%2Ffeedback">
        <span class="apply-discord-logo">${DISCORD_SVG}</span><span class="apply-discord-label">${esc(t('apply.signin.btn'))}</span>
        <span class="apply-discord-shine" aria-hidden="true"></span>
      </a>`;
  }
  const other = `<a class="fb-quiet" href="/api/auth/logout?return=%2Ffeedback">${esc(t('fb.switch'))}</a>`;
  if (!v.linked) return head(t('fb.link.h'), t('fb.link.p')) + other;
  if (!v.guest) return head(t('fb.notguest.h'), fill('fb.notguest.p', { name: who() })) + other;
  const begun = Object.keys(answers).some(k => k !== 'zone');
  return `${head(t('fb.intro.h'), fill('fb.intro.p', { name: who() }))}${prize('fb.prize.p')}
    <button type="button" class="fb-go" data-act="go">${esc(t(begun ? 'fb.intro.resume' : 'fb.intro.go'))}</button>
    <p class="fb-small">${esc(t('fb.intro.private'))}</p>`;
}

function home(first = false) {
  view = 'intro'; nightTo = 1;
  tileNow = null; props(); say(''); mood(null); hush(false);
  label();
  const lost = state.form.status !== 'open' || (state.viewer.authenticated && !state.viewer.guest);
  slime.feel(lost ? 1.8 : 3.3);
  swap(homeCard(), () => {
    ui.card.querySelector('[data-act="go"]')?.addEventListener('click', () => {
      const next = STEPS.findIndex(s => !stepDone(s));
      go(next < 0 ? 0 : next);
    });
  }, { first });
  flyTo(WIDE, { slow: first ? 1 : 1.2 });
}

function thanks(first = false) {
  view = 'done'; nightTo = 1; tileNow = null; rocket = .2;
  props(); say(''); mood(4); hush(false); label();
  slime.feel(4);
  swap(`${head(fill('fb.done.h', { name: who() }), t('fb.done.p'))}${prize('fb.prize.in', 'fb.prize.fair')}
    <div class="fb-row">
      <a class="fb-go" href="${WORLD_URL}" target="_blank" rel="noopener">${esc(t('fb.done.world'))}</a>
      <button type="button" class="fb-quiet" data-act="edit">${esc(t('fb.done.edit'))}</button>
    </div>
    <p class="fb-small">${esc(fill('fb.done.until', { date: closesOn() }))}</p>`,
  () => {
    ui.card.querySelector('[data-act="edit"]').addEventListener('click', () => go(0));
    slime.react(4);
    if (!first) { later(420, () => { slime.party(); mo?.celebrate(ui.hero, { count: 34 }); }); later(1500, () => slime.party()); }
  }, { first });
  flyTo(WIDE, { slow: 1.35 });
}

// --- questions ---

function go(i) {
  const s = STEPS[i], first = view !== 'q';
  step = i; view = 'q'; nightTo = 0;
  if (dirty || Object.keys(answers).length) save();
  hush(true);
  say('');
  props(s.props);
  tileNow = s.tile || null;
  if (s.tile) loadArt(s.tile);
  const wait = answers[s.q[0]];
  const face = s.mood ?? (Number.isInteger(wait) ? wait - 1 : 2);
  swap(card(s), () => {
    slime.feel(face);
    mood(s.mood === undefined && Number.isInteger(wait) ? wait - 1 : null);
    wireCard(s);
    label();
  });
  flyTo(s.at || TILES[s.tile], { slow: first ? 1.25 : 1 });
  // The next stop's picture loads while this one is being read.
  later(700, () => { for (const n of [i + 1, i + 2]) if (STEPS[n]?.tile) loadArt(STEPS[n].tile); });
}
const next = () => { if (step < STEPS.length - 1) go(step + 1); else finish(); };

// The words on the bar, which a language switch also has to reach.
function label() {
  const nav = document.getElementById('nav-current');   // the page's name on a phone's bar
  if (nav && document.body.dataset.tab === 'feedback') { nav.dataset.i18n = 'fb.nav'; nav.textContent = t('fb.nav'); }
  ui.count.textContent = view === 'q' ? fill('fb.step', { n: step + 1, total: STEPS.length }) : '';
  ui.back.setAttribute('aria-label', t('fb.back'));
  ui.leave.setAttribute('aria-label', t('fb.leave'));
  ui.leave.title = t('fb.leave');
  drawLights();
}

function card(s) {
  const id = s.q[0], q = state.form.questions[id];
  const hint = t(`fb.h.${id}`), hinted = hint !== `fb.h.${id}` ? hint : '';
  if (q.type === 'scale') return scaleCard(id, hinted);
  if (q.type === 'pick') return pickCard(id, q, hinted);
  return wordsCard(s);
}
function wireCard(s) {
  const type = state.form.questions[s.q[0]].type;
  ({ scale: wireScale, pick: wirePick, text: wireWords })[type](s);
}

function scaleCard(id, hint) {
  const v = answers[id];
  return `
    <h2 tabindex="-1" id="fb-q">${esc(t(`fb.q.${id}`))}</h2>
    ${hint ? `<p class="fb-hint">${esc(hint)}</p>` : ''}
    <div class="fb-scale${v ? ' is-set' : ''}" role="radiogroup" aria-labelledby="fb-q">
      ${[1, 2, 3, 4, 5].map(n => `
        <label class="fb-face" style="--c:${MOOD_COLORS[n - 1]};--i:${n - 1}">
          <input type="radio" name="fb-s" value="${n}" aria-label="${esc(t(`fb.s.${n}`))}"${v === n ? ' checked' : ''}>
          <span class="fb-face-pic" data-face="${n - 1}"></span>
        </label>`).join('')}
    </div>
    <div class="fb-ends" aria-hidden="true"><span>${esc(t('fb.s.1'))}</span><span>${esc(t('fb.s.5'))}</span></div>
    <div class="fb-foot">
      <button type="button" class="fb-quiet" data-act="skip">${esc(t('fb.na'))}</button>
      <button type="button" class="fb-next" data-act="next"${v ? '' : ' hidden'}>${esc(t('fb.next'))}</button>
    </div>`;
}

function wireScale(s) {
  const id = s.q[0], row = ui.card.querySelector('.fb-scale'), faces = [...row.querySelectorAll('.fb-face')];
  const nextBtn = ui.card.querySelector('[data-act="next"]');
  row.querySelectorAll('[data-face]').forEach(n => stillSlime(n, Number(n.dataset.face)));
  let drag = null, upAt = 0, timer = 0;

  // Where on the scale a finger is: 0 to 4, with everything between.
  const at = x => { const r = row.getBoundingClientRect(), cell = r.width / 5; return clamp((x - r.left - cell / 2) / cell, 0, 4); };
  const swell = m => faces.forEach((f, i) => f.style.setProperty('--k', m == null ? 0 : clamp(1 - Math.abs(i - m), 0, 1).toFixed(3)));
  const wear = (m, push = 0) => { slime.feel(m, push); mood(Math.round(m)); say(t(`fb.s.${Math.round(m) + 1}`)); };

  // `auto`: a finger or a mouse picked it, so the form moves on by itself. A keyboard walks
  // through the options to read them, so there it waits for Next or Enter.
  function choose(v, auto) {
    clearTimeout(timer);
    answers[id] = v;
    faces[v - 1].querySelector('input').checked = true;
    row.classList.add('is-set');
    swell(null);
    wear(v - 1);
    slime.react(v - 1);
    feel(v);
    nextBtn.hidden = false;
    if (!auto) { drawLights(); return; }
    lightBulb(step, MOOD_COLORS[v - 1]);
    try { navigator.vibrate?.(12); } catch { /* not on this device */ }
    timer = later(calm() ? 380 : 640, next);
  }

  row.addEventListener('pointerdown', e => {
    if (e.button || drag) return;
    clearTimeout(timer);
    const m = at(e.clientX);
    drag = { id: e.pointerId, x: e.clientX, t: e.timeStamp, m };
    try { row.setPointerCapture(e.pointerId); } catch { /* already gone */ }
    swell(m); wear(m);
  });
  row.addEventListener('pointermove', e => {
    if (e.pointerId !== drag?.id) { if (e.pointerType === 'mouse' && !drag) swell(at(e.clientX)); return; }
    const m = at(e.clientX), push = (e.clientX - drag.x) / Math.max(8, e.timeStamp - drag.t) * .9;
    drag.x = e.clientX; drag.t = e.timeStamp; drag.m = m;
    swell(m); wear(m, push);
  });
  row.addEventListener('pointerleave', () => { if (!drag) swell(null); });
  const drop = (e, ok) => {
    if (e.pointerId !== drag?.id) return;
    const r = row.getBoundingClientRect(), m = drag.m;
    drag = null; upAt = performance.now();
    // Let go far from the row: they changed their mind.
    if (ok && e.clientY > r.top - 120 && e.clientY < r.bottom + 120) { choose(Math.round(m) + 1, true); return; }
    swell(null);
    const v = answers[id];
    if (v) wear(v - 1); else { slime.feel(2); mood(null); say(''); }
  };
  row.addEventListener('pointerup', e => drop(e, true));
  row.addEventListener('pointercancel', e => drop(e, false));
  // The click that follows a finger would tick whichever face is under it.
  row.addEventListener('click', e => { if (performance.now() - upAt < 600) e.preventDefault(); }, true);
  row.addEventListener('change', e => { if (e.target.checked) choose(Number(e.target.value), false); });
  nextBtn.addEventListener('click', next);
  ui.card.querySelector('[data-act="skip"]').addEventListener('click', () => { answers[id] = null; next(); });
  ui.pick = choose;
  if (answers[id]) say(t(`fb.s.${answers[id]}`));
}

function pickCard(id, q, hint) {
  const mine = answers[id] || [];
  const pics = PICS[id] || {};
  return `
    <h2 tabindex="-1" id="fb-q">${esc(t(`fb.q.${id}`))}</h2>
    <p class="fb-hint">${esc(hint || fill('fb.pick', { n: q.max }))}</p>
    <div class="fb-tiles is-${id}" role="group" aria-labelledby="fb-q">
      ${q.options.map((o, i) => `
        <label class="fb-tile${pics[o] ? ' has-pic' : ''}" data-o="${o}" style="--i:${i}">
          <input type="checkbox" value="${o}"${mine.includes(o) ? ' checked' : ''}>
          ${pics[o] ? `<picture>${pics[o].startsWith('combo') ? '' : `<source type="image/avif" srcset="${ART}${pics[o]}.avif">`}<img src="${ART}${pics[o]}.webp" alt=""></picture>` : ''}
          <span class="fb-tile-ico">${icon(o)}<span class="fb-tile-ok">${icon('check')}</span></span>
          <span class="fb-tile-t">${esc(t(`fb.o.${id}.${o}`))}${HOURS[o] ? `<small>${esc(hours(HOURS[o]))}</small>` : ''}</span>
        </label>`).join('')}
    </div>
    <div class="fb-foot"><button type="button" class="fb-next" data-act="next"></button></div>`;
}

function wirePick(s) {
  const id = s.q[0], q = state.form.questions[id], btn = ui.card.querySelector('[data-act="next"]');
  const boxes = [...ui.card.querySelectorAll('.fb-tile input')];
  // Kept in the order they were tapped: the first pick says the most.
  let mine = [...(answers[id] || [])];
  const paint = () => {
    btn.textContent = t(mine.length ? 'fb.next' : 'fb.skip');
    btn.classList.toggle('is-soft', !mine.length);
    ui.card.classList.toggle('is-full', mine.length >= q.max);
  };
  paint();
  ui.card.querySelector('.fb-tiles').addEventListener('change', e => {
    const o = e.target.value, tile = e.target.closest('.fb-tile');
    if (e.target.checked && o !== 'nothing' && mine.includes('nothing')) mine = [];
    if (e.target.checked && o === 'nothing') mine = [];
    if (e.target.checked && mine.length >= q.max) { e.target.checked = false; mo?.shake(tile); return; }
    mine = e.target.checked ? [...mine, o] : mine.filter(x => x !== o);
    boxes.forEach(b => { b.checked = mine.includes(b.value); });
    paint();
    if (!e.target.checked) return;
    slime.hop(300);
    try { navigator.vibrate?.(10); } catch { /* not on this device */ }
    if (!calm()) { const r = tile.getBoundingClientRect(), b = ui.root.getBoundingClientRect(); burst(r.left - b.left + r.width / 2, r.top - b.top, 12, 230); }
  });
  btn.addEventListener('click', () => {
    answers[id] = mine.length ? mine : null;
    if (mine.length) lightBulb(step, '#A98BFF');
    next();
  });
}

function wordsCard(s) {
  return `
    <h2 tabindex="-1">${esc(t('fb.words.h'))}</h2>
    ${s.q.map(id => `
      <label class="fb-words" data-q="${id}"><span>${esc(t(`fb.q.${id}`))}</span>
        <textarea rows="2" maxlength="${state.form.questions[id].max}" placeholder="${esc(t(`fb.ph.${id}`))}" enterkeyhint="done">${esc(answers[id] || '')}</textarea>
      </label>`).join('')}
    <p class="fb-alert" role="alert" hidden></p>
    <div class="fb-foot"><button type="button" class="fb-go" data-act="send">${esc(t('fb.finish'))}</button></div>`;
}

function wireWords() {
  ui.card.querySelectorAll('.fb-words').forEach(l => {
    const id = l.dataset.q, box = l.querySelector('textarea');
    box.addEventListener('focus', () => { slime.feel(id === 'keep' ? 3.6 : 1.8); });
    box.addEventListener('input', () => { answers[id] = box.value.trim() || null; spare.keep(); if (box.value.length % 12 === 1) slime.hop(150); });
  });
  ui.card.querySelector('[data-act="send"]').addEventListener('click', finish);
}

async function finish() {
  const btn = ui.card.querySelector('[data-act="send"]'), err = ui.card.querySelector('.fb-alert');
  if (btn?.disabled) return;
  for (const s of STEPS) for (const id of s.q) if (!has(id)) answers[id] = null;
  if (btn) { btn.disabled = true; mo?.busy(btn, true); }
  if (err) err.hidden = true;
  const mine = turn, ok = await save(true);
  if (mine !== turn) return;
  if (btn) { mo?.busy(btn, false, { result: ok ? 'ok' : 'fail' }); btn.disabled = false; }
  if (!ok) { if (err) { err.textContent = t('fb.err.save'); err.hidden = false; measure(); } return; }
  state.mine = { answers, done: true };
  document.activeElement?.blur?.();
  later(calm() ? 0 : 380, () => thanks());
}

function onKey(e) {
  if (view !== 'q' || e.target.matches('textarea') || e.metaKey || e.ctrlKey || e.altKey) return;
  const type = state.form.questions[STEPS[step].q[0]].type;
  if (type === 'scale' && /^[1-5]$/.test(e.key)) { e.preventDefault(); ui.pick?.(Number(e.key), false); }
  else if (e.key === 'Enter' && e.target.matches('input')) { e.preventDefault(); ui.card.querySelector('[data-act="next"]:not([hidden])')?.click(); }
}

// ---------------------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------------------

function sheet() {
  if (document.querySelector('link[href="/css/feedback.css"]')) return Promise.resolve();
  return new Promise(done => {
    const l = document.createElement('link');
    l.rel = 'stylesheet'; l.href = '/css/feedback.css';
    l.onload = l.onerror = done;
    document.head.append(l);
  });
}

async function open() {
  state = await fetch('/api/feedback', { credentials: 'same-origin' }).then(r => (r.ok ? r.json() : null), () => null);
  if (!state) {
    view = 'error';
    swap(`<h2 tabindex="-1">${esc(t('fb.err.load'))}</h2><button type="button" class="fb-go" data-act="again">${esc(t('fb.retry'))}</button>`,
      () => ui.card.querySelector('[data-act="again"]').addEventListener('click', open), { first: true });
    return;
  }
  answers = { ...(state.mine?.answers || {}), ...(state.viewer.guest ? spare.read() : {}) };
  delete answers.zone;
  loadArt('night');
  if (state.viewer.guest && state.form.status === 'open') loadArt('floor');
  if (state.mine?.done && state.form.status === 'open') thanks(true); else home(true);
}

export async function loadFeedback() {
  await sheet();
  build();
  loadArt('club');
  measure();
  await open();
}

export function rerenderFeedback() {
  if (!ui || !state) return;
  label();
  if (view === 'intro') home(true);
  else if (view === 'done') thanks(true);
  else if (view === 'q') { ui.card.innerHTML = card(STEPS[step]); wireCard(STEPS[step]); measure(); }
}
