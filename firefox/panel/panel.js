/**
 * Side panel (Chrome) / sidebar (Firefox) logic.
 *
 * createPanel(env) builds the panel against an injected environment:
 *   env.document, env.api (chrome/browser), env.lib (the FinderWeb.* lib
 *   functions), env.XLSX, env.fetch, and optionally env.setTimeout,
 *   env.clearTimeout and env.now for tests.
 * In the extension, autoBoot(window) wires the real globals and starts it.
 *
 * Talking to the page: content.js is injected with scripting.executeScript
 * and then called through executeScript({func}) as well, which works the
 * same in Chrome and Firefox (runtime messages with Promise replies do not
 * work in Chrome). Everything runs in the isolated world.
 *
 * Permissions: access to websites is an optional permission requested at
 * runtime. Firefox only shows the prompt while it is still handling the
 * click, so every click handler calls requestPermission() synchronously,
 * before awaiting anything. Background work (auto-scan, refresh on open)
 * only checks the permission and never prompts.
 *
 * Loaded as a classic script in the panel page (boots itself) and as a
 * CommonJS module in Node (unit tests with jsdom).
 */
(function (root, factory) {
  var mod = factory();
  if (typeof module === 'object' && module && module.exports) {
    module.exports = mod;
  } else {
    mod.autoBoot(root);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var HOST_PERMISSION = { origins: ['<all_urls>'] };
  // Run injected code in the extension's isolated world, never in the page's
  // own JavaScript world, where page scripts could see or tamper with it.
  // This is the browsers' default; stating it keeps it that way.
  var ISOLATED = 'ISOLATED';
  var AUTO_SCAN_DELAY_MS = 400;
  var NOTE_MS = 4000;
  var EMPTY_HINT = 'Load a list in Settings, then click Scan now.';
  var NO_MATCHES = 'No titles from your list were found on this page.';
  var CANT_SCAN = "Can't read this page. Browser pages (settings, new tab, extension stores) are off limits to extensions.";
  var GONE = 'That text is no longer on the page. Scan again.';
  var TIERS = ['exact', 'partial', 'fuzzy'];

  /* Serialized by scripting.executeScript and run inside the page. */
  function callExtract() {
    return globalThis.__finderweb.extract();
  }

  function callReveal(index) {
    return globalThis.__finderweb.reveal(index);
  }

  function errorText(e) {
    return e && e.message ? e.message : 'Something went wrong.';
  }

  function capitalize(s) {
    return s.charAt(0).toUpperCase() + s.slice(1);
  }

  /** "1 title", "2 titles". */
  function count(n, word) {
    return n + ' ' + word + (n === 1 ? '' : 's');
  }

  function createPanel(env) {
    var doc = env.document;
    var api = env.api;
    var lib = env.lib;
    var setTimer = env.setTimeout || setTimeout;
    var clearTimer = env.clearTimeout || clearTimeout;
    var now = env.now || Date.now;

    var state = {
      settings: null,
      dataset: null,
      compiled: null,
      lastScan: null,
      results: [],
      windowId: null,
      scanTimer: null,
      noteTimer: null,
      wired: false
    };

    function $(id) {
      return doc.getElementById(id);
    }

    function el(tag, className, text) {
      var node = doc.createElement(tag);
      if (className) node.className = className;
      if (text !== undefined) node.textContent = text;
      return node;
    }

    // ---------- views and messages ----------

    function switchView(view) {
      doc.querySelectorAll('.fw-navbtn').forEach(function (btn) {
        btn.classList.toggle('is-active', btn.getAttribute('data-view') === view);
      });
      $('resultsView').hidden = view !== 'results';
      $('settingsView').hidden = view !== 'settings';
    }

    function renderHeader() {
      var ds = state.dataset;
      var counts = $('tabCounts');
      counts.textContent = '';
      if (!hasDataset()) {
        $('statusLine').textContent = 'No list loaded yet.';
        counts.hidden = true;
        return;
      }
      var source = ds.meta.source === 'sheet' ? 'Google Sheet' : 'manual list';
      var when = ds.meta.loadedAt ? new Date(ds.meta.loadedAt).toLocaleString() : 'an unknown time';
      $('statusLine').textContent = count(ds.entries.length, 'title') + ' from ' + source + ' · loaded ' + when;
      var tabs = Object.keys(ds.meta.tabCounts || {});
      tabs.forEach(function (name) {
        counts.appendChild(el('span', null, name + ': ' + ds.meta.tabCounts[name]));
      });
      counts.hidden = tabs.length < 2;
    }

    function showNote(text, kind) {
      var note = $('statusNote');
      note.textContent = text;
      note.className = 'fw-status-note' + (kind ? ' is-' + kind : '');
      note.hidden = false;
      clearTimer(state.noteTimer);
      state.noteTimer = setTimer(function () {
        note.hidden = true;
      }, NOTE_MS);
    }

    function showSettingsMessage(text, kind) {
      var box = $('settingsMessage');
      box.textContent = text;
      box.className = 'fw-message' + (kind ? ' is-' + kind : '');
      box.hidden = false;
    }

    function showEmpty(text) {
      $('resultsList').hidden = true;
      $('resultsError').hidden = true;
      $('resultsEmpty').hidden = false;
      $('resultsEmpty').textContent = text;
      $('resultCounts').textContent = '';
    }

    function showError(text) {
      $('resultsList').hidden = true;
      $('resultsEmpty').hidden = true;
      $('resultsError').hidden = false;
      $('resultsError').textContent = text;
      $('resultCounts').textContent = '';
    }

    function renderScanSource() {
      var box = $('scanSource');
      var scan = state.lastScan;
      if (!scan) {
        box.hidden = true;
        return;
      }
      box.textContent = 'Scanned: ' + (scan.title || scan.url || 'current tab') + ' (' + scan.blocks.length + ' text blocks)';
      box.hidden = false;
    }

    function renderResultItem(r) {
      var item = el('li', 'fw-result');
      item.tabIndex = 0;
      item.setAttribute('role', 'button');
      item.title = r.raw;

      var head = el('div', 'fw-result-head');
      head.appendChild(el('span', 'fw-result-title', r.title));
      if (r.year) head.appendChild(el('span', 'fw-result-year', '(' + r.year + ')'));
      head.appendChild(el('span', 'fw-badge', Math.round(r.score * 100) + '%'));
      item.appendChild(head);

      var meta = [r.tab, r.altTitle, r.note].filter(Boolean).join(' · ');
      if (meta) item.appendChild(el('div', 'fw-result-meta', meta));

      var snippet = el('div', 'fw-result-snippet');
      snippet.appendChild(doc.createTextNode(r.snippet.before));
      snippet.appendChild(el('mark', null, r.snippet.match));
      snippet.appendChild(doc.createTextNode(r.snippet.after));
      item.appendChild(snippet);

      item.addEventListener('click', function () {
        revealBlock(r.blockIndex);
      });
      item.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          revealBlock(r.blockIndex);
        }
      });
      return item;
    }

    function renderResults(results) {
      if (!results.length) {
        showEmpty(NO_MATCHES);
        return;
      }
      $('resultsEmpty').hidden = true;
      $('resultsError').hidden = true;
      $('resultsList').hidden = false;
      $('resultCounts').textContent = results.length + (results.length === 1 ? ' match' : ' matches');
      var groups = lib.groupByTier(results);
      TIERS.forEach(function (tier) {
        var list = $('list' + capitalize(tier));
        list.textContent = '';
        groups[tier].forEach(function (r) {
          list.appendChild(renderResultItem(r));
        });
        $('count' + capitalize(tier)).textContent = String(groups[tier].length);
        list.parentNode.hidden = groups[tier].length === 0;
      });
    }

    // ---------- permission ----------

    function setBanner(show) {
      $('permissionBanner').hidden = !show;
    }

    /** Check only (never prompts); safe outside click handlers. */
    function checkPermission() {
      return Promise.resolve()
        .then(function () { return api.permissions.contains(HOST_PERMISSION); })
        .then(function (granted) {
          setBanner(!granted);
          return !!granted;
        })
        .catch(function () {
          setBanner(true);
          return false;
        });
    }

    /**
     * Ask for access. Call synchronously at the start of a click handler:
     * resolves true at once, without a prompt, when already granted.
     */
    function requestPermission() {
      var request;
      try {
        request = api.permissions.request(HOST_PERMISSION);
      } catch (e) {
        request = Promise.reject(e);
      }
      return Promise.resolve(request)
        .then(function (granted) {
          setBanner(!granted);
          return !!granted;
        })
        .catch(function () {
          setBanner(true);
          return false;
        });
    }

    // ---------- settings ----------

    function saveSettings(partial) {
      return lib.setSettings(api, partial).then(function (settings) {
        state.settings = settings;
        return settings;
      });
    }

    function sampleEntry() {
      var entries = hasDataset() ? state.dataset.entries : [];
      for (var i = 0; i < entries.length; i++) {
        if (entries[i].year) return entries[i];
      }
      return { title: 'The Guardian', year: '2006' };
    }

    /** Validate the pattern text and show an example or the error. Returns the parse result. */
    function previewPattern(text) {
      var parsed = lib.parsePattern(text);
      var error = $('patternError');
      var example = $('patternExample');
      if (!parsed.ok) {
        error.textContent = parsed.error;
        error.hidden = false;
        example.textContent = '';
        return parsed;
      }
      error.hidden = true;
      var sample = sampleEntry();
      example.textContent = 'Counts as exact: “' + lib.patternExample(parsed, sample.title, sample.year) + '”' +
        (parsed.hasYear ? '' : ' (years ignored)');
      return parsed;
    }

    /** Save a valid pattern and re-match the last scan with it. Resolves false when invalid. */
    function applyPattern(text) {
      var parsed = previewPattern(text);
      if (!parsed.ok) return Promise.resolve(false);
      return saveSettings({ exactPattern: parsed.source }).then(function () {
        state.compiled = null;
        rematch();
        return true;
      });
    }

    function applyThreshold(value) {
      var threshold = lib.clampThreshold(value);
      $('thresholdInput').value = String(threshold);
      $('thresholdValue').textContent = threshold.toFixed(2);
      return saveSettings({ fuzzyThreshold: threshold }).then(rematch);
    }

    /** Hours between automatic sheet downloads: 1-720, 24 when empty or not a number. */
    function applyTtl(value) {
      var hours = String(value).trim() === '' ? NaN : Math.round(Number(value));
      if (!isFinite(hours)) hours = 24;
      hours = Math.min(720, Math.max(1, hours));
      $('ttlInput').value = String(hours);
      return saveSettings({ cacheTtlHours: hours });
    }

    function renderPresets() {
      var box = $('patternPresets');
      box.textContent = '';
      lib.PATTERN_PRESETS.forEach(function (preset) {
        var chip = el('button', 'fw-chip', preset.label);
        chip.type = 'button';
        chip.title = preset.pattern;
        chip.addEventListener('click', function () {
          $('patternInput').value = preset.pattern;
          applyPattern(preset.pattern);
        });
        box.appendChild(chip);
      });
    }

    function fillSettingsForm() {
      var s = state.settings;
      var threshold = lib.clampThreshold(s.fuzzyThreshold);
      $('sheetUrlInput').value = s.sheetUrl || '';
      $('patternInput').value = s.exactPattern;
      previewPattern(s.exactPattern);
      $('thresholdInput').value = String(threshold);
      $('thresholdValue').textContent = threshold.toFixed(2);
      $('ttlInput').value = String(s.cacheTtlHours);
      $('autoScanToggle').checked = !!s.autoScan;
    }

    // ---------- matching ----------

    function hasDataset() {
      return !!(state.dataset && state.dataset.entries && state.dataset.entries.length);
    }

    function ensureCompiled() {
      if (!state.compiled) {
        state.compiled = lib.compileDataset(state.dataset.entries, { pattern: state.settings.exactPattern });
      }
      return state.compiled;
    }

    /** Re-run matching on the last scanned page text (after a list or settings change). */
    function rematch() {
      if (!state.lastScan || !hasDataset()) return;
      state.results = lib.matchBlocks(ensureCompiled(), state.lastScan.blocks, {
        fuzzyThreshold: state.settings.fuzzyThreshold
      });
      renderScanSource();
      renderResults(state.results);
    }

    // ---------- scanning ----------

    function queryActiveTab() {
      return Promise.resolve(api.tabs.query({ active: true, currentWindow: true })).then(function (tabs) {
        var tab = tabs && tabs[0];
        if (!tab || tab.id == null) throw new Error('There is no active tab to scan.');
        return tab;
      });
    }

    /** Value returned by an injected function, from executeScript's results. */
    function injectionResult(results) {
      var first = results && results[0];
      if (!first || first.error || first.result === undefined) throw new Error(CANT_SCAN);
      return first.result;
    }

    function extractFrom(tabId) {
      return Promise.resolve()
        .then(function () {
          return api.scripting.executeScript({ target: { tabId: tabId }, world: ISOLATED, files: ['content.js'] });
        })
        .then(function () {
          return api.scripting.executeScript({ target: { tabId: tabId }, world: ISOLATED, func: callExtract });
        })
        .then(injectionResult, function () { throw new Error(CANT_SCAN); });
    }

    /** Read the active tab and match it. Assumes the permission is granted. */
    function runScan() {
      if (!hasDataset()) {
        showEmpty(EMPTY_HINT);
        return Promise.resolve();
      }
      showEmpty('Scanning…');
      return queryActiveTab()
        .then(function (tab) {
          return extractFrom(tab.id).then(function (payload) {
            state.lastScan = {
              tabId: tab.id,
              url: payload.url || tab.url || '',
              title: payload.title || tab.title || '',
              blocks: payload.blocks || []
            };
            rematch();
          });
        })
        .catch(function (e) {
          showError(errorText(e));
        });
    }

    function revealBlock(index) {
      var scan = state.lastScan;
      if (!scan) return Promise.resolve(false);
      return Promise.resolve()
        .then(function () {
          return api.scripting.executeScript({ target: { tabId: scan.tabId }, world: ISOLATED, func: callReveal, args: [index] });
        })
        .then(function (results) {
          return !!injectionResult(results).ok;
        })
        .catch(function () {
          return false;
        })
        .then(function (ok) {
          if (!ok) showNote(GONE, 'warning');
          return ok;
        });
    }

    // ---------- loading lists ----------

    function storeDataset(dataset) {
      return lib.setDataset(api, dataset).then(function () {
        state.dataset = dataset;
        state.compiled = null;
        renderHeader();
        rematch();
        return dataset;
      });
    }

    function loadSheet(url) {
      return lib.loadFromSheetUrl(url, { XLSX: env.XLSX, fetchImpl: env.fetch }).then(function (tabs) {
        var entries = [];
        var tabCounts = {};
        tabs.forEach(function (t) {
          var parsed = lib.parseLines(t.lines, t.tab);
          entries = entries.concat(parsed);
          tabCounts[t.tab] = parsed.length;
        });
        if (!entries.length) throw new Error('The spreadsheet has no rows with titles.');
        return saveSettings({ sheetUrl: url }).then(function () {
          return storeDataset(lib.makeDataset(entries, {
            source: 'sheet',
            sourceUrl: url,
            loadedAt: now(),
            tabCounts: tabCounts
          }));
        });
      });
    }

    function handleScanClick() {
      if (!hasDataset()) {
        showEmpty(EMPTY_HINT);
        return Promise.resolve();
      }
      return requestPermission().then(function (granted) {
        if (!granted) {
          showError('Click “Grant access to websites” above, then scan again.');
          return undefined;
        }
        return runScan();
      });
    }

    function handleLoadSheet() {
      var url = $('sheetUrlInput').value.trim();
      if (!url) {
        showSettingsMessage('Paste the link of your Google Sheet first.', 'error');
        return Promise.resolve();
      }
      return requestPermission().then(function (granted) {
        if (!granted) {
          showSettingsMessage('FinderWeb needs access to websites to download the sheet.', 'error');
          return undefined;
        }
        $('loadSheetBtn').disabled = true;
        showSettingsMessage('Downloading the spreadsheet…', null);
        return loadSheet(url)
          .then(function (ds) {
            showSettingsMessage('Loaded ' + count(ds.entries.length, 'title') + ' from ' + count(Object.keys(ds.meta.tabCounts).length, 'tab') + '.', 'success');
          }, function (e) {
            showSettingsMessage(errorText(e), 'error');
          })
          .then(function () {
            $('loadSheetBtn').disabled = false;
          });
      });
    }

    function handleLoadManual() {
      var entries = lib.parseLines($('manualListInput').value.split(/\r?\n/), 'Manual');
      if (!entries.length) {
        showSettingsMessage('Paste at least one title first.', 'error');
        return Promise.resolve();
      }
      var dataset = lib.makeDataset(entries, {
        source: 'manual',
        sourceUrl: null,
        loadedAt: now(),
        tabCounts: { Manual: entries.length }
      });
      return storeDataset(dataset).then(function () {
        showSettingsMessage('Loaded ' + count(entries.length, 'title') + ' from the manual list.', 'success');
      }, function (e) {
        showSettingsMessage(errorText(e), 'error');
      });
    }

    function handleReload() {
      var ds = state.dataset;
      if (!hasDataset()) {
        showNote('Nothing to reload yet. Load a list in Settings.', 'warning');
        return Promise.resolve();
      }
      if (ds.meta.source !== 'sheet' || !ds.meta.sourceUrl) {
        showNote("A manual list can't be downloaded again. Edit it in Settings and click Load list.", 'warning');
        return Promise.resolve();
      }
      return requestPermission().then(function (granted) {
        if (!granted) {
          showNote('FinderWeb needs access to websites to download the sheet.', 'warning');
          return undefined;
        }
        $('reloadBtn').disabled = true;
        return loadSheet(ds.meta.sourceUrl)
          .then(function () {
            showNote('Reloaded from Google Sheet.', 'success');
          }, function (e) {
            showNote('Reload failed, still using the cached list: ' + errorText(e), 'warning');
          })
          .then(function () {
            $('reloadBtn').disabled = false;
          });
      });
    }

    function handleClearCache() {
      return lib.clearDataset(api).then(function () {
        state.dataset = null;
        state.compiled = null;
        state.lastScan = null;
        state.results = [];
        renderHeader();
        renderScanSource();
        showEmpty(EMPTY_HINT);
        showSettingsMessage('Cached list cleared.', 'success');
      });
    }

    // ---------- automatic scans ----------

    function isOurWindow(windowId) {
      return state.windowId === null || windowId === state.windowId;
    }

    function scheduleAutoScan() {
      if (!state.settings || !state.settings.autoScan || !hasDataset()) return;
      clearTimer(state.scanTimer);
      state.scanTimer = setTimer(function () {
        checkPermission().then(function (granted) {
          if (granted) return runScan();
          return undefined;
        });
      }, AUTO_SCAN_DELAY_MS);
    }

    function wireTabListeners() {
      api.tabs.onActivated.addListener(function (info) {
        if (info && isOurWindow(info.windowId)) scheduleAutoScan();
      });
      api.tabs.onUpdated.addListener(function (tabId, changeInfo, tab) {
        if (changeInfo && changeInfo.status === 'complete' && tab && tab.active && isOurWindow(tab.windowId)) {
          scheduleAutoScan();
        }
      });
    }

    function wireControls() {
      doc.querySelectorAll('.fw-navbtn').forEach(function (btn) {
        btn.addEventListener('click', function () {
          switchView(btn.getAttribute('data-view'));
        });
      });
      $('scanBtn').addEventListener('click', handleScanClick);
      $('reloadBtn').addEventListener('click', handleReload);
      $('grantPermBtn').addEventListener('click', function () {
        requestPermission();
      });
      $('loadSheetBtn').addEventListener('click', handleLoadSheet);
      $('loadManualBtn').addEventListener('click', handleLoadManual);
      $('clearCacheBtn').addEventListener('click', handleClearCache);
      $('patternInput').addEventListener('input', function () {
        previewPattern($('patternInput').value);
      });
      $('patternInput').addEventListener('change', function () {
        applyPattern($('patternInput').value);
      });
      $('thresholdInput').addEventListener('input', function () {
        $('thresholdValue').textContent = Number($('thresholdInput').value).toFixed(2);
      });
      $('thresholdInput').addEventListener('change', function () {
        applyThreshold($('thresholdInput').value);
      });
      $('ttlInput').addEventListener('change', function () {
        applyTtl($('ttlInput').value);
      });
      $('autoScanToggle').addEventListener('change', function () {
        saveSettings({ autoScan: $('autoScanToggle').checked });
      });
    }

    // ---------- start-up ----------

    function currentWindowId() {
      if (!api.windows || typeof api.windows.getCurrent !== 'function') return Promise.resolve(null);
      return Promise.resolve()
        .then(function () { return api.windows.getCurrent(); })
        .then(function (win) {
          return win && win.id != null ? win.id : null;
        }, function () {
          return null;
        });
    }

    function refreshIfStale() {
      var ds = state.dataset;
      if (ds.meta.source !== 'sheet' || !ds.meta.sourceUrl) return null;
      if (!lib.isStale(ds, state.settings.cacheTtlHours, now())) return null;
      return loadSheet(ds.meta.sourceUrl).then(function () {
        showNote('Your list was refreshed from Google Sheet.', 'success');
      }, function (e) {
        showNote('Could not refresh the sheet, using the cached list: ' + errorText(e), 'warning');
      });
    }

    function init() {
      return Promise.all([lib.getSettings(api), lib.getDataset(api), currentWindowId()])
        .then(function (values) {
          state.settings = values[0];
          state.windowId = values[2];
          if (!lib.parsePattern(state.settings.exactPattern).ok) state.settings.exactPattern = lib.DEFAULT_PATTERN;
          var upgrade = lib.upgradeDataset(values[1], lib.parseLine);
          state.dataset = upgrade.dataset;
          return upgrade.upgraded ? lib.setDataset(api, upgrade.dataset) : undefined;
        })
        .then(function () {
          renderHeader();
          renderPresets();
          fillSettingsForm();
          if (!state.wired) {
            wireControls();
            wireTabListeners();
            state.wired = true;
          }
          showEmpty(EMPTY_HINT);
          return checkPermission();
        })
        .then(function (granted) {
          if (!granted || !hasDataset()) return undefined;
          return Promise.all([
            state.settings.autoScan ? runScan() : null,
            refreshIfStale()
          ]);
        });
    }

    function boot() {
      return init().catch(function (e) {
        showError(errorText(e));
      });
    }

    return {
      state: state,
      boot: boot,
      init: init,
      runScan: runScan,
      rematch: rematch,
      revealBlock: revealBlock,
      switchView: switchView,
      checkPermission: checkPermission,
      requestPermission: requestPermission,
      previewPattern: previewPattern,
      applyPattern: applyPattern,
      applyThreshold: applyThreshold,
      applyTtl: applyTtl,
      scheduleAutoScan: scheduleAutoScan,
      handleScanClick: handleScanClick,
      handleLoadSheet: handleLoadSheet,
      handleLoadManual: handleLoadManual,
      handleReload: handleReload,
      handleClearCache: handleClearCache
    };
  }

  /** Start the panel against the real page globals. */
  function autoBoot(win) {
    var lib = win.FinderWeb;
    var panel = createPanel({
      document: win.document,
      api: lib.api,
      lib: lib,
      XLSX: win.XLSX,
      fetch: typeof win.fetch === 'function' ? win.fetch.bind(win) : undefined
    });
    if (win.document.readyState === 'loading') {
      win.document.addEventListener('DOMContentLoaded', panel.boot);
    } else {
      panel.boot();
    }
    return panel;
  }

  return {
    HOST_PERMISSION: HOST_PERMISSION,
    callExtract: callExtract,
    callReveal: callReveal,
    createPanel: createPanel,
    autoBoot: autoBoot
  };
});
