import { t, getCurrentLang } from './i18n.js';
import { skBallot } from './skeletons.js';
import { QUESTION_IDS, propositionIds } from './vote.js';

// The OFFICIAL ballot — distinct from the advisory matcher in vote.js, which casts
// nothing. Each vote gets a private receipt. From election 2, votes can be changed until
// voting closes (the server sends `changeable`); June's were final once cast.
//
// Unopposed races (candidates ≤ seats) use a CONFIRMATION ballot: "Seat the
// candidate(s)" vs "Reopen nominations". If reopening wins but nobody new runs
// during the reopened window, the candidates are seated by rule — a seat can be
// contested, never voted into a vacancy.
//
// The section stays invisible until voting opens (the election board carries the
// phase messaging); after voting closes it shrinks to a receipts card.

const root = () => document.getElementById('ballot-app');

// Advice-first gate: the ballot stays locked until the voter has run the voting-advice
// matcher and reviewed their named matches (vote.js sets this localStorage flag during
// the voting phase). Client-side only — the server stores nothing about the advice, so
// this keeps the matcher's "never logged" privacy guarantee while still funnelling every
// voter through the candidates before they pick names. No skip: completing the advice is
// the only path to the ballot.
// The motion layer, bound late: if it never loads, voting works exactly as before.
let mo = null;
import('./motion.js').then(m => { mo = m; }, () => {});

const ADVICE_SEEN = 'hcc-advice-seen';
function adviceSeen() { try { return localStorage.getItem(ADVICE_SEEN) === '1'; } catch { return false; } }

let data = null;     // /api/ballot payload | { error, status } | null while loading
let sel = {};        // bracket -> selected value ('seat' | 'reopen' | candidate id), or an
                     // array of candidate ids in a race with more than one vote
let armed = null;    // bracket whose cast button awaits the final confirming tap
let armTimer = 0;    // pending auto-disarm — an armed button relaxes after 5s untouched
let busy = null;     // bracket with a POST in flight
let raceMsg = {};    // bracket -> { kind, text } inline feedback
let justCast = {};   // bracket -> true after a cast made this visit (gets the reveal)
let openCid = {};    // bracket -> id of the candidate whose details are open (one at a time)
const profiles = {}; // candidate id -> full profile from /api/vote?candidate=, or { error }

const TIER_KEY = { open: 'apply.tier.open', single: 'apply.tier.member', mid: 'apply.tier.patron', whale: 'apply.tier.icon' };

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// The English version of a text its candidate wrote in another language, shown under the
// original. Nothing when there isn't one.
function englishLine(en) {
  return en
    ? `<span class="cand-en"><span class="cand-en-label">${esc(t('vote.english'))}</span><span lang="en">${esc(en)}</span></span>`
    : '';
}

// Avatar markup with a graceful fallback. Highrise icon URLs are versioned and start
// 404ing the moment a member restyles their look, so a stored URL can be live one day
// and dead the next. `data-initial` carries the letter the error handler below falls
// back to, so a broken image becomes the candidate's initial — never an empty square.
function avatarFace(name, avatar) {
  const initial = esc((name || '?').trim().charAt(0).toUpperCase() || '?');
  return avatar
    ? `<span class="ballot-opt-avatar" data-initial="${initial}" aria-hidden="true"><img src="${esc(avatar)}" alt="" loading="lazy" /></span>`
    : `<span class="ballot-opt-avatar is-initial" aria-hidden="true">${initial}</span>`;
}

// `error` doesn't bubble, so catch it in the capture phase. The server refreshes
// candidate avatars hourly; this covers the window between a restyle and that refresh.
document.addEventListener('error', e => {
  const img = e.target;
  if (!(img instanceof HTMLImageElement)) return;
  const span = img.closest('.ballot-opt-avatar[data-initial]');
  if (!span) return;
  span.classList.add('is-initial');
  span.textContent = span.dataset.initial || '?';
}, true);

function seatsLabel(n) {
  return `${n} ${n === 1 ? t('apply.race.seat') : t('apply.race.seats')}`;
}

function joinNames(cands) {
  return cands.map(c => c.name || t('vote.anon')).join(' + ');
}

// --- selection ---

// A race with more than one vote takes all its picks in one go: tick the candidates,
// then one cast button sends them together. A confirmation race is always one choice.
function isMulti(r) {
  return r.mode !== 'confirmation' && (r.maxPicks ?? r.seats) > 1;
}

function picked(bracket) {
  const s = sel[bracket];
  return Array.isArray(s) ? s : s ? [s] : [];
}

function raceById(bracket) {
  return data?.races?.find(r => r.bracket === bracket) || null;
}

