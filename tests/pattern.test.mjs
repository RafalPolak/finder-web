// The exact match pattern: syntax, errors, what it matches, and the example shown in Settings.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { normalizeText } = require('../shared/lib/normalize.js');
const { DEFAULT_PATTERN, MAX_GAP_WORDS, PATTERN_PRESETS, parsePattern, buildExactRegex, patternExample } =
  require('../shared/lib/pattern.js');

/** The RegExp match of a pattern for one title and year in a page text, or null. */
function matches(pattern, title, year, pageText) {
  const parsed = parsePattern(pattern);
  assert.ok(parsed.ok, parsed.error);
  const re = buildExactRegex(parsed, normalizeText(title), year);
  re.lastIndex = 0;
  return re.exec(normalizeText(pageText));
}

test('the default pattern is the title followed by its year', () => {
  const parsed = parsePattern(DEFAULT_PATTERN);
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.parts, [{ type: 'title' }, { type: 'year' }]);
  assert.equal(parsed.hasYear, true);
  assert.equal(parsed.hasWildcard, false);
});

test('the default pattern ignores punctuation and case', () => {
  assert.ok(matches(DEFAULT_PATTERN, 'The Guardian', '2006', 'Patrol / The Guardian (2006) PL.720p'));
  assert.ok(matches(DEFAULT_PATTERN, 'The Guardian', '2006', 'THE.GUARDIAN.2006.1080p.BluRay'));
  assert.ok(matches(DEFAULT_PATTERN, 'The Guardian', '2006', 'The Guardian [2006]'));
});

test('the default pattern rejects other films, other years and partial words', () => {
  assert.equal(matches(DEFAULT_PATTERN, 'The Guardian', '2006', 'Psi Patrol i dinozaury / PAW Patrol: The Dino Movie (2026)'), null);
  assert.equal(matches(DEFAULT_PATTERN, 'The Guardian', '2006', 'The Guardian (2018)'), null);
  assert.equal(matches(DEFAULT_PATTERN, 'The Guardian', '2006', 'The Guardians (2006)'), null);
  assert.equal(matches(DEFAULT_PATTERN, 'The Guardian', '2006', 'The Guardian online'), null);
});

test('the match covers the title and its year, for the highlight', () => {
  const m = matches(DEFAULT_PATTERN, 'The Guardian', '2006', 'Patrol / The Guardian (2006)');
  assert.equal(m[0], 'the guardian 2006');
  assert.equal(m.index, 7);
});

test('title characters with a meaning in regular expressions are taken literally', () => {
  // Normalization removes them today; the pattern must not depend on that.
  const re = buildExactRegex(parsePattern('{title}'), 'a.c', null);
  assert.equal(re.test('abc'), false);
});

test('without a year on the entry, {year} is left out', () => {
  assert.ok(matches(DEFAULT_PATTERN, 'The Guardian', null, 'Watch The Guardian online'));
});

test('a "*" allows up to MAX_GAP_WORDS words in between', () => {
  const fits = ['w'].concat(Array(MAX_GAP_WORDS - 1).fill('x')).join(' ');
  const tooLong = Array(MAX_GAP_WORDS + 1).fill('x').join(' ');
  assert.ok(matches('{title} * {year}', 'The Guardian', '2006', 'The Guardian - Patrol - drama (2006)'));
  assert.ok(matches('{title} * {year}', 'The Guardian', '2006', 'The Guardian (2006)'));
  assert.ok(matches('{title} * {year}', 'The Guardian', '2006', `The Guardian ${fits} 2006`));
  assert.equal(matches('{title} * {year}', 'The Guardian', '2006', `The Guardian ${tooLong} 2006`), null);
});

test('leading and trailing "*" change nothing', () => {
  assert.ok(matches('* {title} *', 'The Guardian', null, 'x The Guardian y'));
});

test('other words in the pattern must appear', () => {
  assert.ok(matches('{title} {year} 1080p', 'The Guardian', '2006', 'The.Guardian.2006.1080p'));
  assert.equal(matches('{title} {year} 1080p', 'The Guardian', '2006', 'The.Guardian.2006.720p'), null);
});

test('the year may come first', () => {
  assert.ok(matches('{year} - {title}', 'The Guardian', '2006', '2006 - The Guardian'));
  assert.equal(matches('{year} - {title}', 'The Guardian', '2006', 'The Guardian (2006)'), null);
});

test('placeholders are case- and space-insensitive', () => {
  const parsed = parsePattern('{ Title } ({YEAR})');
  assert.equal(parsed.ok, true);
  assert.equal(parsed.hasYear, true);
});

test('invalid patterns explain what is wrong', () => {
  assert.match(parsePattern('').error, /empty/);
  assert.match(parsePattern(null).error, /empty/);
  assert.match(parsePattern('{year}').error, /must contain \{title\}/);
  assert.match(parsePattern('{title} {title}').error, /\{title\} can only appear once/);
  assert.match(parsePattern('{title} {year} {year}').error, /\{year\} can only appear once/);
  assert.match(parsePattern('{title} {director}').error, /Unknown placeholder \{director\}/);
  assert.match(parsePattern('{title').error, /missing its closing/);
});

test('patternExample renders the pattern with a sample', () => {
  assert.equal(patternExample(parsePattern('{title} ({year})'), 'The Guardian', '2006'), 'The Guardian (2006)');
  assert.equal(patternExample(parsePattern('{title} * {year}'), 'The Guardian', '2006'), 'The Guardian … 2006');
  assert.equal(patternExample(parsePattern('{title}'), 'The Guardian', '2006'), 'The Guardian');
});

test('every preset is a valid pattern', () => {
  assert.ok(PATTERN_PRESETS.length >= 3);
  for (const preset of PATTERN_PRESETS) assert.equal(parsePattern(preset.pattern).ok, true, preset.pattern);
});
