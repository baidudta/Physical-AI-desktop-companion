import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { emitKeypressEvents } from 'node:readline';
import { createReplayControl } from './replay-hotkey.mjs';
import { lastThreeSteps } from './replay-last-three.mjs';

test('last-three replay only moves front-right and rear-left, once, and ends neutral', () => {
  const steps = lastThreeSteps();
  assert.deepEqual(steps.map(s => s.step), [6, 7, 8]);
  assert.deepEqual(steps.map(s => s.pose), [
    [0, 100, 100, 0, 0], [0, -140, -140, 0, 0], [0, 0, 0, 0, 0],
  ]);
  assert.ok(steps.every(s => s.dwell === 0));
});

test('L plays once; busy and held-key repeats cannot queue extra playback', async () => {
  let time = 0, calls = 0, release;
  const control = createReplayControl({ now: () => time, play: () => {
    calls++;
    return new Promise(resolve => { release = resolve; });
  } });
  assert.equal(control.keypress('l', { name: 'l' }), true);
  await Promise.resolve();
  time = 1000;
  assert.equal(control.keypress('l', { name: 'l' }), false);
  assert.equal(calls, 1);
  release(); await control.waitForIdle();
  time = 1050;
  assert.equal(control.keypress('l', { name: 'l' }), false);
  time = 1600;
  assert.equal(control.keypress('L', { name: 'l', shift: true }), true);
  await Promise.resolve();
  assert.equal(calls, 2);
  release(); await control.waitForIdle(); await control.close();
});

test('Ctrl+L, other keys and meta shortcuts do not move hardware', async () => {
  let calls = 0;
  const control = createReplayControl({ play: async () => { calls++; } });
  assert.equal(control.keypress('l', { name: 'l', ctrl: true }), false);
  assert.equal(control.keypress('l', { name: 'l', meta: true }), false);
  assert.equal(control.keypress('x', { name: 'x' }), false);
  assert.equal(calls, 0);
  await control.close();
});

test('numeric console keys select reset, walk or suspended sweep and ignore other actions while busy', async () => {
  const actions = [];
  let release;
  const control = createReplayControl({ bindings: {
    '1': () => { actions.push('reset'); return new Promise(resolve => { release = resolve; }); },
    '2': () => { actions.push('walk'); },
    '3': () => { actions.push('sweep'); },
  } });
  const input = new PassThrough();
  emitKeypressEvents(input);
  input.on('keypress', control.keypress);
  input.write('1');
  await Promise.resolve();
  input.write('2');
  input.write('3');
  assert.deepEqual(actions, ['reset']);
  release();
  await control.waitForIdle();
  // A separate control verifies digit decoding without the prior busy key's debounce.
  const ready = createReplayControl({ bindings: {
    '2': () => { actions.push('walk'); },
    '3': () => { actions.push('sweep'); },
  } });
  input.off('keypress', control.keypress);
  input.on('keypress', ready.keypress);
  input.write('2');
  await ready.waitForIdle();
  input.write('3');
  await ready.waitForIdle();
  assert.deepEqual(actions, ['reset', 'walk', 'sweep']);
  input.end();
});

test('closing requests immediate cancellation and prevents new playback', async () => {
  let release, shouldStop;
  const events = [];
  const control = createReplayControl({ play: options => {
    shouldStop = options.shouldStop;
    return new Promise(resolve => { release = resolve; });
  }, onChange: e => events.push(e.type) });
  control.trigger(); await Promise.resolve();
  assert.equal(shouldStop(), false);
  const closed = control.close();
  assert.equal(shouldStop(), true);
  assert.equal(control.trigger(), false);
  release(); await closed;
  assert.equal(events.at(-1), 'closed');
  assert.equal(events.includes('ready'), false);
});

test('playback failure is reported and the next deliberate L press remains usable', async () => {
  let time = 0, calls = 0;
  const events = [];
  const control = createReplayControl({ now: () => time, play: async () => {
    if (++calls === 1) throw new Error('test fault');
  }, onChange: e => events.push(e) });
  control.keypress('l', { name: 'l' }); await control.waitForIdle();
  assert.equal(control.busy, false);
  assert.equal(events.find(e => e.type === 'error').message, 'test fault');
  time = 500;
  assert.equal(control.keypress('l', { name: 'l' }), true);
  await control.waitForIdle();
  assert.equal(calls, 2);
  await control.close();
});
