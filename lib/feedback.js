'use strict';

// Feedback forms for people who were at a club event. Like the polls, a form's
// questions are checked into the repo and its copy lives in the locales
// (`fb.q.<question>`, `fb.o.<option>`), so the API sends ids and never display text.
//
// Who may answer: the guest list, one row per Highrise account, taken from the event's
// own door record and kept in the database (feedback_guests). A guest list never goes in
// this repo, and the API only ever says whether the caller is on it.
//
// An answer is saved as it's given, so half a form still counts and a guest can pick up
// where they stopped. One set of answers per Highrise account, open to change until the
// form closes. The account is kept only for that.
//
// Question types:
//   scale  1 (strongly disagree) to 5 (strongly agree)
//   pick   up to `max` of `options`
//   text   free words, up to `max` characters
// Any question can be skipped: null means "skipped", a missing key means "not reached".

function envDate(name, fallback) {
  const t = Date.parse(process.env[name] || fallback || '');
  return Number.isFinite(t) ? t : null;
}

const scale = () => ({ type: 'scale' });
const pick = (max, ...options) => ({ type: 'pick', max, options });
const text = max => ({ type: 'text', max });

const FORMS = [
  // The New Year's Party, the club world's first night: 30 December 2026, 20:00 to 02:15
  // Brasília time. Closes with the party's last giveaway.
  {
    id: 'new-year-2026',
    opensAt: envDate('FEEDBACK_NEWYEAR_OPENS', '2026-12-31T00:00:00Z'),
    closesAt: envDate('FEEDBACK_NEWYEAR_CLOSES', '2027-01-13T18:00:00Z'),
    questions: {
      fun: scale(),
      music: scale(),
      hosts: scale(),
      rooms: scale(),
      creature: scale(),
      look: scale(),
      calm: scale(),
      device: scale(),
      fair: scale(),
      gift: scale(),
      items: scale(),
      whack: scale(),
      again: scale(),
      best: pick(3, 'music', 'people', 'whack', 'prizes', 'club', 'dressup', 'items', 'hosts'),
      work: pick(3, 'winners', 'hosts', 'rooms', 'time', 'lag', 'crowd', 'length', 'nothing'),
      next: pick(3, 'cozy', 'trivia', 'games', 'dressup', 'dj', 'team'),
      when: pick(2, 'morning', 'afternoon', 'evening', 'night'),
      keep: text(600),
      change: text(600),
    },
  },
];

function formStatus(form, now = Date.now()) {
  if (!form.opensAt || now < form.opensAt) return 'upcoming';
  if (form.closesAt && now >= form.closesAt) return 'closed';
  return 'open';
}

// One answer as it may be stored, null for a skipped question, or undefined when the
// value can't be right.
function cleanAnswer(q, value) {
  if (value === null) return null;
  if (q.type === 'scale') return Number.isInteger(value) && value >= 1 && value <= 5 ? value : undefined;
  if (q.type === 'pick') {
    if (!Array.isArray(value) || value.length > q.max) return undefined;
    if (!value.every(v => q.options.includes(v)) || new Set(value).size !== value.length) return undefined;
    return value.length ? [...value] : null;
  }
  if (typeof value !== 'string') return undefined;
  // Control characters out (line breaks stay), then the length the page also enforces.
  const words = value.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim();
  return [...words].length > q.max ? undefined : words || null;
}

// The answers a guest sent, checked against the form. `zone` is their clock's distance
// from UTC in minutes, stored with "when" only: a time of day means nothing without it.
function cleanAnswers(form, raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = {};
  for (const [key, q] of Object.entries(form.questions)) {
    if (!Object.hasOwn(raw, key)) continue;
    const value = cleanAnswer(q, raw[key]);
    if (value === undefined) return null;
    out[key] = value;
  }
  if (out.when && Number.isInteger(raw.zone) && Math.abs(raw.zone) <= 14 * 60) out.zone = raw.zone;
  return out;
}

module.exports = { FORMS, formStatus, cleanAnswers };
