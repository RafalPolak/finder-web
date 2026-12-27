/**
 * Side panel (Chrome) / sidebar (Firefox) logic.
 *
 * createPanel(env) builds the panel against an injected environment:
 *   env.document, env.api (chrome/browser), env.lib (the FinderWeb.* lib
 *   functions), env.XLSX, env.fetch, and optionally env.console,
 *   env.setTimeout, env.clearTimeout and env.now for tests.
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
 * Overlapping work: scans and downloads take time, and the user can switch
 * tabs or load another list meanwhile. Each one takes a number when it starts
 * (state.scanId, state.listId) and is dropped if a newer one has started by
 * the time it finishes, so an old answer never replaces a newer one.
 *
 * Logging: every step writes a line to the panel's developer console through
 * log.js, which also says what must stay out of the log.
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

  /*
   * The next two are serialized by scripting.executeScript and run inside the
   * page, so they cannot use anything defined in this file.
   */

  /** Read the page's text blocks (see content.js). */
  function callExtract() {
    return globalThis.__finderweb.extract();
  }

  /** Scroll to a block of the last scan and flash it. */
  function callReveal(index) {
    return globalThis.__finderweb.reveal(index);
  }

  /** What to tell the user about an error. */
  function errorText(e) {
    return e && e.message ? e.message : 'Something went wrong.';
  }

  /** "exact" -> "Exact", as in the element ids listExact and countExact. */
  function capitalize(s) {
    return s.charAt(0).toUpperCase() + s.slice(1);
  }

  /** "1 title", "2 titles". */
  function count(n, word) {
    return n + ' ' + word + (n === 1 ? '' : 's');
  }

  /** Build the panel for the given environment; nothing happens until boot() or init(). */
  function createPanel(env) {
    var doc = env.document;
    var api = env.api;
    var lib = env.lib;
    var setTimer = env.setTimeout || setTimeout;
    var clearTimer = env.clearTimeout || clearTimeout;
    var now = env.now || Date.now;
    var log = lib.createLogger('panel', env.console);

    var state = {
      settings: null,             // user settings (see store.js)
      dataset: null,              // the loaded list, or null
      compiled: null,             // the list prepared for matching; null = prepare it again
      lastScan: null,             // {tabId, url, title, blocks, complete} of the last scanned page
      windowId: null,             // the browser window this panel belongs to; null = unknown
      scanId: 0,                  // number of the newest scan
      listId: 0,                  // number of the newest change to the list
      saving: Promise.resolve(),  // settles when the last queued settings change is stored
      scanTimer: null,
      noteTimer: null,
      wired: false
    };

    /** Element of panel.html by id. */
    function $(id) {
      return doc.getElementById(id);
    }

    /** Create an element. Text is set as text, never parsed as HTML. */
    function el(tag, className, text) {
      var node = doc.createElement(tag);
      if (className) node.className = className;
      if (text !== undefined) node.textContent = text;
      return node;
    }

    // ---------- views and messages ----------

    /** Show 'results' or 'settings'. */
    function switchView(view) {
      doc.querySelectorAll('.fw-navbtn').forEach(function (btn) {
        btn.classList.toggle('is-active', btn.getAttribute('data-view') === view);
      });
      $('resultsView').hidden = view !== 'results';
      $('settingsView').hidden = view !== 'settings';
    }

    /** Describe the loaded list: how many titles, from where, loaded when, and per tab. */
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

    /** A short note in the header, visible in both views, that disappears again. kind: 'success' | 'warning'. */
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

    /** The message at the bottom of Settings; stays until the next one. kind: 'success' | 'error' | null. */
    function showSettingsMessage(text, kind) {
      var box = $('settingsMessage');
      box.textContent = text;
      box.className = 'fw-message' + (kind ? ' is-' + kind : '');
      box.hidden = false;
    }

    /** Replace the results with a hint. */
    function showEmpty(text) {
      $('resultsList').hidden = true;
      $('resultsError').hidden = true;
      $('resultsEmpty').hidden = false;
      $('resultsEmpty').textContent = text;
      $('resultCounts').textContent = '';
    }

    /** Replace the results with an error. */
    function showError(text) {
      $('resultsList').hidden = true;
      $('resultsEmpty').hidden = true;
      $('resultsError').hidden = false;
      $('resultsError').textContent = text;
      $('resultCounts').textContent = '';
    }

    /** Say which page the results are from, and when only a part of it was read. */
    function renderScanSource() {
      var box = $('scanSource');
      var scan = state.lastScan;
      if (!scan) {
        box.hidden = true;
        return;
      }
      box.textContent = 'Scanned: ' + (scan.title || scan.url || 'current tab') + ' (' +
        (scan.complete ? '' : 'very long page, only the first ') + scan.blocks.length + ' text blocks)';
      box.hidden = false;
    }

    /** One result; clicking it, or Enter or Space, shows the text on the page. */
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

    /** Show the results in their three groups, hiding the empty ones. */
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

    /** Show or hide the "Grant access to websites" banner. */
    function setBanner(show) {
      $('permissionBanner').hidden = !show;
    }

    /** Check only (never prompts); safe outside click handlers. */
    function checkPermission() {
      return Promise.resolve()
        .then(function () { return api.permissions.contains(HOST_PERMISSION); })
        .then(function (granted) {
          log.debug('Website access checked', { granted: !!granted });
          setBanner(!granted);
          return !!granted;
        })
        .catch(function (e) {
          log.warn('Website access could not be checked', { error: e });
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
          if (granted) log.debug('Website access granted');
          else log.warn('Website access refused');
          setBanner(!granted);
          return !!granted;
        })
        .catch(function (e) {
          log.warn('Website access could not be requested', { error: e });
          setBanner(true);
          return false;
        });
    }

    // ---------- settings ----------

    /**
     * Store changed settings. Changes are queued, because storing one means
     * reading and writing all of them: two at once would lose the first.
     */
    function saveSettings(partial) {
      var save = state.saving
        .then(function () { return lib.setSettings(api, partial); })
        .then(function (settings) {
          state.settings = settings;
          log.info('Settings saved', { changed: Object.keys(partial) });
          return settings;
        });
      state.saving = save.catch(function () {}); // a failed change must not block the next one
      return save;
    }

    /** For settings controls: a change that was not kept must not go unnoticed. */
    function reportSettingError(e) {
      log.error('Setting could not be applied', { error: e });
      showNote('Could not apply the setting: ' + errorText(e), 'warning');
    }

    /** A title with a year from the user's own list for the pattern example, or a made-up one. */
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

    /** Save the fuzzy similarity (kept within its limits) and re-match the last scan with it. */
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

    /** The buttons under the pattern field that fill in the common patterns. */
    function renderPresets() {
      var box = $('patternPresets');
      box.textContent = '';
      lib.PATTERN_PRESETS.forEach(function (preset) {
        var chip = el('button', 'fw-chip', preset.label);
        chip.type = 'button';
        chip.title = preset.pattern;
        chip.addEventListener('click', function () {
          $('patternInput').value = preset.pattern;
          applyPattern(preset.pattern).catch(reportSettingError);
        });
        box.appendChild(chip);
      });
    }

    /** Put the stored settings into the controls. */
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

    /** True when a list with at least one title is loaded. */
    function hasDataset() {
      return !!(state.dataset && state.dataset.entries && state.dataset.entries.length);
    }

    /** The list prepared for matching; done once per list and pattern. */
    function ensureCompiled() {
      if (!state.compiled) {
        var started = now();
        state.compiled = lib.compileDataset(state.dataset.entries, { pattern: state.settings.exactPattern });
        log.info('List prepared for matching', {
          titles: state.dataset.entries.length,
          unmatchable: state.compiled.unmatchable,
          pattern: state.compiled.pattern.source,
          ms: now() - started
        });
      }
      return state.compiled;
    }

    /** Re-run matching on the last scanned page text (after a list or settings change). */
    function rematch() {
      if (!state.lastScan || !hasDataset()) return;
      var compiled = ensureCompiled();
      var started = now();
      var results = lib.matchBlocks(compiled, state.lastScan.blocks, {
        fuzzyThreshold: state.settings.fuzzyThreshold
      });
      var groups = lib.groupByTier(results);
      log.info('Page matched', {
        blocks: state.lastScan.blocks.length,
        exact: groups.exact.length,
        partial: groups.partial.length,
        fuzzy: groups.fuzzy.length,
        ms: now() - started
      });
      renderScanSource();
      renderResults(results);
    }

    // ---------- scanning ----------

    /** The tab to scan: the active one in the panel's window. */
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

    /**
     * Text blocks of a tab. Browsers refuse their own pages and the extension
     * stores; the user gets one plain message, the log the actual reason.
     */
    function extractFrom(tabId) {
      return Promise.resolve()
        .then(function () {
          return api.scripting.executeScript({ target: { tabId: tabId }, world: ISOLATED, files: ['content.js'] });
        })
        .then(function () {
          return api.scripting.executeScript({ target: { tabId: tabId }, world: ISOLATED, func: callExtract });
        })
        .then(injectionResult, function (e) {
          log.warn('The browser refused to read the page', { tab: tabId, error: e });
          throw new Error(CANT_SCAN);
        });
    }

    /**
     * Read the active tab and match it. Assumes the permission is granted.
     * `trigger` says in the log what started the scan.
     */
    function runScan(trigger) {
      var scanId = ++state.scanId;
      if (!hasDataset()) {
        showEmpty(EMPTY_HINT);
        return Promise.resolve();
      }

      /** True when another scan has started, or the list was cleared, since this one began. */
      function isOutdated() {
        if (scanId === state.scanId) return false;
        log.debug('Scan dropped, a newer one replaced it', { scan: scanId });
        return true;
      }

      log.info('Scan started', { scan: scanId, trigger: trigger });
      showEmpty('Scanning…');
      return queryActiveTab()
        .then(function (tab) {
          return extractFrom(tab.id).then(function (payload) {
            if (isOutdated()) return;
            var stats = payload.stats || {};
            state.lastScan = {
              tabId: tab.id,
              url: payload.url || tab.url || '',
              title: payload.title || tab.title || '',
              blocks: payload.blocks || [],
              complete: payload.complete !== false
            };
            log.info('Page read', {
              scan: scanId,
              tab: tab.id,
              elements: stats.elements,
              blocks: state.lastScan.blocks.length,
              ms: stats.ms
            });
            if (!state.lastScan.complete) log.warn('The page is too long, the rest of it was not read', { scan: scanId });
            rematch();
          });
        })
        .catch(function (e) {
          if (isOutdated()) return;
          log.error('Scan failed', { scan: scanId, error: e });
          showError(errorText(e));
        });
    }

    /** Scroll the scanned page to a block. Resolves false, with a note, when it is no longer there. */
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
        .catch(function (e) {
          log.warn('The page could not be reached to show a match', { tab: scan.tabId, error: e });
          return false;
        })
        .then(function (ok) {
          log.debug('Match shown on the page', { tab: scan.tabId, block: index, found: ok });
          if (!ok) showNote(GONE, 'warning');
          return ok;
        });
    }

    // ---------- loading lists ----------

    /**
     * Store a list and make it the current one. `listId` is the number the
     * load took when it started. Resolves with the list, or with null when a
     * newer load, or Clear, came in between; the list is then dropped.
     */
    function storeDataset(dataset, listId) {
      if (listId !== state.listId) {
        log.info('List dropped, a newer change replaced it', { list: listId });
        return Promise.resolve(null);
      }
      return lib.setDataset(api, dataset).then(function () {
        // Storage applies writes in order, so a newer change has already replaced this one there.
        if (listId !== state.listId) return null;
        state.dataset = dataset;
        state.compiled = null;
        log.info('List stored', { list: listId, source: dataset.meta.source, titles: dataset.entries.length });
        renderHeader();
        rematch();
        return dataset;
      });
    }

    /** Download a sheet and make it the current list. Resolves like storeDataset. */
    function loadSheet(url) {
      var listId = ++state.listId;
      return lib.loadFromSheetUrl(url, {
        XLSX: env.XLSX,
        fetchImpl: env.fetch,
        log: lib.createLogger('sheet', env.console)
      }).then(function (tabs) {
        var entries = [];
        var tabCounts = {};
        tabs.forEach(function (t) {
          var parsed = lib.parseLines(t.lines, t.tab);
          entries = entries.concat(parsed);
          tabCounts[t.tab] = parsed.length;
        });
        if (!entries.length) throw new Error('The spreadsheet has no rows with titles.');
        return storeDataset(lib.makeDataset(entries, {
          source: 'sheet',
          sourceUrl: url,
          loadedAt: now(),
          tabCounts: tabCounts
        }), listId);
      }).then(function (dataset) {
        if (!dataset) return null;
        return saveSettings({ sheetUrl: url }).then(function () { return dataset; });
      });
    }

    /** While a requested download runs, a second one could only get in its way. */
    function setDownloading(active) {
      $('loadSheetBtn').disabled = active;
      $('reloadBtn').disabled = active;
    }

    /*
     * Click handlers. Those that need website access must call
     * requestPermission() before anything asynchronous (see the top of this
     * file).
     */

    /** Scan now. */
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
        return runScan('button');
      });
    }

    /** Settings > Load from Sheet. */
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
        setDownloading(true);
        showSettingsMessage('Downloading the spreadsheet…', null);
        return loadSheet(url)
          .then(function (ds) {
            if (!ds) return; // replaced by a newer change, which has shown its own message
            showSettingsMessage('Loaded ' + count(ds.entries.length, 'title') + ' from ' + count(Object.keys(ds.meta.tabCounts).length, 'tab') + '.', 'success');
          })
          .catch(function (e) {
            log.error('Sheet could not be loaded', { error: e });
            showSettingsMessage(errorText(e), 'error');
          })
          .then(function () {
            setDownloading(false);
          });
      });
    }

    /** Settings > Load list. */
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
      return storeDataset(dataset, ++state.listId).then(function (ds) {
        if (ds) showSettingsMessage('Loaded ' + count(entries.length, 'title') + ' from the manual list.', 'success');
      }).catch(function (e) {
        log.error('Manual list could not be stored', { error: e });
        showSettingsMessage(errorText(e), 'error');
      });
    }

    /** Reload: download the current sheet again. */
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
        setDownloading(true);
        return loadSheet(ds.meta.sourceUrl)
          .then(function (loaded) {
            if (loaded) showNote('Reloaded from Google Sheet.', 'success');
          })
          .catch(function (e) {
            log.error('Sheet could not be reloaded', { error: e });
            showNote('Reload failed, still using the cached list: ' + errorText(e), 'warning');
          })
          .then(function () {
            setDownloading(false);
          });
      });
    }

    /** Settings > Clear cached list. Also drops scans and downloads that are still running. */
    function handleClearCache() {
      state.listId++;
      return lib.clearDataset(api).then(function () {
        state.scanId++;
        clearTimer(state.scanTimer);
        state.dataset = null;
        state.compiled = null;
        state.lastScan = null;
        log.info('Cached list cleared');
        renderHeader();
        renderScanSource();
        showEmpty(EMPTY_HINT);
        showSettingsMessage('Cached list cleared.', 'success');
      }).catch(function (e) {
        log.error('Cached list could not be cleared', { error: e });
        showSettingsMessage('Could not clear the list: ' + errorText(e), 'error');
      });
    }

    // ---------- automatic scans ----------

    /** Tab events arrive from every window; only this panel's own matter. */
    function isOurWindow(windowId) {
      return state.windowId === null || windowId === state.windowId;
    }

    /**
     * Scan soon, unless auto-scan is off. The delay merges bursts of events
     * (switching to a tab that also finishes loading) into one scan. `trigger`
     * says in the log what happened.
     */
    function scheduleAutoScan(trigger) {
      if (!state.settings || !state.settings.autoScan || !hasDataset()) return;
      clearTimer(state.scanTimer);
      state.scanTimer = setTimer(function () {
        checkPermission().then(function (granted) {
          if (granted) return runScan(trigger);
          return undefined;
        });
      }, AUTO_SCAN_DELAY_MS);
    }

    /** Follow tab switches and finished page loads for auto-scan. */
    function wireTabListeners() {
      api.tabs.onActivated.addListener(function (info) {
        if (info && isOurWindow(info.windowId)) scheduleAutoScan('tab switch');
      });
      api.tabs.onUpdated.addListener(function (tabId, changeInfo, tab) {
        if (changeInfo && changeInfo.status === 'complete' && tab && tab.active && isOurWindow(tab.windowId)) {
          scheduleAutoScan('page load');
        }
      });
    }

    /** Connect the buttons and fields of panel.html. */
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
        applyPattern($('patternInput').value).catch(reportSettingError);
      });
      $('thresholdInput').addEventListener('input', function () {
        $('thresholdValue').textContent = Number($('thresholdInput').value).toFixed(2);
      });
      $('thresholdInput').addEventListener('change', function () {
        applyThreshold($('thresholdInput').value).catch(reportSettingError);
      });
      $('ttlInput').addEventListener('change', function () {
        applyTtl($('ttlInput').value).catch(reportSettingError);
      });
      $('autoScanToggle').addEventListener('change', function () {
        saveSettings({ autoScan: $('autoScanToggle').checked }).catch(reportSettingError);
      });
    }

    // ---------- start-up ----------

    /** Id of the panel's window, or null when the browser does not tell. */
    function currentWindowId() {
      if (!api.windows || typeof api.windows.getCurrent !== 'function') return Promise.resolve(null);
      return Promise.resolve()
        .then(function () { return api.windows.getCurrent(); })
        .then(function (win) {
          return win && win.id != null ? win.id : null;
        }, function (e) {
          log.warn('Unknown window, tab events of every window will count', { error: e });
          return null;
        });
    }

    /** Version of the extension from its manifest, for the log. */
    function extensionVersion() {
      return api.runtime && typeof api.runtime.getManifest === 'function' ? api.runtime.getManifest().version : undefined;
    }

    /** Download the sheet again in the background when the cached list is older than the user wants. */
    function refreshIfStale() {
      var ds = state.dataset;
      if (ds.meta.source !== 'sheet' || !ds.meta.sourceUrl) return null;
      if (!lib.isStale(ds, state.settings.cacheTtlHours, now())) return null;
      log.info('Cached list is out of date, downloading the sheet again');
      return loadSheet(ds.meta.sourceUrl).then(function (loaded) {
        if (loaded) showNote('Your list was refreshed from Google Sheet.', 'success');
      }).catch(function (e) {
        log.error('Sheet could not be refreshed', { error: e });
        showNote('Could not refresh the sheet, using the cached list: ' + errorText(e), 'warning');
      });
    }

    /** Load settings and list, show them, then scan and refresh if the settings and access allow it. */
    function init() {
      log.info('Panel starting', { version: extensionVersion() });
      return Promise.all([lib.getSettings(api), lib.getDataset(api), currentWindowId()])
        .then(function (values) {
          state.settings = values[0];
          state.windowId = values[2];
          if (!lib.parsePattern(state.settings.exactPattern).ok) {
            log.warn('The stored pattern is invalid, using the default');
            state.settings.exactPattern = lib.DEFAULT_PATTERN;
          }
          var upgrade = lib.upgradeDataset(values[1], lib.parseLine);
          state.dataset = upgrade.dataset;
          log.info('Settings and list loaded', {
            titles: hasDataset() ? state.dataset.entries.length : 0,
            source: hasDataset() ? state.dataset.meta.source : undefined,
            autoScan: state.settings.autoScan,
            fuzzy: state.settings.fuzzyThreshold,
            cacheHours: state.settings.cacheTtlHours
          });
          if (!upgrade.upgraded) return undefined;
          log.info('Cached list converted from an older version');
          return lib.setDataset(api, upgrade.dataset);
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
            state.settings.autoScan ? runScan('start-up') : null,
            refreshIfStale()
          ]);
        });
    }

    /** init() for the real page: a failure is shown in the panel instead of leaving it blank. */
    function boot() {
      return init().catch(function (e) {
        log.error('Panel could not start', { error: e });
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
      console: win.console,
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
