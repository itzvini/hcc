import { t, getCurrentLang } from './i18n.js';
import { skBoard } from './skeletons.js';

// Public election-status board for the Apply & Vote panel: the election's schedule,
// how many candidates have thrown their hat in for each holder bracket, the seats each
// bracket elects, and which phase is live. Same picture voters see — no sign-in needed.
// Mirrors the Apply card's premium patterns (glass, brand-accent glow, count-ups,
// staggered reveal), and every animation set is disabled under reduced-motion.

// The motion layer, bound late: if it never loads, this page works exactly as before.
let mo = null;
import('./motion.js').then(m => { mo = m; }, () => {});

const root = () => document.getElementById('election-board');
let lastData = null; // cached /api/election payload so a language switch can re-render

// Bracket id → i18n keys for its tier name and asset range.
const TIER_KEY  = { open: 'apply.tier.open', single: 'apply.tier.member', mid: 'apply.tier.patron', whale: 'apply.tier.icon' };
const RANGE_KEY = { open: 'apply.race.range.open', single: 'apply.race.range.single', mid: 'apply.race.range.mid', whale: 'apply.race.range.whale' };

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// "1 seat" / "2 seats" — pluralised in the active language (English fallback otherwise).
function seatsLabel(n) {
  return `${n} ${n === 1 ? t('apply.race.seat') : t('apply.race.seats')}`;
}

// Published receipt codes for a decided race — voters verify their ballot was counted
// by finding their own code; the list length always equals the published turnout.
function receiptsBlock(res) {
  const codes = res.receipts || [];
  if (!codes.length) return '';
  return `
    <details class="race-receipts">
      <summary>${esc(t('apply.result.receipts').replace('{n}', codes.length))}</summary>
      <p class="race-receipts-p">${esc(t('apply.result.receipts.p'))}</p>
      <div class="race-receipt-grid">${codes.map(c => `<code>${esc(c)}</code>`).join('')}</div>
    </details>`;
}

// Seats that changed hands after the results went out (an archived race only): who
// stepped down, when, and who took the seat. The published tally above stays as it was.
function seatChanges(res) {
  return (res.changes || []).map(c => {
    const ms = Date.parse(c.date || '');
    const date = Number.isFinite(ms) ? fmtCalendarDay(ms) : '';
    const text = t('apply.result.seatchange')
      .replace('{left}', c.left).replace('{date}', date).replace('{joined}', c.joined);
    return `<p class="race-result-note">${esc(text)}</p>`;
  }).join('');
}

// Final-result block for one race (only rendered once the server publishes results).
function resultBlock(res) {
  if (!res) return '';
  const turnout = `<span class="race-turnout">${esc(t('apply.result.turnout').replace('{n}', res.turnout))}</span>`;
  if (res.status === 'vacant') {
    return `<div class="race-result"><p class="race-result-note">${esc(t('apply.result.vacant'))}</p></div>`;
  }
  if (res.status === 'revote') {
    return `<div class="race-result"><p class="race-result-note">${esc(t('apply.result.revote'))}</p></div>`;
  }
  if (res.mode === 'contested') {
    const rows = (res.rows || []).map(row => `
      <div class="race-tally-row ${row.seated ? 'is-seated' : ''}">
        <span class="race-tally-name">${row.seated ? '<i aria-hidden="true">✓</i>' : ''}${esc(row.name)}</span>
        <span class="race-tally-votes">${row.votes}</span>
      </div>`).join('');
    // A runoff shows only its own two names, so say why it was held (whose seat it
    // filled) and which round-1 winner(s) weren't on it.
    const why = res.runoff ? [
      res.vacated?.length ? t('apply.result.runoffvacated').replace('{name}', res.vacated.join(', ')) : '',
      res.carried?.length ? t('apply.result.runoffcarried').replace('{names}', res.carried.join(', ')) : '',
    ].filter(Boolean).join(' ') : '';
    const notes = why ? `<p class="race-result-note">${esc(why)}</p>` : '';
    return `<div class="race-result"><div class="race-tally">${rows}</div>${notes}${seatChanges(res)}${turnout}${receiptsBlock(res)}</div>`;
  }
  // Confirmation race: the two option counts plus the resolved outcome.
  const counts = `
    <div class="race-tally">
      <div class="race-tally-row ${res.status.startsWith('seated') ? 'is-seated' : ''}">
        <span class="race-tally-name">${res.status.startsWith('seated') ? '<i aria-hidden="true">✓</i>' : ''}${esc(t('ballot.choice.seat'))}</span>
        <span class="race-tally-votes">${res.seatVotes}</span>
      </div>
      <div class="race-tally-row ${res.status === 'reopened' || res.status === 'reopenPending' ? 'is-seated' : ''}">
        <span class="race-tally-name">${esc(t('ballot.choice.reopen'))}</span>
        <span class="race-tally-votes">${res.reopenVotes}</span>
      </div>
    </div>`;
  let note = '';
  if (res.status === 'seated')        note = `${t('apply.result.seated')}: ${res.seated.join(', ')}`;
  if (res.status === 'seatedByRule')  note = `${t('apply.result.seated')}: ${res.seated.join(', ')} — ${t('apply.result.seatedByRule')}`;
  if (res.status === 'reopened')      note = t('apply.result.reopened');
  if (res.status === 'reopenPending') note = t('apply.result.reopenPending');
  return `<div class="race-result">${counts}<p class="race-result-note">${esc(note)}</p>${turnout}${receiptsBlock(res)}</div>`;
}

