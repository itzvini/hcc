// How a Creature's metadata turns into its trait list. server.js reads Immutable's copy and
// lib/creature-fallback.js reads Blockscout's, and a Creature must come out the same from
// either, so both use this one reader.
'use strict';

// Part of the collection still uses an older key style: camelCase ('backgroundColor').
// Normalize to the display form the rest of the collection uses, so trait filters and facets
// see one vocabulary, not two. Snake_case keys ('animation_url_mime_type') are technical
// metadata, never real traits, so they're dropped. So is the nested 'attributes' entry,
// which traitEntries() unpacks when it holds the only copy.
function normalizeTraitType(tt) {
  const s = String(tt ?? '').trim();
  if (!s || s === 'attributes' || s.includes('_')) return null;
  return s.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/\b[a-z]/g, c => c.toUpperCase());
}

// The metadata comes in three shapes (every Creature scanned 2026-12-20):
//   9,350 list their traits flat, in Title Case;
//   1,728 list them flat in camelCase, and keep a Title Case copy one level down, as the
//         value of a single entry named 'attributes';
//      33 (#9992 to #11017, all Epic) keep them only in that nested entry.
// So the nested list is read only when a Creature has no flat traits of its own. The 33 get
// their traits back, and nobody else's change or count twice.
function traitEntries(attrs) {
  if (!Array.isArray(attrs)) return [];
  const own = attrs.filter(a => normalizeTraitType(a?.trait_type ?? a?.trait ?? a?.name));
  if (own.length) return own;
  const nested = attrs.find(a => a?.trait_type === 'attributes')?.value;
  return Array.isArray(nested) ? nested : [];
}

module.exports = { normalizeTraitType, traitEntries };
