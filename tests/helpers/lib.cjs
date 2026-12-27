// Every shared/lib module merged into one object, like FinderWeb.* in the panel page.
module.exports = Object.assign(
  {},
  require('../../shared/lib/compat.js'),
  require('../../shared/lib/log.js'),
  require('../../shared/lib/normalize.js'),
  require('../../shared/lib/parse.js'),
  require('../../shared/lib/pattern.js'),
  require('../../shared/lib/match.js'),
  require('../../shared/lib/sheets.js'),
  require('../../shared/lib/store.js')
);
