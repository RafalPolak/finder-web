/**
 * Cross-browser extension API shim. Firefox exposes the promise-based
 * `browser` global; Chrome's `chrome` global is promise-based too for every
 * API this project uses (storage, tabs, windows, scripting, permissions).
 * Shared code goes through FinderWeb.api instead of touching `chrome` or
 * `browser` directly, so the same files run unchanged in both extensions.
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

  /** The extension API object of the running browser: `browser` (Firefox) or `chrome`. */
  function pickApi(scope) {
    if (scope && scope.browser) return scope.browser;
    if (scope && scope.chrome) return scope.chrome;
    return undefined;
  }

  return { api: pickApi(root), pickApi: pickApi };
});
