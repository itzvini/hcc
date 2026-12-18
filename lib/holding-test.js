'use strict';

// The Council's holding rule: at least 1 HCC NFT (Creature or LAND) held without a
// break for the 3 months before applications open.
//
// The chain only tells us what a wallet holds now and each time a token arrived or left.
// So this works backward, like the collection-value chart in lib/portfolio.js: start from
// today's count and undo each move in turn, newest first. Between two moves the count is
// flat, so the holder passes if every stretch of time that overlaps the window has a
// count of 1 or more.
//
// Two things on the chain look like gaps but aren't, and are read as the holder meant them:
//  - A loan. An NFT that leaves by plain transfer and comes back from the same wallet never
//    left. It counts for its owner the whole time and not at all for the borrower, so one
//    NFT can't carry two holders.
//  - An earlier wallet. A holder who moved everything to a new wallet (a lost or stolen key,
//    a fresh start) keeps the old wallet's time, under the conditions in `earlierWallet`.
//
// Nothing here reads a network. The caller supplies each wallet's count and moves (and,
// for `checkHolder`, functions that fetch them), which is what lets it be tested without
// a wallet.

const THREE_MONTHS = 3;
const DAY = 24 * 60 * 60 * 1000;
// A move to a new wallet counts only if it happened this long before the window closed.
// Renting someone's whole bag across the snapshot would otherwise pass the vote to the
// renter; this makes that rental last at least a month and a week, through the vote.
const MOVE_SETTLE_MS = 30 * DAY;
// How many earlier wallets one holder can chain back through.
const MAX_EARLIER_WALLETS = 3;
// The longest a loan can last and still not count as a gap. A short rental is forgiven;
// an NFT that sat in someone else's wallet for most of the window wasn't held.
const LOAN_MAX_MS = 31 * DAY;
const HEX_ADDRESS = /^0x[0-9a-f]{40}$/;

// The window's start: the same moment 3 calendar months earlier (UTC).
function windowStart(endMs, months = THREE_MONTHS) {
  const d = new Date(endMs);
  d.setUTCMonth(d.getUTCMonth() - months);
  return d.getTime();
}

/**
 * @param {object} o
 * @param {number} o.countNow  tokens the wallet holds now, both collections together
 * @param {Array<{ts:number, dir:'in'|'out'}>} o.moves  every arrival and departure from
 *        `from` onward (older ones may be included; they're ignored)
 * @param {number} o.from  window start (ms)
 * @param {number} o.to    window end (ms), the snapshot moment
 * @param {number} [o.now] the moment `countNow` was read (ms)
 * @param {boolean} [o.complete]  false when a feed stopped at its page cap, so moves
 *        older than the oldest one returned may be missing
 * @returns {{ status: 'pass'|'fail'|'unknown', low: number|null, lowAt: number|null,
 *             gapEnd?: number|null, reason?: string }}
 *   pass     held at least 1 through the whole window
 *   fail     the count reached 0 at some point in the window (lowAt says when).
 *            gapEnd is the moment of the arrival that ended the newest such gap, or null
 *            if the gap runs to the present
 *   unknown  the moves don't add up (a feed missed some), so the walk can't be trusted
 */
function heldThroughout({ countNow, moves, from, to, now = Date.now(), complete = true }) {
  if (!(Number.isFinite(countNow) && countNow >= 0) || !(from < to)) {
    return { status: 'unknown', low: null, lowAt: null, reason: 'bad_input' };
  }
  const list = (moves || [])
    .filter(m => Number.isFinite(m.ts) && (m.dir === 'in' || m.dir === 'out'))
    .sort((a, b) => b.ts - a.ts);

  // If a capped feed's oldest move is still inside the window, the walk would run out of
  // history before reaching the window's start.
  if (!complete && (!list.length || list[list.length - 1].ts > from)) {
    return { status: 'unknown', low: null, lowAt: null, reason: 'history_cut_short' };
  }

  const present = Math.max(now, to);
  let cur = countNow;
  let newer = present;   // the stretch (move.ts, newer] holds `cur`
  let low = Infinity, lowAt = null, lowEnd = null;
  const see = (start, end) => {
    // A stretch counts if it has length and overlaps (from, to].
    if (end > start && start < to && end > from && cur < low) {
      low = cur;
      lowAt = Math.min(end, to);
      lowEnd = end;
    }
  };
  for (const m of list) {
    if (m.ts <= from) break;
    see(m.ts, newer);
    cur += m.dir === 'in' ? -1 : 1;    // before an arrival there was one fewer
    if (cur < 0) return { status: 'unknown', low: null, lowAt: null, reason: 'moves_dont_add_up' };
    newer = m.ts;
  }
  see(from - 1, newer);                  // from the window's start up to the oldest move in it

  if (low === Infinity) low = cur;
  return low >= 1
    ? { status: 'pass', low, lowAt: null }
    : { status: 'fail', low, lowAt, gapEnd: lowEnd === present ? null : lowEnd };
}

