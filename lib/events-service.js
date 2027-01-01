'use strict';

// Club events, run: who may ask, the weekly draw, cancelling, hosting points, and what the
// Discord bot is told. The rules themselves are in lib/events.js.
//
// The site is the one place bookings and points live. The bot holds nothing: once a minute
// it tells us who is muted, collects the messages waiting to go out, and sends them.
//
// PRIVACY: an event row holds its people's Highrise id, Discord id and wallet. Only what
// publicEvent() and mineEvent() build may reach a browser: names, never ids. How a request
// was turned down is public, whose it was isn't.

const crypto = require('node:crypto');
const R = require('./events');
const WORDS = require('../locales/en.json');

const { HOUR, DAY } = R;
const MINUTE = 60 * 1000;
const TOOK_PLACE = new Set(['booked', 'missed', 'stopped']); // counts as hosting
const NEWS_DAYS = 120; // how far back a read needs to go: 60 days of counting, and 90 of points

// An answer the page can put into words: ev.err.<code>.
class EventError extends Error {
  constructor(code, status = 409, extra = {}) { super(code); this.code = code; this.status = status; this.extra = extra; }
}
const need = (ok, code, status, extra) => { if (!ok) throw new EventError(code, status, extra); };

const plays = (e, hr) => e.host?.hr === hr || (e.cohosts || []).some(c => c.hr === hr && c.state === 'yes');
const people = e => [e.host, ...(e.cohosts || []).filter(c => c.state === 'yes')].filter(Boolean);
const overlaps = (a, b) => a.startsAt < b.endsAt && a.endsAt > b.startsAt;
const isStaff = e => e.kind !== 'community';
// A moderator reads every plan. `review` is 'waiting', 'more' (they asked the host for more) or
// 'ok'. It never decides who gets a slot: until it's 'ok' the slot is held, and only the
// event's name and plan stay out of sight.
const approved = e => isStaff(e) || e.review === 'ok';

// The event that keeps someone from taking part in one at `startsAt`, if any.
const restingOn = (events, hr, startsAt, exceptId) => events.find(e =>
  e.id !== exceptId && !isStaff(e) && TOOK_PLACE.has(e.status) && plays(e, hr) && Math.abs(e.startsAt - startsAt) < R.REST_DAYS * DAY);
// How many events someone has hosted or co-hosted lately, as the draw counts it.
const hostedLately = (events, hr, at) => events.filter(e =>
  !isStaff(e) && TOOK_PLACE.has(e.status) && plays(e, hr) && e.startsAt > at - R.COUNT_DAYS * DAY).length;

/* ---------------------------------------------------------------- what leaves the server */

const publicEvent = e => ({
  id: e.id, slot: e.slot || null, startsAt: e.startsAt, endsAt: e.endsAt, kind: e.kind, type: e.type || null, ok: approved(e),
  name: approved(e) ? e.name : null, plan: (approved(e) && e.plan) || null, explicit: !!e.explicit, host: e.host ? { name: e.host.name, icon: e.host.icon || null } : null,
  cohosts: (e.cohosts || []).filter(c => c.state === 'yes').map(c => c.name),
  status: e.status, how: e.how || null, of: e.of || 0,
});
const mineEvent = (e, hr) => {
  const role = e.host?.hr === hr ? 'host' : 'cohost';
  return {
    ...publicEvent(e), role, rule: e.rule || null, reason: e.reason || null,
    name: e.name, plan: e.plan || null, review: e.plan ? e.review : 'more', note: role === 'host' ? e.reviewNote || null : null,
    invites: role === 'host' ? (e.cohosts || []).map(c => ({ name: c.name, state: c.state })) : [],
    invited: role === 'cohost' && e.cohosts.find(c => c.hr === hr).state === 'asked',
  };
};
// For the bot, which sends the DMs: the same, plus Discord ids and the words of a rule, so
// the rules are written in one place.
const ruleText = n => (n ? WORDS[`ev.rule.${n}.t`] : null);
const botEvent = e => ({
  ...publicEvent(e), name: e.name, plan: e.plan || null, review: e.review || 'waiting', typeText: WORDS[`ev.t.${isStaff(e) ? e.kind : e.type}`], ruleText: ruleText(e.rule),
  tools: (R.TYPES[e.type]?.tools || []).filter(k => !R.TOOLS_SOON.includes(k)), hostDiscord: e.host?.discord || null, rule: e.rule || null, reason: e.reason || null, hosted: e.hosted ?? null,
  people: people(e).map(p => ({ name: p.name, discord: p.discord || null })),
});

