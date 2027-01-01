import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const R = require('../lib/events.js');
const { createStore } = require('../lib/events-store.js');
const { createEvents } = require('../lib/events-service.js');

const { HOUR, DAY } = R;
const MIN = 60 * 1000;
const at = iso => Date.parse(iso);
const OPENS = at('2026-01-12T05:00:00Z'); // Monday 00:00 in New York
const WEEK = '2026-01-19';
const T = R.weekTimes(WEEK);
const HASH = `0x${'ab'.repeat(32)}`;
const PLAN = { plan: 'An hour of house, then requests from the chat.', explicit: false };

// A club with its own clock. `go(ms)` moves it and lets everything that's due happen.
function club({ opensAt = OPENS, holders = () => true, block = { number: 1, hash: HASH, at: T.draws + 11000 } } = {}) {
  const c = { time: OPENS + HOUR, store: createStore(() => null), block };
  c.ev = createEvents({
    store: c.store, opensAt, now: () => c.time,
    findPerson: async n => (n.toLowerCase().startsWith('no') ? null : { hr: `hr-${n.toLowerCase()}`, discord: `d-${n.toLowerCase()}`, name: n }),
    blockAfter: async () => c.block,
    isHolder: async w => holders(w),
  });
  c.go = async ms => { c.time = ms; await c.ev.tick(); };
  c.ask = (name, slot, more = {}) => c.ev.request(who(name), { slot, type: 'dj', name: `${name} night`, ...PLAN, rules: true, ...more });
  c.ok = (e, by = '900') => c.ev.bot({ action: 'approve', id: e.id, by });
  c.out = async kind => (await c.ev.bot({ action: 'pull' })).outbox.filter(o => !kind || o.kind === kind);
  c.see = (name, week = WEEK) => c.ev.view(name ? who(name) : null, week);
  return c;
}
const who = name => ({ hr: `hr-${name.toLowerCase()}`, discord: `d-${name.toLowerCase()}`, name, wallet: `w-${name.toLowerCase()}`, holder: true });
const fails = (p, code) => assert.rejects(p, e => { assert.equal(e.code, code); return true; });

test('New York time, on both sides of a clock change', () => {
  assert.equal(new Date(R.nyTime('2026-01-21', 19)).toISOString(), '2026-01-22T00:00:00.000Z');
  assert.equal(new Date(R.nyTime('2027-03-14', 11)).toISOString(), '2027-03-14T15:00:00.000Z'); // the day clocks go forward
  assert.equal(new Date(R.nyTime('2027-11-07', 0)).toISOString(), '2027-11-07T04:00:00.000Z'); // the day they go back
  assert.equal(new Date(R.nyTime('2027-11-07', 11)).toISOString(), '2027-11-07T16:00:00.000Z');
  assert.equal(R.weekOf(at('2026-01-19T04:59:00Z')), '2026-01-12'); // still Sunday in New York
  assert.equal(R.weekOf(at('2026-01-19T05:00:00Z')), WEEK);
});

test('a week has 28 slots, none of them overlapping, clock change or not', () => {
  for (const week of [WEEK, '2027-03-08', '2027-11-01']) {
    const slots = R.slotsOf(week);
    assert.equal(slots.length, 28);
    slots.forEach((s, i) => { assert.equal(s.week, week); if (i) assert.ok(s.startsAt >= slots[i - 1].endsAt); });
  }
  assert.equal(R.slotAt('2027-02-30-1'), null);
  assert.equal(R.slotAt('2026-01-21-4'), null);
  assert.deepEqual([0, 1, 2, 3].map(i => (R.slotAt(`2026-01-21-${i}`).startsAt - R.nyTime('2026-01-21', 0)) / HOUR), [9, 12, 15, 19]);
  assert.ok(R.SLOT_STARTS.every((h, i, all) => !i || h - all[i - 1] - R.SLOT_HOURS >= R.PASS_MINUTES / 60)); // room to rehearse before each
});

test('with no week asked for, the page gets this week, and knows there is a next one', async () => {
  const c = club();
  await c.go(T.starts + DAY);                         // Tuesday: this week runs, the next one takes requests
  const v = await c.see(null, null);
  assert.deepEqual([v.week, v.here, v.last], [WEEK, WEEK, '2026-01-26']);
  assert.equal((await c.see(null, v.last)).phase, 'asking');
});

