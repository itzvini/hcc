// node --test test/
//
// The Council's 3-month holding rule (lib/holding-test.js): loans that came back, earlier
// wallets a holder emptied into this one, and the wallets cleared by hand.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import holdingTest from '../lib/holding-test.js';

const { heldThroughout, holderMoves, checkHolder, clearedWallets } = holdingTest;

const T = s => Date.parse(s);
const W = '0x' + '1'.repeat(40);   // the wallet the holder votes from
const S = '0x' + '2'.repeat(40);   // an earlier wallet
const S2 = '0x' + '3'.repeat(40);  // an earlier one still
const X = '0x' + '9'.repeat(40);   // someone else
const from = T('2026-09-10T17:00:00Z');
const to = T('2026-12-10T17:00:00Z');
const now = T('2026-12-18T12:00:00Z');

// One move, as server.js builds them.
const mv = (at, dir, peer, { id = '1', kind = 'creature', sale = false } = {}) =>
  ({ ts: T(at), dir, peer, sale, kind, token: `${kind}:${id}` });
// One wallet's history.
const hist = (count, moves, extra = {}) => ({
  creatureCount: count, landCount: 0, moves,
  creatureComplete: true, landComplete: true, landFailed: false, ...extra,
});

async function check(wallets, { snapshot = [W], ...opts } = {}) {
  const asked = [];
  const r = await checkHolder({
    wallet: W, from, to, now,
    history: async a => { asked.push(a); return wallets[a] || hist(0, []); },
    inSnapshot: async a => snapshot.includes(a),
    ...opts,
  });
  return { ...r, asked };
}

// --- heldThroughout: where the gap ended ---

test('a failing walk says when the gap ended', () => {
  const r = heldThroughout({ countNow: 1, moves: [mv('2026-10-01T00:00:00Z', 'in', X)], from, to, now });
  assert.equal(r.status, 'fail');
  assert.equal(r.gapEnd, T('2026-10-01T00:00:00Z'));
});

test('a gap that runs to the present has no end', () => {
  const r = heldThroughout({ countNow: 0, moves: [mv('2026-10-01T00:00:00Z', 'out', X)], from, to, now });
  assert.equal(r.status, 'fail');
  assert.equal(r.gapEnd, null);
});

// --- holderMoves: loans and the holder's own wallets ---

test('a loan that came back is dropped on both sides', () => {
  const lent = holderMoves([mv('2026-10-01T00:00:00Z', 'out', X), mv('2026-10-20T00:00:00Z', 'in', X)], new Set([W]));
  assert.deepEqual(lent, []);
  const borrowed = holderMoves([mv('2026-10-01T00:00:00Z', 'in', X), mv('2026-10-20T00:00:00Z', 'out', X)], new Set([W]));
  assert.deepEqual(borrowed, []);
});

test('a sale never pairs into a loan, nor does a return from someone else', () => {
  const sold = [mv('2026-10-01T00:00:00Z', 'out', X, { sale: true }), mv('2026-10-20T00:00:00Z', 'in', X)];
  assert.equal(holderMoves(sold, new Set([W])).length, 2);
  const other = [mv('2026-10-01T00:00:00Z', 'out', X), mv('2026-10-20T00:00:00Z', 'in', S2)];
  assert.equal(holderMoves(other, new Set([W])).length, 2);
});

test('a loan inside a loan pairs too', () => {
  // Borrowed from S2, lent it on to X, got it back, returned it to S2.
  const moves = [
    mv('2026-10-01T00:00:00Z', 'in', S2), mv('2026-10-05T00:00:00Z', 'out', X),
    mv('2026-10-09T00:00:00Z', 'in', X), mv('2026-10-12T00:00:00Z', 'out', S2),
  ];
  assert.deepEqual(holderMoves(moves, new Set([W])), []);
});

test('a wallet\'s transfer to itself is dropped', () => {
  // OpenSea once reported a LAND bought on a Seaport fill as also "received" from itself.
  const moves = [mv('2026-10-01T00:08:47Z', 'in', X, { kind: 'land', sale: true }), mv('2026-10-01T00:16:23Z', 'in', W, { kind: 'land' })];
  assert.equal(holderMoves(moves, new Set([W])).length, 1);
});

