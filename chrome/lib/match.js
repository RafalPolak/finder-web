/**
 * Matching engine. Only the English title of each entry (see parse.js) is
 * matched, in three tiers:
 *
 *   exact   - the page text matches the user's exact-match pattern, by
 *             default "{title} ({year})": the title immediately followed by
 *             its year, punctuation and letter case ignored.
 *   partial - the complete title is on the page and its year (or a year one
 *             off) is within a few words of it, just not in the pattern's
 *             form. Only when the pattern uses {year}.
 *   fuzzy   - a run of page words is nearly the title (edit-distance
 *             similarity >= threshold), with the year within a few words
 *             when the pattern uses {year}. Catches typos, joined or split
 *             words.
 *
 * Safety rules that keep false positives down:
 *   - a title followed directly by a different year ("The Guardian (2018)")
 *     is a different film and never counts as partial or fuzzy;
 *   - very short titles ("Up", "Heat", "Cars") only match as "title year",
 *     and single-word titles never match as partial;
 *   - every number in a title must be present for a fuzzy match, so
 *     "American Pie 2" is never found inside "American Pie";
 *   - when a shorter title only occurs inside a longer title that also
 *     matched the same text, only the longer one is reported.
 *
 * Each entry is reported once, from its best block: higher tier, then
 * higher score, then the shortest (most specific) block.
 *
 * Loaded as a classic script in the browser (attaches to FinderWeb.* on the
 * global object, after normalize.js and pattern.js) and as a CommonJS
 * module in Node (unit tests).
 */