test('the first draw always leaves a day to ask', () => {
  assert.equal(R.firstDraw(OPENS), WEEK);
  assert.equal(R.firstDraw(at('2026-01-14T10:00:00Z')), WEEK);               // a Wednesday morning
  assert.equal(R.firstDraw(at('2026-01-15T10:00:00Z')), '2026-01-26');       // hours before the close
});

test('everything up to the first draw opens with the calendar', async () => {
  const friday = at('2026-01-09T20:00:00Z');         // the first draw is for the week after next
  const c = club({ opensAt: friday });
  c.time = friday - MIN;
  assert.deepEqual((await c.see(null, null)).live, [WEEK]);
  await fails(c.ask('Luna', `${WEEK}-0`), 'soon');
  await fails(c.ask('Luna', '2026-01-11-0'), 'soon');
  c.time = friday;
  assert.equal(R.firstDraw(friday), WEEK);
  const v = await c.see(null, null);
  assert.deepEqual([v.week, v.phase, v.times.opens, v.live], ['2026-01-05', 'free', friday, ['2026-01-05', '2026-01-12', WEEK]]);
  assert.equal(v.slots.filter(s => s.takes).length, 8);         // Saturday and Sunday: today is over or too close
  assert.equal((await c.see(null, WEEK)).phase, 'asking');
  // The days before the first draw are first come, first served, and have no draw at all.
  await fails(c.ask('Tiny', '2026-01-09-3'), 'late');
  assert.equal((await c.ask('Tiny', '2026-01-10-0')).status, 'booked');
  await fails(c.ask('Grub', '2026-01-10-0'), 'taken');
  assert.equal((await c.ask('Grub', '2026-01-13-1')).status, 'booked');
  assert.equal((await c.ask('Luna', `${WEEK}-0`)).status, 'asked');
  await fails(c.ask('Moss', '2026-01-26-0'), 'week'); // the one after still waits for its Monday
  assert.equal(R.asksFrom('2026-01-26', friday), R.nyTime(WEEK, 0));
  await c.go(at('2026-01-12T06:00:00Z'));             // from Monday it's this week and the next, as always
  assert.deepEqual((await c.see(null, null)).live, ['2026-01-12', WEEK]);
  assert.equal((await c.out('draw')).length, 0);
  assert.equal((await c.out('list')).length, 0);
});

test('a week goes through its phases', () => {
  const phase = (now, drawn) => R.phaseOf(WEEK, { now, opensAt: OPENS, drawn });
  assert.equal(phase(OPENS - 1), 'soon');
  assert.equal(phase(OPENS), 'asking');
  assert.equal(phase(T.closes), 'list');
  assert.equal(phase(T.draws, false), 'list'); // a late draw keeps the week closed
  assert.equal(phase(T.draws, true), 'second');
  assert.equal(phase(T.free, true), 'free');
  assert.equal(phase(T.ends, true), 'past');
  assert.equal(R.phaseOf(WEEK, { now: OPENS, opensAt: null }), 'soon');
});

test('event names: plain words only', () => {
  for (const ok of ['Swamp Bass', 'Noite do Pântano', 'Ночь слизи', 'Goo & Bass #2', '  Two   spaces ']) assert.ok(R.cleanName(ok), ok);
  for (const bad of ['', 'x', '!!!', '<b>hi</b>', '@everyone', 'join discord.gg/abc', 'a`b', 'x'.repeat(29), 'hi\u202Eevil']) assert.equal(R.cleanName(bad), null, bad);
  assert.deepEqual(R.cleanPeople(['@MossBat', ' ', 'Luna_Fang']), ['MossBat', 'Luna_Fang']);
  for (const bad of ['MossBat', ['a b'], ['x1', 'x2', 'x3'], ['Moss', 'moss']]) assert.equal(R.cleanPeople(bad), null);
});

test('plans: any language, nothing hidden', () => {
  const plan = t => R.cleanText(t, R.PLAN);
  for (const ok of ['Três rodadas de trivia e uma foto.', 'شب موسیقی با \u200cدوستان و عکس گروهی', 'Two <b>sets</b> @ 9 & a photo']) assert.equal(plan(ok), ok);
  assert.equal(plan('  First   part, one hour.\r\n\r\n\r\n\r\nThen\tphotos. '), 'First part, one hour.\n\nThen photos.');
  assert.equal(plan('Goo \u202egnineve\u202c for everyone here'), 'Goo gnineve for everyone here');
  for (const bad of ['', undefined, 'Just a party', '.'.repeat(40), 'x'.repeat(601)]) assert.equal(plan(bad), null, String(bad));
});

