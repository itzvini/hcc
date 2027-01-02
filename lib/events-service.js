'use strict';

// Club events, run: who may ask, the weekly draw, cancelling, hosting points, and what the
// Discord bot is told. The rules themselves are in lib/events.js.
//
// The site is the one place bookings and points live. The bot holds nothing: once a minute
// it tells us who is muted, collects the messages waiting to go out, and sends them.
//
// PRIVACY: an event row holds its people's Highrise id, Discord id and wallet. Only what
// publicEvent() and mineEvent() build may reach a browser: names, never ids. How a request
// was turned down is public, whose it was isn't. Who applied for a major isn't either, until the
// Council says yes.

const crypto = require('node:crypto');
const R = require('./events');
const WORDS = require('../locales/en.json');

const { HOUR, DAY } = R;
const MINUTE = 60 * 1000;
const TOOK_PLACE = new Set(['booked', 'missed', 'stopped']); // counts as hosting
const FAR = (R.PROPOSE_MAX + 5) * DAY; // the furthest date the bot has to know about
const NEWS_DAYS = 120; // how far back a read needs to go: 60 days of counting, from a date months away

// An answer the page can put into words: ev.err.<code>.
class EventError extends Error {
  constructor(code, status = 409, extra = {}) { super(code); this.code = code; this.status = status; this.extra = extra; }
}
const need = (ok, code, status, extra) => { if (!ok) throw new EventError(code, status, extra); };

// Who hosts an event: what the 5 days and the draw count. DJs come with an event and don't host it,
// and neither does a member who takes part in a major.
const saidYes = list => (list || []).filter(c => c.state === 'yes');
const plays = (e, hr) => e.host?.hr === hr || saidYes(e.cohosts).some(c => c.hr === hr);
const people = e => [e.host, ...saidYes(e.cohosts)].filter(Boolean);
// Everyone with a part in it, and what each one does: the club's tools open for these, and all of
// them hear what happens to the event.
const crew = e => [
  ...(e.host ? [{ ...e.host, role: 'host' }] : []), ...saidYes(e.cohosts).map(c => ({ ...c, role: 'cohost' })), ...saidYes(e.djs).map(c => ({ ...c, role: 'dj' })),
  ...saidYes(e.entries).map(c => ({ ...c, role: c.role === 'dj' ? 'dj' : 'cohost' })),
];
const namesOf = (e, role) => crew(e).filter(p => p.role === role).map(p => p.name);
const invited = e => [...(e.cohosts || []), ...(e.djs || [])];
const ranOut = list => list.filter(c => c.state !== 'no');
// Applications for a major: open from the day it's on the calendar until two weeks before it.
const applyUntil = e => e.startsAt - R.STAFF_KINDS.major.apply * DAY;
const toldBy = e => e.startsAt - R.STAFF_KINDS.major.told * DAY;
const entryOf = (e, hr) => (e.entries || []).find(a => a.hr === hr && a.state !== 'gone');
const overlaps = (a, b) => a.startsAt < b.endsAt && a.endsAt > b.startsAt;
// A Club Night, a major or a Highrise show: no slot, no draw. One that a member proposed has a
// host, and is 'proposed' until the Council answers. The team's own have none.
const isStaff = e => e.kind !== 'community';
const isBlocking = e => isStaff(e) && R.STAFF_KINDS[e.kind].blocks;
// A proposal: when it closes if nobody answers, and when its host was told to expect the answer.
// That clock starts again when they answer a question from the team.
const closesAt = e => e.startsAt - R.STAFF_KINDS[e.kind].last * DAY;
const sentAt = e => e.sentAt || e.askedAt;
const answerBy = e => Math.min(sentAt(e) + R.STAFF_KINDS[e.kind].answer * DAY, closesAt(e));
// What takes up its time on the calendar. A Club Night or a major never goes over one of these,
// so it can't take a time someone asked for.
const fills = e => ['asked', 'booked'].includes(e.status) && e.kind !== 'show';
// A moderator reads every plan. `review` is 'waiting', 'more' (they asked the host for more) or
// 'ok'. It never decides who gets a slot: until it's 'ok' the slot is held, and only the
// event's name and plan stay out of sight.
const approved = e => !e.host || e.review === 'ok';

// The event that keeps someone from taking part in one at `startsAt`, if any.
const restingOn = (events, hr, startsAt, exceptId) => events.find(e =>
  e.id !== exceptId && TOOK_PLACE.has(e.status) && plays(e, hr) && Math.abs(e.startsAt - startsAt) < R.REST_DAYS * DAY);
// The request someone is part of that's too near this time for both to happen, if any.
const askedNear = (events, hr, startsAt, exceptId) => events.find(e =>
  e.id !== exceptId && e.status === 'asked' && plays(e, hr) && Math.abs(e.startsAt - startsAt) < R.REST_DAYS * DAY);
// How many events someone has hosted or co-hosted lately, as the draw counts it.
const hostedLately = (events, hr, at) => events.filter(e =>
  TOOK_PLACE.has(e.status) && plays(e, hr) && e.startsAt > at - R.COUNT_DAYS * DAY).length;

/* ---------------------------------------------------------------- what leaves the server */

