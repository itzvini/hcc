// The slime that answers with you on the feedback form.
//
// One drawing, five moods. A mood is a number from 0 (strongly disagree) to 4 (strongly
// agree) and anything between, so the face, horns, body and colour follow a finger along
// the scale instead of jumping from one picture to the next. Every part rides its own
// spring: the horns lag behind the body, the face leads it, and they all settle at their
// own pace. Nothing here touches the page outside the element it's given.

const NS = 'http://www.w3.org/2000/svg';
let ids = 0;

// Strongly disagree → strongly agree. Lengths are in drawing units, the ground is y = 0.
const MOODS = [
  { w: 91, t: 128, horn: 46, hornLen: .92, eye: 14, lidTop: -.02, lidBot: 1.3, tilt: 21, mw: 19, mu: -15, ml: -9, my: 23, brow: 1, blush: 0, face: 6, tongue: 0 },
  { w: 88, t: 134, horn: 62, hornLen: .88, eye: 13, lidTop: -.85, lidBot: 1.2, tilt: -13, mw: 15, mu: -10, ml: -7, my: 21, brow: .75, blush: 0, face: 7, tongue: 0 },
  { w: 86, t: 146, horn: 20, hornLen: 1, eye: 13, lidTop: -1.33, lidBot: 1.33, tilt: 0, mw: 13, mu: 0, ml: 1.5, my: 18, brow: 0, blush: .15, face: 1, tongue: 0 },
  { w: 86, t: 150, horn: 9, hornLen: 1.05, eye: 14, lidTop: -1.33, lidBot: 1.2, tilt: 0, mw: 18, mu: 9, ml: 14, my: 15, brow: 0, blush: .6, face: -1, tongue: .2 },
  { w: 87, t: 156, horn: -3, hornLen: 1.16, eye: 15, lidTop: -1.5, lidBot: -.55, tilt: 0, mw: 24, mu: 4, ml: 40, my: 9, brow: 0, blush: 1, face: -5, tongue: 1 },
];

// Body, its shade, its light and the ink of the face, one set a mood.
const COLORS = [
  ['#FF6684', '#CF3560', '#FFB3BF', '#5A0F2A'],
  ['#FF9E66', '#D96A34', '#FFD0AE', '#5C2408'],
  ['#FFE05E', '#DCA32A', '#FFF5BD', '#5A3C05'],
  ['#61D4EF', '#2797C2', '#B9F0FB', '#0E3350'],
  ['#51FFA5', '#1BB374', '#C2FFDF', '#06402C'],
];
export const MOOD_COLORS = COLORS.map(c => c[0]);

const lerp = (a, b, k) => a + (b - a) * k;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const hex = c => [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16));
const RGB = COLORS.map(set => set.map(hex));
const r1 = v => Math.round(v * 10) / 10;

function mix(m) {
  const i = clamp(Math.floor(m), 0, 3);
  const k = clamp(m - i, 0, 1);
  const pose = {};
  for (const key in MOODS[0]) pose[key] = lerp(MOODS[i][key], MOODS[i + 1][key], k);
  pose.colors = RGB[i].map((c, n) => `rgb(${c.map((v, j) => Math.round(lerp(v, RGB[i + 1][n][j], k))).join(',')})`);
  return pose;
}

const el = (tag, attrs, parent) => {
  const node = document.createElementNS(NS, tag);
  for (const k in attrs) node.setAttribute(k, attrs[k]);
  if (parent) parent.appendChild(node);
  return node;
};

