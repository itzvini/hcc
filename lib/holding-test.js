'use strict';

// The Council's holding rule: at least 1 HCC NFT (Creature or LAND) held without a
// break for the 3 months before applications open, in one wallet.
//
// The chain only tells us what a wallet holds now and each time a token arrived or left.
// So this works backward, like the collection-value chart in lib/portfolio.js: start from
// today's count and undo each move in turn, newest first. Between two moves the count is
// flat, so the wallet passes if every stretch of time that overlaps the window has a
// count of 1 or more.
//
// Nothing here reads a network. The caller supplies the count and the moves, which is
// what lets it be tested without a wallet.

const THREE_MONTHS = 3;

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
 * @returns {{ status: 'pass'|'fail'|'unknown', low: number|null, lowAt: number|null, reason?: string }}
 *   pass     held at least 1 through the whole window
 *   fail     the count reached 0 at some point in the window (lowAt says when)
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

  let cur = countNow;
  let newer = Math.max(now, to);   // the stretch (move.ts, newer] holds `cur`
  let low = Infinity, lowAt = null;
  const see = (start, end) => {
    // A stretch counts if it has length and overlaps (from, to].
    if (end > start && start < to && end > from && cur < low) {
      low = cur;
      lowAt = Math.min(end, to);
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
    : { status: 'fail', low, lowAt };
}

module.exports = { THREE_MONTHS, windowStart, heldThroughout };
