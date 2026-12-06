import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { BoardSpeaker } from './board-speaker.mjs';
import { wire } from './wire.mjs';

test('v2 motor capabilities never enable or receive legacy audio commands', async () => {
  const bridge = new EventEmitter();
  bridge.wire = () => assert.fail('unsupported firmware must not receive audio commands');
  const speaker = new BoardSpeaker(bridge);
  bridge.emit('wire', { type: wire.ready, payload: Buffer.from([2, 247, 1, 2, 3, 4]) });
  assert.equal(speaker.supported, false);
  await assert.rejects(speaker.play(), /不支持/);
});

for (const protocol of [1, 2]) test(`protocol ${protocol} plays only on its own result channel`, async () => {
  const bridge = new EventEmitter();
  const speaker = new BoardSpeaker(bridge);
  const ready = protocol === 1 ? Buffer.from([1, 16]) : Buffer.from([2, 247, 1, 2, 3, 4]);
  bridge.emit('wire', { type: wire.ready, payload: ready });
  if (protocol === 2) bridge.emit('wire', { type: wire.chimeAvailable, payload: Buffer.from([1]) });
  bridge.emit('wire', { type: wire.ready, payload: ready });
  assert.equal(speaker.supported, true);
  bridge.wire = async (type, request) => {
    assert.equal(type, protocol === 2 ? wire.playChimeV2 : wire.playChime);
    const reply = Buffer.concat([request, Buffer.from([0])]);
    bridge.emit('wire', { type: protocol === 2 ? wire.chimeResult : wire.chimeResultV2, payload: reply });
    bridge.emit('wire', { type: protocol === 2 ? wire.chimeResultV2 : wire.chimeResult, payload: reply });
  };
  await speaker.play();
});

test('disconnect clears v2 audio capability until advertised again', () => {
  const bridge = new EventEmitter();
  const speaker = new BoardSpeaker(bridge);
  bridge.emit('wire', { type: wire.chimeAvailable, payload: Buffer.from([1]) });
  bridge.emit('disconnected');
  bridge.emit('wire', { type: wire.ready, payload: Buffer.from([2, 247, 1, 2, 3, 4]) });
  assert.equal(speaker.supported, false);
});
