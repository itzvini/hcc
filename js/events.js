// Club events (/events): the club world's calendar. Members ask for a slot, a public draw
// settles the ones two people want, and the page shows how each was decided.
//
// Five screens, each with an address of its own and each short enough to fit one screen:
//   /events        what's on, week by week
//   /events/host   asking for a slot, one question at a time: when, what, name, plan, send.
//                  A Club Night goes through the same five, with a month to pick from. A major is
//                  the team's, so there it's one short form to take part.
//   /events/yours  requests, invites and points
//   /events/guide  each kind of event: what it is, how it works, its limits
//   /events/rules  the club on any day, the rules for hosts, and what breaking one costs
// Anything longer (one event, the draw, the week's dates, who does what) opens in a sheet.
//
// The server owns every rule (lib/events.js). This file draws what it says and puts its
// answers into words: a refusal arrives as a code, never as display text. Times arrive in
// milliseconds and show in the reader's own clock, with New York's beside them, because the
// calendar runs on New York time.

import { t, getCurrentLang, appPath, langHref } from './i18n.js';
import { DISCORD_SVG } from './apply.js';
import { sk, skRegion } from './market/core/skel.js';

const app = () => document.getElementById('events-app');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const say = (key, vars = {}) => Object.entries(vars).reduce((s, [k, v]) => s.split(`{${k}}`).join(v), t(key));
const tx = (key, vars) => esc(say(key, vars));
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const phone = () => matchMedia('(max-width: 860px)').matches;

const WORLD_URL = 'https://high.rs/world?id=6b2b214d1b0bd0c79abd66a2';
const VERIFY_URL = 'https://support.highrise.game/en/articles/17758768-what-are-18-verified-only-rooms-and-worlds';
const HOUR = 3600000, DAY = 24 * HOUR, LEAD = 48 * HOUR, REST = 5 * DAY, ACCESS = HOUR;
const NY = 'America/New_York';

// The motion layer, bound late: if it never loads, everything here still works.
let mo = null;
import('./motion.js').then(m => { mo = m; }, () => {});

// What each type opens (the server has the same table, and decides).
const TYPES = { dj: [], trivia: ['quiz'], outfit: ['vote'], arcade: [], team: ['quiz'], hangout: [], other: [] };
const ALWAYS = ['deck', 'voice'];
const SOON = ['screen', 'vote'];
const ICON = {
  dj: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="2.4"/><path d="M12 6.4a5.6 5.6 0 0 1 5.6 5.6"/>',
  trivia: '<path d="M5 5h14v10H11l-4 4v-4H5z"/><path d="M10.2 8.9a1.9 1.9 0 1 1 2.6 1.8c-.5.2-.8.6-.8 1.1"/><path d="M12 13.4v.1"/>',
  outfit: '<path d="M12 8.4V7.6a1.9 1.9 0 1 0-1.9-1.9"/><path d="m12 8.4 8.2 6.1c.9.7.4 2-.7 2h-15c-1.1 0-1.6-1.3-.7-2z"/>',
  arcade: '<path d="M7 9h10a4 4 0 0 1 4 4.4l-.3 2.6a2.2 2.2 0 0 1-4 1L15.4 15H8.6l-1.3 2a2.2 2.2 0 0 1-4-1L3 13.4A4 4 0 0 1 7 9z"/><path d="M8.5 10.8v2.6M7.2 12.1h2.6M15.8 12.1h.1"/>',
  team: '<path d="M5 20V5l6 2.2L5 10"/><path d="M19 20V5l-6 2.2L19 10"/>',
  hangout: '<path d="M4 12.5V10a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v2.5"/><path d="M3 12.5a1.8 1.8 0 0 1 3.6 0V14h10.8v-1.5a1.8 1.8 0 0 1 3.6 0V18H3z"/>',
  other: '<path d="m12 4 2.1 5.3L19.5 12l-5.4 2.7L12 20l-2.1-5.3L4.5 12l5.4-2.7z"/>',
  club: '<path d="M4 18 3 8l5 4 4-7 4 7 5-4-1 10z"/>',
  show: '<rect x="3.5" y="7" width="17" height="12" rx="2.5"/><path d="m8.5 3.5 3.5 3.5 3.5-3.5M10.5 10.8v4.4l3.7-2.2z"/>',
  back: '<path d="m14.5 6-6 6 6 6"/>', next: '<path d="m9.5 6 6 6-6 6"/>', close: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>',
  hold: '<path d="M7.5 4.5h9L21 10l-9 10L3 10z"/><path d="M3 10h18M9 10l3 10 3-10"/>',
  rest: '<rect x="4" y="5.5" width="16" height="14" rx="3"/><path d="M4 10h16M8.5 3.5v4M15.5 3.5v4"/>',
  co: '<circle cx="9" cy="8.5" r="3.2"/><path d="M3 19c.4-3.4 2.9-5.2 6-5.2s5.6 1.8 6 5.2M15.5 5.7a3.2 3.2 0 0 1 0 5.6M17.6 14.3c2 .7 3.2 2.3 3.4 4.7"/>',
  early: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.2V12l3.2 2"/>',
  team2: '<path d="M12 3.5 19 6v5.5c0 4.4-2.9 7.4-7 9-4.1-1.6-7-4.6-7-9V6z"/><path d="m9 12 2.2 2.2L15.2 10"/>',
  news: '<path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15z"/><path d="M10 20.5a2.2 2.2 0 0 0 4 0"/>',
  help: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5v5.2M12 16.2v.1"/>',
  plus: '<path d="M12 5.5v13M5.5 12h13"/>', check: '<path d="m5.5 12.5 4.3 4.3 8.7-9.3"/>',
};
ICON.major = ICON.club;
const icon = name => `<svg class="ev-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[name] || ICON.other}</svg>`;
// A Club Night or a major: no slot and no draw. Members propose a Club Night, and apply for a part
// in a major. The Council decides both.
const BIG = ['club', 'major'];
const isBig = e => BIG.includes(e.kind);
const look = e => (e.kind === 'community' ? e.type : e.kind);
const typeName = e => t(`ev.t.${look(e)}`);
// A moderator reads a name before the calendar shows it. Until then the event goes by its type.
const shown = e => e.name || typeName(e);

const STEPS = ['when', 'what', 'name', 'plan', 'send'];
const PLAN = [20, 600]; // as in lib/events.js
const PATHS = { cal: '/events', host: '/events/host', yours: '/events/yours', guide: '/events/guide', rules: '/events/rules' };

let data = null;        // the newest answer from /api/events, { error: true }, or null before the first
const weeks = {};       // every week we hold, by its Monday
let screen = 'cal';     // one of PATHS
let step = 'when';      // on the host screen: one of STEPS, or 'done'
let week = null;        // the week on the calendar
let hostWeek = null;    // the week in the first question
let month = null;       // and for a Club Night or a major: the month on show, "2027-03"
let day = null;         // the day picked in it
const days = {};        // on a phone: the day on show, by screen and week
let open = null;        // the sheet on show: { kind, ... }
let card = 'community'; // on a phone: which card of the guide shows
let half = 'any';       // which part of the rules screen shows: 'any', 'rules' or 'points'
let busy = null;        // the action on its way: 'send', or `${what}:${event id}`
let armed = null;       // an action waiting for its second tap
let armTimer = 0;
let note = null;        // { kind, text, at }: what the last action said, and where it shows
let sent = null;        // what was just sent, for the last screen
let form = blank();
let edit = null;        // the answers in the sheet for a request the team asked about
let clock = 0;
function blank() { return { kind: 'community', slot: null, type: null, name: '', hours: 2, co: [], djs: [], plan: '', adult: null, role: null, pitch: '', rules: false }; }

/* ---------------------------------------------------------------- times */

// The server's clock, so a wrong one on someone's phone can't shift a deadline.
let drift = 0;
const now = () => Date.now() + drift;
const fmt = (ms, opts, zone) => {
  try { return new Date(ms).toLocaleString(getCurrentLang(), { ...opts, ...(zone ? { timeZone: zone } : {}) }); }
  catch { return new Date(ms).toLocaleString(); }
};
const neat = s => s.replace(/:00(?=\s?[AP]M)/gi, '');
const hm = (ms, zone) => neat(fmt(ms, { hour: 'numeric', minute: '2-digit' }, zone));
const brief = ms => neat(fmt(ms, { weekday: 'short', hour: 'numeric', minute: '2-digit' }));
const dated = ms => neat(fmt(ms, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }));
const long = ms => neat(fmt(ms, { weekday: 'long', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }));
// Inside a week the day's name is enough. Further off it needs its date.
const near = ms => (ms - now() > 6 * DAY ? dated : brief)(ms);
// Most languages write weekdays small, which reads wrong at the start of a line.
const up = s => s.charAt(0).toLocaleUpperCase(getCurrentLang()) + s.slice(1);
const span = e => `${fmt(e.startsAt, { weekday: 'long', month: 'short', day: 'numeric' })}, ${hm(e.startsAt)}\u00a0–\u00a0${hm(e.endsAt)}`;
// The moment New York's clocks show `hour` on `date`. Asked twice, as in lib/events.js.
function nyTime(date, hour) {
  const want = Date.parse(`${date}T00:00:00Z`) + hour * HOUR;
  let at = want;
  for (let i = 0; i < 2; i++) at += want - Date.parse(`${new Date(at).toLocaleString('sv-SE', { timeZone: NY }).replace(' ', 'T')}Z`);
  return at;
}
const isoDay = (ms, zone) => new Date(ms).toLocaleDateString('en-CA', zone ? { timeZone: zone } : undefined);
const plusWeek = (monday, by) => new Date(Date.parse(`${monday}T00:00:00Z`) + by * 7 * DAY).toISOString().slice(0, 10);
const dates = w => {
  const day = ms => fmt(ms, { month: 'short', day: 'numeric' }, NY);
  return `${day(w.slots[0].startsAt)} – ${day(w.slots.at(-1).startsAt)}`;
};
function until(ms) {
  const left = ms - now(), n = Math.abs(left);
  const [v, unit] = n >= 2 * DAY ? [left / DAY, 'day'] : n >= 90 * 60000 ? [left / HOUR, 'hour'] : [left / 60000, 'minute'];
  try { return new Intl.RelativeTimeFormat(getCurrentLang(), { numeric: 'always' }).format(Math.round(v), unit); }
  catch { return long(ms); }
}

/* ---------------------------------------------------------------- what the reader can do */

const liveWeeks = () => data.live.map(w => weeks[w]).filter(Boolean);
// "This week", "Next week", "In 3 weeks".
function weekName(w) {
  const n = Math.round((Date.parse(w.week) - Date.parse(data.here)) / (7 * DAY));
  if (n < 2) return t(n < 0 ? 'ev.a.prev' : n ? 'ev.w.next' : 'ev.w.here');
  try { return up(new Intl.RelativeTimeFormat(getCurrentLang(), { numeric: 'always' }).format(n, 'week')); } catch { return ''; }
}
const findSlot = id => { const w = id && liveWeeks().find(x => x.slots.some(s => s.slot === id)); return w ? { w, s: w.slots.find(s => s.slot === id) } : null; };
// A time for a Club Night or a major: "2027-04-10-3", like a slot, but on any day.
function bigSlot(id) {
  const m = /^(\d{4}-\d{2}-\d{2})-([0-3])$/.exec(id || '');
  if (!m) return null;
  const startsAt = nyTime(m[1], data.big.hours[m[2]]);
  return { slot: id, startsAt, endsAt: startsAt + 2 * HOUR };
}
const isFull = at => data.big.full.includes(at);
// Why it can't be proposed, in words, or ''.
function bigBlock(s) {
  const on = s.slot.slice(0, 10), { from, to, taken } = data.big;
  if (on < from || on > to) return t('ev.mo.far.club');
  if (isFull(on.slice(0, 7))) return t('ev.x.full.club');
  if (taken.some(e => e.startsAt < s.endsAt && e.endsAt > s.startsAt)) return t('ev.mo.taken');
  const rest = restUntil(s);
  return rest ? say('ev.f.rest', { when: long(rest) }) : '';
}
// The time chosen in the form, if it can still be had.
function picked() {
  if (isBig(form)) { const s = bigSlot(form.slot); return s && !bigBlock(s) ? s : null; }
  const at = findSlot(form.slot);
  return at && can(at.w, at.s) ? at.s : null;
}
// How long the event runs: what the host picked, or as long as the slot allows.
const lasts = s => Math.min(form.hours, s?.hours || 2);
// Two DJs for each hour, and a Club Night runs up to three that we know of. More than fit stay in
// the form, in case the host goes back to a longer one, but aren't shown or sent.
const djMost = () => 2 * (isBig(form) ? 3 : lasts(findSlot(form.slot)?.s));
const names = list => list.map(s => s.trim()).filter(Boolean);
const djNames = () => names(form.djs.slice(0, djMost()));
const hoursText = n => { try { return new Intl.NumberFormat(getCurrentLang(), { style: 'unit', unit: 'hour', unitDisplay: 'long' }).format(n); } catch { return `${n} h`; } };
const mine = () => data.mine?.events || [];
const proposed = () => mine().find(e => e.status === 'proposed' && e.role === 'host');
// Playing at an event isn't hosting it: a DJ's own calendar stays open.
const hosts = e => e.role === 'host' || e.role === 'cohost';
const mineOn = slot => mine().find(e => !e.invited && (hosts(e) || e.status !== 'asked') && e.slot === slot && ['asked', 'booked', 'missed', 'stopped'].includes(e.status));
const waiting = slot => mine().find(e => e.status === 'asked' && hosts(e) && !e.invited && Math.abs(e.startsAt - slot.startsAt) < REST);
const secondWeek = () => liveWeeks().find(w => w.phase === 'second' && w.second);
// A day more than a month ahead: nobody can ask for it yet.
const far = slot => slot.slot.slice(0, 10) > data.askTo;
const isOpen = e => ['asked', 'booked', 'proposed'].includes(e.status);
const invites = () => mine().filter(e => e.invited && isOpen(e));
const asksMore = () => mine().filter(e => e.role === 'host' && e.review === 'more' && isOpen(e) && e.startsAt > now());
// When someone rests until, for a given slot, or 0.
function restUntil(slot) {
  let from = 0;
  for (const on of [...(data.mine?.rest || [])].sort((a, b) => a - b)) if (Math.abs(on - (from || slot.startsAt)) < REST) from = on + REST;
  return from;
}
function blockText(b) {
  if (b.why === 'points') return b.until ? say('ev.b.points', { when: long(b.until) }) : t('ev.b.points.open');
  return t(`ev.b.${b.why}`);
}
const soonText = w => (w.opensAt ? say('ev.ph.soon', { when: long(w.times.opens) }) : t('ev.ph.soon.none'));

