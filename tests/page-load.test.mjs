// End-to-end smoke test: load panel/panel.html the way the browser does (real
// <script> tags, in order, no CommonJS), with a fake extension API, and check
// that the panel starts and can scan. Runs on the source folder (shared/) and
// on both built extension folders.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { JSDOM } = require('jsdom');
const { createFakeApi } = require('./helpers/fake-api.cjs');

async function loadPanel(folder, globalName) {
  const api = createFakeApi({ pageBlocks: ['Patrol / The Guardian (2006) PL.720p'] });
  const file = fileURLToPath(new URL(`../${folder}/panel/panel.html`, import.meta.url));
  const dom = await JSDOM.fromFile(file, {
    runScripts: 'dangerously',
    resources: 'usable',
    beforeParse(window) {
      window[globalName] = api;
    }
  });
  await new Promise((resolve) => dom.window.addEventListener('load', resolve));
  // The panel starts on DOMContentLoaded and finishes asynchronously; wait for its preset buttons.
  await waitFor(() => dom.window.document.querySelectorAll('.fw-chip').length === 3);
  return { dom, api, $: (id) => dom.window.document.getElementById(id) };
}

async function waitFor(condition, timeoutMs = 2000) {
  const started = Date.now();
  while (!condition()) {
    if (Date.now() - started > timeoutMs) throw new Error('timed out waiting for the panel');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

for (const [folder, globalName] of [['shared', 'chrome'], ['chrome', 'chrome'], ['firefox', 'browser']]) {
  test(`${folder}/panel/panel.html starts in a browser-like page and finds a title`, async () => {
    const { dom, api, $ } = await loadPanel(folder, globalName);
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
    dom.window.close();
  });
}
