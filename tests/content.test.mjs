// The page side: reading visible text as blocks, and showing a match on the page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const { JSDOM } = require('jsdom');
const content = require('../shared/content.js');

const CONTENT_PATH = fileURLToPath(new URL('../shared/content.js', import.meta.url));

/** A jsdom page where every element has a size, unless it carries data-zero. */
function page(body, options = {}) {
  const dom = new JSDOM(`<!doctype html><html><head><title>Listing</title></head><body>${body}</body></html>`, {
    url: 'https://example.com/movies',
    ...options
  });
  dom.window.Element.prototype.getBoundingClientRect = function () {
    return this.hasAttribute('data-zero') ? { width: 0, height: 0 } : { width: 100, height: 20 };
  };
  return dom;
}

/** The block texts of an extract() result. */
function texts(result) {
  // Array.from: blocks built inside a jsdom page belong to another realm.
  return Array.from(result.blocks, (b) => b.text);
}

test('collectText puts spaces between block elements of minified markup', () => {
  const dom = page('<div id="row"><div>The Guardian</div><div>2006</div><td>x</td></div>');
  assert.equal(content.collectText(dom.window.document.getElementById('row'), 300), 'The Guardian 2006 x');
});

test('collectText keeps inline pieces of one word together', () => {
  const dom = page('<p id="p"><b>Guard</b>ian <i>(2006)</i></p>');
  assert.equal(content.collectText(dom.window.document.getElementById('p'), 300), 'Guardian (2006)');
});

test('collectText includes image alt text and skips scripts, styles, form fields and hidden parts', () => {
  const dom = page('<div id="d"><img alt="The Guardian (2006)"><img src="x.png"><script>var no = 1;</script>' +
    '<style>.no{}</style><span hidden>secret</span><svg><text>svg text</text></svg>' +
    '<textarea>Heat (1995)</textarea><select><option>Alien (1979)</option></select> visible</div>');
  assert.equal(content.collectText(dom.window.document.getElementById('d'), 300), 'The Guardian (2006) visible');
});

test('collectText collapses whitespace and cuts at the limit', () => {
  const dom = page('<p id="p">  a   b\n\n c  </p><p id="long">' + 'word '.repeat(100) + '</p>');
  assert.equal(content.collectText(dom.window.document.getElementById('p'), 300), 'a b c');
  assert.equal(content.collectText(dom.window.document.getElementById('long'), 20), 'word word word word');
});

test('isVisible honours CSS and size', () => {
  const dom = page('<div id="a">a</div><div id="b" style="display:none">b</div><div id="c" style="visibility:hidden">c</div>' +
    '<div id="d" style="opacity:0">d</div><div id="e" data-zero>e</div><div id="f" style="display:contents" data-zero>f</div>' +
    '<div id="g" style="visibility:collapse">g</div>');
  const visible = (id) => content.isVisible(dom.window.document.getElementById(id), dom.window);
  assert.deepEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(visible), [true, false, false, false, false, true, false]);
});

test('extract returns one block per visible candidate element, without duplicates', () => {
  const dom = page(`
    <table><tr><td><a href="#">The Guardian</a></td><td>2006</td></tr></table>
    <ul><li>Same text</li><li>Same text</li></ul>
    <div style="display:none"><p>Hidden row (2001)</p></div>
    <p data-zero>Zero size</p>
    <p>x</p>
    <section hidden><p>Hidden section</p></section>`);
  const api = content.createContentApi(dom.window.document, dom.window);
  const result = api.extract();
  assert.deepEqual(texts(result), ['The Guardian 2006', 'The Guardian', '2006', 'Same text']);
  assert.deepEqual(result.blocks.map((b) => b.i), [0, 1, 2, 3]);
  assert.equal(result.url, 'https://example.com/movies');
  assert.equal(result.title, 'Listing');
});

test('extract stops at maxBlocks and shortens long blocks', () => {
  const dom = page('<p>one block</p><p>two block</p><p>three block</p>');
  const api = content.createContentApi(dom.window.document, dom.window, { maxBlocks: 2, maxBlockLength: 5 });
  const result = api.extract();
  assert.deepEqual(texts(result), ['one', 'block']);
  assert.equal(result.complete, false, 'the panel is told that text was left out');
});