function build(host, box = '-130 -214 260 232') {
  const id = `fbs${++ids}`;
  const svg = el('svg', { viewBox: box, 'aria-hidden': 'true', focusable: 'false' });
  const p = { svg };
  p.shadow = el('ellipse', { cx: 0, cy: 3, rx: 78, ry: 9, fill: '#050310', opacity: .42 }, svg);
  p.all = el('g', {}, svg);
  p.horns = [-1, 1].map(side => {
    const g = el('g', {}, p.all);
    const body = el('path', { d: 'M-13 10C-17-14-13-36 7-52C6-34 13-16 14 10Z' }, g);
    const shine = el('path', { d: 'M-6 0C-8-14-5-26 1-35', fill: 'none', 'stroke-width': 4.5, 'stroke-linecap': 'round', opacity: .8 }, g);
    return { g, body, shine, side };
  });
  const clip = el('clipPath', { id: `${id}b` }, el('defs', {}, svg));
  p.clip = el('path', {}, clip);
  p.rim = el('path', {}, p.all);
  const inside = el('g', { 'clip-path': `url(#${id}b)` }, p.all);
  p.body = el('path', {}, inside);
  p.pool = el('path', { opacity: .42 }, inside);
  p.floor = el('ellipse', { cx: 0, opacity: .45 }, inside);
  p.shine = el('ellipse', { rx: 8.5, ry: 18, fill: '#fff', opacity: .62 }, p.all);
  p.dot = el('ellipse', { rx: 5, ry: 7.5, fill: '#fff', opacity: .55 }, p.all);
  p.face = el('g', {}, p.all);
  p.blush = [-1, 1].map(side => ({ side, n: el('ellipse', { rx: 13, ry: 8, fill: '#FF7FB0' }, p.face) }));
  p.eyes = [-1, 1].map(side => {
    const g = el('g', {}, p.face);
    return { side, g, ball: el('path', {}, g), glint: el('ellipse', { cx: -3.5, rx: 3.4, ry: 4.4, fill: '#fff' }, g) };
  });
  p.brows = [-1, 1].map(side => ({ side, n: el('path', { fill: 'none', 'stroke-width': 5.5, 'stroke-linecap': 'round' }, p.face) }));
  const mclip = el('clipPath', { id: `${id}m` }, svg.querySelector('defs'));
  p.mclip = el('path', {}, mclip);
  p.mouth = el('path', { 'stroke-width': 5, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }, p.face);
  p.tongue = el('ellipse', { rx: 14, ry: 12, fill: '#FF6FA8', 'clip-path': `url(#${id}m)` }, p.face);
  host.replaceChildren(svg);
  return p;
}

const bodyPath = (w, t, lx) =>
  `M${r1(lx)} ${r1(-t)}C${r1(lx + w * .46)} ${r1(-t)} ${r1(w * .9)} ${r1(-t * .64)} ${r1(w)} ${r1(-t * .31)}`
  + `C${r1(w * 1.06)} ${r1(-t * .09)} ${r1(w * .74)} 0 0 0C${r1(-w * .74)} 0 ${r1(-w * 1.06)} ${r1(-t * .09)} ${r1(-w)} ${r1(-t * .31)}`
  + `C${r1(-w * .9)} ${r1(-t * .64)} ${r1(lx - w * .46)} ${r1(-t)} ${r1(lx)} ${r1(-t)}Z`;

