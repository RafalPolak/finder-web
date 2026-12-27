// Every flow of the panel, in jsdom with a fake extension API and timers the test controls.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { JSDOM } = require('jsdom');
const env = require('./helpers/env.cjs');
const panelModule = require('../shared/panel/panel.js');

const { lib, NOW, flush, setupPanel, storedDataset, workbookBytes, fakeFetch, okResponse, createFakeApi, createFakeConsole, createGate } = env;
const SHEET_URL = 'https://docs.google.com/spreadsheets/d/1AbCDefGhiXyz/edit';
const HOUR = 60 * 60 * 1000;

const PAGE = [
  'Psi Patrol i dinozaury / PAW Patrol: The Dino Movie (2026) PLDUB.1080p.AMZN.WEB-DL.Xvid.AC3-MAXX / Dubbing PL',
  'Patrol / The Guardian (2006) PL.720p.BluRay.x264-GRP',
  'Więzień nienawiści / American Histroy X (1998) PL.1080p'
];
const LIST = ['The Guardian (2006) Patrol 720p', 'American History X (1998) Więzień nienawiści PL'];

/** Panel with a stored list and the sample page in the active tab. */
function withList(options = {}) {
  const ctx = setupPanel({ apiOptions: { pageBlocks: PAGE, ...options.apiOptions }, fetch: options.fetch });
  ctx.api.store[lib.DATASET_KEY] = options.dataset || storedDataset(LIST);
  if (options.settings) ctx.api.store[lib.SETTINGS_KEY] = options.settings;
  return ctx;
}

/** What was injected into pages, in order. */
function executeCalls(api) {
  return api.calls.filter((c) => c[0] === 'executeScript').map((c) => c[1]);
}

/** Whether the panel shows an element. */
function visible(el) {
  return !el.hidden;
}

// ---------- start-up ----------

test('first start without a list', async () => {
  const { $, panel, api, document } = setupPanel();
  await panel.init();
  assert.equal($('statusLine').textContent, 'No list loaded yet.');
  assert.equal($('resultsEmpty').textContent, 'Load a list in Settings, then click Scan now.');
  assert.equal(visible($('permissionBanner')), false);
  assert.deepEqual([...document.querySelectorAll('.fw-chip')].map((c) => c.textContent), ['Title (Year)', 'Title … Year', 'Title only']);
  assert.equal($('patternInput').value, '{title} ({year})');
  assert.equal($('patternExample').textContent, 'Counts as exact: “The Guardian (2006)”');
  assert.equal($('thresholdValue').textContent, '0.80');
  assert.equal($('ttlInput').value, '24');
  assert.equal($('autoScanToggle').checked, true);
  assert.deepEqual(executeCalls(api), []);
});

test('start-up shows the permission banner and does not scan without access', async () => {
  const { $, panel, api } = withList({ apiOptions: { granted: false } });
  await panel.init();
  assert.equal(visible($('permissionBanner')), true);
  assert.deepEqual(executeCalls(api), []);
  assert.equal(api.calls.filter((c) => c[0] === 'permissions.request').length, 0, 'must never prompt outside a click');
});

test('start-up scans the active tab when auto-scan is on', async () => {
  const { $, panel, api, document } = withList();
  await panel.init();

  const calls = executeCalls(api);
  assert.deepEqual(calls[0], { target: { tabId: 7 }, world: 'ISOLATED', files: ['content.js'] });
  assert.equal(calls[1].func.name, 'callExtract');
  assert.deepEqual(calls[1].target, { tabId: 7 });
  assert.equal(calls[1].world, 'ISOLATED');

  assert.equal($('resultCounts').textContent, '2 matches');
  assert.equal($('scanSource').textContent, 'Scanned: Example list (3 text blocks)');
  assert.equal($('countExact').textContent, '1');
  assert.equal($('countFuzzy').textContent, '1');
  assert.equal(visible($('listPartial').parentNode), false);

  const exact = $('listExact').querySelector('.fw-result');
  assert.equal(exact.querySelector('.fw-result-title').textContent, 'The Guardian');
  assert.equal(exact.querySelector('.fw-result-year').textContent, '(2006)');
  assert.equal(exact.querySelector('.fw-badge').textContent, '100%');
  assert.equal(exact.querySelector('.fw-result-meta').textContent, 'Movies · Patrol');
  assert.equal(exact.querySelector('mark').textContent, 'The Guardian (2006)');
  assert.equal(exact.title, 'The Guardian (2006) Patrol 720p');
  assert.equal(exact.getAttribute('role'), 'button');

  const fuzzy = $('listFuzzy').querySelector('.fw-result');
  assert.match(fuzzy.querySelector('.fw-result-meta').textContent, /similar title/);
  assert.equal(document.querySelectorAll('.fw-result').length, 2);
});

test('start-up does not scan when auto-scan is off', async () => {
  const { panel, api } = withList({ settings: { autoScan: false } });
  await panel.init();
  assert.deepEqual(executeCalls(api), []);
});

test('start-up refreshes a stale Google Sheet list', async () => {
  const bytes = workbookBytes({ Movies: [['The Guardian', 2006, 'Patrol'], ['Heat (1995)']] });
  const fetch = fakeFetch(okResponse(bytes));
  const dataset = storedDataset(['Old Title (1990)'], { source: 'sheet', sourceUrl: SHEET_URL, loadedAt: NOW - 48 * HOUR });
  const { $, panel, api } = withList({ dataset, fetch, settings: { autoScan: false } });
  await panel.init();
  assert.equal(fetch.urls.length, 1);
  assert.equal($('statusNote').textContent, 'Your list was refreshed from Google Sheet.');
  assert.deepEqual(api.store[lib.DATASET_KEY].entries.map((e) => e.title), ['The Guardian', 'Heat']);
});

