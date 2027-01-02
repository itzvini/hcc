'use strict';

// Club events: members book the club world for their own events, and nobody picks who wins.
//
// This file is the rules, with no storage and no network: the calendar, the weekly draw,
// what a request must look like, and what hosting points lead to. lib/events-service.js
// runs them against the database, and test/events.test.mjs checks both.
//
// A week, in New York time (the calendar's own clock):
//   a month ahead    people can ask for a day. Being early wins nothing: it only holds a place in
//                    the week's draw. The days before the very first draw, too close for one, are
//                    first come, first served.
//   Thursday 12:00   of the week before: requests close and the list goes public. A moderator
//                    reads it and may only turn one down by naming a host rule.
//   Thursday 18:00   the draw. Whoever hosted least in 60 days comes first; a number breaks ties.
//   until Friday 18:00   people who lost pick first from what's left.
//   after that       first come, first served, until two days before the event.
//
// The number is sha256(block hash + ":" + request id), where the block is Ethereum's first
// one at or after 18:00. The list is public six hours before that block exists, so nobody
// can know the numbers in advance and anyone can work them out again afterwards.

const crypto = require('node:crypto');

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NY = 'America/New_York';

const SLOT_STARTS = [9, 12, 15, 19]; // New York hours, with at least one free before each: the host's rehearsal
const SLOT_HOURS = 2;             // how long an event runs unless its host says otherwise
const HOURS_MAX = 3;              // and the longest a member's own event can
const COHOSTS_MAX = 2;
const DJS_AN_HOUR = 2;             // and DJs apart from them, this many for each hour. Playing isn't hosting: it counts for nothing
const REST_DAYS = 5;               // one event a person in this many days, co-hosts included
const COUNT_DAYS = 60;             // how far back "hosted least" looks
const ASK_DAYS = 31;              // a day can be asked for this far ahead: a month, whichever month it is
const LEAD_HOURS = 48;             // and a free slot can be taken until this long before it starts
const ASKS_A_DAY = 6;              // requests a person may send in 24 hours, taken back or not
const CANCEL_HOURS = 24;           // cancelling later than this costs a point
const PASS_MINUTES = 60;           // the host's access opens this long before, to test and rehearse
const CALL_MINUTES = 15;           // 18+ goes on this long before, and a no-show is called this long after
const PROPOSE_MAX = 180;           // a Club Night or a major can be proposed this many days ahead at most
const RULES = 11;                  // the host rules, ev.rule.1 to ev.rule.11 in the locales

// What a host can run, and the club's tools each one opens. Every event has the deck and the voice:
// the host gets both, co-hosts the voice, DJs the deck.
const TYPES = {
  dj:      { tools: ['deck', 'voice'] },
  trivia:  { tools: ['deck', 'voice', 'quiz'] },
  outfit:  { tools: ['deck', 'voice', 'vote'] },
  arcade:  { tools: ['deck', 'voice'] },
  team:    { tools: ['deck', 'voice', 'quiz'] },
  hangout: { tools: ['deck', 'voice'] },
  other:   { tools: ['deck', 'voice'] },
};
// Tools the club world doesn't have yet. The form says "soon" beside them, and the bot
// doesn't ask a moderator to open them. Everyone gets the event's name on the big screen
// once it's there.
const TOOLS_SOON = ['screen', 'vote'];

// What isn't in the draw. Club Nights and majors give Creature Coins away, so the Council approves
// them, and there are at most `most` of them in `months`. A show is a Highrise Live date: it's on
// the calendar so nobody plans over it, and it takes no slot.
// Members propose a Club Night whole. A major is the team's: the team sets its date and theme, and
// members apply to be one of its hosts or DJs.
// In days: `ahead` is the notice a date needs, whoever runs it. `answer` is how long the Council
// has for a proposal, and halfway there the team is reminded. `last` is how close the date can get
// before a proposal nobody answered closes by itself. `apply` is when a major stops taking
// applications, `told` when everyone who applied has an answer, and `shut` when one still waiting closes.
const STAFF_KINDS = {
  club: { blocks: true, most: 4, months: 1, ahead: 7, answer: 2, last: 3 },
  major: { blocks: true, most: 1, months: 3, ahead: 28, apply: 14, told: 7, shut: 2 },
  show: { blocks: false },
};
const ROLES = ['host', 'dj']; // what a member can apply for at a major

