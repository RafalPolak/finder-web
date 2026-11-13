// Checks on the two extension folders as a whole: manifests, the browser support
// policy (backed by MDN's browser-compat-data), security rules, the vendored
// SheetJS file, and that the copies of shared/ inside chrome/ and firefox/ are
// up to date.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const bcd = require('@mdn/browser-compat-data');
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const support = pkg.browserSupport;
const manifests = {
  chrome: JSON.parse(readFileSync(join(ROOT, 'chrome', 'manifest.json'), 'utf8')),
  firefox: JSON.parse(readFileSync(join(ROOT, 'firefox', 'manifest.json'), 'utf8'))
};

function read(rel) {
  return readFileSync(join(ROOT, rel), 'utf8');
}

function bcdNode(path) {
  return path.split('.').reduce((node, key) => (node ? node[key] : undefined), bcd);
}

/** Version a feature was added in, or null if unsupported (or only behind a flag). */
function addedIn(path, browser) {
  const node = bcdNode(path);
  assert.ok(node && node.__compat, `MDN compatibility data has no entry ${path}`);
  let statement = node.__compat.support[browser];
  if (Array.isArray(statement)) statement = statement[0];
  if (!statement || statement.flags || statement.version_removed) return null;
  const version = statement.version_added;
  if (version === true) return 0;
  if (!version || version === 'preview') return null;
  return parseFloat(String(version).replace('≤', ''));
}

function assertSupported(path, browser) {
  const version = addedIn(path, browser);
  const minimum = support[browser].minimum;
  assert.ok(version !== null && version <= minimum,
    `${path} needs ${browser} ${version === null ? '(unsupported)' : version}, but we support ${browser} ${minimum}+`);
}

function filesUnder(dir) {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? filesUnder(full) : [full];
  });
}

// ---------- support policy ----------

test('the support policy covers at least the last five major versions and the Firefox ESR', () => {
  assert.ok(support.chrome.minimum <= support.chrome.current - 4, 'Chrome: at least five versions');
  assert.ok(support.firefox.minimum <= support.firefox.current - 4, 'Firefox: at least five versions');
  assert.ok(support.firefox.minimum <= support.firefox.esr, 'Firefox ESR users are supported');
});

test('the manifests enforce the minimum browser versions', () => {
  assert.equal(manifests.chrome.minimum_chrome_version, String(support.chrome.minimum));
  assert.equal(manifests.firefox.browser_specific_settings.gecko.strict_min_version, `${support.firefox.minimum}.0`);
});

test('every extension API used by the shared code exists in both browsers at the minimum versions', () => {
  const sources = ['shared/panel/panel.js', 'shared/content.js', ...readdirSync(join(ROOT, 'shared/lib')).map((f) => `shared/lib/${f}`)];
  const used = new Set();
  for (const file of sources) {
    for (const m of read(file).matchAll(/\bapi\s*\.\s*([a-zA-Z]+)\s*\.\s*([a-zA-Z]+)/g)) used.add(`${m[1]}.${m[2]}`);
  }
  assert.ok(used.has('scripting.executeScript') && used.has('permissions.request') && used.has('storage.local'));
  for (const name of used) {
    assertSupported(`webextensions.api.${name}`, 'chrome');
    assertSupported(`webextensions.api.${name}`, 'firefox');
  }
});

test('the browser-specific background scripts only use APIs of their browser', () => {
  for (const [browser, global] of [['chrome', 'chrome'], ['firefox', 'browser']]) {
    const source = read(`${browser}/background.js`);
    const pattern = new RegExp(`\\b${global}\\s*\\.\\s*([a-zA-Z]+)\\s*\\.\\s*([a-zA-Z]+)`, 'g');
    const used = [...source.matchAll(pattern)].map((m) => `${m[1]}.${m[2]}`);
    assert.ok(used.length > 0);
    for (const name of used) assertSupported(`webextensions.api.${name}`, browser);
  }
});

test('the manifest keys are supported at the minimum versions', () => {
  const chromeOnly = ['minimum_chrome_version']; // Chrome-only key, not in MDN's data
  for (const browser of ['chrome', 'firefox']) {
    for (const key of Object.keys(manifests[browser])) {
      if (browser === 'chrome' && chromeOnly.includes(key)) continue;
      assertSupported(`webextensions.manifest.${key}`, browser);
    }
  }
  assertSupported('webextensions.manifest.background.service_worker', 'chrome');
  assertSupported('webextensions.manifest.background.scripts', 'firefox');
  assertSupported('webextensions.manifest.browser_specific_settings.gecko.data_collection_permissions', 'firefox');
});

test('the JavaScript features the matcher relies on are supported', () => {
  for (const feature of [
    'javascript.regular_expressions.lookbehind_assertion',
    'javascript.builtins.RegExp.hasIndices',
    'javascript.builtins.String.normalize',
    'javascript.builtins.globalThis'
  ]) {
    assertSupported(feature, 'chrome');
    assertSupported(feature, 'firefox');
  }
  // The runtime uses them as well, so a typo here would also fail the matcher tests.
  assert.ok(new RegExp('(?<![a-z])x', 'd'));
});

// ---------- manifests ----------