// Why the reader can't ask for this slot, in words, or '' when they can.
function slotBlock(w, slot) {
  const v = data.viewer, p = w.phase;
  if (slot.over || now() > slot.startsAt) return t('ev.x.over');
  if (p === 'soon') return soonText(w);
  if (p === 'list') return t('ev.x.list');
  if (far(slot)) return t('ev.x.far');
  if (p !== 'asking' && slot.startsAt - now() < LEAD) return t('ev.x.late');
  if (!v.authenticated) return '';
  if (v.holder && data.mine?.block) return blockText(data.mine.block);
  if (p === 'second' && v.holder && !w.second) return say('ev.x.second', { when: long(w.times.free) });
  if (waiting(slot)) return t('ev.x.one');
  const rest = restUntil(slot);
  return rest ? say('ev.f.rest', { when: long(rest) }) : '';
}
const can = (w, s) => s.takes && !mineOn(s.slot) && !slotBlock(w, s);

// What stands between the reader and hosting: a gate to pass, a reason, or null. With `kinds`
// the reason is only about this kind of event, so the other kinds stay within reach.
function hostStop() {
  const v = data.viewer, all = liveWeeks();
  if (all.every(w => w.phase === 'soon')) return { text: soonText(all[0]), how: true };
  if (!v.authenticated) return { gate: 'signin' };
  if (!v.linked) return { gate: 'link' };
  if (!v.holder) return { gate: 'holder' };
  if (data.mine?.block) return { text: blockText(data.mine.block), yours: true };
  if (form.kind === 'major') return majorStop();
  if (isBig(form)) return proposed() ? { text: t('ev.x.proposed'), yours: true, kinds: true } : null;
  const free = all.flatMap(w => w.slots.filter(s => s.takes).map(s => slotBlock(w, s)));
  return free.length && free.every(Boolean) ? { text: free[0], yours: true, kinds: true } : null;
}
// A major takes applications from the day the team puts it up until two weeks before it.
const applying = () => data.major && now() < data.major.applyUntil;
function majorStop() {
  const m = data.major;
  if (!m) return { text: t('ev.ma.none'), kinds: true };
  if (m.applied) return { text: t('ev.ma.have'), yours: true, kinds: true };
  return applying() ? null : { text: say('ev.ma.closed', { when: long(m.toldBy) }), kinds: true };
}
// The week the first question opens on: the one they pick first in, or the nearest with a real
// choice of times, or with any at all.
function askWeek() {
  const all = liveWeeks(), room = (w, least) => w.slots.filter(s => can(w, s)).length >= least;
  return (secondWeek() || all.find(w => room(w, 7)) || all.find(w => room(w, 1)) || all[1] || all[0])?.week || data.here;
}

// A code from the server, in words.
function errorText(out, w) {
  const code = out?.code, vars = { name: out?.name || '' };
  if (['points', 'pending', 'muted', 'banned'].includes(code)) return blockText({ why: code, until: out.until });
  if (code === 'rest') return say('ev.f.rest', { when: long(out.from) });
  if (code === 'list') return t('ev.x.list');
  if (code === 'second') return say('ev.x.second', { when: long((w || data).times.free) });
  if (['late', 'one', 'proposed'].includes(code)) return t(`ev.x.${code}`);
  if (['full', 'far'].includes(code) && isBig(form)) return t(`ev.${code === 'full' ? 'x.full' : 'mo.far'}.club`);
  if (code === 'closed') return data.major ? say('ev.ma.closed', { when: long(data.major.toldBy) }) : t('ev.ma.none');
  if (code === 'applied') return t('ev.ma.have');
  if (code === 'far') return t('ev.x.far');
  if (code === 'hours') return say('ev.f.long.p', { hours: hoursText(findSlot(form.slot)?.s.hours || 2) });
  if (code === 'holder' || code === 'link') return t(`ev.g.${code}.p`);
  if (code === 'signin') return t('ev.g.signin.h');
  if (code === 'soon' || code === 'week') return t('ev.ph.soon.none');
  if (['name', 'cohosts', 'djs', 'role', 'nobody', 'self', 'taken', 'gone', 'slow', 'rules', 'plan', 'adult'].includes(code)) return say(`ev.err.${code}`, vars);
  return t('ev.err.net');
}
// Which question an answer like that belongs to.
const STEP_FOR = { plan: 'plan', adult: 'plan', name: 'name', hours: 'name', cohosts: 'name', djs: 'name', nobody: 'name', self: 'name', taken: 'when', gone: 'when', list: 'when', second: 'when', late: 'when', one: 'when', rest: 'when', week: 'when', far: 'when', full: 'when', proposed: 'when' };

/* ---------------------------------------------------------------- small pieces */

const face = (p, cls = '') => `<span class="ev-face ${cls}" aria-hidden="true">${esc([...(p?.name || '?')][0].toUpperCase())}${p?.icon ? `<img src="${esc(p.icon)}" alt="" loading="lazy">` : ''}</span>`;
const tag18 = e => (e.explicit ? ' <i class="ev-18">18+</i>' : '');
const noteHtml = at => (note?.at === at ? `<div class="ev-note is-${note.kind}" role="${note.kind === 'bad' ? 'alert' : 'status'}">${esc(note.text)}</div>` : '');
const warn18 = () => `<div class="ev-adult"><b>${tx('ev.18.h')}</b><p>${tx('ev.18.p')}</p><a href="${VERIFY_URL}" target="_blank" rel="noopener noreferrer">${tx('ev.18.a')}</a></div>`;
const art = name => (Object.hasOwn(TYPES, name) ? `<img class="ev-art" src="/assets/events/${name}.webp" alt="" width="640" height="400">` : `<img class="ev-art" src="/assets/events/club.webp" alt="" width="1600" height="900">`);
const clubBtn = (cls = '') => `<a class="ev-btn ${cls}" href="${WORLD_URL}" target="_blank" rel="noopener noreferrer">${tx('ev.open')}</a>`;
const goBtn = (to, label, cls = '', kind = '') => `<a class="ev-btn ${cls}" href="${esc(langHref(PATHS[to]))}" data-view="${to}"${kind ? ` data-kind="${kind}"` : ''}>${tx(label)}</a>`;
const guideLink = () => `<a class="ev-link" href="${esc(langHref(PATHS.guide))}" data-view="guide">${tx('ev.hw.h')}</a>`;
const openBtn = (kind, label, cls = 'ev-link', at = '') => `<button type="button" class="${cls}" data-open="${kind}"${at ? ` data-at="${esc(at)}"` : ''}>${tx(label)}</button>`;

function phaseText(w) {
  const p = w.phase, times = w.times;
  if (p === 'soon') return soonText(w);
  if (p === 'asking') return say('ev.ph.asking', { when: near(times.closes) });
  if (p === 'list') return now() < times.draws ? say('ev.ph.list', { draw: brief(times.draws) }) : t('ev.ph.list.late');
  if (p === 'second') return say('ev.ph.second', { when: brief(times.free) });
  return t(`ev.ph.${p}`);
}

/* ---------------------------------------------------------------- the bar on top */

function tabsHtml() {
  const count = data && !data.error ? invites().length + asksMore().length + (secondWeek() ? 1 : 0) : 0;
  return Object.keys(PATHS).map(v => `<a href="${esc(langHref(PATHS[v]))}" data-view="${v}" ${screen === v ? 'aria-current="page"' : ''}>${tx(`ev.v.${v}`)}${v === 'yours' && count ? `<i class="ev-count">${count}</i>` : ''}</a>`).join('');
}
// What went wrong on the way back from Discord.
function alertHtml() {
  const code = new URLSearchParams(location.search).get('auth');
  if (!code || !appPath().startsWith('/events')) return '';
  const key = ['denied', 'state', 'highrise', 'discord'].includes(code) ? code : 'failed';
  return `<div class="ev-note is-bad" role="alert">${tx(`apply.err.${key}`)}</div>`;
}

/* ---------------------------------------------------------------- what's on */

// Everything ahead, in order: what's booked, the team's dates, Highrise's own shows.
function coming() {
  const all = [...data.next, ...data.ahead, ...liveWeeks().flatMap(w => w.shows)].filter(e => e.endsAt > now());
  return [...new Map(all.map(e => [e.id, e])).values()].sort((a, b) => a.startsAt - b.startsAt);
}
const listItem = e => `<li data-type="${esc(look(e))}"><button type="button" data-open="event" data-id="${esc(e.id)}">${icon(look(e))}<span><b>${esc(shown(e))}${tag18(e)}</b><small>${esc(dated(e.startsAt))}${e.host ? ` · ${esc(e.host.name)}` : e.kind === 'show' ? ` · ${esc(typeName(e))}` : ''}</small></span></button></li>`;

function posterHtml() {
  const e = data.next[0], live = e && e.startsAt <= now();
  const rest = coming().filter(x => x.id !== e?.id);
  return `
    <picture class="ev-poster-art" aria-hidden="true">
      <source srcset="/assets/events/club.avif" type="image/avif"><img src="/assets/events/club.webp" alt="" width="1600" height="900" fetchpriority="high">
    </picture>
    <span class="ev-lights" aria-hidden="true"><i></i><i></i><i></i></span>
    <h2>${tx('ev.h2')}</h2>
    <div class="ev-next ${live ? 'is-live' : ''}" ${e ? `data-type="${esc(look(e))}"` : ''}>
      ${e ? `
        <button type="button" class="ev-next-in" data-open="event" data-id="${esc(e.id)}">
          <span class="ev-next-ico">${icon(look(e))}</span>
          <span class="ev-next-body">
            <span class="ev-cap">${live ? '<i class="ev-dot" aria-hidden="true"></i>' : ''}${tx(live ? 'ev.now' : 'ev.next')}</span>
            <strong>${esc(shown(e))}${tag18(e)}</strong>
            <span>${e.host ? tx('ev.by', { type: typeName(e), host: e.host.name }) : tx('ev.by.team')}</span>
          </span>
          <span class="ev-next-when"><b>${esc(live ? say('ev.until', { time: hm(e.endsAt) }) : until(e.startsAt))}</b>${live ? '' : `<span>${esc(brief(e.startsAt))}</span>`}</span>
        </button>` : `<p class="ev-next-none"><span class="ev-cap">${tx('ev.next')}</span>${tx('ev.next.none')}</p>`}
      <div class="ev-next-act">${clubBtn('is-main')}${rest.length ? openBtn('coming', 'ev.all', 'ev-btn ev-only-phone') : ''}</div>
    </div>
    ${rest.length ? `<div class="ev-then"><div class="ev-then-top"><h3 class="ev-cap">${tx('ev.then')}</h3>${rest.length > 3 ? openBtn('coming', 'ev.all') : ''}</div><ul class="ev-list">${rest.slice(0, 3).map(listItem).join('')}</ul></div>` : ''}`;
}

function weekHtml(at) {
  const all = liveWeeks(), shown = weeks[at];
  if (shown && !all.includes(shown)) all.unshift(shown);      // a past week, from an old link
  if (all.length < 2) return `<strong class="ev-week-one">${esc(dates(all[0]))}</strong>`;
  const i = all.indexOf(shown);
  const turn = (by, name) => { const to = all[i + by]; return `<button type="button" class="ev-arrow" data-turn="${name}" data-week="${esc(to?.week || '')}" aria-label="${tx(`ev.a.${name}`)}${to ? `: ${esc(dates(to))}` : ''}" ${to ? '' : 'disabled'}>${icon(by < 0 ? 'back' : 'next')}</button>`; };
  return `<div class="ev-weeks" role="group" aria-label="${esc(`${weekName(shown)}, ${dates(shown)}`)}">${turn(-1, 'prev')}<span><b>${esc(weekName(shown))}</b>${esc(dates(shown))}</span>${turn(1, 'next')}</div>`;
}

