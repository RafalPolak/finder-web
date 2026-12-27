// End-to-end smoke test: load panel/panel.html the way the browser does (real
// <script> tags, in order, no CommonJS), with a fake extension API, and check
// that the panel starts and can scan. Runs on the source folder (shared/) and
// on both built extension folders.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { JSDOM, VirtualConsole } = require('jsdom');
const { createFakeApi } = require('./helpers/fake-api.cjs');

/** Load <folder>/panel/panel.html with the fake API as `globalName`, and wait until the panel has started. */
async function loadPanel(folder, globalName) {
  const logged = { info: [], warn: [], error: [], jsdomError: [] };
  const virtualConsole = new VirtualConsole();
  for (const level of Object.keys(logged)) virtualConsole.on(level, (text) => logged[level].push(String(text)));
  const api = createFakeApi({ pageBlocks: ['Patrol / The Guardian (2006) PL.720p'] });
  const file = fileURLToPath(new URL(`../${folder}/panel/panel.html`, import.meta.url));
  const dom = await JSDOM.fromFile(file, {
    runScripts: 'dangerously',
    resources: 'usable',
    virtualConsole,
    beforeParse(window) {
      window[globalName] = api;
    }
  });
  await new Promise((resolve) => dom.window.addEventListener('load', resolve));
  // The panel starts on DOMContentLoaded and finishes asynchronously; wait for its preset buttons.
  await waitFor(() => dom.window.document.querySelectorAll('.fw-chip').length === 3);
  return { dom, api, logged, $: (id) => dom.window.document.getElementById(id) };
}

/** Poll until condition() is true; the panel works asynchronously and has no "finished" event. */
async function waitFor(condition, timeoutMs = 2000) {
  const started = Date.now();
  while (!condition()) {
    if (Date.now() - started > timeoutMs) throw new Error('timed out waiting for the panel');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

for (const [folder, globalName] of [['shared', 'chrome'], ['chrome', 'chrome'], ['firefox', 'browser']]) {
  test(`${folder}/panel/panel.html starts in a browser-like page and finds a title`, async () => {
    const { dom, api, logged, $ } = await loadPanel(folder, globalName);
    const w = dom.window;
    assert.equal(typeof w.XLSX.read, 'function', 'SheetJS loaded');
    assert.equal(w.FinderWeb.api, api, 'compat.js picked the extension API');
    for (const name of ['normalizeText', 'parseLine', 'parsePattern', 'compileDataset', 'loadFromSheetUrl', 'getSettings']) {
      assert.equal(typeof w.FinderWeb[name], 'function', name);
    }
    assert.equal(w.document.querySelectorAll('.fw-chip').length, 3, 'panel booted');

    $('manualListInput').value = 'The Guardian (2006) Patrol 720p';
    $('loadManualBtn').click();
    await waitFor(() => $('statusLine').textContent.startsWith('1 title from'));
    $('scanBtn').click();
    await waitFor(() => $('countExact').textContent === '1');
    assert.equal(api.calls.filter((c) => c[0] === 'executeScript').length, 2);

    assert.equal(logged.info[0], '[FinderWeb] panel: Panel starting version=9.9.9');
    assert.ok(logged.info.some((l) => l.startsWith('[FinderWeb] panel: Page matched blocks=1 exact=1 ')), 'the scan is in the page console');
    assert.deepEqual([...logged.warn, ...logged.error, ...logged.jsdomError], [], 'no script errors');
    dom.window.close();
  });
}
