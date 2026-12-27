/**
 * Google Sheets access: pull the spreadsheet ID out of any docs.google.com
 * URL, download the whole workbook as .xlsx (a plain GET without sign-in,
 * which works when the sheet is shared "Anyone with the link can view"),
 * and turn every tab into text lines for parse.js.
 *
 * Google answers the export request with a redirect to a one-time address on
 * *.googleusercontent.com; fetch follows it by itself.
 *
 * Runs in the panel, where `fetch` exists and vendor/xlsx.mini.min.js has
 * defined a global `XLSX`. Both can be passed in explicitly (Node tests), and
 * so can a logger (see log.js); without one nothing is logged.
 *
 * Loaded as a classic script in the browser (attaches to FinderWeb.* on the
 * global object, after log.js) and as a CommonJS module in Node (unit tests).
 */
(function (root, factory) {
  var deps = (typeof module === 'object' && module && module.exports)
    ? require('./log.js')
    : root.FinderWeb;
  var mod = factory(root, deps);
  if (typeof module === 'object' && module && module.exports) {
    module.exports = mod;
  }
  root.FinderWeb = root.FinderWeb || {};
  for (var key in mod) {
    if (Object.prototype.hasOwnProperty.call(mod, key)) {
      root.FinderWeb[key] = mod[key];
    }
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root, deps) {
  'use strict';

  var maskId = deps.maskId;
  var NO_LOG = deps.createLogger('sheet', {});

  // Someone signed in to several Google accounts sees /spreadsheets/u/1/d/<id>.
  var SHEET_ID_RE = /\/spreadsheets\/(?:u\/\d+\/)?d\/([a-zA-Z0-9-_]+)/;
  // File > Share > Publish to web gives /spreadsheets/d/e/<other id>/pubhtml.
  // That ID is not the spreadsheet's and cannot be exported.
  var PUBLISHED_LINK_RE = /\/spreadsheets\/(?:u\/\d+\/)?d\/e\//;
  var YEAR_CELL_RE = /^(?:19|20)\d{2}$/;
  // SheetJS unpacks the whole file in memory, so a runaway sheet could freeze the panel.
  var MAX_WORKBOOK_BYTES = 50 * 1024 * 1024;
  var NOT_SHARED_MESSAGE = 'Google returned a sign-in page instead of the spreadsheet. ' +
    'Share the sheet as "Anyone with the link can view" and try again.';
  var TOO_LARGE_MESSAGE = 'The spreadsheet is larger than 50 MB. Remove unused tabs or columns and try again.';
  var PUBLISHED_MESSAGE = 'This is a "Publish to web" link, which cannot be downloaded as a spreadsheet. ' +
    'Open the sheet itself and copy the address from the address bar.';
  var NOT_A_SHEET_MESSAGE = 'That does not look like a Google Sheets link (no /spreadsheets/d/<id> in it).';

  // Never send the browser's cookies (the sheet must be readable by anyone
  // with the link, so the user's Google login is not needed and not used),
  // and never answer from the HTTP cache, so Reload always gets fresh data.
  var FETCH_OPTIONS = { credentials: 'omit', cache: 'no-store' };

  /** The spreadsheet ID from any docs.google.com/spreadsheets/... URL, or null. */
  function extractSpreadsheetId(url) {
    if (!url || isPublishedLink(url)) return null;
    var m = String(url).match(SHEET_ID_RE);
    return m ? m[1] : null;
  }

  /** True for a "Publish to web" link, which does not contain the spreadsheet's own ID. */
  function isPublishedLink(url) {
    return PUBLISHED_LINK_RE.test(String(url));
  }

  /**
   * Address of the whole workbook as .xlsx. Always on docs.google.com: only
   * the ID is taken from what the user pasted, never the host.
   */
  function buildExportUrl(spreadsheetId) {
    return 'https://docs.google.com/spreadsheets/d/' + spreadsheetId + '/export?format=xlsx';
  }

  /** True when the bytes start like an .xlsx file (a ZIP archive: "PK\x03\x04"). */
  function looksLikeXlsx(bytes) {
    return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
  }

  /** A response header, or null when it is missing. */
  function header(res, name) {
    var value = res.headers && typeof res.headers.get === 'function' ? res.headers.get(name) : null;
    return value === undefined ? null : value;
  }

  /** Declared size of a response in bytes, or null when the server does not say. */
  function declaredLength(res) {
    var value = header(res, 'content-length');
    var bytes = value === null ? NaN : Number(value);
    return isFinite(bytes) ? bytes : null;
  }

  /** Download the workbook. Rejects with a readable Error on failure. */
  function fetchWorkbook(spreadsheetId, fetchImpl, logger) {
    var log = logger || NO_LOG;
    var doFetch = fetchImpl || (typeof root.fetch === 'function' ? root.fetch.bind(root) : null);
    if (!doFetch) return Promise.reject(new Error('fetch is not available here.'));
    var started = Date.now();
    log.info('Download started', { sheet: maskId(spreadsheetId) });
    return Promise.resolve(doFetch(buildExportUrl(spreadsheetId), FETCH_OPTIONS)).then(function (res) {
      // The type tells a sign-in page (text/html) from a real spreadsheet.
      log.info('Google answered', { status: res.status, type: header(res, 'content-type'), ms: Date.now() - started });
      if (!res.ok) {
        throw new Error('Could not download the spreadsheet (HTTP ' + res.status + '). ' +
          'Check the link and that the sheet is shared as "Anyone with the link can view".');
      }
      var length = declaredLength(res);
      if (length !== null && length > MAX_WORKBOOK_BYTES) throw new Error(TOO_LARGE_MESSAGE);
      return res.arrayBuffer();
    }).then(function (buffer) {
      log.info('Download finished', { bytes: buffer.byteLength, ms: Date.now() - started });
      if (buffer.byteLength > MAX_WORKBOOK_BYTES) throw new Error(TOO_LARGE_MESSAGE);
      if (!looksLikeXlsx(new Uint8Array(buffer))) throw new Error(NOT_SHARED_MESSAGE);
      return buffer;
    });
  }

  /**
   * One text line per non-empty row: non-empty cells joined with spaces. A
   * cell holding only a year (not the first cell) is written as "(2006)", so
   * a sheet with separate title and year columns reads like
   * "The Guardian (2006) Patrol". A year in the first cell is left alone,
   * because it may well be a title ("1917", "2012").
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

  /** Sheet URL -> [{tab, lines}]. options: {XLSX, fetchImpl, log}. */
  function loadFromSheetUrl(url, options) {
    var opts = options || {};
    var log = opts.log || NO_LOG;
    var id = extractSpreadsheetId(url);
    if (!id) return Promise.reject(new Error(isPublishedLink(url) ? PUBLISHED_MESSAGE : NOT_A_SHEET_MESSAGE));
    var XLSX = opts.XLSX || root.XLSX;
    if (!XLSX) return Promise.reject(new Error('The spreadsheet reader (SheetJS) is not loaded.'));
    return fetchWorkbook(id, opts.fetchImpl, log).then(function (buffer) {
      var started = Date.now();
      var tabs = workbookToTabbedLines(buffer, XLSX);
      var rows = tabs.reduce(function (sum, t) { return sum + t.lines.length; }, 0);
      log.info('Spreadsheet read', { tabs: tabs.length, rows: rows, ms: Date.now() - started });
      return tabs;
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