test('loans pair per token, not across tokens', () => {
  const moves = [mv('2026-10-01T00:00:00Z', 'out', X, { id: '1' }), mv('2026-10-20T00:00:00Z', 'in', X, { id: '2' })];
  assert.equal(holderMoves(moves, new Set([W])).length, 2);
});

test('moves between the holder\'s own wallets are dropped', () => {
  const moves = [mv('2026-09-10T20:52:00Z', 'in', S), mv('2026-09-10T20:52:00Z', 'out', W), mv('2026-10-01T00:00:00Z', 'out', X, { id: '2' })];
  assert.equal(holderMoves(moves, new Set([W, S])).length, 1);
});

// --- checkHolder: loans ---

test('lending your only NFT for a while isn\'t a gap', async () => {
  const r = await check({ [W]: hist(1, [mv('2026-10-01T00:00:00Z', 'out', X), mv('2026-10-31T00:00:00Z', 'in', X)]) });
  assert.equal(r.status, 'pass');
});

test('an NFT away for most of the window wasn\'t lent, it was gone', async () => {
  // Sent in June, back the day before the window closed: never in the wallet during it.
  const r = await check({ [W]: hist(1, [mv('2026-06-12T22:47:00Z', 'out', X), mv('2026-12-09T05:20:00Z', 'in', X)]) });
  assert.equal(r.status, 'fail');
});

test('a borrowed NFT doesn\'t fill the borrower\'s gap', async () => {
  // Held one until 1 Oct, sold it, borrowed one 1-31 Oct, bought one 31 Oct.
  const r = await check({ [W]: hist(1, [
    mv('2026-10-01T00:00:00Z', 'out', X, { id: '1', sale: true }),
    mv('2026-10-01T01:00:00Z', 'in', S2, { id: '2' }),
    mv('2026-10-31T00:00:00Z', 'out', S2, { id: '2' }),
    mv('2026-10-31T01:00:00Z', 'in', X, { id: '3', sale: true }),
  ]) });
  assert.equal(r.status, 'fail');
});

// --- checkHolder: an earlier wallet ---

// The ticket that started this: everything moved from a drained wallet to a new one, a
// few hours into the window, then some short rentals from the new one.
const moved = {
  [W]: hist(2, [
    mv('2026-09-10T20:52:54Z', 'in', S, { id: '1' }),
    mv('2026-09-10T20:58:23Z', 'in', S, { id: '2' }),
    mv('2026-10-30T23:09:19Z', 'out', X, { id: '1' }),
    mv('2026-11-01T15:59:30Z', 'in', X, { id: '1' }),
  ]),
  [S]: hist(0, [
    mv('2025-07-30T03:02:06Z', 'in', null, { id: '1' }),
    mv('2026-02-24T07:47:14Z', 'in', X, { id: '2' }),
    mv('2026-09-10T20:52:54Z', 'out', W, { id: '1' }),
    mv('2026-09-10T20:58:23Z', 'out', W, { id: '2' }),
  ]),
};

test('a holder who emptied their old wallet into this one keeps its time', async () => {
  const r = await check(moved);
  assert.equal(r.status, 'pass');
  assert.deepEqual(r.earlier, [S]);
});

test('the earlier wallet can\'t lend its time if it can vote itself', async () => {
  const r = await check(moved, { snapshot: [W, S] });
  assert.equal(r.status, 'fail');
});

test('the earlier wallet must hold nothing now', async () => {
  const r = await check({ ...moved, [S]: { ...moved[S], creatureCount: 1 } });
  assert.equal(r.status, 'fail');
});

test('the earlier wallet must have sent everything here, and not by sale', async () => {
  const split = { ...moved, [S]: hist(0, [...moved[S].moves.slice(0, 3), mv('2026-09-10T20:58:23Z', 'out', X, { id: '2' })]) };
  assert.equal((await check(split)).status, 'fail');
  const sold = { ...moved, [S]: hist(0, [...moved[S].moves.slice(0, 3), mv('2026-09-10T20:58:23Z', 'out', W, { id: '2', sale: true })]) };
  assert.equal((await check(sold)).status, 'fail');
});

