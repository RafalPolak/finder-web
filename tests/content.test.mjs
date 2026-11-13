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
  assert.equal(content.collectText(dom.window.document.getElementById('long'), 20).length, 20);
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
  assert.deepEqual(texts(api.extract()), ['one b', 'two b']);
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