test('a request says what will happen and whether it is 18+, and never carries a prize', async () => {
  const c = club(), ask = more => c.ask('Luna', `${WEEK}-0`, more);
  await fails(ask({ plan: 'Too short' }), 'plan');
  await fails(ask({ explicit: undefined }), 'adult');       // a skipped question isn't a no
  const e = await ask({ type: 'hangout', explicit: true, prize: 'Three bubbles for the best look' });
  assert.deepEqual([e.explicit, e.plan, e.review, e.ok], [true, PLAN.plan, 'waiting', false]); // 18+ isn't only for DJs
  await c.store.tx(async ops => assert.equal('prize' in await ops.get('events', e.id), false));  // an old page may still send one
  const cue = (await c.out('booking'))[0];
  assert.equal(cue.to, 'mods');
  assert.deepEqual([cue.payload.event.status, cue.payload.event.plan, cue.payload.event.explicit, cue.payload.again], ['asked', PLAN.plan, true, false]);
});

test('nobody sees a name or a plan before a moderator approved it', async () => {
  const c = club();
  const e = await c.ask('Luna', `${WEEK}-0`);
  await c.go(T.closes); await c.go(T.draws + 10 * MIN);
  const slot = async () => (await c.see()).slots[0].event;
  let seen = await slot();
  assert.deepEqual([seen.status, seen.ok, seen.name, seen.plan, seen.host.name], ['booked', false, null, null, 'Luna']);
  assert.equal((await c.see()).draw.rows[0].name, null);
  assert.equal((await c.see('Luna')).mine.events[0].name, 'Luna night');
  const start = T.starts + 9 * HOUR;
  await c.go(start - 20 * HOUR);
  assert.equal((await c.out('unread')).length, 1);          // the team is told once more
  await c.go(start - 20 * MIN);
  assert.equal((await c.out('soon')).length, 0);            // and the club isn't called to it
  await c.ok(e);
  await c.go(start - 19 * MIN);
  assert.equal((await c.out('soon'))[0].payload.event.plan, PLAN.plan);
  seen = await slot();
  assert.deepEqual([seen.ok, seen.name, seen.plan], [true, 'Luna night', PLAN.plan]);
  await fails(c.ok(e), 'answered');
});

test('a moderator can ask for more, and the request keeps its place', async () => {
  const c = club();
  const e = await c.ask('Luna', `${WEEK}-0`);
  const details = (name, more = {}) => c.ev.details(who(name), e.id, { ...PLAN, plan: 'House, techno, then a group photo at ten.', ...more });
  await fails(details('Luna'), 'gone');                     // not while someone may be reading it
  await fails(c.ev.bot({ action: 'more', id: e.id, note: ' ', by: '900' }), 'note');
  await c.ev.bot({ action: 'more', id: e.id, note: 'Which music?', by: '900' });
  await fails(c.ev.bot({ action: 'more', id: e.id, note: 'Again', by: '901' }), 'answered');
  const dm = (await c.out('more'))[0];
  assert.deepEqual([dm.to, dm.payload.note], ['dm:d-luna', 'Which music?']);
  let mine = (await c.see('Luna')).mine.events[0];
  assert.deepEqual([mine.status, mine.review, mine.note], ['asked', 'more', 'Which music?']);
  await c.go(T.closes);                                      // the list is closed, and it still counts
  await fails(details('Moss'), 'gone');
  await fails(details('Luna', { explicit: null }), 'adult');
  await details('Luna', { explicit: true });
  mine = (await c.see('Luna')).mine.events[0];
  assert.deepEqual([mine.review, mine.note, mine.explicit, mine.status], ['waiting', null, true, 'asked']);
  const again = (await c.out('booking')).filter(o => o.payload.again);
  assert.deepEqual(again.map(o => o.payload.event.plan), ['House, techno, then a group photo at ten.']);
  await c.ok(e);
  assert.equal((await c.out('approved'))[0].payload.draws, T.draws);
  await fails(details('Luna'), 'gone');
  await c.go(T.draws + 10 * MIN);
  assert.equal((await c.see()).slots[0].event.name, 'Luna night');
});

test('nobody answers their own request, or one for a time they want', async () => {
  const c = club();
  const e = await c.ask('Luna', `${WEEK}-0`, { cohosts: ['Tiny'] });
  await c.ask('Moss', `${WEEK}-0`);
  for (const by of ['d-luna', 'd-tiny', 'd-moss']) {
    await fails(c.ok(e, by), 'inside');
    await fails(c.ev.bot({ action: 'more', id: e.id, note: 'Why?', by }), 'inside');
    await fails(c.ev.bot({ action: 'refuse', id: e.id, rule: 3, by }), 'inside');
  }
  await c.ok(e, 'd-grub');
});