test('a failed refresh keeps the cached list', async () => {
  const dataset = storedDataset(['Old Title (1990)'], { source: 'sheet', sourceUrl: SHEET_URL, loadedAt: NOW - 48 * HOUR });
  const { $, panel, api } = withList({ dataset, fetch: fakeFetch({ ok: false, status: 500 }), settings: { autoScan: false } });
  await panel.init();
  assert.match($('statusNote').textContent, /^Could not refresh the sheet, using the cached list: .*HTTP 500/);
  assert.deepEqual(api.store[lib.DATASET_KEY].entries.map((e) => e.title), ['Old Title']);
});

test('a fresh Google Sheet list is not downloaded again', async () => {
  const fetch = fakeFetch(new Error('should not be called'));
  const dataset = storedDataset(['Old Title (1990)'], { source: 'sheet', sourceUrl: SHEET_URL, loadedAt: NOW - HOUR });
  const { panel } = withList({ dataset, fetch, settings: { autoScan: false } });
  await panel.init();
  assert.equal(fetch.urls.length, 0);
});

test('start-up upgrades a list cached by the previous version', async () => {
  const v1 = {
    entries: [{ raw: 'The Guardian (2006) Patrol 720p', titles: ['The Guardian', 'Patrol'], year: '2006', tab: 'Movies' }],
    meta: { source: 'manual', loadedAt: NOW, tabCounts: { Movies: 1 } }
  };
  const { panel, api } = withList({ dataset: v1, settings: { autoScan: false } });
  await panel.init();
  const stored = api.store[lib.DATASET_KEY];
  assert.equal(stored.version, lib.DATASET_VERSION);
  assert.equal(stored.entries[0].title, 'The Guardian');
  assert.equal(stored.entries[0].altTitle, 'Patrol');
});

test('an invalid stored pattern falls back to the default', async () => {
  const { $, panel } = withList({ settings: { exactPattern: '{oops}', autoScan: false } });
  await panel.init();
  assert.equal($('patternInput').value, '{title} ({year})');
});

test('boot shows start-up errors instead of failing silently', async () => {
  const { $, panel, api } = setupPanel();
  api.storage.local.get = async () => { throw new Error('storage is broken'); };
  await panel.boot();
  assert.equal($('resultsError').textContent, 'storage is broken');
});

test('boot shows a generic message for errors without text', async () => {
  const { $, panel, api } = setupPanel();
  api.storage.local.get = async () => { throw {}; };
  await panel.boot();
  assert.equal($('resultsError').textContent, 'Something went wrong.');
});

test('works without the windows API and when it fails', async () => {
  const a = setupPanel();
  delete a.api.windows;
  delete a.api.runtime; // only used for the version in the log
  await a.panel.init();
  assert.equal(a.panel.state.windowId, null);

  const b = setupPanel();
  b.api.windows.getCurrent = async () => { throw new Error('no window'); };
  await b.panel.init();
  assert.equal(b.panel.state.windowId, null);

  const c = setupPanel();
  c.api.windows.getCurrent = async () => ({});
  await c.panel.init();
  assert.equal(c.panel.state.windowId, null);
});

test('a broken permission check shows the banner', async () => {
  const { $, panel, api } = setupPanel();
  api.containsRejects = true;
  await panel.init();
  assert.equal(visible($('permissionBanner')), true);
});

test('init can run twice without wiring the controls twice', async () => {
  const { $, panel, api } = withList({ settings: { autoScan: false } });
  await panel.init();
  await panel.init();
  $('scanBtn').click();
  await flush();
  assert.equal(executeCalls(api).length, 2, 'one scan = two executeScript calls');
});

// ---------- header ----------

test('header shows per-tab counts only for several tabs, and copes with a missing load time', async () => {
  const dataset = lib.makeDataset(lib.parseLines(['A Film (2001)', 'B Film (2002)']), { source: 'sheet', tabCounts: { Movies: 1, Series: 1 } });
  const { $, panel } = withList({ dataset, settings: { autoScan: false } });
  await panel.init();
  assert.equal($('statusLine').textContent, '2 titles from Google Sheet · loaded an unknown time');
  assert.equal(visible($('tabCounts')), true);
  assert.deepEqual([...$('tabCounts').children].map((s) => s.textContent), ['Movies: 1', 'Series: 1']);
});

// ---------- views ----------

test('the nav buttons switch between results and settings', async () => {
  const { $, panel, document } = setupPanel();
  await panel.init();
  document.querySelector('[data-view="settings"]').click();
  assert.equal(visible($('settingsView')), true);
  assert.equal(visible($('resultsView')), false);
  assert.ok(document.querySelector('[data-view="settings"]').classList.contains('is-active'));
  document.querySelector('[data-view="results"]').click();
  assert.equal(visible($('resultsView')), true);
});

// ---------- manual list ----------

test('loading a manual list', async () => {
  const { $, panel, api } = setupPanel();
  await panel.init();
  $('manualListInput').value = 'The Guardian (2006) Patrol\r\n\r\nHeat (1995)\n';
  await panel.handleLoadManual();
  assert.equal($('settingsMessage').textContent, 'Loaded 2 titles from the manual list.');
  assert.ok($('settingsMessage').classList.contains('is-success'));
  assert.match($('statusLine').textContent, /^2 titles from manual list · loaded /);
  assert.equal(api.store[lib.DATASET_KEY].meta.source, 'manual');
});