// A slot nobody can take now: over, not open yet, or too close.
const shutKey = (w, s) => (s.startsAt < now() ? 'ev.s.over' : far(s) || ['soon', 'list', 'second'].includes(w.phase) ? 'ev.s.later' : 'ev.s.closed');
// One slot. On a phone its own time shows; on a wide screen the row's label has it.
function cell(w, s) {
  const e = s.event, my = mineOn(s.slot);
  let cls, top, sub, act = '';
  if (e) {
    cls = `is-booked${my ? ' is-mine' : ''}${s.over ? ' is-over' : ''}`;
    top = shown(e);
    sub = my?.role === 'host' ? t('ev.s.yours') : e.host ? e.host.name : typeName(e);
  } else if (my) { cls = 'is-mine is-asked'; top = my.name; sub = t('ev.s.mine'); }
  else if (can(w, s)) { cls = `is-free${s.asked ? ' is-asked' : ''}`; top = s.asked ? say('ev.s.asked', { n: s.asked }) : t('ev.s.free'); act = t(w.phase === 'asking' ? 'ev.s.ask' : 'ev.s.book'); }
  else if (s.asked) { cls = 'is-asked'; top = say('ev.s.asked', { n: s.asked }); sub = ''; }
  else { cls = 'is-shut'; top = t(shutKey(w, s)); sub = ''; }
  const e2 = e || my;
  const when = `${fmt(s.startsAt, { weekday: 'long', month: 'short', day: 'numeric' })}, ${hm(s.startsAt)}`;
  return `<button type="button" class="ev-slot ${cls}" ${e2 ? `data-type="${esc(look(e2))}"` : ''} data-slot="${esc(s.slot)}" data-in="${esc(w.week)}" aria-label="${esc(`${when}: ${top}${e2?.explicit ? ', 18+' : ''}${act || sub ? `, ${act || sub}` : ''}`)}"${screen === 'host' && form.slot === s.slot ? ' aria-current="true"' : ''}>
    <span class="ev-slot-time">${esc(hm(s.startsAt))}${offDay(s)}${inNY(s)}</span>
    <span class="ev-slot-in"><b>${esc(top)}${e2 ? tag18(e2) : ''}</b>${act ? `<em>${esc(act)}</em>${icon('plus')}` : sub ? `<span>${esc(sub)}</span>` : ''}</span>${e2 ? icon(look(e2)) : ''}</button>`;
}
// The calendar's days are New York's. Far from there, a late slot falls on another date.
function offDay(s) {
  const a = isoDay(s.startsAt), b = isoDay(s.startsAt, NY);
  return a === b ? '' : ` <i class="ev-off">${tx(a > b ? 'ev.s.nextday' : 'ev.s.prevday')}</i>`;
}
// New York's own time, for a reader whose clock says something else.
const inNY = (s, tag = 'small', end = 0) => (hm(s.startsAt) === hm(s.startsAt, NY) ? '' : `<${tag}>${tx('ev.ny', { time: hm(s.startsAt, NY) + (end ? ` – ${hm(end, NY)}` : '') })}</${tag}>`);
const perDay = w => w.slots.length / 7;
const daySlots = (w, d) => w.slots.slice(d * perDay(w), (d + 1) * perDay(w));
// The day a phone opens on: today while there's something left in it, else the first with room.
function dayOn(w) {
  const key = `${screen}:${w.week}`;
  if (days[key] !== undefined) return days[key];
  const all = [0, 1, 2, 3, 4, 5, 6];
  const room = all.find(d => daySlots(w, d).some(s => can(w, s)));
  if (screen === 'host') return findSlot(form.slot)?.w === w ? Math.floor(w.slots.findIndex(s => s.slot === form.slot) / perDay(w)) : room ?? 0;
  const on = all.find(d => isoDay(daySlots(w, d)[0].startsAt, NY) === isoDay(now(), NY) && daySlots(w, d).some(s => !s.over));
  return on ?? all.find(d => daySlots(w, d).some(s => s.event && !s.over)) ?? room ?? 0;
}
function gridHtml(w) {
  const on = dayOn(w), today = isoDay(now(), NY);
  const day = d => { const s = daySlots(w, d)[0].startsAt; return { s, name: fmt(s, { weekday: 'short' }, NY), n: fmt(s, { day: 'numeric' }, NY), now: isoDay(s, NY) === today }; };
  const dot = s => { const e = s.event || mineOn(s.slot); return `<i class="${e ? 'is-on' : s.asked ? 'is-asked' : ''}" ${e ? `data-type="${esc(look(e))}"` : ''}></i>`; };
  const seven = [0, 1, 2, 3, 4, 5, 6];
  return `
    <div class="ev-strip" role="group" aria-label="${tx('ev.a.cal')}">${seven.map(d => { const x = day(d); return `<button type="button" data-day="${d}" class="${x.now ? 'is-today' : ''}" aria-pressed="${d === on}" aria-label="${esc(fmt(x.s, { weekday: 'long', month: 'short', day: 'numeric' }, NY))}"><small>${esc(x.name)}</small><b>${esc(x.n)}</b><span aria-hidden="true">${daySlots(w, d).map(dot).join('')}</span></button>`; }).join('')}</div>
    <div class="ev-grid">
      <div class="ev-times" aria-hidden="true"><span></span>${daySlots(w, 0).map(s => `<span>${esc(hm(s.startsAt))}${offDay(s)}${inNY(s)}</span>`).join('')}</div>
      ${seven.map(d => { const x = day(d); return `<div class="ev-col ${x.now ? 'is-today' : ''} ${d === on ? 'is-on' : ''}" style="--i:${d}"><span class="ev-day"><small>${esc(x.name)}</small>${esc(x.n)}</span>${daySlots(w, d).map(s => cell(w, s)).join('')}</div>`; }).join('')}
    </div>`;
}
const phaseHtml = w => `<p class="ev-phase is-${esc(w.phase)}"><i aria-hidden="true"></i><span>${esc(phaseText(w))}</span></p>`;
function boardHtml() {
  const w = weeks[week];
  return `
    <div class="ev-board-top">${weekHtml(week)}<div class="ev-links">${w.draw ? openBtn('draw', w.draw.drawnAt ? 'ev.dr.a' : 'ev.dr.a.list') : ''}${guideLink()}</div></div>
    ${phaseHtml(w)}${gridHtml(w)}`;
}

/* ---------------------------------------------------------------- hosting: one question at a time */

const nameLen = () => [...form.name.trim()].length;
const within = (text, [min, max]) => { const n = [...text.trim()].length; return n >= min && n <= max; };
// What the plan still lacks: 'plan', 'adult' or ''.
const missing = f => (!within(f.plan, PLAN) ? 'plan' : f.adult === null ? 'adult' : '');
const details = f => ({ plan: f.plan.trim(), explicit: f.adult });
// The furthest question whose answers are all in place.
function reach() {
  if (!picked()) return 0;
  return !form.type ? 1 : nameLen() < 2 ? 2 : missing(form) ? 3 : 4;
}
function fits(wanted) {
  if (wanted === 'done') return sent ? 'done' : 'when';
  return STEPS[Math.min(Math.max(0, STEPS.indexOf(wanted)), reach())];
}

// What's been chosen so far. Each line goes back to its own question.
let ticketType = '';
function ticketHtml() {
  const stop = step === 'done' ? null : hostStop();
  // With one event already on its way, the ticket is that one.
  const major = form.kind === 'major' && data.major;
  const own = stop?.yours && (major ? mine().find(e => e.entry) : isBig(form) ? proposed() : mine().find(e => !e.invited && hosts(e) && ['asked', 'booked'].includes(e.status)));
  const f = step === 'done' && sent ? sent : own?.entry ? { ...blank(), ...own, djs: [], kind: 'major', role: own.entry.role, plan: own.entry.plan, council: own.entry.state === 'asked', ok: true, stub: own.entry.state !== 'no' }
    : major ? { ...blank(), kind: 'major', role: form.role, name: major.name, plan: form.pitch, startsAt: major.startsAt, endsAt: major.endsAt } : own ? { ...blank(), kind: own.kind, council: own.status === 'proposed', type: own.type, name: own.name, plan: own.plan || '', adult: own.explicit, startsAt: own.startsAt, endsAt: own.endsAt, asked: own.status === 'asked', ok: own.ok, stub: true } : form;
  const at = f.startsAt ? f : isBig(f) ? bigSlot(f.slot) : findSlot(f.slot)?.s, lock = step === 'done' || !!stop || form.kind === 'major';
  // The Council's yes sets how long a Club Night runs, so only the start shows.
  const ends = !at || f.kind === 'club' ? 0 : f.endsAt || at.startsAt + lasts(at) * HOUR;
  ticketType = isBig(f) ? f.kind : f.type || '';
  const line = (name, key, value, more = '') => `<${lock ? 'div' : 'button type="button"'} class="ev-line ${value ? 'is-set' : ''} ${step === name && !lock ? 'is-here' : ''}" ${lock ? '' : `data-step="${name}" ${STEPS.indexOf(name) > reach() ? 'disabled' : ''}`}><small>${tx(key)}</small>${value ? `<b>${value}</b>` : '<i class="ev-blank"></i>'}${value && more ? `<span>${more}</span>` : ''}</${lock ? 'div' : 'button'}>`;
  const co = names(f.co).join(', '), djs = (f === form ? djNames() : names(f.djs)).join(', ');
  const along = [co && `+ ${esc(co)}`, djs && `${tx('ev.d.dj')}: ${esc(djs)}`].filter(Boolean).join('<br>');
  return `
    <div class="ev-ticket-art">${art(f.type || (at && !isBig(f) ? 'hangout' : 'club'))}</div>
    <div class="ev-ticket-in">
      <span class="ev-cap">${ticketType ? icon(ticketType) : ''}${tx(isBig(f) ? `ev.t.${f.kind}` : 'ev.k.h')}</span>
      ${line('when', 'ev.k.when', at ? `${esc(fmt(at.startsAt, { weekday: 'short', month: 'short', day: 'numeric' }))}, ${esc(hm(at.startsAt))}${ends ? `\u00a0–\u00a0${esc(hm(ends))}` : ''}` : '', at ? inNY(at, 'i', ends) : '')}
      ${line('what', 'ev.k.what', f.role ? tx(`ev.ma.${f.role}`) : f.type ? tx(`ev.t.${f.type}`) : '')}
      ${line('name', 'ev.k.name', f.name.trim() ? esc(f.name.trim()) + tag18({ explicit: f.adult === true }) : '', along)}
      ${line('plan', 'ev.k.plan', f.plan.trim() ? `<span class="ev-line-plan">${esc(f.plan.trim())}</span>` : '')}
    </div>
    ${f.stub ? `<div class="ev-stub">${icon('check')}${tx(f.council ? 'ev.m.council' : f.asked ? 'ev.m.asked' : f.ok ? 'ev.m.booked' : 'ev.m.waits')}</div>` : ''}`;
}

