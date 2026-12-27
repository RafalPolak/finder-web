/**
 * Turns one dataset line (typed by the user, or rebuilt from a spreadsheet
 * row) into an entry: {raw, title, altTitle, year, tab}.
 *
 * Expected line shape:
 *   <English title> (<year>) <anything else...>
 * e.g. "The Guardian (2006) Patrol 720p"
 *   -> title "The Guardian", year "2006", altTitle "Patrol"
 *
 * Only `title` (the English title, before the year) is used for matching.
 * Everything after the year - a translated title, quality tags, notes - is
 * kept in `altTitle` purely for display. A line without a year becomes a
 * title on its own once known noise tags (480p, PL, ...) are stripped.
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

  // Far longer than any real line. Some of the expressions below take time
  // proportional to the square of the line length, so one runaway 50,000
  // character spreadsheet cell would otherwise freeze the panel for seconds.
  var MAX_LINE_LENGTH = 1000;

  // The first "(2006)" or "[2006]" in the line is the release year.
  var YEAR_RE = /[(\[]\s*((?:19|20)\d{2})\s*[)\]]/;

  // Library metadata that is never part of a title.
  var RESOLUTION_RE = /\b(?:2160p|1080p|1080i|720p|576p|480p|4k)\b/gi;
  var LANG_RE = /\b(?:pl|eng|napisy|lektor|dubbing|dubbed|subbed|multi)\b/gi;
  var DISC_RE = /\bcd[12]\b/gi;
  // Notes in brackets: anywhere, and only at the end of the text.
  var PAREN_RE = /\([^)]*\)|\[[^\]]*\]/g;
  var TRAILING_NOTE_RE = /\s*(?:\([^)]*\)|\[[^\]]*\])\s*$/;
  // Separators left over at either end once the parts around them are gone.
  var EDGE_SEPARATORS_RE = /^[\s\-–—:\/|,]+|[\s\-–—:\/|,]+$/g;
  // Catalogue style: "Guardian, The".
  var TRAILING_ARTICLE_RE = /^(.*\S),\s*(the|a|an)$/i;

  /** Remove resolution, language and disc tags; collapse whitespace. */
  function stripTags(str) {
    return String(str)
      .replace(RESOLUTION_RE, ' ')
      .replace(LANG_RE, ' ')
      .replace(DISC_RE, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /** Remove noise tags and every bracketed note, collapse whitespace. */
  function stripNoise(str) {
    return stripTags(String(str).replace(PAREN_RE, ' '));
  }

  /**
   * Remove bracketed notes at the end ("Title (do usuniecia)"), but never
   * the brackets a title consists of or starts with ("[REC]",
   * "(500) Days of Summer").
   */
  function stripTrailingNotes(str) {
    var s = str;
    for (;;) {
      var m = s.match(TRAILING_NOTE_RE);
      if (!m || !s.slice(0, m.index).trim()) return s;
      s = s.slice(0, m.index);
    }
  }

  /**
   * Clean the English title: strip tags, trailing notes and stray
   * separators, and turn catalogue-style "Guardian, The" back into
   * "The Guardian".
   */
  function cleanTitle(str) {
    var title = stripTrailingNotes(stripTags(str)).replace(EDGE_SEPARATORS_RE, '').trim();
    var article = title.match(TRAILING_ARTICLE_RE);
    if (article) {
      var word = article[2].charAt(0).toUpperCase() + article[2].slice(1).toLowerCase();
      title = word + ' ' + article[1];
    }
    return title;
  }

  /** Clean whatever follows the year (translated title, tags, notes): display only. */
  function cleanAltTitle(str) {
    return stripNoise(str).replace(EDGE_SEPARATORS_RE, '').trim();
  }

  /**
   * Parse one line, or return null when no usable title remains. Only the
   * first MAX_LINE_LENGTH characters are read.
   */
  function parseLine(raw, tab) {
    if (raw == null) return null;
    var line = String(raw).replace(/\s+/g, ' ').trim().slice(0, MAX_LINE_LENGTH);
    if (!line) return null;

    var title;
    var altTitle = '';
    var year = null;
    var yearMatch = line.match(YEAR_RE);

    if (yearMatch) {
      year = yearMatch[1];
      title = cleanTitle(line.slice(0, yearMatch.index));
      if (title) {
        altTitle = cleanAltTitle(line.slice(yearMatch.index + yearMatch[0].length));
      } else {
        // "(2006) The Guardian": nothing before the year, so what follows is the title.
        title = cleanTitle(line.slice(yearMatch.index + yearMatch[0].length));
      }
    } else {
      title = cleanTitle(line);
    }

    if (!title) return null;

    return {
      raw: line,
      title: title,
      altTitle: altTitle || null,
      year: year,
      tab: tab == null ? null : tab
    };
  }

  /** Parse many lines, dropping the ones that yield nothing usable. */
  function parseLines(lines, tab) {
    return lines
      .map(function (line) { return parseLine(line, tab); })
      .filter(Boolean);
  }

  return {
    MAX_LINE_LENGTH: MAX_LINE_LENGTH,
    parseLine: parseLine,
    parseLines: parseLines,
    stripNoise: stripNoise,
    stripTrailingNotes: stripTrailingNotes,
    cleanTitle: cleanTitle,
    cleanAltTitle: cleanAltTitle,
    YEAR_RE: YEAR_RE
  };
});
