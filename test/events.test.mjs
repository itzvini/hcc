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
// An hour into the Monday before a week: its requests are open, its draw is ahead.
const mondayBefore = week => R.nyTime(R.addDays(week, -7), 0) + HOUR;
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
  assert.ok(R.SLOT_STARTS.every((h, i, all) => !i || h - all[i - 1] - R.mostHours(i - 1) >= R.PASS_MINUTES / 60)); // room to rehearse before each
});

test('with no week asked for, the page gets this week, and every other one in the month ahead', async () => {
  const c = club();
  await c.go(T.starts + DAY);                         // Tuesday 20 January: this week runs, the rest take requests
  const v = await c.see(null, null), live = [WEEK, '2026-01-26', '2026-02-02', '2026-02-09', '2026-02-16'];
  assert.deepEqual([v.week, v.here, v.last, v.askTo], [WEEK, WEEK, '2026-02-16', '2026-02-20']);
  assert.deepEqual(v.live, live);
  assert.deepEqual(v.more.map(w => [w.week, w.phase, w.slots.length]), live.slice(1).map(w => [w, 'asking', 28]));
  const other = await c.see(null, '2026-02-09');      // whichever one is asked for, the others come with it
  assert.deepEqual([other.week, ...other.more.map(w => w.week)], ['2026-02-09', WEEK, '2026-01-26', '2026-02-02', '2026-02-16']);
  assert.ok(![v, ...v.more].some(w => JSON.stringify(w).includes('"hr"')));
});

test('a day can be asked for from a month ahead to 48 hours before', async () => {
  const c = club(), last = '2026-02-20';
  await c.go(T.starts + DAY);
  const slots = (await c.see(null, null)).more.at(-1).slots;
  assert.deepEqual([...new Set(slots.filter(s => s.takes).map(s => s.slot.slice(0, 10)))], ['2026-02-16', '2026-02-17', '2026-02-18', '2026-02-19', last]);
  await fails(c.ask('Luna', `${R.addDays(last, 1)}-0`), 'far');
  await fails(c.ask('Luna', '2026-06-01-0'), 'far');
  const e = await c.ask('Luna', `${last}-3`);
  assert.equal(e.status, 'asked');                    // a month ahead it's a place in that week's draw
  const t = R.weekTimes('2026-02-16');
  await c.go(t.closes); await c.go(t.draws + 10 * MIN);
  assert.equal((await c.see('Luna')).mine.events.find(x => x.id === e.id).status, 'booked');
  // After the draw, free times go until two days before, to the minute.
  const slot = '2026-02-18-2', start = R.slotAt(slot).startsAt;
  await c.go(start - 48 * HOUR + MIN);
  assert.equal((await c.see(null, '2026-02-16')).slots.find(s => s.slot === slot).takes, false);
  await fails(c.ask('Tiny', slot), 'late');
  await c.go(start - 48 * HOUR);
  assert.equal((await c.ask('Tiny', slot)).status, 'booked');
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
  assert.deepEqual([v.week, v.phase, v.times.opens, v.live], ['2026-01-05', 'free', friday, ['2026-01-05', '2026-01-12', WEEK, '2026-01-26', '2026-02-02', '2026-02-09']]);
  assert.deepEqual(v.slots.filter(s => s.takes).map(s => s.slot), ['2026-01-11-2', '2026-01-11-3']); // Friday 3 PM: Sunday from 3 PM is 48 hours off
  assert.equal((await c.see(null, WEEK)).phase, 'asking');
  // The days before the first draw are first come, first served, and have no draw at all.
  await fails(c.ask('Tiny', '2026-01-09-3'), 'late');
  await fails(c.ask('Tiny', '2026-01-11-1'), 'late');
  assert.equal((await c.ask('Tiny', '2026-01-11-2')).status, 'booked');
  await fails(c.ask('Grub', '2026-01-11-2'), 'taken');
  assert.equal((await c.ask('Grub', '2026-01-13-1')).status, 'booked');
  assert.equal((await c.ask('Luna', `${WEEK}-0`)).status, 'asked');
  assert.equal((await c.ask('Moss', '2026-01-26-0')).status, 'asked'); // and the weeks after it have their own draws
  await fails(c.ask('Star', '2026-02-10-0'), 'far');
  assert.equal(R.asksFrom('2026-02-16', friday), R.nyTime('2026-01-16', 0));
  await c.go(at('2026-01-12T06:00:00Z'));
  assert.deepEqual((await c.see(null, null)).live, ['2026-01-12', WEEK, '2026-01-26', '2026-02-02', '2026-02-09']);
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
  c.time = mondayBefore(week);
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
  c.time = mondayBefore(week);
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
  assert.equal((await c.see(lost)).second, true);
  assert.equal((await c.ask(lost, `${WEEK}-1`)).status, 'booked');
  await c.go(T.free);
  assert.equal((await c.ask('Tiny', `${WEEK}-2`)).how, 'first');
});

