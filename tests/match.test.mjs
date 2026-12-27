// The matcher: every rule of the three tiers, choosing the best place, and the text helpers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { parseLines } = require('../shared/lib/parse.js');
const m = require('../shared/lib/match.js');

/** Match list lines against page texts, each text being one block. */
function match(lines, texts, options = {}) {
  const compiled = m.compileDataset(parseLines(lines, options.tab || 'Movies'), { pattern: options.pattern });
  return m.matchBlocks(compiled, texts.map((text, i) => ({ i, text })), { fuzzyThreshold: options.threshold });
}

/** A result's snippet with the highlighted part in square brackets. */
function highlighted(r) {
  return r.snippet.before + '[' + r.snippet.match + ']' + r.snippet.after;
}

// ---------- the reported bug ----------

test('"The Guardian (2006) Patrol" is not matched by "PAW Patrol" (the translated title is never used)', () => {
  const results = match(
    ['The Guardian (2006) Patrol 720p'],
    ['Psi Patrol i dinozaury / PAW Patrol: The Dino Movie (2026) PLDUB.1080p.AMZN.WEB-DL.Xvid.AC3-MAXX / Dubbing PL']
  );
  assert.deepEqual(results, []);
});

test('"The Guardian (2006)" is an exact match, with the matched text highlighted', () => {
  const [r] = match(['The Guardian (2006) Patrol 720p'], ['Patrol / The Guardian (2006) PL.720p.BluRay.x264-GRP']);
  assert.equal(r.tier, 'exact');
  assert.equal(r.score, 1);
  assert.equal(r.title, 'The Guardian');
  assert.equal(r.altTitle, 'Patrol');
  assert.equal(r.year, '2006');
  assert.equal(r.tab, 'Movies');
  assert.equal(r.note, null);
  assert.equal(highlighted(r), 'Patrol / [The Guardian (2006)] PL.720p.BluRay.x264-GRP');
});

test('a translated title alone never matches', () => {
  assert.deepEqual(match(['A Street Cat Named Bob (2016) Kot Bob i ja 1080p'], ['Kot Bob i ja (2016) - recenzja']), []);
});

// ---------- exact ----------

test('exact: release-name style text', () => {
  const [r] = match(['A Street Cat Named Bob (2016) Kot Bob i ja'], ['A.Street.Cat.Named.Bob.2016.1080p.WEB-DL']);
  assert.equal(r.tier, 'exact');
  assert.equal(r.snippet.match, 'A.Street.Cat.Named.Bob.2016');
});

test('exact: a remake with a different year does not match', () => {
  assert.deepEqual(match(['The Guardian (2006)'], ['The Guardian (2018) remake']), []);
});

test('exact: the title must be whole words (a plural is only a fuzzy near-miss)', () => {
  const [r] = match(['The Guardian (2006)'], ['The Guardians (2006)']);
  assert.equal(r.tier, 'fuzzy');
  assert.equal(r.snippet.match, 'The Guardians');
});

// ---------- partial ----------

test('partial: the title with its year a few words away', () => {
  const [r] = match(['The Guardian (2006)'], ['The Guardian - Patrol - drama, 2006']);
  assert.equal(r.tier, 'partial');
  assert.equal(r.score, 0.85);
  assert.equal(r.note, 'year nearby');
  assert.equal(r.snippet.match, 'The Guardian');
});

test('partial: a year one off counts with a lower score and a note', () => {
  const [r] = match(['The Guardian (2006)'], ['The Guardian - Patrol - 2007']);
  assert.equal(r.tier, 'partial');
  assert.equal(r.score, 0.8);
  assert.equal(r.note, 'page says 2007');
});

test('partial: prefers the exact year when two years are equally close', () => {
  const [r] = match(['The Guardian (2006)'], ['2007 Patrol: The Guardian, Patrol 2006']);
  assert.equal(r.tier, 'partial');
  assert.equal(r.note, 'year nearby');
});

test('partial: a year more than eight words away does not count', () => {
  assert.deepEqual(match(['The Guardian (2006)'], ['The Guardian a b c d e f g h i 2006']), []);
});

test('partial: a title directly followed by a different year is a different film', () => {
  assert.deepEqual(match(['The Guardian (2006)'], ['The Guardian 2018 was inspired by a 2006 story']), []);
});

test('partial: also checks a title occurrence before the year', () => {
  const [r] = match(['The Guardian (2006)'], ['2006: The Guardian, Patrol']);
  assert.equal(r.tier, 'partial');
});

test('partial: single-word titles never match as partial', () => {
  assert.deepEqual(match(['Frozen (2013)'], ['Frozen planet tour, see you in 2013']), []);
  assert.equal(match(['Frozen (2013)'], ['Frozen (2013) 1080p'])[0].tier, 'exact');
});