function createEvents({
  store, opensAt = null, now = Date.now, findPerson, blockAfter, isHolder = async () => null, audit = () => {},
}) {
  const newId = () => crypto.randomBytes(5).toString('hex');
  const drawnAt = async (ops, week) => (await ops.get('weeks', week))?.drawnAt || null;
  const say = (ops, id, kind, to, payload, until = null) => ops.get('outbox', id).then(was => (was ? null
    : ops.put('outbox', { id, kind, to, payload, at: now(), until })));
  const tell = (ops, e, kind, extra = {}, who = people(e)) => Promise.all(who.filter(p => p.discord).map(p =>
    say(ops, `${kind}:${e.id}:${p.discord}`, kind, `dm:${p.discord}`, { event: botEvent(e), ...extra })));

  // Someone who can't host now, and why. `hold` is a Discord mute or ban the bot reported.
  async function blockOn(ops, person) {
    const hold = person.discord ? await ops.get('holds', person.discord) : null;
    if (hold && (hold.until === null || hold.until > now())) return { why: hold.why, until: hold.until };
    const s = R.standing(await ops.pointsOf(person.hr), now());
    return s.blocked ? { why: s.why, until: s.until } : null;
  }

  // Close a booking or a request. Its slot is free again at once for a booking.
  async function end(ops, e, status, extra = {}) {
    Object.assign(e, { status, decidedAt: now(), ...extra });
    await ops.put('events', e);
    return e;
  }

  /* ---------------------------------------------------------- the page */

  function weekName(wanted) {
    const live = R.liveWeeks(now(), opensAt), here = live[0], last = live.at(-1);
    const first = opensAt === null || now() < opensAt ? here : R.weekOf(opensAt);
    return { first, here, last, live, week: R.isWeek(wanted) && wanted >= first && wanted <= last ? wanted : null };
  }

  async function view(person, wantedWeek) {
    const ops = store.read, t = now();
    const names = weekName(wantedWeek);
    const week = names.week || names.here;
    const times = { ...R.weekTimes(week), opens: R.asksFrom(week, opensAt) };
    const all = await ops.events(Math.min(times.starts, t) - NEWS_DAYS * DAY, t + 400 * DAY);
    const record = await ops.get('weeks', week);
    const phase = R.phaseOf(week, { now: t, opensAt, drawn: !!record?.drawnAt });
    const mineHere = e => person && e.week === week && e.host?.hr === person.hr;
    const staff = all.filter(e => isStaff(e) && e.status === 'booked');
    const inWeek = all.filter(e => e.week === week);

    const slots = R.slotsOf(week).map(s => {
      const held = staff.find(e => R.STAFF_KINDS[e.kind].blocks && overlaps(e, s));
      const event = held || inWeek.find(e => e.slot === s.slot && TOOK_PLACE.has(e.status));
      const asked = inWeek.filter(e => e.slot === s.slot && e.status === 'asked').length;
      return {
        slot: s.slot, startsAt: s.startsAt, endsAt: s.endsAt, asked: event ? 0 : asked,
        event: event ? publicEvent(event) : null, over: t > s.endsAt,
        takes: !event && (phase === 'asking' || ((phase === 'second' || phase === 'free') && s.startsAt - t >= R.LEAD_HOURS * HOUR)),
      };
    });

    // The draw in the open. From Thursday noon: who asked for what. After it: the numbers.
    // An event's name waits for the draw, so a moderator has read it before the public does.
    const drawn = !!record?.drawnAt;
    const rows = record?.listedAt ? inWeek.filter(e => !isStaff(e) && e.hosted !== undefined && !['withdrawn', 'refused'].includes(e.status)) : [];
    const draw = record?.listedAt ? {
      listedAt: record.listedAt, drawnAt: record.drawnAt || null, block: record.block || null,
      rows: R.drawOrder(rows).sort((a, b) => a.startsAt - b.startsAt).map(e => ({
        id: e.id, slot: e.slot, startsAt: e.startsAt, type: e.type, name: drawn && approved(e) ? e.name : null, host: e.host.name,
        cohosts: people(e).slice(1).map(c => c.name), hosted: e.hosted, ticket: e.ticket ?? null, won: drawn ? ['draw', 'only'].includes(e.how) : null,
      })),
      refused: inWeek.filter(e => e.status === 'refused').map(e => ({ startsAt: e.startsAt, rule: e.rule || null, reason: e.reason || null })),
    } : null;

    const out = {
      now: t, opensAt, week, phase, times, first: names.first, here: names.here, last: names.last, live: names.live, slots, draw,
      shows: staff.filter(e => !R.STAFF_KINDS[e.kind].blocks && overlaps(e, { startsAt: times.starts, endsAt: times.ends })).map(publicEvent),
      ahead: staff.filter(e => e.startsAt >= times.ends && e.kind !== 'show').slice(0, 4).map(publicEvent),
      next: all.filter(e => e.status === 'booked' && e.endsAt > t && e.kind !== 'show').slice(0, 4).map(publicEvent),
      mine: null,
    };
    if (person) {
      const points = await ops.pointsOf(person.hr);
      const mine = all.filter(e => !isStaff(e) && e.status !== 'withdrawn' && (e.host?.hr === person.hr || (e.cohosts || []).some(c => c.hr === person.hr && c.state !== 'no')));
      out.mine = {
        events: mine.filter(e => e.endsAt > t).map(e => mineEvent(e, person.hr)),
        rest: mine.filter(e => TOOK_PLACE.has(e.status) && plays(e, person.hr)).map(e => e.startsAt),
        hosted: hostedLately(all, person.hr, t),
        second: inWeek.some(e => mineHere(e) && e.status === 'lost'),
        block: await blockOn(ops, person),
        points: points.filter(p => p.state !== 'removed' && t < p.at + R.POINT_DAYS * DAY)
          .map(p => ({ reason: p.reason, rule: p.rule, points: p.points, at: p.at, state: R.pointPending(p, t) ? 'pending' : 'counts' })),
      };
    }
    return out;
  }

  /* ---------------------------------------------------------- asking */

  // What the form sends, checked, before anything is looked up.
  function readForm(body) {
    const slot = R.slotAt(String(body?.slot || ''));
    need(slot, 'slot', 400);
    need(Object.hasOwn(R.TYPES, String(body.type)), 'type', 400);
    const name = R.cleanName(body.name);
    need(name, 'name', 400);
    const cohosts = R.cleanPeople(body.cohosts);
    need(cohosts, 'cohosts', 400);
    const details = readDetails(body);
    need(body.rules === true, 'rules', 400);
    return { slot, type: body.type, name, cohosts, details };
  }
  // What a moderator needs to approve an event. 18+ wants an answer: a host who skipped it
  // never said no. There's no field for prizes, because a host can't give any (rule 5).
  function readDetails(body) {
    const plan = R.cleanText(body?.plan, R.PLAN);
    need(plan, 'plan', 400);
    need(typeof body.explicit === 'boolean', 'adult', 400);
    return { plan, explicit: body.explicit };
  }
  // To the moderators, each time there's something new to read.
  const askTeam = (ops, e) => say(ops, `booking:${e.id}:${e.reads}`, 'booking', 'mods', { event: botEvent(e), again: e.reads > 1 }, e.endsAt);

  async function request(person, body) {
    const form = readForm(body);
    need(person?.hr, 'link', 403);
    need(person.holder, 'holder', 403);
    need(opensAt !== null && now() >= opensAt, 'soon', 403);
    // Names become accounts before the lock: it's a call to Highrise.
    const cohosts = [];
    for (const name of form.cohosts) {
      const found = await findPerson(name);
      need(found, 'nobody', 400, { name });
      need(found.hr !== person.hr && !cohosts.some(c => c.hr === found.hr), 'self', 400, { name });
      cohosts.push({ hr: found.hr, discord: found.discord || null, name: found.name, state: 'asked' });
    }
    return store.tx(async ops => {
      const t = now(), { slot } = form;
      const phase = R.phaseOf(slot.week, { now: t, opensAt, drawn: !!(await drawnAt(ops, slot.week)) });
      need(!['soon', 'past'].includes(phase), 'week');
      need(phase !== 'list', 'list');
      const block = await blockOn(ops, person);
      need(!block, block?.why, 403, { until: block?.until });

      const all = await ops.events(slot.startsAt - NEWS_DAYS * DAY, slot.startsAt + 400 * DAY);
      need(!all.some(e => e.status === 'booked' && isStaff(e) && R.STAFF_KINDS[e.kind].blocks && overlaps(e, slot)), 'taken');
      need(!all.some(e => e.slot === slot.slot && TOOK_PLACE.has(e.status)), 'taken');
      const week = all.filter(e => e.week === slot.week && !isStaff(e));
      // Asking and taking it back again and again would send a co-host a message each time.
      need(all.filter(e => e.host?.hr === person.hr && t - e.askedAt < DAY).length < R.ASKS_A_DAY, 'slow', 429);
      // One open request at a time near this date, so a free slot this week and a place in
      // next week's draw can't both be held.
      need(!all.some(e => e.status === 'asked' && plays(e, person.hr) && Math.abs(e.startsAt - slot.startsAt) < R.REST_DAYS * DAY), 'one');
      const rest = restingOn(all, person.hr, slot.startsAt);
      need(!rest, 'rest', 409, { from: rest && rest.startsAt + R.REST_DAYS * DAY });
      if (phase !== 'asking') {
        need(slot.startsAt - t >= R.LEAD_HOURS * HOUR, 'late');
        need(phase === 'free' || week.some(e => e.status === 'lost' && e.host.hr === person.hr), 'second');
      }

      const e = {
        id: newId(), slot: slot.slot, week: slot.week, startsAt: slot.startsAt, endsAt: slot.endsAt, kind: 'community',
        type: form.type, name: form.name, ...form.details, review: 'waiting', reads: 1, status: phase === 'asking' ? 'asked' : 'booked',
        host: { hr: person.hr, discord: person.discord, name: person.name, icon: person.icon || null, wallet: person.wallet || null },
        cohosts, askedAt: t,
      };
      if (e.status === 'booked') Object.assign(e, { how: phase === 'second' ? 'second' : 'first', decidedAt: t });
      await ops.put('events', e);
      await tell(ops, e, 'cohost', { host: person.name }, cohosts);
      await askTeam(ops, e);
      audit(e.status === 'booked' ? 'event.book' : 'event.ask', person.discord, { id: e.id, slot: e.slot, type: e.type });
      return mineEvent(e, person.hr);
    });
  }

  // The host answers a moderator who asked for more. Not while one is reading, so nobody
  // approves words that changed under them, and not after it's approved.
  async function details(person, id, body) {
    const more = readDetails(body);
    return store.tx(async ops => {
      const e = await ops.get('events', String(id || ''));
      need(e && e.host?.hr === person?.hr && ['asked', 'booked'].includes(e.status) && now() < e.startsAt, 'gone', 404);
      need(!approved(e) && (!e.plan || e.review === 'more'), 'gone');
      Object.assign(e, more, { review: 'waiting', reviewNote: null, reads: (e.reads || 1) + 1 });
      await ops.put('events', e);
      await askTeam(ops, e);
      audit('event.details', person.discord, { id: e.id });
      return mineEvent(e, person.hr);
    });
  }

  // The host steps back: a request leaves the draw, a booking is cancelled. Less than 24
  // hours before the start, cancelling costs a point.
  async function withdraw(person, id) {
    return store.tx(async ops => {
      const e = await ops.get('events', String(id || ''));
      need(e && e.host?.hr === person?.hr, 'gone', 404);
      if (e.status === 'asked') {
        await end(ops, e, 'withdrawn');
        audit('event.withdraw', person.discord, { id: e.id });
        return { late: false };
      }
      need(e.status === 'booked' && now() < e.startsAt, 'gone', 404);
      const late = e.startsAt - now() < R.CANCEL_HOURS * HOUR;
      await end(ops, e, 'cancelled', { late });
      await tell(ops, e, 'cancelled', {}, people(e).slice(1));
      await say(ops, `cancelled:${e.id}`, 'cancelled', 'mods', { event: botEvent(e), late });
      if (late) await addPoint(ops, e, 'late', { by: null });
      audit('event.cancel', person.discord, { id: e.id, late });
      return { late };
    });
  }

  // A co-host answers the host's invitation, or steps out later.
  async function answer(person, id, yes) {
    return store.tx(async ops => {
      const e = await ops.get('events', String(id || ''));
      const me = e?.cohosts?.find(c => c.hr === person?.hr);
      need(me && me.state !== 'no' && ['asked', 'booked'].includes(e.status) && now() < e.startsAt, 'gone', 404);
      if (yes) {
        need(person.holder, 'holder', 403);
        need(e.status === 'booked' || now() < R.weekTimes(e.week).closes, 'list');
        const block = await blockOn(ops, person);
        need(!block, block?.why, 403, { until: block?.until });
        const all = await ops.events(e.startsAt - NEWS_DAYS * DAY, e.startsAt + 400 * DAY);
        need(!all.some(o => o.id !== e.id && o.week === e.week && o.status === 'asked' && plays(o, person.hr)), 'one');
        const rest = restingOn(all, person.hr, e.startsAt, e.id);
        need(!rest, 'rest', 409, { from: rest && rest.startsAt + R.REST_DAYS * DAY });
        Object.assign(me, { state: 'yes', discord: person.discord, name: person.name });
      } else me.state = 'no';
      await ops.put('events', e);
      audit('event.cohost', person.discord, { id: e.id, yes: !!yes });
      return mineEvent(e, person.hr);
    });
  }

  /* ---------------------------------------------------------- points */

  async function addPoint(ops, e, reason, { by, note = null, who = e.host }) {
    const t = now();
    const p = {
      id: newId(), hr: who.hr, discord: who.discord || null, name: who.name, eventId: e.id, eventName: e.name, reason,
      points: R.REASONS[reason].points, rule: R.REASONS[reason].rule, note, by, at: t, state: 'open',
    };
    await ops.put('points', p);
    if (p.discord) await say(ops, `point:${p.id}`, 'point', `dm:${p.discord}`, { point: botPoint(p) });
    await say(ops, `pointlog:${p.id}`, 'pointlog', 'mods', { point: botPoint(p) });
    audit('event.point', by, { id: p.id, event: e.id, reason });
    return p;
  }
  const botPoint = p => ({
    id: p.id, name: p.name, discord: p.discord, event: p.eventName, reason: p.reason, reasonText: R.REASONS[p.reason].text,
    points: p.points, rule: p.rule, ruleText: ruleText(p.rule), note: p.note,
    by: p.by, at: p.at, appealUntil: p.at + R.APPEAL_HOURS * HOUR, state: p.state, appeal: p.appeal || null, decidedBy: p.decidedBy || null,
  });

  /* ---------------------------------------------------------- the clock */

  // Everything that happens by itself. Safe to run as often as you like, on any number of
  // servers: each step writes down that it was done.
  async function tick() {
    if (opensAt === null) return;
    const t = now(), here = R.weekOf(t);
    for (const week of [here, R.addDays(here, 7)]) {
      const times = R.weekTimes(week);
      if (week < R.firstDraw(opensAt) || t < times.closes || t >= times.ends) continue;
      const record = await store.read.get('weeks', week);
      if (!record?.listedAt) await list(week);
      if (t >= times.draws && !record?.drawnAt) await draw(week, times);
    }
    await sweep(t);
  }

  // Thursday noon: the list closes. Co-hosts who didn't say yes drop off, and everyone's
  // count is fixed. A request counts as its most active person, so a group can't take
  // turns asking.
  const list = week => store.tx(async ops => {
    if ((await ops.get('weeks', week))?.listedAt) return;
    const { closes, starts } = R.weekTimes(week);
    const all = await ops.events(closes - NEWS_DAYS * DAY, starts + 21 * DAY);
    const asked = all.filter(e => e.week === week && e.status === 'asked');
    for (const e of asked) {
      e.cohosts = e.cohosts.filter(c => c.state === 'yes');
      e.hosted = Math.max(...people(e).map(p => hostedLately(all, p.hr, closes)));
      await ops.put('events', e);
    }
    await ops.put('weeks', { week, listedAt: now() });
    if (asked.length) await say(ops, `list:${week}`, 'list', 'mods', { week, draws: R.weekTimes(week).draws, events: asked.map(botEvent) });
    audit('event.list', null, { week, asked: asked.length });
  });

  // Thursday 18:00: whoever can't host is turned down, then each slot goes to its first in
  // line. Where two people want a slot and the block can't be read yet, it waits and the
  // next tick tries again: the block is fixed, so waiting changes nothing.
  async function draw(week, times) {
    const asked = (await store.read.events(times.starts, times.ends)).filter(e => e.status === 'asked');
    const sold = new Set();
    for (const e of asked) if (e.host.wallet && (await isHolder(e.host.wallet)) === false) sold.add(e.id);
    const perSlot = new Map();
    for (const e of asked) perSlot.set(e.slot, (perSlot.get(e.slot) || 0) + 1);
    const block = [...perSlot.values()].some(n => n > 1) ? await blockAfter(times.draws) : null;
    if (block === undefined) return; // not there yet, or nobody could say

    await store.tx(async ops => {
      const record = await ops.get('weeks', week);
      if (record?.drawnAt) return;
      const all = await ops.events(times.starts - NEWS_DAYS * DAY, times.ends + 21 * DAY);
      const slots = new Map();
      for (const e of all.filter(x => x.week === week && x.status === 'asked')) {
        const stop = await blockOn(ops, e.host);
        const reason = sold.has(e.id) ? 'holder' : stop ? stop.why : restingOn(all, e.host.hr, e.startsAt) ? 'rest' : null;
        if (reason) { await end(ops, e, 'refused', { reason }); await tell(ops, e, 'refused'); continue; }
        slots.set(e.slot, [...(slots.get(e.slot) || []), e]);
      }
      const won = [];
      for (const list of slots.values()) {
        // Contested, and no block: a withdrawal can't do that, only a bug can. Never guess.
        need(list.length === 1 || block, 'noblock', 500);
        for (const e of list) if (list.length > 1) e.ticket = R.ticketFor(block.hash, e.id);
        const order = list.length > 1 ? R.drawOrder(list) : list;
        for (const [i, e] of order.entries()) {
          await end(ops, e, i ? 'lost' : 'booked', { of: list.length, how: i ? null : list.length > 1 ? 'draw' : 'only' });
          await tell(ops, e, i ? 'lost' : 'won', i ? { winner: order[0].host.name, hosted: order[0].hosted, free: times.free } : {});
          if (!i) won.push(e);
        }
      }
      await ops.put('weeks', { ...record, week, drawnAt: now(), block: block || null });
      if (won.length) await say(ops, `draw:${week}`, 'draw', 'public', { week, block: block || null, free: times.free, events: won.sort((a, b) => a.startsAt - b.startsAt).map(botEvent) });
      audit('event.draw', null, { week, block: block?.number || null, booked: won.length });
    });
  }

  // What's coming up, minute by minute: reminders, the moderators' cues, and bookings whose
  // host can't host any more.
  async function sweep(t) {
    const near = (await store.read.events(t - 12 * HOUR, t + 15 * DAY)).filter(e => e.status === 'booked' && e.endsAt > t - 6 * HOUR);
    const due = [];
    for (const e of near) {
      const slot = e.kind !== 'show';
      if (!isStaff(e)) {
        // The team's own dates can run up to another event, and the moderators need to know: 18+
        // turned on early would put people out of the one that's still running.
        const others = near.filter(x => x !== e && x.kind !== 'show');
        const before = others.find(x => x.startsAt < e.startsAt && x.endsAt > t && x.endsAt > e.startsAt - R.PASS_MINUTES * MINUTE);
        const after = others.find(x => x.startsAt >= e.endsAt && x.startsAt <= e.endsAt + R.CALL_MINUTES * MINUTE);
        const first = { before: before ? botEvent(before) : null };
        // An hour ahead the hosts' tools open, to test and rehearse. 18+ waits for the last 15
        // minutes, so the rehearsal doesn't shut anyone out of the club.
        if (t >= e.startsAt - R.PASS_MINUTES * MINUTE && t < e.endsAt) due.push(['door', 'mods', e, e.endsAt, first]);
        if (approved(e) && t >= e.startsAt - R.PASS_MINUTES * MINUTE && t < e.startsAt) {
          for (const p of people(e).filter(x => x.discord)) due.push(['access', `dm:${p.discord}`, e, e.startsAt, first, `:${p.discord}`]);
        }
        if (e.explicit && t >= e.startsAt - R.CALL_MINUTES * MINUTE && t < e.endsAt) due.push(['adult', 'mods', e, e.endsAt, first]);
        if (t >= e.endsAt) due.push(['close', 'mods', e, e.endsAt + 6 * HOUR, { after: after ? botEvent(after) : null }]);
      }
      if (slot && approved(e) && t >= e.startsAt - 30 * MINUTE && t < e.startsAt) due.push(['soon', 'public', e, e.startsAt]);
      // A day ahead and still nobody answered: the team hears once more.
      if (!approved(e) && e.review !== 'more' && t >= e.startsAt - DAY && t < e.startsAt && t - e.askedAt > 2 * HOUR) due.push(['unread', 'mods', e, e.startsAt]);
      if (isStaff(e) && slot) for (const days of [14, 3]) {
        if (t >= e.startsAt - days * DAY && t < e.startsAt - (days - 1) * DAY) due.push([`announce${days}`, 'mods', e, e.startsAt]);
      }
    }
    const blocked = [];
    for (const e of near.filter(x => !isStaff(x) && x.startsAt > t)) {
      const stop = await blockOn(store.read, e.host);
      // A mute counts against a booking only if the host is still muted when it starts, or
      // was muted when they took the slot. Waiting on an appeal isn't a block yet.
      if (stop && stop.why !== 'pending' && (stop.why === 'points' || stop.until === null || stop.until > e.startsAt || t - e.decidedAt < 15 * MINUTE)) blocked.push(e.id);
    }
    const open = [];
    const idOf = ([kind, , e, , , who = '']) => `${kind}:${e.id}${who}`;
    for (const d of due) if (!(await store.read.get('outbox', idOf(d)))) open.push(d);
    if (!open.length && !blocked.length) return;
    await store.tx(async ops => {
      for (const d of open) { const [kind, to, e, until, more] = d; await say(ops, idOf(d), kind, to, { event: botEvent(e), ...more }, until); }
      for (const id of blocked) {
        const e = await ops.get('events', id);
        const stop = e?.status === 'booked' && await blockOn(ops, e.host);
        if (!stop) continue;
        await end(ops, e, 'refused', { reason: stop.why });
        await tell(ops, e, 'refused');
        await say(ops, `cancelled:${e.id}`, 'cancelled', 'mods', { event: botEvent(e), late: false });
        audit('event.refuse', null, { id: e.id, reason: stop.why });
      }
    });
  }

  /* ---------------------------------------------------------- the bot and the moderators */

  // Whoever answers a request can't be in it, or want the same time.
  async function outsider(ops, e, by) {
    const near = (await ops.events(e.startsAt, e.startsAt + 1)).filter(o => o.slot === e.slot && ['asked', 'booked'].includes(o.status));
    const names = o => [o.host, ...(o.cohosts || []).filter(c => c.state !== 'no')];
    need(!near.flatMap(names).some(p => p?.discord && p.discord === String(by)), 'inside', 403);
  }
  // A request a moderator can still answer.
  async function readable(ops, id, by) {
    const e = await ops.get('events', String(id));
    need(e && !isStaff(e) && ['asked', 'booked'].includes(e.status) && now() < e.endsAt, 'gone', 404);
    need(!approved(e), 'answered');
    await outsider(ops, e, by);
    return e;
  }

  const actions = {
    // Once a minute. In: who was looked at and who is muted or banned, and what was sent.
    // Out: what to send next, whose standing to look at, every event a moderator may act on
    // (ahead, or over for less than two days), and the rules and reasons they pick from.
    async pull({ checked = [], held = [], acks = [] }) {
      const t = now();
      await store.tx(async ops => {
        const is = new Map(held.map(h => [String(h.discord), h]));
        for (const id of checked.slice(0, 200).map(String)) {
          const h = is.get(id);
          if (h) await ops.put('holds', { discord: id, why: h.why === 'banned' ? 'banned' : 'muted', until: Number.isFinite(h.until) ? h.until : null });
          else await ops.dropHold(id);
        }
        for (const a of acks.slice(0, 50)) {
          const item = await ops.get('outbox', String(a.id));
          if (item && !item.sentAt) await ops.put('outbox', { ...item, ...(a.ok === true ? { sentAt: t } : { failed: String(a.note || 'failed').slice(0, 200) }) });
        }
      });
      const waiting = await store.read.waiting(40);
      const stale = waiting.filter(o => o.until && o.until <= t);
      if (stale.length) await store.tx(ops => Promise.all(stale.map(o => ops.put('outbox', { ...o, failed: 'too late' }))));
      const near = await store.read.events(t - 3 * DAY, t + 60 * DAY);
      const upcoming = near.filter(e => ['asked', 'booked'].includes(e.status) && e.endsAt > t);
      const over = near.filter(e => !isStaff(e) && TOOK_PLACE.has(e.status) && e.endsAt > t - 24 * HOUR && !upcoming.includes(e));
      const holds = (await store.read.holds()).map(h => h.discord);
      return {
        outbox: waiting.filter(o => !stale.includes(o)).slice(0, 15).map(({ id, kind, to, payload }) => ({ id, kind, to, payload })),
        people: [...new Set([...upcoming.filter(e => !isStaff(e)).flatMap(people).map(p => p.discord), ...holds].filter(Boolean))].slice(0, 200),
        events: [...over, ...upcoming].map(botEvent),
        rules: Array.from({ length: R.RULES }, (_, i) => ruleText(i + 1)),
        reasons: Object.entries(R.REASONS).map(([key, r]) => ({ key, ...r })),
      };
    },

    async approve({ id, by }) {
      return store.tx(async ops => {
        const e = await readable(ops, id, by);
        need(e.plan, 'noplan');
        Object.assign(e, { review: 'ok', reviewNote: null, reviewedBy: String(by), reviewedAt: now() });
        await ops.put('events', e);
        await tell(ops, e, 'approved', { draws: e.status === 'asked' ? R.weekTimes(e.week).draws : null }, [e.host]);
        audit('event.approve', by, { id: e.id });
        return { event: botEvent(e) };
      });
    },

    // The plan doesn't say enough. The request keeps its place while the host answers.
    async more({ id, note, by }) {
      const text = R.cleanText(note, { min: 3, max: 500 });
      need(text, 'note', 400);
      return store.tx(async ops => {
        const e = await readable(ops, id, by);
        need(e.review !== 'more', 'answered');
        Object.assign(e, { review: 'more', reviewNote: text });
        await ops.put('events', e);
        if (e.host.discord) await say(ops, `more:${e.id}:${e.reads || 1}`, 'more', `dm:${e.host.discord}`, { event: botEvent(e), note: text }, e.startsAt);
        audit('event.more', by, { id: e.id });
        return { event: botEvent(e) };
      });
    },

    async refuse({ id, rule, by }) {
      const n = Number(rule);
      need(Number.isInteger(n) && n >= 1 && n <= R.RULES, 'rule', 400);
      return store.tx(async ops => {
        const e = await ops.get('events', String(id));
        need(e && !isStaff(e) && ['asked', 'booked'].includes(e.status) && now() < e.startsAt, 'gone', 404);
        await outsider(ops, e, by);
        await end(ops, e, 'refused', { rule: n, reason: 'rule', by });
        await tell(ops, e, 'refused');
        audit('event.refuse', by, { id: e.id, rule: n });
        return { event: botEvent(e) };
      });
    },

    // Called from 15 minutes after the start. The host gets the point for not showing up.
    async missed({ id, by }) {
      return store.tx(async ops => {
        const e = await ops.get('events', String(id));
        need(e && !isStaff(e) && e.status === 'booked', 'gone', 404);
        need(now() >= e.startsAt + R.CALL_MINUTES * MINUTE, 'early');
        await end(ops, e, 'missed', { by });
        await addPoint(ops, e, 'noshow', { by });
        return { event: botEvent(e) };
      });
    },

    // Stopping an event protects the room. It's no punishment: points are a separate call.
    async stop({ id, by, note }) {
      return store.tx(async ops => {
        const e = await ops.get('events', String(id));
        need(e && !isStaff(e) && e.status === 'booked', 'gone', 404);
        need(now() >= e.startsAt - R.PASS_MINUTES * MINUTE && now() < e.endsAt, 'early');
        await end(ops, e, 'stopped', { by, note: String(note || '').slice(0, 500) });
        await tell(ops, e, 'stopped', { note: e.note });
        audit('event.stop', by, { id: e.id });
        return { event: botEvent(e) };
      });
    },

    // Points go on record within 24 hours of the event.
    async point({ id, reason, note, by, discord }) {
      need(Object.hasOwn(R.REASONS, String(reason)), 'reason', 400);
      need(String(note || '').trim(), 'note', 400);
      return store.tx(async ops => {
        const e = await ops.get('events', String(id));
        need(e && !isStaff(e) && TOOK_PLACE.has(e.status) && now() >= e.startsAt - R.PASS_MINUTES * MINUTE, 'gone', 404);
        need(now() <= e.endsAt + 24 * HOUR, 'toolate');
        const who = discord ? people(e).find(p => p.discord === String(discord)) : e.host;
        need(who, 'gone', 404);
        need(!(await ops.pointsOf(who.hr)).some(p => p.eventId === e.id && p.reason === reason && p.state !== 'removed'), 'twice');
        return { point: botPoint(await addPoint(ops, e, reason, { by, note: String(note).trim().slice(0, 500), who })) };
      });
    },

    async appeal({ id, discord, text }) {
      return store.tx(async ops => {
        const p = await ops.get('points', String(id));
        need(p && p.discord === String(discord), 'gone', 404);
        need(p.state === 'open' && now() < p.at + R.APPEAL_HOURS * HOUR, 'toolate');
        Object.assign(p, { state: 'appealed', appeal: String(text || '').trim().slice(0, 1000) });
        await ops.put('points', p);
        await say(ops, `appeal:${p.id}`, 'appeal', 'mods', { point: botPoint(p) });
        audit('event.appeal', discord, { id: p.id });
        return { point: botPoint(p) };
      });
    },

    // `boss` is the manager, who may take a point away at any time. Anyone else answers an
    // appeal, and never one against a point they gave.
    async decide({ id, keep, by, boss }) {
      return store.tx(async ops => {
        const p = await ops.get('points', String(id));
        need(p && p.state !== 'removed', 'gone', 404);
        need(boss === true || p.state === 'appealed', 'gone', 404);
        need(!p.by || p.by !== String(by), 'own', 403);
        Object.assign(p, { state: keep ? 'upheld' : 'removed', decidedBy: String(by), decidedAt: now() });
        await ops.put('points', p);
        if (p.discord) await say(ops, `decided:${p.id}:${p.state}`, 'decided', `dm:${p.discord}`, { point: botPoint(p) });
        audit('event.decide', by, { id: p.id, keep: !!keep });
        return { point: botPoint(p) };
      });
    },

    async points({ discord }) {
      const t = now(), all = await store.read.events(t - 400 * DAY, t + 400 * DAY);
      const who = all.flatMap(people).find(p => p.discord === String(discord));
      if (!who) return { points: [], standing: R.standing([], t), hosted: 0 };
      const points = await store.read.pointsOf(who.hr);
      return { points: points.map(botPoint), standing: R.standing(points, t), hosted: hostedLately(all, who.hr, t) };
    },

    async mine({ discord }) {
      const t = now(), all = await store.read.events(t - DAY, t + 60 * DAY);
      return { events: all.filter(e => !isStaff(e) && e.endsAt > t && ['asked', 'booked'].includes(e.status) && people(e).some(p => p.discord === String(discord))).map(botEvent) };
    },

    // The team's own date. It goes up 30 days ahead and never takes a slot someone has.
    async staff({ kind, name, startsAt, hours, council, by }) {
      need(Object.hasOwn(R.STAFF_KINDS, String(kind)), 'kind', 400);
      const at = Number(startsAt), long = Number(hours), title = R.cleanName(name);
      need(title, 'name', 400);
      need(Number.isFinite(at) && at > now() && long > 0 && long <= 12, 'time', 400);
      const blocks = R.STAFF_KINDS[kind].blocks;
      need(!blocks || at - now() >= R.STAFF_NOTICE_DAYS * DAY, 'notice');
      // Club Nights and majors give Creature Coins away, so the Council approves them first. The
      // page says it did, so whoever puts one up has to say so too.
      need(!blocks || council === true, 'council', 400);
      return store.tx(async ops => {
        const e = { id: newId(), slot: null, week: R.weekOf(at), startsAt: at, endsAt: at + long * HOUR, kind, name: title, status: 'booked', how: 'staff', council: blocks, cohosts: [], decidedAt: now(), by };
        const near = await ops.events(at - 2 * DAY, e.endsAt);
        need(!blocks || !near.some(o => ['asked', 'booked'].includes(o.status) && o.kind !== 'show' && overlaps(o, e)), 'taken');
        await ops.put('events', e);
        audit('event.staff', by, { id: e.id, kind, council: blocks });
        return { event: botEvent(e) };
      });
    },
    async unstaff({ id, by }) {
      return store.tx(async ops => {
        const e = await ops.get('events', String(id));
        need(e && isStaff(e) && e.status === 'booked', 'gone', 404);
        await end(ops, e, 'cancelled', { by });
        audit('event.unstaff', by, { id: e.id });
        return { event: botEvent(e) };
      });
    },
  };

  async function bot(body) {
    need(Object.hasOwn(actions, String(body?.action)), 'action', 400);
    return actions[body.action]({ ...body, by: body.by == null ? null : String(body.by) });
  }

  return { view, request, details, withdraw, answer, tick, bot };
}

module.exports = { createEvents, EventError };