test('a request from before plans existed can still be finished', async () => {
  const c = club();
  const e = await c.ask('Luna', `${WEEK}-0`);
  await c.store.tx(async ops => { const row = await ops.get('events', e.id); for (const k of ['plan', 'review', 'reads']) delete row[k]; await ops.put('events', row); });
  assert.equal((await c.see('Luna')).mine.events[0].review, 'more');
  await fails(c.ok(e), 'noplan');
  await c.ev.details(who('Luna'), e.id, PLAN);
  assert.equal((await c.out('booking')).length, 2);
  await c.ok(e);
});

test('the one request for a slot gets it, and one slot holds one event', async () => {
  const c = club();
  await c.ask('Luna', `${WEEK}-0`);
  await fails(c.ask('Luna', `${WEEK}-1`), 'one');
  await c.go(T.closes);
  await fails(c.ask('Moss', `${WEEK}-1`), 'list');
  await c.go(T.draws + 10 * MIN);
  const slot = (await c.see()).slots[0];
  assert.equal(slot.event.host.name, 'Luna');
  assert.equal(slot.event.how, 'only');
  await c.go(T.free);
  await fails(c.ask('Moss', `${WEEK}-0`), 'taken');
});

test('whoever hosted least wins, and the number only breaks ties', async () => {
  const c = club();
  // Luna hosts one in the first week, then everyone wants the same slot two weeks later.
  await c.ask('Luna', `${WEEK}-0`);
  await c.go(T.draws + HOUR);
  const week = '2026-02-02', t = R.weekTimes(week), slot = `${week}-2`;
  c.time = t.opens + HOUR;
  for (const n of ['Luna', 'Moss', 'Tiny']) await c.ask(n, slot);
  await c.go(t.closes); await c.go(t.draws + 10 * MIN);
  const { rows, block } = (await c.see(null, week)).draw;
  const mine = rows.filter(r => r.slot === slot);
  assert.deepEqual(mine.map(r => r.hosted), [0, 0, 1]);
  assert.equal(mine[2].host, 'Luna');
  assert.deepEqual(mine.map(r => r.won), [true, false, false]);
  assert.ok(mine[0].ticket <= mine[1].ticket);
  // Anyone can work the number out again from what the page shows.
  for (const r of mine) {
    const n = parseInt(createHash('sha256').update(`${block.hash}:${r.id}`).digest('hex').slice(0, 12), 16) % 1_000_000;
    assert.equal(r.ticket, n);
  }
  assert.equal((await c.see(null, week)).slots[2].event.of, 3);
});

test('a request counts as its most active person, so a group can\'t take turns', async () => {
  const c = club();
  await c.ask('Luna', `${WEEK}-0`);
  await c.go(T.draws + HOUR);
  const week = '2026-02-02', t = R.weekTimes(week), slot = `${week}-2`;
  c.time = t.opens + HOUR;
  const e = await c.ask('Friend', slot, { cohosts: ['Luna'] });
  await c.ev.answer(who('Luna'), e.id, true);
  await c.ask('Moss', slot);
  await c.go(t.closes); await c.go(t.draws + 10 * MIN);
  const s = (await c.see(null, week)).slots[2];
  assert.equal(s.event.host.name, 'Moss');
});

test('the draw waits for its block, and never guesses', async () => {
  const c = club();
  c.block = undefined;
  await c.ask('Luna', `${WEEK}-0`); await c.ask('Moss', `${WEEK}-0`);
  await c.go(T.closes); await c.go(T.draws + MIN);
  let v = await c.see();
  assert.equal(v.phase, 'list');
  assert.equal(v.slots[0].event, null);
  c.block = { number: 7, hash: HASH, at: T.draws };
  await c.go(T.draws + 8 * MIN);
  v = await c.see();
  assert.equal(v.phase, 'second');
  assert.ok(v.slots[0].event);
  const before = JSON.stringify(v.draw);
  c.block = { number: 8, hash: `0x${'cd'.repeat(32)}`, at: T.draws };
  await c.go(T.draws + 20 * MIN);
  assert.equal(JSON.stringify((await c.see()).draw), before); // drawn once, for good
});

