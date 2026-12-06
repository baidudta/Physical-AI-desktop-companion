import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DesktopVoice, desktopThread } from '../src/desktop-voice.mjs';

const target = { agent: 'codex', window: '100', windowStamp: '42:1234', chatKey: 'codex-desktop:测试聊天', chat: '测试聊天', codexDesktop: true };
function fixture() {
  let front = { ...target }, mode = { mode: 'companion', status: 'running' }, at = 1000, result = 'sent';
  const calls = [], sent = [], id = randomUUID();
  const bridge = { call: async (method, args) => { calls.push([method, args]); return method === 'front' ? front : method === 'focus' ? true : result; }, close() {} };
  const voice = new DesktopVoice('.', { bridge, getMode: () => mode, now: () => at, resolveThread: async () => id,
    sendThread: async (...args) => { sent.push(args); } });
  return { voice, calls, sent, id, setFront: value => { front = value; }, setMode: value => { mode = value; }, expire: () => { at += 600001; }, setResult: value => { result = value; } };
}
test('capture alone never sends; confirmation routes to the exact desktop thread once', async () => {
  const f = fixture(); const selection = await f.voice.capture();
  assert.equal(selection.available, true); assert.equal(f.sent.length, 0);
  const request = { token: selection.token, text: ' 整理这个项目 ', requestId: randomUUID() };
  const results = await Promise.all([f.voice.send(request), f.voice.send(request)]);
  assert.ok(results.every(row => row.sent));
  assert.deepEqual(f.sent, [[f.id, '整理这个项目']]);
});
test('changed chat, approval and expired target never send', async () => {
  for (const variant of ['changed', 'approval', 'expired', 'mode']) {
    const f = fixture(); const selection = await f.voice.capture();
    if (variant === 'changed') f.setFront({ ...target, chatKey: 'another' });
    if (variant === 'approval') f.setFront({ ...target, approval: true });
    if (variant === 'expired') f.expire();
    if (variant === 'mode') f.setMode({ mode: 'walking', status: 'running' });
    await assert.rejects(f.voice.send({ token: selection.token, text: '处理任务', requestId: randomUUID() }));
    assert.equal(f.sent.length, 0);
  }
});
test('empty text keeps selection usable; native occupied draft is never reported sent', async () => {
  const f = fixture(); const selection = await f.voice.capture();
  await assert.rejects(f.voice.send({ token: selection.token, text: ' ', requestId: randomUUID() }));
  const native = { ...target, codexDesktop: false, agent: 'claude', canSend: true };
  f.setFront(native); const next = await f.voice.capture(); f.setResult('occupied');
  await assert.rejects(f.voice.send({ token: next.token, text: '整理文档', requestId: randomUUID() }), /已有文字/);
  assert.equal(f.sent.length, 0);
  assert.equal(f.calls.filter(([method]) => method === 'submit').length, 1);
});
test('read-only clients and stopped companion do not advertise a sendable target', async () => {
  const f = fixture(); f.setFront({ ...target, codexDesktop: false, canSend: false });
  assert.equal((await f.voice.capture()).available, false);
  f.setMode({ mode: null, status: 'stopped' });
  assert.equal((await f.voice.capture()).available, false);
  assert.equal(f.sent.length, 0);
});
test('desktop name resolves only one exact session identity', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'voice-index-')); t.after(() => rm(folder, { recursive: true, force: true }));
  const index = join(folder, 'index.jsonl'), id = randomUUID();
  await writeFile(index, JSON.stringify({ id, thread_name: '当前聊天' }) + '\n{partial');
  assert.equal(await desktopThread('当前聊天', index), id);
  await assert.rejects(desktopThread('当前', index), /唯一/);
  await writeFile(index, [id, randomUUID()].map(id => JSON.stringify({ id, thread_name: '当前聊天' })).join('\n'));
  await assert.rejects(desktopThread('当前聊天', index), /唯一/);
});
test('a session identity changed after confirmation is never substituted', async () => {
  const f = fixture(); const selection = await f.voice.capture();
  f.voice.resolveThread = async () => randomUUID();
  await assert.rejects(f.voice.send({ token: selection.token, text: '处理任务', requestId: randomUUID() }), /身份已变化/);
  assert.equal(f.sent.length, 0);
});