// The open race's seats drawn as chairs; they light up once the results are in.
function seatPips(r, res) {
  const filled = res?.seated?.length || 0;
  const pips = Array.from({ length: r.seats }, (_, k) =>
    `<i class="${k < filled ? 'is-filled' : ''}" style="--k:${k}"></i>`).join('');
  return `<div class="race-seats" aria-hidden="true">${pips}</div>`;
}

// "1 vote each" / "2 votes each": how many votes one voter casts in the race.
function votesLabel(n) {
  return n === 1 ? t('apply.race.vote1') : t('apply.race.voten').replace('{n}', n);
}

function raceCard(r, i, results, single = false) {
  // Server-declared mode: 'contested' (more runners than seats), 'confirmation'
  // (unopposed — seat-or-reopen ballot), or null while the field is empty.
  const chip = r.runoff
    ? `<span class="race-runoff">${esc(t('apply.race.runoff'))}</span>`
    : r.mode === 'contested'
      ? `<span class="race-contested">${esc(t('apply.race.contested'))}</span>`
      : r.mode === 'confirmation'
        ? `<span class="race-confirmation">${esc(t('apply.race.confirmation'))}</span>`
        : '';
  const reopened = r.reopened && r.reopenDeadline
    ? `<p class="race-reopened">${esc(t('apply.race.reopenuntil').replace('{date}', new Date(r.reopenDeadline).toLocaleDateString()))}</p>`
    : r.runoff && r.runoffDeadline
      ? `<p class="race-reopened">${esc(t('apply.race.runoffuntil').replace('{date}', new Date(r.runoffDeadline).toLocaleDateString()))}</p>`
      : '';
  const countLabel = r.candidates === 1 ? t('apply.race.candidate') : t('apply.race.candidates');
  const res = (results || []).find(x => x.bracket === r.bracket);
  return `
    <div class="race-card" data-tier="${esc(r.bracket)}" style="--i:${i}">
      <div class="race-card-glow" aria-hidden="true"></div>
      <div class="race-card-top">
        <span class="apply-tier" data-tier="${esc(r.bracket)}">${esc(t(TIER_KEY[r.bracket]))}</span>
        <span class="race-range">${esc(t(RANGE_KEY[r.bracket]))}</span>
      </div>
      <div class="race-count" data-to="${r.candidates}">0</div>
      <div class="race-count-l">${esc(countLabel)}</div>
      <div class="race-seatbar">
        <span class="race-seat-chip">${esc(seatsLabel(r.seats))}</span>
        ${r.picks && r.mode !== 'confirmation' ? `<span class="race-seat-chip">${esc(votesLabel(r.picks))}</span>` : ''}
        ${chip}
      </div>
      ${reopened}
      ${single ? seatPips(r, res) : ''}
      ${resultBlock(res)}
    </div>`;
}

// One-line context under the cards. t() has no interpolation, so the seat counts are
// substituted into the translated sentence here (integers — safe to inline).
function footNote(d) {
  const seats = t('apply.race.foot')
    .replace('{elected}', d.electedSeats)
    .replace('{appointed}', d.appointedSeats);
  // Electorate transparency: who may vote was frozen in the official snapshot.
  const snap = d.voterSnapshot?.wallets
    ? ` ${t('apply.race.snapshot')
        .replace('{n}', d.voterSnapshot.wallets)
        .replace('{date}', new Date(d.voterSnapshot.capturedAt).toLocaleDateString())}`
    : '';
  // Once anyone's in the race, just state the seats — the "pre-window" / "be the
  // first" lines only make sense while the field is empty.
  if (d.totalCandidates > 0 || d.votingOpen || d.resultsOpen) return seats + snap;
  if (!d.applicationsOpen) return `${t('apply.race.foot.closed')} ${seats}`;
  return `${t('apply.race.empty')} ${seats}`;
}

