/**
 * Google Sheets access: pull the spreadsheet ID out of any docs.google.com
 * URL, download the whole workbook as .xlsx (a plain GET without sign-in,
 * which works when the sheet is shared "Anyone with the link can view"),
 * and turn every tab into text lines for parse.js.
 *
 * Runs in the panel, where `fetch` exists and vendor/xlsx.mini.min.js has
 * defined a global `XLSX`. Both can be passed in explicitly (Node tests).
 *
 * Loaded as a classic script in the browser (attaches to FinderWeb.* on the
 * global object) and as a CommonJS module in Node (unit tests).
 */
(function (root, factory) {
  var mod = factory(root);
  if (typeof module === 'object' && module && module.exports) {
    module.exports = mod;
  }
  root.FinderWeb = root.FinderWeb || {};
  for (var key in mod) {
    if (Object.prototype.hasOwnProperty.call(mod, key)) {
      root.FinderWeb[key] = mod[key];
    }
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  var SHEET_ID_RE = /\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/;
  var YEAR_CELL_RE = /^(?:19|20)\d{2}$/;
  var MAX_WORKBOOK_BYTES = 50 * 1024 * 1024;
  var NOT_SHARED_MESSAGE = 'Google returned a sign-in page instead of the spreadsheet. ' +
    'Share the sheet as "Anyone with the link can view" and try again.';
  var TOO_LARGE_MESSAGE = 'The spreadsheet is larger than 50 MB. Remove unused tabs or columns and try again.';

  // Never send the browser's cookies (the sheet must be readable by anyone
  // with the link, so the user's Google login is not needed and not used),
  // and never answer from the HTTP cache, so Reload always gets fresh data.
  var FETCH_OPTIONS = { credentials: 'omit', cache: 'no-store' };

  /** The spreadsheet ID from any docs.google.com/spreadsheets/... URL, or null. */
  function extractSpreadsheetId(url) {
    if (!url) return null;
    var m = String(url).match(SHEET_ID_RE);
    return m ? m[1] : null;
  }

  function buildExportUrl(spreadsheetId) {
    return 'https://docs.google.com/spreadsheets/d/' + spreadsheetId + '/export?format=xlsx';
  }

  /** True when the bytes start like an .xlsx file (a ZIP archive: "PK\x03\x04"). */
  function looksLikeXlsx(bytes) {
    return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
  }

  /** Declared size of a response in bytes, or null when the server does not say. */
  function declaredLength(res) {
    var value = res.headers && typeof res.headers.get === 'function' ? res.headers.get('content-length') : null;
    var bytes = value === null || value === undefined ? NaN : Number(value);
    return isFinite(bytes) ? bytes : null;
  }

  /** Download the workbook. Rejects with a readable Error on failure. */
  function fetchWorkbook(spreadsheetId, fetchImpl) {
    var doFetch = fetchImpl || (typeof root.fetch === 'function' ? root.fetch.bind(root) : null);
    if (!doFetch) return Promise.reject(new Error('fetch is not available here.'));
    return Promise.resolve(doFetch(buildExportUrl(spreadsheetId), FETCH_OPTIONS)).then(function (res) {
      if (!res.ok) {
        throw new Error('Could not download the spreadsheet (HTTP ' + res.status + '). ' +
          'Check the link and that the sheet is shared as "Anyone with the link can view".');
      }
      var length = declaredLength(res);
      if (length !== null && length > MAX_WORKBOOK_BYTES) throw new Error(TOO_LARGE_MESSAGE);
      return res.arrayBuffer();
    }).then(function (buffer) {
      if (buffer.byteLength > MAX_WORKBOOK_BYTES) throw new Error(TOO_LARGE_MESSAGE);
      if (!looksLikeXlsx(new Uint8Array(buffer))) throw new Error(NOT_SHARED_MESSAGE);
      return buffer;
    });
  }

  /**
   * One text line per non-empty row: non-empty cells joined with spaces. A
   * cell holding only a year (not the first cell) is written as "(2006)", so
   * a sheet with separate title and year columns reads like
   * "The Guardian (2006) Patrol".
   */
  function rowToLine(row) {
    var parts = [];
    var yearWrapped = false;
    for (var c = 0; c < row.length; c++) {
      var text = String(row[c] == null ? '' : row[c]).trim();
      if (!text) continue;
      if (!yearWrapped && parts.length > 0 && YEAR_CELL_RE.test(text)) {
        text = '(' + text + ')';
        yearWrapped = true;
      }
      parts.push(text);
    }
    return parts.join(' ');
  }

  /** Parse workbook bytes into [{tab, lines}], one item per sheet tab. */
  function workbookToTabbedLines(arrayBuffer, XLSX) {
    var workbook = XLSX.read(new Uint8Array(arrayBuffer), { type: 'array' });
    return workbook.SheetNames.map(function (sheetName) {
      var rows = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], { header: 1, defval: '' });
      var lines = [];
      rows.forEach(function (row) {
        var line = rowToLine(row);
        if (line) lines.push(line);
      });
      return { tab: sheetName, lines: lines };
    });
  }

  /** Sheet URL -> [{tab, lines}]. options: {XLSX, fetchImpl}. */
  function loadFromSheetUrl(url, options) {
    var opts = options || {};
    var id = extractSpreadsheetId(url);
    if (!id) return Promise.reject(new Error('That does not look like a Google Sheets link (no /spreadsheets/d/<id> in it).'));
    var XLSX = opts.XLSX || root.XLSX;
    if (!XLSX) return Promise.reject(new Error('The spreadsheet reader (SheetJS) is not loaded.'));
    return fetchWorkbook(id, opts.fetchImpl).then(function (buffer) {
      return workbookToTabbedLines(buffer, XLSX);
    });
  }

  return {
    MAX_WORKBOOK_BYTES: MAX_WORKBOOK_BYTES,
    FETCH_OPTIONS: FETCH_OPTIONS,
    extractSpreadsheetId: extractSpreadsheetId,
    buildExportUrl: buildExportUrl,
    looksLikeXlsx: looksLikeXlsx,
    fetchWorkbook: fetchWorkbook,
    rowToLine: rowToLine,
    workbookToTabbedLines: workbookToTabbedLines,
    loadFromSheetUrl: loadFromSheetUrl
  };
});