test('an earlier wallet whose history was cut short lends nothing', async () => {
  const r = await check({ ...moved, [S]: { ...moved[S], creatureComplete: false } });
  assert.equal(r.status, 'fail');
});

test('a purchase never brings the seller\'s time', async () => {
  const bought = {
    [W]: hist(1, [mv('2026-09-20T00:00:00Z', 'in', S, { sale: true })]),
    [S]: hist(0, [mv('2025-01-01T00:00:00Z', 'in', null), mv('2026-09-20T00:00:00Z', 'out', W, { sale: true })]),
  };
  const r = await check(bought);
  assert.equal(r.status, 'fail');
  assert.deepEqual(r.asked, [W]);   // the seller isn't even looked up
});

test('a move in the last 30 days before the window closed doesn\'t count', async () => {
  const late = {
    [W]: hist(1, [mv('2026-11-20T00:00:00Z', 'in', S)]),
    [S]: hist(0, [mv('2025-01-01T00:00:00Z', 'in', null), mv('2026-11-20T00:00:00Z', 'out', W)]),
  };
  assert.equal((await check(late)).status, 'fail');
});

test('a holder can chain back through more than one earlier wallet', async () => {
  const chain = {
    [W]: hist(1, [mv('2026-10-15T00:00:00Z', 'in', S)]),
    [S]: hist(0, [mv('2026-09-20T00:00:00Z', 'in', S2), mv('2026-10-15T00:00:00Z', 'out', W)]),
    [S2]: hist(0, [mv('2025-01-01T00:00:00Z', 'in', null), mv('2026-09-20T00:00:00Z', 'out', S)]),
  };
  const r = await check(chain);
  assert.equal(r.status, 'pass');
  assert.deepEqual(r.earlier, [S, S2]);
});

test('an earlier wallet whose feed is down asks for a retry', async () => {
  const r = await check({ ...moved, [S]: { failed: true } });
  assert.equal(r.status, 'unknown');
  assert.equal(r.transient, true);
});

test('LAND moves count too, and an earlier wallet missing LAND history asks for a retry', async () => {
  const land = {
    [W]: hist(0, [mv('2026-09-15T00:00:00Z', 'in', S, { id: '7', kind: 'land' })], { landCount: 1 }),
    [S]: hist(0, [mv('2025-01-01T00:00:00Z', 'in', null, { id: '7', kind: 'land' }), mv('2026-09-15T00:00:00Z', 'out', W, { id: '7', kind: 'land' })]),
  };
  assert.equal((await check(land)).status, 'pass');
  const r = await check({ ...land, [S]: { ...land[S], landFailed: true } });
  assert.equal(r.transient, true);
});

// --- clearedWallets: HOLDING_CLEARED, one election each ---

test('reads cleared wallets for the live election only', () => {
  const r = clearedWallets(`2:${W}, 1:${S}`, 2);
  assert.deepEqual([...r.wallets], [W]);
  assert.equal(r.ignored, 0);
});

test('lowercases a checksummed wallet so the lookup matches', () => {
  const r = clearedWallets('2:0xA2bA2691D1cbd5ea8a1141492cdf8620D4ae890E', 2);
  assert.ok(r.wallets.has('0xa2ba2691d1cbd5ea8a1141492cdf8620d4ae890e'));
});

test('counts entries it cannot read instead of failing quietly', () => {
  const r = clearedWallets(`${W},2:0x123,two:${S},2:${S}`, 2);
  assert.deepEqual([...r.wallets], [S]);
  assert.equal(r.ignored, 3);
});

test('an empty or missing list clears nobody', () => {
  for (const raw of [undefined, '', ' , ']) {
    const r = clearedWallets(raw, 2);
    assert.equal(r.wallets.size, 0);
    assert.equal(r.ignored, 0);
  }
});