test('an empty manual list is refused', async () => {
  const { $, panel, api } = setupPanel();
  await panel.init();
  $('manualListInput').value = '  \n ';
  await panel.handleLoadManual();
  assert.equal($('settingsMessage').textContent, 'Paste at least one title first.');
  assert.equal(api.store[lib.DATASET_KEY], undefined);
});

test('a storage error while saving a manual list is shown', async () => {
  const { $, panel, api } = setupPanel();
  await panel.init();
  api.storage.local.set = async () => { throw new Error('quota exceeded'); };
  $('manualListInput').value = 'Heat (1995)';
  await panel.handleLoadManual();
  assert.equal($('settingsMessage').textContent, 'quota exceeded');
});

test('loading a list after a scan re-matches the scanned page', async () => {
  const { $, panel } = withList();
  await panel.init();
  $('manualListInput').value = 'The Guardian (2006)';
  await panel.handleLoadManual();
  assert.equal($('resultCounts').textContent, '1 match');
});

// ---------- scanning ----------

test('Scan now without a list only shows the hint', async () => {
  const { $, panel, api } = setupPanel();
  await panel.init();
  await panel.handleScanClick();
  assert.equal($('resultsEmpty').textContent, 'Load a list in Settings, then click Scan now.');
  assert.equal(api.calls.filter((c) => c[0] === 'permissions.request').length, 0);
});

test('Scan now asks for access first, and stops when it is refused', async () => {
  const { $, panel, api } = withList({ apiOptions: { granted: false, grantOnRequest: false }, settings: { autoScan: false } });
  await panel.init();
  await panel.handleScanClick();
  assert.deepEqual(api.calls.find((c) => c[0] === 'permissions.request')[1], { origins: ['<all_urls>'] });
  assert.equal($('resultsError').textContent, 'Click “Grant access to websites” above, then scan again.');
  assert.equal(visible($('permissionBanner')), true);
  assert.deepEqual(executeCalls(api), []);
});

test('a permission request that throws counts as refused', async () => {
  const { $, panel, api } = withList({ apiOptions: { granted: false }, settings: { autoScan: false } });
  await panel.init();
  api.requestThrows = true;
  await panel.handleScanClick();
  assert.match($('resultsError').textContent, /Grant access to websites/);
});

test('Scan now when access is granted on request', async () => {
  const { $, panel } = withList({ apiOptions: { granted: false }, settings: { autoScan: false } });
  await panel.init();
  await panel.handleScanClick();
  assert.equal(visible($('permissionBanner')), false);
  assert.equal($('resultCounts').textContent, '2 matches');
});

