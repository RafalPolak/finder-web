/**
 * storage.local wrapper for the dataset (parsed entries + load metadata) and
 * the user settings. Every function takes the extension API object
 * explicitly, so this module also runs in Node tests with a fake
 * `api.storage.local`.
 *
 * Dataset shape:
 *   { version, entries: [{raw, title, altTitle, year, tab}],
 *     meta: { source: 'sheet' | 'manual', sourceUrl, loadedAt, tabCounts } }
 *
 * Loaded as a classic script in the browser (attaches to FinderWeb.* on the
 * global object) and as a CommonJS module in Node (unit tests).
 */
(function (root, factory) {
  var mod = factory();
  if (typeof module === 'object' && module && module.exports) {
    module.exports = mod;
  }
  root.FinderWeb = root.FinderWeb || {};
  for (var key in mod) {
    if (Object.prototype.hasOwnProperty.call(mod, key)) {
      root.FinderWeb[key] = mod[key];
    }
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var DATASET_KEY = 'finderweb.dataset';
  var SETTINGS_KEY = 'finderweb.settings';

  // Bump whenever the shape of a parsed entry changes; older cached datasets
  // are then re-parsed from their raw lines (see upgradeDataset).
  var DATASET_VERSION = 2;

  var DEFAULT_SETTINGS = {
    sheetUrl: '',
    exactPattern: '{title} ({year})',
    fuzzyThreshold: 0.8,
    cacheTtlHours: 24,
    autoScan: true
  };

  function copy(target, source) {
    for (var k in source) {
      if (Object.prototype.hasOwnProperty.call(source, k)) target[k] = source[k];
    }
    return target;
  }

  function makeDataset(entries, meta) {
    return { version: DATASET_VERSION, entries: entries, meta: meta };
  }

  /**
   * Bring a cached dataset up to the current entry format by re-parsing every
   * entry from its raw line. Returns {dataset, upgraded}.
   */
  function upgradeDataset(dataset, parseLine) {
    if (!dataset) return { dataset: null, upgraded: false };
    if (dataset.version === DATASET_VERSION) return { dataset: dataset, upgraded: false };
    var entries = (dataset.entries || [])
      .map(function (entry) { return entry && entry.raw ? parseLine(entry.raw, entry.tab) : null; })
      .filter(Boolean);
    return { dataset: makeDataset(entries, dataset.meta || {}), upgraded: true };
  }

  function getDataset(api) {
    return api.storage.local.get(DATASET_KEY).then(function (res) {
      return res && res[DATASET_KEY] ? res[DATASET_KEY] : null;
    });
  }

  function setDataset(api, dataset) {
    var payload = {};
    payload[DATASET_KEY] = dataset;
    return api.storage.local.set(payload);
  }

  function clearDataset(api) {
    return api.storage.local.remove(DATASET_KEY);
  }

  function getSettings(api) {
    return api.storage.local.get(SETTINGS_KEY).then(function (res) {
      return copy(copy({}, DEFAULT_SETTINGS), (res && res[SETTINGS_KEY]) || {});
    });
  }

  function setSettings(api, partialSettings) {
    return getSettings(api).then(function (current) {
      var next = copy(copy({}, current), partialSettings);
      var payload = {};
      payload[SETTINGS_KEY] = next;
      return api.storage.local.set(payload).then(function () { return next; });
    });
  }

  /** True if the dataset is missing, has no load time, or is older than ttlHours. */
  function isStale(dataset, ttlHours, now) {
    if (!dataset || !dataset.meta || !dataset.meta.loadedAt) return true;
    var current = now === undefined ? Date.now() : now;
    return current - dataset.meta.loadedAt > ttlHours * 60 * 60 * 1000;
  }

  return {
    DATASET_KEY: DATASET_KEY,
    SETTINGS_KEY: SETTINGS_KEY,
    DATASET_VERSION: DATASET_VERSION,
    DEFAULT_SETTINGS: DEFAULT_SETTINGS,
    makeDataset: makeDataset,
    upgradeDataset: upgradeDataset,
    getDataset: getDataset,
    setDataset: setDataset,
    clearDataset: clearDataset,
    getSettings: getSettings,
    setSettings: setSettings,
    isStale: isStale
  };
});