// ---------- fuzzy ----------

test('fuzzy: a typo in a noisy listing row', () => {
  const [r] = match(['American History X (1998) Więzień nienawiści PL'],
    ['Więzień nienawiści / American Histroy X (1998) PL.1080p.BluRay.x264']);
  assert.equal(r.tier, 'fuzzy');
  assert.ok(r.score >= 0.8 && r.score < 1, String(r.score));
  assert.equal(r.note, 'similar title');
  assert.equal(r.snippet.match, 'American Histroy X');
});

test('fuzzy: joined words', () => {
  const [r] = match(['After Earth (2013) 1000 lat po Ziemi'], ['AfterEarth 2013 720p']);
  assert.equal(r.tier, 'fuzzy');
});

test('fuzzy: split words in a one-word title', () => {
  const [r] = match(['Spiderman (2002)'], ['Spider-Man (2002) 1080p']);
  assert.equal(r.tier, 'fuzzy');
});

test('fuzzy: needs the year (or one off) right next to the title by default', () => {
  assert.deepEqual(match(['American History X (1998)'], ['American Histroy X 1080p']), []);
  assert.deepEqual(match(['American History X (1998)'], ['American Histroy X - drama, 1998']), []);
  const [r] = match(['American History X (1998)'], ['American Histroy X (1999)']);
  assert.equal(r.tier, 'fuzzy');
  assert.equal(r.note, 'similar title, page says 1999');
});

test('fuzzy: a "*" pattern lets the year be a few words away', () => {
  const [r] = match(['American History X (1998)'], ['American Histroy X - drama, 1998'], { pattern: '{title} * {year}' });
  assert.equal(r.tier, 'fuzzy');
});

test('fuzzy: near-misses inside longer titles do not count', () => {
  assert.deepEqual(match(['Dead Man (1995)'], ["Dead Man's Island (1996)"]), []);
  assert.deepEqual(match(['ParaNorman (2012)'], ['Paranormal Activity 3 (2011)']), []);
});

test('fuzzy: a title directly followed by a different year is a different film', () => {
  assert.deepEqual(match(['American History X (1998)'], ['American Histroy X 1975 (1998)'], { pattern: '{title} * {year}' }), []);
});

test('fuzzy: every number in the title must be present', () => {
  assert.deepEqual(match(['American Pie 2 (2001)'], ['American Piee (2001)']), []);
});

test('fuzzy: short titles (under 8 characters) are never fuzzy-matched', () => {
  assert.deepEqual(match(['Hamlet (1990)'], ['Hamlte (1990)']), []);
});

test('fuzzy: verbatim text is left to the exact and partial rules', () => {
  // "Frozen" verbatim next to the wrong year: not exact, not partial (one word), and not fuzzy.
  assert.deepEqual(match(['Frozen River (2008)'], ['Frozen River 1999 something 2008']), []);
});

test('fuzzy: long titles (over 32 characters) work too', () => {
  const [r] = match(['The Englishman Who Went Up a Hill But Came Down a Mountain (1995)'],
    ['The Englishman Who Went Up a Hil But Came Down a Mountain (1995)']);
  assert.equal(r.tier, 'fuzzy');
});

test('fuzzy: the threshold decides how close is close enough', () => {
  const lines = ['American History X (1998)'];
  const page = ['Amerikan Histori X (1998)'];
  assert.deepEqual(match(lines, page, { threshold: 0.9 }), []);
  assert.equal(match(lines, page, { threshold: 0.75 })[0].tier, 'fuzzy');
});

test('fuzzy: a title found only through a misspelt word in a year-free list', () => {
  const [r] = match(['American History X'], ['Watch American Histroy X online'], { pattern: '{title}' });
  assert.equal(r.tier, 'fuzzy');
});

// ---------- short titles ----------

test('short titles only match as "title year"', () => {
  assert.equal(match(['Heat (1995) Gorączka'], ['Heat (1995) - Al Pacino'])[0].tier, 'exact');
  assert.deepEqual(match(['Heat (1995)'], ['Heat wave hits Chicago in 1995']), []);
  assert.deepEqual(match(['Heat (1995)'], ['Heat (1995)'], { pattern: '{title}' }).length, 1);
  assert.deepEqual(match(['Heat (1995)'], ['Heat wave'], { pattern: '{title}' }), []);
  assert.deepEqual(match(['Heat'], ['Heat (1995)']), []);
});

test('short titles follow a year-first pattern', () => {
  assert.equal(match(['Heat (1995)'], ['1995 Heat'], { pattern: '{year} {title}' })[0].tier, 'exact');
});

