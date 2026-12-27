// The execution log: line format, levels, and what it does with errors and IDs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createLogger, formatLine, maskId } = require('../shared/lib/log.js');
const { createFakeConsole } = require('./helpers/fake-console.cjs');

test('a line has the scope, the message and key=value details', () => {
  assert.equal(formatLine('panel', 'Scan finished', { scan: 3, exact: 0, ok: true }),
    '[FinderWeb] panel: Scan finished scan=3 exact=0 ok=true');
  assert.equal(formatLine('panel', 'No details'), '[FinderWeb] panel: No details');
});

test('details with spaces, quotes or "=" are quoted, so a line can be read back unambiguously', () => {
  assert.equal(formatLine('x', 'm', { pattern: '{title} ({year})' }), '[FinderWeb] x: m pattern="{title} ({year})"');
  assert.equal(formatLine('x', 'm', { a: 'b=c' }), '[FinderWeb] x: m a="b=c"');
  assert.equal(formatLine('x', 'm', { empty: '' }), '[FinderWeb] x: m empty=""');
  assert.equal(formatLine('x', 'm', { changed: ['one', 'two'] }), '[FinderWeb] x: m changed=one,two');
});

test('unknown details are left out', () => {
  assert.equal(formatLine('x', 'm', { version: undefined, type: null, ms: 0 }), '[FinderWeb] x: m ms=0');
});

test('every level goes to the console method of the same name', () => {
  const fake = createFakeConsole();
  const log = createLogger('panel', fake);
  log.debug('one');
  log.info('two', { n: 2 });
  log.warn('three');
  log.error('four');
  assert.deepEqual(fake.lines, [
    'debug [FinderWeb] panel: one',
    'info [FinderWeb] panel: two n=2',
    'warn [FinderWeb] panel: three',
    'error [FinderWeb] panel: four'
  ]);
});

test('an error is logged by its message, and handed to the console for its stack', () => {
  const calls = [];
  const log = createLogger('panel', { error: (...args) => calls.push(args) });
  const failure = new Error('disk full');
  log.error('Not stored', { error: failure });
  assert.deepEqual(calls, [['[FinderWeb] panel: Not stored error="disk full"', failure]]);

  // Anything can be thrown, also things that are no Error.
  log.error('Odd', { error: 'text' });
  log.error('Odder', { error: {} });
  assert.deepEqual(calls.slice(1), [['[FinderWeb] panel: Odd error=text'], ['[FinderWeb] panel: Odder error="[object Object]"']]);
});

test('a sink without the level drops the line, so {} makes a silent logger', () => {
  const log = createLogger('panel', {});
  assert.doesNotThrow(() => log.error('nobody listens', { error: new Error('x') }));
});

test('without a sink the global console is used', (t) => {
  const info = t.mock.method(console, 'info', () => {});
  createLogger('panel').info('hello');
  assert.deepEqual(info.mock.calls.map((c) => c.arguments), [['[FinderWeb] panel: hello']]);
});

test('maskId keeps too little of an ID to use it', () => {
  assert.equal(maskId('1AbCDefGhiXyzJklMnoPqrStu'), '1AbC…');
  assert.equal(maskId('short'), '…');
});