test('one event a person in 5 days, co-hosts included', async () => {
  const c = club();
  const e = await c.ask('Luna', `${WEEK}-0`, { cohosts: ['Moss'] });
  await c.ev.answer(who('Moss'), e.id, true);
  await fails(c.ask('Moss', `${WEEK}-1`), 'one');
  await c.go(T.closes); await c.go(T.draws + 10 * MIN);
  c.time = mondayBefore('2026-01-26');
  for (const n of ['Luna', 'Moss']) await fails(c.ask(n, '2026-01-23-3'), 'rest');
  assert.equal((await c.ask('Moss', '2026-01-24-0')).status, 'booked'); // exactly 5 days later
  await fails(c.ask('Moss', '2026-01-28-3'), 'rest');
  assert.equal((await c.ask('Luna', '2026-01-26-0')).status, 'asked');
  await fails(c.ask('Luna', '2026-01-30-3'), 'one');
  assert.equal((await c.ask('Luna', '2026-01-31-0')).status, 'asked');
});

test('a co-host can\'t say yes to two events that are too close', async () => {
  const c = club();
  await c.ask('Moss', `${WEEK}-0`);
  const near = await c.ask('Luna', '2026-01-23-3', { cohosts: ['Moss'] }), far = await c.ask('Tiny', '2026-01-24-0', { cohosts: ['Moss'] });
  await fails(c.ev.answer(who('Moss'), near.id, true), 'one');
  assert.equal((await c.ev.answer(who('Moss'), far.id, true)).invited, false); // the same week, five days on
});

