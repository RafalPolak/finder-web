// A console that remembers what was logged: keeps the test output quiet and
// lets tests check the execution log.

/** `lines` has everything logged, in order, as "level text". */
function createFakeConsole() {
  const lines = [];
  const record = (level) => (text) => { lines.push(`${level} ${text}`); };
  return {
    lines,
    /** The logged lines of one level, without the level name. */
    at: (level) => lines.filter((l) => l.startsWith(level + ' ')).map((l) => l.slice(level.length + 1)),
    debug: record('debug'),
    info: record('info'),
    warn: record('warn'),
    error: record('error')
  };
}

module.exports = { createFakeConsole };