/**
 * One holder's moves, as the holding rule reads them: moves between the holder's own
 * wallets (or from a wallet to itself, which OpenSea sometimes reports) are dropped, and
 * so is each loan that came back.
 *
 * A loan is two plain transfers of the same token with the same other wallet, in opposite
 * directions, at most LOAN_MAX_MS apart: out then back (the holder lent it) or in then back
 * out (the holder borrowed it). Both legs go, on both sides, so the token stays with its
 * owner and never counts for the borrower. Loans can nest (a borrower lends it on, gets it
 * back, then returns it), so legs match like brackets. Sales never pair: a sale is a
 * change of owner.
 *
 * @param {Array<{ts:number, token:string, dir:'in'|'out', peer:string|null, sale:boolean}>} moves
 *        every move of every wallet in `family`; `token` names collection and id
 * @param {Set<string>} family  the holder's wallets, lowercase
 */
function holderMoves(moves, family) {
  const outside = (moves || []).filter(m => !(m.peer && family.has(m.peer)));
  const byToken = new Map();
  for (const m of outside) {
    if (!m.token) continue;
    if (!byToken.has(m.token)) byToken.set(m.token, []);
    byToken.get(m.token).push(m);
  }
  const loans = new Set();
  for (const list of byToken.values()) {
    list.sort((a, b) => a.ts - b.ts);
    const open = [];
    for (const m of list) {
      const top = open[open.length - 1];
      if (top && top.dir !== m.dir && top.peer && top.peer === m.peer && !top.sale && !m.sale
        && m.ts - top.ts <= LOAN_MAX_MS) {
        open.pop();
        loans.add(top); loans.add(m);
      } else {
        open.push(m);
      }
    }
  }
  return outside.filter(m => !loans.has(m));
}

// The walk over every wallet in `family` as one holder. Without LAND's moves for any of
// them, only a pass on Creatures alone can be trusted.
function familyVerdict(family, { from, to, now }) {
  const members = [...family.values()];
  const withLand = members.every(h => !h.landFailed);
  const moves = holderMoves(
    members.flatMap(h => h.moves).filter(m => withLand || m.kind === 'creature'),
    new Set(family.keys()));
  const countNow = members.reduce((n, h) => n + h.creatureCount + (withLand ? h.landCount : 0), 0);
  const complete = members.every(h => h.creatureComplete && (!withLand || h.landComplete));
  const r = heldThroughout({ countNow, moves, from, to, now, complete });
  if (!withLand && r.status !== 'pass') {
    return { status: 'unknown', low: null, lowAt: null, reason: 'land_feed_unavailable', transient: true };
  }
  return r;
}

/**
 * The wallet a failing holder moved from, if the chain shows one. All of these must hold:
 *  - the gap ended with a plain transfer in (not a sale, not a mint) from that wallet,
 *    at least MOVE_SETTLE_MS before the window closed;
 *  - that wallet isn't in the voter snapshot, so it can't vote itself;
 *  - its whole history could be read;
 *  - it holds nothing now;
 *  - its last moves sent everything it had to this holder, by plain transfer.
 * The last condition makes the claim unique: only one holder can have received a wallet's
 * final emptying.
 *
 * @returns {Promise<null | {failed:true} | {addr:string, hist:object}>}
 */