test('winning once in a week counts before the second draw of that week', async () => {
  for (const seed of ['ab', 'cd', '12', '34', '56', '9f']) {
    const c = club({ block: { number: 1, hash: `0x${seed.repeat(32)}`, at: T.draws + 11000 } });
    await c.ask('Luna', `${WEEK}-0`);                          // alone on Monday
    await c.ask('Luna', '2026-01-24-0'); await c.ask('Moss', '2026-01-24-0');
    await c.go(T.closes); await c.go(T.draws + 10 * MIN);
    const { rows } = (await c.see()).draw, sat = rows.filter(r => r.slot === '2026-01-24-0');
    assert.deepEqual(sat.map(r => [r.host, r.hosted, r.won]), [['Moss', 0, true], ['Luna', 1, false]]);
    assert.deepEqual(rows.filter(r => r.slot === `${WEEK}-0`).map(r => [r.hosted, r.won]), [[0, true]]);
  }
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

test('points: 1 is a note, 2 is 30 days, 3 is 60, 4 is until a review', () => {
  const p = (points, day, state = 'open') => ({ points, at: day * DAY, state });
  const on = (list, day) => { const s = R.standing(list, day * DAY); return [s.blocked, s.until && s.until / DAY]; };
  assert.deepEqual(on([p(1, 0)], 2), [false, null]);
  assert.deepEqual(on([p(2, 0)], 2), [true, 31]);
  assert.deepEqual(on([p(2, 0)], 31), [false, null]);
  assert.deepEqual(on([p(1, 0), p(2, 50)], 100), [true, 111]); // the first running out on day 60 doesn't shorten it
  assert.deepEqual(on([p(1, 0), p(1, 65)], 67), [false, null]); // the first is gone by then
  assert.deepEqual([59, 60].map(d => R.standing([p(1, 0)], d * DAY).points), [1, 0]);
  // Four don't run out, whichever points they came from. One that was gone before doesn't come back.
  assert.deepEqual(on([p(4, 0)], 300), [true, null]);
  assert.deepEqual(on([p(4, 0, 'removed')], 300), [false, null]);
  assert.deepEqual([on([p(2, 0), p(2, 50)], 300), R.standing([p(2, 0), p(2, 50), p(1, 100)], 300 * DAY).points], [[true, null], 4]);
  assert.equal(R.standing([p(1, 0), p(4, 70)], 300 * DAY).points, 4);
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
  c.time = mondayBefore('2026-02-09');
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

test('the team\'s dates: the same notice as a member\'s, and never over someone\'s event', async () => {
  const c = club();
  const staff = (startsAt, kind = 'club', council = true) => c.ev.bot({ action: 'staff', kind, name: 'Club Night', startsAt, hours: 3, council, by: '1' });
  await fails(staff(OPENS + 7 * DAY), 'notice');
  await fails(staff(OPENS + 28 * DAY, 'major'), 'notice');
  await fails(staff(R.nyTime(`${WEEK}`, 15) + 300 * DAY, 'club', false), 'council');
  const when = R.nyTime('2026-02-14', 18);
  await fails(staff(when, 'club', false), 'council');    // coins to give away: the Council first
  await staff(when);
  await fails(staff(when + HOUR), 'taken');
  await staff(OPENS + 5 * DAY, 'show', false); // a Highrise Live show is only a note on the calendar
  c.time = mondayBefore('2026-02-09');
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
  c.time = mondayBefore('2026-02-16');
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

test('an event runs one to three hours, and never into the next one\'s rehearsal', async () => {
  const c = club(), day = R.addDays(WEEK, 2), long = e => (e.endsAt - e.startsAt) / HOUR;
  assert.deepEqual([0, 1, 2, 3].map(R.mostHours), [2, 2, 3, 3]);
  assert.deepEqual((await c.see()).slots.slice(0, 4).map(s => s.hours), [2, 2, 3, 3]);
  for (const hours of [0, 4, 2.5, 'x']) await fails(c.ask('Luna', `${day}-3`, { hours }), 'hours');
  await fails(c.ask('Luna', `${day}-0`, { hours: 3 }), 'hours');
  assert.equal(long(await c.ask('Luna', `${day}-1`)), 2);                                  // what an older page sends
  const e = await c.ask('Tiny', `${day}-2`, { hours: 3 }), after = await c.ask('Grub', `${day}-3`, { hours: 1 });
  assert.deepEqual([long(e), long(after)], [3, 1]);
  for (const x of [e, after]) await c.ok(x);
  await c.go(T.closes); await c.go(T.draws + 20 * MIN);
  await c.go(e.startsAt + 2.5 * HOUR);
  assert.equal((await c.see(null)).slots.find(s => s.slot === `${day}-2`).over, false);    // still on
  await c.go(e.endsAt);
  assert.ok((await c.out('close')).some(o => o.payload.event.id === e.id));
  assert.equal((await c.out('door')).find(o => o.payload.event.id === after.id).payload.before, null); // the room is free for the next host
  // One of the team's dates at 5 PM leaves two hours at 3 PM.
  const d = club(), next = R.addDays(WEEK, 5);
  await d.ev.bot({ action: 'staff', kind: 'club', name: 'Club Night', startsAt: R.nyTime(next, 17), hours: 2, council: true, by: '1' });
  assert.equal((await d.see(null)).slots.find(s => s.slot === `${next}-2`).hours, 2);
  await fails(d.ask('Luna', `${next}-2`, { hours: 3 }), 'hours');
  assert.equal(long(await d.ask('Luna', `${next}-2`, { hours: 2 })), 2);
});

test('closed until it opens', async () => {
  const c = club({ opensAt: null });
  assert.equal((await c.see()).phase, 'soon');
  await fails(c.ask('Luna', `${WEEK}-0`), 'soon');
  await c.go(T.draws);
});

test('from four points on, only the manager decides', async () => {
  const c = club();
  const e = await c.ask('Luna', `${WEEK}-0`);
  await c.go(T.closes); await c.go(T.draws + 10 * MIN);
  c.time = e.endsAt + HOUR;
  const give = reason => c.ev.bot({ action: 'point', id: e.id, reason, note: 'n', by: '1' });
  const light = (await give('callout')).point, appeal = id => c.ev.bot({ action: 'appeal', id, discord: 'd-luna', text: 'No' });
  assert.equal((await appeal(light.id)).point.heavy, false);
  const scam = (await give('scam')).point;
  assert.equal((await appeal(scam.id)).point.heavy, true);
  const decide = (id, by, boss) => c.ev.bot({ action: 'decide', id, keep: false, by, boss });
  await fails(decide(scam.id, '2', false), 'boss');
  await fails(decide(light.id, '2', false), 'boss');       // with the other one it makes five
  await decide(scam.id, '1', true);                        // even the one who gave it: nobody else could
  await decide(light.id, '2', false);
  assert.deepEqual((await c.see('Luna', null)).mine.points, []);
});

/* ---------- DJs, apart from the co-hosts ---------- */

test('up to two DJs for each hour, who say yes for themselves and aren\'t hosts', async () => {
  const c = club(), slot = `${R.addDays(WEEK, 2)}-3`, five = ['Dex', 'Ivy', 'Kit', 'Sol', 'Uma'];
  await fails(c.ask('Luna', slot, { djs: five }), 'djs');                                  // two hours: four at most
  await fails(c.ask('Luna', slot, { hours: 1, djs: five.slice(0, 3) }), 'djs');
  await fails(c.ask('Luna', slot, { cohosts: ['Dex'], djs: ['Dex'] }), 'self');            // one part each
  const e = await c.ask('Luna', slot, { hours: 3, cohosts: ['Moss'], djs: five });
  assert.deepEqual(e.invites.map(x => x.as), ['cohost', 'dj', 'dj', 'dj', 'dj', 'dj']);
  assert.deepEqual((await c.out('cohost')).map(o => [o.to, o.payload.role]).filter(x => /dex|moss/.test(x[0])).sort(), [['dm:d-dex', 'dj'], ['dm:d-moss', 'cohost']]);
  // A DJ can be on two requests for one time, and have an event of their own that week.
  const two = await c.ask('Tiny', slot, { djs: ['Dex'] });
  await c.ask('Ivy', `${WEEK}-0`);
  for (const x of [e, two]) assert.equal((await c.ev.answer(who('Dex'), x.id, true)).role, 'dj');
  await c.ev.answer(who('Ivy'), e.id, true);
  await c.ev.answer(who('Kit'), e.id, false);
  await fails(c.ev.answer({ ...who('Sol'), holder: false }, e.id, true), 'holder');
  await c.go(T.closes);
  assert.equal((await c.ev.answer(who('Sol'), e.id, true)).role, 'dj');                    // the draw doesn't count them, so there's no rush
  await c.go(T.draws + 10 * MIN);
  const v = await c.see('Dex'), on = v.slots.find(s => s.slot === slot).event;
  assert.deepEqual(v.draw.rows.filter(r => r.slot === slot).map(r => r.hosted), [0, 0]);
  assert.equal(v.mine.hosted, 0);
  if (on.host.name === 'Luna') assert.deepEqual([on.cohosts, on.djs], [[], ['Dex', 'Ivy', 'Sol']]);
  else assert.deepEqual(on.djs, ['Dex']);
  assert.ok(!/hr-|d-dex/.test(JSON.stringify(v)));
  await c.ev.request(who('Dex'), { slot: `${R.addDays(WEEK, 9)}-0`, type: 'dj', name: 'Mine', ...PLAN, rules: true }); // and no rest after playing
});

test('a host can add a DJ later, within the same limit', async () => {
  const c = club(), e = await c.ask('Luna', `${WEEK}-0`, { hours: 1, cohosts: ['Moss'], djs: ['Dex'] });
  const add = (name, as = 'Luna') => c.ev.addDj(who(as), e.id, name);
  assert.equal(e.room, 1);
  await fails(add('Ivy', 'Moss'), 'gone');
  await fails(add('a b'), 'djs');
  await fails(add('Nobody'), 'nobody');
  for (const name of ['Dex', 'Moss', 'Luna']) await fails(add(name), 'self');
  assert.equal((await add('Ivy')).room, 0);
  await fails(add('Kit'), 'djs');
  await c.ev.answer(who('Dex'), e.id, false);                                              // one who can't come leaves room
  assert.deepEqual((await add('Kit')).invites.map(x => [x.name, x.state]), [['Moss', 'asked'], ['Dex', 'no'], ['Ivy', 'asked'], ['Kit', 'asked']]);
  assert.deepEqual((await c.out('cohost')).map(o => o.to).sort(), ['dm:d-dex', 'dm:d-ivy', 'dm:d-kit', 'dm:d-moss']);
});

test('an event booked before DJs had a place of their own still works', async () => {
  const c = club(), e = await c.ask('Luna', `${WEEK}-0`, { cohosts: ['Moss'] });
  await c.store.tx(async ops => { const { djs, djsNamed, hours, ...old } = await ops.get('events', e.id); await ops.put('events', old); });
  await c.ok(e);
  await c.ev.answer(who('Moss'), e.id, true);
  await c.go(T.closes); await c.go(T.draws + 10 * MIN);
  const mine = (await c.see('Luna')).mine.events[0];
  assert.deepEqual([mine.status, mine.room, mine.invites.map(x => x.name)], ['booked', 4, ['Moss']]);
  assert.equal((await c.see('Moss')).mine.events[0].role, 'cohost');
  assert.equal((await c.ev.addDj(who('Luna'), e.id, 'Dex')).room, 3);
  await c.ev.answer(who('Dex'), e.id, true);
  await c.go(e.startsAt - 30 * MIN);
  assert.deepEqual((await c.ev.world()).on.map(o => [o.deck, o.voice]), [[['Luna', 'Dex'], ['Luna', 'Moss']]]);
});

/* ---------- what the club world reads ---------- */

test('the club opens to the people of an event from an hour before until its end', async () => {
  const c = club(), e = await c.ask('Luna', `${WEEK}-0`, { type: 'trivia', cohosts: ['Moss'], djs: ['Dex', 'Ivy'] }), names = o => [o.deck, o.voice];
  for (const n of ['Moss', 'Dex']) await c.ev.answer(who(n), e.id, true);
  await c.go(T.closes); await c.go(T.draws + 10 * MIN);
  const world = async () => (await c.ev.world()).on;
  c.time = e.startsAt - 30 * MIN;
  assert.deepEqual(await world(), []);                                                    // nobody approved it
  await c.ok(e);
  c.time = e.startsAt - 76 * MIN;
  assert.deepEqual(await world(), []);
  c.time = e.startsAt - 74 * MIN;                                                          // a little early, so a room that asks once a minute is on time
  const [on] = await world();
  assert.deepEqual([on.from, on.startsAt, on.to, on.team], [e.startsAt - HOUR, e.startsAt, e.endsAt, false]);
  assert.deepEqual(names(on), [['Luna', 'Dex'], ['Luna', 'Moss']]);
  await c.ev.bot({ action: 'pull', checked: ['d-dex'], held: [{ discord: 'd-dex', why: 'muted', until: null }] });
  assert.deepEqual(names((await world())[0]), [['Luna'], ['Luna', 'Moss']]);               // a mute counts here too
  await c.ev.bot({ action: 'pull', checked: ['d-dex'], held: [] });
  assert.ok(!/hr-|d-|w-/.test(JSON.stringify(await c.ev.world())));
  c.time = e.endsAt;
  assert.deepEqual(await world(), []);
});

test('a stopped event gives the club back at once', async () => {
  const c = club(), e = await c.ask('Tiny', `${WEEK}-3`);
  await c.go(T.closes); await c.go(T.draws + 10 * MIN);
  await c.ok(e);
  await c.go(e.startsAt + MIN);
  assert.equal((await c.ev.world()).on.length, 1);
  await c.ev.bot({ action: 'stop', id: e.id, note: 'n', by: '1' });
  assert.deepEqual(await c.ev.world(), { now: c.time, on: [] });
});

test('the cues say whether the club opens by itself', async () => {
  const c = club(), e = await c.ask('Luna', `${WEEK}-0`);
  await c.go(T.closes); await c.go(T.draws + 10 * MIN);
  await c.ok(e);
  await c.ev.worldSeen();
  await c.go(e.startsAt - 60 * MIN);                                                       // three and a half days later
  assert.deepEqual([(await c.out('door'))[0].payload.auto, (await c.out('access'))[0].payload.auto], [false, false]);
  await c.ev.worldSeen();
  await c.go(e.endsAt + MIN);
  assert.equal((await c.out('close'))[0].payload.auto, true);
});

/* ---------- a major: the team's, with hosts and DJs who applied ---------- */

const putUp = async (c, day = '2026-03-14') => (await c.ev.bot({ action: 'staff', kind: 'major', name: 'Goo Ball', startsAt: R.nyTime(day, 19), hours: 4, about: 'Everyone in green, and three rooms of music.', council: true, by: '900' })).event;
const apply = (c, name, id, more = {}) => c.ev.apply(who(name), { id, role: 'dj', plan: 'An hour of deep house to open.', rules: true, ...more });
const pick = (c, id, more = {}) => c.ev.bot({ action: 'entry', id, yes: true, by: '900', ...more });

test('members apply for a major, and the Council picks', async () => {
  const c = club();
  await fails(c.ask('Luna', MARCH, { kind: 'major' }), 'kind');                            // nobody proposes one
  assert.equal((await c.see(null)).major, null);
  const e = await putUp(c), v = await c.see('Luna');
  assert.deepEqual((await c.out('open')).map(o => [o.to, o.payload.event.applyUntil]), [['public', e.startsAt - 14 * DAY]]); // the club hears it's open
  assert.deepEqual([v.major.name, v.major.plan, v.major.applyUntil, v.major.toldBy, v.major.applied], ['Goo Ball', 'Everyone in green, and three rooms of music.', e.startsAt - 14 * DAY, e.startsAt - 7 * DAY, false]);
  await fails(apply(c, 'Luna', e.id, { role: 'boss' }), 'role');
  await fails(apply(c, 'Luna', e.id, { plan: 'Music' }), 'plan');
  await fails(apply(c, 'Luna', e.id, { rules: false }), 'rules');
  await fails(c.ev.apply({ ...who('Luna'), holder: false }, { id: e.id, role: 'dj', plan: PLAN.plan, rules: true }), 'holder');
  const mine = await apply(c, 'Luna', e.id);
  assert.deepEqual([mine.role, mine.entry.role, mine.entry.state, mine.entry.answerBy], ['entry', 'dj', 'asked', e.startsAt - 7 * DAY]);
  await fails(apply(c, 'Luna', e.id), 'applied');
  await apply(c, 'Moss', e.id, { role: 'host' });
  await apply(c, 'Tiny', e.id);
  assert.deepEqual((await c.ev.bot({ action: 'pull' })).events.find(x => x.id === e.id).entries.map(a => a.name), ['Luna', 'Moss', 'Tiny']);
  const cues = await c.out('entry'), id = name => cues.find(o => o.payload.entry.name === name).payload.entry.id;
  assert.deepEqual([cues.length, cues[0].to, cues[0].payload.entry.plan], [3, 'mods', 'An hour of deep house to open.']);
  assert.ok(!/Luna|Moss|Tiny/.test(JSON.stringify((await c.see(null)).major)));            // who applied is their own business
  await fails(pick(c, id('Luna'), { by: 'd-luna' }), 'inside');
  await fails(pick(c, id('Tiny'), { yes: false }), 'note');
  await pick(c, id('Luna')); await pick(c, id('Moss')); await pick(c, id('Tiny'), { yes: false, note: 'We have enough DJs this time.' });
  await fails(pick(c, id('Luna')), 'answered');
  assert.deepEqual((await c.out('entryanswer')).map(o => [o.to, o.payload.entry.state]).sort(), [['dm:d-luna', 'yes'], ['dm:d-moss', 'yes'], ['dm:d-tiny', 'no']]);
  const on = (await c.see('Tiny')).ahead[0], no = (await c.see('Tiny')).mine.events[0];
  assert.deepEqual([on.host, on.cohosts, on.djs], [null, ['Moss'], ['Luna']]);
  assert.deepEqual([no.entry.state, no.entry.answer], ['no', 'We have enough DJs this time.']);
  // On the night the club opens to them, and it was never their event to rest from.
  c.time = e.startsAt - 30 * MIN;
  assert.deepEqual((await c.ev.world()).on.map(o => [o.deck, o.voice, o.team]), [[['Luna'], ['Moss'], true]]);
  await c.go(c.time);
  assert.deepEqual((await c.out('access')).map(o => [o.to, o.payload.role]).sort(), [['dm:d-luna', 'dj'], ['dm:d-moss', 'cohost']]);
  await c.go(e.endsAt + MIN);
  assert.equal((await c.see('Luna', null)).mine.hosted, 0);
});

test('applications close two weeks before a major, and nobody waits past it', async () => {
  const c = club(), e = await putUp(c);
  await apply(c, 'Luna', e.id);
  const due = async () => (await c.out('entriesdue')).map(o => [o.payload.late, o.payload.entries.length]);
  await c.go(e.startsAt - 14 * DAY - MIN);
  assert.deepEqual(await due(), []);
  await apply(c, 'Moss', e.id);
  await c.go(e.startsAt - 14 * DAY);
  await fails(apply(c, 'Tiny', e.id), 'closed');
  assert.deepEqual(await due(), [[false, 2]]);
  await c.ev.withdraw(who('Moss'), e.id);
  assert.equal((await c.out('entryout'))[0].payload.entry.name, 'Moss');
  await fails(c.ev.withdraw(who('Moss'), e.id), 'gone');
  await c.go(e.startsAt - 7 * DAY);
  assert.deepEqual(await due(), [[false, 2], [true, 1]]);
  await c.go(e.startsAt - 2 * DAY);
  const [dm] = await c.out('entryanswer');
  assert.deepEqual([dm.to, dm.payload.entry.state, dm.payload.entry.late], ['dm:d-luna', 'no', true]);
  await c.go(e.startsAt - 2 * DAY + MIN);
  assert.equal((await c.out('entryanswer')).length, 1);
});

test('when a major comes off the calendar, everyone who applied hears', async () => {
  const c = club(), e = await putUp(c);
  await apply(c, 'Luna', e.id); await apply(c, 'Moss', e.id);
  await pick(c, (await c.out('entry')).find(o => o.payload.entry.name === 'Luna').payload.entry.id);
  await c.ev.bot({ action: 'unstaff', id: e.id, note: 'A new date soon.', by: '900' });
  assert.deepEqual((await c.out('removed')).map(o => o.to).sort(), ['dm:d-luna', 'dm:d-moss']);
});

test('a Club Night is posted three days ahead, by itself', async () => {
  const c = club(), e = await propose(c, 'Luna');
  await council(c, e.id);
  await c.go(e.startsAt - 14 * DAY + MIN);
  assert.equal((await c.out('announce14')).length, 1);
  await c.go(e.startsAt - 3 * DAY - MIN);
  assert.equal((await c.out('ahead')).length, 0);
  await c.go(e.startsAt - 3 * DAY);
  assert.deepEqual((await c.out('ahead')).map(o => o.to), ['public']);
});

/* ---------- a Club Night, proposed by a member ---------- */

const MARCH = '2026-03-14-3';     // 60 days ahead of the club's first hour, and a Saturday
const propose = (c, name, more = {}) => c.ask(name, MARCH, { kind: 'club', ...more });
const council = (c, id, more = {}) => c.ev.bot({ action: 'council', id, yes: true, by: '900', ...more });

test('a member can propose a Club Night: nothing is booked until the Council says yes', async () => {
  const c = club();
  const e = await propose(c, 'Luna', { cohosts: ['Moss'], explicit: true });
  assert.deepEqual([e.status, e.kind, e.type, e.slot, e.ok], ['proposed', 'club', 'dj', null, false]);
  assert.equal(e.answerBy, c.time + 2 * DAY);
  const cue = (await c.out('proposal'))[0];
  assert.deepEqual([cue.to, cue.payload.event.typeText, cue.payload.event.whatText], ['mods', 'Club Night', 'DJ night']);
  const seen = await c.see(null);
  assert.ok(!JSON.stringify(seen).includes('Luna'));                                     // nobody else sees it
  assert.deepEqual([seen.ahead, seen.big.taken], [[], []]);
  assert.equal((await c.ev.answer(who('Moss'), e.id, true)).status, 'proposed');
  assert.equal((await propose(c, 'Tiny')).status, 'proposed');                           // two people may want the same day
  const done = await council(c, e.id, { hours: 3 });
  assert.deepEqual([done.event.status, done.event.how, done.event.endsAt - done.event.startsAt], ['booked', 'council', 3 * HOUR]);
  assert.deepEqual((await c.out('council')).map(o => [o.to, o.payload.yes]).sort(), [['dm:d-luna', true], ['dm:d-moss', true], ['dm:d-tiny', false]]);
  assert.equal((await c.see('Tiny')).mine.events[0].reason, 'taken');                      // the day went, and Tiny knows
  const on = (await c.see(null)).ahead[0];
  assert.deepEqual([on.kind, on.name, on.host.name, on.cohosts, on.how], ['club', 'Luna night', 'Luna', ['Moss'], 'council']);
  assert.ok(!/hr-|d-luna|w-luna/.test(JSON.stringify(await c.see(null))));
});

test('a proposal needs time for the Council, and one at a time', async () => {
  const c = club(), today = '2026-01-12';
  await fails(c.ask('Luna', `${R.addDays(today, 6)}-3`, { kind: 'club' }), 'far');
  await fails(c.ask('Luna', `${R.addDays(today, 181)}-3`, { kind: 'club' }), 'far');
  assert.equal((await c.see(null)).big.from, R.addDays(today, 7));
  await fails(c.ask('Luna', MARCH, { kind: 'show' }), 'kind');
  await fails(c.ask('Luna', MARCH, { kind: 'toString' }), 'kind');
  await fails(c.ev.request({ ...who('Luna'), holder: false }, { slot: MARCH, kind: 'club', type: 'dj', name: 'Big', ...PLAN, rules: true }), 'holder');
  assert.equal((await c.ask('Luna', `${R.addDays(today, 7)}-3`, { kind: 'club' })).status, 'proposed');
  await fails(propose(c, 'Luna'), 'proposed');
  await fails(c.ask('Luna', `${R.addDays(today, 7)}-3`), 'proposed');                     // not twice for one time
  assert.equal((await c.ask('Luna', `${WEEK}-0`)).status, 'asked');                      // their own event is another matter
});

test('four Club Nights a month and one major a quarter, whoever they come from', async () => {
  const c = club(), on = (day, hour = 19) => R.nyTime(day, hour);
  const date = (kind, day) => c.ev.bot({ action: 'staff', kind, name: 'Big night', startsAt: on(day), hours: 2, council: true, by: '900' });
  for (const day of ['2026-03-02', '2026-03-06', '2026-03-20']) await date('club', day);
  const last = await propose(c, 'Luna'), over = await c.ask('Tiny', '2026-03-28-1', { kind: 'club' });
  await council(c, last.id);
  await fails(council(c, over.id), 'full');
  await fails(date('club', '2026-03-31'), 'full');
  await fails(c.ask('Moss', '2026-03-29-1', { kind: 'club' }), 'full');
  assert.deepEqual((await c.see(null)).big.full, ['2026-03']);
  assert.equal((await c.ask('Moss', '2026-04-01-1', { kind: 'club' })).status, 'proposed'); // a new month
  await date('major', '2026-05-30');
  await fails(date('major', '2026-06-29'), 'full');
  await date('major', '2026-07-01');
});

test('the Council can say no, and the host reads why', async () => {
  const c = club(), e = await propose(c, 'Luna');
  await fails(council(c, e.id, { yes: false }), 'note');
  await fails(council(c, e.id, { yes: false, note: 'No.', by: 'd-luna' }), 'inside');
  await council(c, e.id, { yes: false, note: 'That week has the drop.' });
  const [dm] = await c.out('council');
  assert.deepEqual([dm.to, dm.payload.yes, dm.payload.event.answer], ['dm:d-luna', false, 'That week has the drop.']);
  const mine = (await c.see('Luna')).mine.events[0];
  assert.deepEqual([mine.status, mine.reason, mine.answer], ['refused', 'council', 'That week has the drop.']);
  await fails(council(c, e.id), 'gone');
  assert.equal((await propose(c, 'Luna')).status, 'proposed');
  c.time += 15 * DAY;
  assert.equal((await c.see('Luna')).mine.events.length, 1);                             // the old one is out of the way
});

test('moderators can ask for more, but only the Council approves', async () => {
  const c = club(), e = await propose(c, 'Luna');
  await fails(c.ok(e), 'gone');
  await fails(c.ev.bot({ action: 'refuse', id: e.id, rule: 3, by: '900' }), 'gone');
  await c.ev.bot({ action: 'more', id: e.id, note: 'Who plays?', by: '901' });
  assert.equal((await c.ev.details(who('Luna'), e.id, { plan: 'Luna plays house, and Moss takes the second hour.', explicit: false })).review, 'waiting');
  assert.deepEqual((await c.out('proposal')).map(o => o.payload.again), [false, true]);
});

test('the Council\'s time: a reminder halfway, another when it\'s over, and the proposal stays open until its date is near', async () => {
  const half = 1, all = 2, last = 3;
  const c = club(), e = await propose(c, 'Luna'), sent = c.time;
  const due = async () => (await c.out('councildue')).map(o => o.payload.late);
  await c.go(sent + half * DAY - MIN);
  assert.deepEqual(await due(), []);
  await c.go(sent + half * DAY);
  await c.go(sent + half * DAY + HOUR);
  assert.deepEqual(await due(), [false]);
  await c.go(sent + all * DAY + MIN);
  await c.go(sent + (all + 5) * DAY);
  assert.deepEqual(await due(), [false, true]);
  assert.equal((await c.see('Luna')).mine.events[0].status, 'proposed');                 // late, and still open
  await c.go(e.startsAt - last * DAY - MIN);
  assert.deepEqual([(await c.out('council')).length, (await c.see('Luna')).mine.events[0].status], [0, 'proposed']);
  await c.go(e.startsAt - last * DAY + MIN);
  const [dm] = await c.out('council');
  assert.deepEqual([dm.payload.yes, dm.payload.event.reason], [false, 'time']);
  assert.equal((await c.out('cancelled'))[0].payload.event.status, 'refused');
  assert.equal((await c.see('Luna')).mine.events[0].reason, 'time');
});

test('a question back to the host stops the Council\'s clock', async () => {
  const c = club(), e = await propose(c, 'Luna'), sent = c.time;
  await c.ev.bot({ action: 'more', id: e.id, note: 'Who plays?', by: '901' });
  await c.go(sent + 4 * DAY);
  assert.equal((await c.out('councildue')).length, 0);                                     // the host's turn, not the Council's
  const again = await c.ev.details(who('Luna'), e.id, { plan: 'Luna plays house, and Moss takes the second hour.', explicit: false });
  assert.equal(again.answerBy, c.time + 2 * DAY);
  await c.go(sent + 5 * DAY);
  assert.deepEqual((await c.out('councildue')).map(o => o.payload.late), [false]);
});

test('a proposal never takes a time someone asked for, and holds none', async () => {
  const c = club(), big = (name, slot) => c.ask(name, slot, { kind: 'club' });
  const near = `${R.addDays(WEEK, 5)}-3`, other = `${R.addDays(WEEK, 6)}-3`;
  await c.ask('Moss', near);
  await fails(big('Luna', near), 'taken');
  assert.equal((await c.see(null)).big.taken.length, 1);                                   // the month shows it as taken
  const e = await big('Luna', other);
  assert.equal((await c.see(null)).slots.find(s => s.slot === other).takes, true);         // others can still ask
  await c.ask('Tiny', other);
  const [dm] = await c.out('council');
  assert.deepEqual([dm.to, dm.payload.yes, dm.payload.event.reason], ['dm:d-luna', false, 'taken']);
  assert.equal((await c.out('cancelled'))[0].payload.event.reason, 'taken');
  await fails(council(c, e.id), 'gone');
  // And a yes for more hours doesn't run over the event after it.
  const noon = await big('Luna', `${R.addDays(WEEK, 6)}-1`);
  await c.ask('Grub', `${R.addDays(WEEK, 6)}-2`);
  await fails(council(c, noon.id, { hours: 4 }), 'taken');
  assert.equal((await council(c, noon.id, { hours: 3 })).event.status, 'booked');
});

test('a yes waits for a host who can host', async () => {
  let holds = true;
  const c = club({ holders: () => holds }), e = await propose(c, 'Luna');
  await c.ev.bot({ action: 'pull', checked: ['d-luna'], held: [{ discord: 'd-luna', why: 'muted', until: c.time + DAY }] });
  await fails(council(c, e.id), 'cannot');
  await c.ev.bot({ action: 'pull', checked: ['d-luna'], held: [] });
  holds = false;
  await fails(council(c, e.id), 'holder');
  holds = true;
  await fails(council(c, e.id, { hours: 13 }), 'time');
  assert.equal((await council(c, e.id)).event.status, 'booked');
});

test('the host can take a proposal back, or cancel the night, and the team hears', async () => {
  const c = club(), e = await propose(c, 'Luna');
  await c.ev.withdraw(who('Luna'), e.id);
  assert.deepEqual((await c.out('cancelled')).map(o => o.payload.event.status), ['withdrawn']);
  c.time += MIN;
  const two = await propose(c, 'Luna');
  await council(c, two.id);
  assert.equal((await c.ev.withdraw(who('Luna'), two.id)).late, false);
  assert.deepEqual((await c.out('cancelled')).map(o => o.payload.event.status), ['withdrawn', 'cancelled']);
  c.time += MIN;
  const three = await propose(c, 'Luna');
  await council(c, three.id);
  await c.ev.bot({ action: 'unstaff', id: three.id, note: 'The world is down that day.', by: '900' });
  assert.deepEqual((await c.out('removed')).map(o => [o.to, o.payload.note]), [['dm:d-luna', 'The world is down that day.']]);
});

test('a Club Night a member hosts has its rehearsal hour, counts as hosting, and is never closed for them', async () => {
  const c = club(), e = await propose(c, 'Luna', { explicit: true });
  await council(c, e.id);
  await c.go(e.startsAt - 20 * DAY);
  await c.ev.bot({ action: 'pull', checked: ['d-luna'], held: [{ discord: 'd-luna', why: 'banned', until: null }] });
  await c.go(e.startsAt - 20 * DAY + MIN);
  assert.equal((await c.out('cannot')).length, 1);                                       // the team decides what to do
  assert.equal((await c.see(null, null)).ahead.length, 1);
  await c.ev.bot({ action: 'pull', checked: ['d-luna'], held: [] });
  await c.go(e.startsAt - 9 * DAY);
  await fails(c.ask('Luna', `${R.addDays(R.slotAt(MARCH).day, -4)}-3`), 'rest');           // one event every 5 days
  await c.go(e.startsAt - 60 * MIN);
  assert.deepEqual([(await c.out('door')).length, (await c.out('access')).map(o => o.to), (await c.out('adult')).length], [1, ['dm:d-luna'], 0]);
  await c.go(e.startsAt - 15 * MIN);
  assert.equal((await c.out('adult')).length, 1);
  await c.go(e.startsAt + 20 * MIN);
  await fails(c.ev.bot({ action: 'missed', id: e.id, by: '900' }), 'gone');
  assert.equal((await c.ev.bot({ action: 'point', id: e.id, reason: 'noshow', note: 'Not there', by: '900' })).point.points, 1);
  await c.go(e.endsAt + DAY);
  assert.equal((await c.see('Luna', null)).mine.hosted, 1);
});

test('a proposal turned down never shows in the draw of its week', async () => {
  const c = club(), e = await propose(c, 'Luna');
  await council(c, e.id, { yes: false, note: 'Not this time.' });
  const week = R.weekOf(e.startsAt), times = R.weekTimes(week);
  c.time = mondayBefore(week);
  await c.ask('Tiny', `${week}-0`);
  await c.go(times.closes); await c.go(times.draws);
  assert.deepEqual((await c.see(null, week)).draw.refused, []);
});