const publicEvent = e => ({
  id: e.id, slot: e.slot || null, startsAt: e.startsAt, endsAt: e.endsAt, kind: e.kind, type: e.type || null, ok: approved(e),
  name: approved(e) ? e.name : null, plan: (approved(e) && e.plan) || null, explicit: !!e.explicit, host: e.host ? { name: e.host.name, icon: e.host.icon || null } : null,
  cohosts: namesOf(e, 'cohost'), djs: namesOf(e, 'dj'),
  status: e.status, how: e.how || null, of: e.of || 0,
});
const mineEvent = (e, hr) => {
  const has = list => (list || []).find(c => c.hr === hr), entry = entryOf(e, hr);
  const role = e.host?.hr === hr ? 'host' : has(e.cohosts) ? 'cohost' : has(e.djs) ? 'dj' : 'entry';
  return {
    ...publicEvent(e), role, rule: e.rule || null, reason: e.reason || null,
    name: e.name, plan: e.plan || null, review: e.plan ? e.review : 'more', note: role === 'host' ? e.reviewNote || null : null,
    answer: role === 'host' ? e.answer || null : null, answerBy: e.status === 'proposed' ? answerBy(e) : null,
    invites: role === 'host' ? [['cohost', e.cohosts], ['dj', e.djs]].flatMap(([as, list]) => (list || []).map(c => ({ name: c.name, state: c.state, as }))) : [],
    invited: ['cohost', 'dj'].includes(role) && has([...e.cohosts, ...(e.djs || [])]).state === 'asked',
    room: role === 'host' ? djRoom(e) : 0,
    entry: role === 'entry' ? { role: entry.role, plan: entry.plan, state: entry.state, answer: entry.answer || null, late: entry.late === true, answerBy: toldBy(e) } : null,
  };
};
// How many more DJs fit: two for each hour. One who said no leaves room for another.
const hoursOf = e => (e.status === 'proposed' ? R.HOURS_MAX : Math.round((e.endsAt - e.startsAt) / HOUR));
const djRoom = e => Math.max(0, R.DJS_AN_HOUR * hoursOf(e) - ranOut(e.djs || []).length);
// For the bot, which sends the DMs: the same, plus Discord ids and the words of a rule, so
// the rules are written in one place.
const ruleText = n => (n ? WORDS[`ev.rule.${n}.t`] : null);
const botEvent = e => ({
  ...publicEvent(e), name: e.name, plan: e.plan || null, review: e.review || 'waiting', typeText: WORDS[`ev.t.${isStaff(e) ? e.kind : e.type}`], whatText: isStaff(e) && e.type ? WORDS[`ev.t.${e.type}`] : null, ruleText: ruleText(e.rule),
  tools: (R.TYPES[e.type]?.tools || []).filter(k => !R.TOOLS_SOON.includes(k)), hostDiscord: e.host?.discord || null, rule: e.rule || null, reason: e.reason || null, hosted: e.hosted ?? null,
  answer: e.answer || null, answerBy: isBlocking(e) && e.host ? answerBy(e) : null, closesAt: isBlocking(e) && e.host ? closesAt(e) : null,
  people: crew(e).map(p => ({ name: p.name, discord: p.discord || null, role: p.role })),
  askedDjs: (e.djs || []).filter(c => c.state === 'asked').map(c => c.name), entries: (e.entries || []).filter(a => a.state === 'asked').map(botEntry),
  applyUntil: e.kind === 'major' ? applyUntil(e) : null, toldBy: e.kind === 'major' ? toldBy(e) : null,
});
const botEntry = a => ({ id: a.id, name: a.name, discord: a.discord || null, role: a.role, plan: a.plan, state: a.state, answer: a.answer || null, late: a.late === true });

