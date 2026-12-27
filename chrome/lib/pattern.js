/**
 * The "exact match pattern" the user types in Settings, e.g. "{title} ({year})".
 *
 * Syntax:
 *   {title}  the English title from the list (required, exactly once)
 *   {year}   the year from the list (optional, at most once)
 *   *        anything in between, up to MAX_GAP_WORDS words
 *   other    letters and digits are words that must also appear; punctuation
 *            and letter case are ignored, because page text is compared in
 *            normalized form (see normalize.js)
 *
 * So "{title} ({year})" means: the title immediately followed by its year.
 * It matches "The Guardian (2006)", "The.Guardian.2006.720p" and
 * "Patrol / The Guardian [2006]", but not "The Guardian" alone.
 *
 * Without {year} the pattern ignores years entirely.
 *
 * Loaded as a classic script in the browser (attaches to FinderWeb.* on the
 * global object) and as a CommonJS module in Node (unit tests).
 */
(function (root, factory) {
  var deps = (typeof module === 'object' && module && module.exports)
    ? require('./normalize.js')
    : root.FinderWeb;
  var mod = factory(deps);
  if (typeof module === 'object' && module && module.exports) {
    module.exports = mod;
  }
  root.FinderWeb = root.FinderWeb || {};
  for (var key in mod) {
    if (Object.prototype.hasOwnProperty.call(mod, key)) {
      root.FinderWeb[key] = mod[key];
    }
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (deps) {
  'use strict';

  var normalizeText = deps.normalizeText;

  var DEFAULT_PATTERN = '{title} ({year})';
  var MAX_GAP_WORDS = 8;
  var PATTERN_PRESETS = [
    { label: 'Title (Year)', pattern: '{title} ({year})' },
    { label: 'Title … Year', pattern: '{title} * {year}' },
    { label: 'Title only', pattern: '{title}' }
  ];

  /** The parse result for an invalid pattern; `message` is shown to the user. */
  function fail(message) {
    return { ok: false, error: message };
  }

  /**
   * Parse a pattern string. Returns {ok: true, source, parts, segments,
   * hasYear, hasWildcard} or {ok: false, error}.
   *   parts    - what matching uses: title / year / text (normalized) / any
   *   segments - everything as typed, used to render an example
   */
  function parsePattern(input) {
    var source = input == null ? '' : String(input);
    if (!source.trim()) return fail('The pattern is empty. Use {title}, for example {title} ({year}).');

    var parts = [];
    var segments = [];
    var literal = '';
    var titleCount = 0;
    var yearCount = 0;
    var hasWildcard = false;

    /** Close the run of ordinary text collected so far. Pure punctuation only matters for the example. */
    function flushLiteral() {
      if (!literal) return;
      segments.push({ type: 'text', raw: literal });
      var norm = normalizeText(literal);
      if (norm) parts.push({ type: 'text', value: norm });
      literal = '';
    }

    for (var i = 0; i < source.length; i++) {
      var ch = source[i];
      if (ch === '{') {
        var close = source.indexOf('}', i);
        if (close === -1) return fail('A "{" is missing its closing "}".');
        var name = source.slice(i + 1, close).trim().toLowerCase();
        flushLiteral();
        if (name === 'title') {
          titleCount++;
        } else if (name === 'year') {
          yearCount++;
        } else {
          return fail('Unknown placeholder {' + name + '}. Use {title} and {year}.');
        }
        parts.push({ type: name });
        segments.push({ type: name });
        i = close;
      } else if (ch === '*') {
        flushLiteral();
        hasWildcard = true;
        parts.push({ type: 'any' });
        segments.push({ type: 'any' });
      } else {
        literal += ch;
      }
    }
    flushLiteral();

    if (titleCount === 0) return fail('The pattern must contain {title}.');
    if (titleCount > 1) return fail('{title} can only appear once.');
    if (yearCount > 1) return fail('{year} can only appear once.');

    return {
      ok: true,
      source: source,
      parts: parts,
      segments: segments,
      hasYear: yearCount === 1,
      hasWildcard: hasWildcard
    };
  }

  /** Make a string match itself literally inside a RegExp. */
  function escapeRegExp(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  /**
   * Compile a parsed pattern for one entry into a global RegExp over
   * normalized text. When the entry has no year, {year} is simply left out.
   * The pattern's words must be whole words of the page text, hence the
   * lookarounds at both ends.
   */
  function buildExactRegex(parsed, normTitle, year) {
    var body = '';
    var gapIsLoose = false;
    var placed = 0;

    for (var i = 0; i < parsed.parts.length; i++) {
      var part = parsed.parts[i];
      var src;
      if (part.type === 'any') {
        gapIsLoose = true;
        continue;
      }
      if (part.type === 'title') {
        src = escapeRegExp(normTitle);
      } else if (part.type === 'year') {
        if (!year) continue;
        src = escapeRegExp(String(year));
      } else {
        src = escapeRegExp(part.value);
      }
      if (placed > 0) {
        body += gapIsLoose ? ' (?:[a-z0-9]+ ){0,' + MAX_GAP_WORDS + '}' : ' ';
      }
      body += src;
      gapIsLoose = false;
      placed++;
    }

    return new RegExp('(?<![a-z0-9])' + body + '(?![a-z0-9])', 'g');
  }

  /** Render the pattern with a sample title and year, e.g. "The Guardian (2006)". */
  function patternExample(parsed, title, year) {
    var out = '';
    for (var i = 0; i < parsed.segments.length; i++) {
      var seg = parsed.segments[i];
      if (seg.type === 'title') out += title;
      else if (seg.type === 'year') out += year;
      else if (seg.type === 'any') out += '…';
      else out += seg.raw;
    }
    return out.replace(/\s+/g, ' ').trim();
  }

  return {
    DEFAULT_PATTERN: DEFAULT_PATTERN,
    MAX_GAP_WORDS: MAX_GAP_WORDS,
    PATTERN_PRESETS: PATTERN_PRESETS,
    parsePattern: parsePattern,
    buildExactRegex: buildExactRegex,
    patternExample: patternExample
  };
});
