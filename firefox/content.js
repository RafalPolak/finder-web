/**
 * Page-side helper. The panel injects this file on demand with
 * scripting.executeScript (it is never an always-on content script) and then
 * calls the functions it installs, again through scripting.executeScript:
 *
 *   globalThis.__finderweb.extract()   -> { blocks: [{i, text}], url, title }
 *   globalThis.__finderweb.reveal(i)   -> scrolls block i into view, flashes it
 *
 * Calling through executeScript instead of runtime messaging matters: Chrome
 * does not support returning a Promise from a runtime.onMessage listener,
 * while executeScript returns the function's value in both browsers.
 *
 * Blocks: every visible element of a "candidate" tag (div, td, a, span, ...)
 * yields one block with its text, so a row and the cells inside it are all
 * blocks; the matcher picks the smallest block that matches. Text is joined
 * with spaces at block-element boundaries, so minified markup such as
 * <div>The Guardian</div><div>2006</div> reads "The Guardian 2006", not
 * "The Guardian2006". Image alt text is included (poster grids often carry
 * the title only there). Identical texts are kept once.
 *
 * Loaded as a classic script in the page (installs globalThis.__finderweb
 * once per page) and as a CommonJS module in Node (unit tests with jsdom).
 */
(function (root, factory) {
  var mod = factory();
  if (typeof module === 'object' && module && module.exports) {
    module.exports = mod;
  } else if (!root.__finderweb) {
    root.__finderweb = mod.createContentApi(root.document, root);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var CANDIDATE_TAGS = toSet([
    'P', 'DIV', 'LI', 'TD', 'TH', 'TR', 'DT', 'DD', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
    'A', 'SPAN', 'B', 'STRONG', 'EM', 'I', 'ARTICLE', 'SECTION', 'FIGCAPTION', 'CAPTION',
    'SUMMARY', 'LABEL', 'BUTTON'
  ]);
  var BREAK_TAGS = toSet([
    'P', 'DIV', 'LI', 'TD', 'TH', 'TR', 'TABLE', 'TBODY', 'THEAD', 'TFOOT', 'UL', 'OL', 'DL', 'DT', 'DD',
    'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'ARTICLE', 'SECTION', 'HEADER', 'FOOTER', 'NAV', 'MAIN', 'ASIDE',
    'FORM', 'FIELDSET', 'BLOCKQUOTE', 'PRE', 'FIGURE', 'FIGCAPTION', 'CAPTION', 'SUMMARY', 'DETAILS',
    'BR', 'HR', 'LABEL', 'BUTTON'
  ]);
  // Not page content: code, embedded documents and form fields (a text box or
  // a closed drop-down is not something the user reads on the page).
  var SKIP_TAGS = toSet([
    'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'IFRAME', 'OBJECT', 'CANVAS', 'HEAD',
    'TEXTAREA', 'SELECT'
  ]);

  var DEFAULTS = { maxBlocks: 5000, maxBlockLength: 300, flashMs: 2000 };

  function toSet(list) {
    var set = {};
    for (var i = 0; i < list.length; i++) set[list[i]] = true;
    return set;
  }

  function tagOf(el) {
    return String(el.nodeName).toUpperCase();
  }

  /**
   * Visible text of an element, with spaces at block boundaries, collapsed
   * whitespace, and at most `limit` characters.
   */
  function collectText(el, limit) {
    var parts = [];
    var length = 0;

    function walk(node) {
      for (var child = node.firstChild; child && length < limit; child = child.nextSibling) {
        if (child.nodeType === 3) {
          parts.push(child.data);
          length += child.data.length;
        } else if (child.nodeType === 1) {
          var tag = tagOf(child);
          if (SKIP_TAGS[tag] || child.hidden) continue;
          if (tag === 'IMG') {
            var alt = child.getAttribute('alt');
            if (alt) {
              parts.push(' ', alt, ' ');
              length += alt.length + 2;
            }
            continue;
          }
          var isBreak = BREAK_TAGS[tag] === true;
          if (isBreak) parts.push(' ');
          walk(child);
          if (isBreak) parts.push(' ');
        }
      }
    }

    walk(el);
    var text = parts.join('').replace(/\s+/g, ' ').trim();
    return text.length > limit ? text.slice(0, limit) : text;
  }

  /** Rendered and not hidden by CSS. `display: contents` boxes have no size but their text shows. */
  function isVisible(el, win) {
    var style = win.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false;
    if (style.opacity === '0') return false;
    if (style.display === 'contents') return true;
    var rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  /** The page API installed as globalThis.__finderweb. */
  function createContentApi(doc, win, options) {
    var opts = {};
    for (var k in DEFAULTS) opts[k] = options && options[k] !== undefined ? options[k] : DEFAULTS[k];
    var elements = [];

    function extract() {
      var blocks = [];
      var found = [];
      var seen = {};
      var body = doc.body;
      if (body) {
        // 1 = accept, 2 = reject the element and everything inside it.
        var walker = doc.createTreeWalker(body, 1, {
          acceptNode: function (node) {
            if (SKIP_TAGS[tagOf(node)] || node.hidden) return 2;
            return win.getComputedStyle(node).display === 'none' ? 2 : 1;
          }
        });
        for (var node = walker.nextNode(); node && blocks.length < opts.maxBlocks; node = walker.nextNode()) {
          if (!CANDIDATE_TAGS[tagOf(node)]) continue;
          var text = collectText(node, opts.maxBlockLength);
          if (text.length < 2 || seen[text] === true) continue;
          if (!isVisible(node, win)) continue;
          seen[text] = true;
          blocks.push({ i: blocks.length, text: text });
          found.push(node);
        }
      }
      elements = found;
      return { blocks: blocks, url: String(doc.location && doc.location.href || ''), title: String(doc.title || '') };
    }

    function reveal(index) {
      var el = elements[index];
      if (!el || !el.isConnected) return { ok: false };
      if (typeof el.scrollIntoView === 'function') el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      var previousOutline = el.style.outline;
      var previousOffset = el.style.outlineOffset;
      el.style.outline = '3px solid #ff5722';
      el.style.outlineOffset = '2px';
      win.setTimeout(function () {
        el.style.outline = previousOutline;
        el.style.outlineOffset = previousOffset;
      }, opts.flashMs);
      return { ok: true };
    }

    return { extract: extract, reveal: reveal };
  }

  return {
    CANDIDATE_TAGS: CANDIDATE_TAGS,
    BREAK_TAGS: BREAK_TAGS,
    SKIP_TAGS: SKIP_TAGS,
    collectText: collectText,
    isVisible: isVisible,
    createContentApi: createContentApi
  };
});
