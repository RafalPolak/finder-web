import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const CHROME_BACKGROUND = fileURLToPath(new URL('../chrome/background.js', import.meta.url));
const FIREFOX_BACKGROUND = fileURLToPath(new URL('../firefox/background.js', import.meta.url));

function runScript(file) {
  delete require.cache[require.resolve(file)];
  require(file);
}

test('Chrome: the toolbar button opens the side panel', (t) => {
  const calls = [];
  globalThis.chrome = { sidePanel: { setPanelBehavior: (options) => { calls.push(options); return Promise.resolve(); } } };
  t.after(() => { delete globalThis.chrome; });
  runScript(CHROME_BACKGROUND);
  assert.deepEqual(calls, [{ openPanelOnActionClick: true }]);
});

test('Chrome: a failing setPanelBehavior does not cause an unhandled rejection', async (t) => {
  let called = false;
  globalThis.chrome = {
    sidePanel: { setPanelBehavior: () => { called = true; return Promise.reject(new Error('unsupported')); } }
  };
  t.after(() => { delete globalThis.chrome; });
  runScript(CHROME_BACKGROUND);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(called, true);
});

test('Firefox: the toolbar button toggles the sidebar', (t) => {
  let onClick = null;
  let toggles = 0;
  globalThis.browser = {
    action: { onClicked: { addListener: (fn) => { onClick = fn; } } },
    sidebarAction: { toggle: () => { toggles++; } }
  };
  t.after(() => { delete globalThis.browser; });
  runScript(FIREFOX_BACKGROUND);
  assert.equal(typeof onClick, 'function');
  onClick({ id: 1 });
  onClick({ id: 1 });
  assert.equal(toggles, 2);
});