// From election 2 a voter can change their picks until voting closes (the server says so
// with `changeable`). The ballot then shows every candidate with the saved votes ticked,
// and saving sends the whole set. June's votes were final once cast.
function changeable(r) {
  return !!data?.changeable && !r.concluded && !!r.mode;
}

// How many boxes can be ticked: the whole ballot when votes can change, else what's left.
function limit(r) {
  return changeable(r) ? (r.maxPicks ?? r.seats) : (r.picksRemaining || 0);
}

function saved(r) {
  return (r.picks || []).map(p => p.choice);
}

function unchanged(r) {
  const now = picked(r.bracket), was = saved(r);
  return now.length === was.length && now.every(c => was.includes(c));
}

// Start the ticks from the saved votes the first time a changeable race is drawn.
function seedSelection(r) {
  if (!changeable(r) || sel[r.bracket] !== undefined) return;
  sel[r.bracket] = isMulti(r) ? saved(r) : (saved(r)[0] || '');
}

// --- option rows ---

// One candidate: the box on the left ticks them; the rest of the row opens their details
// (where they stand on each statement and their answers) right under it. Ticking someone
// opens theirs too, so a voter sees who they're picking. One open at a time.
function candidateOption(r, c) {
  const multi = isMulti(r);
  const checked = picked(r.bracket).includes(c.id);
  // Out of votes: the rest can't be ticked until one is unticked.
  const blocked = multi && !checked && picked(r.bracket).length >= limit(r);
  const open = openCid[r.bracket] === c.id;
  const name = c.name || t('vote.anon');
  // Highrise profile picture when available; initial fallback keeps the row shape.
  const face = avatarFace(c.name, c.avatar);
  const detailId = `ballot-detail-${esc(c.id)}`;
  return `
    <div class="ballot-opt ballot-cand ${multi ? 'is-multi' : ''} ${checked ? 'is-checked' : ''} ${blocked ? 'is-blocked' : ''} ${open ? 'is-open' : ''}" data-cid="${esc(c.id)}">
      <div class="ballot-cand-row">
        <label class="ballot-cand-pick">
          <input type="${multi ? 'checkbox' : 'radio'}" name="ballot-${esc(r.bracket)}" value="${esc(c.id)}" ${checked ? 'checked' : ''} ${blocked ? 'disabled' : ''}
            aria-label="${esc(t('ballot.detail.pick').replace('{name}', name))}" />
          <span class="ballot-opt-dot" aria-hidden="true"></span>
        </label>
        <button type="button" class="ballot-cand-main" aria-expanded="${open}" aria-controls="${detailId}">
          ${face}
          <span class="ballot-opt-body">
            <span class="ballot-opt-name">${esc(name)}</span>
            ${c.pitch ? `<span class="ballot-opt-pitch"><span dir="auto">${esc(c.pitch)}</span>${englishLine(c.pitchEn)}</span>` : ''}
          </span>
          <span class="ballot-cand-more"><span class="ballot-cand-more-l">${esc(t(open ? 'ballot.detail.less' : 'ballot.detail.more'))}</span><i aria-hidden="true"></i></span>
        </button>
      </div>
      <div class="ballot-cand-detail" id="${detailId}" ${open ? '' : 'hidden'}>${open ? detailInner(r, c) : ''}</div>
    </div>`;
}

// --- candidate details ---

const STANCE_TONE = { 1: 'no', 2: 'no', 3: 'mid', 4: 'yes', 5: 'yes' };

function profileBody(p) {
  const en = p.english || {};
  const positions = p.positions || {};
  const order = [...new Set([...propositionIds(), ...Object.keys(positions)])].filter(id => positions[id]?.stance);
  const pos = order.map(id => {
    const s = positions[id];
    return `
      <li class="ballot-pos">
        <span class="ballot-pos-q">${esc(t('prop.' + id))}</span>
        <span class="ballot-pos-a" data-tone="${STANCE_TONE[s.stance] || 'mid'}">${esc(t('app.scale.' + s.stance))}</span>
        ${s.rationale ? `<span class="ballot-pos-why"><span dir="auto">${esc(s.rationale)}</span>${englishLine(en.rationales?.[id])}</span>` : ''}
      </li>`;
  }).join('');
  const answers = p.answers || {};
  const ans = QUESTION_IDS.filter(id => (answers[id] || '').trim()).map(id => `
    <div class="vote-ans">
      <div class="vote-ans-q">${esc(t('app.q.' + id + '.q'))}</div>
      <div class="vote-ans-a"><span dir="auto">${esc(answers[id])}</span>${englishLine(en.answers?.[id])}</div>
    </div>`).join('');
  return `
    ${pos ? `<div class="appf-divider"><span>${esc(t('vote.profile.positions'))}</span></div><ul class="ballot-pos-list">${pos}</ul>` : ''}
    ${ans ? `<div class="appf-divider"><span>${esc(t('vote.profile.answers'))}</span></div><div class="vote-answers">${ans}</div>` : ''}`;
}

