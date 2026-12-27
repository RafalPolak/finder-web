// Stored list and settings, and converting a list cached by an older version.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const store = require('../shared/lib/store.js');
const { parseLine } = require('../shared/lib/parse.js');
const { createFakeApi } = require('./helpers/fake-api.cjs');

test('dataset round trip and clear', async () => {
  const api = createFakeApi();
  assert.equal(await store.getDataset(api), null);
  const dataset = store.makeDataset([parseLine('The Guardian (2006)')], { source: 'manual', loadedAt: 1 });
  await store.setDataset(api, dataset);
  assert.deepEqual(await store.getDataset(api), dataset);
  await store.clearDataset(api);
  assert.equal(await store.getDataset(api), null);
});

test('makeDataset stamps the current format version', () => {
  assert.equal(store.makeDataset([], {}).version, store.DATASET_VERSION);
});

test('settings default, override and merge', async () => {
  const api = createFakeApi();
  assert.deepEqual(await store.getSettings(api), store.DEFAULT_SETTINGS);
  assert.equal(store.DEFAULT_SETTINGS.exactPattern, '{title} ({year})');

  const next = await store.setSettings(api, { fuzzyThreshold: 0.9 });
  assert.equal(next.fuzzyThreshold, 0.9);
  assert.equal(next.cacheTtlHours, 24);

  await store.setSettings(api, { autoScan: false });
  const loaded = await store.getSettings(api);
  assert.equal(loaded.fuzzyThreshold, 0.9);
  assert.equal(loaded.autoScan, false);
  assert.equal(loaded.exactPattern, '{title} ({year})');
});

test('isStale', () => {
  const hour = 60 * 60 * 1000;
  assert.equal(store.isStale(null, 24), true);
  assert.equal(store.isStale({}, 24), true);
  assert.equal(store.isStale({ meta: {} }, 24), true);
  assert.equal(store.isStale({ meta: { loadedAt: 1000 } }, 24, 1000 + 23 * hour), false);
  assert.equal(store.isStale({ meta: { loadedAt: 1000 } }, 24, 1000 + 25 * hour), true);
  assert.equal(store.isStale({ meta: { loadedAt: Date.now() } }, 24), false);
});

test('upgradeDataset leaves current datasets alone', () => {
  assert.deepEqual(store.upgradeDataset(null, parseLine), { dataset: null, upgraded: false });
  const current = store.makeDataset([parseLine('The Guardian (2006)')], { source: 'manual' });
  assert.deepEqual(store.upgradeDataset(current, parseLine), { dataset: current, upgraded: false });
});

test('upgradeDataset re-parses a cached dataset from the previous version', () => {
  const v1 = {
    entries: [
      { raw: 'The Guardian (2006) Patrol 720p', titles: ['The Guardian', 'Patrol'], year: '2006', tab: 'Movies' },
      { titles: ['broken entry without raw'] },
      null
    ],
    meta: { source: 'sheet', sourceUrl: 'https://docs.google.com/spreadsheets/d/x', loadedAt: 5 }
  };
  const { dataset, upgraded } = store.upgradeDataset(v1, parseLine);
  assert.equal(upgraded, true);
  assert.equal(dataset.version, store.DATASET_VERSION);
  assert.deepEqual(dataset.entries, [parseLine('The Guardian (2006) Patrol 720p', 'Movies')]);
  assert.deepEqual(dataset.meta, v1.meta);
});

test('upgradeDataset copes with a dataset missing entries and meta', () => {
  const { dataset } = store.upgradeDataset({ version: 1 }, parseLine);
  assert.deepEqual(dataset.entries, []);
  assert.deepEqual(dataset.meta, {});
});
