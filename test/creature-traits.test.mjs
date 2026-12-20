// node --test test/
//
// How Creature metadata becomes a trait list (lib/creature-traits.js). The fixtures copy the
// three shapes found in the live collection on 2026-12-20, trimmed to a few traits each.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import creatureTraits from '../lib/creature-traits.js';

const { normalizeTraitType, traitEntries } = creatureTraits;

const shape = attrs => traitEntries(attrs)
  .map(a => [normalizeTraitType(a.trait_type), a.value])
  .filter(([t]) => t);

// #11111: 9,350 Creatures look like this. Flat, Title Case, no nested entry.
const FLAT = [
  { trait_type: 'Background Color', value: 'Magenta' },
  { trait_type: 'Body', value: 'Porcelain' },
  { trait_type: 'Rarity', value: 'Epic' },
];

// #11109: 1,728 look like this. Flat camelCase, plus a Title Case copy one level down.
const CAMEL_WITH_COPY = [
  { trait_type: 'backgroundColor', value: 'Green' },
  { trait_type: 'body', value: 'Pastel Teal' },
  { trait_type: 'rarity', value: 'Epic' },
  { trait_type: 'attributes', value: [
    { value: 'Epic', trait_type: 'Rarity' },
    { value: 'Green', trait_type: 'Background Color' },
    { value: 'Pastel Teal', trait_type: 'Body' },
  ] },
];

// #11017: 33 look like this. The nested entry is the only copy.
const NESTED_ONLY = [
  { trait_type: 'attributes', value: [
    { value: 'Epic', trait_type: 'Rarity' },
    { value: 'Magenta', trait_type: 'Background Color' },
    { value: 'Baby Horns', trait_type: 'Head Accessory' },
  ] },
];

test('flat Title Case traits read as they are', () => {
  assert.deepEqual(shape(FLAT), [['Background Color', 'Magenta'], ['Body', 'Porcelain'], ['Rarity', 'Epic']]);
});

test('camelCase traits are normalized and the nested copy is not read twice', () => {
  assert.deepEqual(shape(CAMEL_WITH_COPY), [['Background Color', 'Green'], ['Body', 'Pastel Teal'], ['Rarity', 'Epic']]);
});

test('a Creature whose traits sit only in the nested entry gets them back', () => {
  assert.deepEqual(shape(NESTED_ONLY), [['Rarity', 'Epic'], ['Background Color', 'Magenta'], ['Head Accessory', 'Baby Horns']]);
});

test('technical snake_case keys alone do not hide the nested list', () => {
  const attrs = [{ trait_type: 'animation_url_mime_type', value: 'video/mp4' }, ...NESTED_ONLY];
  assert.equal(shape(attrs).length, 3);
});

test('missing or malformed metadata gives an empty list', () => {
  assert.deepEqual(traitEntries(undefined), []);
  assert.deepEqual(traitEntries(null), []);
  assert.deepEqual(traitEntries('nope'), []);
  assert.deepEqual(traitEntries([{ trait_type: 'attributes', value: 'not a list' }]), []);
});

test('Blockscout-style keys (trait, name) count as flat traits', () => {
  const attrs = [{ trait: 'Body', value: 'Neon Purple' }, ...NESTED_ONLY];
  assert.deepEqual(traitEntries(attrs), [{ trait: 'Body', value: 'Neon Purple' }]);
});
