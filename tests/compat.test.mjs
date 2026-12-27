// Choosing between the browser and chrome API objects.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const compat = require('../shared/lib/compat.js');

test('pickApi prefers Firefox\'s browser global, then chrome', () => {
  const chrome = { name: 'chrome' };
  const browser = { name: 'browser' };
  assert.equal(compat.pickApi({ chrome, browser }), browser);
  assert.equal(compat.pickApi({ chrome }), chrome);
  assert.equal(compat.pickApi({}), undefined);
  assert.equal(compat.pickApi(undefined), undefined);
});

test('in Node there is no extension API, and the module still loads', () => {
  assert.equal(compat.api, undefined);
  assert.equal(typeof globalThis.FinderWeb.pickApi, 'function');
});
