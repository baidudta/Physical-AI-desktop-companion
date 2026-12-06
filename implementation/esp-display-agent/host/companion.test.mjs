import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Bridge } from './bridge.mjs';
import { buttonIntent, completionChange, displayView, risky, targetKey } from './view.mjs';
import { Decoder, packet, wav, wire } from './wire.mjs';

test('USB stream handles split, combined and misaligned packets', () => {
  const decoder = new Decoder();
  const touch = Buffer.from([1, 2, 3, 4, 1]);
  const sound = Buffer.from([0xa7, 0x4d, 6, 8]);
  const bytes = Buffer.concat([Buffer.from('Boot log'), packet(wire.button, touch), packet(wire.pcm, sound)]);
  const events = [];
  for (const byte of bytes) events.push(...decoder.push(Buffer.from([byte])));
  assert.deepEqual(events, [{ type: wire.button, payload: touch }, { type: wire.pcm, payload: sound }]);
  const audio = wav(sound);
  assert.equal(audio.readUInt32LE(24), 16000);
  assert.equal(audio.readUInt32LE(40), sound.length);
  assert.deepEqual(audio.subarray(44), sound);
});

test('approval, late transcript and foreground switches cannot turn an old button into a send', () => {
  const current = { agent: 'codex', window: '1', chatKey: 'one', canSend: true };
  const job = { stage: 'draft', text: '总结进度' };
  const shown = { target: targetKey(current), job, stage: job.stage, view: displayView(current, null, job, null, true) };
  assert.equal(buttonIntent(shown, job, current, 1), 'submit');
  assert.equal(buttonIntent(shown, job, { ...current, chatKey: 'two' }, 1), 'changed');
  assert.equal(buttonIntent(shown, job, { ...current, approval: true }, 1), 'changed');
  assert.equal(buttonIntent({ ...shown, stage: 'recording' }, job, current, 1), null);
  assert.equal(buttonIntent(shown, job, current, 2), 'cancel');
  const risk = { ...job, text: '清空目录', risk: risky('清空目录') };
  const locked = displayView(current, null, risk, null, true);
  assert.equal(locked.primary, '复制文字');
  assert.equal(buttonIntent({ ...shown, job: risk, view: locked }, risk, current, 1), 'copy');
});

test('completion requires a new live event from the same chat, including fast turns', () => {
  const done = { status: 'completed', externalThreadId: 'same', turnId: '1', completion: { id: '1' } };
  assert.equal(completionChange(null, done), false);
  assert.equal(completionChange({ ...done, externalThreadId: 'other' }, done), false);
  assert.equal(completionChange(done, done), false);
  assert.equal(completionChange({ ...done, status: 'running' }, done), true);
  assert.equal(completionChange({ ...done, turnId: 'previous' }, done), true);
  assert.equal(completionChange({ ...done, status: 'running' }, { ...done, completion: null }), false);
});

test('Windows native renderer produces bounded 320 × 240 RGB565 frames', { skip: process.platform !== 'win32' }, async () => {
  const bridge = new Bridge();
  try {
    const target = { agent: 'deepseek', project: '项目'.repeat(30), chat: '当前聊天'.repeat(30), chatKey: 'a', canSend: true };
    const voice = { stage: 'draft', text: '把屏幕接到当前项目展示关键步骤'.repeat(4) };
    const view = displayView(target, null, voice, null, true);
    const bytes = Buffer.from(await bridge.call('frame', { view }), 'base64');
    assert.ok(bytes.length + 4 <= 60000);
    let pixels = 0;
    for (let i = 0; i < bytes.length; i += 3) pixels += bytes[i];
    assert.equal(pixels, 320 * 240);
    const chime = await readFile(new URL('../assets/finish.wav', import.meta.url));
    assert.equal(chime.toString('ascii', 0, 4), 'RIFF');
    assert.equal(chime.readUInt32LE(24), 16000);
  } finally { bridge.close(); }
});