test('extract reports a page that was read completely, with numbers for the log', () => {
  const dom = page('<p>The Guardian (2006)</p><p>Heat (1995)</p>');
  const result = content.createContentApi(dom.window.document, dom.window).extract();
  assert.equal(result.complete, true);
  assert.equal(result.stats.elements, 2);
  assert.equal(typeof result.stats.ms, 'number');
});

test('a text exactly at the block limit does not count as left out', () => {
  const dom = page('<p>one</p><p>two</p>');
  const result = content.createContentApi(dom.window.document, dom.window, { maxBlocks: 2 }).extract();
  assert.equal(result.blocks.length, 2);
  assert.equal(result.complete, true);
});

// ---------- long and indented text ----------

test('indentation in the page source does not use up the block length', () => {
  const indent = '\n' + ' '.repeat(80);
  const dom = page(`<table><tr>${indent}<td>${indent}The Guardian${indent}</td>${indent}<td>${indent}Drama${indent}</td>${indent}<td>2006</td></tr></table>`);
  const result = content.createContentApi(dom.window.document, dom.window).extract();
  assert.ok(texts(result).includes('The Guardian Drama 2006'), 'the row keeps title and year together');
});

test('text far into a long paragraph or a <br> list is read', () => {
  const films = Array.from({ length: 60 }, (_, i) => `Some Film ${i} (${1950 + i})`);
  for (const body of [`<p>${films.join(', ')}, The Guardian (2006)</p>`, `<div>${films.join('<br>')}<br>The Guardian (2006)</div>`]) {
    const dom = page(body);
    const result = content.createContentApi(dom.window.document, dom.window).extract();
    assert.ok(texts(result).some((t) => t.includes('The Guardian (2006)')));
    assert.ok(texts(result).every((t) => t.length <= 300));
    for (const film of films) assert.ok(texts(result).some((t) => t.includes(film)), film);
  }
});

test('text directly in the body, in <pre> and in <blockquote> is read', () => {
  const dom = page('Loose text (2001)<br><pre>The Guardian (2006)\nHeat (1995)</pre><blockquote>Alien (1979)</blockquote>');
  const result = content.createContentApi(dom.window.document, dom.window).extract();
  assert.deepEqual(texts(result), ['Loose text (2001)', 'The Guardian (2006) Heat (1995)', 'Alien (1979)']);
});

test('a long container does not repeat the text of the blocks inside it', () => {
  const dom = page('<div id="all">Intro ' + Array.from({ length: 50 }, (_, i) => `<p>Paragraph number ${i}</p>`).join('') + '</div>');
  const result = content.createContentApi(dom.window.document, dom.window).extract();
  // The shortened container, its own text, and the 50 paragraphs.
  assert.equal(result.blocks.length, 52);
  assert.equal(result.blocks[1].text, 'Intro');
});

test('every block-level element that can hold text yields blocks, so no text falls between them', () => {
  const structureOnly = ['TABLE', 'TBODY', 'THEAD', 'TFOOT', 'UL', 'OL', 'DL', 'BR', 'HR'];
  for (const tag of Object.keys(content.BREAK_TAGS)) {
    assert.ok(content.CANDIDATE_TAGS[tag] || structureOnly.includes(tag), tag);
  }
});

test('cutAtWord never cuts a word in half, unless there is only one', () => {
  assert.equal(content.cutAtWord('The Guardians', 13), 'The Guardians');
  assert.equal(content.cutAtWord('The Guardians', 12), 'The');
  assert.equal(content.cutAtWord('The Guardian (2006)', 12), 'The Guardian');
  assert.equal(content.cutAtWord('Abcdefgh', 3), 'Abc');
});