async function earlierWallet(family, r, { to, settleMs, history, inSnapshot }) {
  if (r.gapEnd == null || r.gapEnd > to - settleMs) return null;
  const own = new Set(family.keys());
  const arrival = [...family.values()].flatMap(h => h.moves).find(m =>
    m.ts === r.gapEnd && m.dir === 'in' && !m.sale && m.peer && !own.has(m.peer) && HEX_ADDRESS.test(m.peer));
  if (!arrival) return null;
  const addr = arrival.peer;
  if (await inSnapshot(addr)) return null;
  const hist = await history(addr);
  if (!hist || hist.failed || hist.landFailed) return { failed: true };
  // "Unknown" lets a holder through when their own data is missing. It mustn't be how
  // someone else's history gets borrowed, so a cut-short history earns no credit.
  if (!hist.creatureComplete || !hist.landComplete) return null;
  if (hist.creatureCount + hist.landCount !== 0) return null;
  const last = hist.moves.slice().sort((a, b) => b.ts - a.ts);
  const tail = [];
  for (const m of last) { if (m.dir !== 'out') break; tail.push(m); }
  if (!tail.length || !tail.every(m => !m.sale && own.has(m.peer))) return null;
  return { addr, hist };
}

/**
 * The holding rule for one holder, starting from the wallet they vote or run from.
 *
 * @param {object} o
 * @param {string} o.wallet  lowercase
 * @param {number} o.from  window start (ms)
 * @param {number} o.to    window end (ms)
 * @param {number} [o.now]
 * @param {(addr:string) => Promise<object>} o.history  one wallet's
 *        { creatureCount, landCount, moves, creatureComplete, landComplete, landFailed },
 *        or { failed: true } when its holdings or Creature feed can't be read. Each move is
 *        { ts, token, kind:'creature'|'land', dir, peer, sale }.
 * @param {(addr:string) => Promise<boolean>} o.inSnapshot  whether a wallet can vote itself
 * @returns {Promise<object>}  heldThroughout's result; a pass that needed an earlier
 *          wallet carries `earlier` (the wallets, newest first); a feed that couldn't be
 *          read gives { status:'unknown', transient:true }
 */
async function checkHolder({ wallet, from, to, now = Date.now(), history, inSnapshot,
  settleMs = MOVE_SETTLE_MS, maxEarlier = MAX_EARLIER_WALLETS }) {
  const transient = { status: 'unknown', low: null, lowAt: null, reason: 'feed_unavailable', transient: true };
  const first = await history(wallet);
  if (!first || first.failed) return transient;
  const family = new Map([[wallet, first]]);
  for (;;) {
    const r = familyVerdict(family, { from, to, now });
    if (r.status === 'pass' && family.size > 1) return { ...r, earlier: [...family.keys()].slice(1) };
    if (r.status !== 'fail' || family.size > maxEarlier) return r;
    const prev = await earlierWallet(family, r, { to, settleMs, history, inSnapshot });
    if (!prev) return r;
    if (prev.failed) return transient;
    family.set(prev.addr, prev.hist);
  }
}

/**
 * Wallets cleared by hand for one election, from the HOLDING_CLEARED env var: the rare
 * case the chain can't settle (say, an old wallet that still holds something). Each entry
 * is `<election>:<wallet>`, comma-separated (`2:0xabc…,2:0xdef…`), and counts only in
 * its own election, so a wallet cleared for one window can't pass the next one unchecked.
 *
 * @param {string} raw  the env var's value
 * @param {number} election  the live election
 * @returns {{ wallets: Set<string>, ignored: number }}  lowercase wallets for `election`,
 *          and how many entries couldn't be read (a typo would otherwise fail silently)
 */
function clearedWallets(raw, election) {
  const wallets = new Set();
  let ignored = 0;
  for (const entry of String(raw || '').split(',').map(s => s.trim()).filter(Boolean)) {
    const m = entry.toLowerCase().match(/^(\d+):(0x[0-9a-f]{40})$/);
    if (!m) { ignored++; continue; }
    if (Number(m[1]) === election) wallets.add(m[2]);
  }
  return { wallets, ignored };
}

module.exports = {
  THREE_MONTHS, MOVE_SETTLE_MS, MAX_EARLIER_WALLETS, LOAN_MAX_MS,
  windowStart, heldThroughout, holderMoves, checkHolder, clearedWallets,
};