test('before the draw the list shows who asked, not what they called it', async () => {
  const c = club();
  await c.ask('Luna', `${WEEK}-0`);
  assert.equal((await c.see()).draw, null);
  assert.equal((await c.see()).slots[0].asked, 1);
  await c.go(T.closes);
  const row = (await c.see()).draw.rows[0];
  assert.equal(row.host, 'Luna'); assert.equal(row.name, null); assert.equal(row.won, null);
});

test('people who lost pick first, until Friday evening', async () => {
  const c = club();
  await c.ask('Luna', `${WEEK}-0`); await c.ask('Moss', `${WEEK}-0`);
  await c.go(T.closes); await c.go(T.draws + 10 * MIN);
  const lost = (await c.see()).slots[0].event.host.name === 'Luna' ? 'Moss' : 'Luna';
  await fails(c.ask('Tiny', `${WEEK}-1`), 'second');
  assert.equal((await c.see(lost)).mine.second, true);
  assert.equal((await c.ask(lost, `${WEEK}-1`)).status, 'booked');
  await c.go(T.free);
  assert.equal((await c.ask('Tiny', `${WEEK}-2`)).how, 'first');
});

test('one event a person in 14 days, co-hosts included', async () => {
  const c = club();
  const e = await c.ask('Luna', `${WEEK}-0`, { cohosts: ['Moss'] });
  await c.ev.answer(who('Moss'), e.id, true);
  await fails(c.ask('Moss', `${WEEK}-1`), 'one');
  await c.go(T.closes); await c.go(T.draws + 10 * MIN);
  c.time = R.weekTimes('2026-01-26').opens + HOUR;
  await fails(c.ask('Luna', '2026-02-01-2'), 'rest');
  await fails(c.ask('Moss', '2026-01-26-0'), 'rest');
  c.time = R.weekTimes('2026-02-02').opens + HOUR;
  assert.equal((await c.ask('Moss', '2026-02-02-0')).status, 'asked'); // exactly 14 days later
});

test('a co-host who never said yes isn\'t one', async () => {
  const c = club();
  await c.ask('Luna', `${WEEK}-0`, { cohosts: ['Moss', 'Tiny'] });
  assert.equal((await c.see('Moss')).mine.events[0].invited, true);
  await c.go(T.closes); await c.go(T.draws + 10 * MIN);
  assert.deepEqual((await c.see()).slots[0].event.cohosts, []);
  assert.equal((await c.see('Moss')).mine.events.length, 0);
  await fails(c.ask('Star', `${WEEK}-1`, { cohosts: ['Nobody'] }), 'nobody');
  await fails(c.ask('Star', `${WEEK}-1`, { cohosts: ['Star'] }), 'self');
});

test('only holders, and only with the rules ticked', async () => {
  const c = club({ holders: w => w !== 'w-luna' });
  await fails(c.ev.request({ ...who('Luna'), holder: false }, { slot: `${WEEK}-0`, type: 'dj', name: 'Nope', ...PLAN, rules: true }), 'holder');
  await fails(c.ev.request({ ...who('Luna'), hr: null }, { slot: `${WEEK}-0`, type: 'dj', name: 'Nope', ...PLAN, rules: true }), 'link');
  await fails(c.ask('Luna', `${WEEK}-0`, { rules: false }), 'rules');
  await fails(c.ask('Luna', `${WEEK}-0`, { type: 'constructor' }), 'type');
  await c.ask('Luna', `${WEEK}-0`); // sells everything before the draw
  await c.go(T.closes); await c.go(T.draws + 10 * MIN);
  const v = await c.see('Luna');
  assert.equal(v.slots[0].event, null);
  assert.equal(v.mine.events[0].reason, 'holder');
  assert.deepEqual(v.draw.refused, [{ startsAt: T.starts + 9 * HOUR, rule: null, reason: 'holder' }]);
  assert.ok(!JSON.stringify((await c.see()).draw).includes('Luna')); // nobody else is told whose it was
});

test('a muted member is turned down at the draw', async () => {
  const c = club();
  await c.ask('Luna', `${WEEK}-0`);
  await c.ev.bot({ action: 'pull', checked: ['d-luna'], held: [{ discord: 'd-luna', why: 'muted', until: T.draws + DAY }] });
  await fails(c.ask('Luna', `${WEEK}-1`), 'muted');
  await c.go(T.closes); await c.go(T.draws + 10 * MIN);
  assert.equal((await c.see('Luna')).mine.events[0].reason, 'muted');
  await c.ev.bot({ action: 'pull', checked: ['d-luna'], held: [] });
  assert.equal((await c.see('Luna')).mine.block, null);
});