test('scan errors are shown', async () => {
  const cases = [
    ['no active tab', (api) => { api.tab = null; }, 'There is no active tab to scan.'],
    ['injection refused', (api) => { api.executeScriptImpl = async () => { throw new Error('Cannot access chrome:// URL'); }; }, /Can't read this page/],
    ['Firefox-style error result', (api) => {
      api.executeScriptImpl = async (d) => (d.files ? [{}] : [{ error: new Error('boom') }]);
    }, /Can't read this page/],
    ['Chrome-style missing result', (api) => {
      api.executeScriptImpl = async (d) => (d.files ? [{}] : [{ result: undefined }]);
    }, /Can't read this page/],
    ['no results at all', (api) => {
      api.executeScriptImpl = async (d) => (d.files ? [{}] : []);
    }, /Can't read this page/]
  ];
  for (const [name, arrange, expected] of cases) {
    const { $, panel, api } = withList({ settings: { autoScan: false } });
    await panel.init();
    arrange(api);
    await panel.handleScanClick();
    if (expected instanceof RegExp) assert.match($('resultsError').textContent, expected, name);
    else assert.equal($('resultsError').textContent, expected, name);
  }
});

test('a page without matches', async () => {
  const { $, panel } = withList({ apiOptions: { pageBlocks: ['Nothing to see here'] } });
  await panel.init();
  assert.equal($('resultsEmpty').textContent, 'No titles from your list were found on this page.');
});

test('missing page details fall back to the tab', async () => {
  const { $, panel, api } = withList({ settings: { autoScan: false } });
  await panel.init();
  api.executeScriptImpl = async (d) => (d.files ? [{}] : [{ result: {} }]);
  await panel.handleScanClick();
  assert.equal($('scanSource').textContent, 'Scanned: Example list (0 text blocks)');
  api.tab = { id: 3, windowId: 1, active: true };
  await panel.handleScanClick();
  assert.equal($('scanSource').textContent, 'Scanned: current tab (0 text blocks)');
});

test('a single match is counted in the singular', async () => {
  const { $, panel } = withList({ apiOptions: { pageBlocks: ['The Guardian (2006)'] } });
  await panel.init();
  assert.equal($('resultCounts').textContent, '1 match');
});

test('a page that was too long to read completely says so', async () => {
  const { $, panel, api, log } = withList({ settings: { autoScan: false } });
  await panel.init();
  api.executeScriptImpl = async (d) => (d.files ? [{}] : [{ result: { blocks: [{ i: 0, text: 'Heat (1995)' }], title: 'Big', complete: false } }]);
  await panel.handleScanClick();
  assert.equal($('scanSource').textContent, 'Scanned: Big (very long page, only the first 1 text blocks)');
  assert.ok(log.at('warn').some((l) => l.includes('The page is too long')));
});

/** Panel whose tab 1 answers only when the test opens the gate; every other tab answers at once. */
async function withSlowTab(answer) {
  const ctx = withList({ settings: { autoScan: false }, dataset: storedDataset(['The Guardian (2006)', 'Heat (1995)']) });
  await ctx.panel.init();
  const gate = createGate();
  ctx.api.executeScriptImpl = async (d) => {
    if (d.files) return [{}];
    if (d.target.tabId !== 1) return [{ result: { blocks: [{ i: 0, text: 'Heat (1995)' }], title: 'Fast' } }];
    await gate.wait;
    return answer();
  };
  return { ...ctx, gate };
}

test('a slow scan of the previous tab does not replace the results of the current one', async () => {
  const answers = [
    () => [{ result: { blocks: [{ i: 0, text: 'The Guardian (2006)' }], title: 'Slow' } }],
    () => { throw new Error('tab closed'); }
  ];
  for (const answer of answers) {
    const { $, panel, api, gate, log } = await withSlowTab(answer);
    api.tab = { id: 1 };
    const slow = panel.runScan('test');
    await flush();
    api.tab = { id: 2 };
    await panel.runScan('test');
    gate.open();
    await slow;
    assert.equal($('scanSource').textContent, 'Scanned: Fast (1 text blocks)');
    assert.equal($('listExact').querySelector('.fw-result-title').textContent, 'Heat');
    assert.equal(visible($('resultsError')), false);
    assert.equal(panel.state.lastScan.tabId, 2);
    assert.ok(log.at('debug').some((l) => l.includes('Scan dropped')));
  }
});

test('runScan without a list shows the hint', async () => {
  const { $, panel } = setupPanel();
  await panel.init();
  await panel.runScan();
  assert.equal($('resultsEmpty').textContent, 'Load a list in Settings, then click Scan now.');
});

// ---------- revealing a match on the page ----------

test('clicking a result reveals it on the page; Enter and Space do too', async () => {
  const { $, panel, api, window } = withList();
  await panel.init();
  const item = $('listExact').querySelector('.fw-result');

  item.click();
  await flush();
  item.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter' }));
  await flush();
  item.dispatchEvent(new window.KeyboardEvent('keydown', { key: ' ' }));
  await flush();
  item.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'a' }));
  await flush();

  const reveals = executeCalls(api).filter((d) => d.func && d.func.name === 'callReveal');
  assert.equal(reveals.length, 3);
  assert.deepEqual(reveals[0].args, [1]);
  assert.deepEqual(reveals[0].target, { tabId: 7 });
  assert.ok(executeCalls(api).every((d) => d.world === 'ISOLATED'), 'nothing runs in the page\'s own world');
});

test('revealing text that is gone shows a note', async () => {
  const { $, panel, api } = withList();
  await panel.init();
  api.executeScriptImpl = async () => [{ result: { ok: false } }];
  assert.equal(await panel.revealBlock(0), false);
  assert.equal($('statusNote').textContent, 'That text is no longer on the page. Scan again.');

  api.executeScriptImpl = async () => { throw new Error('tab closed'); };
  assert.equal(await panel.revealBlock(0), false);
});

test('revealBlock before any scan does nothing', async () => {
  const { panel } = setupPanel();
  await panel.init();
  assert.equal(await panel.revealBlock(0), false);
});

// ---------- permission banner ----------

test('the banner button asks for access and hides the banner', async () => {
  const { $, panel, api } = setupPanel({ apiOptions: { granted: false } });
  await panel.init();
  assert.equal(visible($('permissionBanner')), true);
  $('grantPermBtn').click();
  await flush();
  assert.equal(api.calls.filter((c) => c[0] === 'permissions.request').length, 1);
  assert.equal(visible($('permissionBanner')), false);
});

// ---------- Google Sheet ----------

test('loading a Google Sheet', async () => {
  const bytes = workbookBytes({ Movies: [['The Guardian', 2006, 'Patrol'], ['Heat (1995)']], Series: [['Fargo (1996)']] });
  const fetch = fakeFetch(okResponse(bytes));
  const { $, panel, api } = setupPanel({ fetch });
  await panel.init();
  $('sheetUrlInput').value = '  ' + SHEET_URL + ' ';
  await panel.handleLoadSheet();
  assert.equal($('settingsMessage').textContent, 'Loaded 3 titles from 2 tabs.');
  assert.equal($('loadSheetBtn').disabled, false);
  assert.equal(api.store[lib.SETTINGS_KEY].sheetUrl, SHEET_URL);
  assert.deepEqual(api.store[lib.DATASET_KEY].meta.tabCounts, { Movies: 2, Series: 1 });
  assert.equal(visible($('tabCounts')), true);
  assert.deepEqual(fetch.urls, ['https://docs.google.com/spreadsheets/d/1AbCDefGhiXyz/export?format=xlsx']);
});

test('Google Sheet errors are shown', async () => {
  const cases = [
    ['', null, 'Paste the link of your Google Sheet first.'],
    [SHEET_URL, okResponse(workbookBytes({ Empty: [[]] })), 'The spreadsheet has no rows with titles.'],
    [SHEET_URL, { ok: false, status: 403 }, /HTTP 403/],
    ['https://example.com/sheet', null, /does not look like a Google Sheets link/]
  ];
  for (const [url, response, expected] of cases) {
    const { $, panel } = setupPanel({ fetch: fakeFetch(response) });
    await panel.init();
    $('sheetUrlInput').value = url;
    await panel.handleLoadSheet();
    if (expected instanceof RegExp) assert.match($('settingsMessage').textContent, expected);
    else assert.equal($('settingsMessage').textContent, expected);
    assert.equal($('loadSheetBtn').disabled, false);
  }
});

test('loading a Google Sheet needs access to websites', async () => {
  const { $, panel } = setupPanel({ apiOptions: { granted: false, grantOnRequest: false } });
  await panel.init();
  $('sheetUrlInput').value = SHEET_URL;
  await panel.handleLoadSheet();
  assert.equal($('settingsMessage').textContent, 'FinderWeb needs access to websites to download the sheet.');
});

test('both download buttons are off while a download runs', async () => {
  const gate = createGate();
  const fetch = async () => { await gate.wait; return okResponse(workbookBytes({ M: [['Heat (1995)']] })); };
  const { $, panel } = setupPanel({ fetch });
  await panel.init();
  $('sheetUrlInput').value = SHEET_URL;
  const loading = panel.handleLoadSheet();
  await flush();
  assert.deepEqual([$('loadSheetBtn').disabled, $('reloadBtn').disabled], [true, true]);
  gate.open();
  await loading;
  assert.deepEqual([$('loadSheetBtn').disabled, $('reloadBtn').disabled], [false, false]);
});

// ---------- a download that is overtaken ----------

/** Panel that is refreshing an outdated sheet in the background; the download waits for the gate. */
async function duringRefresh() {
  const gate = createGate();
  const fetch = async () => { await gate.wait; return okResponse(workbookBytes({ M: [['From The Sheet (1990)']] })); };
  const dataset = storedDataset(['Old Title (1990)'], { source: 'sheet', sourceUrl: SHEET_URL, loadedAt: NOW - 48 * HOUR });
  const ctx = withList({ dataset, fetch, settings: { autoScan: false } });
  const started = ctx.panel.init();
  await flush();
  return { ...ctx, finishRefresh: async () => { gate.open(); await started; await flush(); } };
}

test('a list loaded during a background refresh is not overwritten by it', async () => {
  const { $, panel, api, log, finishRefresh } = await duringRefresh();
  $('manualListInput').value = 'Heat (1995)';
  await panel.handleLoadManual();
  await finishRefresh();
  assert.deepEqual(api.store[lib.DATASET_KEY].entries.map((e) => e.title), ['Heat']);
  assert.match($('statusLine').textContent, /^1 title from manual list/);
  assert.equal(visible($('statusNote')), false, 'no "list was refreshed" note');
  assert.ok(log.at('info').some((l) => l.includes('List dropped')));
});

test('a list cleared during a background refresh does not come back', async () => {
  const { $, panel, api, finishRefresh } = await duringRefresh();
  await panel.handleClearCache();
  await finishRefresh();
  assert.equal(api.store[lib.DATASET_KEY], undefined);
  assert.equal($('statusLine').textContent, 'No list loaded yet.');
});

test('a list overtaken while it is being stored does not become the current one', async () => {
  const { $, panel, api } = setupPanel();
  await panel.init();
  const gate = createGate();
  const { set } = api.storage.local;
  api.storage.local.set = async (value) => { await gate.wait; return set(value); };
  $('manualListInput').value = 'Heat (1995)';
  const first = panel.handleLoadManual();
  $('manualListInput').value = 'Alien (1979)';
  const second = panel.handleLoadManual();
  gate.open();
  await Promise.all([first, second]);
  assert.deepEqual(panel.state.dataset.entries.map((e) => e.title), ['Alien']);
  assert.deepEqual(api.store[lib.DATASET_KEY].entries.map((e) => e.title), ['Alien']);
});

test('loading a sheet and reloading it stay silent when a newer list replaced them', async () => {
  for (const start of ['handleLoadSheet', 'handleReload']) {
    const gate = createGate();
    const fetch = async () => { await gate.wait; return okResponse(workbookBytes({ M: [['From The Sheet (1990)']] })); };
    const dataset = storedDataset(['Old Title (1990)'], { source: 'sheet', sourceUrl: SHEET_URL });
    const { $, panel, api } = withList({ dataset, fetch, settings: { autoScan: false } });
    await panel.init();
    $('sheetUrlInput').value = SHEET_URL + '#other';
    const download = panel[start]();
    await flush();
    $('manualListInput').value = 'Heat (1995)';
    await panel.handleLoadManual();
    gate.open();
    await download;
    assert.equal($('settingsMessage').textContent, 'Loaded 1 title from the manual list.', start);
    assert.equal(visible($('statusNote')), false, start);
    assert.equal(api.store[lib.SETTINGS_KEY].sheetUrl, undefined, 'the link of a dropped sheet is not remembered');
    assert.deepEqual(api.store[lib.DATASET_KEY].entries.map((e) => e.title), ['Heat'], start);
  }
});

// ---------- reload ----------

test('Reload explains when there is nothing to download', async () => {
  const a = setupPanel();
  await a.panel.init();
  await a.panel.handleReload();
  assert.equal(a.$('statusNote').textContent, 'Nothing to reload yet. Load a list in Settings.');

  const b = withList({ settings: { autoScan: false } });
  await b.panel.init();
  await b.panel.handleReload();
  assert.match(b.$('statusNote').textContent, /manual list can't be downloaded again/);
});

test('Reload downloads the sheet again, and keeps the cached list when that fails', async () => {
  const dataset = storedDataset(['Old Title (1990)'], { source: 'sheet', sourceUrl: SHEET_URL });
  const good = withList({ dataset, settings: { autoScan: false }, fetch: fakeFetch(okResponse(workbookBytes({ M: [['Heat (1995)']] }))) });
  await good.panel.init();
  await good.panel.handleReload();
  assert.equal(good.$('statusNote').textContent, 'Reloaded from Google Sheet.');
  assert.equal(good.$('reloadBtn').disabled, false);
  assert.deepEqual(good.api.store[lib.DATASET_KEY].entries.map((e) => e.title), ['Heat']);

  const bad = withList({ dataset, settings: { autoScan: false }, fetch: fakeFetch(new Error('offline')) });
  await bad.panel.init();
  await bad.panel.handleReload();
  assert.equal(bad.$('statusNote').textContent, 'Reload failed, still using the cached list: offline');
  assert.deepEqual(bad.api.store[lib.DATASET_KEY].entries.map((e) => e.title), ['Old Title']);
});

test('Reload needs access to websites', async () => {
  const dataset = storedDataset(['Old Title (1990)'], { source: 'sheet', sourceUrl: SHEET_URL });
  const { $, panel } = withList({ dataset, settings: { autoScan: false }, apiOptions: { granted: false, grantOnRequest: false } });
  await panel.init();
  await panel.handleReload();
  assert.equal($('statusNote').textContent, 'FinderWeb needs access to websites to download the sheet.');
});

test('status notes disappear after a few seconds', async () => {
  const { $, panel, timers } = setupPanel();
  await panel.init();
  await panel.handleReload();
  assert.equal(visible($('statusNote')), true);
  assert.ok(timers.delays().includes(4000));
  timers.runAll();
  assert.equal(visible($('statusNote')), false);
});

// ---------- clearing the cache ----------

test('Clear cached list forgets the list and the last scan', async () => {
  const { $, panel, api } = withList();
  await panel.init();
  await panel.handleClearCache();
  assert.equal(api.store[lib.DATASET_KEY], undefined);
  assert.equal($('statusLine').textContent, 'No list loaded yet.');
  assert.equal(visible($('scanSource')), false);
  assert.equal($('resultsEmpty').textContent, 'Load a list in Settings, then click Scan now.');
  assert.equal($('settingsMessage').textContent, 'Cached list cleared.');
  assert.equal(panel.state.lastScan, null);
});

test('a list that cannot be cleared is reported and stays', async () => {
  const { $, panel, api, log } = withList({ settings: { autoScan: false } });
  await panel.init();
  api.storage.local.remove = async () => { throw new Error('storage is broken'); };
  await panel.handleClearCache();
  assert.equal($('settingsMessage').textContent, 'Could not clear the list: storage is broken');
  assert.match($('statusLine').textContent, /^2 titles/);
  assert.equal(log.at('error').length, 1);
});

// ---------- matching settings ----------

test('settings changed at the same moment are all kept', async () => {
  const { panel, api } = setupPanel();
  await panel.init();
  await Promise.all([panel.applyTtl('48'), panel.applyThreshold('0.9'), panel.applyPattern('{title}')]);
  const { cacheTtlHours, fuzzyThreshold, exactPattern } = api.store[lib.SETTINGS_KEY];
  assert.deepEqual([cacheTtlHours, fuzzyThreshold, exactPattern], [48, 0.9, '{title}']);
});

test('a setting that cannot be saved is reported, and the next one still works', async () => {
  const { $, panel, api, window, document, log } = setupPanel();
  await panel.init();
  const { set } = api.storage.local;
  const change = (id) => $(id).dispatchEvent(new window.Event('change'));
  const controls = {
    pattern: () => change('patternInput'),
    preset: () => document.querySelector('.fw-chip').click(),
    threshold: () => change('thresholdInput'),
    hours: () => change('ttlInput'),
    autoScan: () => change('autoScanToggle')
  };
  for (const [name, use] of Object.entries(controls)) {
    $('statusNote').textContent = '';
    api.storage.local.set = async () => { throw new Error('quota exceeded'); };
    use();
    await flush();
    assert.equal($('statusNote').textContent, 'Could not apply the setting: quota exceeded', name);
  }
  assert.equal(log.at('error').length, 5);

  api.storage.local.set = set;
  await panel.applyTtl('48');
  assert.equal(api.store[lib.SETTINGS_KEY].cacheTtlHours, 48);
});

test('the pattern preview shows an example from the list, or the error', async () => {
  const { $, panel } = withList({ settings: { autoScan: false } });
  await panel.init();
  assert.equal($('patternExample').textContent, 'Counts as exact: “The Guardian (2006)”');
  panel.previewPattern('{title}');
  assert.equal($('patternExample').textContent, 'Counts as exact: “The Guardian” (years ignored)');
  panel.previewPattern('{title} {oops}');
  assert.equal(visible($('patternError')), true);
  assert.match($('patternError').textContent, /Unknown placeholder/);
  assert.equal($('patternExample').textContent, '');
});

test('the example falls back to a sample when no title has a year', async () => {
  const { $, panel } = withList({ dataset: storedDataset(['Untitled Project']), settings: { autoScan: false } });
  await panel.init();
  assert.equal($('patternExample').textContent, 'Counts as exact: “The Guardian (2006)”');
});

test('changing the pattern re-matches the last scan', async () => {
  const { $, panel, api } = withList({ apiOptions: { pageBlocks: ['Watch The Guardian online'] } });
  await panel.init();
  assert.equal($('resultsEmpty').textContent, 'No titles from your list were found on this page.');

  assert.equal(await panel.applyPattern('{title} {oops}'), false);
  assert.equal(api.store[lib.SETTINGS_KEY], undefined);

  assert.equal(await panel.applyPattern('{title}'), true);
  assert.equal(api.store[lib.SETTINGS_KEY].exactPattern, '{title}');
  assert.equal($('countExact').textContent, '1');
});

test('the pattern controls are wired: typing previews, change saves, presets apply', async () => {
  const { $, panel, api, window, document } = withList({ settings: { autoScan: false } });
  await panel.init();
  $('patternInput').value = '{title';
  $('patternInput').dispatchEvent(new window.Event('input'));
  assert.equal(visible($('patternError')), true);

  $('patternInput').value = '{title} * {year}';
  $('patternInput').dispatchEvent(new window.Event('change'));
  await flush();
  assert.equal(api.store[lib.SETTINGS_KEY].exactPattern, '{title} * {year}');

  document.querySelector('.fw-chip[title="{title}"]').click();
  await flush();
  assert.equal($('patternInput').value, '{title}');
  assert.equal(api.store[lib.SETTINGS_KEY].exactPattern, '{title}');
});

test('the fuzzy threshold is clamped, shown and saved', async () => {
  const { $, panel, api, window } = withList();
  await panel.init();
  await panel.applyThreshold('0.5');
  assert.equal($('thresholdValue').textContent, '0.70');
  assert.equal(api.store[lib.SETTINGS_KEY].fuzzyThreshold, 0.7);

  $('thresholdInput').value = '0.9';
  $('thresholdInput').dispatchEvent(new window.Event('input'));
  assert.equal($('thresholdValue').textContent, '0.90');
  $('thresholdInput').dispatchEvent(new window.Event('change'));
  await flush();
  assert.equal(api.store[lib.SETTINGS_KEY].fuzzyThreshold, 0.9);
  assert.equal($('countFuzzy').textContent, '0', 'the typo no longer reaches 90%');
});

test('the cache time is kept between 1 and 720 hours', async () => {
  const { $, panel, api, window } = setupPanel();
  await panel.init();
  for (const [typed, saved] of [['0', 1], ['1000', 720], ['abc', 24], ['', 24], ['12.4', 12]]) {
    await panel.applyTtl(typed);
    assert.equal(api.store[lib.SETTINGS_KEY].cacheTtlHours, saved, typed);
    assert.equal($('ttlInput').value, String(saved));
  }
  $('ttlInput').value = '48';
  $('ttlInput').dispatchEvent(new window.Event('change'));
  await flush();
  assert.equal(api.store[lib.SETTINGS_KEY].cacheTtlHours, 48);
});

test('the auto-scan checkbox is saved', async () => {
  const { $, panel, api, window } = setupPanel();
  await panel.init();
  $('autoScanToggle').checked = false;
  $('autoScanToggle').dispatchEvent(new window.Event('change'));
  await flush();
  assert.equal(api.store[lib.SETTINGS_KEY].autoScan, false);
});

// ---------- automatic scans ----------

test('switching tabs in this window scans again after a short delay', async () => {
  const { panel, api, timers } = withList({ settings: { autoScan: true } });
  await panel.init();
  const before = executeCalls(api).length;

  api.listeners.activated.forEach((fn) => fn({ tabId: 7, windowId: 2 }));
  assert.equal(timers.size, 0, 'another window is ignored');
  api.listeners.activated.forEach((fn) => fn(null));
  assert.equal(timers.size, 0);

  api.listeners.activated.forEach((fn) => fn({ tabId: 7, windowId: 1 }));
  api.listeners.activated.forEach((fn) => fn({ tabId: 7, windowId: 1 }));
  assert.deepEqual(timers.delays(), [400], 'debounced to one pending scan');
  timers.runAll();
  await flush();
  assert.equal(executeCalls(api).length, before + 2);
});

test('a finished page load in the active tab scans again', async () => {
  const { panel, api, timers } = withList();
  await panel.init();
  const fire = (changeInfo, tab) => api.listeners.updated.forEach((fn) => fn(7, changeInfo, tab));
  fire({ status: 'loading' }, { active: true, windowId: 1 });
  fire({ status: 'complete' }, { active: false, windowId: 1 });
  fire({ status: 'complete' }, { active: true, windowId: 9 });
  fire({ status: 'complete' }, null);
  fire(null, { active: true, windowId: 1 });
  assert.equal(timers.size, 0);
  fire({ status: 'complete' }, { active: true, windowId: 1 });
  assert.equal(timers.size, 1);
});

test('auto-scan respects the setting, the list and the permission', async () => {
  const off = withList({ settings: { autoScan: false } });
  await off.panel.init();
  off.panel.scheduleAutoScan();
  assert.equal(off.timers.size, 0);

  const empty = setupPanel();
  await empty.panel.init();
  empty.panel.scheduleAutoScan();
  assert.equal(empty.timers.size, 0);

  const noAccess = withList({ apiOptions: { granted: false } });
  await noAccess.panel.init();
  noAccess.panel.scheduleAutoScan();
  noAccess.timers.runAll();
  await flush();
  assert.deepEqual(executeCalls(noAccess.api), []);
});

test('scheduleAutoScan before init does nothing', () => {
  const { panel, timers } = setupPanel();
  panel.scheduleAutoScan();
  assert.equal(timers.size, 0);
});

test('with an unknown window every window counts', async () => {
  const { panel, api, timers } = withList();
  delete api.windows;
  await panel.init();
  api.listeners.activated.forEach((fn) => fn({ tabId: 1, windowId: 42 }));
  assert.equal(timers.size, 1);
});

// ---------- the execution log ----------

/** Log lines without the durations. */
function steps(log, level) {
  return log.at(level).map((l) => l.replace('[FinderWeb] ', '').replace(/ ms=\d+/, ''));
}

test('the log tells what happened, step by step', async () => {
  const { panel, log } = withList();
  await panel.init();
  assert.deepEqual(steps(log, 'info'), [
    'panel: Panel starting version=9.9.9',
    'panel: Settings and list loaded titles=2 source=manual autoScan=true fuzzy=0.8 cacheHours=24',
    'panel: Scan started scan=1 trigger=start-up',
    'panel: Page read scan=1 tab=7 blocks=3',
    'panel: List prepared for matching titles=2 unmatchable=0 pattern="{title} ({year})"',
    'panel: Page matched blocks=3 exact=1 partial=0 fuzzy=1'
  ]);
  assert.deepEqual([...log.at('warn'), ...log.at('error')], []);
});

test('the log names what started a scan', async () => {
  const { $, panel, api, log, timers } = withList({ settings: { autoScan: true } });
  await panel.init();
  $('scanBtn').click();
  await flush();
  api.listeners.activated.forEach((fn) => fn({ tabId: 7, windowId: 1 }));
  timers.runAll();
  await flush();
  api.listeners.updated.forEach((fn) => fn(7, { status: 'complete' }, { active: true, windowId: 1 }));
  timers.runAll();
  await flush();
  const triggers = steps(log, 'info').filter((l) => l.includes('Scan started')).map((l) => l.split('trigger=')[1]);
  assert.deepEqual(triggers, ['start-up', 'button', '"tab switch"', '"page load"']);
});

test('the log keeps the real reason when the panel shows a general message', async () => {
  const { $, panel, api, log } = withList({ settings: { autoScan: false } });
  await panel.init();
  api.executeScriptImpl = async () => { throw new Error('Cannot access a chrome:// page'); };
  await panel.handleScanClick();
  assert.match($('resultsError').textContent, /Can't read this page/);
  assert.deepEqual(steps(log, 'warn'), ['panel: The browser refused to read the page tab=7 error="Cannot access a chrome:// page"']);
  assert.equal(log.at('error').length, 1);
});

test('the log never contains the sheet link, titles, or the page address and title', async () => {
  const id = '1SecretSheetId0123456789';
  const url = `https://docs.google.com/spreadsheets/d/${id}/edit`;
  const bytes = workbookBytes({ PrivateTab: [['The Guardian', 2006, 'Patrol'], ['American History X (1998)']] });
  const { $, panel, log } = setupPanel({
    fetch: fakeFetch(okResponse(bytes)),
    apiOptions: { pageBlocks: PAGE, tab: { id: 7, url: 'https://private.example/page', title: 'Private page', windowId: 1, active: true } }
  });
  await panel.init();
  $('sheetUrlInput').value = url;
  await panel.handleLoadSheet();
  await panel.handleScanClick();
  await panel.revealBlock(0);
  await panel.handleReload();
  await panel.applyThreshold('0.9');
  await panel.handleClearCache();

  assert.equal($('settingsMessage').textContent, 'Cached list cleared.');
  assert.ok(log.lines.length > 15);
  const all = log.lines.join('\n');
  for (const secret of [id, 'docs.google.com', 'Guardian', 'American', 'Patrol', 'PrivateTab', 'private.example', 'Private page']) {
    assert.ok(!all.includes(secret), `the log contains "${secret}"`);
  }
});

// ---------- page glue ----------

test('the injected helpers call the page API', (t) => {
  t.after(() => { delete globalThis.__finderweb; });
  globalThis.__finderweb = { extract: () => 'extracted', reveal: (i) => i * 2 };
  assert.equal(panelModule.callExtract(), 'extracted');
  assert.equal(panelModule.callReveal(21), 42);
  assert.deepEqual(panelModule.HOST_PERMISSION, { origins: ['<all_urls>'] });
});

/** A window like the panel page's, with everything autoBoot() takes from it. */
async function fakeWindow(readyState, withFetch = true) {
  const dom = new JSDOM(env.PANEL_HTML);
  // jsdom fires its own DOMContentLoaded/load shortly after parsing; let that pass first.
  await new Promise((resolve) => dom.window.addEventListener('load', resolve));
  Object.defineProperty(dom.window.document, 'readyState', { configurable: true, get: () => readyState });
  return {
    document: dom.window.document,
    FinderWeb: { ...lib, api: createFakeApi() },
    XLSX: env.XLSX,
    console: createFakeConsole(),
    fetch: withFetch ? async () => okResponse(new ArrayBuffer(0)) : undefined,
    dom
  };
}

test('autoBoot starts at once when the page is ready', async () => {
  const win = await fakeWindow('complete');
  panelModule.autoBoot(win);
  await flush();
  assert.equal(win.document.getElementById('statusLine').textContent, 'No list loaded yet.');
  assert.equal(win.document.querySelectorAll('.fw-chip').length, 3);
  assert.equal(win.console.at('info')[0], '[FinderWeb] panel: Panel starting version=9.9.9');
});

test('autoBoot waits for DOMContentLoaded while the page is loading', async () => {
  const win = await fakeWindow('loading', false);
  panelModule.autoBoot(win);
  await flush();
  assert.equal(win.document.querySelectorAll('.fw-chip').length, 0);
  win.document.dispatchEvent(new win.dom.window.Event('DOMContentLoaded'));
  await flush();
  assert.equal(win.document.querySelectorAll('.fw-chip').length, 3);
});
