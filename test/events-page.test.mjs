// The events page's words: every key the page asks for exists in every language, says the
// same things, and has no dash used as a connector.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const R = require('../lib/events.js');

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const LANGS = ['en', 'pt', 'es', 'ru', 'fr', 'de', 'tr'];
const words = Object.fromEntries(LANGS.map(l => [l, JSON.parse(read(`locales/${l}.json`))]));
const page = read('js/events.js');

// Keys written out in the page, and the ones it builds from a code.
const plain = [...page.matchAll(/['"`]((?:ev|apply|skel|nav)\.[a-z0-9.]*[a-z0-9])['"`]/gi)].map(m => m[1]);
const range = n => Array.from({ length: n }, (_, i) => i + 1);
const built = [
  ...[...Object.keys(R.TYPES), ...Object.keys(R.STAFF_KINDS)].map(k => `ev.t.${k}`),
  ...['screen', 'deck', 'voice', 'quiz', 'vote'].map(k => `ev.tool.${k}`),
  ...range(R.RULES).flatMap(n => [`ev.rule.${n}.t`, `ev.rule.${n}.p`]),
  ...range(4).map(n => `ev.pt.${n}`),
  ...['cal', 'host', 'yours', 'guide', 'rules'].map(k => `ev.v.${k}`),
  ...['community', 'club', 'major'].map(k => `ev.gd.${k}.p`), ...['club', 'major'].map(k => `ev.gd.${k}.go`),
  'ev.gd.card', // the link's card, in server.js
  ...['own', 'club', 'major'].flatMap(k => range(3).map(n => `ev.gd.${k}.${n}`)),
  ...['many', 'when', 'long', 'who', 'prize'].flatMap(x => [`ev.gd.k.${x}`, `ev.gd.own.${x}`]), ...['long', 'who', 'prize'].map(x => `ev.gd.big.${x}`),
  ...['hold', 'co', 'early', 'adult', 'news'].flatMap(x => [`ev.gd.${x}.t`, `ev.gd.${x}.p`]),
  ...['ask', 'draw', 'second', 'free'].flatMap(k => [`ev.hw.${k}.t`, `ev.hw.${k}.p`]),
  ...Object.keys(R.TYPES).map(k => `ev.ty.${k}`),
  ...['free', 'past'].map(k => `ev.ph.${k}`),
  ...['points', 'pending', 'muted', 'banned'].map(k => `ev.b.${k}`),
  ...['signin', 'link', 'holder', 'yours'].flatMap(k => [`ev.g.${k}.h`, `ev.g.${k}.p`]),
  ...Object.keys(R.TYPES).map(k => `ev.pl.${k}`),
  ...['ok', 'waiting', 'council'].map(k => `ev.m.rv.${k}`),
  ...['name', 'cohosts', 'nobody', 'self', 'taken', 'gone', 'slow', 'rules', 'plan', 'adult', 'role'].map(k => `ev.err.${k}`),
  ...['only', 'draw', 'second', 'first', 'council', 'staff'].map(k => `ev.how.${k}`),
  ...['yes', 'no', 'asked'].map(k => `ev.m.co.${k}`),
  ...['holder', 'rest', 'council', 'time', 'taken'].map(k => `ev.m.re.${k}`),
  ...['missed', 'stopped'].map(k => `ev.st.${k}`),
  ...['late', 'one', 'proposed'].map(k => `ev.x.${k}`),
  ...['community', 'club', 'major'].map(k => `ev.kd.${k}.p`),
  'ev.x.full.club', 'ev.mo.far.club', 'ev.f.then.club', ...['club', 'major'].map(k => `ev.gd.${k}.when`),
  ...['co', 'dj'].flatMap(k => [`ev.f.${k}`, `ev.f.${k}.add`]),
  ...R.ROLES.flatMap(k => [`ev.ma.${k}`, `ev.ma.pl.${k}`, `ev.m.entry.${k}`]),
  ...['you', 'team'].flatMap(k => [`ev.ni.${k}`, ...range(4).map(n => `ev.ni.${k}.${n}`)]),
  ...Object.entries({ all: 3, dj: 4, help: 2 }).flatMap(([k, n]) => [`ev.dy.${k}.t`, ...range(n).map(i => `ev.dy.${k}.${i}`)]),
  ...['prev', 'next'].map(k => `ev.mo.${k}`),
  ...['read', 'big'].map(k => `ev.dn.${k}.t`),
  ...['yes', 'no'].map(k => `ev.ok.${k}`),
];
const keys = [...new Set([...plain, ...built])];
const holes = s => [...s.matchAll(/\{\w+\}/g)].map(m => m[0]).sort();

test('every word on the events page exists in all seven languages', () => {
  for (const lang of LANGS) {
    const missing = keys.filter(k => !words[lang][k]);
    assert.deepEqual(missing, [], `${lang} is missing`);
    for (const k of keys) assert.deepEqual(holes(words[lang][k]), holes(words.en[k]), `${lang} ${k}`);
  }
});

test('no unused events words, and no dashes between clauses', () => {
  const unused = Object.keys(words.en).filter(k => k.startsWith('ev.') && !keys.includes(k));
  assert.deepEqual(unused, []);
  for (const lang of LANGS) {
    for (const k of Object.keys(words[lang]).filter(k => k.startsWith('ev.'))) assert.doesNotMatch(words[lang][k], /—|\s[–-]\s/, `${lang} ${k}`);
  }
});