test('cancelling is free a day ahead and costs a point after', async () => {
  const c = club();
  const a = await c.ask('Luna', `${WEEK}-0`), b = await c.ask('Moss', `${WEEK}-1`);
  await c.go(T.closes); await c.go(T.draws + 10 * MIN);
  await fails(c.ev.withdraw(who('Moss'), a.id), 'gone');
  assert.equal((await c.ev.withdraw(who('Luna'), a.id)).late, false);
  assert.equal((await c.see()).slots[0].event, null);
  c.time = T.starts + 10 * HOUR;
  assert.equal((await c.ev.withdraw(who('Moss'), b.id)).late, true);
  const m = (await c.see('Moss')).mine;
  assert.deepEqual(m.points.map(p => [p.reason, p.points, p.state]), [['late', 1, 'pending']]);
  assert.equal(m.block, null); // one point is a note, not a block
});

test('points: 1 is a note, 2 is 30 days, 3 is 90, 4 is until a review', () => {
  const p = (points, day, state = 'open') => ({ points, at: day * DAY, state });
  const on = (list, day) => { const s = R.standing(list, day * DAY); return [s.blocked, s.until && s.until / DAY]; };
  assert.deepEqual(on([p(1, 0)], 2), [false, null]);
  assert.deepEqual(on([p(2, 0)], 2), [true, 31]);
  assert.deepEqual(on([p(2, 0)], 31), [false, null]);
  assert.deepEqual(on([p(1, 0), p(2, 80)], 100), [true, 171]); // the first running out on day 90 doesn't shorten it
  assert.deepEqual(on([p(4, 0)], 300), [true, null]);
  assert.deepEqual(on([p(4, 0, 'removed')], 300), [false, null]);
  assert.deepEqual(on([p(1, 0), p(1, 95)], 97), [false, null]); // the first is gone by then
  assert.equal(R.standing([p(2, 0)], HOUR).why, 'pending');     // still open to appeal
  assert.equal(R.standing([p(2, 0, 'appealed')], 5 * DAY).why, 'pending');
});

test('a no-show, its appeal, and who may answer it', async () => {
  const c = club();
  const e = await c.ask('Luna', `${WEEK}-0`);
  await c.go(T.closes); await c.go(T.draws + 10 * MIN);
  const start = T.starts + 9 * HOUR;
  await c.go(start + 5 * MIN);
  await fails(c.ev.bot({ action: 'missed', id: e.id, by: '1' }), 'early');
  await c.go(start + 16 * MIN);
  await c.ev.bot({ action: 'missed', id: e.id, by: '1' });
  const point = (await c.out('point'))[0];
  assert.equal(point.to, 'dm:d-luna');
  const id = point.payload.point.id;
  await fails(c.ev.bot({ action: 'appeal', id, discord: 'd-moss', text: 'x' }), 'gone');
  await c.ev.bot({ action: 'appeal', id, discord: 'd-luna', text: 'Highrise was down' });
  await fails(c.ev.bot({ action: 'decide', id, keep: false, by: '1' }), 'own');
  await c.ev.bot({ action: 'decide', id, keep: false, by: '2' });
  assert.deepEqual((await c.see('Luna')).mine.points, []);
});

test('points need a reason from the list, a note, and a day at most', async () => {
  const c = club();
  const e = await c.ask('Luna', `${WEEK}-0`);
  await c.go(T.closes); await c.go(T.draws + 10 * MIN);
  const end = T.starts + 11 * HOUR;
  await fails(c.ev.bot({ action: 'point', id: e.id, reason: 'callout', note: 'n', by: '1' }), 'gone'); // before it
  c.time = end + HOUR;
  await fails(c.ev.bot({ action: 'point', id: e.id, reason: 'toString', note: 'n', by: '1' }), 'reason');
  await fails(c.ev.bot({ action: 'point', id: e.id, reason: 'callout', note: ' ', by: '1' }), 'note');
  await c.ev.bot({ action: 'point', id: e.id, reason: 'hate', note: 'what happened', by: '1' });
  await fails(c.ev.bot({ action: 'point', id: e.id, reason: 'hate', note: 'again', by: '1' }), 'twice');
  await c.ev.bot({ action: 'point', id: e.id, reason: 'prize', note: 'n', by: '1' });
  c.time = end + 30 * HOUR;
  await fails(c.ev.bot({ action: 'point', id: e.id, reason: 'callout', note: 'n', by: '1' }), 'toolate');
  c.time = R.weekTimes('2026-02-09').opens + HOUR;
  await fails(c.ask('Luna', '2026-02-09-0'), 'points');
});