test('titles without letters or digits are ignored', () => {
  const compiled = m.compileDataset([{ raw: '---', title: '---', year: '2001', altTitle: null, tab: null }]);
  assert.deepEqual(m.matchBlocks(compiled, [{ i: 0, text: '--- 2001' }]), []);
});

test('titles that can never be found are counted, for the log', () => {
  const lines = ['The Guardian (2006)', 'Heat', 'Сталкер (1979)', 'Up (2009)'];
  // "Heat" is too short without a year, and "Сталкер" has no Latin letters.
  assert.equal(m.compileDataset(parseLines(lines)).unmatchable, 2);
});

// ---------- patterns without a year ----------

test('a pattern without {year} matches the title anywhere and ignores years', () => {
  const [r] = match(['The Guardian (2006)'], ['Read The Guardian (2018) review'], { pattern: '{title}' });
  assert.equal(r.tier, 'exact');
});

test('an invalid pattern falls back to the default', () => {
  const compiled = m.compileDataset(parseLines(['The Guardian (2006)']), { pattern: '{nope}' });
  assert.equal(compiled.pattern.source, '{title} ({year})');
});

// ---------- one result per entry, the best one ----------

test('a longer title wins over a shorter one it contains', () => {
  const lines = ['American Pie (1999)', 'American Pie 2 (2001)'];
  const results = match(lines, ['American Pie 2 (2001) 720p'], { pattern: '{title}' });
  assert.deepEqual(results.map((r) => r.title), ['American Pie 2']);
});

test('both titles are kept when both really appear', () => {
  const results = match(['American Pie (1999)', 'American Pie 2 (2001)'], ['American Pie (1999) and American Pie 2 (2001) box set']);
  assert.deepEqual(results.map((r) => r.title).sort(), ['American Pie', 'American Pie 2']);
});

test('the same title in two tabs is reported twice', () => {
  const compiled = m.compileDataset([
    ...parseLines(['The Guardian (2006)'], 'Movies'),
    ...parseLines(['The Guardian (2006)'], 'Archive')
  ]);
  const results = m.matchBlocks(compiled, [{ i: 0, text: 'The Guardian (2006)' }]);
  assert.deepEqual(results.map((r) => r.tab).sort(), ['Archive', 'Movies']);
});

test('each entry is reported once, from the smallest matching block', () => {
  const results = match(['The Guardian (2006)'], [
    'Top picks: The Guardian (2006) and many more titles in this long container block',
    'The Guardian (2006)'
  ]);
  assert.equal(results.length, 1);
  assert.equal(results[0].blockIndex, 1);
});

test('a better tier in a later block replaces an earlier, weaker match', () => {
  const results = match(['The Guardian (2006)'], ['The Guardian - Patrol - 2006', 'The Guardian (2006)']);
  assert.equal(results.length, 1);
  assert.equal(results[0].tier, 'exact');
  assert.equal(results[0].blockIndex, 1);
});

test('a better fuzzy match in a later block replaces a weaker one', () => {
  // Two edits (0.89) in the first block, one edit (0.94) in the second.
  const results = match(['American History X (1998)'], ['Amerikan Histori X (1998)', 'American Histry X (1998)'], { threshold: 0.75 });
  assert.equal(results.length, 1);
  assert.equal(results[0].blockIndex, 1);
});

test('results are sorted by tier, score, then title', () => {
  const results = match(
    ['Zulu (1964)', 'Alien (1979)', 'The Guardian (2006)', 'American History X (1998)'],
    ['Zulu (1964)', 'Alien (1979)', 'The Guardian - Patrol - 2006', 'American Histroy X (1998)']
  );
  assert.deepEqual(results.map((r) => r.tier), ['exact', 'exact', 'partial', 'fuzzy']);
  assert.deepEqual(results.slice(0, 2).map((r) => r.title), ['Alien', 'Zulu']);
  const groups = m.groupByTier(results);
  assert.deepEqual([groups.exact.length, groups.partial.length, groups.fuzzy.length], [2, 1, 1]);
});

test('empty input gives no results', () => {
  assert.deepEqual(match([], ['The Guardian (2006)']), []);
  assert.deepEqual(match(['The Guardian (2006)'], []), []);
  assert.deepEqual(match(['The Guardian (2006)'], ['', '   ', '---']), []);
});

// ---------- snippets ----------

test('long blocks are shortened around the match, at word boundaries', () => {
  const before = 'lorem ipsum dolor sit amet '.repeat(5);
  const after = ' consectetur adipiscing elit sed do'.repeat(5);
  const [r] = match(['The Guardian (2006)'], [before + 'The Guardian (2006)' + after]);
  assert.ok(r.snippet.before.startsWith('…'));
  assert.ok(r.snippet.after.endsWith('…'));
  assert.equal(r.snippet.match, 'The Guardian (2006)');
  assert.ok(r.snippet.before.length <= 62);
});