/* ---------------------------------------------------------------- New York time */

const nyFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: NY, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
});
function nyParts(ms) {
  const p = Object.fromEntries(nyFormat.formatToParts(new Date(ms)).map(x => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, hour: +p.hour, asUtc: Date.UTC(+p.year, p.month - 1, +p.day, +p.hour, +p.minute, +p.second) };
}
// The moment New York's clocks show `hour` on `day`. Asked twice, because the offset at
// the first guess can be the one from the other side of a clock change.
function nyTime(day, hour) {
  const want = Date.parse(`${day}T00:00:00Z`) + hour * HOUR;
  let at = want;
  for (let i = 0; i < 2; i++) at += want - nyParts(at).asUtc;
  return at;
}
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
// A week is named by its Monday, e.g. "2026-01-19".
function weekOf(ms) {
  const { day } = nyParts(ms);
  return addDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));
}
// The last day people can ask for, in New York.
const lastDay = now => addDays(nyParts(now).day, ASK_DAYS);
const isWeek = v => /^\d{4}-\d{2}-\d{2}$/.test(v || '') && Number.isFinite(Date.parse(`${v}T00:00:00Z`)) && addDays(v, 0) === v
  && new Date(`${v}T00:00:00Z`).getUTCDay() === 1;

function weekTimes(week) {
  return {
    opens: nyTime(addDays(week, -ASK_DAYS), 0),
    closes: nyTime(addDays(week, -4), 12),
    draws: nyTime(addDays(week, -4), 18),
    free: nyTime(addDays(week, -3), 18),
    starts: nyTime(week, 0),
    ends: nyTime(addDays(week, 7), 0),
  };
}

// A slot is its New York day and its place in the day: "2026-01-21-1" is the noon one.
function slotAt(slot) {
  const m = /^(\d{4}-\d{2}-\d{2})-([0-3])$/.exec(slot || '');
  if (!m || addDays(m[1], 0) !== m[1]) return null;
  const startsAt = nyTime(m[1], SLOT_STARTS[m[2]]);
  return { slot, day: m[1], index: +m[2], week: weekOf(startsAt), startsAt, endsAt: startsAt + SLOT_HOURS * HOUR };
}
// The longest an event in the day's nth slot can run: the hour before the next slot stays free, so
// that one's hosts can rehearse.
const mostHours = i => Math.min(HOURS_MAX, (SLOT_STARTS[i + 1] ?? 24) - SLOT_STARTS[i] - PASS_MINUTES / 60);
const slotsOf = week => Array.from({ length: 7 }, (_, d) => SLOT_STARTS.map((_h, i) => slotAt(`${addDays(week, d)}-${i}`))).flat();

// The first week with a draw: the first whose requests close at least a day after the calendar
// opens, so there's always time to ask. The days before it go to whoever books first.
function firstDraw(opensAt) {
  let week = addDays(weekOf(opensAt), 7);
  while (weekTimes(week).closes < opensAt + DAY) week = addDays(week, 7);
  return week;
}

// When people can start asking for a week: a month before its Monday, or the opening itself.
const asksFrom = (week, opensAt) => Math.max(weekTimes(week).opens, opensAt ?? 0);

// The weeks anyone can act on: this one and all with a day inside the month ahead. Before the
// calendar opens there's only the first draw's week to look at.
function liveWeeks(now, opensAt) {
  if (opensAt === null) return [addDays(weekOf(now), 7)];
  if (now < opensAt) return [firstDraw(opensAt)];
  const out = [], last = lastDay(now);
  for (let w = weekOf(now); w <= last; w = addDays(w, 7)) out.push(w);
  return out;
}

// Where a week is: before its turn, asking, list (closed, waiting for the draw), second
// (people who lost pick first), free, or past. A late draw holds the week in "list".
function phaseOf(week, { now, opensAt, drawn }) {
  const t = weekTimes(week);
  if (opensAt === null || week < weekOf(opensAt) || now < asksFrom(week, opensAt)) return 'soon';
  if (week < firstDraw(opensAt)) return now < t.ends ? 'free' : 'past';
  if (now < t.closes) return 'asking';
  if (now >= t.ends) return 'past';
  if (now < t.draws || !drawn) return 'list';
  return now < t.free ? 'second' : 'free';
}