// Draw mood `m`. `d` is where the springs are: y lift, sq squash, lean, horn swing left and
// right, face drift, blink.
function paint(p, m, d) {
  const q = mix(m);
  const [main, shade, light, ink] = q.colors;
  const w = q.w, t = q.t, lx = d.lean * 9;
  const path = bodyPath(w, t, lx);
  p.rim.setAttribute('d', path); p.rim.setAttribute('fill', shade);
  p.clip.setAttribute('d', path);
  p.body.setAttribute('d', bodyPath(w * .95, t * .96, lx)); p.body.setAttribute('fill', main);
  p.body.setAttribute('transform', 'translate(3.5 -3)');
  const wave = d.lean * 7;
  p.pool.setAttribute('d', `M${-w - 20} ${r1(-t * .33 - wave)}Q0 ${r1(-t * .17)} ${w + 20} ${r1(-t * .33 + wave)}V20H${-w - 20}Z`);
  p.pool.setAttribute('fill', shade);
  p.floor.setAttribute('cy', -15); p.floor.setAttribute('rx', r1(w * .66)); p.floor.setAttribute('ry', 11); p.floor.setAttribute('fill', shade);
  p.shine.setAttribute('transform', `translate(${r1(w * .37 + lx * .7)} ${r1(-t * .72)}) rotate(-34)`);
  p.dot.setAttribute('transform', `translate(${r1(w * .6 + lx * .5)} ${r1(-t * .52)}) rotate(-28)`);
  for (const h of p.horns) {
    const swing = h.side < 0 ? d.hl : d.hr;
    const a = h.side * (q.horn + 14) + swing;
    h.g.setAttribute('transform', `translate(${r1(lx * .95 + h.side * w * .36)} ${r1(-t * .9)}) rotate(${r1(a)}) scale(${r1(h.side * 10) / 10} ${q.hornLen.toFixed(2)})`);
    h.body.setAttribute('fill', main); h.shine.setAttribute('stroke', light);
  }
  p.face.setAttribute('transform', `translate(${r1(d.fx + lx * .5)} ${r1(-t * .42 + q.face + d.fy)})`);
  for (const b of p.blush) { b.n.setAttribute('cx', b.side * 50); b.n.setAttribute('cy', 15); b.n.setAttribute('opacity', (q.blush * .78).toFixed(2)); }
  const open = 1 - d.blink;
  const smile = q.lidBot < 0;       // eyes shut in a smile don't blink
  for (const e of p.eyes) {
    const top = smile ? q.lidTop : lerp(.12, q.lidTop, open), bot = smile ? q.lidBot : lerp(.3, q.lidBot, open);
    const rx = q.eye * .82, ry = q.eye;
    e.ball.setAttribute('d', `M${r1(-rx)} 0C${r1(-rx)} ${r1(top * ry)} ${r1(rx)} ${r1(top * ry)} ${r1(rx)} 0C${r1(rx)} ${r1(bot * ry)} ${r1(-rx)} ${r1(bot * ry)} ${r1(-rx)} 0Z`);
    e.ball.setAttribute('fill', ink); e.ball.setAttribute('stroke', ink); e.ball.setAttribute('stroke-width', 2.4); e.ball.setAttribute('stroke-linejoin', 'round');
    e.g.setAttribute('transform', `translate(${e.side * 31} -4) rotate(${r1(-e.side * q.tilt)})`);
    e.glint.setAttribute('cy', r1(lerp(4, -5, clamp(-top, 0, 1)))); e.glint.setAttribute('opacity', smile || open < .6 ? 0 : clamp(bot, 0, 1).toFixed(2));
  }
  for (const b of p.brows) {
    const s = b.side, k = q.tilt > 0 ? 1 : -1;      // cross brows dip inward, sad ones outward
    b.n.setAttribute('d', `M${s * 45} ${r1(-22 - k * 6)}L${s * 21} ${r1(-22 + k * 6)}`);
    b.n.setAttribute('stroke', ink); b.n.setAttribute('opacity', q.brow.toFixed(2));
  }
  const y = q.my, mouth = `M${r1(-q.mw)} ${r1(y)}Q0 ${r1(y + q.mu)} ${r1(q.mw)} ${r1(y)}Q${r1(q.mw * .72)} ${r1(y + q.ml)} 0 ${r1(y + q.ml * .86)}Q${r1(-q.mw * .72)} ${r1(y + q.ml)} ${r1(-q.mw)} ${r1(y)}Z`;
  // a frown is one line: both lips on the same curve
  const line = `M${r1(-q.mw)} ${r1(y)}Q0 ${r1(y + q.mu)} ${r1(q.mw)} ${r1(y)}`;
  const shut = q.ml < 5;
  p.mouth.setAttribute('d', shut ? line : mouth);
  p.mouth.setAttribute('fill', shut ? 'none' : ink); p.mouth.setAttribute('stroke', ink);
  p.mclip.setAttribute('d', mouth);
  p.tongue.setAttribute('cy', r1(y + q.ml * .95)); p.tongue.setAttribute('opacity', q.tongue.toFixed(2));
  const sy = clamp(1 + d.sq, .5, 1.5), sx = 1 / Math.sqrt(sy);
  p.all.setAttribute('transform', `translate(${r1(d.x)} ${r1(-d.y)}) rotate(${r1(d.lean * 3)}) scale(${sx.toFixed(3)} ${sy.toFixed(3)})`);
  const far = clamp(1 - d.y / 260, .45, 1);
  p.shadow.setAttribute('transform', `translate(${r1(d.x)} 0) scale(${(sx * far).toFixed(3)} 1)`);
}

const REST = () => ({ x: 0, y: 0, sq: 0, lean: 0, hl: 0, hr: 0, fx: 0, fy: 0, blink: 0 });

// A still slime in one mood, for the scale's buttons.
export function stillSlime(host, mood) {
  paint(build(host, '-98 -200 196 212'), mood, REST());
}