// The button at the foot of a candidate's details: tick or untick them from there.
function detailFoot(r, c) {
  const name = c.name || t('vote.anon');
  const on = picked(r.bracket).includes(c.id);
  const full = isMulti(r) && !on && picked(r.bracket).length >= limit(r);
  const label = t(on ? 'ballot.detail.unpick' : 'ballot.detail.pick').replace('{name}', name);
  return `
    <button type="button" class="${on ? 'apply-btn-ghost' : 'appf-btn-primary'} ballot-cand-toggle" data-detail-pick="${esc(c.id)}" ${full || busy === r.bracket ? 'disabled' : ''}>${esc(label)}</button>
    ${full ? `<span class="ballot-cand-full">${esc(t('ballot.detail.full').replace('{max}', limit(r)))}</span>` : ''}`;
}

function detailInner(r, c) {
  const prof = profiles[c.id];
  const body = !prof ? `<p class="ballot-cand-note" role="status">${esc(t('ballot.detail.loading'))}</p>`
    : prof.error ? `<p class="ballot-cand-note">${esc(t('vote.profile.err'))}</p>`
    : profileBody(prof);
  return `<div class="ballot-cand-detail-in">${body}<div class="ballot-cand-foot">${detailFoot(r, c)}</div></div>`;
}

function raceEl(bracket) {
  return root()?.querySelector(`.ballot-race[data-tier="${CSS.escape(bracket)}"]`) || null;
}

// Fetch a candidate's full profile once (the same per-candidate endpoint the advice tool's
// profiles use; the server records nothing about which one was opened).
async function ensureProfile(bracket, cid) {
  if (profiles[cid] && !profiles[cid].error) return;
  delete profiles[cid];
  let prof = null;
  try {
    const res = await fetch(`/api/vote?candidate=${encodeURIComponent(cid)}`, { headers: { Accept: 'application/json' } });
    if (res.ok) prof = (await res.json()).candidate || null;
  } catch { /* network: shown as an error with a way to retry (close and reopen) */ }
  profiles[cid] = prof || { error: true };
  if (openCid[bracket] !== cid) return;
  const r = raceById(bracket);
  const c = r?.candidates.find(x => x.id === cid);
  const detail = raceEl(bracket)?.querySelector(`.ballot-cand[data-cid="${CSS.escape(cid)}"] .ballot-cand-detail`);
  if (r && c && detail) detail.innerHTML = detailInner(r, c);
}

// Open one candidate's details (closing any other in the race), or close them all.
function setOpen(bracket, cid) {
  openCid[bracket] = cid || null;
  const r = raceById(bracket);
  const card = raceEl(bracket);
  if (!r || !card) return;
  let opened = null;
  card.querySelectorAll('.ballot-cand').forEach(el => {
    const on = el.dataset.cid === openCid[bracket];
    const was = el.classList.contains('is-open');
    el.classList.toggle('is-open', on);
    el.querySelector('.ballot-cand-main')?.setAttribute('aria-expanded', String(on));
    const more = el.querySelector('.ballot-cand-more-l');
    if (more) more.textContent = t(on ? 'ballot.detail.less' : 'ballot.detail.more');
    const detail = el.querySelector('.ballot-cand-detail');
    if (on && !was) {
      detail.innerHTML = detailInner(r, r.candidates.find(x => x.id === el.dataset.cid));
      detail.hidden = false;
      opened = el;
    } else if (!on && was) {
      detail.hidden = true;
      detail.innerHTML = '';
    }
  });
  if (!opened) return;
  ensureProfile(bracket, cid);
  // Bring the opened row to the top of the view if it isn't comfortably in sight.
  requestAnimationFrame(() => {
    const top = opened.getBoundingClientRect().top;
    if (top < 80 || top > window.innerHeight * 0.6) {
      const smooth = !matchMedia('(prefers-reduced-motion: reduce)').matches;
      opened.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'start' });
    }
  });
}