test('a booking goes back on the calendar when its host is blocked', async () => {
  const c = club();
  await c.ask('Luna', `${WEEK}-0`);
  const booked = await (async () => { await c.go(T.closes); await c.go(T.draws + 10 * MIN); return (await c.see()).slots[0].event; })();
  assert.ok(booked);
  await c.ev.bot({ action: 'pull', checked: ['d-luna'], held: [{ discord: 'd-luna', why: 'banned', until: null }] });
  await c.go(T.draws + HOUR);
  const v = await c.see('Luna');
  assert.equal(v.slots[0].event, null);
  assert.equal(v.mine.events[0].status, 'refused');
});

test('a refusal names a rule, and the slot opens again', async () => {
  const c = club();
  const e = await c.ask('Luna', `${WEEK}-0`);
  await fails(c.ev.bot({ action: 'refuse', id: e.id, rule: 12, by: '1' }), 'rule');
  await c.ev.bot({ action: 'refuse', id: e.id, rule: 3, by: '1' });
  assert.equal((await c.see('Luna')).mine.events[0].rule, 3);
  assert.equal((await c.ask('Luna', `${WEEK}-1`)).status, 'asked'); // and they can ask again
});

test('the team\'s dates: 30 days\' notice, and never over someone\'s event', async () => {
  const c = club();
  const staff = (startsAt, kind = 'club', council = true) => c.ev.bot({ action: 'staff', kind, name: 'Club Night', startsAt, hours: 3, council, by: '1' });
  await fails(staff(OPENS + 20 * DAY), 'notice');
  const when = R.nyTime('2026-02-14', 18);
  await fails(staff(when, 'club', false), 'council');    // coins to give away: the Council first
  await staff(when);
  await fails(staff(when + HOUR), 'taken');
  await staff(OPENS + 5 * DAY, 'show', false); // a Highrise Live show is only a note on the calendar
  c.time = R.weekTimes('2026-02-09').opens + HOUR;
  await fails(c.ask('Luna', '2026-02-14-3'), 'taken');
  await fails(c.ask('Luna', '2026-02-14-4'), 'slot');
  assert.equal((await c.ask('Luna', '2026-02-14-2')).status, 'asked'); // 3 to 5 PM, before it
  assert.equal((await c.see(null, '2026-02-09')).slots.find(s => s.slot === '2026-02-14-3').event.kind, 'club');
});

test('asking and taking it back over and over stops at six a day', async () => {
  const c = club();
  for (let i = 0; i < 6; i++) await c.ev.withdraw(who('Luna'), (await c.ask('Luna', `${WEEK}-0`, { cohosts: ['Moss'] })).id);
  await fails(c.ask('Luna', `${WEEK}-0`), 'slow');
  c.time += DAY;
  await c.ask('Luna', `${WEEK}-0`);
});

test('the bot learns what it can act on, and the words of the rules', async () => {
  const c = club();
  await c.ask('Luna', `${WEEK}-0`);
  const pull = () => c.ev.bot({ action: 'pull' });
  let out = await pull();
  assert.deepEqual(out.events.map(e => [e.status, e.typeText, e.tools.join()]), [['asked', 'DJ night', 'deck,voice']]);
  assert.equal(out.rules.length, R.RULES);
  assert.ok(out.rules.every(r => typeof r === 'string' && r.length > 3));
  assert.ok(out.reasons.every(r => r.text && r.points && out.rules[r.rule - 1]));
  await c.go(T.closes); await c.go(T.draws + 10 * MIN);
  assert.equal((await c.out('draw'))[0].payload.free, T.free);
  const ends = T.starts + 11 * HOUR;
  await c.go(ends + 23 * HOUR);
  assert.equal((await pull()).events.length, 1);          // points can still go on record
  await c.go(ends + 25 * HOUR);
  assert.equal((await pull()).events.length, 0);
});