// The big one. step(dt) moves it on; the form's own frame loop calls it.
export function liveSlime(host, { calm = false } = {}) {
  const p = build(host);
  const d = REST();
  const v = { sq: 0, lean: 0, hl: 0, hr: 0, fx: 0, fy: 0, m: 0, y: 0, x: 0 };
  const aim = { sq: 0, lean: 0, fx: 0, fy: 0, x: 0 };
  let mood = 4, moodTo = 4, time = 0, nextBlink = 2, blinkAt = -1, air = false, plan = [];

  const spring = (key, to, stiff, damp, dt) => {
    v[key] += ((to - d[key]) * stiff - v[key] * damp) * dt;
    d[key] += v[key] * dt;
  };
  const at = (delay, run) => plan.push({ t: time + delay, run });
  const jump = speed => { air = true; v.y = speed; v.sq += 3.4; };

  function tick(dt) {
    time += dt;
    plan = plan.filter(s => (s.t <= time ? (s.run(), false) : true));
    // the mood overshoots a little, so an expression lands rather than fades in
    v.m += ((moodTo - mood) * 210 - v.m * 21) * dt;
    mood = clamp(mood + v.m * dt, 0, 4);
    const breath = Math.sin(time * 2.1) * .014;
    if (air) {
      v.y -= 1750 * dt;
      d.y += v.y * dt;
      if (d.y <= 0) {
        d.y = 0; air = false;
        v.sq += clamp(v.y / 130, -5.5, -1); v.hl -= 210; v.hr += 210; v.fy += 90; v.y = 0;
      }
    }
    spring('sq', air ? clamp(v.y / 5200, -.06, .14) : aim.sq + breath, 230, 13, dt);
    spring('lean', aim.lean, 120, 13, dt);
    spring('x', aim.x, 170, 16, dt);
    spring('fx', aim.fx + d.lean * 4, 150, 17, dt);
    spring('fy', aim.fy - d.sq * 26, 160, 15, dt);
    // horns trail whatever the body does, each at its own pace
    const drag = -v.lean * 3.4 - v.x * .05;
    spring('hl', drag - d.sq * 70 + (air ? v.y * .035 : 0) + Math.sin(time * 1.7) * 2.4, 95, 7.5, dt);
    spring('hr', drag + d.sq * 70 - (air ? v.y * .035 : 0) + Math.sin(time * 1.9 + 1) * 2.4, 82, 7, dt);
    if (blinkAt >= 0) {
      const k = (time - blinkAt) / .17;
      d.blink = k >= 1 ? 0 : 1 - Math.abs(k * 2 - 1);
      if (k >= 1) { blinkAt = -1; nextBlink = time + 1.8 + Math.random() * 3; }
    } else if (time > nextBlink) blinkAt = time;
  }

  paint(p, mood, d);
  return {
    get mood() { return mood; },
    // How high it is off the ground, as a share of its own width.
    get lift() { return d.y / 260; },
    // Follow a finger: `m` anywhere on the scale, `push` how fast it's moving sideways.
    feel(m, push = 0) {
      moodTo = clamp(m, 0, 4);
      aim.lean = clamp(push, -1, 1); aim.fx = (moodTo - 2) * 4.5;
      if (calm) { mood = moodTo; paint(p, mood, REST()); }
    },
    // The answer is in: each mood says so its own way.
    react(m) {
      moodTo = m; aim.lean = 0; aim.fx = 0;
      if (calm) { mood = m; paint(p, m, REST()); return; }
      if (m === 4) { aim.sq = -.24; at(.11, () => { aim.sq = 0; jump(640); }); at(.2, () => { v.fx += 60; }); }
      else if (m === 3) { aim.sq = -.15; at(.09, () => { aim.sq = 0; jump(410); }); }
      else if (m === 2) { v.lean += 9; at(.16, () => { v.lean -= 16; }); at(.32, () => { v.lean += 8; }); }
      else if (m === 1) { aim.sq = -.2; aim.fy = 5; at(.5, () => { aim.sq = 0; aim.fy = 0; }); v.hl -= 120; v.hr += 120; }
      else { aim.sq = .1; for (let i = 0; i < 6; i++) at(.05 * i + .04, () => { aim.x = i % 2 ? 9 : -9; }); at(.36, () => { aim.x = 0; aim.sq = 0; v.sq -= 4.5; }); }
    },
    // A new question, or a pick: a hop in place.
    hop(power = 360) { if (!calm && !air) jump(power); },
    party() { if (!calm && !air) { aim.sq = -.22; at(.1, () => { aim.sq = 0; jump(620); }); } },
    look(x, y) { aim.fx = clamp(x, -1, 1) * 9; aim.fy = clamp(y, -1, 1) * 5; },
    step(dt) {
      if (calm) return;
      const n = dt > .02 ? 2 : 1;
      for (let i = 0; i < n; i++) tick(dt / n);
      paint(p, mood, d);
    },
  };
}
