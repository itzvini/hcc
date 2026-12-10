import { t, getCurrentLang, hasTranslation } from './i18n.js';
import { skForm } from './skeletons.js';

// Candidate self-nomination form. Mounted by apply.js when a signed-in holder is
// eligible to run. Server re-checks eligibility on every save (never trust client).
// Question ids must match APPLICATION_QUESTIONS in server.js.

// The motion layer, bound late: if it never loads, the form works exactly as before.
let mo = null;
import('./motion.js').then(m => { mo = m; }, () => {});

const QUESTIONS = ['track', 'theme', 'gen2', 'value', 'roadmap', 'communication', 'represent', 'seat'];
const CONSENTS  = ['seat', 'publish', 'hold'];
const LIMITS    = { displayName: 40, pitch: 240, answer: 1200 };
const BRACKET_KEY = { open: 'apply.bracket.open', single: 'apply.bracket.single', mid: 'apply.bracket.mid', whale: 'apply.bracket.whale' };

// Set while the application flow owns #apply-app, so a language switch re-renders
// the form (in the new language, keeping entered values) instead of the apply.js
// eligibility card clobbering it.
let active = null;

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function postApplication(payload) {
  const res = await fetch('/api/application', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

function field(id, label, value, { textarea = false, max, ph = '', hint = '' } = {}) {
  const counter = max ? `<span class="appf-count" data-for="${id}">${(value || '').length}/${max}</span>` : '';
  const control = textarea
    ? `<textarea id="appf-${id}" class="appf-input" rows="4" maxlength="${max}" placeholder="${esc(ph)}">${esc(value || '')}</textarea>`
    : `<input id="appf-${id}" class="appf-input" type="text" maxlength="${max}" value="${esc(value || '')}" placeholder="${esc(ph)}" />`;
  return `
    <div class="appf-field" data-field="${id}">
      <label class="appf-label" for="appf-${id}">${esc(label)} ${counter}</label>
      ${control}
      ${hint ? `<p class="appf-hint">${esc(hint)}</p>` : ''}
    </div>`;
}

// Candidate identity preview — the Highrise avatar + ballot name voters will see.
function candidatePreview(data) {
  const avatar = data.avatar
    ? `<img class="app-cand-avatar" src="${esc(data.avatar)}" alt="" loading="lazy" />`
    : '<div class="app-cand-avatar app-cand-fallback" aria-hidden="true">👤</div>';
  return `
    <div class="app-candidate">
      <div class="app-cand-ring">${avatar}</div>
      <div class="app-cand-text">
        <div class="app-cand-label">${esc(t('app.field.name.label'))}</div>
        <div class="app-cand-name">${esc(data.ballotName || '—')}</div>
      </div>
    </div>`;
}

function submittedView(data) {
  const app = data.application || {};
  const canEdit = data.canEdit !== false; // editable until voting begins
  const answers = app.answers || {};
  const rows = QUESTIONS.map(id => `
    <div class="appf-review">
      <div class="appf-review-q">${esc(t(`app.q.${id}.q`))}</div>
      <div class="appf-review-a">${esc(answers[id] || '—')}</div>
    </div>`).join('');
  const positions = app.positions || {};
  const posRows = (data.propositions || []).map(p => {
    const cur = positions[p.id];
    if (!cur) return '';
    return `
      <div class="appf-review">
        <div class="appf-review-q">${esc(t('prop.' + p.id))}</div>
        <div class="appf-review-a"><strong>${esc(t('app.scale.' + cur.stance))}</strong>${cur.rationale ? ` — ${esc(cur.rationale)}` : ''}</div>
      </div>`;
  }).join('');
  return `
    <div class="application" data-reveal>
      <div class="apply-aurora" aria-hidden="true"></div>
      <div class="app-success">
        <div class="app-success-ico" aria-hidden="true">🏛️</div>
        <span class="apply-pill">${esc(t('app.submitted.badge'))}</span>
        <h3>${esc(t('app.submitted.h'))}</h3>
        <p>${esc(canEdit ? t('app.submitted.p') : t('app.locked.note'))}</p>
      </div>
      ${data.justUpdated ? `<div class="appf-msg is-ok" role="status">${esc(t('app.updated'))}</div>` : ''}
      ${candidatePreview(data)}
      <div class="appf-summary">
        <div class="appf-review"><div class="appf-review-q">${esc(t('app.field.pitch.label'))}</div><div class="appf-review-a">${esc(app.pitch || '—')}</div></div>
        ${rows}
        ${posRows}
      </div>
      <div class="appf-actions">
        <button class="apply-btn-ghost" type="button" id="app-back">${esc(t('app.back'))}</button>
        ${canEdit ? `<button class="appf-btn-primary" type="button" id="app-edit">${esc(t('app.edit'))}</button>` : ''}
      </div>
    </div>`;
}

// ---- Reuse an earlier application -------------------------------------------------
// The server sends `previous` when you applied (or started to) in an earlier election:
// your pitch, answers and positions, cut down to what this form still asks. Filling only
// touches EMPTY fields, so it never replaces what you've typed here, and nothing saves
// until you press Save or Submit. `data.reuse` tracks what the fill put where:
//   filled    keys ('pitch', 'q:<id>', 'pos:<id>') still holding the old text untouched
//   reworded  question ids whose wording changed since you answered them
//   restated  proposition ids whose statement changed, so their stance didn't carry
// Editing a field drops it from all three: from then on it's your answer, not the old one.

const REUSE_ICON = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/><path d="M12 8v4l3 2"/></svg>';
const DONE_ICON = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';

// When you wrote it, as "June 2026" in the reader's language (English when the reuse copy
// itself falls back to English, so the sentence stays in one language).
function reuseWhen(prev) {
  if (!prev?.at) return '';
  const d = new Date(prev.at);
  if (Number.isNaN(d.getTime())) return '';
  const lang = hasTranslation('app.reuse.h') ? getCurrentLang() : 'en';
  try { return new Intl.DateTimeFormat(lang, { month: 'long', year: 'numeric' }).format(d); }
  catch { return String(d.getFullYear()); }
}

// The keys the old application can fill, given what the form holds now.
function fillPlan(prev, cur) {
  const plan = [];
  if (prev.pitch && !cur.pitch) plan.push('pitch');
  for (const id of QUESTIONS) if (prev.answers?.[id] && !cur.answers?.[id]) plan.push(`q:${id}`);
  for (const id of Object.keys(prev.positions || {})) if (!cur.positions?.[id]) plan.push(`pos:${id}`);
  return plan;
}

const plural = (n, one, many) => (n === 1 ? t(one) : t(many)).replace('{n}', n);

function reuseCard(data) {
  const prev = data.previous;
  if (!prev || data.application?.status === 'submitted') return '';
  const when = reuseWhen(prev);
  if (!when) return '';
  const r = data.reuse;

  if (r) {
    const notes = [];
    if (r.reworded.length) notes.push(`<li class="is-check">${esc(plural(r.reworded.length, 'app.reuse.done.reworded1', 'app.reuse.done.reworded'))}</li>`);
    if (r.restated.length) notes.push(`<li class="is-check">${esc(plural(r.restated.length, 'app.reuse.done.restated1', 'app.reuse.done.restated'))}</li>`);
    return `
      <section class="app-reuse is-done" id="app-reuse" aria-labelledby="app-reuse-h">
        <div class="app-reuse-ico" aria-hidden="true">${DONE_ICON}</div>
        <div class="app-reuse-body">
          <div class="app-reuse-eyebrow">${esc(t('app.reuse.done.eyebrow'))}</div>
          <h4 class="app-reuse-h" id="app-reuse-h">${esc(t('app.reuse.done.h').replace('{when}', when))}</h4>
          <p class="app-reuse-p" role="status">${esc(plural(r.count, 'app.reuse.done.p1', 'app.reuse.done.p'))}</p>
          ${notes.length ? `<ul class="app-reuse-notes">${notes.join('')}</ul>` : ''}
        </div>
        <button class="apply-btn-ghost app-reuse-undo" type="button" id="app-reuse-undo">${esc(t('app.reuse.undo'))}</button>
      </section>`;
  }

  const plan = fillPlan(prev, data.application || {});
  if (!plan.length) return ''; // every field already has an answer: nothing to offer
  const answers = plan.filter(k => k.startsWith('q:')).length;
  const positions = plan.filter(k => k.startsWith('pos:')).length;
  const parts = [];
  if (plan.includes('pitch')) parts.push(t('app.reuse.part.pitch'));
  if (answers) parts.push(plural(answers, 'app.reuse.part.answer', 'app.reuse.part.answers'));
  if (positions) parts.push(plural(positions, 'app.reuse.part.position', 'app.reuse.part.positions'));
  const lead = prev.status === 'submitted' ? 'app.reuse.p.ran' : 'app.reuse.p.draft';
  return `
    <section class="app-reuse" id="app-reuse" aria-labelledby="app-reuse-h">
      <div class="app-reuse-ico" aria-hidden="true">${REUSE_ICON}</div>
      <div class="app-reuse-body">
        <div class="app-reuse-eyebrow">${esc(t('app.reuse.eyebrow'))}</div>
        <h4 class="app-reuse-h" id="app-reuse-h">${esc(t('app.reuse.h').replace('{when}', when))}</h4>
        <p class="app-reuse-p">${esc(t(lead).replace('{when}', when))}</p>
        <ul class="app-reuse-parts">${parts.map(p => `<li>${esc(p)}</li>`).join('')}</ul>
        <p class="app-reuse-fine">${esc(t('app.reuse.fine'))}</p>
      </div>
      <button class="app-reuse-btn" type="button" id="app-reuse-fill"><span>${esc(t('app.reuse.fill'))}</span></button>
    </section>`;
}

// The element a reuse key lives in: the field wrapper for the pitch and answers, the
// proposition card for a position.
function reuseTarget(root, key) {
  if (key.startsWith('pos:')) return root.querySelector(`.vaa-prop[data-prop="${CSS.escape(key.slice(4))}"]`);
  return root.querySelector(`.appf-field[data-field="${CSS.escape(key === 'pitch' ? 'pitch' : key.slice(2))}"]`);
}

// Mark what the fill brought back, what to read again and what to answer afresh. Rebuilt
// from `data.reuse` on every call, so it also restores the marks after a language switch.
function paintReuseFlags(root, data, { animate = false } = {}) {
  root.querySelectorAll('.app-reuse-tags').forEach(n => n.remove());
  root.querySelectorAll('.is-reused, .is-reworded, .is-restated').forEach(n => n.classList.remove('is-reused', 'is-reworded', 'is-restated'));
  root.querySelectorAll('[data-reuse-described]').forEach(n => { n.removeAttribute('aria-describedby'); n.removeAttribute('data-reuse-described'); });
  const r = data.reuse;
  if (!r) return;
  const reused = t('app.reuse.chip').replace('{when}', reuseWhen(data.previous));
  const rows = [];
  const tag = (key, cls, chips, note) => {
    const host = reuseTarget(root, key);
    if (!host) return;
    host.classList.add(cls);
    const row = document.createElement('div');
    row.className = 'app-reuse-tags';
    row.id = `app-reuse-tag-${key.replace(':', '-')}`;
    row.innerHTML = chips.map(([c, text]) => `<span class="app-reuse-chip ${c}">${esc(text)}</span>`).join('')
      + (note ? `<span class="app-reuse-tagnote">${esc(note)}</span>` : '');
    (host.querySelector('.appf-label, .vaa-statement') || host.firstElementChild).after(row);
    const input = host.querySelector('.appf-input:not(.vaa-rationale)');
    if (input) { input.setAttribute('aria-describedby', row.id); input.setAttribute('data-reuse-described', ''); }
    rows.push(row);
  };
  for (const key of r.filled) {
    const reworded = key.startsWith('q:') && r.reworded.includes(key.slice(2));
    tag(key, reworded ? 'is-reworded' : 'is-reused', [['', reused]],
      reworded ? t('app.reuse.note.reworded') : '');
  }
  for (const id of r.restated) {
    tag(`pos:${id}`, 'is-restated', [['is-check', t('app.reuse.chip.restated')]], t('app.reuse.note.restated'));
  }
  if (animate) mo?.stagger(rows, { step: 28, max: 14, distance: 6 });
}

// Write one value into the form, keeping its character counter in step.
function setFieldValue(root, id, value) {
  const input = root.querySelector(`#appf-${CSS.escape(id)}`);
  if (!input) return;
  input.value = value;
  const counter = root.querySelector(`.appf-count[data-for="${CSS.escape(id)}"]`);
  if (counter) counter.textContent = `${input.value.length}/${input.maxLength}`;
}

function setPosition(root, id, pos) {
  const el = root.querySelector(`.vaa-prop[data-prop="${CSS.escape(id)}"]`);
  if (!el) return;
  el.querySelectorAll('input[type="radio"]').forEach(r => { r.checked = !!pos && Number(r.value) === pos.stance; });
  const rationale = el.querySelector('.vaa-rationale');
  if (rationale) rationale.value = pos?.rationale || '';
}

// VAA positions: a 1-5 scale + optional rationale per proposition, with an
// "AI-draft from my answers" button. Statement text comes from i18n (prop.<id>).
function positionsSection(data) {
  const isUpdate = data.application?.status === 'submitted';
  const open = isUpdate ? data.canEdit !== false : data.applicationsOpen !== false;
  const saved = (data.application && data.application.positions) || {};
  const rows = (data.propositions || []).map(p => {
    const cur = saved[p.id] || {};
    const scale = [1, 2, 3, 4, 5].map(v => `
      <label class="vaa-opt" title="${esc(t('app.scale.' + v))}">
        <input type="radio" name="pos-${esc(p.id)}" value="${v}" ${cur.stance === v ? 'checked' : ''} />
        <span class="vaa-dot"></span>
        <span class="vaa-opt-label">${esc(t('app.scale.' + v))}</span>
      </label>`).join('');
    return `
      <div class="vaa-prop" data-prop="${esc(p.id)}">
        <div class="vaa-statement">${esc(t('prop.' + p.id))}</div>
        <div class="vaa-scale">${scale}</div>
        <input type="text" class="appf-input vaa-rationale" maxlength="200" placeholder="${esc(t('app.rationale.ph'))}" value="${esc(cur.rationale || '')}" />
      </div>`;
  }).join('');
  return `
    <div class="appf-divider"><span>${esc(t('app.positions.title'))}</span></div>
    <p class="appf-hint">${esc(t('app.positions.intro'))}</p>
    <div class="vaa-derive">
      <button class="appf-ai-btn" type="button" id="app-derive" ${open ? '' : 'disabled'} title="${open ? '' : esc(t('app.closed.note'))}">✨ <span class="appf-ai-label">${esc(t('app.derive'))}</span></button>
      <span class="appf-hint">${esc(open ? t('app.derive.hint') : t('app.closed.note'))}</span>
    </div>
    <div class="vaa-props">${rows}</div>`;
}

function formView(data) {
  const app = data.application || {};
  const answers = app.answers || {};
  const isUpdate = app.status === 'submitted';  // editing a live candidacy, not drafting
  // First submissions unlock with the candidacy window; edits to a live candidacy
  // stay open until voting begins. The AI draft follows the same gate (so does the server).
  const open = isUpdate ? data.canEdit !== false : data.applicationsOpen !== false;
  const bracketLabel = data.bracket ? t(BRACKET_KEY[data.bracket]) : '';
  const draftBadge = app.status === 'draft' && app.updatedAt
    ? `<span class="appf-draft-badge">${esc(t('app.draft.badge'))}</span>` : '';

  const questionFields = QUESTIONS.map(id =>
    field(id, t(`app.q.${id}.q`), answers[id], { textarea: true, max: LIMITS.answer })
  ).join('');

  // Acknowledgements were already given at submission, so they start ticked on an edit.
  const consents = CONSENTS.map(id => `
    <label class="appf-consent">
      <input type="checkbox" id="appf-consent-${id}" ${isUpdate ? 'checked' : ''} />
      <span>${esc(t(`app.consent.${id}`))}</span>
    </label>`).join('');

  return `
    <div class="application" data-reveal>
      <div class="apply-aurora" aria-hidden="true"></div>
      <div class="app-head">
        <div>
          <div class="eyebrow">${esc(t('app.eyebrow'))}</div>
          <h3 class="app-h">${esc(t('app.h'))}</h3>
        </div>
        ${bracketLabel ? `<span class="apply-tier" data-tier="${esc(data.bracket)}">${esc(bracketLabel)}</span>` : ''}
      </div>
      <p class="app-intro">${esc(t('app.intro'))} ${draftBadge}</p>
      ${open || isUpdate ? '' : `<div class="appf-banner" role="note">${esc(t('app.closed.banner'))}</div>`}
      ${isUpdate ? `<div class="appf-banner" role="note">${esc(t('app.editing.note'))}</div>` : ''}
      ${isUpdate ? '' : reuseCard(data)}

      ${candidatePreview(data)}
      <p class="appf-hint appf-hint-name">${esc(t('app.field.name.hint'))}</p>
      ${field('pitch', t('app.field.pitch.label'), app.pitch, { textarea: true, max: LIMITS.pitch, ph: t('app.field.pitch.ph') })}

      <div class="appf-divider"><span>${esc(t('app.questions.title'))}</span></div>
      ${questionFields}

      ${positionsSection(data)}

      <div class="appf-consents">${consents}</div>

      <div class="appf-msg" id="app-msg" role="status" hidden></div>
      <div class="appf-actions">
        <button class="apply-btn-ghost" type="button" id="app-back">${esc(t(isUpdate ? 'app.cancel' : 'app.back'))}</button>
        ${isUpdate ? '' : `<button class="apply-btn-ghost" type="button" id="app-save">${esc(t('app.save'))}</button>`}
        <button class="appf-btn-primary" type="button" id="app-submit" ${open ? '' : 'disabled'} title="${open ? '' : esc(t('app.closed.note'))}">${esc(t(isUpdate ? 'app.update' : 'app.submit'))}</button>
      </div>
    </div>`;
}

function collect() {
  const val = id => (document.getElementById(`appf-${id}`)?.value || '').trim();
  const answers = {};
  for (const id of QUESTIONS) answers[id] = val(id);
  const positions = {};
  // Only the form's own statements. The voter matcher (#vote-app) renders the same
  // `.vaa-prop` cards on this page, ticked from the voter's saved answers; reading the
  // whole document let those answers overwrite the candidate's stances on save.
  document.querySelectorAll('.application .vaa-prop').forEach(el => {
    const id = el.dataset.prop;
    const checked = el.querySelector('input[type="radio"]:checked');
    const rationale = (el.querySelector('.vaa-rationale')?.value || '').trim();
    if (checked) positions[id] = { stance: Number(checked.value), rationale };
    else if (rationale) positions[id] = { stance: 3, rationale };
  });
  const consent = CONSENTS.every(id => document.getElementById(`appf-consent-${id}`)?.checked);
  return { pitch: val('pitch'), answers, positions, consent }; // ballot name is server-set
}

// Preserve in-progress edits into the in-memory data before a re-render (e.g. on a
// language switch). No-op on the read-only submitted view (no inputs present).
function captureInto(data) {
  if (!data || !document.getElementById('appf-pitch')) return;
  const c = collect();
  data.application = { ...(data.application || {}), pitch: c.pitch, answers: c.answers, positions: c.positions };
}

function showMsg(kind, text) {
  const el = document.getElementById('app-msg');
  if (!el) return;
  el.hidden = false;
  el.className = `appf-msg is-${kind}`;
  el.textContent = text;
}

// Mount the application flow into `container`. onBack() returns to the eligibility view.
export async function openApplication(container, onBack) {
  active = null;
  container.innerHTML = skForm();

  let data;
  try {
    const res = await fetch('/api/application', { headers: { Accept: 'application/json' } });
    data = await res.json();
  } catch {
    container.innerHTML = `<div class="apply-member"><p class="apply-note">${esc(t('app.err.generic'))}</p></div>`;
    return;
  }

  if (!data.eligibleToRun) { onBack(); return; }

  const back = () => { active = null; onBack(); };
  let currentMode = 'view';

  const render = (mode) => {
    currentMode = mode;
    const submitted = data.application && data.application.status === 'submitted';
    container.innerHTML = (mode === 'view' && submitted)
      ? submittedView(data)
      : formView(data);
    bind(mode);
    data.justUpdated = false; // the "changes saved" flash shows once
  };

  const bind = (mode) => {
    const submitted = data.application && data.application.status === 'submitted';
    // While editing a live candidacy, "Cancel" discards unsaved edits and returns to
    // the summary; everywhere else the button leaves for the eligibility card.
    container.querySelector('#app-back')?.addEventListener('click',
      mode === 'edit' && submitted ? () => render('view') : back);
    container.querySelector('#app-edit')?.addEventListener('click', () => render('edit'));

    // Live character counters
    container.querySelectorAll('.appf-input[maxlength]').forEach(input => {
      const id = input.id.replace('appf-', '');
      const counter = container.querySelector(`.appf-count[data-for="${id}"]`);
      if (counter) input.addEventListener('input', () => { counter.textContent = `${input.value.length}/${input.maxLength}`; });
    });

    // Start from an earlier application (see reuseCard). Fills empty fields only.
    const repaintReuse = (animate = false) => {
      const card = container.querySelector('#app-reuse');
      if (!card) return;
      const html = reuseCard(data);
      if (!html) { card.remove(); paintReuseFlags(container, data); return; }
      card.outerHTML = html;
      const fresh = container.querySelector('#app-reuse');
      fresh?.querySelector('#app-reuse-fill')?.addEventListener('click', fillFromPrevious);
      fresh?.querySelector('#app-reuse-undo')?.addEventListener('click', undoReuse);
      if (animate && fresh) mo?.stagger([fresh], { distance: 8 });
      paintReuseFlags(container, data, { animate });
    };
    const fillFromPrevious = () => {
      const prev = data.previous;
      if (!prev || data.reuse) return;
      const plan = fillPlan(prev, collect()).filter(key => reuseTarget(container, key));
      if (!plan.length) { showMsg('info', t('app.reuse.nothing')); return; }
      for (const key of plan) {
        if (key === 'pitch') setFieldValue(container, 'pitch', prev.pitch);
        else if (key.startsWith('q:')) setFieldValue(container, key.slice(2), prev.answers[key.slice(2)]);
        else setPosition(container, key.slice(4), prev.positions[key.slice(4)]);
      }
      const now = collect().positions;
      data.reuse = {
        filled: plan,
        count: plan.length,
        reworded: (prev.reworded || []).filter(id => plan.includes(`q:${id}`)),
        restated: (prev.restated || []).filter(id => !now[id]),
      };
      captureInto(data);
      repaintReuse(true);
    };
    // Undo empties what the fill put in and you haven't touched since.
    const undoReuse = () => {
      const r = data.reuse;
      if (!r) return;
      for (const key of r.filled) {
        if (key.startsWith('pos:')) setPosition(container, key.slice(4), null);
        else setFieldValue(container, key === 'pitch' ? 'pitch' : key.slice(2), '');
      }
      data.reuse = null;
      captureInto(data);
      repaintReuse();
    };
    container.querySelector('#app-reuse-fill')?.addEventListener('click', fillFromPrevious);
    container.querySelector('#app-reuse-undo')?.addEventListener('click', undoReuse);

    // Once you edit a reused field it's your answer, so its marks go.
    const onEdit = (e) => {
      const r = data.reuse;
      const host = r && e.target.closest('.appf-field, .vaa-prop');
      if (!host) return;
      const key = host.classList.contains('vaa-prop') ? `pos:${host.dataset.prop}`
        : host.dataset.field === 'pitch' ? 'pitch' : `q:${host.dataset.field}`;
      const before = r.filled.length + r.restated.length;
      r.filled = r.filled.filter(k => k !== key);
      if (key.startsWith('pos:') && host.querySelector('input[type="radio"]:checked')) {
        r.restated = r.restated.filter(id => id !== key.slice(4));
      }
      if (r.filled.length + r.restated.length !== before) paintReuseFlags(container, data);
    };
    const root = container.querySelector('.application');
    root?.addEventListener('input', onEdit);
    root?.addEventListener('change', onEdit);
    paintReuseFlags(container, data);

    const save = async (status) => {
      const isUpdate = data.application?.status === 'submitted';
      const canSave = isUpdate ? data.canEdit !== false : data.applicationsOpen !== false;
      if (status === 'submitted' && !canSave) { showMsg('error', t(isUpdate ? 'app.locked.note' : 'app.closed.note')); return; }
      const payload = { ...collect(), status };
      if (status === 'submitted' && !payload.consent) { showMsg('error', t('app.err.consent')); return; }
      // The button you pressed becomes the spinner (morph); the others just wait.
      const pressedBtn = container.querySelector(status === 'submitted' ? '#app-submit' : '#app-save');
      container.querySelectorAll('button').forEach(b => (b.disabled = true));
      mo?.busy(pressedBtn, true);
      showMsg('info', status === 'submitted' ? t(isUpdate ? 'app.updating' : 'app.submitting') : t('app.saving'));
      const { ok, status: code, data: res } = await postApplication(payload);
      container.querySelectorAll('button').forEach(b => (b.disabled = false));
      if (!ok) {
        mo?.busy(pressedBtn, false, { result: 'fail' });
        showMsg('error', code === 422 ? t('app.err.required') : (res.error || t('app.err.generic')));
        return;
      }
      data.application = res.application;
      if (status === 'submitted') {
        data.reuse = null;     // it's all yours now
        data.previous = null;
        data.justUpdated = isUpdate;
        render('view');
        // Peak-end: standing for the Council is a big step, and the screen should say so.
        if (!isUpdate) requestAnimationFrame(() => mo?.celebrate(container.querySelector('.apply-pill') || container, { count: 34 }));
      } else {
        mo?.busy(pressedBtn, false, { result: 'ok' });
        showMsg('ok', t('app.saved'));
      }
    };

    // AI-draft positions from the open answers (candidate reviews/edits after).
    const deriveBtn = container.querySelector('#app-derive');
    deriveBtn?.addEventListener('click', async () => {
      const label = deriveBtn.querySelector('.appf-ai-label');
      const orig = label?.textContent;
      container.querySelectorAll('button').forEach(b => (b.disabled = true));
      if (label) label.textContent = t('app.deriving');
      try {
        const res = await fetch('/api/application/derive', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ answers: collect().answers }),
        });
        const out = await res.json().catch(() => ({}));
        if (res.ok && Array.isArray(out.positions)) {
          for (const p of out.positions) {
            const el = container.querySelector(`.vaa-prop[data-prop="${p.id}"]`);
            if (!el) continue;
            const radio = el.querySelector(`input[value="${p.stance}"]`);
            if (radio) radio.checked = true;
            const r = el.querySelector('.vaa-rationale');
            if (r && !r.value) r.value = p.rationale || '';
          }
          // The AI just set every stance, so none of them is the reused one any more.
          if (data.reuse) {
            const now = collect().positions;
            data.reuse.filled = data.reuse.filled.filter(k => !k.startsWith('pos:'));
            data.reuse.restated = data.reuse.restated.filter(id => !now[id]);
            paintReuseFlags(container, data);
          }
          showMsg('ok', t('app.derived.ok'));
        } else {
          showMsg('error', out.error || t('app.err.generic'));
        }
      } catch { showMsg('error', t('app.err.generic')); }
      container.querySelectorAll('button').forEach(b => (b.disabled = false));
      if (label && orig) label.textContent = orig;
    });

    container.querySelector('#app-save')?.addEventListener('click', () => save('draft'));
    container.querySelector('#app-submit')?.addEventListener('click', () => save('submitted'));
  };

  // Re-render the current view in the active language, keeping entered values.
  active = { rerender: () => { captureInto(data); render(currentMode); } };
  render('view');
}

// Called on language switch: if the application flow is open, re-render it (in the
// new language) and report that we handled the panel. Returns false if not active.
export function rerenderApplication() {
  if (!active) return false;
  active.rerender();
  return true;
}