const head = (key, more = '') => `<h3 class="ev-q" tabindex="-1">${tx(key)}</h3>${more}`;
const kindsHtml = () => `<div class="ev-week ev-kinds" role="group" aria-label="${tx('ev.kd.a')}">${['community', ...BIG].map(k => `<button type="button" data-kind="${k}" aria-pressed="${form.kind === k}"><b>${tx(isBig({ kind: k }) ? `ev.t.${k}` : 'ev.kd.own')}</b><span>${tx(`ev.kd.${k}.p`)}</span></button>`).join('')}</div>`;
// Another kind of event: what's typed stays, the time doesn't.
function setKind(kind) {
  if (kind !== form.kind) Object.assign(form, { kind, slot: null });
  month = day = note = null;
}
// A month to pick from, and the four times of the day picked. The days are New York's.
function monthHtml() {
  const { from, to, hours } = data.big, all = [];
  for (let m = from.slice(0, 7); m <= to.slice(0, 7);) { all.push(m); const d = new Date(`${m}-15T12:00:00Z`); d.setUTCMonth(d.getUTCMonth() + 1); m = d.toISOString().slice(0, 7); }
  if (!all.includes(month)) month = all.find(m => !isFull(m)) || all[0];
  const at = all.indexOf(month), full = isFull(month), utc = (iso, opts) => fmt(Date.parse(`${iso}T12:00:00Z`), opts, 'UTC');
  const first = `${month}-01`, lead = (new Date(`${first}T12:00:00Z`).getUTCDay() + 6) % 7;
  const count = new Date(Date.UTC(+month.slice(0, 4), +month.slice(5), 0)).getUTCDate();
  const dates = Array.from({ length: count }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`);
  const shut = d => full || d < from || d > to || hours.every((_, i) => bigBlock(bigSlot(`${d}-${i}`)));
  const turn = (by, name) => `<button type="button" class="ev-arrow" data-turn="${name}" data-mo="${all[at + by] || ''}" aria-label="${tx(`ev.mo.${name}`)}" ${all[at + by] ? '' : 'disabled'}>${icon(by < 0 ? 'back' : 'next')}</button>`;
  const on = day?.startsWith(month) && !shut(day) ? day : null;
  return `<div class="ev-big">
    <div class="ev-month">
      <div class="ev-month-top">${turn(-1, 'prev')}<b aria-live="polite">${esc(up(utc(first, { month: 'long', year: 'numeric' })))}</b>${turn(1, 'next')}</div>
      <div class="ev-month-days">${[1, 2, 3, 4, 5, 6, 7].map(d => `<small aria-hidden="true">${esc(utc(`2024-01-0${d}`, { weekday: 'short' }))}</small>`).join('')}
        ${dates.map((d, i) => `<button type="button" data-date="${d}" aria-pressed="${d === on}" aria-label="${esc(utc(d, { weekday: 'long', month: 'long', day: 'numeric' }))}" ${i ? '' : `style="grid-column-start:${lead + 1}"`} ${shut(d) ? 'disabled' : ''}>${i + 1}</button>`).join('')}</div>
    </div>
    <div class="ev-hours">${!on ? `<p>${tx(full ? 'ev.x.full.club' : 'ev.mo.far.club')}</p>` : `<h4><span>${esc(up(utc(on, { weekday: 'long', month: 'long', day: 'numeric' })))}</span>${tx('ev.mo.time')}</h4>
      ${hours.map((_, i) => { const s = bigSlot(`${on}-${i}`), no = bigBlock(s); return `<button type="button" data-hour="${s.slot}" ${no ? 'disabled' : ''} ${form.slot === s.slot ? 'aria-current="true"' : ''}><b>${esc(hm(s.startsAt))}${offDay(s)}</b>${no ? `<small>${tx('ev.mo.taken')}</small>` : inNY(s)}</button>`; }).join('')}`}</div>
  </div>`;
}
// Taking part in the team's major: what they'd be, what they'd do, and that's all.
function majorHtml() {
  const m = data.major, pick = r => `<label class="ev-pick"><input type="radio" name="role" value="${r}" ${form.role === r ? 'checked' : ''}><span>${tx(`ev.ma.${r}`)}</span></label>`;
  return `${head('ev.v.host')}${kindsHtml()}
    <form class="ev-form is-plan is-major" data-form="major" novalidate>
      <div class="ev-major"><h4>${tx('ev.ma.h', { name: m.name })}</h4>${m.plan ? `<p class="ev-plan">${esc(m.plan)}</p>` : ''}<p>${tx('ev.ma.p', { when: long(m.applyUntil) })}</p></div>
      <fieldset class="ev-field"><legend>${tx('ev.ma.role')}</legend><div class="ev-picks">${['host', 'dj'].map(pick).join('')}</div></fieldset>
      <label class="ev-field"><span>${tx('ev.ma.what')}</span><textarea name="pitch" rows="4" maxlength="${PLAN[1]}" placeholder="${tx(`ev.ma.pl.${form.role || 'host'}`)}">${esc(form.pitch)}</textarea><i class="ev-left" aria-hidden="true">${[...form.pitch].length}/${PLAN[1]}</i></label>
      ${agreeHtml()}
      ${noteHtml('host')}
      <button type="submit" class="ev-btn is-main ev-end" ${busy ? 'disabled' : ''}>${tx(busy === 'send' ? 'ev.f.sending' : 'ev.ma.send')}</button>
    </form>`;
}
const agreeHtml = () => `<div class="ev-agree"><label class="ev-tick"><input type="checkbox" name="rules" ${form.rules ? 'checked' : ''}><span>${tx('ev.f.rules')}</span></label>${openBtn('rules', 'ev.f.rules.a')}</div>`;
function whenHtml() {
  if (form.kind === 'major') return majorHtml();
  if (isBig(form)) return `${head('ev.q.when')}${noteHtml('host')}${kindsHtml()}<p class="ev-what-next">${tx('ev.mo.p')} ${openBtn('night', 'ev.ni.a')}</p>${monthHtml()}`;
  const w = weeks[hostWeek];
  return `${head('ev.q.when')}${noteHtml('host')}
    <div class="ev-board-top">${kindsHtml()}${weekHtml(hostWeek)}</div>
    ${secondWeek() === w ? `<div class="ev-note is-good">${tx('ev.m.second', { when: long(w.times.free) })}</div>` : phaseHtml(w)}
    ${gridHtml(w)}`;
}
const whatHtml = () => `${head('ev.f.type')}
  <div class="ev-types">${Object.keys(TYPES).map((k, i) => `<button type="button" class="ev-type" data-type="${k}" data-pick="${k}" aria-pressed="${form.type === k}" style="--i:${i}">
    <img src="/assets/events/${k}.webp" alt="" width="640" height="400" loading="lazy"><span>${icon(k)}<b>${tx(`ev.t.${k}`)}</b><small>${tx(`ev.ty.${k}`)}</small></span></button>`).join('')}</div>`;
// The people a host brings. Two lists, because co-hosts talk and DJs play.
function peopleHtml(key, list, most, note) {
  const label = tx(`ev.f.${key}`, { n: most }), all = list.slice(0, most);
  return `<fieldset class="ev-field"><legend>${label}</legend>
    ${all.length ? `<div class="ev-two">${all.map((v, i) => `<input type="text" name="${key}${i}" maxlength="33" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="${tx('ev.f.co.ph')} ${i + 1}" placeholder="${tx('ev.f.co.ph')}" value="${esc(v)}">`).join('')}</div>` : ''}
    ${all.length || key === 'dj' ? `<small>${tx(note)}</small>` : ''}
    ${all.length < most ? `<button type="button" class="ev-add" data-add="${key}">${icon('plus')}${tx(`ev.f.${key}.add`)}</button>` : ''}
  </fieldset>`;
}
function nameHtml() {
  const at = findSlot(form.slot), asking = at?.w.phase === 'asking', most = at?.s.hours || 2;
  return `${head('ev.q.name')}
    <form class="ev-form" data-form="name" novalidate>
      <label class="ev-field"><span>${tx('ev.f.name')}</span><input type="text" name="name" maxlength="28" autocomplete="off" enterkeyhint="next" value="${esc(form.name)}"><i class="ev-left" aria-hidden="true">${[...form.name].length}/28</i></label>
      ${isBig(form) ? '' : `<fieldset class="ev-field ev-long"><legend>${tx('ev.f.long')}</legend><div class="ev-picks">${[1, 2, 3].filter(n => n <= most).map(n => `<label class="ev-pick"><input type="radio" name="hours" value="${n}" ${lasts(at?.s) === n ? 'checked' : ''}><span>${esc(hoursText(n))}</span></label>`).join('')}</div>${most < 3 ? `<small>${tx('ev.f.long.p', { hours: hoursText(most) })}</small>` : ''}</fieldset>`}
      <div class="ev-along">${peopleHtml('co', form.co, 2, asking ? 'ev.f.co.p' : 'ev.f.co.p.book')}${peopleHtml('dj', form.djs, djMost(), 'ev.f.dj.p')}</div>
      ${noteHtml('host')}
      <button type="submit" class="ev-btn is-main ev-end">${tx('ev.go')}</button>
    </form>`;
}
// What a moderator reads: the plan, and whether it's 18+. Neither answer is picked for the host,
// so a skipped question can't pass for a no. Prizes get a notice, not a question: hosts can't
// give any (rule 5), and the plan is where they'd promise one.
function detailFields(f, type) {
  const pick = (name, value, picked, key) => `<label class="ev-pick"><input type="radio" name="${name}" value="${value}" ${picked ? 'checked' : ''}><span>${tx(key)}</span></label>`;
  return `<label class="ev-field"><span class="sr-only">${tx('ev.pl.a')}</span><textarea name="plan" rows="4" maxlength="${PLAN[1]}" placeholder="${tx(`ev.pl.${type}`)}">${esc(f.plan)}</textarea><i class="ev-left" aria-hidden="true">${[...f.plan].length}/${PLAN[1]}</i></label>
    <div class="ev-asks">
      <fieldset class="ev-field"><legend>${tx('ev.ad.q')}</legend><div class="ev-picks">${pick('adult', 'no', f.adult === false, 'ev.ad.no')}${pick('adult', 'yes', f.adult === true, 'ev.ad.yes')}</div><small>${tx('ev.ad.p')}</small></fieldset>
      <div class="ev-none"><b>${tx(isBig(f) ? 'ev.np.big.t' : 'ev.np.t')}</b><p>${tx(isBig(f) ? 'ev.np.big.p' : 'ev.np.p')}</p></div>
    </div>`;
}
const planHtml = () => `${head('ev.q.plan', `<p class="ev-what-next">${tx(isBig(form) ? 'ev.pl.p.big' : 'ev.pl.p')}</p>`)}
  <form class="ev-form is-plan" data-form="plan" novalidate>${detailFields(form, form.type)}
    ${noteHtml('host')}
    <button type="submit" class="ev-btn is-main ev-end">${tx('ev.go')}</button>
  </form>`;
function sendHtml() {
  const big = isBig(form), w = findSlot(form.slot)?.w, asking = w?.phase === 'asking';
  const then = big ? tx('ev.f.then.club') : `${asking ? tx('ev.f.then.ask', { draw: long(w.times.draws) }) : tx('ev.f.then.book')} ${tx('ev.f.public')}`;
  const tool = k => `<li class="${SOON.includes(k) ? 'is-soon' : 'is-on'}">${SOON.includes(k) ? '' : icon('check')}<span>${tx(`ev.tool.${k}`)}${SOON.includes(k) ? `<em>${tx('ev.soon')}</em>` : ''}</span></li>`;
  return `${head('ev.q.send')}
    <form class="ev-form" data-form="send" novalidate>
      <p class="ev-what-next">${then}</p>
      <div><span class="ev-label">${tx('ev.f.tools')}</span><ul class="ev-tools">${[...ALWAYS, ...TYPES[form.type], 'screen'].map(tool).join('')}<li class="${big ? 'is-on' : ''}">${big ? icon('check') : ''}<span>${tx('ev.tool.prizes')}<em>${tx(big ? 'ev.tool.big' : 'ev.tool.cn')}</em></span></li></ul></div>
      ${agreeHtml()}
      ${noteHtml('host')}
      <button type="submit" class="ev-btn is-main ev-end" ${busy ? 'disabled' : ''}>${tx(busy === 'send' ? 'ev.f.sending' : big ? 'ev.f.propose' : asking ? 'ev.f.send' : 'ev.f.book')}</button>
    </form>`;
}
// The last screen: what happens from here, with the dates.
function doneHtml() {
  const e = sent, major = e.kind === 'major', read = e.council ? 'ev.dn.big' : 'ev.dn.read', rows = major ? [] : [{ title: t(`${read}.t`), key: read }];
  const at = (ms, key) => { if (ms > now()) rows.push({ ms, key }); };
  if (major) { at(e.applyUntil, 'ev.ma.dn.close'); at(e.answerBy, 'ev.dn.council'); at(e.startsAt - ACCESS, 'ev.ma.dn.yes'); }
  else if (e.council) at(e.answerBy, 'ev.dn.council');
  if (names(e.co).length) at(e.asked ? e.times.closes : e.startsAt, 'ev.dn.co');
  if (!major) {
    if (e.asked) { at(e.times.draws, 'ev.dn.draw'); at(e.times.free, 'ev.dn.second'); } else at(e.startsAt - DAY, 'ev.dn.cancel');
    at(e.startsAt - ACCESS, names(e.djs).length ? 'ev.dn.access.dj' : 'ev.dn.access');
  }
  return `${head(major ? 'ev.ma.done' : e.council ? 'ev.dn.big.h' : e.asked ? 'ev.dn.ask.h' : 'ev.dn.book.h')}
    <ol class="ev-line-up">${rows.map((r, i) => `<li style="--i:${i}"><b>${esc(r.title || up(long(r.ms)))}</b><p>${tx(r.key)}</p></li>`).join('')}</ol>
    ${e.adult ? `<p class="ev-small">${tx('ev.18.h')}. <a href="${VERIFY_URL}" target="_blank" rel="noopener noreferrer">${tx('ev.18.a')}</a></p>` : ''}
    <div class="ev-row-act ev-end">${goBtn('yours', 'ev.see.yours', 'is-main')}${goBtn('cal', 'ev.see.cal')}</div>`;
}
function gateHtml(kind, back = '/events/host') {
  const v = data.viewer, wait = kind === 'holder' && !v.holdersAvailable;
  return `<div class="ev-gate">${head(`ev.g.${kind}.h`)}<p>${tx(wait ? 'ev.g.wait.p' : `ev.g.${kind}.p`)}</p>
    ${!v.authenticated ? `<a class="apply-discord-btn is-sm" href="/api/auth/discord/login?return=${encodeURIComponent(back)}"><span class="apply-discord-logo">${DISCORD_SVG}</span><span class="apply-discord-label">${tx('apply.signin.btn')}</span><span class="apply-discord-shine" aria-hidden="true"></span></a>` : ''}
    <div class="ev-links">${guideLink()}</div></div>`;
}
function stageHtml() {
  const stop = step === 'done' ? null : hostStop();
  if (stop?.gate) return gateHtml(stop.gate);
  if (stop) return `${stop.kinds ? head(form.kind === 'major' ? 'ev.v.host' : 'ev.q.when') + kindsHtml() : ''}<div class="ev-gate">${stop.kinds ? '' : head('ev.v.host')}<p>${esc(stop.text)}</p><div class="ev-row-act">${stop.yours ? goBtn('yours', 'ev.see.yours', 'is-main') : ''}${goBtn('guide', 'ev.hw.h')}</div></div>`;
  const i = STEPS.indexOf(step);
  const top = step === 'done' || form.kind === 'major' ? '' : `<div class="ev-stage-top">
      ${i ? `<button type="button" class="ev-back" data-back>${icon('back')}${tx('ev.back')}</button>` : ''}
      <span class="ev-n">${tx('ev.n', { n: i + 1, of: STEPS.length })}</span><span class="ev-bar" aria-hidden="true">${STEPS.map((_, n) => `<i class="${n <= i ? 'is-on' : ''}"></i>`).join('')}</span></div>`;
  return top + { when: whenHtml, what: whatHtml, name: nameHtml, plan: planHtml, send: sendHtml, done: doneHtml }[step]();
}

/* ---------------------------------------------------------------- yours */

const STATUS = { proposed: 'ev.m.council', asked: 'ev.m.asked', booked: 'ev.m.booked', lost: 'ev.m.lost', refused: 'ev.m.refused', cancelled: 'ev.m.cancelled', missed: 'ev.m.cancelled', stopped: 'ev.m.cancelled' };
function why(e) {
  if (e.status === 'missed' || e.status === 'stopped') return t(`ev.st.${e.status}`);
  if (e.status !== 'refused') return '';
  if (e.rule) return say('ev.m.re.rule', { n: e.rule, rule: t(`ev.rule.${e.rule}.t`) });
  if (['holder', 'rest', 'council', 'time', 'taken'].includes(e.reason)) return t(`ev.m.re.${e.reason}`);
  return e.reason === 'points' ? t('ev.b.points.open') : e.reason ? t(`ev.b.${e.reason}`) : '';
}
function actionBtn(what, e, label, cls = '') {
  const id = `${what}:${e.id}`;
  return `<button type="button" class="ev-btn ${cls} ${armed === id ? 'is-armed' : ''}" data-do="${esc(what)}" data-id="${esc(e.id)}" ${busy ? 'disabled' : ''}>${armed === id ? tx('ev.m.sure') : tx(label)}</button>`;
}
// Someone's part in a major: what they applied for, and what the Council said.
function entryCard(e, i) {
  const { role, state, answer, late, answerBy, plan } = e.entry, alive = state !== 'no' && e.status === 'booked' && e.startsAt > now();
  const line = e.status !== 'booked' ? '' : state === 'yes' ? t('ev.m.entry.yes') : late ? t('ev.m.entry.late') : state === 'asked' ? (answerBy > now() ? say('ev.m.rv.big', { when: long(answerBy) }) : t('ev.m.rv.late')) : '';
  return `
    <article class="ev-mine is-${state === 'yes' ? 'booked' : state === 'no' ? 'refused' : 'proposed'}" data-type="major" style="--i:${i}">
      <span class="ev-mine-ico">${icon('major')}</span>
      <div class="ev-mine-body">
        <div class="ev-mine-top"><strong>${esc(e.name)}</strong><span class="ev-state">${tx(e.status !== 'booked' ? STATUS[e.status] : { asked: 'ev.m.council', yes: 'ev.m.in', no: 'ev.m.notin' }[state])}</span></div>
        <p>${tx(`ev.m.entry.${role}`)} · ${esc(up(span(e)))}</p>
        <p class="ev-small">${esc(plan)}</p>
        ${answer ? `<div class="ev-note is-ask">${tx('ev.m.entry.no')}<q>${esc(answer)}</q></div>` : line ? `<p class="ev-small">${esc(line)}</p>` : ''}
      </div>
      ${alive ? `<div class="ev-mine-act">${actionBtn('withdraw', e, state === 'yes' ? 'ev.m.out' : 'ev.m.unpropose')}</div>` : ''}
    </article>`;
}
function myCard(e, i) {
  if (e.entry) return entryCard(e, i);
  const alive = isOpen(e), dj = e.role === 'dj';
  const invite = e.invited && alive;
  const late = e.status === 'booked' && e.role === 'host' && e.startsAt - now() < DAY;
  const lines = [];
  const ahead = alive && e.role === 'host' && e.startsAt > now(), more = ahead && e.review === 'more';
  if (invite) lines.push(t(dj ? 'ev.m.invite.dj.p' : 'ev.m.invite.p'));
  else if (ahead && !more) lines.push(e.status === 'proposed' ? (e.answerBy > now() ? say('ev.m.rv.big', { when: long(e.answerBy) }) : t('ev.m.rv.late')) : [t(`ev.m.rv.${!e.ok ? 'waiting' : isBig(e) ? 'council' : 'ok'}`), e.ok && e.status === 'booked' ? t('ev.m.pass') : ''].join(' ').trim());
  if (why(e) && !e.answer) lines.push(why(e));
  if (armed === `withdraw:${e.id}` && late) lines.push(t('ev.m.late'));
  const buttons = invite ? actionBtn('yes', e, 'ev.m.yes', 'is-main') + actionBtn('no', e, 'ev.m.no')
    : !alive || e.startsAt <= now() ? ''
      : e.role !== 'host' ? actionBtn('no', e, dj ? 'ev.m.out' : 'ev.m.leave')
        : (more ? `<button type="button" class="ev-btn is-main" data-open="detail" data-id="${esc(e.id)}">${tx('ev.m.more.a')}</button>` : '')
          + (e.room ? `<button type="button" class="ev-btn" data-open="dj" data-id="${esc(e.id)}">${tx('ev.f.dj.add')}</button>` : '') + actionBtn('withdraw', e, { asked: 'ev.m.withdraw', proposed: 'ev.m.unpropose' }[e.status] || 'ev.m.cancel');
  return `
    <article class="ev-mine is-${esc(invite ? 'invite' : e.status)}${alive && !e.ok ? ' is-unread' : ''}" data-type="${esc(look(e))}" style="--i:${i}">
      <span class="ev-mine-ico">${icon(look(e))}</span>
      <div class="ev-mine-body">
        <div class="ev-mine-top"><strong>${invite ? tx(dj ? 'ev.m.invite.dj' : 'ev.m.invite', { host: e.host.name }) : esc(e.name) + tag18(e)}</strong>${invite ? '' : `<span class="ev-state">${tx(e.status === 'booked' && !e.ok ? 'ev.m.waits' : STATUS[e.status])}</span>`}</div>
        <p>${isBig(e) ? `${esc(typeName(e))} · ` : ''}${invite ? `${esc(e.name)}, ${esc(span(e))}` : esc(up(span(e)))}${e.role !== 'host' && !invite ? ` · ${tx(dj ? 'ev.m.role.dj' : 'ev.m.role', { host: e.host.name })}` : ''}</p>
        ${e.invites.length && alive ? `<p class="ev-co">${e.invites.map(c => `<span class="is-${esc(c.state)}">${tx(`ev.m.co.${c.state}`, { name: c.as === 'dj' ? `DJ ${c.name}` : c.name })}</span>`).join('')}</p>` : ''}
        ${more ? `<div class="ev-note is-ask">${tx('ev.m.rv.more')}${e.note ? `<q>${esc(e.note)}</q>` : ''}</div>` : ''}
        ${e.answer ? `<div class="ev-note is-ask">${esc(why(e))}<q>${esc(e.answer)}</q></div>` : ''}
        ${lines.map(l => `<p class="ev-small">${esc(l)}</p>`).join('')}
      </div>
      ${buttons ? `<div class="ev-mine-act">${buttons}</div>` : ''}
    </article>`;
}
function yoursHtml() {
  const v = data.viewer, m = data.mine;
  if (!v.authenticated) return gateHtml('yours', '/events/yours');
  const points = (m?.points || []).reduce((n, p) => n + p.points, 0), list = mine(), second = secondWeek();
  return `
    <div class="ev-me">
      ${face({ name: v.profile.name || v.profile.username, icon: v.profile.highriseIcon || v.profile.avatar }, 'is-big')}
      <div class="ev-me-who"><h2 tabindex="-1">${esc(v.profile.name || v.profile.username)}</h2>
        ${m ? `<span>${tx('ev.m.hosted', { n: m.hosted })}${points ? ` · ${tx('ev.m.points', { n: points })}` : ''}</span>` : ''}</div>
      <a class="apply-logout" href="/api/auth/logout?return=%2Fevents">${tx('apply.logout')}</a>
    </div>
    ${m?.block ? `<div class="ev-note is-bad">${esc(blockText(m.block))}</div>` : ''}
    ${noteHtml('mine')}
    ${second ? `<div class="ev-note is-good ev-note-go"><span>${tx('ev.m.second', { when: long(second.times.free) })}</span>${goBtn('host', 'ev.see.slot', 'is-main')}</div>` : ''}
    ${!v.linked || !v.holder ? gateHtml(v.linked ? 'holder' : 'link') : list.length ? `<h3 class="ev-cap">${tx('ev.m.h')}</h3><div class="ev-mines">${list.map(myCard).join('')}</div>`
    : m?.block ? '' : `<div class="ev-empty">${art('hangout')}<p>${tx('ev.m.none')}</p>${goBtn('host', 'ev.see.slot', 'is-main')}</div>`}`;
}

/* ---------------------------------------------------------------- the guide */

// Each kind of event side by side, with the same five lines so they can be compared, and what
// goes for all of them underneath. On a phone one shows at a time.
const LIMITS = ['many', 'when', 'long', 'who', 'prize'];
function guideHtml() {
  const kinds = ['community', ...BIG], name = k => t(k === 'community' ? 'ev.kd.own' : `ev.t.${k}`);
  const limit = (k, x) => tx(k === 'community' ? `ev.gd.own.${x}` : x === 'many' ? `ev.kd.${k}.p` : `ev.gd.${x === 'when' ? k : 'big'}.${x}`);
  const also = { community: ['how', 'ev.hw.w'], club: ['night', 'ev.ni.a'] };
  const tab = (k, label) => `<button type="button" data-card="${k}" aria-pressed="${card === k}">${esc(label)}</button>`;
  return `
    <div class="ev-guide-top"><h2 tabindex="-1">${tx('ev.hw.h')}</h2><p>${tx('ev.gd.p')}</p><div class="ev-links">${openBtn('roles', 'ev.ro.h')}</div></div>
    <div class="ev-half" role="group" aria-label="${tx('ev.kd.a')}">${kinds.map(k => tab(k, k === 'community' ? t('ev.k.h') : name(k))).join('')}${tab('all', t('ev.gd.all'))}</div>
    <div class="ev-guide-in">${kinds.map((k, i) => `
      <article class="ev-glass ev-gcard ${card === k ? 'is-on' : ''}" data-type="${k === 'community' ? 'hangout' : k}" style="--i:${i}">
        <div class="ev-gcard-top"><img src="/assets/events/${['hangout', 'dj', 'club'][i]}.webp" alt="" width="640" height="400"><h3>${icon(k === 'community' ? 'other' : k)}${esc(name(k))}</h3></div>
        <p>${tx(`ev.gd.${k}.p`)}</p>
        <ol>${[1, 2, 3].map(n => `<li>${tx(`ev.gd.${k === 'community' ? 'own' : k}.${n}`)}</li>`).join('')}</ol>
        <dl>${LIMITS.map(x => `<div><dt>${tx(`ev.gd.k.${x}`)}</dt><dd>${limit(k, x)}</dd></div>`).join('')}</dl>
        <div class="ev-row-act">${goBtn('host', k === 'community' ? 'ev.see.slot' : `ev.gd.${k}.go`, 'is-main', k)}${also[k] ? openBtn(...also[k], 'ev-btn') : ''}</div>
      </article>`).join('')}
      <section class="ev-glass ev-gall ${card === 'all' ? 'is-on' : ''}" style="--i:3"><h3 class="ev-cap">${tx('ev.gd.all')}</h3>
        <ul>${['hold', 'co', 'early', 'news', 'adult'].map(x => `<li>${x === 'adult' ? '<i class="ev-18">18+</i>' : icon(x)}<span><b>${tx(`ev.gd.${x}.t`)}</b>${tx(`ev.gd.${x}.p`)}</span></li>`).join('')}</ul></section>
    </div>`;
}

/* ---------------------------------------------------------------- the rules */

// What anyone may do in the club when nothing is booked.
const ANY = { all: ['hangout', 3], dj: ['dj', 4], help: ['help', 2] };
const anyHtml = () => `<section class="ev-any"><h2 class="ev-h3" tabindex="-1">${tx('ev.dy.h')}</h2><p>${tx('ev.dy.p')}</p>
  <div class="ev-any-in">${Object.entries(ANY).map(([k, [ico, n]], i) => `<article data-type="${ico}" style="--i:${i}"><h3>${icon(ico)}${tx(`ev.dy.${k}.t`)}</h3><ul>${Array.from({ length: n }, (_, x) => `<li>${tx(`ev.dy.${k}.${x + 1}`)}</li>`).join('')}</ul></article>`).join('')}</div>
  <div class="ev-row-act">${clubBtn('is-main')}${goBtn('host', 'ev.v.host')}</div></section>`;
// On a phone the rules for hosts and the points take turns. On a wide screen they share one.
const rulesPage = () => `<div class="ev-half ev-parts" role="group" aria-label="${tx('ev.v.rules')}">${[['any', 'ev.v.any'], ['rules', 'ev.v.hosting'], ['points', 'ev.pt.unit']].map(([h, key]) => `<button type="button" data-half="${h}" aria-pressed="${half === h}">${tx(key)}</button>`).join('')}</div>
  ${half === 'any' ? anyHtml() : `<div class="ev-book-in">${rulesHtml()}</div>`}`;

function rulesHtml(at = 'page') {
  const title = (key, tag) => `<${tag} class="ev-h3" ${tag === 'h2' ? 'tabindex="-1"' : ''}>${tx(key)}</${tag}>`;
  return `
    <section class="ev-rules-in ${half === 'rules' || at !== 'page' ? 'is-on' : ''}">${title('ev.r.h', at === 'page' ? 'h2' : 'h3')}<p>${tx('ev.r.p')}</p>
      <ol class="ev-rules">${Array.from({ length: 11 }, (_, i) => `<li><details name="ev-rule-${at}"><summary><i>${i + 1}</i><b>${tx(`ev.rule.${i + 1}.t`)}</b>${icon('plus')}</summary><p>${tx(`ev.rule.${i + 1}.p`)}</p></details></li>`).join('')}</ol></section>
    <section class="ev-points-in ${half === 'points' || at !== 'page' ? 'is-on' : ''}">${title('ev.pt.h', at === 'page' ? 'h2' : 'h3')}<p>${tx('ev.pt.p')}</p>
      <ol class="ev-ladder">${[1, 2, 3, 4].map(n => `<li style="--n:${n}"><b>${n}${n === 4 ? '+' : ''}</b><p>${tx(`ev.pt.${n}`)}</p></li>`).join('')}</ol></section>`;
}

/* ---------------------------------------------------------------- the sheets */

const sheetHead = (title, more = '', type = '') => `<div class="ev-sheet-head" ${type ? `data-type="${esc(type)}"` : ''}>${more}<h3 id="ev-sheet-h" tabindex="-1" autofocus>${title}</h3></div>`;
function eventSheet({ id }) {
  const all = Object.values(weeks);
  const e = all.flatMap(w => w.slots.map(s => s.event).filter(Boolean)).find(x => x.id === id) || coming().find(x => x.id === id);
  if (!e) return '';
  const how = say(`ev.how.${e.how || 'staff'}`, { n: e.of });
  const live = e.startsAt <= now() && e.endsAt > now(), own = mine().find(x => x.id === e.id), join = data.major?.id === e.id && applying() && !own;
  return `${art(look(e))}
    ${sheetHead(esc(shown(e)) + tag18(e), e.name ? `<span class="ev-cap">${icon(look(e))}${esc(typeName(e))}${isBig(e) && e.type ? `, ${tx(`ev.t.${e.type}`)}` : ''}</span>` : '', look(e))}
    <p class="ev-sheet-when">${esc(up(span(e)))}${inNY(e, 'small', e.endsAt)}</p>
    ${e.status === 'missed' || e.status === 'stopped' ? `<div class="ev-note is-bad">${tx(`ev.st.${e.status}`)}</div>` : ''}
    ${e.ok === false ? `<p>${tx('ev.d.waits')}</p>` : ''}${e.plan ? `<p class="ev-plan">${esc(e.plan)}</p>` : ''}
    ${e.kind === 'show' ? '' : `<dl class="ev-facts">
      <div><dt>${tx('ev.d.host')}</dt><dd>${e.host ? `${face(e.host)}${esc(e.host.name)}` : tx('ev.by.team')}</dd></div>
      ${e.cohosts.length ? `<div><dt>${tx('ev.d.co')}</dt><dd>${esc(e.cohosts.join(', '))}</dd></div>` : ''}
      ${e.djs.length ? `<div><dt>${tx('ev.d.dj')}</dt><dd>${esc(e.djs.join(', '))}</dd></div>` : ''}
      <div><dt>${tx('ev.d.how')}</dt><dd>${esc(how)}</dd></div>
    </dl>`}
    ${e.explicit ? warn18() : ''}
    ${e.kind === 'show' ? '' : `<p class="ev-small">${tx({ community: 'ev.d.all', major: 'ev.d.major' }[e.kind] || 'ev.d.team')}</p>`}
    ${live || own || join ? `<div class="ev-row-act">${live ? clubBtn('is-main') : ''}${join ? goBtn('host', 'ev.gd.major.go', 'is-main', 'major') : ''}${own ? goBtn('yours', 'ev.see.yours') : ''}</div>` : ''}`;
}
// A slot that isn't an event: yours waiting for the draw, or why it can't be taken.
function slotSheet({ slot, week: at }) {
  const w = weeks[at], s = w.slots.find(x => x.slot === slot), my = mineOn(slot);
  const text = my ? (my.status === 'asked' ? say('ev.ok.asked', { when: long(w.times.draws) }) : t('ev.ok.booked')) : slotBlock(w, s) || t('ev.x.over');
  return `${art(my ? my.type : 'hangout')}
    ${sheetHead(my ? esc(my.name) + tag18(my) : esc(t(s.asked ? 'ev.s.asked' : shutKey(w, s)).replace('{n}', s.asked)), my ? `<span class="ev-cap">${icon(my.type)}${tx('ev.s.mine')}</span>` : '', my?.type)}
    <p class="ev-sheet-when">${esc(up(span(s)))}${inNY(s, 'small', s.endsAt)}</p>
    <p>${esc(text)}</p>
    <div class="ev-row-act">${my || waiting(s) || restUntil(s) ? goBtn('yours', 'ev.see.yours', 'is-main') : openBtn('how', 'ev.hw.w', 'ev-btn')}${w.draw && !my ? openBtn('draw', w.draw.drawnAt ? 'ev.dr.a' : 'ev.dr.a.list', 'ev-btn', at) : ''}</div>`;
}
function howSheet({ week: at }) {
  // Told with real dates: the week on show, or the next one with a draw ahead.
  const ahead = x => ['soon', 'asking', 'list', 'second'].includes(x?.phase);
  const w = ahead(weeks[at]) ? weeks[at] : liveWeeks().find(ahead) || weeks[data.here];
  const here = { soon: -1, asking: 0, list: 1, second: 2, free: 3 }[w.phase], times = w.times;
  const when = { ask: times.closes, draw: times.draws, second: times.free };
  return `${sheetHead(tx('ev.hw.w'))}<p>${tx('ev.lead')}</p>
    <p class="ev-cap ev-hw-week">${data.last !== data.here ? `${esc(weekName(w))}, ` : ''}${esc(dates(w))}</p>
    <ol class="ev-line-up">${['ask', 'draw', 'second', 'free'].map((k, i) => `<li class="${i < here ? 'is-done' : i === here ? 'is-here' : ''}" ${i === here ? 'aria-current="step"' : ''} style="--i:${i}"><b>${tx(`ev.hw.${k}.t`)}</b><p>${esc(up(say(`ev.hw.${k}.p`, { when: when[k] ? long(when[k]) : '' })))}</p></li>`).join('')}</ol>
    <p class="ev-small">${tx('ev.hw.who')}</p>
    <div class="ev-row-act">${screen === 'guide' ? '' : goBtn('guide', 'ev.hw.kinds')}${w.draw ? openBtn('draw', w.draw.drawnAt ? 'ev.dr.a' : 'ev.dr.a.list', 'ev-btn', w.week) : ''}${openBtn('rules', 'ev.f.rules.a', 'ev-btn')}</div>`;
}
// The team asked for more: the same three answers, with what was sent before.
function detailSheet({ id }) {
  const e = mine().find(x => x.id === id);
  if (!e) return '';
  if (edit?.id !== id) edit = { id, kind: e.kind, plan: e.plan || '', adult: e.plan ? e.explicit : null };
  return `${sheetHead(tx('ev.q.plan'), `<span class="ev-cap">${icon(look(e))}${esc(e.name)}</span>`, look(e))}
    ${e.note ? `<div class="ev-note is-ask">${tx('ev.m.rv.more')}<q>${esc(e.note)}</q></div>` : `<p>${tx('ev.m.rv.more')}</p>`}
    <form class="ev-form is-plan" data-form="detail" novalidate>${detailFields(edit, e.type)}${noteHtml('detail')}
      <button type="submit" class="ev-btn is-main ev-end" ${busy ? 'disabled' : ''}>${tx(busy ? 'ev.f.sending' : 'ev.dt.send')}</button></form>`;
}
// One more DJ, for a host who needs one.
let extra = '';
function djSheet({ id }) {
  const e = mine().find(x => x.id === id);
  if (!e) return '';
  return `${sheetHead(tx('ev.f.dj.add'), `<span class="ev-cap">${icon(look(e))}${esc(e.name)}</span>`, look(e))}<p>${tx('ev.m.dj.p')}</p>
    <form class="ev-form" data-form="dj" novalidate><label class="ev-field"><span>${tx('ev.f.co.ph')}</span><input type="text" name="extra" maxlength="33" autocomplete="off" autocapitalize="off" spellcheck="false" value="${esc(extra)}"></label>${noteHtml('dj')}
      <button type="submit" class="ev-btn is-main ev-end" ${busy ? 'disabled' : ''}>${tx(busy ? 'ev.f.sending' : 'ev.f.dj.add')}</button></form>`;
}
// Who does what, for anyone who reads "the team" and wonders who that is.
const rolesSheet = () => `${sheetHead(tx('ev.ro.h'))}<ul class="ev-roles">${[['other', 'ev.d.host', 'ev.ro.host'], ['co', 'ev.d.co', 'ev.ro.co'], ['dj', 'ev.d.dj', 'ev.ro.dj'], ['team2', 'ev.ro.team.t', 'ev.ro.team'], ['club', 'ev.gd.big.who', 'ev.ro.council']]
  .map(([ico, name, what]) => `<li>${icon(ico)}<span><b>${tx(name)}</b>${tx(what)}</span></li>`).join('')}</ul>`;
// What a Club Night asks of its host, and what the team brings.
const nightSheet = () => `${art('club')}${sheetHead(tx('ev.t.club'))}<p>${tx('ev.gd.club.p')}</p>
  <div class="ev-night">${['you', 'team'].map(who => `<section><h4>${tx(`ev.ni.${who}`)}</h4><ul>${[1, 2, 3, 4].map(n => `<li>${icon('check')}<span>${tx(`ev.ni.${who}.${n}`)}</span></li>`).join('')}</ul></section>`).join('')}</div>
  <div class="ev-row-act">${screen === 'host' ? '' : goBtn('host', 'ev.gd.club.go', 'is-main', 'club')}${openBtn('roles', 'ev.ro.h', 'ev-btn')}</div>`;
const comingSheet = () => `${sheetHead(tx('ev.soon.h'))}<ul class="ev-list">${coming().map(listItem).join('')}</ul>`;

function drawSheet({ week: at }) {
  const w = weeks[at], d = w?.draw;
  const nav = `<div class="ev-draw-nav"><button type="button" class="ev-arrow" data-draw="-1" aria-label="${tx('ev.a.prev')}" ${at > data.first ? '' : 'disabled'}>${icon('back')}</button><span>${w ? esc(dates(w)) : ''}</span><button type="button" class="ev-arrow" data-draw="1" aria-label="${tx('ev.a.next')}" ${at < data.last ? '' : 'disabled'}>${icon('next')}</button></div>`;
  if (!d) return `${sheetHead(tx('ev.hw.draw.t'))}${nav}<p>${w ? esc(w.phase === 'asking' ? say('ev.dr.p.list', { draw: long(w.times.draws) }) : phaseText(w)) : ''}</p>`;
  const done = !!d.drawnAt;
  let last = null;
  const rows = d.rows.map(r => {
    const first = r.startsAt !== last; last = r.startsAt;
    const alone = d.rows.filter(x => x.slot === r.slot).length === 1;
    return `${first ? `<tr class="ev-dr-slot"><th colspan="3" scope="colgroup">${esc(up(neat(fmt(r.startsAt, { weekday: 'long', hour: 'numeric', minute: '2-digit' }))))}</th></tr>` : ''}
      <tr class="${r.won ? 'is-won' : ''}"><td data-type="${esc(r.type)}">${icon(r.type)}<span><b>${esc([r.host, ...r.cohosts].join(', '))}</b><small>${esc(r.name || t(`ev.t.${r.type}`))}</small></span></td>
      <td>${r.hosted}</td><td>${!done ? '–' : alone || r.ticket === null ? `<small>${tx('ev.dr.only')}</small>` : esc(String(r.ticket).padStart(6, '0'))}${r.won ? ` <span class="ev-won">${tx('ev.dr.won')}</span>` : ''}</td></tr>`;
  }).join('');
  const b = d.block;
  return `${sheetHead(tx(done ? 'ev.dr.h' : 'ev.dr.h.list'))}${nav}
    <p>${done ? tx('ev.dr.p') : tx('ev.dr.p.list', { draw: long(w.times.draws) })}</p>
    ${d.rows.length ? `<div class="ev-table"><table><thead><tr><th scope="col">${tx('ev.dr.who')}</th><th scope="col">${tx('ev.dr.hosted')}</th><th scope="col">${tx('ev.dr.num')}</th></tr></thead><tbody>${rows}</tbody></table></div>` : `<p class="ev-small">${tx('ev.dr.none')}</p>`}
    ${d.refused.length ? `<p class="ev-small">${tx('ev.dr.refused', { n: d.refused.length })}</p>` : ''}
    ${done && d.rows.length && !b ? `<p class="ev-small">${tx('ev.dr.noblock')}</p>` : ''}
    ${b ? `<details class="ev-check-it"><summary>${tx('ev.dr.check')}</summary>
      <p>${tx('ev.dr.check.p')}</p>
      <p><a href="https://etherscan.io/block/${esc(b.number)}" target="_blank" rel="noopener noreferrer">${tx('ev.dr.block', { n: Number(b.number).toLocaleString(getCurrentLang()) })}</a><code>${esc(b.hash)}</code></p>
      <ul>${d.rows.filter(r => r.ticket !== null).map(r => `<li><code>${esc(r.id)}</code><span>${esc(r.host)}</span><b>${esc(String(r.ticket).padStart(6, '0'))}</b></li>`).join('')}</ul></details>` : ''}`;
}
const SHEETS = { dj: djSheet, roles: rolesSheet, night: nightSheet, detail: detailSheet, event: eventSheet, slot: slotSheet, how: howSheet, coming: comingSheet, draw: drawSheet, rules: () => `${sheetHead(tx('ev.v.rules'))}${rulesHtml('sheet')}` };

const dialog = () => app()?.querySelector('.ev-sheet');
let undrag = null;
function showSheet(next) {
  const box = dialog(), html = SHEETS[next.kind](next);
  if (!box || !html) return;
  const fresh = !box.open;
  open = next;
  box.className = `ev-sheet is-${next.kind}`;
  box.innerHTML = `<div class="ev-sheet-in">${html}</div><button type="button" class="ev-x" data-close aria-label="${tx('ev.close')}">${icon('close')}</button>`;
  hush(box);
  box.style.translate = '';
  if (fresh) {
    box.showModal();
    undrag?.();
    undrag = phone() ? mo?.sheet(box, { onClose: () => box.close(), enabled: phone }) : null;
  } else { box.firstElementChild.scrollTop = 0; box.querySelector('#ev-sheet-h')?.focus({ preventScroll: true }); }
}

/* ---------------------------------------------------------------- putting it on the page */

const SCREENS = { cal: ['poster', 'board'], host: ['ticket', 'stage'], yours: ['yours'], guide: ['guide'], rules: ['rules'] };
const REGIONS = { tabs: tabsHtml, alert: alertHtml, poster: posterHtml, board: boardHtml, ticket: ticketHtml, stage: stageHtml, yours: yoursHtml, guide: guideHtml, rules: rulesPage };
const painted = {};
// A picture that won't load leaves the letter behind it.
const hush = box => box.querySelectorAll('.ev-face img').forEach(img => img.addEventListener('error', () => img.remove(), { once: true }));
// Draw some regions. One that came out the same stays as it is, so pictures don't flash and
// the reader's focus stays put. Only a `fresh` region plays its way in.
function paint(names = ['tabs', 'alert', ...SCREENS[screen]], fresh = '') {
  const el = app();
  if (!el || !data || data.error) return;
  for (const name of names) {
    const box = el.querySelector(`[data-region="${name}"]`);
    if (!box) continue;
    const html = REGIONS[name]();
    if (painted[name] === html && !fresh) continue;
    const on = box.contains(document.activeElement) ? document.activeElement : null;
    const key = on && ['data-slot', 'name', 'data-add', 'data-do', 'data-kind', 'data-date', 'data-turn', 'data-day', 'data-step', 'data-half', 'data-card', 'data-view'].map(a => (on.hasAttribute(a) ? `[${a}="${CSS.escape(on.getAttribute(a))}"]` : '')).find(Boolean);
    const caret = on?.selectionStart;
    painted[name] = html;
    box.className = box.className.replace(/ ?is-(fresh|back)\b/g, '') + (fresh ? ` is-fresh${fresh === 'back' ? ' is-back' : ''}` : '');
    box.innerHTML = html;
    box.hidden = !html.trim();
    if (name === 'ticket') box.dataset.type = ticketType;
    if (key) {
      const back = box.querySelector(key);
      back?.focus({ preventScroll: true });
      if (caret != null && back?.setSelectionRange && back.type === 'text') back.setSelectionRange(caret, caret);
    }
    hush(box);
  }
}
function build(fresh = 'in') {
  const el = app();
  for (const k of Object.keys(painted)) delete painted[k];
  if (data?.error) {
    el.innerHTML = `<section class="wrap"><div class="ev-glass ev-oops"><h2>${tx('ev.h2')}</h2><p>${tx('ev.err.load')}</p><button type="button" class="ev-btn" data-do="reload">${tx('apply.retry')}</button></div></section>`;
    return;
  }
  const bones = `<div class="ev-screen is-cal"><div class="ev-glass ev-poster"></div><div class="ev-glass ev-board">${skRegion(t('skel.events'), `<div class="ev-sk">${Array.from({ length: 28 }, (_, i) => sk('100%', 68, { i: i % 7, shape: 'tile' })).join('')}</div>`)}</div></div>`;
  el.innerHTML = `
    <section class="wrap">
      <nav class="ev-tabs" data-region="tabs" aria-label="${tx('ev.h2')}">${data ? '' : tabsHtml()}</nav>
      <div class="ev-alert" data-region="alert" hidden></div>
      <div class="ev-at">${data ? screenHtml() : bones}</div>
    </section><dialog class="ev-sheet" aria-labelledby="ev-sheet-h"></dialog>`;
  dialog().addEventListener('close', () => { open = null; dialog().style.translate = ''; });
  if (data) paint(undefined, fresh);
}
const screenHtml = () => `<div class="ev-screen is-${screen}">${SCREENS[screen].map(r => `<div class="${{ yours: 'ev-yours', guide: 'ev-guide', rules: 'ev-glass ev-book' }[r] || `ev-glass ev-${r}`}" data-region="${r}"></div>`).join('')}</div>`;

// Put a screen up. `back` plays it the other way round.
function place(next, wanted, { back = false, focus = true, keep = false } = {}) {
  const was = screen;
  screen = next;
  if (!keep) note = null;
  armed = null;
  if (next === 'host') {
    if (!hostWeek || (next !== was && !form.slot)) hostWeek = askWeek();
    step = hostStop() ? 'when' : fits(wanted);
    if (wanted === 'done' && sent) step = 'done';
    if (step === 'when') { const at = findSlot(form.slot); if (at) hostWeek = at.w.week; if (isBig(form) && form.slot) { day = form.slot.slice(0, 10); month = day.slice(0, 7); } }
    if (step !== 'done') sent = null;
    save();
  }
  dialog()?.close();
  if (next !== was || !app().querySelector(`.ev-screen.is-${next}`)) { app().querySelector('.ev-at').innerHTML = screenHtml(); SCREENS[next].forEach(r => delete painted[r]); paint(undefined, back ? 'back' : 'in'); }
  else { paint(['tabs', 'alert', ...(next === 'host' ? ['ticket'] : [])]); paint(next === 'host' ? ['stage'] : SCREENS[next], back ? 'back' : 'in'); }
  // The top of the screen, in case the last one was scrolled.
  const top = app().getBoundingClientRect().top;
  if (top < 0) scrollTo({ top: Math.max(0, scrollY + top - 76), behavior: 'instant' });
  if (!focus) return;
  const field = next === 'host' && ['name', 'plan'].includes(step) && matchMedia('(pointer: fine)').matches && app().querySelector(`.ev-form [name="${step}"]`);
  (field || app().querySelector('.ev-at :is(h2, h3)[tabindex]'))?.focus({ preventScroll: true });
}
// Move to a screen, as a page of its own in the browser's history.
function go(next, wanted = '', { replace = false, back = false, keep = false } = {}) {
  const from = screen === 'host' ? step : '';
  place(next, wanted, { back, keep });
  const url = next === 'cal' && week !== data.here ? `/events?week=${week}` : PATHS[next];
  history[replace ? 'replaceState' : 'pushState']({ ev: next === 'host' ? step : '', from }, '', url);
}
const nextStep = () => STEPS[reach()];

// What's typed so far lives through a sign-in or a reload, in this browser tab only.
const DRAFT = 'hcc-events-draft';
function save() {
  try {
    if (form.slot || form.type || form.name || form.pitch) sessionStorage.setItem(DRAFT, JSON.stringify({ ...form, rules: false, step }));
    else sessionStorage.removeItem(DRAFT);
  } catch { /* private mode: nothing is kept */ }
}
function restore() {
  try {
    const d = JSON.parse(sessionStorage.getItem(DRAFT));
    if (!d) return '';
    form = { ...blank(), kind: isBig(d) ? d.kind : 'community', slot: String(d.slot || '') || null, type: Object.hasOwn(TYPES, d.type) ? d.type : null, name: String(d.name || '').slice(0, 28), hours: [1, 2, 3].includes(d.hours) ? d.hours : 2, co: (Array.isArray(d.co) ? d.co : []).slice(0, 2).map(String), djs: (Array.isArray(d.djs) ? d.djs : []).slice(0, 6).map(String),
      role: ['host', 'dj'].includes(d.role) ? d.role : null, pitch: String(d.pitch || '').slice(0, PLAN[1]),
      plan: String(d.plan || '').slice(0, PLAN[1]), adult: typeof d.adult === 'boolean' ? d.adult : null };
    return d.step;
  } catch { return ''; }
}

const styles = () => new Promise(done => {
  if (document.querySelector('link[href="/css/events.css"]')) { done(); return; }
  const l = document.createElement('link');
  l.rel = 'stylesheet'; l.href = '/css/events.css'; l.onload = l.onerror = done;
  document.head.append(l);
});
// One answer: the week asked for, and every week anyone can act on. `data` is the newest one.
async function fetchWeek(at) {
  try {
    const res = await fetch(`/api/events${at ? `?week=${encodeURIComponent(at)}` : ''}`, { headers: { Accept: 'application/json' } });
    if (!res.ok) return null;
    const out = await res.json();
    drift = out.now - Date.now();
    for (const w of [out, ...out.more]) weeks[w.week] = { ...w, opensAt: out.opensAt };
    return out;
  } catch { return null; }
}
async function refresh() {
  const next = await fetchWeek(week);
  if (!next) return false;
  data = next;
  if (!weeks[week]) week = data.here;
  if (!liveWeeks().some(w => w.week === hostWeek)) hostWeek = askWeek();
  return true;
}

/* ---------------------------------------------------------------- what people do */

async function post(path, body) {
  try {
    const res = await fetch(`/api/events/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const out = await res.json().catch(() => ({}));
    return res.ok ? { ok: true, ...out } : { ok: false, ...out };
  } catch { return { ok: false }; }
}
// Say what's wrong, under the question it belongs to.
function complain(text, at = step) {
  note = { kind: 'bad', at: 'host', text };
  if (at !== step) go('host', at, { replace: true, back: true, keep: true });
  else paint(['stage']);
  const msg = app()?.querySelector('.ev-stage .ev-note.is-bad');
  if (msg && !calm()) mo?.shake(msg);
}
async function send() {
  if (busy) return;
  if (!form.rules) { complain(t('ev.err.rules')); app().querySelector('[name="rules"]')?.focus({ preventScroll: true }); return; }
  const s = picked(), w = findSlot(form.slot)?.w, asked = w?.phase === 'asking';
  if (!s) { form.slot = null; complain(t('ev.err.taken'), 'when'); return; }
  busy = 'send'; note = null; paint(['stage']);
  const out = await post('request', { kind: form.kind, slot: form.slot, type: form.type, name: form.name, ...(isBig(form) ? {} : { hours: lasts(s) }), cohosts: names(form.co), djs: djNames(), ...details(form), rules: form.rules });
  busy = null;
  if (out.ok) {
    sent = { ...form, djs: djNames(), stub: true, asked, council: isBig(form), answerBy: out.result?.answerBy, startsAt: s.startsAt, endsAt: s.startsAt + lasts(s) * HOUR, times: w?.times };
    form = blank();
    hostWeek = null;          // the next one starts on a week with room, not on this one
    await refresh();
    if (screen !== 'host') { save(); paint(); return; }
    go('host', 'done', { replace: true });
    if (!calm()) mo?.celebrate(app().querySelector('.ev-stub'));
    return;
  }
  const to = STEP_FOR[out.code];
  if (to === 'when' || out.code === 'hours') await refresh();
  if (to === 'when') form.slot = null;
  if (screen === 'host') complain(errorText(out, w), to);
}
async function sendEntry() {
  if (busy) return;
  const m = data.major, lacks = !form.role ? 'role' : !within(form.pitch, PLAN) ? 'plan' : !form.rules ? 'rules' : '';
  if (lacks) { complain(t(`ev.err.${lacks}`)); app().querySelector(`.ev-stage [name="${lacks === 'plan' ? 'pitch' : lacks}"]`)?.focus({ preventScroll: true }); return; }
  busy = 'send'; note = null; paint(['stage']);
  const out = await post('apply', { id: m.id, role: form.role, plan: form.pitch.trim(), rules: form.rules });
  busy = null;
  await refresh();
  if (!out.ok) { if (screen === 'host') { painted.stage = null; complain(errorText(out)); } return; }
  sent = { ...blank(), kind: 'major', role: form.role, name: m.name, plan: form.pitch, startsAt: m.startsAt, endsAt: m.endsAt, applyUntil: m.applyUntil, answerBy: m.toldBy, council: true, stub: true };
  form = blank();
  if (screen !== 'host') { save(); paint(); return; }
  go('host', 'done', { replace: true });
  if (!calm()) mo?.celebrate(app().querySelector('.ev-stub'));
}
async function sendDj() {
  if (busy || open?.kind !== 'dj') return;
  const { id } = open, name = extra.trim();
  const again = text => { note = { kind: 'bad', at: 'dj', text }; showSheet({ kind: 'dj', id }); const msg = dialog().querySelector('.ev-note.is-bad'); if (msg && !calm()) mo?.shake(msg); };
  if (!name) { again(t('ev.err.djs')); return; }
  busy = `dj:${id}`; note = null; showSheet({ kind: 'dj', id });
  const out = await post('dj', { id, name });
  busy = null;
  if (!out.ok && out.code !== 'gone') { again(errorText(out)); return; }
  extra = '';
  note = { kind: out.ok ? 'good' : 'bad', at: 'mine', text: out.ok ? say('ev.m.dj.ok', { name }) : errorText(out) };
  dialog()?.close();
  await refresh();
  paint();
}
// The answer to a moderator who asked for more.
async function sendDetail() {
  if (busy || !edit) return;
  const { id } = edit, lacks = missing(edit), again = text => {
    note = { kind: 'bad', at: 'detail', text };
    if (open?.kind !== 'detail') return;
    showSheet({ kind: 'detail', id });
    const msg = dialog().querySelector('.ev-note.is-bad');
    msg?.scrollIntoView({ block: 'nearest' });
    if (msg && !calm()) mo?.shake(msg);
  };
  if (lacks) { again(t(`ev.err.${lacks}`)); return; }
  busy = `detail:${id}`; note = null; showSheet({ kind: 'detail', id });
  const out = await post('details', { id, ...details(edit) });
  busy = null;
  if (!out.ok && out.code !== 'gone') { again(errorText(out)); return; }
  edit = null;
  note = { kind: out.ok ? 'good' : 'bad', at: 'mine', text: out.ok ? t('ev.ok.detail') : errorText(out) };
  dialog()?.close();
  await refresh();
  paint();
}
async function act(what, id) {
  const key = `${what}:${id}`, e = mine().find(x => x.id === id);
  if (!e || busy) return;
  clearTimeout(armTimer);
  // Anything that gives something up asks twice. The second tap has five seconds.
  if (what !== 'yes' && !(what === 'no' && e.invited) && armed !== key) {
    armed = key; note = null;
    armTimer = setTimeout(() => { armed = null; paint(['yours']); }, 5000);
    paint(['yours']);
    return;
  }
  armed = null; busy = key; paint(['yours']);
  const out = what === 'withdraw' ? await post('withdraw', { id }) : await post('cohost', { id, yes: what === 'yes' });
  busy = null;
  note = { kind: out.ok ? 'good' : 'bad', at: 'mine',
    text: !out.ok ? errorText(out) : t(what === 'withdraw' ? (e.entry ? (e.entry.state === 'yes' ? 'ev.ok.no' : 'ev.ok.unproposed') : { asked: 'ev.ok.withdrawn', proposed: 'ev.ok.unproposed' }[e.status] || 'ev.ok.cancelled') : `ev.ok.${what}`) };
  await refresh();
  paint();
}
// A tap on the calendar. Room to host leads on to the next question, anything else explains itself.
function tapSlot(id, at) {
  const w = weeks[at], s = w.slots.find(x => x.slot === id);
  if (!s) return;
  if (s.event) showSheet({ kind: 'event', id: s.event.id });
  else if (can(w, s)) { setKind('community'); form.slot = id; hostWeek = at; go('host', hostStop() ? 'when' : nextStep()); }
  else showSheet({ kind: 'slot', slot: id, week: at });
}
function setWeek(at) {
  if (screen === 'host') { hostWeek = at; note = null; paint(['stage']); return; }
  week = at;
  history.replaceState(history.state, '', at === data.here ? '/events' : `/events?week=${at}`);
  paint(['board']);
}
async function turnDraw(by) {
  const at = plusWeek(open.week, by);
  if (!weeks[at] && !await fetchWeek(at)) return;
  if (open?.kind === 'draw') showSheet({ kind: 'draw', week: at });
}
function back() {
  const before = STEPS[STEPS.indexOf(step) - 1];
  if (history.state?.from === before) history.back();
  else go('host', before, { replace: true, back: true });
}

