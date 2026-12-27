/**
 * Text normalization shared by parsing, pattern compilation and matching.
 *
 * normalizeText() lowercases, folds accents (including letters such as the
 * Polish "ł" that Unicode decomposition does not split), deletes apostrophes
 * ("Ocean's" -> "oceans"), turns "&" into "and", turns every other
 * non-alphanumeric character into a single space, and trims. Page text and
 * dataset titles are always compared in this normalized form, which is why
 * "The Guardian (2006)", "the.guardian.2006" and "THE GUARDIAN - 2006" all
 * look the same to the matcher.
 *
 * normalizeWithMap() does the same but also records, for every character
 * of the normalized text, the index of the raw character it came from, so a
 * match found in normalized text can be highlighted in the original text.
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

  // Characters that need an explicit replacement: letters that Unicode NFD
  // does not decompose into a base letter plus accent, apostrophes (deleted
  // so they never split a word) and the ampersand.
  var SPECIAL_FOLD = {
    'ł': 'l', 'ß': 'ss', 'æ': 'ae', 'œ': 'oe', 'ø': 'o',
    'đ': 'd', 'ð': 'd', 'þ': 'th', 'ı': 'i',
    '&': ' and ',
    "'": '', '’': '', '‘': '', '`': '', '´': '', 'ʼ': ''
  };

  // Unicode combining diacritical marks (U+0300 - U+036F), built from char
  // codes so no invisible combining characters live in this source file.
  var COMBINING_MARKS = new RegExp('[' + String.fromCharCode(0x0300) + '-' + String.fromCharCode(0x036f) + ']', 'g');

  // Common English words that say little about which title is meant. Words
  // shorter than three characters are never significant anyway.
  var STOPWORDS = new Set(['the', 'and', 'for', 'with', 'from', 'into', 'your', 'are', 'was', 'were']);

  var YEAR_TOKEN_RE = /^(?:19|20)\d{2}$/;

  // Results of foldChar. Pages repeat the same few hundred characters, and
  // there are at most 65,536 keys, so it never needs emptying.
  var foldCache = new Map();

  /** Own-property check, safe for keys such as "constructor". */
  function hasOwn(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
  }

  /** Fold one raw character into zero or more lowercase ASCII-ish characters. */
  function foldChar(ch) {
    var cached = foldCache.get(ch);
    if (cached !== undefined) return cached;
    var out;
    if (hasOwn(SPECIAL_FOLD, ch)) {
      out = SPECIAL_FOLD[ch];
    } else {
      var lower = ch.toLowerCase();
      var mapped = '';
      for (var i = 0; i < lower.length; i++) {
        mapped += hasOwn(SPECIAL_FOLD, lower[i]) ? SPECIAL_FOLD[lower[i]] : lower[i];
      }
      out = mapped.normalize('NFD').replace(COMBINING_MARKS, '');
    }
    foldCache.set(ch, out);
    return out;
  }

  /**
   * Letters and digits that count for matching. Only a-z and 0-9 are left
   * after folding, so letters of other scripts (Cyrillic, Greek, Japanese)
   * act as separators and titles written in them cannot be matched.
   */
  function isAlnum(c) {
    return (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9');
  }

  /**
   * Normalize and keep a position map: map[k] is the index in the raw string
   * of the character that produced normalized character k.
   */
  function normalizeWithMap(input) {
    var str = input == null ? '' : String(input);
    var chars = [];
    var map = [];
    var pendingSpace = false;
    var spaceSource = 0;

    for (var i = 0; i < str.length; i++) {
      var folded = foldChar(str[i]);
      for (var j = 0; j < folded.length; j++) {
        var c = folded[j];
        if (isAlnum(c)) {
          if (pendingSpace && chars.length > 0) {
            chars.push(' ');
            map.push(spaceSource);
          }
          pendingSpace = false;
          chars.push(c);
          map.push(i);
        } else if (!pendingSpace) {
          pendingSpace = true;
          spaceSource = i;
        }
      }
    }

    return { text: chars.join(''), map: map };
  }

  /** Lowercase, fold accents, drop punctuation, collapse spaces. Idempotent. */
  function normalizeText(input) {
    return normalizeWithMap(input).text;
  }

  /** Normalized words of a string. */
  function tokenize(input) {
    var norm = normalizeText(input);
    return norm ? norm.split(' ') : [];
  }

  /** Words of at least three characters that are not stopwords. */
  function significantTokens(input) {
    return tokenize(input).filter(function (tok) {
      return tok.length >= 3 && !STOPWORDS.has(tok);
    });
  }

  /** True for a normalized token that looks like a release year (1900-2099). */
  function isYearToken(tok) {
    return YEAR_TOKEN_RE.test(tok);
  }

  return {
    normalizeText: normalizeText,
    normalizeWithMap: normalizeWithMap,
    tokenize: tokenize,
    significantTokens: significantTokens,
    isYearToken: isYearToken,
    STOPWORDS: STOPWORDS
  };
});