// The phase pill reflects the furthest-along phase: results > voting > candidacy. In the
// gap between the candidacy window closing and voting opening, it says voting is next.
function phasePill(d) {
  if (d.resultsOpen) return { cls: 'is-open', label: t('apply.race.results') };
  if (d.votingOpen)  return { cls: 'is-open', label: t('apply.race.voting') };
  if (d.applicationsOpen) return { cls: 'is-open', label: t('apply.race.open') };
  const appsClosed = Date.parse(d.schedule?.applicationsCloses || '');
  if (appsClosed && Date.now() >= appsClosed) return { cls: 'is-closed', label: t('apply.race.between') };
  return { cls: 'is-closed', label: t('apply.race.closed') };
}

// --- Schedule timeline ---
// Four steps: the candidacy window, the vote, results, and the day the new term starts.
// Windows show in the reader's own time zone, with times, because a close at 04:59 UTC
// falls on a different calendar day east and west of it. The term start is a calendar
// date, so it's shown as one (in UTC) wherever the reader is.
function fmtMoment(ms) {
  return new Intl.DateTimeFormat(getCurrentLang(), {
    month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  }).format(ms);
}
// A window as its two ends, each kept on one line, so a narrow column breaks between
// them and never inside a time.
function fmtWindow(opens, closes) {
  return [fmtMoment(opens), fmtMoment(closes)];
}
function fmtCalendarDay(ms) {
  return new Intl.DateTimeFormat(getCurrentLang(), {
    month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC',
  }).format(ms);
}

function timelineSteps(d) {
  const s = d.schedule || {};
  const ms = k => { const v = Date.parse(s[k] || ''); return Number.isFinite(v) ? v : null; };
  const now = Date.now();
  const appsOpen = ms('applicationsOpens'), appsClose = ms('applicationsCloses');
  const voteOpen = ms('votingOpens'), voteClose = ms('votingCloses');
  const results = ms('resultsAt'), term = ms('termStarts');
  const steps = [];
  if (appsOpen && appsClose) steps.push({
    key: 'apply.tl.apps', when: fmtWindow(appsOpen, appsClose),
    now: !!d.applicationsOpen, done: !d.applicationsOpen && now >= appsClose,
  });
  if (voteOpen && voteClose) steps.push({
    key: 'apply.tl.vote', when: fmtWindow(voteOpen, voteClose),
    now: !!d.votingOpen, done: !d.votingOpen && now >= voteClose,
  });
  if (results) steps.push({
    key: 'apply.tl.results', when: fmtMoment(results),
    now: false, done: !!d.resultsOpen,
  });
  if (term) steps.push({
    key: 'apply.tl.term', when: fmtCalendarDay(term),
    now: false, done: now >= term,
  });
  // The first step that's neither live nor behind us is the one coming up next.
  const next = steps.find(st => !st.now && !st.done);
  if (next && !steps.some(st => st.now)) next.next = true;
  return steps;
}

function timelineView(d) {
  const steps = timelineSteps(d);
  if (steps.length < 2) return '';
  const items = steps.map((st, i) => {
    const cls = st.now ? 'is-now' : st.done ? 'is-done' : st.next ? 'is-next' : '';
    const chip = st.now ? t('apply.tl.now') : st.done ? t('apply.tl.done') : st.next ? t('apply.tl.next') : '';
    const label = t(st.key).replace('{n}', d.election || '');
    const when = Array.isArray(st.when)
      ? `<span class="race-tl-end">${esc(st.when[0])}</span> <span class="race-tl-end">– ${esc(st.when[1])}</span>`
      : `<span class="race-tl-end">${esc(st.when)}</span>`;
    return `
      <li class="race-tl-step ${cls}" style="--i:${i}"${st.now ? ' aria-current="step"' : ''}>
        <span class="race-tl-rail" aria-hidden="true"><i class="race-tl-dot"></i><i class="race-tl-line"></i></span>
        <span class="race-tl-body">
          <span class="race-tl-k">${esc(label)}</span>
          <span class="race-tl-v">${when}</span>
          ${chip ? `<span class="race-tl-chip">${esc(chip)}</span>` : ''}
        </span>
      </li>`;
  }).join('');
  return `
    <ol class="race-tl" aria-label="${esc(t('apply.tl.label'))}">${items}</ol>
    <p class="race-tl-tz">${esc(t('apply.tl.tz'))}</p>`;
}