(function (root, factory) {
  var deps;
  if (typeof module === 'object' && module && module.exports) {
    deps = {};
    var normalize = require('./normalize.js');
    var pattern = require('./pattern.js');
    for (var k1 in normalize) deps[k1] = normalize[k1];
    for (var k2 in pattern) deps[k2] = pattern[k2];
  } else {
    deps = root.FinderWeb;
  }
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
  var normalizeWithMap = deps.normalizeWithMap;
  var significantTokens = deps.significantTokens;
  var isYearToken = deps.isYearToken;
  var parsePattern = deps.parsePattern;
  var buildExactRegex = deps.buildExactRegex;
  var DEFAULT_PATTERN = deps.DEFAULT_PATTERN;

  var DEFAULT_FUZZY_THRESHOLD = 0.8;
  // Below 0.7 title slices get too short for the pigeonhole filter (see sliceTitle).
  var MIN_FUZZY_THRESHOLD = 0.7;
  var MAX_FUZZY_THRESHOLD = 1;
  var WEAK_TITLE_MAX_LEN = 4;       // characters; up to this a title only matches as "title year"
  var FUZZY_MIN_TITLE_LEN = 8;      // characters; one typo changes too much of a shorter title
  var YEAR_TOLERANCE = 1;           // sources often disagree by a year
  var YEAR_NEAR_WORDS = 8;          // how far from the title its year may be for a partial match
  var PARTIAL_SCORE = 0.85;
  var PARTIAL_SCORE_NEAR_YEAR = 0.8;
  var SNIPPET_BEFORE = 60;          // characters of page text shown around a match
  var SNIPPET_AFTER = 80;
  var BIT_PARALLEL_MAX = 32;        // bits in a JavaScript bitwise operand (see myersDistance)
  var TIER_RANK = { exact: 3, partial: 2, fuzzy: 1 };
  // Used for very short titles when the user's own pattern would be too loose for them.
  var WEAK_PATTERN = parsePattern('{title} {year}');

  // ---------- small text helpers ----------

  /** Index of `word` in normalized `haystack`, bounded by spaces or the ends. */
  function indexOfWord(haystack, word, from) {
    if (!word) return -1;
    var start = from || 0;
    for (;;) {
      var idx = haystack.indexOf(word, start);
      if (idx === -1) return -1;
      var end = idx + word.length;
      var beforeOk = idx === 0 || haystack.charAt(idx - 1) === ' ';
      var afterOk = end === haystack.length || haystack.charAt(end) === ' ';
      if (beforeOk && afterOk) return idx;
      start = idx + 1;
    }
  }

  // Two rows of the distance table, reused between calls: allocating them for
  // every comparison would dominate the running time.
  var rowA = new Int32Array(64);
  var rowB = new Int32Array(64);

  /** Levenshtein distance; returns maxDist + 1 as soon as it must exceed maxDist. */
  function levenshtein(a, b, maxDist) {
    var la = a.length;
    var lb = b.length;
    if (Math.abs(la - lb) > maxDist) return maxDist + 1;
    if (rowA.length <= lb) {
      rowA = new Int32Array(lb * 2 + 1);
      rowB = new Int32Array(lb * 2 + 1);
    }
    var prev = rowA;
    var cur = rowB;
    var j;
    for (j = 0; j <= lb; j++) prev[j] = j;
    for (var i = 1; i <= la; i++) {
      cur[0] = i;
      var rowMin = i;
      var ca = a.charCodeAt(i - 1);
      for (j = 1; j <= lb; j++) {
        var v = prev[j - 1] + (ca === b.charCodeAt(j - 1) ? 0 : 1);
        if (prev[j] + 1 < v) v = prev[j] + 1;
        if (cur[j - 1] + 1 < v) v = cur[j - 1] + 1;
        cur[j] = v;
        if (v < rowMin) rowMin = v;
      }
      if (rowMin > maxDist) return maxDist + 1;
      var tmp = prev;
      prev = cur;
      cur = tmp;
    }
    return prev[lb];
  }

  /** Bit masks of where each (ASCII) character occurs in a pattern of at most 32 characters. */
  function buildPeq(pattern) {
    var peq = new Int32Array(128);
    for (var i = 0; i < pattern.length; i++) {
      var c = pattern.charCodeAt(i);
      if (c < 128) peq[c] |= 1 << i;
    }
    return peq;
  }

  /**
   * Edit distance between a pattern (via buildPeq, length m <= 32) and
   * text[start, end), using Myers' bit-parallel algorithm (Hyyrö's
   * formulation): one pass over the text, a few bit operations per char.
   */
  function myersDistance(peq, m, text, start, end) {
    var mask = m === 32 ? -1 : (1 << m) - 1;
    var high = 1 << (m - 1);
    var pv = mask;
    var mv = 0;
    var score = m;
    for (var j = start; j < end; j++) {
      var c = text.charCodeAt(j);
      var eq = c < 128 ? peq[c] : 0;
      var xv = eq | mv;
      var xh = (((eq & pv) + pv) ^ pv) | eq;
      var ph = mv | ~(xh | pv);
      var mh = pv & xh;
      if (ph & high) score++;
      else if (mh & high) score--;
      ph = (ph << 1) | 1;
      mh = mh << 1;
      pv = (mh | ~(xv | ph)) & mask;
      mv = ph & xv & mask;
    }
    return score;
  }

  /** A usable similarity threshold from whatever is stored or typed; the default when it is not a number. */
  function clampThreshold(value) {
    var n = Number(value);
    if (value === null || value === undefined || value === '' || !isFinite(n)) return DEFAULT_FUZZY_THRESHOLD;
    return Math.min(MAX_FUZZY_THRESHOLD, Math.max(MIN_FUZZY_THRESHOLD, n));
  }

  // ---------- dataset compilation ----------

  /** Append an entry id to the list kept under `key`. */
  function addToIndex(index, key, id) {
    var list = index.get(key);
    if (!list) {
      list = [];
      index.set(key, list);
    }
    list.push(id);
  }

  /**
   * Precompute everything that depends only on the dataset and the pattern.
   * Call again whenever either changes; reuse across scans otherwise.
   *
   * Indexes:
   *   tokenIndex     significant word -> entries with that word in the title
   *   weakYearIndex  year -> short titles, which only match as "title year"
   *   fuzzyYearIndex year -> fuzzy-eligible titles whose match needs that year
   *
   * `unmatchable` counts the entries that can never be found: no Latin letter
   * or digit in the title, or a very short title without a year.
   */
  function compileDataset(entries, options) {
    var opts = options || {};
    var pattern = parsePattern(opts.pattern == null ? DEFAULT_PATTERN : opts.pattern);
    if (!pattern.ok) pattern = parsePattern(DEFAULT_PATTERN);

    var items = [];
    var tokenIndex = new Map();
    var weakYearIndex = new Map();
    var fuzzyYearIndex = new Map();
    var unmatchable = 0;

    for (var id = 0; id < entries.length; id++) {
      var entry = entries[id];
      var normTitle = normalizeText(entry.title);
      var tokens = normTitle ? normTitle.split(' ') : [];
      var sig = significantTokens(normTitle);
      var yearNum = entry.year ? Number(entry.year) : null;
      var weak = normTitle.length <= WEAK_TITLE_MAX_LEN || sig.length === 0;
      var matchable = normTitle.length > 0 && !(weak && yearNum === null);
      var usedPattern = weak ? (pattern.hasYear && !pattern.hasWildcard ? pattern : WEAK_PATTERN) : pattern;
      var yearGated = matchable && yearNum !== null && usedPattern.hasYear;
      var fuzzyEligible = matchable && !weak && normTitle.length >= FUZZY_MIN_TITLE_LEN;

      items.push({
        id: id,
        entry: entry,
        normTitle: normTitle,
        tokens: tokens,
        yearNum: yearNum,
        weak: weak,
        yearGated: yearGated,
        regex: matchable ? buildExactRegex(usedPattern, normTitle, entry.year) : null,
        numericTokens: tokens.filter(function (t) { return /^\d+$/.test(t); }),
        fuzzyEligible: fuzzyEligible,
        peq: fuzzyEligible && normTitle.length <= BIT_PARALLEL_MAX ? buildPeq(normTitle) : null,
        sliceThreshold: null,
        slices: null,
        maxEdits: 0
      });

      if (!matchable) {
        unmatchable++;
        continue;
      }
      if (weak) {
        addToIndex(weakYearIndex, yearNum, id);
        continue;
      }
      for (var s = 0; s < sig.length; s++) addToIndex(tokenIndex, sig[s], id);
      if (fuzzyEligible && yearGated) addToIndex(fuzzyYearIndex, yearNum, id);
    }

    return {
      items: items,
      tokenIndex: tokenIndex,
      weakYearIndex: weakYearIndex,
      fuzzyYearIndex: fuzzyYearIndex,
      pattern: pattern,
      unmatchable: unmatchable
    };
  }

  // ---------- per-block helpers ----------

  /** Normalize one page block and note where its words and years are. */
  function prepareBlock(block) {
    var normalized = normalizeWithMap(block.text);
    var text = normalized.text;
    var tokens = text ? text.split(' ') : [];
    var starts = new Array(tokens.length);
    var yearTokens = [];
    var years = new Set();
    var pos = 0;
    for (var i = 0; i < tokens.length; i++) {
      starts[i] = pos;
      pos += tokens[i].length + 1;
      if (isYearToken(tokens[i])) {
        var year = Number(tokens[i]);
        years.add(year);
        yearTokens.push({ index: i, year: year });
      }
    }
    return {
      i: block.i,
      raw: String(block.text),
      text: text,
      map: normalized.map,
      tokens: tokens,
      starts: starts,
      years: years,
      yearTokens: yearTokens,
      wordIds: null,
      tokenAt: null
    };
  }

  /** Add every id of an index list (or nothing, when the key was absent) to a Set. */
  function addAll(target, list) {
    if (list) for (var k = 0; k < list.length; k++) target.add(list[k]);
  }

  /** Entries sharing at least one significant word with the block (cached per block). */
  function wordCandidates(compiled, block) {
    if (block.wordIds) return block.wordIds;
    var ids = new Set();
    var seen = new Set();
    for (var t = 0; t < block.tokens.length; t++) {
      var tok = block.tokens[t];
      if (tok.length < 3 || seen.has(tok)) continue;
      seen.add(tok);
      addAll(ids, compiled.tokenIndex.get(tok));
    }
    block.wordIds = ids;
    return ids;
  }

  /** Candidates for exact/partial: shared words, plus short titles whose year is present. */
  function strictCandidates(compiled, block) {
    var ids = new Set(wordCandidates(compiled, block));
    block.years.forEach(function (year) {
      addAll(ids, compiled.weakYearIndex.get(year));
    });
    return ids;
  }

  /**
   * Candidates for fuzzy: year-gated titles whose year (or one off) is in the
   * block - their words may be misspelt, so they cannot be found by word -
   * plus titles sharing a word with the block.
   */
  function fuzzyCandidates(compiled, block) {
    var ids = new Set(wordCandidates(compiled, block));
    block.years.forEach(function (year) {
      for (var d = -YEAR_TOLERANCE; d <= YEAR_TOLERANCE; d++) {
        addAll(ids, compiled.fuzzyYearIndex.get(year + d));
      }
    });
    return ids;
  }

  /** For each character of the block text, the index of the word a window there would start at. */
  function tokenAtChar(block) {
    if (block.tokenAt) return block.tokenAt;
    var at = new Int32Array(block.text.length);
    for (var t = 0; t < block.tokens.length; t++) {
      var start = block.starts[t];
      var end = start + block.tokens[t].length;
      for (var p = start; p < end; p++) at[p] = t;
      if (end < block.text.length) at[end] = t + 1;
    }
    block.tokenAt = at;
    return at;
  }

  /** Year words in the block within tolerance of yearNum: [{index, year}]. */
  function matchingYearTokens(block, yearNum) {
    var out = [];
    for (var y = 0; y < block.yearTokens.length; y++) {
      if (Math.abs(block.yearTokens[y].year - yearNum) <= YEAR_TOLERANCE) out.push(block.yearTokens[y]);
    }
    return out;
  }

  /**
   * The closest matching year word to the title words [first, last], if it
   * lies within `reach` words of them (1 = directly before or after);
   * otherwise null. Prefers the exact year when two are equally close.
   */
  function nearestYear(yearTokens, first, last, yearNum, reach) {
    var best = null;
    var bestDist = Infinity;
    for (var y = 0; y < yearTokens.length; y++) {
      var idx = yearTokens[y].index;
      var dist;
      if (idx > last) dist = idx - last;
      else if (idx < first) dist = first - idx;
      else continue;
      if (dist > reach) continue;
      var exact = yearTokens[y].year === yearNum;
      if (dist < bestDist || (dist === bestDist && exact)) {
        best = yearTokens[y];
        bestDist = dist;
      }
    }
    return best;
  }

  /** True when the word right after `end` is a year too far from yearNum. */
  function conflictingYearAfter(block, end, yearNum) {
    if (block.text.charAt(end) !== ' ') return false;
    var next = block.text.indexOf(' ', end + 1);
    var tok = block.text.slice(end + 1, next === -1 ? block.text.length : next);
    return isYearToken(tok) && Math.abs(Number(tok) - yearNum) > YEAR_TOLERANCE;
  }

  /** True when every `required` word is among tokens[start, start + size). */
  function containsAll(tokens, start, size, required) {
    for (var r = 0; r < required.length; r++) {
      var found = false;
      for (var t = start; t < start + size; t++) {
        if (tokens[t] === required[r]) {
          found = true;
          break;
        }
      }
      if (!found) return false;
    }
    return true;
  }

  /** Largest edit distance any window can have and still reach the threshold. */
  function maxEditsFor(len, threshold) {
    return Math.floor(((1 - threshold) * len) / threshold + 1e-9);
  }

  /**
   * Split a title into maxEdits + 1 contiguous slices (pigeonhole filter):
   * k edits can touch at most k slices, so any text within k edits of the
   * title contains at least one slice unchanged. With the threshold clamped
   * to >= MIN_FUZZY_THRESHOLD and fuzzy titles of >= FUZZY_MIN_TITLE_LEN
   * characters, every slice has at least two characters (covered by a test).
   */
  function sliceTitle(normTitle, threshold) {
    var len = normTitle.length;
    var parts = maxEditsFor(len, threshold) + 1;
    var slices = [];
    for (var i = 0; i < parts; i++) {
      var start = Math.floor((i * len) / parts);
      var end = Math.floor(((i + 1) * len) / parts);
      slices.push({ text: normTitle.slice(start, end), offset: start });
    }
    return slices;
  }

  /** sliceTitle cached per item and threshold. */
  function titleSlices(item, threshold) {
    if (item.sliceThreshold !== threshold) {
      item.slices = sliceTitle(item.normTitle, threshold);
      item.maxEdits = item.slices.length - 1;
      item.sliceThreshold = threshold;
    }
    return item.slices;
  }

  /**
   * Word indices where a close match could start, limited to [minStart,
   * maxStart]. A title slice found verbatim at block position p with offset
   * c in the title puts the match start within p - c +/- maxEdits.
   */
  function candidateStarts(item, block, threshold, minStart, maxStart) {
    var starts = new Set();
    var slices = titleSlices(item, threshold);
    var edits = item.maxEdits;
    var at = tokenAtChar(block);
    var lastChar = block.text.length - 1;
    var minStartChar = block.starts[minStart];
    var maxStartChar = block.starts[maxStart];
    for (var c = 0; c < slices.length; c++) {
      var slice = slices[c];
      // The window start is pos - offset +/- edits and must lie in the allowed range.
      var from = Math.max(0, minStartChar + slice.offset - edits);
      var pos;
      while ((pos = block.text.indexOf(slice.text, from)) !== -1) {
        var lo = Math.max(0, pos - slice.offset - edits);
        if (lo > maxStartChar) break;
        var hi = Math.min(lastChar, pos - slice.offset + edits);
        if (lo <= hi) {
          var first = Math.max(at[lo], minStart);
          var last = Math.min(at[hi], maxStart);
          for (var t = first; t <= last; t++) starts.add(t);
        }
        from = pos + 1;
      }
    }
    return starts;
  }

  /** Edit distance between the title and block text [start, end), capped at maxDist + 1. */
  function titleDistance(item, text, start, end, maxDist) {
    if (item.peq) return myersDistance(item.peq, item.normTitle.length, text, start, end);
    return levenshtein(item.normTitle, text.slice(start, end), maxDist);
  }

  // ---------- tiers ----------

  /** Exact (pattern) or partial (title with its year a few words away). */
  function matchStrict(item, block) {
    if (item.yearGated && !block.years.has(item.yearNum) &&
        !block.years.has(item.yearNum - 1) && !block.years.has(item.yearNum + 1)) return null;
    if (block.text.indexOf(item.normTitle) === -1) return null;

    var spans = [];
    var re = item.regex;
    re.lastIndex = 0;
    var m;
    while ((m = re.exec(block.text)) !== null) {
      spans.push([m.index, m.index + m[0].length]);
    }
    if (spans.length) return { tier: 'exact', score: 1, spans: spans, note: null };

    // A lone word ("Frozen", "American") next to some unrelated year is too
    // weak a signal; single-word titles need the pattern (or fuzzy) form.
    if (!item.yearGated || item.weak || item.tokens.length < 2) return null;

    var yearTokens = matchingYearTokens(block, item.yearNum);
    var at = tokenAtChar(block);
    var n = item.tokens.length;
    var occurrences = [];
    var found = null;
    var from = 0;
    var idx;
    while ((idx = indexOfWord(block.text, item.normTitle, from)) !== -1) {
      var end = idx + item.normTitle.length;
      var first = at[idx];
      var near = nearestYear(yearTokens, first, first + n - 1, item.yearNum, YEAR_NEAR_WORDS);
      if (near && !conflictingYearAfter(block, end, item.yearNum)) {
        occurrences.push([idx, end]);
        if (!found || (near.year === item.yearNum && found.year !== item.yearNum)) found = near;
      }
      from = idx + 1;
    }
    if (!occurrences.length) return null;

    var sameYear = found.year === item.yearNum;
    return {
      tier: 'partial',
      score: sameYear ? PARTIAL_SCORE : PARTIAL_SCORE_NEAR_YEAR,
      spans: occurrences,
      note: sameYear ? 'year nearby' : 'page says ' + found.year
    };
  }

  /**
   * Best run of block words whose edit-distance similarity to the title
   * reaches the threshold. A run identical to the title is skipped: the
   * exact/partial rules already decided about verbatim titles, and fuzzy is
   * only for text that differs.
   */
  function bestWindow(item, block, threshold, starts, yearTokens, reach) {
    var n = item.tokens.length;
    var titleLen = item.normTitle.length;
    var sizes = [n, n - 1, n + 1];
    var best = null;

    starts.forEach(function (s) {
      for (var z = 0; z < sizes.length; z++) {
        var size = sizes[z];
        if (size < 1 || s + size > block.tokens.length) continue;
        var last = s + size - 1;
        var near = null;
        if (yearTokens) {
          near = nearestYear(yearTokens, s, last, item.yearNum, reach);
          if (!near) continue;
        }
        var start = block.starts[s];
        var end = block.starts[last] + block.tokens[last].length;
        var winLen = end - start;
        var maxLen = Math.max(titleLen, winLen);
        var maxDist = Math.floor((1 - threshold) * maxLen + 1e-9);
        if (Math.abs(winLen - titleLen) > maxDist) continue;
        if (!containsAll(block.tokens, s, size, item.numericTokens)) continue;
        var dist = titleDistance(item, block.text, start, end, maxDist);
        if (dist === 0 || dist > maxDist) continue;
        var score = 1 - dist / maxLen;
        if (!best || score > best.score) best = { score: score, start: start, end: end, near: near };
      }
    });
    return best;
  }

  /**
   * Fuzzy match. The year has to be as close as the pattern asks: directly
   * next to the title for a pattern like "{title} ({year})", within
   * YEAR_NEAR_WORDS words when the pattern has a "*" gap. Without that,
   * near-misses inside longer titles ("Dead Man" in "Dead Man's Island
   * (1996)") would count.
   */
  function matchFuzzy(item, block, threshold, reach) {
    var yearTokens = null;
    var minStart = 0;
    var maxStart = block.tokens.length - 1;
    if (item.yearGated) {
      yearTokens = matchingYearTokens(block, item.yearNum);
      if (!yearTokens.length) return null;
      minStart = Math.max(0, yearTokens[0].index - reach - item.tokens.length - 1);
      maxStart = Math.min(block.tokens.length - 1, yearTokens[yearTokens.length - 1].index + reach);
    }

    var starts = candidateStarts(item, block, threshold, minStart, maxStart);
    if (!starts.size) return null;

    var best = bestWindow(item, block, threshold, starts, yearTokens, reach);
    if (!best) return null;
    if (item.yearGated && conflictingYearAfter(block, best.end, item.yearNum)) return null;

    var note = 'similar title';
    if (best.near && best.near.year !== item.yearNum) note += ', page says ' + best.near.year;
    return { tier: 'fuzzy', score: best.score, spans: [[best.start, best.end]], note: note };
  }

  // ---------- resolution and results ----------

  /**
   * Drop a hit when every place it matched lies inside the match of a
   * longer title (from `hits` or `dominators`) in the same block.
   */
  function resolveBlockHits(hits, dominators) {
    var all = dominators && dominators.length ? hits.concat(dominators) : hits;
    return hits.filter(function (h) {
      return !h.hit.spans.every(function (span) {
        return all.some(function (other) {
          if (other.item.id === h.item.id) return false;
          if (other.item.normTitle.length <= h.item.normTitle.length) return false;
          return other.hit.spans.some(function (o) {
            return o[0] <= span[0] && span[1] <= o[1];
          });
        });
      });
    });
  }

  /** Which of two places to report for an entry: higher tier, then score, then the shorter block. */
  function isBetter(a, b) {
    var ra = TIER_RANK[a.hit.tier];
    var rb = TIER_RANK[b.hit.tier];
    if (ra !== rb) return ra > rb;
    if (a.hit.score !== b.hit.score) return a.hit.score > b.hit.score;
    return a.block.text.length < b.block.text.length;
  }

  /** Keep this hit if it beats the best one so far for its entry. */
  function consider(best, h, block) {
    var choice = { item: h.item, hit: h.hit, block: block };
    var current = best.get(h.item.id);
    if (!current || isBetter(choice, current)) best.set(h.item.id, choice);
  }

  /** Extend a highlight over a closing bracket whose opening bracket it already contains. */
  function balanceBrackets(raw, rawStart, rawEnd) {
    var text = raw.slice(rawStart, rawEnd);
    var pairs = [['(', ')'], ['[', ']']];
    for (var p = 0; p < pairs.length; p++) {
      var opens = text.split(pairs[p][0]).length - 1;
      var closes = text.split(pairs[p][1]).length - 1;
      if (opens > closes && raw.charAt(rawEnd) === pairs[p][1]) return rawEnd + 1;
    }
    return rawEnd;
  }

  /** Raw text around a normalized span: {before, match, after}. */
  function makeSnippet(block, span) {
    var raw = block.raw;
    var rawStart = block.map[span[0]];
    var rawEnd = balanceBrackets(raw, rawStart, block.map[span[1] - 1] + 1);
    var from = Math.max(0, rawStart - SNIPPET_BEFORE);
    var to = Math.min(raw.length, rawEnd + SNIPPET_AFTER);
    if (from > 0) {
      var space = raw.indexOf(' ', from);
      if (space !== -1 && space < rawStart) from = space + 1;
    }
    if (to < raw.length) {
      var lastSpace = raw.lastIndexOf(' ', to);
      if (lastSpace > rawEnd) to = lastSpace;
    }
    return {
      before: (from > 0 ? '…' : '') + raw.slice(from, rawStart),
      match: raw.slice(rawStart, rawEnd),
      after: raw.slice(rawEnd, to) + (to < raw.length ? '…' : '')
    };
  }

  /** The plain object the panel renders for one matched entry. */
  function makeResult(choice) {
    var entry = choice.item.entry;
    return {
      entryId: choice.item.id,
      raw: entry.raw,
      title: entry.title,
      altTitle: entry.altTitle || null,
      year: entry.year || null,
      tab: entry.tab == null ? null : entry.tab,
      tier: choice.hit.tier,
      score: choice.hit.score,
      note: choice.hit.note,
      blockIndex: choice.block.i,
      snippet: makeSnippet(choice.block, choice.hit.spans[0])
    };
  }

  /** Sort order of the result list: tier, score, then title. */
  function compareResults(a, b) {
    var byTier = TIER_RANK[b.tier] - TIER_RANK[a.tier];
    if (byTier) return byTier;
    if (b.score !== a.score) return b.score - a.score;
    return a.title.localeCompare(b.title);
  }

  /**
   * Match a compiled dataset against page blocks ([{i, text}]). Returns one
   * result per matched entry, best first.
   */
  function matchBlocks(compiled, blocks, options) {
    var threshold = clampThreshold(options ? options.fuzzyThreshold : undefined);
    var fuzzyReach = compiled.pattern.hasWildcard ? YEAR_NEAR_WORDS : 1;
    var prepared = [];
    for (var b = 0; b < blocks.length; b++) {
      var block = prepareBlock(blocks[b]);
      if (block.text) prepared.push(block);
    }

    var best = new Map();
    var strictByBlock = [];

    // First pass: exact and partial matches in every block.
    prepared.forEach(function (blk, bi) {
      var hits = [];
      strictCandidates(compiled, blk).forEach(function (id) {
        var item = compiled.items[id];
        var hit = matchStrict(item, blk);
        if (hit) hits.push({ item: item, hit: hit });
      });
      var kept = resolveBlockHits(hits, null);
      strictByBlock[bi] = kept;
      kept.forEach(function (h) { consider(best, h, blk); });
    });

    // Second pass: fuzzy, only for entries the first pass did not find anywhere.
    // It is by far the more expensive rule, and could not beat those matches.
    prepared.forEach(function (blk, bi) {
      var hits = [];
      fuzzyCandidates(compiled, blk).forEach(function (id) {
        var item = compiled.items[id];
        if (!item.fuzzyEligible) return;
        var current = best.get(id);
        if (current && current.hit.tier !== 'fuzzy') return;
        var hit = matchFuzzy(item, blk, threshold, fuzzyReach);
        if (hit) hits.push({ item: item, hit: hit });
      });
      resolveBlockHits(hits, strictByBlock[bi]).forEach(function (h) { consider(best, h, blk); });
    });

    var results = [];
    best.forEach(function (choice) { results.push(makeResult(choice)); });
    results.sort(compareResults);
    return results;
  }

  /** Split results into {exact, partial, fuzzy} lists for the panel. */
  function groupByTier(results) {
    var groups = { exact: [], partial: [], fuzzy: [] };
    results.forEach(function (r) {
      groups[r.tier].push(r);
    });
    return groups;
  }

  return {
    DEFAULT_FUZZY_THRESHOLD: DEFAULT_FUZZY_THRESHOLD,
    MIN_FUZZY_THRESHOLD: MIN_FUZZY_THRESHOLD,
    FUZZY_MIN_TITLE_LEN: FUZZY_MIN_TITLE_LEN,
    YEAR_NEAR_WORDS: YEAR_NEAR_WORDS,
    sliceTitle: sliceTitle,
    compileDataset: compileDataset,
    matchBlocks: matchBlocks,
    groupByTier: groupByTier,
    clampThreshold: clampThreshold,
    indexOfWord: indexOfWord,
    levenshtein: levenshtein,
    buildPeq: buildPeq,
    myersDistance: myersDistance
  };
});