/* ---------------------------------------------------------------- Club Nights and majors */

// The New York days a member may propose a Club Night for, first and last.
const proposeDays = (kind, now) => [STAFF_KINDS[kind].ahead, PROPOSE_MAX].map(n => addDays(nyParts(now).day, n));
// The month or the quarter a date counts in, by its first month: "2027-01".
function periodOf(kind, ms) {
  const [year, month] = nyParts(ms).day.split('-').map(Number);
  return `${year}-${String(month - (month - 1) % STAFF_KINDS[kind].months).padStart(2, '0')}`;
}
// Whether the dates already on the calendar leave no room for one more of this kind then.
const isFull = (kind, ms, dates) => dates.filter(e => e.kind === kind && periodOf(kind, e.startsAt) === periodOf(kind, ms)).length >= STAFF_KINDS[kind].most;

/* ---------------------------------------------------------------- the draw */

const TICKETS = 1_000_000;
// A request's number in a draw: the first 12 hex digits of the hash, within a million.
const ticketFor = (blockHash, id) =>
  parseInt(crypto.createHash('sha256').update(`${String(blockHash).toLowerCase()}:${id}`).digest('hex').slice(0, 12), 16) % TICKETS;

// Who gets a slot, first to last: fewest hosted, then lowest number, then request id (two
// people can, once in a million, draw the same number).
const drawOrder = list => [...list].sort((a, b) => a.hosted - b.hosted || a.ticket - b.ticket || (a.id < b.id ? -1 : 1));

/* ---------------------------------------------------------------- a request */

// Letters, numbers and plain punctuation. No "<", "@", "/" or "`": the name goes to a
// Discord post and the club's big screen, and none of those belongs in it.
const NAME_RE = /^[\p{L}\p{M}\p{N} &'’!?.,:+\-–#%()♥★]{2,28}$/u;
function cleanName(raw) {
  const name = String(raw ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();
  return NAME_RE.test(name) && /[\p{L}\p{N}]/u.test(name) ? name : null;
}
// Highrise names: letters, numbers, "_", "." and "-".
const PERSON_RE = /^[\p{L}\p{N}_.\-]{2,32}$/u;
function cleanPeople(raw, most = COHOSTS_MAX) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) return null;
  const names = raw.map(n => String(n ?? '').trim().replace(/^@/, '')).filter(Boolean);
  if (names.length > most || !names.every(n => PERSON_RE.test(n))) return null;
  return new Set(names.map(n => n.toLowerCase())).size === names.length ? names : null;
}