test('each message goes out once, and a late one not at all', async () => {
  const c = club();
  await c.ok(await c.ask('Luna', `${WEEK}-0`, { explicit: true }));
  await c.go(T.closes); await c.go(T.closes + MIN);
  assert.equal((await c.out('list')).length, 1);
  await c.go(T.draws + 10 * MIN);
  const won = (await c.out('won'))[0];
  assert.equal(won.payload.event.explicit, true);
  await c.ev.bot({ action: 'pull', acks: [{ id: won.id, ok: true }] });
  await c.go(T.draws + 20 * MIN);
  assert.equal((await c.out('won')).length, 0);
  const start = T.starts + 9 * HOUR;
  await c.go(start - 61 * MIN);
  assert.equal((await c.out('door')).length, 0);
  await c.go(start - 59 * MIN);                  // the rehearsal: the tools open and the host hears it, 18+ waits
  assert.equal((await c.out('door')).length, 1);
  assert.deepEqual((await c.out('access')).map(o => [o.to, o.payload.event.name]), [['dm:d-luna', 'Luna night']]);
  assert.equal((await c.out('adult')).length, 0);
  assert.equal((await c.out('soon')).length, 0);
  await c.go(start - 20 * MIN);
  assert.equal((await c.out('soon')).length, 1);
  assert.equal((await c.out('access')).length, 1);
  await c.go(start - 14 * MIN);
  assert.equal((await c.out('adult')).length, 1);
  await c.go(start + MIN);
  assert.equal((await c.out('soon')).length, 0); // never told in time, so never told
  await c.go(start + 2 * HOUR + MIN);
  assert.equal((await c.out('close')).length, 1);
});

test('when the team\'s own date runs up to an event, the moderators and the host hear about it', async () => {
  const c = club(), day = '2026-02-19', noon = R.nyTime(day, 12), week = R.weekTimes('2026-02-16');
  await c.ev.bot({ action: 'staff', kind: 'club', name: 'Goo Night', startsAt: noon, hours: 3, council: true, by: '1' });
  c.time = week.opens + HOUR;
  await c.ok(await c.ask('Moss', `${day}-2`, { explicit: true }));      // 3 PM, as Goo Night ends
  await c.go(week.closes); await c.go(week.draws + 10 * MIN);
  const cue = async kind => (await c.out(kind)).find(o => o.payload.event.host?.name === 'Moss')?.payload;
  await c.go(noon + 2 * HOUR + MIN);
  assert.equal((await cue('door')).before.name, 'Goo Night');
  assert.equal((await cue('access')).before.name, 'Goo Night');
  await c.go(noon + 3 * HOUR - 10 * MIN);
  assert.equal((await cue('adult')).before.name, 'Goo Night');
  await c.go(noon + 5 * HOUR + MIN);
  assert.equal((await cue('close')).after, null);
});

test('nobody is called to rehearse an event that was never approved', async () => {
  const c = club();
  const e = await c.ask('Luna', `${WEEK}-0`);
  await c.go(T.closes); await c.go(T.draws + 10 * MIN);
  const start = T.starts + 9 * HOUR;
  await c.go(start - 50 * MIN);
  assert.equal((await c.out('door')).length, 1);          // the moderators are, to answer it
  assert.equal((await c.out('access')).length, 0);
  await c.ok(e);
  await c.go(start - 40 * MIN);
  assert.equal((await c.out('access')).length, 1);
});

test('nothing private reaches the page', async () => {
  const c = club();
  const e = await c.ask('Luna', `${WEEK}-0`, { cohosts: ['Moss'] });
  await c.ev.answer(who('Moss'), e.id, true);
  await c.go(T.closes); await c.go(T.draws + 10 * MIN);
  for (const name of [null, 'Luna', 'Moss', 'Tiny']) {
    const json = JSON.stringify(await c.see(name));
    for (const secret of ['hr-', 'd-luna', 'd-moss', 'w-luna']) assert.ok(!json.includes(secret), `${name} sees ${secret}`);
  }
});

test('two people tapping the last slot together: one gets it', async () => {
  const c = club();
  await c.go(T.closes); await c.go(T.draws + 10 * MIN); await c.go(T.free);
  const tries = await Promise.allSettled(['Luna', 'Moss', 'Tiny', 'Star'].map(n => c.ask(n, `${WEEK}-0`)));
  assert.equal(tries.filter(r => r.status === 'fulfilled').length, 1);
  assert.ok(tries.filter(r => r.status === 'rejected').every(r => r.reason.code === 'taken'));
});

test('with no opening date the page shows a whole free week, and takes nothing', async () => {
  const c = club({ opensAt: null });
  const v = await c.see(null, null);
  assert.equal(v.phase, 'soon');
  assert.ok(v.slots.every(s => s.startsAt > c.time && !s.takes && !s.event));
  await fails(c.ask('Luna', `${WEEK}-0`), 'soon');
});

test('closed until it opens', async () => {
  const c = club({ opensAt: null });
  assert.equal((await c.see()).phase, 'soon');
  await fails(c.ask('Luna', `${WEEK}-0`), 'soon');
  await c.go(T.draws);
});
