'use strict';

// Candidates write in their own language. For the ones who didn't write in English, this
// holds an English version of each text, shown under the original on the ballot, the match
// list and the candidate's profile. What the candidate wrote is never changed or replaced.
//
// Rows are keyed by a hash of the exact original text, so a translation can only ever sit
// beside the words it was made from: if the text changes, it stops matching and only the
// original shows.

const crypto = require('node:crypto');
const ENGLISH = require('./candidate-english.json');

function englishOf(text) {
  const src = String(text || '').trim();
  if (!src) return null;
  return ENGLISH[crypto.createHash('sha256').update(src).digest('hex').slice(0, 16)] || null;
}

// { id: text } → { id: english }, holding only the texts that have a translation.
function englishOfAll(texts) {
  return Object.fromEntries(Object.entries(texts || {})
    .map(([id, text]) => [id, englishOf(text)]).filter(([, en]) => en));
}

module.exports = { englishOf, englishOfAll };