// Confirmation race: seat-the-slate vs reopen-nominations, with the rule spelled out
// so a "reopen" vote is an informed one (it can force a contest, never a vacancy).
function confirmationOptions(r) {
  const names = joinNames(r.candidates);
  const seatChecked = sel[r.bracket] === 'seat';
  const reopenChecked = sel[r.bracket] === 'reopen';
  const explain = (r.candidates.length > 1 ? t('ballot.unopposed.many') : t('ballot.unopposed'))
    .replace('{name}', names).replace('{names}', names);
  // Single unopposed candidate → show their face on the seat option (recognition).
  const c = r.candidates.length === 1 ? r.candidates[0] : null;
  const face = c ? avatarFace(c.name, c.avatar) : '';
  return `
    <p class="ballot-explain">${esc(explain)}</p>
    <label class="ballot-opt ballot-opt-seat ${seatChecked ? 'is-checked' : ''}">
      <input type="radio" name="ballot-${esc(r.bracket)}" value="seat" ${seatChecked ? 'checked' : ''} />
      <span class="ballot-opt-dot" aria-hidden="true"></span>
      ${face}
      <span class="ballot-opt-body">
        <span class="ballot-opt-name">${esc(t('ballot.opt.seat').replace('{name}', names))}</span>
        <span class="ballot-opt-pitch">${esc(t('ballot.opt.seat.p'))}</span>
      </span>
    </label>
    <label class="ballot-opt ballot-opt-reopen ${reopenChecked ? 'is-checked' : ''}">
      <input type="radio" name="ballot-${esc(r.bracket)}" value="reopen" ${reopenChecked ? 'checked' : ''} />
      <span class="ballot-opt-dot" aria-hidden="true"></span>
      <span class="ballot-opt-body">
        <span class="ballot-opt-name">${esc(t('ballot.opt.reopen'))}</span>
        <span class="ballot-opt-pitch">${esc(t('ballot.opt.reopen.p'))}</span>
      </span>
    </label>`;
}

// --- race states ---

// The voter's locked-in picks for a race (each final, each with its own receipt).
function castPicksBlock(r, fresh) {
  const label = p => p.choice === 'seat' ? t('ballot.choice.seat')
    : p.choice === 'reopen' ? t('ballot.choice.reopen')
    : (r.candidates.find(c => c.id === p.choice)?.name || t('vote.anon'));
  const rows = r.picks.map(p => `
    <div class="ballot-voted-pick">
      <span class="ballot-voted-chip"><i aria-hidden="true">✓</i>${esc(t('ballot.youchose'))} <strong>${esc(label(p))}</strong></span>
      <span class="ballot-receipt-pair"><span class="ballot-receipt-l">${esc(t('ballot.receipt'))}</span><code class="ballot-receipt">${esc(p.receipt)}</code></span>
    </div>`).join('');
  return `<div class="ballot-voted ${fresh ? 'is-fresh' : ''}">${rows}</div>`;
}

// The cast button's words. In a race with several votes it counts the ticked candidates:
// "Cast 3 votes"; once saved, "Save my 3 votes" after a change. Where votes are final,
// the first tap arms it: "Tap again to confirm 3 votes".
function castLabel(r) {
  const n = picked(r.bracket).length;
  if (changeable(r)) {
    const had = saved(r).length;
    if (busy === r.bracket) return t(had ? 'ballot.saving' : 'ballot.casting');
    if (!had) {
      if (!isMulti(r)) return t('ballot.cast');
      return n ? t(n === 1 ? 'ballot.cast.one' : 'ballot.cast.many').replace('{n}', n) : t('ballot.cast.none');
    }
    if (unchanged(r)) return t('ballot.saved');
    if (!n) return t('ballot.remove');
    return t(n === 1 ? 'ballot.save.one' : 'ballot.save.many').replace('{n}', n);
  }
  if (busy === r.bracket) return t('ballot.casting');
  const armedNow = armed === r.bracket;
  if (!isMulti(r)) return armedNow ? t('ballot.confirm') : t('ballot.cast');
  if (!n) return t('ballot.cast.none');
  const key = armedNow ? (n === 1 ? 'ballot.confirm.one' : 'ballot.confirm.many') : (n === 1 ? 'ballot.cast.one' : 'ballot.cast.many');
  return t(key).replace('{n}', n);
}

function castControls(r) {
  return `<div class="ballot-cast-wrap" data-cast-wrap="${esc(r.bracket)}">${castControlsInner(r)}</div>`;
}

function castControlsInner(r) {
  const isArmed = armed === r.bracket;
  const isBusy = busy === r.bracket;
  const n = picked(r.bracket).length;
  // Changeable: the button works whenever the ticks differ from what's saved (unticking
  // everything removes the votes). Final: it works once something is ticked.
  const canCast = changeable(r) ? !unchanged(r) && (n > 0 || saved(r).length > 0) : n > 0;
  const label = castLabel(r);
  const msg = raceMsg[r.bracket];
  const count = isMulti(r)
    ? `<span class="ballot-chosen">${esc(t('ballot.chosen').replace('{n}', n).replace('{max}', limit(r)))}</span>` : '';
  return `
    ${count}
    <div class="ballot-cast-row">
      <button class="appf-btn-primary ballot-cast ${isArmed ? 'is-armed' : ''}${isBusy ? ' morph-btn is-busy' : ''}" type="button"
        data-cast="${esc(r.bracket)}" ${canCast && !isBusy ? '' : 'disabled'}${isBusy ? ' aria-busy="true"' : ''}>${esc(label)}${isBusy ? '<span class="morph-spin" aria-hidden="true"></span>' : ''}</button>
      <span class="ballot-final-chip"><i aria-hidden="true"></i>${esc(t(changeable(r) ? 'ballot.changeable' : 'ballot.final'))}</span>
    </div>
    ${msg ? `<div class="ballot-msg is-${esc(msg.kind)}" role="alert">${esc(msg.text)}</div>` : ''}`;
}

