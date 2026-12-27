// Google Sheets: links, download (with a fake fetch), and real .xlsx files to lines.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const sheets = require('../shared/lib/sheets.js');
const { createLogger } = require('../shared/lib/log.js');
const { XLSX, workbookBytes, fakeFetch, okResponse, createFakeConsole } = require('./helpers/env.cjs');

const URL = 'https://docs.google.com/spreadsheets/d/1AbCDefGhiXyz/edit#gid=0';

test('extracts the spreadsheet ID from the usual link forms', () => {
  for (const url of [
    'https://docs.google.com/spreadsheets/d/1AbCDefGhiXyz/edit#gid=0',
    'https://docs.google.com/spreadsheets/d/1AbCDefGhiXyz/edit?usp=sharing',
    'https://docs.google.com/spreadsheets/d/1AbCDefGhiXyz/',
    'https://docs.google.com/spreadsheets/u/1/d/1AbCDefGhiXyz/edit' // signed in to several accounts
  ]) {
    assert.equal(sheets.extractSpreadsheetId(url), '1AbCDefGhiXyz');
  }
  assert.equal(sheets.extractSpreadsheetId('https://example.com/doc'), null);
  assert.equal(sheets.extractSpreadsheetId(''), null);
  assert.equal(sheets.extractSpreadsheetId(null), null);
});

test('a "Publish to web" link is recognised and explained', async () => {
  const published = 'https://docs.google.com/spreadsheets/d/e/2PACX-1vAbCdEf/pubhtml';
  assert.equal(sheets.extractSpreadsheetId(published), null, '"e" is not a spreadsheet ID');
  const fetchImpl = fakeFetch(new Error('must not download'));
  await assert.rejects(sheets.loadFromSheetUrl(published, { XLSX, fetchImpl }), /"Publish to web" link/);
  assert.deepEqual(fetchImpl.urls, []);
});

test('only the ID is taken from a pasted link, never the host', async () => {
  const fetchImpl = fakeFetch({ ok: false, status: 404 });
  await assert.rejects(sheets.loadFromSheetUrl('https://evil.example/spreadsheets/d/abc/edit', { XLSX, fetchImpl }));
  assert.deepEqual(fetchImpl.urls, ['https://docs.google.com/spreadsheets/d/abc/export?format=xlsx']);
});

test('builds the .xlsx export link', () => {
  assert.equal(sheets.buildExportUrl('abc'), 'https://docs.google.com/spreadsheets/d/abc/export?format=xlsx');
});

test('recognises .xlsx bytes', () => {
  assert.equal(sheets.looksLikeXlsx(new Uint8Array(workbookBytes({ A: [['x']] }))), true);
  assert.equal(sheets.looksLikeXlsx(new TextEncoder().encode('<!doctype html>')), false);
  assert.equal(sheets.looksLikeXlsx(new Uint8Array([0x50, 0x4b])), false);
});

test('rowToLine joins cells and turns a separate year cell into "(year)"', () => {
  assert.equal(sheets.rowToLine(['The Guardian', 2006, 'Patrol', '720p']), 'The Guardian (2006) Patrol 720p');
  assert.equal(sheets.rowToLine(['The Guardian', '', ' 2006 ', null, 'Patrol']), 'The Guardian (2006) Patrol');
  assert.equal(sheets.rowToLine(['1917', 2019]), '1917 (2019)');
  assert.equal(sheets.rowToLine(['A', 2001, 2002]), 'A (2001) 2002');
  assert.equal(sheets.rowToLine(['The Guardian (2006) Patrol 720p']), 'The Guardian (2006) Patrol 720p');
  assert.equal(sheets.rowToLine(['', null, undefined]), '');
});

test('reads every tab of a workbook and skips empty rows', () => {
  const bytes = workbookBytes({
    Movies: [['The Guardian (2006) Patrol 720p'], [], ['American Pie', 1999, 'PL']],
    Series: [['Cars (2006) 720p PL']]
  });
  assert.deepEqual(sheets.workbookToTabbedLines(bytes, XLSX), [
    { tab: 'Movies', lines: ['The Guardian (2006) Patrol 720p', 'American Pie (1999) PL'] },
    { tab: 'Series', lines: ['Cars (2006) 720p PL'] }
  ]);
});

test('fetchWorkbook downloads the export link without cookies and without the HTTP cache', async () => {
  const bytes = workbookBytes({ A: [['x']] });
  const fetchImpl = fakeFetch(okResponse(bytes));
  assert.equal(await sheets.fetchWorkbook('abc', fetchImpl), bytes);
  assert.deepEqual(fetchImpl.urls, ['https://docs.google.com/spreadsheets/d/abc/export?format=xlsx']);
  assert.deepEqual(fetchImpl.options, [{ credentials: 'omit', cache: 'no-store' }]);
});

