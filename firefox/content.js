/**
 * Page-side helper. The panel injects this file on demand with
 * scripting.executeScript (it is never an always-on content script) and then
 * calls the functions it installs, again through scripting.executeScript:
 *
 *   globalThis.__finderweb.extract()   -> { blocks: [{i, text}], url, title,
 *                                           complete, stats: {elements, ms} }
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
 * the title only there). Text hidden by CSS is left out. Identical texts are
 * kept once.
 *
 * A block holds at most maxBlockLength characters, because containers near
 * the top of the page would otherwise repeat the whole page. When an element
 * is longer than that, its own text (a long paragraph, a list written with
 * <br>) is added in overlapping pieces, so nothing on the page is lost: every
 * piece of text belongs to exactly one block-level element, and all
 * block-level elements that can hold text are candidates.
 *
 * Nothing is logged here, since it would show up in the page's own console.
 * extract() returns `complete` (false when the page has more than maxBlocks
 * blocks) and `stats` instead, and the panel logs those.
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

  // Elements that yield a block of their own.
  var CANDIDATE_TAGS = toSet([
    'P', 'DIV', 'LI', 'TD', 'TH', 'TR', 'DT', 'DD', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
    'A', 'SPAN', 'B', 'STRONG', 'EM', 'I', 'ARTICLE', 'SECTION', 'HEADER', 'FOOTER', 'NAV', 'MAIN', 'ASIDE',
    'FORM', 'FIELDSET', 'BLOCKQUOTE', 'PRE', 'FIGURE', 'FIGCAPTION', 'CAPTION', 'SUMMARY', 'DETAILS',
    'LABEL', 'BUTTON'
  ]);
  // Elements that start on a new line, so the words on either side are separate.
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

  // How much of an element shows (see createStyleReader).
  var SHOWN = 'shown';
  var INVISIBLE = 'invisible';
  var GONE = 'gone';

  /*
   * maxBlocks       stop after this many blocks, to keep huge pages responsive
   * maxBlockLength  characters per block; a listing row fits comfortably
   * overlap         characters shared by neighbouring pieces of a long text,
   *                 so that a title across the cut is whole in one of them
   * flashMs         how long a revealed block stays outlined
   */
  var DEFAULTS = { maxBlocks: 5000, maxBlockLength: 300, overlap: 100, flashMs: 2000 };

  /** A lookup table {NAME: true} from a list of names. */
  function toSet(list) {
    var set = {};
    for (var i = 0; i < list.length; i++) set[list[i]] = true;
    return set;
  }

  /** Upper-case tag name, also for SVG and XHTML elements, which report theirs in lower case. */
  function tagOf(el) {
    return String(el.nodeName).toUpperCase();
  }

  /**
   * Returns a function telling how much of an element shows:
   *   GONE      - not rendered, and neither is anything inside it
   *   INVISIBLE - its own text is hidden with CSS visibility, but elements
   *               inside it may turn themselves visible again
   *   SHOWN     - everything else
   * Answers are remembered: a scan asks about the same element once for every
   * container around it, and computed styles are slow. Use a new reader for
   * every scan, because pages change.
   */
  function createStyleReader(win) {
    var known = new Map();
    return function (el) {
      var state = known.get(el);
      if (state) return state;
      if (SKIP_TAGS[tagOf(el)] || el.hidden) {
        state = GONE;
      } else {
        var style = win.getComputedStyle(el);
        if (style.display === 'none') state = GONE;
        else state = style.visibility === 'hidden' || style.visibility === 'collapse' ? INVISIBLE : SHOWN;
      }
      known.set(el, state);
      return state;
    };
  }

  /** At most `limit` characters of `text`, without cutting a word in half ("Guardians" is not "Guardian"). */
  function cutAtWord(text, limit) {
    if (text.length <= limit) return text;
    var end = text.lastIndexOf(' ', limit);
    return text.slice(0, end > 0 ? end : limit);
  }

  /** Pieces of at most `size` characters, each repeating about `overlap` characters of the one before. */
  function splitText(text, size, overlap) {
    var pieces = [];
    var start = 0;
    while (start < text.length) {
      var piece = cutAtWord(text.slice(start, start + size + 1), size);
      var end = start + piece.length;
      pieces.push(piece);
      if (end >= text.length) break;
      // Step back to a word start inside the overlap; without one, go on after the cut.
      var space = text.indexOf(' ', Math.max(start, end - overlap));
      if (space !== -1 && space < end) start = space + 1;
      else start = text.charAt(end) === ' ' ? end + 1 : end;
    }
    return pieces;
  }

  /**
   * Visible text of an element, with spaces at block boundaries and collapsed
   * whitespace. Reading stops soon after `limit` characters: a result longer
   * than `limit` means there is more. With `ownOnly`, text inside block-level
   * descendants is left out: they are blocks themselves.
   */
  function readText(el, limit, stateOf, ownOnly) {
    var parts = [];
    var length = 0;
    var afterSpace = true;

    // Collapse while reading: the indentation of the page's source must not use up the limit.
    function add(raw) {
      var text = raw.replace(/\s+/g, ' ');
      if (afterSpace && text.charAt(0) === ' ') text = text.slice(1);
      if (!text) return;
      parts.push(text);
      length += text.length;
      afterSpace = text.charAt(text.length - 1) === ' ';
    }

    /** Read the children of a node; `shown` tells whether its own text is visible. */
    function walk(node, shown) {
      // One more than the limit, because a final space is trimmed off again below.
      for (var child = node.firstChild; child && length <= limit + 1; child = child.nextSibling) {
        if (child.nodeType === 3) {
          if (shown) add(child.data);
        } else if (child.nodeType === 1) {
          var state = stateOf(child);
          if (state === GONE) continue;
          var tag = tagOf(child);
          if (tag === 'IMG') {
            var alt = child.getAttribute('alt');
            if (alt && state === SHOWN) add(' ' + alt + ' ');
            continue;
          }
          var isBreak = BREAK_TAGS[tag] === true;
          if (isBreak) add(' ');
          if (!isBreak || !ownOnly) walk(child, state === SHOWN);
          if (isBreak) add(' ');
        }
      }
    }

    walk(el, stateOf(el) === SHOWN);
    return parts.join('').trim();
  }

  /** Visible text of an element, at most `limit` characters. */
  function collectText(el, limit, stateOf) {
    return cutAtWord(readText(el, limit, stateOf || createStyleReader(el.ownerDocument.defaultView), false), limit);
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
    var elements = [];   // the element of every block of the last scan, by block index
    var flash = null;    // the outline currently on the page: {el, outline, offset, timer}

    /** Read the page's text as blocks. Remembers their elements for reveal(). */
    function extract() {
      var started = Date.now();
      var stateOf = createStyleReader(win);
      var blocks = [];
      var found = [];
      var seen = new Set();
      var visited = 0;
      var complete = true;
      var body = doc.body;

      /** Keep a block, unless the same text is already there or the page has too many. */
      function add(node, text) {
        if (text.length < 2 || seen.has(text)) return;
        if (blocks.length >= opts.maxBlocks) {
          complete = false;
          return;
        }
        seen.add(text);
        blocks.push({ i: blocks.length, text: text });
        found.push(node);
      }

      /** Add everything written directly in an element, in pieces when it is long. */
      function addOwnText(node) {
        splitText(readText(node, Infinity, stateOf, true), opts.maxBlockLength, opts.overlap).forEach(function (piece) {
          add(node, piece);
        });
      }

      if (body) {
        addOwnText(body);
        // 1 = visit elements; accept = 1, 2 = reject the element and everything inside it.
        var walker = doc.createTreeWalker(body, 1, {
          acceptNode: function (node) {
            return stateOf(node) === GONE ? 2 : 1;
          }
        });
        for (var node = walker.nextNode(); node && complete; node = walker.nextNode()) {
          visited++;
          if (!CANDIDATE_TAGS[tagOf(node)]) continue;
          var full = readText(node, opts.maxBlockLength, stateOf, false);
          var text = cutAtWord(full, opts.maxBlockLength);
          // The size check comes last because it makes the browser lay out the page.
          var isNew = text.length >= 2 && !seen.has(text);
          var isLong = full.length > opts.maxBlockLength;
          if (!(isNew || isLong) || !isVisible(node, win)) continue;
          add(node, text);
          if (isLong) addOwnText(node);
        }
      }
      elements = found;
      return {
        blocks: blocks,
        url: String(doc.location && doc.location.href || ''),
        title: String(doc.title || ''),
        complete: complete,
        stats: { elements: visited, ms: Date.now() - started }
      };
    }

    /** Take the outline off again and restore whatever the page had there. */
    function endFlash() {
      if (!flash) return;
      win.clearTimeout(flash.timer);
      flash.el.style.outline = flash.outline;
      flash.el.style.outlineOffset = flash.offset;
      flash = null;
    }

    /** Scroll to a block of the last scan and outline it for a moment. {ok: false} when it is gone. */
    function reveal(index) {
      var el = elements[index];
      if (!el || !el.isConnected) return { ok: false };
      // First undo a flash that is still showing. On the same element its
      // outline would otherwise be saved as the page's own, and stay forever.
      endFlash();
      if (typeof el.scrollIntoView === 'function') el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      flash = {
        el: el,
        outline: el.style.outline,
        offset: el.style.outlineOffset,
        timer: win.setTimeout(endFlash, opts.flashMs)
      };
      el.style.outline = '3px solid #ff5722';
      el.style.outlineOffset = '2px';
      return { ok: true };
    }

    return { extract: extract, reveal: reveal };
  }

  return {
    CANDIDATE_TAGS: CANDIDATE_TAGS,
    BREAK_TAGS: BREAK_TAGS,
    SKIP_TAGS: SKIP_TAGS,
    createStyleReader: createStyleReader,
    cutAtWord: cutAtWord,
    splitText: splitText,
    collectText: collectText,
    isVisible: isVisible,
    createContentApi: createContentApi
  };
});
