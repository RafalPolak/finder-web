// Text normalization, and the map from normalized text back to the original.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { normalizeText, normalizeWithMap, tokenize, significantTokens, isYearToken, STOPWORDS } =
  require('../shared/lib/normalize.js');

test('normalizeText lowercases, folds Polish and other accents, and drops punctuation', () => {
  assert.equal(normalizeText('Więzień nienawiści PL'), 'wiezien nienawisci pl');
  assert.equal(normalizeText('Łódź Żółć'), 'lodz zolc');
  assert.equal(normalizeText('Amélie Poulain'), 'amelie poulain');
  assert.equal(normalizeText('The.Guardian.(2006)-720p'), 'the guardian 2006 720p');
});

test('normalizeText handles letters that Unicode decomposition does not split', () => {
  assert.equal(normalizeText('Straße'), 'strasse');
  assert.equal(normalizeText('Æon Flux'), 'aeon flux');
  assert.equal(normalizeText('Œuvre'), 'oeuvre');
  assert.equal(normalizeText('Søren'), 'soren');
  assert.equal(normalizeText('Đorđe'), 'dorde');
  assert.equal(normalizeText('Þór'), 'thor');
});

test('normalizeText deletes apostrophes so possessives match release names', () => {
  assert.equal(normalizeText("Schindler's List"), 'schindlers list');
  assert.equal(normalizeText('Ocean’s Eleven'), 'oceans eleven');
  assert.equal(normalizeText('Pan‘s Labyrinth'), 'pans labyrinth');
});

test('normalizeText turns "&" into "and"', () => {
  assert.equal(normalizeText('Fast & Furious'), 'fast and furious');
  assert.equal(normalizeText('Fast&Furious'), 'fast and furious');
});

test('normalizeText collapses whitespace, trims, and is idempotent', () => {
  assert.equal(normalizeText('  --The   Guardian--  '), 'the guardian');
  const once = normalizeText('Ocean’s Eleven (2001) & co.');
  assert.equal(normalizeText(once), once);
});

test('normalizeText returns an empty string for empty, null and punctuation-only input', () => {
  assert.equal(normalizeText(''), '');
  assert.equal(normalizeText(null), '');
  assert.equal(normalizeText(undefined), '');
  assert.equal(normalizeText(' -- () '), '');
  assert.equal(normalizeText(2006), '2006');
});

test('letters of other scripts act as separators', () => {
  assert.equal(normalizeText('Сталкер'), '');
  assert.equal(normalizeText('Сталкер Stalker 1979'), 'stalker 1979');
});

test('accents written as separate combining characters are folded too', () => {
  assert.equal(normalizeText('Ame\u0301lie'), 'amelie');
});

test('normalizeWithMap maps every normalized character back to its source character', () => {
  const raw = 'Fast & Furious (2001)';
  const { text, map } = normalizeWithMap(raw);
  assert.equal(text, 'fast and furious 2001');
  assert.equal(map.length, text.length);
  assert.equal(raw[map[text.indexOf('furious')]], 'F');
  assert.equal(map[text.indexOf('and')], raw.indexOf('&'));
  assert.equal(raw[map[text.length - 1]], '1');
});

test('normalizeWithMap does not emit leading or trailing spaces', () => {
  const { text, map } = normalizeWithMap('  (The Guardian)  ');
  assert.equal(text, 'the guardian');
  assert.equal(map[0], 3);
});

test('tokenize and significantTokens', () => {
  assert.deepEqual(tokenize('The Lord of the Rings'), ['the', 'lord', 'of', 'the', 'rings']);
  assert.deepEqual(tokenize(''), []);
  assert.deepEqual(significantTokens('The Lord of the Rings'), ['lord', 'rings']);
  assert.deepEqual(significantTokens('Up'), []);
  assert.ok(STOPWORDS.has('the'));
});

test('isYearToken accepts 1900-2099 only', () => {
  assert.equal(isYearToken('2006'), true);
  assert.equal(isYearToken('1900'), true);
  assert.equal(isYearToken('1899'), false);
  assert.equal(isYearToken('2100'), false);
  assert.equal(isYearToken('1080p'), false);
  assert.equal(isYearToken('20'), false);
});