function createEvents({
  store, opensAt = null, now = Date.now, findPerson, blockAfter, isHolder = async () => null, audit = () => {},
}) {
  const newId = () => crypto.randomBytes(5).toString('hex');
  const drawnAt = async (ops, week) => (await ops.get('weeks', week))?.drawnAt || null;
  const say = (ops, id, kind, to, payload, until = null) => ops.get('outbox', id).then(was => (was ? null
    : ops.put('outbox', { id, kind, to, payload, at: now(), until })));
  const tell = (ops, e, kind, extra = {}, who = crew(e)) => Promise.all(who.filter(p => p.discord).map(p =>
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

  // A proposal holds nothing, so when someone takes its time it closes, and its host hears at once.
  async function clear(ops, e) {
    for (const p of await ops.events(e.startsAt - DAY, e.endsAt)) {
      if (p.status !== 'proposed' || p.id === e.id || !overlaps(p, e)) continue;
      await end(ops, p, 'refused', { reason: 'taken' });
      await tell(ops, p, 'council', { yes: false });
      await say(ops, `cancelled:${p.id}`, 'cancelled', 'mods', { event: botEvent(p), late: false });
    }
  }

  /* ---------------------------------------------------------- the page */

  function weekName(wanted) {
    const live = R.liveWeeks(now(), opensAt), here = live[0], last = live.at(-1);
    const first = opensAt === null || now() < opensAt ? here : R.weekOf(opensAt);
    return { first, here, last, live, week: R.isWeek(wanted) && wanted >= first && wanted <= last ? wanted : null };
  }

  // One week: its slots, where it is in its own round, and its draw in the open.
  function weekView({ week, t, askTo, all, staff, person, record }) {
    const times = { ...R.weekTimes(week), opens: R.asksFrom(week, opensAt) };
    const phase = R.phaseOf(week, { now: t, opensAt, drawn: !!record?.drawnAt });
    const inWeek = all.filter(e => e.week === week);
    const slots = R.slotsOf(week).map(s => {
      const held = staff.find(e => isBlocking(e) && overlaps(e, s));
      const event = held || inWeek.find(e => e.slot === s.slot && TOOK_PLACE.has(e.status));
      const asked = inWeek.filter(e => e.slot === s.slot && e.status === 'asked').length;
      // How long an event can run here: less when one of the team's dates starts soon after.
      let hours = R.mostHours(s.index);
      while (hours > R.SLOT_HOURS && staff.some(e => isBlocking(e) && overlaps(e, { startsAt: s.startsAt, endsAt: s.startsAt + hours * HOUR }))) hours--;
      return {
        slot: s.slot, startsAt: s.startsAt, endsAt: s.endsAt, asked: event ? 0 : asked,
        hours, event: event ? publicEvent(event) : null, over: t > (event && !held ? event : s).endsAt,
        takes: !event && s.day <= askTo && (phase === 'asking' || ((phase === 'second' || phase === 'free') && s.startsAt - t >= R.LEAD_HOURS * HOUR)),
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
      refused: inWeek.filter(e => e.status === 'refused' && !isStaff(e)).map(e => ({ startsAt: e.startsAt, rule: e.rule || null, reason: e.reason || null })),
    } : null;

    return {
      week, phase, times, slots, draw,
      shows: staff.filter(e => !R.STAFF_KINDS[e.kind].blocks && overlaps(e, { startsAt: times.starts, endsAt: times.ends })).map(publicEvent),
      second: !!person && inWeek.some(e => e.status === 'lost' && e.host?.hr === person.hr),
    };
  }

  async function view(person, wantedWeek) {
    const ops = store.read, t = now();
    const names = weekName(wantedWeek), askTo = R.lastDay(t);
    const shown = names.week || names.here;
    const all = await ops.events(Math.min(R.weekTimes(shown).starts, t) - NEWS_DAYS * DAY, t + 400 * DAY);
    const staff = all.filter(e => isStaff(e) && e.status === 'booked');
    // The week that was asked for, and with it every other one people can act on.
    const [main, ...more] = await Promise.all([shown, ...names.live.filter(w => w !== shown)].map(async week => weekView({
      week, t, askTo, all, staff, person, record: await ops.get('weeks', week),
    })));

    // What the form needs for a Club Night: the days that can be proposed, the months with no room
    // left, and the times already taken. For a major: the next one, if the team has put it up.
    const [from, to] = R.proposeDays('club', t), dates = staff.filter(isBlocking);
    const months = [...new Set(Array.from({ length: R.PROPOSE_MAX }, (_, i) => R.addDays(from, i)).filter(d => d <= to).map(d => d.slice(0, 7)))];
    const major = staff.find(e => e.kind === 'major' && e.endsAt > t);

    const out = {
      ...main, more, now: t, opensAt, askTo, first: names.first, here: names.here, last: names.last, live: names.live,
      ahead: staff.filter(e => e.startsAt >= Math.max(main.times.ends, t) && e.kind !== 'show').slice(0, 4).map(publicEvent),
      next: all.filter(e => e.status === 'booked' && e.endsAt > t && e.kind !== 'show').slice(0, 4).map(publicEvent),
      major: major ? { ...publicEvent(major), applyUntil: applyUntil(major), toldBy: toldBy(major), applied: !!person && !!entryOf(major, person.hr) } : null,
      big: { from, to, hours: R.SLOT_STARTS, full: months.filter(m => R.isFull('club', R.nyTime(`${m}-01`, 12), dates)), taken: all.filter(e => fills(e) && e.endsAt > t).map(e => ({ startsAt: e.startsAt, endsAt: e.endsAt })) },
      mine: null,
    };
    if (person) {
      const points = await ops.pointsOf(person.hr), { ids } = R.standing(points, t);
      // A closed one stays two weeks: a proposal can be for a date months away.
      const mine = all.filter(e => e.status !== 'withdrawn' && (TOOK_PLACE.has(e.status) || !e.decidedAt || t - e.decidedAt < 14 * DAY) && (e.host?.hr === person.hr || entryOf(e, person.hr) || ranOut(invited(e)).some(c => c.hr === person.hr)));
      out.mine = {
        events: mine.filter(e => e.endsAt > t).map(e => mineEvent(e, person.hr)),
        rest: mine.filter(e => TOOK_PLACE.has(e.status) && plays(e, person.hr)).map(e => e.startsAt),
        hosted: hostedLately(all, person.hr, t),
        block: await blockOn(ops, person),
        points: points.filter(p => ids.includes(p.id))
          .map(p => ({ reason: p.reason, rule: p.rule, points: p.points, at: p.at, state: R.pointPending(p, t) ? 'pending' : 'counts' })),
      };
    }
    return out;
  }

  /* ---------------------------------------------------------- asking */

  // What the form sends, checked, before anything is looked up.
  function readForm(body) {
    const slot = R.slotAt(String(body?.slot || '')), kind = String(body?.kind ?? 'community');
    need(slot, 'slot', 400);
    need(['community', 'club'].includes(kind), 'kind', 400);
    need(Object.hasOwn(R.TYPES, String(body.type)), 'type', 400);
    const name = R.cleanName(body.name);
    need(name, 'name', 400);
    const cohosts = R.cleanPeople(body.cohosts);
    need(cohosts, 'cohosts', 400);
    const details = readDetails(body);
    need(body.rules === true, 'rules', 400);
    // The team sets how long a Club Night runs, when the Council says yes.
    const hours = kind === 'community' ? Number(body.hours ?? R.SLOT_HOURS) : R.SLOT_HOURS;
    need(Number.isInteger(hours) && hours >= 1 && hours <= R.mostHours(slot.index), 'hours', 400);
    const djs = R.cleanPeople(body.djs, R.DJS_AN_HOUR * (kind === 'community' ? hours : R.HOURS_MAX));
    need(djs, 'djs', 400);
    return { kind, slot: { ...slot, endsAt: slot.startsAt + hours * HOUR }, type: body.type, name, cohosts, djs, details };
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
  function askTeam(ops, e) {
    const kind = e.status === 'proposed' ? 'proposal' : 'booking';
    return say(ops, `${kind}:${e.id}:${e.reads}`, kind, 'mods', { event: botEvent(e), again: e.reads > 1 }, kind === 'proposal' ? closesAt(e) : e.endsAt);
  }

  async function request(person, body) {
    const form = readForm(body);
    need(person?.hr, 'link', 403);
    need(person.holder, 'holder', 403);
    need(opensAt !== null && now() >= opensAt, 'soon', 403);
    // Names become accounts before the lock: it's a call to Highrise.
    const here = [person], find = async name => { const one = await asked(name, here); here.push(one); return one; };
    const cohosts = [], djs = [];
    for (const name of form.cohosts) cohosts.push(await find(name));
    for (const name of form.djs) djs.push(await find(name));
    if (form.kind !== 'community') return propose(person, form, { cohosts, djs });
    return store.tx(async ops => {
      const t = now(), { slot } = form;
      const phase = R.phaseOf(slot.week, { now: t, opensAt, drawn: !!(await drawnAt(ops, slot.week)) });
      need(slot.day <= R.lastDay(t), 'far');
      need(!['soon', 'past'].includes(phase), 'week');
      need(phase !== 'list', 'list');
      const block = await blockOn(ops, person);
      need(!block, block?.why, 403, { until: block?.until });

      const all = await ops.events(slot.startsAt - NEWS_DAYS * DAY, slot.startsAt + 400 * DAY);
      const held = all.filter(e => e.status === 'booked' && isBlocking(e));
      need(!held.some(e => overlaps(e, R.slotAt(slot.slot))), 'taken');
      need(!held.some(e => overlaps(e, slot)), 'hours');
      need(!all.some(e => e.slot === slot.slot && TOOK_PLACE.has(e.status)), 'taken');
      need(!all.some(e => e.status === 'proposed' && e.host.hr === person.hr && overlaps(e, slot)), 'proposed');
      const week = all.filter(e => e.week === slot.week && !isStaff(e));
      // Asking and taking it back again and again would send a co-host a message each time.
      need(all.filter(e => e.host?.hr === person.hr && t - e.askedAt < DAY).length < R.ASKS_A_DAY, 'slow', 429);
      // One open request at a time near this date, so a free slot and a place in the draw for a
      // day too close to it can't both be held.
      need(!askedNear(all, person.hr, slot.startsAt), 'one');
      const rest = restingOn(all, person.hr, slot.startsAt);
      need(!rest, 'rest', 409, { from: rest && rest.startsAt + R.REST_DAYS * DAY });
      if (phase !== 'asking') {
        need(slot.startsAt - t >= R.LEAD_HOURS * HOUR, 'late');
        need(phase === 'free' || week.some(e => e.status === 'lost' && e.host.hr === person.hr), 'second');
      }

      const e = { ...written(person, form, { cohosts, djs }), slot: slot.slot, status: phase === 'asking' ? 'asked' : 'booked' };
      if (e.status === 'booked') Object.assign(e, { how: phase === 'second' ? 'second' : 'first', decidedAt: t });
      await ops.put('events', e);
      await clear(ops, e);
      await invite(ops, e);
      await askTeam(ops, e);
      audit(e.status === 'booked' ? 'event.book' : 'event.ask', person.discord, { id: e.id, slot: e.slot, type: e.type });
      return mineEvent(e, person.hr);
    });
  }

  // Someone the host named: a co-host or a DJ, who still has to say yes.
  async function asked(name, here) {
    const found = await findPerson(name);
    need(found, 'nobody', 400, { name });
    need(!here.some(p => p.hr === found.hr), 'self', 400, { name });
    return { hr: found.hr, discord: found.discord || null, name: found.name, state: 'asked' };
  }
  const invite = async (ops, e, djs = e.djs) => {
    await tell(ops, e, 'cohost', { host: e.host.name, role: 'cohost' }, djs === e.djs ? e.cohosts : []);
    await tell(ops, e, 'cohost', { host: e.host.name, role: 'dj' }, djs);
  };

  const written = (person, { kind, slot, type, name, details: said }, { cohosts, djs }) => ({
    id: newId(), slot: null, week: slot.week, startsAt: slot.startsAt, endsAt: slot.endsAt, kind, type, name, ...said, review: 'waiting', reads: 1,
    host: { hr: person.hr, discord: person.discord, name: person.name, icon: person.icon || null, wallet: person.wallet || null },
    cohosts, djs, askedAt: now(),
  });

  // A Club Night. It holds nothing and enters no draw: the Council decides, and only
  // then does it become a date on the calendar. Two people may propose the same day.
  const propose = (person, form, named) => store.tx(async ops => {
    const t = now(), { kind, slot } = form, [from, to] = R.proposeDays(kind, t);
    const block = await blockOn(ops, person);
    need(!block, block?.why, 403, { until: block?.until });
    need(slot.day >= from && slot.day <= to, 'far');
    const all = await ops.events(t - NEWS_DAYS * DAY, t + 400 * DAY), dates = all.filter(e => e.status === 'booked' && isBlocking(e));
    need(all.filter(e => e.host?.hr === person.hr && t - e.askedAt < DAY).length < R.ASKS_A_DAY, 'slow', 429);
    need(!all.some(e => e.status === 'proposed' && e.host.hr === person.hr), 'proposed');
    need(!R.isFull(kind, slot.startsAt, dates), 'full');
    need(!all.some(e => fills(e) && overlaps(e, slot)), 'taken');
    const rest = restingOn(all, person.hr, slot.startsAt);
    need(!rest, 'rest', 409, { from: rest && rest.startsAt + R.REST_DAYS * DAY });
    const e = { ...written(person, form, named), status: 'proposed' };
    await ops.put('events', e);
    await invite(ops, e);
    await askTeam(ops, e);
    audit('event.propose', person.discord, { id: e.id, kind });
    return mineEvent(e, person.hr);
  });

  // The host answers a moderator who asked for more. Not while one is reading, so nobody
  // approves words that changed under them, and not after it's approved.
  async function details(person, id, body) {
    const more = readDetails(body);
    return store.tx(async ops => {
      const e = await ops.get('events', String(id || ''));
      need(e && e.host?.hr === person?.hr && ['asked', 'booked', 'proposed'].includes(e.status) && now() < e.startsAt, 'gone', 404);
      need(!approved(e) && (!e.plan || e.review === 'more'), 'gone');
      Object.assign(e, more, { review: 'waiting', reviewNote: null, reads: (e.reads || 1) + 1, sentAt: now() });
      await ops.put('events', e);
      await askTeam(ops, e);
      audit('event.details', person.discord, { id: e.id });
      return mineEvent(e, person.hr);
    });
  }

  // One more DJ, for a host whose first one can't come. It changes nothing else about the event.
  async function addDj(person, id, raw) {
    const name = R.cleanPeople([raw], 1)?.[0];
    need(name, 'djs', 400);
    const mine = e => { need(e && e.host?.hr === person?.hr && ['asked', 'booked', 'proposed'].includes(e.status) && now() < e.startsAt, 'gone', 404); return e; };
    const was = mine(await store.read.get('events', String(id || '')));
    const dj = await asked(name, [was.host, ...ranOut(invited(was))]);
    return store.tx(async ops => {
      const e = mine(await ops.get('events', was.id));
      need(!ranOut(invited(e)).some(c => c.hr === dj.hr), 'self', 400, { name });
      need(djRoom(e), 'djs');
      // Each name is a message to someone, so a host can't go through the whole club.
      need((e.djsNamed || 0) < 2 * R.DJS_AN_HOUR * R.HOURS_MAX, 'slow', 429);
      Object.assign(e, { djs: [...(e.djs || []).filter(c => c.hr !== dj.hr), dj], djsNamed: (e.djsNamed || 0) + 1 });
      await ops.put('events', e);
      await invite(ops, e, [dj]);
      audit('event.dj', person.discord, { id: e.id });
      return mineEvent(e, person.hr);
    });
  }

  // A member applies to be a host or a DJ at a major. The Council picks, and the answers all come
  // after applications close, so being early wins nothing.
  async function apply(person, body) {
    const role = String(body?.role), plan = R.cleanText(body?.plan, R.PLAN);
    need(R.ROLES.includes(role), 'role', 400);
    need(plan, 'plan', 400);
    need(body.rules === true, 'rules', 400);
    need(person?.hr, 'link', 403);
    need(person.holder, 'holder', 403);
    return store.tx(async ops => {
      const e = await ops.get('events', String(body.id || '')), t = now();
      need(e?.kind === 'major' && e.status === 'booked', 'gone', 404);
      need(t < applyUntil(e), 'closed');
      const block = await blockOn(ops, person);
      need(!block, block?.why, 403, { until: block?.until });
      const was = (e.entries || []).find(a => a.hr === person.hr);
      need(!was || was.state === 'gone', 'applied');
      need((was?.tries || 0) < 3, 'slow', 429);
      const entry = { id: newId(), hr: person.hr, discord: person.discord, name: person.name, wallet: person.wallet || null, role, plan, state: 'asked', at: t, tries: (was?.tries || 0) + 1 };
      e.entries = [...(e.entries || []).filter(a => a !== was), entry];
      await ops.put('events', e);
      await say(ops, `entry:${entry.id}`, 'entry', 'mods', { event: botEvent(e), entry: botEntry(entry) }, e.startsAt);
      audit('event.apply', person.discord, { id: e.id, role });
      return mineEvent(e, person.hr);
    });
  }

  // The host steps back: a request leaves the draw, a booking is cancelled. Less than 24
  // hours before the start, cancelling costs a point. Someone who applied for a major steps out.
  async function withdraw(person, id) {
    return store.tx(async ops => {
      const e = await ops.get('events', String(id || '')), entry = e && person && entryOf(e, person.hr);
      if (entry) {
        need(entry.state !== 'no' && e.status === 'booked' && now() < e.startsAt, 'gone', 404);
        const was = entry.state;
        entry.state = 'gone';
        await ops.put('events', e);
        await say(ops, `entryout:${entry.id}`, 'entryout', 'mods', { event: botEvent(e), entry: { ...botEntry(entry), state: was } });
        audit('event.withdraw', person.discord, { id: e.id });
        return { late: false };
      }
      need(e && e.host?.hr === person?.hr, 'gone', 404);
      if (e.status === 'asked') {
        await end(ops, e, 'withdrawn');
        audit('event.withdraw', person.discord, { id: e.id });
        return { late: false };
      }
      // The Council may have it on its table already, so the team hears.
      if (e.status === 'proposed') {
        await end(ops, e, 'withdrawn');
        await say(ops, `cancelled:${e.id}`, 'cancelled', 'mods', { event: botEvent(e), late: false });
        audit('event.withdraw', person.discord, { id: e.id });
        return { late: false };
      }
      need(e.status === 'booked' && now() < e.startsAt, 'gone', 404);
      const late = e.startsAt - now() < R.CANCEL_HOURS * HOUR;
      await end(ops, e, 'cancelled', { late });
      await tell(ops, e, 'cancelled', {}, crew(e).slice(1));
      await say(ops, `cancelled:${e.id}`, 'cancelled', 'mods', { event: botEvent(e), late });
      if (late) await addPoint(ops, e, 'late', { by: null });
      audit('event.cancel', person.discord, { id: e.id, late });
      return { late };
    });
  }

  // A co-host or a DJ answers the host's invitation, or steps out later. A DJ can play at as many
  // events as they like, and the draw doesn't count them, so they can answer until the start.
  async function answer(person, id, yes) {
    return store.tx(async ops => {
      const e = await ops.get('events', String(id || ''));
      const me = e && invited(e).find(c => c.hr === person?.hr), dj = !!e?.djs?.includes(me);
      need(me && me.state !== 'no' && ['asked', 'booked', 'proposed'].includes(e.status) && now() < e.startsAt, 'gone', 404);
      if (yes) {
        need(person.holder, 'holder', 403);
        need(dj || e.status !== 'asked' || now() < R.weekTimes(e.week).closes, 'list');
        const block = await blockOn(ops, person);
        need(!block, block?.why, 403, { until: block?.until });
        if (!dj) {
          const all = await ops.events(e.startsAt - NEWS_DAYS * DAY, e.startsAt + 400 * DAY);
          need(!askedNear(all, person.hr, e.startsAt, e.id), 'one');
          const rest = restingOn(all, person.hr, e.startsAt, e.id);
          need(!rest, 'rest', 409, { from: rest && rest.startsAt + R.REST_DAYS * DAY });
        }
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
  const botPoint = (p, heavy = p.points >= 4) => ({
    id: p.id, name: p.name, discord: p.discord, event: p.eventName, reason: p.reason, reasonText: R.REASONS[p.reason].text,
    points: p.points, rule: p.rule, ruleText: ruleText(p.rule), note: p.note,
    by: p.by, at: p.at, appealUntil: p.at + R.APPEAL_HOURS * HOUR, state: p.state, appeal: p.appeal || null, decidedBy: p.decidedBy || null, heavy,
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
      // By date, because one person can be in two of them: having just won the first counts.
      for (const list of [...slots.values()].sort((a, b) => a[0].startsAt - b[0].startsAt)) {
        for (const e of list) e.hosted += Math.max(...people(e).map(p => won.filter(w => plays(w, p.hr)).length));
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
    const all = await store.read.events(t - 12 * HOUR, t + FAR);
    const auto = await clubReads();
    const near = all.filter(e => e.status === 'booked' && e.endsAt > t - 6 * HOUR && e.startsAt < t + 38 * DAY);
    const due = [];
    // A proposal still waiting: the team hears halfway through the Council's time, and again when
    // it has run out. It closes only when its date is too near, so a late answer costs the member
    // nothing before that.
    const proposals = all.filter(e => e.status === 'proposed'), late = proposals.filter(e => t > closesAt(e)).map(e => e.id);
    for (const e of proposals.filter(x => !late.includes(x.id) && x.review !== 'more')) {
      const over = t >= answerBy(e);
      if (over || t >= sentAt(e) + R.STAFF_KINDS[e.kind].answer * DAY / 2) due.push(['councildue', 'mods', e, closesAt(e), { late: over }, `:${e.reads}${over ? ':late' : ''}`]);
    }
    // Applications for a major: the Council gets them all once they close, hears again when the
    // answers are due, and the ones still waiting two days before it close by themselves.
    const unanswered = [];
    for (const e of near.filter(x => x.kind === 'major' && x.startsAt > t && (x.entries || []).some(a => a.state === 'asked'))) {
      const over = t >= toldBy(e), entries = e.entries.filter(a => a.state === 'asked').map(botEntry);
      if (t >= e.startsAt - R.STAFF_KINDS.major.shut * DAY) unanswered.push(e.id);
      else if (t >= applyUntil(e)) due.push(['entriesdue', 'mods', e, e.startsAt, { late: over, entries }, over ? ':late' : '']);
    }
    for (const e of near) {
      const slot = e.kind !== 'show';
      if (crew(e).length) {
        // The team's own dates can run up to another event, and the moderators need to know: 18+
        // turned on early would put people out of the one that's still running.
        const others = near.filter(x => x !== e && x.kind !== 'show');
        const before = others.find(x => x.startsAt < e.startsAt && x.endsAt > t && x.endsAt > e.startsAt - R.PASS_MINUTES * MINUTE);
        const after = others.find(x => x.startsAt >= e.endsAt && x.startsAt <= e.endsAt + R.CALL_MINUTES * MINUTE);
        const first = { before: before ? botEvent(before) : null, auto };
        // An hour ahead the hosts' tools open, to test and rehearse. 18+ waits for the last 15
        // minutes, so the rehearsal doesn't shut anyone out of the club.
        if (t >= e.startsAt - R.PASS_MINUTES * MINUTE && t < e.endsAt) due.push(['door', 'mods', e, e.endsAt, first]);
        if (approved(e) && t >= e.startsAt - R.PASS_MINUTES * MINUTE && t < e.startsAt) {
          for (const p of crew(e).filter(x => x.discord)) due.push(['access', `dm:${p.discord}`, e, e.startsAt, { ...first, role: p.role }, `:${p.discord}`]);
        }
        if (e.explicit && t >= e.startsAt - R.CALL_MINUTES * MINUTE && t < e.endsAt) due.push(['adult', 'mods', e, e.endsAt, first]);
        if (t >= e.endsAt) due.push(['close', 'mods', e, e.endsAt + 6 * HOUR, { after: after ? botEvent(after) : null, auto }]);
      }
      if (slot && approved(e) && t >= e.startsAt - 30 * MINUTE && t < e.startsAt) due.push(['soon', 'public', e, e.startsAt]);
      // A day ahead and still nobody answered: the team hears once more.
      if (!approved(e) && e.review !== 'more' && t >= e.startsAt - DAY && t < e.startsAt && t - e.askedAt > 2 * HOUR) due.push(['unread', 'mods', e, e.startsAt]);
      // A Club Night or a major: the team hears two weeks ahead, to tell the whole club, and three
      // days ahead the bot posts it by itself.
      if (isStaff(e) && slot) for (const [days, kind, to] of [[14, 'announce14', 'mods'], [3, 'ahead', 'public']]) {
        if (t >= e.startsAt - days * DAY && t < e.startsAt - (days - 1) * DAY) due.push([kind, to, e, e.startsAt]);
      }
    }
    const blocked = [];
    for (const e of near.filter(x => x.host && x.startsAt > t)) {
      const stop = await blockOn(store.read, e.host);
      // A mute counts against a booking only if the host is still muted when it starts, or
      // was muted when they took the slot. Waiting on an appeal isn't a block yet.
      if (stop && stop.why !== 'pending' && (stop.why === 'points' || stop.until === null || stop.until > e.startsAt || (!isStaff(e) && t - e.decidedAt < 15 * MINUTE))) {
        // A Club Night is the whole club's, so the team decides what happens to it.
        if (isStaff(e)) due.push(['cannot', 'mods', e, e.startsAt, { why: stop.why, until: stop.until }]);
        else blocked.push(e.id);
      }
    }
    const open = [];
    const idOf = ([kind, , e, , , who = '']) => `${kind}:${e.id}${who}`;
    for (const d of due) if (!(await store.read.get('outbox', idOf(d)))) open.push(d);
    if (!open.length && !blocked.length && !late.length && !unanswered.length) return;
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
      for (const id of late) {
        const e = await ops.get('events', id);
        if (e?.status !== 'proposed') continue;
        await end(ops, e, 'refused', { reason: 'time' });
        await tell(ops, e, 'council', { yes: false });
        await say(ops, `cancelled:${e.id}`, 'cancelled', 'mods', { event: botEvent(e), late: false });
        audit('event.council', null, { id: e.id, late: true });
      }
      for (const id of unanswered) {
        const e = await ops.get('events', id), left = (e?.entries || []).filter(a => a.state === 'asked');
        for (const a of left) Object.assign(a, { state: 'no', late: true });
        await ops.put('events', e);
        for (const a of left) await tell(ops, e, 'entryanswer', { entry: botEntry(a) }, [a]);
        audit('event.entry', null, { id, late: left.length });
      }
    });
  }

  /* ---------------------------------------------------------- the club world */

  // The club world reads this once a minute: who has the deck and the voice, from an hour before an
  // event until it ends. Outside those hours the world goes by its own lists, and it keeps count of
  // who has played. An event of the team's (`team`) adds to those lists instead. Names only, and only of people the calendar already shows. An event nobody
  // approved opens nothing, and neither does one with no people on it: that's the team's own.
  async function world() {
    const t = now(), all = await store.read.events(t - DAY, t + DAY);
    const free = async list => (await Promise.all(list.map(async p => ((await blockOn(store.read, p)) ? null : p.name)))).filter(Boolean);
    const on = [];
    for (const e of all.filter(x => x.status === 'booked' && x.kind !== 'show' && approved(x) && crew(x).length)) {
      const from = e.startsAt - R.PASS_MINUTES * MINUTE, list = crew(e);
      if (e.endsAt <= t || from > t + 15 * MINUTE) continue;
      on.push({ id: e.id, name: e.name, team: !e.host, from, startsAt: e.startsAt, to: e.endsAt,
        deck: await free(list.filter(p => p.role !== 'cohost')), voice: await free(list.filter(p => p.role !== 'dj')) });
    }
    return { now: t, on };
  }
  // Whether the club world does read it, so nobody is told to open things by hand. Written down once
  // an hour at most, and it holds for three days: an empty club asks nothing.
  async function worldSeen() {
    const was = await store.read.get('weeks', 'world');
    if (was && now() - was.at < HOUR) return;
    await store.tx(ops => ops.put('weeks', { week: 'world', at: now() }));
  }
  const clubReads = async () => now() - ((await store.read.get('weeks', 'world'))?.at || 0) < 3 * DAY;

  /* ---------------------------------------------------------- the bot and the moderators */

  // Whoever answers a request can't be in it, or want the same time.
  async function outsider(ops, e, by) {
    const near = (await ops.events(e.startsAt, e.startsAt + 1)).filter(o => o.slot === e.slot && ['asked', 'booked', 'proposed'].includes(o.status));
    const names = o => [o.host, ...ranOut(invited(o))];
    need(!near.flatMap(names).some(p => p?.discord && p.discord === String(by)), 'inside', 403);
  }
  // A request a moderator can still answer, or ask more about.
  async function readable(ops, id, by) {
    const e = await ops.get('events', String(id));
    need(e && (e.status === 'proposed' || (!isStaff(e) && ['asked', 'booked'].includes(e.status))) && now() < e.endsAt, 'gone', 404);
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
      const near = await store.read.events(t - 3 * DAY, t + FAR);
      const upcoming = near.filter(e => ['asked', 'booked', 'proposed'].includes(e.status) && e.endsAt > t);
      const over = near.filter(e => crew(e).length && TOOK_PLACE.has(e.status) && e.endsAt > t - 24 * HOUR && !upcoming.includes(e));
      const holds = (await store.read.holds()).map(h => h.discord);
      return {
        outbox: waiting.filter(o => !stale.includes(o)).slice(0, 15).map(({ id, kind, to, payload }) => ({ id, kind, to, payload })),
        people: [...new Set([...upcoming.flatMap(crew).map(p => p.discord), ...holds].filter(Boolean))].slice(0, 200),
        events: [...over, ...upcoming].map(botEvent),
        rules: Array.from({ length: R.RULES }, (_, i) => ruleText(i + 1)),
        reasons: Object.entries(R.REASONS).map(([key, r]) => ({ key, ...r })),
      };
    },

    async approve({ id, by }) {
      return store.tx(async ops => {
        const e = await readable(ops, id, by);
        need(!isStaff(e), 'gone', 404);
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

    // The Council's answer to someone who applied for a major, passed on by the manager.
    async entry({ id, yes, note, by }) {
      const why = yes === true ? null : R.cleanText(note, { min: 3, max: 500 });
      need(yes === true || why, 'note', 400);
      const find = async ops => {
        const e = (await ops.events(now() - DAY, now() + FAR)).find(x => x.kind === 'major' && (x.entries || []).some(a => a.id === String(id)));
        const a = e?.entries.find(x => x.id === String(id));
        need(a && e.status === 'booked' && now() < e.startsAt, 'gone', 404);
        need(a.state === 'asked', a.state === 'gone' ? 'gone' : 'answered');
        return { e, a };
      };
      const { wallet } = (await find(store.read)).a;
      const sold = yes === true && !!wallet && (await isHolder(wallet)) === false;
      return store.tx(async ops => {
        const { e, a } = await find(ops);
        need(!a.discord || a.discord !== String(by), 'inside', 403);
        need(!sold, 'holder');
        need(yes !== true || !(await blockOn(ops, a)), 'cannot');
        Object.assign(a, { state: yes === true ? 'yes' : 'no', answer: why, decidedAt: now(), by });
        await ops.put('events', e);
        await tell(ops, e, 'entryanswer', { entry: botEntry(a) }, [a]);
        audit('event.entry', by, { id: e.id, yes: yes === true });
        return { event: botEvent(e), entry: botEntry(a) };
      });
    },

    // The Council's answer to a Club Night a member proposed, passed on by the manager. A yes puts the
    // date up. A no comes with the Council's reason, which the host reads.
    async council({ id, yes, hours = R.SLOT_HOURS, note, by }) {
      const long = Number(hours), why = yes === true ? null : R.cleanText(note, { min: 3, max: 500 });
      need(yes === true || why, 'note', 400);
      need(Number.isInteger(long) && long >= 1 && long <= 12, 'time', 400);
      const wallet = yes === true && (await store.read.get('events', String(id)))?.host?.wallet;
      const sold = !!wallet && (await isHolder(wallet)) === false;
      return store.tx(async ops => {
        const e = await ops.get('events', String(id));
        need(e?.status === 'proposed', 'gone', 404);
        await outsider(ops, e, by);
        if (yes !== true) await end(ops, e, 'refused', { reason: 'council', answer: why, by });
        else {
          need(now() <= closesAt(e), 'notice');
          need(!sold, 'holder');
          need(!(await blockOn(ops, e.host)), 'cannot');
          const date = { ...e, endsAt: e.startsAt + long * HOUR };
          const near = await ops.events(e.startsAt - 100 * DAY, e.startsAt + 100 * DAY), dates = near.filter(o => o.status === 'booked' && isBlocking(o));
          need(!R.isFull(e.kind, e.startsAt, dates), 'full');
          need(!near.some(o => fills(o) && overlaps(o, date)), 'taken');
          need(!restingOn(near, e.host.hr, e.startsAt), 'resting');
          await end(ops, e, 'booked', { endsAt: date.endsAt, how: 'council', council: true, review: 'ok', reviewNote: null, by });
          await clear(ops, e);
        }
        await tell(ops, e, 'council', { yes: yes === true });
        audit('event.council', by, { id: e.id, yes: yes === true });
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
      const auto = await clubReads();
      return store.tx(async ops => {
        const e = await ops.get('events', String(id));
        need(e && !isStaff(e) && e.status === 'booked', 'gone', 404);
        need(now() >= e.startsAt + R.CALL_MINUTES * MINUTE, 'early');
        await end(ops, e, 'missed', { by });
        await addPoint(ops, e, 'noshow', { by });
        return { event: botEvent(e), auto };
      });
    },

    // Stopping an event protects the room. It's no punishment: points are a separate call.
    async stop({ id, by, note }) {
      const auto = await clubReads();
      return store.tx(async ops => {
        const e = await ops.get('events', String(id));
        need(e && crew(e).length && e.status === 'booked', 'gone', 404);
        need(now() >= e.startsAt - R.PASS_MINUTES * MINUTE && now() < e.endsAt, 'early');
        await end(ops, e, 'stopped', { by, note: String(note || '').slice(0, 500) });
        await tell(ops, e, 'stopped', { note: e.note });
        audit('event.stop', by, { id: e.id });
        return { event: botEvent(e), auto };
      });
    },

    // Points go on record within 24 hours of the event.
    async point({ id, reason, note, by, discord }) {
      need(Object.hasOwn(R.REASONS, String(reason)), 'reason', 400);
      need(String(note || '').trim(), 'note', 400);
      return store.tx(async ops => {
        const e = await ops.get('events', String(id));
        need(e && crew(e).length && TOOK_PLACE.has(e.status) && now() >= e.startsAt - R.PASS_MINUTES * MINUTE, 'gone', 404);
        need(now() <= e.endsAt + 24 * HOUR, 'toolate');
        const who = discord ? crew(e).find(p => p.discord === String(discord)) : e.host;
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
        const heavy = R.isHeavy(await ops.pointsOf(p.hr), p.id, now());
        await say(ops, `appeal:${p.id}`, 'appeal', 'mods', { point: botPoint(p, heavy) });
        audit('event.appeal', discord, { id: p.id });
        return { point: botPoint(p, heavy) };
      });
    },

    // `boss` is the manager, who may take a point away at any time. Anyone else answers an
    // appeal, and never one against a point they gave. At four points or more only the manager
    // decides, whoever gave them.
    async decide({ id, keep, by, boss }) {
      return store.tx(async ops => {
        const p = await ops.get('points', String(id));
        need(p && p.state !== 'removed', 'gone', 404);
        need(boss === true || p.state === 'appealed', 'gone', 404);
        const heavy = R.isHeavy(await ops.pointsOf(p.hr), p.id, now());
        need(!heavy || boss === true, 'boss', 403);
        need(heavy || !p.by || p.by !== String(by), 'own', 403);
        Object.assign(p, { state: keep ? 'upheld' : 'removed', decidedBy: String(by), decidedAt: now() });
        await ops.put('points', p);
        if (p.discord) await say(ops, `decided:${p.id}:${p.state}`, 'decided', `dm:${p.discord}`, { point: botPoint(p) });
        audit('event.decide', by, { id: p.id, keep: !!keep });
        return { point: botPoint(p) };
      });
    },

    async points({ discord }) {
      const t = now(), all = await store.read.events(t - 400 * DAY, t + 400 * DAY);
      const who = all.flatMap(crew).find(p => p.discord === String(discord));
      if (!who) return { points: [], standing: R.standing([], t), hosted: 0 };
      const points = await store.read.pointsOf(who.hr);
      return { points: points.map(botPoint), standing: R.standing(points, t), hosted: hostedLately(all, who.hr, t) };
    },

    async mine({ discord }) {
      const t = now(), all = await store.read.events(t - DAY, t + FAR);
      return { events: all.filter(e => e.endsAt > t && ['asked', 'booked', 'proposed'].includes(e.status) && crew(e).some(p => p.discord === String(discord))).map(botEvent) };
    },

    // The team's own date. It needs the same notice as a member's, and never takes a slot someone has.
    // `about` is what the calendar says it is: for a major, what people read before they apply.
    async staff({ kind, name, startsAt, hours, about, council, by }) {
      need(Object.hasOwn(R.STAFF_KINDS, String(kind)), 'kind', 400);
      const at = Number(startsAt), long = Number(hours), title = R.cleanName(name);
      need(title, 'name', 400);
      const plan = about ? R.cleanText(about, { min: 3, max: R.PLAN.max }) : null;
      need(!about || plan, 'note', 400);
      need(Number.isFinite(at) && at > now() && long > 0 && long <= 12, 'time', 400);
      const blocks = R.STAFF_KINDS[kind].blocks;
      need(!blocks || at - now() >= R.STAFF_KINDS[kind].ahead * DAY, 'notice');
      // Club Nights and majors give Creature Coins away, so the Council approves them first. The
      // page says it did, so whoever puts one up has to say so too.
      need(!blocks || council === true, 'council', 400);
      return store.tx(async ops => {
        const e = { id: newId(), slot: null, week: R.weekOf(at), startsAt: at, endsAt: at + long * HOUR, kind, name: title, plan, status: 'booked', how: 'staff', council: blocks, cohosts: [], decidedAt: now(), by };
        const near = await ops.events(at - 100 * DAY, at + 100 * DAY);
        need(!blocks || !R.isFull(kind, at, near.filter(o => o.status === 'booked')), 'full');
        need(!blocks || !near.some(o => fills(o) && overlaps(o, e)), 'taken');
        await ops.put('events', e);
        if (blocks) await clear(ops, e);
        // Members take part in a major by applying, so the whole club hears that it's open.
        if (kind === 'major') await say(ops, `open:${e.id}`, 'open', 'public', { event: botEvent(e) }, applyUntil(e));
        audit('event.staff', by, { id: e.id, kind, council: blocks });
        return { event: botEvent(e) };
      });
    },
    // Takes a date off. Whoever proposed it hears, with the note, and so does everyone who applied.
    async unstaff({ id, by, note }) {
      return store.tx(async ops => {
        const e = await ops.get('events', String(id));
        need(e && isStaff(e) && e.status === 'booked', 'gone', 404);
        await end(ops, e, 'cancelled', { by });
        await tell(ops, e, 'removed', { note: String(note || '').trim().slice(0, 500) }, [...crew(e), ...(e.entries || []).filter(a => a.state === 'asked')]);
        audit('event.unstaff', by, { id: e.id });
        return { event: botEvent(e) };
      });
    },
  };

  async function bot(body) {
    need(Object.hasOwn(actions, String(body?.action)), 'action', 400);
    return actions[body.action]({ ...body, by: body.by == null ? null : String(body.by) });
  }

  return { view, request, details, addDj, apply, withdraw, answer, tick, bot, world, worldSeen };
}

module.exports = { createEvents, EventError };
