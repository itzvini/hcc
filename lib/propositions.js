'use strict';

// Canonical VAA propositions. The ids are the shared contract: they appear in the
// API responses, the stored applications, and (later) the voter match. The English
// statement TEXT lives once in locales/en.json under "prop.<id>" — the client renders
// from there, and the derivation helper reads it for the model prompt. Editing the
// wording = edit en.json; changing/adding a proposition = edit this list.
//
// Term two (Dec 2026) dropped gen2focus, transparency and newholders: the roadmap one had
// gone stale, communication wasn't in dispute, and new-versus-old holders split the club
// without telling candidates apart. `private` pairs with the `role` open question.
const PROPOSITIONS = [
  { id: 'quality',      axis: 'Drops' },
  { id: 'exclusivity',  axis: 'Holder items' },
  { id: 'gen2bold',     axis: 'Gen 2' },
  { id: 'smallholders', axis: 'Representation' },
  { id: 'private',      axis: 'Council role' },  // work in progress is reviewed in private first
  { id: 'pushback',     axis: 'Pocket Worlds' },
  { id: 'mandate',      axis: 'Council role' },  // reworded for term two: how wide its advice reaches
];

const PROPOSITION_IDS = PROPOSITIONS.map(p => p.id);

module.exports = { PROPOSITIONS, PROPOSITION_IDS };
