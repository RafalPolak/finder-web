// Keeps tests/testpage/movies.html honest: the page says, row by row, what
// FinderWeb should report. Extract its text with the real content script,
// match it against the list in its text box, and compare.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { JSDOM } = require('jsdom');
const content = require('../shared/content.js');
const { parseLines } = require('../shared/lib/parse.js');
const { compileDataset, matchBlocks } = require('../shared/lib/match.js');

const PAGE = fileURLToPath(new URL('./testpage/movies.html', import.meta.url));

test('the manual test page produces exactly the results it describes', async () => {
  const dom = await JSDOM.fromFile(PAGE);
  dom.window.Element.prototype.getBoundingClientRect = () => ({ width: 100, height: 20 });
  const doc = dom.window.document;

  const entries = parseLines(doc.getElementById('fw-list').value.split('\n'), 'Manual');
  assert.equal(entries.length, 11);
  const { blocks } = content.createContentApi(doc, dom.window).extract();
  const results = matchBlocks(compileDataset(entries), blocks);

  const rows = [...doc.querySelectorAll('[data-expect]')];
  const expected = rows
    .filter((row) => row.dataset.expect !== 'none')
    .map((row) => `${row.dataset.expect}: ${row.dataset.title}`)
    .sort();
  assert.deepEqual(results.map((r) => `${r.tier}: ${r.title}`).sort(), expected);

  for (const r of results) {
    const row = rows.find((el) => el.dataset.title === r.title);
    assert.ok(row.textContent.includes(r.snippet.match), `${r.title} was found in its own row`);
  }
});
