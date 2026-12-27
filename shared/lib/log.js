/**
 * Execution log: one line per step, written to the browser's developer
 * console, for example
 *
 *   [FinderWeb] panel: Scan finished scan=3 tab=7 blocks=412 exact=2 ms=38
 *
 * Levels map to the console's own, so its level filter works as usual:
 *   debug - routine detail (hidden by default in both browsers)
 *   info  - a step that ran: scan, download, list stored, setting saved
 *   warn  - something was refused or skipped, and the panel carried on
 *   error - an operation failed
 *
 * Details are written as key=value text rather than as objects, so a copied
 * log is complete and can be searched.
 *
 * What must never be logged: the sheet link (whoever has it can read the
 * sheet), titles from the list, and the address or title of the scanned
 * page. Log counts and ids instead, and pass a spreadsheet ID through
 * maskId(). Nothing is stored or sent anywhere.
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

  var PREFIX = '[FinderWeb]';
  var LEVELS = ['debug', 'info', 'warn', 'error'];

  /** Errors from another realm (a page, jsdom) fail instanceof, so look at the shape. */
  function isErrorLike(value) {
    return value !== null && typeof value === 'object' && typeof value.message === 'string';
  }

  /** A detail as text: errors by their message, quoted when it contains spaces, quotes or "=". */
  function formatValue(value) {
    var text = isErrorLike(value) ? value.message : String(value);
    return /^[^\s"=]+$/.test(text) ? text : JSON.stringify(text);
  }

  /** "[FinderWeb] scope: message key=value ..."; undefined and null details are left out. */
  function formatLine(scope, message, details) {
    var line = PREFIX + ' ' + scope + ': ' + message;
    for (var key in details) {
      if (details[key] !== undefined && details[key] !== null) line += ' ' + key + '=' + formatValue(details[key]);
    }
    return line;
  }

  /**
   * A logger with one method per level: log.info(message, details).
   * `scope` names the part of the extension that is speaking. `sink` is a
   * console-like object, by default the global console; levels it does not
   * have are dropped, so an empty object makes a silent logger. An error
   * passed as details.error is also handed to the console itself, which
   * shows its stack.
   */
  function createLogger(scope, sink) {
    var out = sink || root.console;
    var log = {};
    LEVELS.forEach(function (level) {
      log[level] = function (message, details) {
        if (typeof out[level] !== 'function') return;
        var line = formatLine(scope, message, details);
        if (details && isErrorLike(details.error)) out[level](line, details.error);
        else out[level](line);
      };
    });
    return log;
  }

  /** Enough of an ID to tell two apart in the log, too little to open anything with it. */
  function maskId(id) {
    var text = String(id);
    return (text.length > 12 ? text.slice(0, 4) : '') + '…';
  }

  return {
    createLogger: createLogger,
    formatLine: formatLine,
    maskId: maskId
  };
});