let bound = false;
function bind() {
  if (bound) return;
  bound = true;
  const el = app();
  el.addEventListener('click', e => {
    const hit = a => e.target.closest(`[data-${a}]`);
    const view = hit('view'), d = name => hit(name)?.dataset[name];
    if (view) {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button) return;
      e.preventDefault();
      const to = view.dataset.view;
      if (!data || data.error) return;
      if (view.dataset.kind) setKind(view.dataset.kind);
      if (to === 'host') go('host', screen === 'host' ? 'when' : nextStep());
      else go(to, '', { back: Object.keys(PATHS).indexOf(to) < Object.keys(PATHS).indexOf(screen) });
    } else if (e.target === dialog() || hit('close')) dialog().close();
    else if (hit('open')) { if (d('open') === 'dj') { extra = ''; note = null; } showSheet({ kind: d('open'), id: hit('open').dataset.id, week: hit('open').dataset.at || (screen === 'host' ? hostWeek : week) }); }
    else if (hit('draw')) turnDraw(Number(d('draw')));
    else if (hit('kind')) { setKind(d('kind')); save(); paint(['ticket', 'stage']); }
    else if (hit('mo')) { month = d('mo'); day = null; paint(['stage']); }
    else if (hit('date')) {
      day = d('date'); form.slot = null; note = null; save(); paint(['ticket', 'stage']);
      if (phone()) el.querySelector('.ev-hours')?.scrollIntoView({ block: 'nearest', behavior: calm() ? 'instant' : 'smooth' });
    } else if (hit('hour')) { form.slot = d('hour'); go('host', nextStep()); }
    else if (hit('slot')) tapSlot(d('slot'), hit('slot').dataset.in);
    else if (hit('week')) setWeek(d('week'));
    else if (hit('day')) { days[`${screen}:${screen === 'host' ? hostWeek : week}`] = Number(d('day')); paint([screen === 'host' ? 'stage' : 'board']); }
    else if (hit('pick')) {
      form.type = d('pick');
      go('host', nextStep());
    } else if (hit('step')) go('host', d('step'), { back: STEPS.indexOf(d('step')) < STEPS.indexOf(step) });
    else if (hit('back')) back();
    else if (hit('add')) {
      const key = d('add'), list = key === 'dj' ? form.djs : form.co;
      list.push(''); painted.stage = null; paint(['stage']);
      el.querySelector(`[name="${key}${list.length - 1}"]`)?.focus();
    }
    else if (hit('half')) { half = d('half'); paint(['rules']); }
    else if (hit('card')) { card = d('card'); paint(['guide']); }
    else if (d('do') === 'reload') loadEvents();
    else if (hit('do')) act(d('do'), hit('do').dataset.id);
  });
  el.addEventListener('submit', e => {
    e.preventDefault();
    const which = e.target.dataset.form, focus = name => el.querySelector(`.ev-stage [name="${name}"]`)?.focus({ preventScroll: true });
    if (which === 'send') send();
    else if (which === 'major') sendEntry();
    else if (which === 'dj') sendDj();
    else if (which === 'detail') sendDetail();
    else if (which === 'name' && nameLen() < 2) { complain(t('ev.err.name')); focus('name'); }
    else if (which === 'plan' && missing(form)) { const lacks = missing(form); complain(t(`ev.err.${lacks}`)); focus(lacks); }
    else go('host', nextStep());
  });
  el.addEventListener('input', e => {
    const { name, value, checked } = e.target, inSheet = e.target.form?.dataset.form === 'detail', f = inSheet ? edit : form;
    if (name === 'extra') { extra = value; e.target.form.querySelector('.ev-note.is-bad')?.remove(); return; }
    if (!f) return;
    // The warning has done its job once they start on an answer.
    if (note?.kind === 'bad' && note.at !== 'mine') { note = null; e.target.form.querySelector('.ev-note.is-bad')?.remove(); }
    const left = e.target.closest('.ev-field')?.querySelector('.ev-left');
    if (left) left.textContent = `${[...value].length}/${e.target.maxLength}`;
    if (name === 'name') form.name = value;
    else if (name === 'hours') {
      // A longer event has room for more DJs, so this one answer redraws the question.
      form.hours = Number(value); painted.stage = null; paint(['stage', 'ticket']); save();
      el.querySelector('[name="hours"]:checked')?.focus({ preventScroll: true });
      return;
    }
    else if (name === 'plan') f.plan = value;
    else if (name === 'adult') f.adult = value === 'yes';
    else if (/^(co|dj)\d$/.test(name)) (name[0] === 'c' ? form.co : form.djs)[Number(name[2])] = value;
    else if (name === 'role') { form.role = value; e.target.form.elements.pitch.placeholder = t(`ev.ma.pl.${value}`); }
    else if (name === 'pitch') form.pitch = value;
    else if (name === 'rules') form.rules = checked;
    else return;
    if (inSheet) return;
    // Typing never redraws the question, only the ticket beside it.
    painted.stage = null;
    paint(['ticket']);
    save();
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) minute(); });
}
// Once a minute: the countdowns, and whatever changed on the server. Never under someone's
// fingers: while a question has focus in a field, it stays as it is.
async function minute() {
  if (document.hidden || document.body.dataset.tab !== 'events' || busy || armed || !data || data.error) return;
  if (!await refresh() || busy || armed) return;
  const typing = app().querySelector('.ev-form')?.contains(document.activeElement);
  // The slot went while they were answering: say so now, not at the end.
  if (screen === 'host' && step !== 'done' && step !== 'when' && !hostStop() && fits(step) === 'when') {
    form.slot = null;
    complain(t('ev.err.taken'), 'when');
    return;
  }
  paint(['tabs', ...SCREENS[screen].filter(r => !(typing && r === 'stage'))]);
}

