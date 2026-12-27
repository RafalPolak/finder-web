// Reading a list line: title, year, translated title, and what is removed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { MAX_LINE_LENGTH, parseLine, parseLines, stripNoise, stripTrailingNotes, cleanTitle, cleanAltTitle } =
  require('../shared/lib/parse.js');

test('the English title is the text before the year; the rest is display-only', () => {
  const entry = parseLine('The Guardian (2006) Patrol 720p', 'Movies');
  assert.deepEqual(entry, {
    raw: 'The Guardian (2006) Patrol 720p',
    title: 'The Guardian',
    altTitle: 'Patrol',
    year: '2006',
    tab: 'Movies'
  });
});

test('parses every sample line from the original request', () => {
  const cases = [
    ['100 Rifles (1969) 100 karabinów 480p PL', '100 Rifles', '1969', '100 karabinów'],
    ['A Street Cat Named Bob (2016) Kot Bob i ja 1080p', 'A Street Cat Named Bob', '2016', 'Kot Bob i ja'],
    ['After Earth (2013) 1000 lat po Ziemi 720p', 'After Earth', '2013', '1000 lat po Ziemi'],
    ['American Cyborg Steel Warrior (1993) Amerykański cyborg PL', 'American Cyborg Steel Warrior', '1993', 'Amerykański cyborg'],
    ['American History X (1998) Więzień nienawiści PL', 'American History X', '1998', 'Więzień nienawiści'],
    ['American Pie (1999) PL (do usuniecia)', 'American Pie', '1999', null],
    ['American Pie 2 (2001) PL (do usuniecia)', 'American Pie 2', '2001', null],
    ['American Pie 3 Weeding (2003) PL (do usuniecia)', 'American Pie 3 Weeding', '2003', null],
    ['American Pie 4 Vacation (2005) PL (do usuniecia)', 'American Pie 4 Vacation', '2005', null],
    ['American Pie 5 Naked Mile (2006) PL (do usuniecia)', 'American Pie 5 Naked Mile', '2006', null],
    ['American Pie 7 Book of Love (2009) PL (do usuniecia)', 'American Pie 7 Book of Love', '2009', null],
    ['American Pie 8 Reunion (2012) 480p PL (do usuniecia)', 'American Pie 8 Reunion', '2012', null]
  ];
  for (const [line, title, year, altTitle] of cases) {
    const entry = parseLine(line, 'Movies');
    assert.equal(entry.title, title, line);
    assert.equal(entry.year, year, line);
    assert.equal(entry.altTitle, altTitle, line);
    assert.equal(entry.raw, line);
  }
});

test('accepts a year in square brackets and only uses the first year', () => {
  assert.equal(parseLine('The Guardian [2006] Patrol').year, '2006');
  const entry = parseLine('Blade Runner (1982) Final Cut (2007)');
  assert.equal(entry.title, 'Blade Runner');
  assert.equal(entry.year, '1982');
});

test('turns catalogue-style "Guardian, The" into "The Guardian"', () => {
  assert.equal(parseLine('Guardian, The (2006)').title, 'The Guardian');
  assert.equal(parseLine('Good, the Bad and the Ugly, The (1966)').title, 'The Good, the Bad and the Ugly');
  assert.equal(parseLine('Man Apart, a (2003)').title, 'A Man Apart');
});

test('a year at the very start puts the title after it', () => {
  const entry = parseLine('(2006) The Guardian (do usuniecia)');
  assert.equal(entry.title, 'The Guardian');
  assert.equal(entry.year, '2006');
  assert.equal(entry.altTitle, null);
});

test('keeps brackets that belong to the title itself', () => {
  assert.equal(parseLine('[REC] (2007) 720p').title, '[REC]');
  assert.equal(parseLine('[REC] 2 (2009)').title, '[REC] 2');
  assert.equal(parseLine('(500) Days of Summer (2009) 500 dni miłości').title, '(500) Days of Summer');
});

test('a line without a year becomes the title once tags and trailing notes are removed', () => {
  const entry = parseLine('Just A Title 1080p PL (do usuniecia)');
  assert.equal(entry.title, 'Just A Title');
  assert.equal(entry.year, null);
  assert.equal(entry.altTitle, null);
});

test('collapses whitespace inside the raw line', () => {
  assert.equal(parseLine('  The   Guardian  (2006) ').raw, 'The Guardian (2006)');
});

test('returns null for blank lines and lines that are only noise', () => {
  assert.equal(parseLine(''), null);
  assert.equal(parseLine('   '), null);
  assert.equal(parseLine(null), null);
  assert.equal(parseLine(undefined), null);
  assert.equal(parseLine('(2005) PL 720p'), null);
  assert.equal(parseLine('720p PL CD1'), null);
});

test('parseLines drops unusable lines and keeps the tab (null when not given)', () => {
  const entries = parseLines(['', 'American Pie (1999)', '   ', 'Cars (2006) 720p'], 'Tab1');
  assert.equal(entries.length, 2);
  assert.ok(entries.every((e) => e.tab === 'Tab1'));
  assert.equal(parseLines(['Cars (2006)'])[0].tab, null);
});

test('an absurdly long line is shortened instead of freezing the panel', () => {
  // Without the limit each of these takes seconds (a cell can hold 50,000 characters).
  const started = Date.now();
  for (const filler of ['('.repeat(50000), '[ '.repeat(25000), 'a' + '-'.repeat(49000) + 'b']) {
    const entry = parseLine('The Guardian (2006) ' + filler);
    assert.equal(entry.title, 'The Guardian');
    assert.ok(entry.raw.length <= MAX_LINE_LENGTH);
  }
  assert.ok(Date.now() - started < 1000, 'took ' + (Date.now() - started) + ' ms');
});

test('noise helpers', () => {
  assert.equal(stripNoise(' Patrol 720p PL (do usuniecia) [x] CD2 '), 'Patrol');
  assert.equal(stripTrailingNotes('Some Title (note) [another]'), 'Some Title');
  assert.equal(stripTrailingNotes('[REC]'), '[REC]');
  assert.equal(cleanTitle(' - The Guardian / '), 'The Guardian');
  assert.equal(cleanAltTitle(' / Patrol 720p (do usuniecia) '), 'Patrol');
});