test('fetchWorkbook refuses spreadsheets over 50 MB', async () => {
  const tooBig = String(sheets.MAX_WORKBOOK_BYTES + 1);
  const declared = { ok: true, status: 200, headers: { get: (name) => (name === 'content-length' ? tooBig : null) },
    arrayBuffer: async () => { throw new Error('must not download'); } };
  await assert.rejects(sheets.fetchWorkbook('abc', fakeFetch(declared)), /larger than 50 MB/);

  const undeclared = { ok: true, status: 200, arrayBuffer: async () => ({ byteLength: sheets.MAX_WORKBOOK_BYTES + 1 }) };
  await assert.rejects(sheets.fetchWorkbook('abc', fakeFetch(undeclared)), /larger than 50 MB/);
});

test('fetchWorkbook ignores a missing or unreadable content-length', async () => {
  const bytes = workbookBytes({ A: [['x']] });
  for (const value of [null, 'not a number', '1234']) {
    const res = { ok: true, status: 200, headers: { get: () => value }, arrayBuffer: async () => bytes };
    assert.equal(await sheets.fetchWorkbook('abc', fakeFetch(res)), bytes);
  }
});

test('fetchWorkbook explains an HTTP error', async () => {
  await assert.rejects(
    sheets.fetchWorkbook('abc', fakeFetch({ ok: false, status: 404 })),
    /HTTP 404/
  );
});

test('fetchWorkbook detects the sign-in page Google returns for private sheets', async () => {
  const html = new TextEncoder().encode('<!doctype html><title>Sign in</title>').buffer;
  await assert.rejects(sheets.fetchWorkbook('abc', fakeFetch(okResponse(html))), /sign-in page/);
});

test('fetchWorkbook uses the global fetch when none is passed', async (t) => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const bytes = workbookBytes({ A: [['x']] });
  globalThis.fetch = fakeFetch(okResponse(bytes));
  assert.equal(await sheets.fetchWorkbook('abc'), bytes);

  globalThis.fetch = undefined;
  await assert.rejects(sheets.fetchWorkbook('abc'), /fetch is not available/);
});

test('loadFromSheetUrl: link to lines', async () => {
  const bytes = workbookBytes({ Movies: [['The Guardian', 2006, 'Patrol']] });
  const tabs = await sheets.loadFromSheetUrl(URL, { XLSX, fetchImpl: fakeFetch(okResponse(bytes)) });
  assert.deepEqual(tabs, [{ tab: 'Movies', lines: ['The Guardian (2006) Patrol'] }]);
});

test('loadFromSheetUrl rejects links that are not Google Sheets', async () => {
  await assert.rejects(sheets.loadFromSheetUrl('https://example.com', { XLSX }), /does not look like a Google Sheets link/);
});

test('loadFromSheetUrl needs the spreadsheet reader', async () => {
  await assert.rejects(sheets.loadFromSheetUrl(URL, { fetchImpl: fakeFetch(okResponse(new ArrayBuffer(0))) }), /SheetJS/);
  await assert.rejects(sheets.loadFromSheetUrl(URL), /SheetJS/);
});

test('every step of a download is logged, without giving the sheet away', async () => {
  const id = '1AbCDefGhiXyz0123456789';
  const res = { ...okResponse(workbookBytes({ Movies: [['Heat (1995)']], Series: [['Fargo (1996)'], ['Lost (2004)']] })),
    headers: { get: (name) => (name === 'content-type' ? 'application/xlsx' : null) } };
  const fake = createFakeConsole();
  await sheets.loadFromSheetUrl(`https://docs.google.com/spreadsheets/d/${id}/edit`,
    { XLSX, fetchImpl: fakeFetch(res), log: createLogger('sheet', fake) });
  const lines = fake.at('info').map((l) => l.replace(/(ms|bytes)=\d+/g, '$1=N'));
  assert.deepEqual(lines, [
    '[FinderWeb] sheet: Download started sheet=1AbC…',
    '[FinderWeb] sheet: Google answered status=200 type=application/xlsx ms=N',
    '[FinderWeb] sheet: Download finished bytes=N ms=N',
    '[FinderWeb] sheet: Spreadsheet read tabs=2 rows=3 ms=N'
  ]);
  assert.ok(!fake.lines.join().includes(id));
});
