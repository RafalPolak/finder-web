// Shared test environment: the panel in jsdom with a fake API and manual timers,
// plus real .xlsx bytes and a fake fetch for the Google Sheet download.
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const lib = require('./lib.cjs');
const { createFakeApi } = require('./fake-api.cjs');
const { createFakeConsole } = require('./fake-console.cjs');
const { createPanel } = require('../../shared/panel/panel.js');
const XLSX = require('../../shared/vendor/xlsx.mini.min.js');

const ROOT = path.join(__dirname, '..', '..');
const PANEL_HTML = fs.readFileSync(path.join(ROOT, 'shared', 'panel', 'panel.html'), 'utf8');
const NOW = Date.parse('2026-10-03T12:00:00Z');

/** setTimeout/clearTimeout replacements whose callbacks run only when the test says so. */
function createTimers() {
  let next = 1;
  const pending = new Map();
  return {
    setTimeout: (fn, ms) => {
      const id = next++;
      pending.set(id, { fn, ms });
      return id;
    },
    clearTimeout: (id) => {
      pending.delete(id);
    },
    runAll() {
      const due = [...pending.values()];
      pending.clear();
      due.forEach((t) => t.fn());
      return due.length;
    },
    get size() {
      return pending.size;
    },
    delays() {
      return [...pending.values()].map((t) => t.ms);
    }
  };
}

/** Let pending promise chains settle. */
async function flush(rounds = 10) {
  for (let i = 0; i < rounds; i++) await new Promise((resolve) => setImmediate(resolve));
}

/** .xlsx bytes for {tabName: rows}. */
function workbookBytes(sheets) {
  const wb = XLSX.utils.book_new();
  for (const [name, rows] of Object.entries(sheets)) {
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), name);
  }
  return XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
}

/** fetch() stand-in that answers every request with `response` and records URLs and options. */
function fakeFetch(response) {
  const urls = [];
  const options = [];
  const fn = async (url, init) => {
    urls.push(url);
    options.push(init);
    if (response instanceof Error) throw response;
    return response;
  };
  fn.urls = urls;
  fn.options = options;
  return fn;
}

/** A successful download of these bytes. */
function okResponse(bytes) {
  return { ok: true, status: 200, arrayBuffer: async () => bytes };
}

/** A promise that waits until the test calls open(), to hold back a download or a page. */
function createGate() {
  let open;
  const wait = new Promise((resolve) => { open = resolve; });
  return { wait, open };
}

/** The panel in a fresh jsdom document, not booted yet. `log` records what it logs. */
function setupPanel(options = {}) {
  const dom = new JSDOM(PANEL_HTML);
  const api = options.api || createFakeApi(options.apiOptions);
  const timers = createTimers();
  const log = createFakeConsole();
  const panel = createPanel({
    document: dom.window.document,
    api,
    lib,
    XLSX,
    fetch: options.fetch,
    console: log,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    now: () => options.now ?? NOW
  });
  const $ = (id) => dom.window.document.getElementById(id);
  return { dom, window: dom.window, document: dom.window.document, $, api, panel, timers, log };
}

/** A stored dataset in the current format. */
function storedDataset(lines, meta = {}) {
  const entries = lib.parseLines(lines, meta.tab || 'Movies');
  return lib.makeDataset(entries, {
    source: 'manual',
    sourceUrl: null,
    loadedAt: NOW,
    tabCounts: { [meta.tab || 'Movies']: entries.length },
    ...meta
  });
}

module.exports = {
  ROOT,
  NOW,
  PANEL_HTML,
  XLSX,
  lib,
  createFakeApi,
  createFakeConsole,
  createGate,
  createTimers,
  flush,
  workbookBytes,
  fakeFetch,
  okResponse,
  setupPanel,
  storedDataset
};