// `settled`: redrawn after a save, so the card skips its entrance motion.
function raceCard(r, i, settled = false) {
  const picks = r.picks || [];
  const remaining = r.picksRemaining || 0;
  // More than one vote in this race: the ballot comes back after each one, until the
  // voter has used them all.
  const multi = (r.maxPicks ?? r.seats) > 1;
  const fresh = !!justCast[r.bracket];

  let body;
  if (!picks.length && r.concluded) {
    body = `<p class="ballot-note">${esc(t('ballot.concluded'))}</p>`;
  } else if (!picks.length && !r.mode) {
    body = `<p class="ballot-note">${esc(t('ballot.noCands'))}</p>`;
  } else if (changeable(r)) {
    // Every candidate, with the saved votes ticked; saving sends the whole set.
    seedSelection(r);
    const parts = [];
    if (picks.length) {
      parts.push(castPicksBlock(r, fresh));
      parts.push(`<p class="ballot-receipt-keep">${esc(t('ballot.receipt.change'))}</p>`);
    }
    if (multi) parts.push(`<p class="ballot-explain">${esc(t('ballot.multi.intro').replace(/\{seats\}/g, r.seats).replace('{n}', limit(r)))}</p>`);
    else if (r.mode !== 'confirmation') parts.push(`<p class="ballot-explain">${esc(t('ballot.pick'))}</p>`);
    const opts = r.mode === 'confirmation' ? confirmationOptions(r) : r.candidates.map(c => candidateOption(r, c)).join('');
    parts.push(`<div class="ballot-opts" role="${isMulti(r) ? 'group' : 'radiogroup'}" aria-label="${esc(t(TIER_KEY[r.bracket]))}">${opts}</div>`);
    parts.push(castControls(r));
    body = parts.join('');
  } else {
    const parts = [];
    // Already-cast picks, locked in with their receipts.
    if (picks.length) parts.push(castPicksBlock(r, fresh));

    if (remaining > 0 && !r.concluded) {
      // Prompt: in a multi-seat race, say how many votes remain.
      if (multi) {
        const key = picks.length ? 'ballot.addmore' : 'ballot.multi.intro';
        parts.push(`<p class="ballot-explain">${esc(t(key).replace(/\{seats\}/g, r.seats).replace('{n}', remaining))}</p>`);
      } else if (r.mode !== 'confirmation') {
        parts.push(`<p class="ballot-explain">${esc(t('ballot.pick'))}</p>`);
      }
      // Options for the next picks — candidates already voted for are dropped from the list.
      const voted = new Set(picks.map(p => p.choice));
      const opts = r.mode === 'confirmation'
        ? confirmationOptions(r)
        : r.candidates.filter(c => !voted.has(c.id)).map(c => candidateOption(r, c)).join('');
      parts.push(`<div class="ballot-opts" role="${isMulti(r) ? 'group' : 'radiogroup'}" aria-label="${esc(t(TIER_KEY[r.bracket]))}">${opts}</div>`);
      parts.push(castControls(r));
    } else {
      // All picks used — this race is done for the voter.
      parts.push(`<p class="ballot-allin"><i aria-hidden="true">✓</i> ${esc(multi ? t('ballot.allcast') : t('ballot.voted'))}</p>`);
      parts.push(`<p class="ballot-receipt-keep">${esc(t('ballot.receipt.keep'))}</p>`);
    }
    body = parts.join('');
  }

  return `
    <div class="ballot-race${settled ? ' is-settled' : ''}" data-tier="${esc(r.bracket)}" style="--i:${i}">
      <div class="ballot-race-top">
        <span class="apply-tier" data-tier="${esc(r.bracket)}">${esc(t(TIER_KEY[r.bracket]))}</span>
        <span class="race-seat-chip">${esc(seatsLabel(r.seats))}</span>
        ${r.mode === 'confirmation' && !picks.length && !r.concluded ? `<span class="ballot-conf-chip">${esc(t('ballot.confchip'))}</span>` : ''}
      </div>
      ${body}
    </div>`;
}

// After voting closes: a compact receipts card (only if this voter cast anything).
// One row per pick — a Member voter who used both votes sees both receipts.
function receiptRows(d) {
  return d.races.flatMap(r => (r.picks || []).map(p => `
    <div class="ballot-receipt-row">
      <span class="apply-tier" data-tier="${esc(r.bracket)}">${esc(t(TIER_KEY[r.bracket]))}</span>
      <code class="ballot-receipt">${esc(p.receipt)}</code>
    </div>`)).join('');
}