// Earlier elections' final results, folded away under the live race. Frozen server-side
// as they were published, so the June tallies and receipts stay public for good.
function pastView(d) {
  return (d.past || []).filter(p => p.results?.length).map(p => {
    const held = Date.parse(p.held || '');
    const when = Number.isFinite(held)
      ? new Intl.DateTimeFormat(getCurrentLang(), { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(held)
      : '';
    const cards = p.results.map((res, i) => `
      <div class="race-card is-past" data-tier="${esc(res.bracket)}" style="--i:${i}">
        <div class="race-card-glow" aria-hidden="true"></div>
        <div class="race-card-top">
          <span class="apply-tier" data-tier="${esc(res.bracket)}">${esc(t(TIER_KEY[res.bracket] || ''))}</span>
          <span class="race-range">${esc(t(RANGE_KEY[res.bracket] || ''))}</span>
        </div>
        <div class="race-seatbar"><span class="race-seat-chip">${esc(seatsLabel(res.seats))}</span></div>
        ${resultBlock(res)}
      </div>`).join('');
    return `
      <details class="race-past">
        <summary>${esc(t('apply.race.past').replace('{date}', when))}</summary>
        <div class="race-grid">${cards}</div>
      </details>`;
  }).join('');
}

function boardView(d) {
  const pill = phasePill(d);
  // Election 2 on has one open race: it gets the full width and its seats drawn.
  const single = (d.races || []).length === 1;
  const cards = (d.races || []).map((r, i) => raceCard(r, i, d.results, single)).join('');
  return `
    <div class="race-wrap" data-reveal>
      <div class="apply-aurora" aria-hidden="true"></div>
      <div class="race-head">
        <div class="race-head-text">
          <span class="apply-pill">${esc(t('apply.race.eyebrow'))}</span>
          <h3 class="race-h">${esc(t('apply.race.h'))}</h3>
        </div>
        <span class="race-status ${pill.cls}">
          <i class="race-status-dot" aria-hidden="true"></i>${esc(pill.label)}
        </span>
      </div>
      ${timelineView(d)}
      <div class="race-grid${single ? ' is-single' : ''}">${cards}</div>
      <p class="race-foot">${esc(footNote(d))}</p>
      ${pastView(d)}
    </div>`;
}

function errorView() {
  return `
    <div class="race-wrap race-error" data-reveal>
      <p>${esc(t('apply.race.err'))}</p>
      <button class="apply-btn-ghost" type="button" id="race-retry">${esc(t('apply.retry'))}</button>
    </div>`;
}

// Count-up the candidate tallies (respects reduced-motion / zero).
function animateCounts(el) {
  if (mo) { el.querySelectorAll('.race-count[data-to]').forEach((node, i) => mo.rollTo(node, String(Number(node.dataset.to) || 0), `race:${i}`)); return; }
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  el.querySelectorAll('.race-count[data-to]').forEach(node => {
    const to = Number(node.dataset.to) || 0;
    if (reduce || to <= 0) { node.textContent = String(to); return; }
    const dur = 1000, start = performance.now();
    const step = (now) => {
      const p = Math.min(1, (now - start) / dur);
      const eased = 1 - Math.pow(1 - p, 3);
      node.textContent = String(Math.round(to * eased));
      if (p < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
}

function render() {
  const el = root();
  if (!el || lastData === null) return; // still loading — keep the spinner
  el.setAttribute('aria-busy', 'false');
  el.innerHTML = lastData.error ? errorView() : boardView(lastData);
  el.querySelector('#race-retry')?.addEventListener('click', () => loadElection(true));
  if (!lastData.error) animateCounts(el);
}

export async function loadElection(force = false) {
  const el = root();
  if (!el) return;
  if (force) { el.setAttribute('aria-busy', 'true'); el.innerHTML = skBoard(); }
  try {
    const res = await fetch('/api/election', { headers: { Accept: 'application/json' } });
    const data = await res.json();
    lastData = res.ok ? data : { error: true };
  } catch {
    lastData = { error: true };
  }
  render();
}

// Re-render with cached state after a language switch.
export function rerenderElection() {
  if (lastData !== null) render();
}