test('both manifests are Manifest V3 with the package version', () => {
  for (const m of Object.values(manifests)) {
    assert.equal(m.manifest_version, 3);
    assert.equal(m.version, pkg.version);
    assert.equal(m.name, 'FinderWeb');
    assert.deepEqual(m.optional_host_permissions, ['<all_urls>']);
    assert.equal(m.host_permissions, undefined, 'website access is requested at runtime');
  }
});

test('only the permissions the code needs are requested', () => {
  // No "tabs": tabs.query and tab events work without it, and page addresses
  // are available through the website access the user grants.
  assert.deepEqual(manifests.chrome.permissions, ['storage', 'scripting', 'sidePanel']);
  assert.deepEqual(manifests.firefox.permissions, ['storage', 'scripting']);
});

test('nothing runs on pages by itself and no code comes from outside the extension', () => {
  for (const m of Object.values(manifests)) {
    assert.equal(m.content_scripts, undefined, 'no always-on content scripts');
    assert.equal(m.web_accessible_resources, undefined, 'pages cannot load extension files');
    assert.equal(m.externally_connectable, undefined, 'websites cannot message the extension');
    assert.equal(m.content_security_policy, undefined, 'the strict Manifest V3 default applies');
  }
  const html = read('shared/panel/panel.html');
  assert.doesNotMatch(html, /<script[^>]+src="(https?:)?\/\//, 'no remote scripts');
  assert.doesNotMatch(html, /<script>/, 'no inline scripts');
});

test('Firefox declares its ID and that no data is collected', () => {
  const gecko = manifests.firefox.browser_specific_settings.gecko;
  assert.equal(gecko.id, 'finderweb@local');
  assert.deepEqual(gecko.data_collection_permissions, { required: ['none'] });
});

test('every file a manifest points to exists', () => {
  for (const browser of ['chrome', 'firefox']) {
    const m = manifests[browser];
    const paths = [
      ...Object.values(m.icons),
      ...Object.values(m.action.default_icon),
      m.background.service_worker,
      ...(m.background.scripts || []),
      m.side_panel && m.side_panel.default_path,
      m.sidebar_action && m.sidebar_action.default_panel,
      ...(m.sidebar_action ? Object.values(m.sidebar_action.default_icon) : []),
      'content.js'
    ].filter(Boolean);
    for (const p of paths) assert.ok(existsSync(join(ROOT, browser, p)), `${browser}/${p} is missing`);
  }
});

// ---------- panel page ----------

test('panel.html loads every script that exists, in dependency order', () => {
  const html = read('shared/panel/panel.html');
  const scripts = [...html.matchAll(/<script src="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(scripts, [
    '../vendor/xlsx.mini.min.js',
    '../lib/compat.js',
    '../lib/normalize.js',
    '../lib/parse.js',
    '../lib/pattern.js',
    '../lib/match.js',
    '../lib/sheets.js',
    '../lib/store.js',
    'panel.js'
  ]);
  for (const src of scripts) assert.ok(existsSync(join(ROOT, 'shared/panel', src)), src);
  const libs = readdirSync(join(ROOT, 'shared/lib'));
  for (const file of libs) assert.ok(scripts.includes(`../lib/${file}`), `panel.html does not load lib/${file}`);
});

// ---------- security ----------

const OWN_CODE = [
  'shared/panel/panel.js',
  'shared/content.js',
  'chrome/background.js',
  'firefox/background.js',
  ...readdirSync(join(ROOT, 'shared/lib')).map((f) => `shared/lib/${f}`)
];

test('our code never builds HTML from strings or evaluates code', () => {
  const forbidden = /\.innerHTML\b|\.outerHTML\b|insertAdjacentHTML|document\.write|\beval\s*\(|new Function\b|set(?:Timeout|Interval)\(\s*['"`]/;
  for (const file of OWN_CODE) {
    assert.doesNotMatch(read(file), forbidden, file);
  }
});

test('the vendored SheetJS file is the official build recorded in package.json', () => {
  const vendored = pkg.vendored.sheetjs;
  const bytes = readFileSync(join(ROOT, vendored.file));
  assert.equal(createHash('sha256').update(bytes).digest('hex'), vendored.sha256,
    'the file differs from the official download; update package.json only after checking the new file');
  assert.ok(bytes.toString('utf8', 0, 300).includes(`e.version="${vendored.version}"`));
  assert.ok(vendored.source.startsWith('https://cdn.sheetjs.com/'));
  assert.match(read(vendored.licenseFile), /Apache License\s+Version 2\.0/);
});

test('the vendored SheetJS file runs under the Manifest V3 content security policy', () => {
  // Extension pages may not evaluate strings as code; a library that does would break at runtime.
  const source = read(pkg.vendored.sheetjs.file);
  assert.doesNotMatch(source, /[^\w.]eval\s*\(|new Function\s*\(/);
});

// ---------- built copies ----------

test('chrome/ and firefox/ contain the current copy of shared/ (run .\\build.ps1 after editing shared/)', () => {
  const shared = join(ROOT, 'shared');
  const files = filesUnder(shared);
  assert.ok(files.length > 10);
  for (const browser of ['chrome', 'firefox']) {
    for (const file of files) {
      const rel = relative(shared, file);
      const copy = join(ROOT, browser, rel);
      assert.ok(existsSync(copy), `${browser}/${rel} is missing - run .\\build.ps1`);
      assert.ok(readFileSync(copy).equals(readFileSync(file)), `${browser}/${rel} is out of date - run .\\build.ps1`);
    }
  }
});