test('a highlight includes the closing square bracket of the year', () => {
  const [r] = match(['The Guardian (2006)'], ['The Guardian [2006] x']);
  assert.equal(r.snippet.match, 'The Guardian [2006]');
});

// ---------- helpers ----------

test('clampThreshold', () => {
  assert.equal(m.clampThreshold(undefined), m.DEFAULT_FUZZY_THRESHOLD);
  assert.equal(m.clampThreshold(null), m.DEFAULT_FUZZY_THRESHOLD);
  assert.equal(m.clampThreshold(''), m.DEFAULT_FUZZY_THRESHOLD);
  assert.equal(m.clampThreshold('abc'), m.DEFAULT_FUZZY_THRESHOLD);
  assert.equal(m.clampThreshold(0.1), m.MIN_FUZZY_THRESHOLD);
  assert.equal(m.clampThreshold(3), 1);
  assert.equal(m.clampThreshold('0.85'), 0.85);
});

test('matchBlocks works without options', () => {
  const compiled = m.compileDataset(parseLines(['The Guardian (2006)']));
  assert.equal(m.matchBlocks(compiled, [{ i: 0, text: 'The Guardian (2006)' }]).length, 1);
});

test('indexOfWord only matches whole words', () => {
  assert.equal(m.indexOfWord('cars 2006', 'cars'), 0);
  assert.equal(m.indexOfWord('cars2 2006 cars', 'cars'), 11);
  assert.equal(m.indexOfWord('cars', ''), -1);
  assert.equal(m.indexOfWord('the piety of pie', 'pie'), 13);
  assert.equal(m.indexOfWord('piety', 'pie'), -1);
});

test('levenshtein stops early once the limit is exceeded', () => {
  assert.equal(m.levenshtein('kitten', 'sitting', 5), 3);
  assert.equal(m.levenshtein('kitten', 'sitting', 1), 2);
  assert.equal(m.levenshtein('a', 'abcdef', 2), 3);
  assert.equal(m.levenshtein('', 'abc', 5), 3);
  assert.equal(m.levenshtein('abc', '', 5), 3);
  assert.equal(m.levenshtein('x'.repeat(40), 'x'.repeat(40) + 'y', 3), 1);
  // Longer than the initial row buffers: they grow.
  assert.equal(m.levenshtein('a'.repeat(150), 'a'.repeat(149) + 'b', 5), 1);
  assert.equal(m.levenshtein('abc', 'abd', 5), 1);
});

test('the bit-parallel distance agrees with the classic one', () => {
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const alphabet = 'abcde xyz';
  const word = (len) => Array.from({ length: len }, () => alphabet[Math.floor(rnd() * alphabet.length)]).join('');
  for (let i = 0; i < 500; i++) {
    const a = word(1 + Math.floor(rnd() * 32));
    const b = word(Math.floor(rnd() * 40));
    const text = 'pre ' + b + ' post';
    const fast = m.myersDistance(m.buildPeq(a), a.length, text, 4, 4 + b.length);
    assert.equal(fast, m.levenshtein(a, b, 100), `${a} / ${b}`);
  }
});

test('the bit-parallel distance ignores characters outside ASCII', () => {
  assert.equal(m.myersDistance(m.buildPeq('abc'), 3, 'aéc', 0, 3), 1);
});

test('title slices always have at least two characters (the pigeonhole filter relies on it)', () => {
  for (let len = m.FUZZY_MIN_TITLE_LEN; len <= 200; len++) {
    const title = 'x'.repeat(len);
    for (let t = m.MIN_FUZZY_THRESHOLD; t <= 1.0001; t += 0.01) {
      const slices = m.sliceTitle(title, Math.min(1, t));
      assert.equal(slices.map((s) => s.text).join(''), title);
      for (const s of slices) assert.ok(s.text.length >= 2, `len ${len} threshold ${t}`);
    }
  }
});

test('a dataset of 3,000 titles against a 600-block page stays fast', () => {
  const words = 'night day dark love man story house lost city blue red road dream river stone fire king queen war peace'.split(' ');
  let seed = 3;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const pick = () => words[Math.floor(rnd() * words.length)] + Math.floor(rnd() * 50);
  const lines = Array.from({ length: 3000 }, () => `${pick()} ${pick()} (${1950 + Math.floor(rnd() * 75)})`);
  const page = Array.from({ length: 600 }, () => `Polski tytuł / ${pick()} ${pick()} (${1950 + Math.floor(rnd() * 75)}) 1080p`);
  const started = Date.now();
  match(lines, page);
  assert.ok(Date.now() - started < 3000, 'took ' + (Date.now() - started) + ' ms');
});