const screenOf = () => Object.keys(PATHS).find(v => PATHS[v] === appPath().replace(/\/$/, '')) || 'cal';
export async function loadEvents() {
  if (!app()) return;
  const asked = new URLSearchParams(location.search).get('week');
  const answer = fetchWeek(asked);     // on its way while the styles load
  await styles();
  data = null;
  screen = screenOf();
  build();
  bind();
  data = await answer || { error: true };
  if (data.error) { build(); return; }
  week = weeks[asked] ? asked : data.here;
  const wanted = history.state?.ev || restore();
  if (!form.slot) restore();
  hostWeek = findSlot(form.slot)?.w.week || askWeek();
  screen = screenOf();
  if (screen === 'host') { step = hostStop() ? 'when' : fits(wanted); save(); history.replaceState({ ev: step, from: '' }, '', location.pathname + location.search); }
  build();
  clearInterval(clock);
  clock = setInterval(minute, 60000);
}

// The address changed under us: back, forward, or the site's own menu.
export function routeEvents() {
  if (!data || data.error || !app()) return;
  const to = screenOf(), wanted = history.state?.ev || '';
  if (to === 'cal') { const at = new URLSearchParams(location.search).get('week'); week = weeks[at] ? at : data.here; }
  if (to === screen && (to !== 'host' || wanted === step)) { dialog()?.close(); paint(); return; }
  place(to, wanted, { back: true });
}

export function rerenderEvents() {
  if (!data || !app()) return;
  const was = open;
  build('');
  if (was && !data.error) showSheet(was);
}
