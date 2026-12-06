import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Companion } from '../src/companion.mjs';

class FakeRPC extends EventEmitter {
  calls = []; replies = []; ready = true;
  async request(method, params) {
    this.calls.push({ method, params });
    if (method === 'turn/start') return { turn: { id: 'turn1', status: 'inProgress' } };
    return {};
  }
  respond(id, result) { this.replies.push({ id, result }); }
  rejectRequest(id, message) { this.replies.push({ id, message }); }
  close() {}
}
function fixture() {
  const rpc = new FakeRPC(), app = new Companion(rpc, { cwd: process.cwd() });
  app.connection.status = 'connected'; app.loaded.add('t');
  const task = app.store.create({ id: 't', cwd: process.cwd() });
  return { rpc, app, task };
}

test('desktop dispatch resumes the exact existing thread and steers its active turn', async () => {
  const { app, rpc } = fixture();
  const request = rpc.request.bind(rpc);
  rpc.request = async (method, params) => method === 'thread/resume'
    ? (rpc.calls.push({ method, params }), { thread: { id: 'desktop-id', name: '原聊天', turns: [{ id: 'active-turn', status: 'inProgress', items: [] }] } })
    : request(method, params);
  await app.sendDesktop('desktop-id', '核对后的语音文字');
  assert.deepEqual(rpc.calls[0], { method: 'thread/resume', params: { threadId: 'desktop-id' } });
  assert.equal(rpc.calls[1].method, 'turn/steer');
  assert.equal(rpc.calls[1].params.threadId, 'desktop-id');
  assert.equal(rpc.calls[1].params.expectedTurnId, 'active-turn');
});
test('desktop dispatch rejects a mismatched identity and pending approvals', async () => {
  const { app, rpc, task } = fixture();
  rpc.request = async () => ({ thread: { id: 'other-id' } });
  await assert.rejects(app.sendDesktop('desktop-id', '任务'), /身份/);
  task.status = 'waiting';
  await assert.rejects(app.sendDesktop('t', '任务'), /等待确认/);
});
test('sends a new turn, then steers the expected active turn including audio', async () => {
  const { rpc, app, task } = fixture();
  await app.send('t', { text: 'build' }); assert.equal(task.status, 'running');
  await app.send('t', { text: 'focus tests', audioPath: '/tmp/input.wav' });
  assert.equal(rpc.calls[1].method, 'turn/steer');
  assert.equal(rpc.calls[1].params.expectedTurnId, 'turn1');
  assert.deepEqual(rpc.calls[1].params.input[1], { type: 'localAudio', path: '/tmp/input.wav' });
});
test('history and demo tasks reject real commands', async () => {
  const { app, task, rpc } = fixture();
  for (const mode of ['watch', 'demo', 'chat']) { task.mode = mode; await assert.rejects(app.send('t', { text: 'write files' })); }
  assert.equal(rpc.calls.length, 0);
});
test('permissions wait for a user decision and allow only this request', () => {
  const { app, task, rpc } = fixture(); task.status = 'running';
  app.handleRequest({ id: 11, method: 'item/commandExecution/requestApproval', params: { threadId: 't', command: 'echo hello' } });
  assert.equal(task.status, 'waiting'); assert.equal(rpc.replies.length, 0);
  assert.throws(() => app.answer('t', 11, { decision: 'acceptForSession' }));
  app.answer('t', 11, { decision: 'accept' });
  assert.deepEqual(rpc.replies[0], { id: 11, result: { decision: 'accept' } }); assert.equal(task.status, 'running');
  assert.throws(() => app.answer('t', 11, { decision: 'accept' }));
});
test('user questions require answers for every question', () => {
  const { app, rpc } = fixture();
  app.handleRequest({ id: 'q', method: 'item/tool/requestUserInput', params: { threadId: 't', questions: [{ id: 'q1', question: 'Choose?' }] } });
  assert.throws(() => app.answer('t', 'q', { answers: {} }));
  app.answer('t', 'q', { answers: { q1: { answers: ['A'] } } });
  assert.equal(rpc.replies[0].result.answers.q1.answers[0], 'A');
});
test('connection loss clears pending approvals without claiming completion', () => {
  const { app, rpc, task } = fixture(); task.status = 'waiting'; task.requests = [{ id: 2 }];
  rpc.emit('disconnected', new Error('offline'));
  assert.equal(task.status, 'unknown'); assert.deepEqual(task.requests, []); assert.equal(task.completion, null);
});
test('interrupting a demo prevents all later completion events', async () => {
  const { app } = fixture(); const demo = app.demo();
  await app.interrupt(demo.id); assert.equal(demo.status, 'interrupted');
  assert.equal(app.demoTimers.size, 0); assert.equal(demo.completion, null); app.close();
});