test('splitText covers the whole text in overlapping pieces, and always ends', () => {
  const words = Array.from({ length: 200 }, (_, i) => 'w' + i);
  const pieces = content.splitText(words.join(' '), 60, 20);
  assert.ok(pieces.every((p) => p.length <= 60));
  assert.deepEqual([...new Set(pieces.join(' ').split(' '))], words, 'no word is lost');
  for (let i = 0; i < words.length - 1; i++) {
    assert.ok(pieces.some((p) => ` ${p} `.includes(` ${words[i]} ${words[i + 1]} `)), `words ${i} and ${i + 1} are together in a piece`);
  }

  // One endless word, alone, at the end and in the middle.
  const endless = 'x'.repeat(150);
  assert.equal(content.splitText(endless, 60, 20).join(''), endless);
  assert.equal(content.splitText('ab ' + endless, 60, 20).join(''), 'ab' + endless);
  assert.equal(content.splitText(endless + ' ab', 60, 20).at(-1), 'x'.repeat(30) + ' ab');
  assert.deepEqual(content.splitText('', 60, 20), []);
});

// ---------- hidden text ----------

test('text hidden by CSS is not part of the blocks around it', () => {
  const dom = page('<div>Menu <span style="display:none">The Guardian (2006)</span></div>' +
    '<p>Tip <span style="visibility:hidden">Heat (1995) <b style="visibility:visible">Alien (1979)</b></span></p>' +
    '<p>Poster <img style="display:none" alt="Up (2009)"></p>');
  const result = content.createContentApi(dom.window.document, dom.window).extract();
  assert.deepEqual(texts(result), ['Menu', 'Tip Alien (1979)', 'Alien (1979)', 'Poster']);
});

test('extract copes with a document without a body', () => {
  const dom = page('');
  dom.window.document.documentElement.removeChild(dom.window.document.body);
  const api = content.createContentApi(dom.window.document, dom.window);
  assert.deepEqual(api.extract().blocks, []);
});

test('reveal scrolls to a block, flashes it, then restores the outline', async () => {
  const dom = page('<p id="p" style="outline: 1px dotted red">The Guardian (2006)</p>');
  const scrolled = [];
  dom.window.Element.prototype.scrollIntoView = function (opts) { scrolled.push([this.id, opts.block]); };
  const api = content.createContentApi(dom.window.document, dom.window, { flashMs: 5 });
  api.extract();
  assert.deepEqual(api.reveal(0), { ok: true });
  const el = dom.window.document.getElementById('p');
  assert.deepEqual(scrolled, [['p', 'center']]);
  assert.equal(el.style.outlineOffset, '2px');
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(el.style.outline, '1px dotted red');
  assert.equal(el.style.outlineOffset, '');
});

test('clicking a result again while its outline still shows does not leave the outline behind', async () => {
  const dom = page('<p id="a" style="outline: 1px dotted red">The Guardian (2006)</p><p id="b">Heat (1995)</p>');
  const outline = (id) => dom.window.document.getElementById(id).style.outline;
  const api = content.createContentApi(dom.window.document, dom.window, { flashMs: 20 });
  api.extract();
  api.reveal(0);
  api.reveal(0);
  api.reveal(1);
  assert.equal(outline('a'), '1px dotted red', 'only one block is outlined at a time');
  assert.match(outline('b'), /^3px solid/);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(outline('a'), '1px dotted red');
  assert.equal(outline('b'), '');
});

test('reveal works where scrollIntoView is missing, and fails for unknown or removed blocks', () => {
  const dom = page('<p id="p">The Guardian (2006)</p>');
  delete dom.window.Element.prototype.scrollIntoView;
  const api = content.createContentApi(dom.window.document, dom.window, { flashMs: 1 });
  assert.deepEqual(api.reveal(0), { ok: false });
  api.extract();
  assert.deepEqual(api.reveal(0), { ok: true });
  assert.deepEqual(api.reveal(5), { ok: false });
  dom.window.document.getElementById('p').remove();
  assert.deepEqual(api.reveal(0), { ok: false });
});

test('in a page, the script installs globalThis.__finderweb once', () => {
  const dom = page('<p>The Guardian (2006)</p>', { runScripts: 'outside-only' });
  const context = dom.getInternalVMContext();
  const script = new vm.Script(readFileSync(CONTENT_PATH, 'utf8'), { filename: pathToFileURL(CONTENT_PATH).href });
  script.runInContext(context);
  const installed = dom.window.__finderweb;
  assert.equal(typeof installed.extract, 'function');
  assert.deepEqual(texts(installed.extract()), ['The Guardian (2006)']);

  script.runInContext(context);
  assert.equal(dom.window.__finderweb, installed);
});
