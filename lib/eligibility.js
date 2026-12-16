'use strict';

// Council eligibility rules, derived from the public Council page and Terms.
//
//  • Membership: any HCC holder, Creature or LAND.
//  • Voting and running both need ≥1 HCC asset held continuously for the 3 months
//    ending at the snapshot. A single chain read can't prove that, so `holdsNow`
//    reports the current holding and the 3-month test runs separately.
//  • Each election has its own races (below). An election's races are its
//    "brackets": a race is open to holders whose combined asset count falls in
//    [min, max], elects `seats` people, and gives each voter `picks` votes in it.
//
// Election 1 (June 2026) split the 4 elected seats across 3 holding brackets, and a
// voter had one vote per seat. Election 2 (December 2026) onward has one race open to
// every holder: 4 seats, up to 4 votes each (one per candidate), the 4 most voted win.
// The holding brackets were dropped because the smaller ones drew too few candidates.
// Election 2 opened with one vote each; holders asked for one per seat, and it changed
// to 4 on its first day. Votes cast before that stand, and those voters can add three.
//
// `id`s are stable internal tokens (stored on applicant/application/ballot rows, used
// for CSS accent theming and i18n label lookup); human labels live in locales
// (apply.tier.* / apply.bracket.*).
const ELECTION_BRACKETS = {
  1: [
    { id: 'whale',  min: 15, max: Infinity, seats: 1, picks: 1 },
    { id: 'mid',    min: 5,  max: 14,       seats: 1, picks: 1 },
    { id: 'single', min: 1,  max: 4,        seats: 2, picks: 2 },
  ],
  2: [
    { id: 'open', min: 1, max: Infinity, seats: 4, picks: 4 },
  ],
};

// The live election. server.js reads it from here so the number has one source.
const ELECTION_ID = Math.max(1, parseInt(process.env.ELECTION_ID, 10) || 2);

// An election with no entry of its own runs on the latest rules.
function bracketsFor(election) {
  const latest = Math.max(...Object.keys(ELECTION_BRACKETS).map(Number));
  return ELECTION_BRACKETS[election] || ELECTION_BRACKETS[latest];
}

const BRACKETS = bracketsFor(ELECTION_ID);

// Returns the running bracket for a given combined asset count, or null if the
// holder owns nothing.
function bracketFor(totalCount) {
  return BRACKETS.find(b => totalCount >= b.min && totalCount <= b.max) || null;
}

function computeEligibility({ creatureCount = 0, landCount = 0 }) {
  const totalCount = creatureCount + landCount;
  const holdsNow = totalCount > 0;
  const bracket = bracketFor(totalCount);

  return {
    creatureCount,
    landCount,
    totalCount,
    isMember: holdsNow,
    // Confirmed from the live holdings; the 3-month rule is checked separately.
    holdsNow,
    canVotePendingHoldTime: holdsNow,
    canRun: !!bracket,
    bracket: bracket ? bracket.id : null,
    bracketSeats: bracket ? bracket.seats : 0,
  };
}

module.exports = { ELECTION_ID, ELECTION_BRACKETS, BRACKETS, bracketsFor, bracketFor, computeEligibility };