function receiptsView(d) {
  const rows = receiptRows(d);
  if (!rows) return '';
  return `
    <div class="ballot-wrap is-closed" data-reveal>
      <div class="apply-aurora" aria-hidden="true"></div>
      <span class="apply-pill">${esc(t('ballot.eyebrow'))}</span>
      <h3 class="ballot-h">${esc(t('ballot.voted'))}</h3>
      <p class="ballot-intro">${esc(t('ballot.thanks'))}</p>
      <div class="ballot-receipts">${rows}</div>
      <p class="ballot-receipt-keep">${esc(t('ballot.verifynote'))}</p>
    </div>`;
}

// Voting paused before it reopens (applications reopened in election 2): someone who has
// already voted sees that their vote is safe and when they can use the rest.
function pausedView(d) {
  const rows = receiptRows(d);
  if (!rows) return '';
  const opens = new Date(d.votingOpens).toLocaleString(getCurrentLang(), { day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit' });
  return `
    <div class="ballot-wrap is-closed" data-reveal>
      <div class="apply-aurora" aria-hidden="true"></div>
      <span class="apply-pill">${esc(t('ballot.eyebrow'))}</span>
      <h3 class="ballot-h">${esc(t('ballot.paused.h'))}</h3>
      <p class="ballot-intro">${esc(t('ballot.paused.p').replace('{date}', opens))}</p>
      <div class="ballot-receipts">${rows}</div>
    </div>`;
}

function ballotView(d) {
  const cards = d.races.map(raceCard).join('');
  return `
    <div class="ballot-wrap" data-reveal>
      <div class="apply-aurora" aria-hidden="true"></div>
      <div class="ballot-head">
        <span class="apply-pill">${esc(t('ballot.eyebrow'))}</span>
        <h3 class="ballot-h">${esc(t('ballot.h'))}</h3>
        <p class="ballot-intro">${esc(t('ballot.intro'))}</p>
        <span class="vote-private"><i aria-hidden="true"></i>${esc(t('ballot.private'))}</span>
      </div>
      <div class="ballot-races">${cards}</div>
    </div>`;
}

function errorView() {
  return `
    <div class="ballot-wrap ballot-error" data-reveal>
      <p>${esc(t('ballot.loaderr'))}</p>
      <button class="apply-btn-ghost" type="button" id="ballot-retry">${esc(t('apply.retry'))}</button>
    </div>`;
}

// Advice-first lock: shown in place of the ballot until the voter has reviewed their
// matches in the advice tool above. No bypass — reviewing the candidates is the only
// way through, so everyone picks names they've actually seen lined up against their own
// positions.
function lockedView() {
  return `
    <div class="ballot-wrap ballot-gate ballot-locked" data-reveal>
      <div class="apply-aurora" aria-hidden="true"></div>
      <div class="ballot-gate-ico" aria-hidden="true">🔒</div>
      <span class="apply-pill">${esc(t('ballot.eyebrow'))}</span>
      <h3 class="ballot-h">${esc(t('ballot.locked.h'))}</h3>
      <p class="ballot-intro">${esc(t('ballot.locked.p'))}</p>
    </div>`;
}

// Voter holds now but isn't in the frozen electorate — assets were bought after the
// official snapshot. A clear gate beats a confusing 403 at cast time.
function snapshotGate(snap) {
  const date = snap.capturedAt ? new Date(snap.capturedAt).toLocaleDateString() : '—';
  return `
    <div class="ballot-wrap ballot-gate" data-reveal>
      <div class="apply-aurora" aria-hidden="true"></div>
      <div class="ballot-gate-ico" aria-hidden="true">🗳️</div>
      <span class="apply-pill">${esc(t('ballot.eyebrow'))}</span>
      <h3 class="ballot-h">${esc(t('ballot.gate.snapshot.h'))}</h3>
      <p class="ballot-intro">${esc(t('ballot.gate.snapshot.p').replace('{date}', date))}</p>
    </div>`;
}

// In the snapshot, but the wallet's history shows a gap in the 3 months before it:
// the holding rule isn't met, so no ballot.
function holdingGate() {
  return `
    <div class="ballot-wrap ballot-gate" data-reveal>
      <div class="apply-aurora" aria-hidden="true"></div>
      <div class="ballot-gate-ico" aria-hidden="true">⏳</div>
      <span class="apply-pill">${esc(t('ballot.eyebrow'))}</span>
      <h3 class="ballot-h">${esc(t('ballot.gate.hold.h'))}</h3>
      <p class="ballot-intro">${esc(t('ballot.gate.hold.p'))}</p>
    </div>`;
}

async function castVote(bracket) {
  clearTimeout(armTimer);
  const r = raceById(bracket);
  const choices = picked(bracket);
  const replace = !!r && changeable(r);
  // Unticking everything is a valid save only where votes can change (it removes them).
  if (!r || (!choices.length && !(replace && saved(r).length))) return;
  busy = bracket;
  raceMsg = { ...raceMsg, [bracket]: null };
  refreshRace(bracket);
  let res, out = {};
  try {
    res = await fetch('/api/ballot', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(replace ? { bracket, choices, replace: true }
        : isMulti(r) ? { bracket, choices } : { bracket, choice: choices[0] }),
    });
    out = await res.json().catch(() => ({}));
  } catch { /* network — handled below as a generic error */ }
  busy = null;
  armed = null;
  if (res && res.ok) {
    justCast[bracket] = true;
    delete sel[bracket]; // the next draw ticks what the server now holds
    await reloadRace(bracket); // re-fetch so the voted state comes from the server
    // The votes are in: the moment the voter will remember gets the club's colours.
    const chip = root()?.querySelector('.ballot-voted.is-fresh .ballot-voted-chip');
    if (chip) requestAnimationFrame(() => mo?.celebrate(chip));
    return;
  }
  if (res && res.status === 409) {
    // Server distinguishes duplicate-candidate vs all-votes-used — use its message.
    raceMsg[bracket] = { kind: 'error', text: out.error || t('ballot.already') };
    await loadBallot(false); // re-sync (e.g. a second tab cast in the meantime)
    return;
  }
  raceMsg[bracket] = { kind: 'error', text: out.error || t('ballot.err') };
  refreshRace(bracket);
  mo?.shake(root()?.querySelector(`.ballot-race[data-tier="${CSS.escape(bracket)}"] .ballot-msg`));
}

// After a save, fetch the ballot and swap in only that race's card, settled (no entrance
// motion), keeping any open details. Redrawing the whole ballot made it vanish and fade
// back in on every save. Falls back to a full draw if the phase changed meanwhile.
async function reloadRace(bracket) {
  let fresh = null;
  try {
    const res = await fetch('/api/ballot', { headers: { Accept: 'application/json' } });
    if (res.ok) fresh = await res.json();
  } catch { /* fall through to a full reload */ }
  const card = raceEl(bracket);
  const i = fresh?.races?.findIndex(r => r.bracket === bracket) ?? -1;
  if (!fresh || !fresh.votingOpen || !card || i < 0) { await loadBallot(false); return; }
  data = fresh;
  const tmp = document.createElement('div');
  tmp.innerHTML = raceCard(data.races[i], i, true);
  const next = tmp.firstElementChild;
  card.replaceWith(next);
  bind(next);
}

// Ticking or arming changes only a race's own rows and its cast controls, so update those
// in place. Rebuilding the whole ballot on every tap reloaded the avatars, replayed the
// entrance motion and could jump the scroll.
function refreshRace(bracket) {
  const el = root();
  const r = raceById(bracket);
  const card = el?.querySelector(`.ballot-race[data-tier="${CSS.escape(bracket)}"]`);
  if (!r || !card) { render(); return; }
  const chosen = picked(bracket);
  const full = isMulti(r) && chosen.length >= limit(r);
  card.querySelectorAll('.ballot-opts .ballot-opt').forEach(label => {
    const input = label.querySelector('input');
    const on = chosen.includes(input.value);
    const blocked = isMulti(r) && full && !on;
    input.checked = on;
    input.disabled = blocked || busy === bracket; // no changes while the cast is in flight
    label.classList.toggle('is-checked', on);
    label.classList.toggle('is-blocked', blocked);
  });
  // The open candidate's own tick button follows the selection too.
  const openCard = openCid[bracket] && card.querySelector(`.ballot-cand[data-cid="${CSS.escape(openCid[bracket])}"]`);
  const foot = openCard?.querySelector('.ballot-cand-foot');
  const c = foot && r.candidates.find(x => x.id === openCid[bracket]);
  if (c) foot.innerHTML = detailFoot(r, c);
  const wrap = card.querySelector(`[data-cast-wrap="${CSS.escape(bracket)}"]`);
  if (wrap) {
    wrap.innerHTML = castControlsInner(r);
    bindCast(wrap);
  }
}

function bind(el) {
  el.querySelectorAll('.ballot-opts input').forEach(inp => {
    inp.addEventListener('change', () => {
      const bracket = inp.name.replace(/^ballot-/, '');
      const r = raceById(bracket);
      if (r && isMulti(r)) {
        const now = new Set(picked(bracket));
        if (inp.checked) now.add(inp.value); else now.delete(inp.value);
        sel[bracket] = [...now].slice(0, limit(r));
      } else {
        sel[bracket] = inp.checked ? inp.value : '';
      }
      if (armed === bracket) { armed = null; clearTimeout(armTimer); } // changing the picks disarms the final tap
      raceMsg[bracket] = null;
      refreshRace(bracket);
      // Ticking a candidate opens their details, so the voter sees who they're picking.
      if (inp.checked && inp.closest('.ballot-cand') && openCid[bracket] !== inp.value) setOpen(bracket, inp.value);
    });
  });
  // Rows open and close details; the tick button inside the details ticks or unticks.
  el.querySelectorAll('.ballot-opts').forEach(box => {
    box.addEventListener('click', e => {
      const bracket = box.closest('.ballot-race')?.dataset.tier;
      const cand = e.target.closest('.ballot-cand');
      if (!bracket || !cand) return;
      if (e.target.closest('.ballot-cand-main')) {
        setOpen(bracket, openCid[bracket] === cand.dataset.cid ? null : cand.dataset.cid);
        return;
      }
      if (e.target.closest('[data-detail-pick]')) {
        const input = cand.querySelector('.ballot-cand-pick input');
        if (!input || input.disabled || busy) return;
        input.checked = !input.checked;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });
  });
  bindCast(el);
  el.querySelector('#ballot-retry')?.addEventListener('click', () => loadBallot(true));
}

function bindCast(scope) {
  // Where votes can change, one tap saves: nothing is final until voting closes.
  // Final votes get a two-tap cast: first tap arms the button, second confirms.
  // An armed button auto-disarms after 5s so it can't linger primed while the
  // voter is away — confirming has to be one deliberate, continuous gesture.
  scope.querySelectorAll('[data-cast]').forEach(btn => {
    btn.addEventListener('click', () => {
      const bracket = btn.dataset.cast;
      const r = raceById(bracket);
      if (!r || busy) return;
      if (changeable(r)) {
        if (!unchanged(r)) castVote(bracket);
        return;
      }
      if (!picked(bracket).length) return;
      clearTimeout(armTimer);
      if (armed !== bracket) {
        armed = bracket;
        armTimer = setTimeout(() => { if (armed === bracket) { armed = null; refreshRace(bracket); } }, 5000);
        refreshRace(bracket);
        return;
      }
      castVote(bracket);
    });
  });
}

function render() {
  const el = root();
  if (!el || data === null) return;
  el.setAttribute('aria-busy', 'false');

  // Signed out / not eligible → stay invisible; the matcher's gate carries the message.
  if (data.error) {
    el.innerHTML = (data.status === 401 || data.status === 403) ? '' : errorView();
    el.querySelector('#ballot-retry')?.addEventListener('click', () => loadBallot(true));
    return;
  }
  if (data.votingOpen) {
    const snap = data.snapshot || {};
    if (snap.active && !snap.ready) {
      // Snapshot flag set but capture hasn't landed — voting is fail-closed; show retry.
      el.innerHTML = errorView();
      el.querySelector('#ballot-retry')?.addEventListener('click', () => loadBallot(true));
      return;
    }
    if (snap.active && !snap.in) {
      el.innerHTML = snapshotGate(snap);
      return;
    }
    if (data.holding && !data.holding.ok) {
      el.innerHTML = holdingGate();
      return;
    }
    // Advice-first: no ballot until they've reviewed their matches above.
    if (!adviceSeen()) {
      el.innerHTML = lockedView();
      return;
    }
    el.innerHTML = ballotView(data);
    bind(el);
    return;
  }
  // Voting closed: receipts if they voted (results live on the public board), else nothing.
  // Not open yet but they hold a vote already → voting is paused.
  const paused = !data.resultsOpen && Date.parse(data.votingOpens || '') > Date.now();
  el.innerHTML = data.resultsOpen ? receiptsView(data) : paused ? pausedView(data) : '';
}

export async function loadBallot(showSpinner = true) {
  const el = root();
  if (!el) return;
  if (showSpinner) {
    el.setAttribute('aria-busy', 'true');
    el.innerHTML = skBallot();
  }
  try {
    const res = await fetch('/api/ballot', { headers: { Accept: 'application/json' } });
    data = res.ok ? await res.json() : { error: true, status: res.status };
  } catch {
    data = { error: true, status: 0 };
  }
  render();
}

// Re-render with cached state after a language switch.
export function rerenderBallot() {
  if (data !== null) render();
}

// The advice tool fires this once the voter has reviewed their matches — swap the lock
// out for the live ballot and bring it into view so the unlock is obvious.
window.addEventListener('hcc:advice-seen', () => {
  if (data === null || !data.votingOpen) return;
  render();
  if (adviceSeen()) root()?.scrollIntoView({ behavior: 'smooth', block: 'start' });
});