// The host's plan, which a moderator reads before the event is approved, and a moderator's own
// note. Any letters and signs, over several lines. Control characters and the marks that turn
// text around go, and the page and the bot escape the rest.
const PLAN = { min: 20, max: 600 };
function cleanText(raw, { min, max }) {
  const text = String(raw ?? '').normalize('NFC').replace(/\r\n?/g, '\n')
    .replace(/[\u202a-\u202e\u2066-\u2069]/g, '').replace(/(?!\n)\p{Cc}/gu, ' ')
    .replace(/[^\S\n]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  const n = [...text].length;
  return n >= min && n <= max && /[\p{L}\p{N}]/u.test(text) ? text : null;
}

/* ---------------------------------------------------------------- hosting points */

// Why a host gets points, and the rule each one falls under. Kept apart from the Discord
// warnings: these only decide whether someone may host. `text` is what the bot says, to
// the moderator who picks it and to the host who gets it.
const REASONS = {
  noshow:    { points: 1, rule: 2, text: 'Didn\'t show up' },
  late:      { points: 1, rule: 2, text: 'Cancelled less than 24 hours ahead' },
  different: { points: 1, rule: 3, text: 'Ran a different event from the one booked' },
  callout:   { points: 1, rule: 7, text: 'Put someone down in front of the club' },
  barred:    { points: 2, rule: 1, text: 'Kept someone out of the event' },
  charged:   { points: 2, rule: 4, text: 'Charged for entry or asked for gold, gifts or votes' },
  prize:     { points: 2, rule: 5, text: 'Gave or promised a prize of their own' },
  promised:  { points: 2, rule: 6, text: 'Promised something from the club' },
  humiliate: { points: 2, rule: 7, text: 'Asked people to humiliate themselves to stay or to win' },
  lent:      { points: 2, rule: 8, text: 'Lent their host access' },
  explicit:  { points: 2, rule: 9, text: 'Played explicit music without saying so' },
  sold:      { points: 2, rule: 10, text: 'Used the event to trade or sell' },
  ignored:   { points: 2, rule: 11, text: 'Didn\'t stop when the team asked' },
  scam:      { points: 4, rule: 11, text: 'Scam or fake link' },
  hate:      { points: 4, rule: 9, text: 'Hate, sexual content or threats' },
  targeted:  { points: 4, rule: 11, text: 'Used the club\'s tools to go after someone' },
};
const APPEAL_HOURS = 24;
const POINT_DAYS = 60;

// A point counts once its 24 hours to appeal are over, or once another moderator has
// turned the appeal down. It stops counting after 60 days, unless it's one of the four that
// stopped someone from hosting for good (see standing).
function pointCounts(p, now) {
  if (p.state === 'removed' || now >= p.at + POINT_DAYS * DAY) return false;
  return p.state === 'upheld' || (p.state === 'open' && now >= p.at + APPEAL_HOURS * HOUR);
}
const countsFrom = p => (p.state === 'upheld' ? p.decidedAt || p.at : p.at + APPEAL_HOURS * HOUR);
const pointPending = (p, now) => p.state === 'appealed' || (p.state === 'open' && now < p.at + APPEAL_HOURS * HOUR);

// What someone's points mean for hosting: { points, pending, blocked, until, why, ids }.
//   1 point: a note on file.  2: 30 days off.  3: 60 days off.  4 or more: off until the
//   manager takes points away. Those four never run out, and `until` is null.
// Each step is worked out at the moment its point began to count, from what counted then,
// so an old point running out later doesn't shorten a step already taken.
// While two or more points are still open to appeal, hosting waits for the answer.
// `ids` are the points still on someone's record, the ones open to appeal included.
const sumOf = list => list.reduce((n, p) => n + p.points, 0);
function standing(points, now) {
  const open = points.filter(p => p.state !== 'removed' && pointPending(p, now));
  const kept = points.filter(p => p.state !== 'removed' && !pointPending(p, now)), stay = new Set();
  let until = 0;
  for (const at of kept.map(countsFrom)) {
    const then = kept.filter(p => countsFrom(p) <= at && at < p.at + POINT_DAYS * DAY), sum = sumOf(then);
    if (sum >= 4) then.forEach(p => stay.add(p));
    until = Math.max(until, sum >= 4 ? Infinity : sum === 3 ? at + 60 * DAY : sum === 2 ? at + 30 * DAY : 0);
  }
  const count = kept.filter(p => stay.has(p) || pointCounts(p, now));
  const total = sumOf(count), pending = sumOf(open);
  const out = { points: total, pending, blocked: false, until: null, why: null, ids: [...count, ...open].map(p => p.id) };
  if (until > now) return { ...out, blocked: true, until: until === Infinity ? null : until, why: 'points' };
  return pending && total + pending >= 2 ? { ...out, blocked: true, why: 'pending' } : out;
}
// Whether someone's points reach four with this one among them. From there only the manager decides.
const isHeavy = (points, id, now) => {
  const s = standing(points.map(p => (p.id === id ? { ...p, state: 'upheld' } : p)), now);
  return s.points + s.pending >= 4;
};

module.exports = {
  HOUR, DAY, SLOT_STARTS, SLOT_HOURS, HOURS_MAX, mostHours, COHOSTS_MAX, DJS_AN_HOUR, ROLES, REST_DAYS, COUNT_DAYS, ASK_DAYS, LEAD_HOURS, ASKS_A_DAY, CANCEL_HOURS, PASS_MINUTES, CALL_MINUTES,
  PROPOSE_MAX, proposeDays, isFull, RULES, TYPES, PLAN, cleanText, TOOLS_SOON, STAFF_KINDS, REASONS, APPEAL_HOURS, POINT_DAYS, TICKETS,
  nyTime, addDays, lastDay, weekOf, isWeek, weekTimes, slotAt, slotsOf, firstDraw, liveWeeks, asksFrom, phaseOf,
  ticketFor, drawOrder, cleanName, cleanPeople, pointCounts, pointPending, standing, isHeavy,
};
