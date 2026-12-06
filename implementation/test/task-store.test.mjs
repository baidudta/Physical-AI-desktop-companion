import test from 'node:test';
import assert from 'node:assert/strict';
import { TaskStore, publicItem } from '../src/task-store.mjs';

function fixture() {
  const store = new TaskStore(); const task = store.create({ id: 't', cwd: '/tmp' });
  const event = (method, p = {}) => store.event({ method, params: { threadId: 't', turnId: 'turn1', ...p } });
  event('turn/started', { turn: { id: 'turn1' } }); return { store, task, event };
}
test('keeps real plan statuses and ignores events from a stale turn', () => {
  const { task, event } = fixture();
  event('turn/plan/updated', { plan: [{ step: '达成 A', status: 'completed' }, { step: '达成 B', status: 'inProgress' }] });
  event('turn/plan/updated', { turnId: 'old', plan: [] });
  event('turn/completed', { turn: { id: 'old', status: 'completed' } });
  assert.equal(task.status, 'running'); assert.equal(task.plan.length, 2);
  event('turn/completed', { turn: { id: 'turn1', status: 'completed' } });
  assert.equal(task.status, 'needsFollowup'); assert.equal(task.plan[1].status, 'inProgress');
  assert.equal(task.completion, null);
});
test('only a successful turn with all planned goals achieved emits completion', () => {
  const { task, event } = fixture();
  event('turn/plan/updated', { plan: [{ step: '达成 A', status: 'completed' }] });
  event('turn/completed', { turn: { id: 'turn1', status: 'completed' } });
  assert.equal(task.status, 'completed'); assert.equal(task.completion.id, 'turn1');
});
test('failed and interrupted turns never create a success notification', () => {
  for (const status of ['failed', 'interrupted']) {
    const { task, event } = fixture();
    event('turn/completed', { turn: { id: 'turn1', status, error: status === 'failed' ? { message: 'offline' } : null } });
    assert.equal(task.status, status); assert.equal(task.completion, null);
  }
});
test('does not expose raw reasoning or reasoning summaries', () => {
  const { task, event } = fixture();
  assert.equal(publicItem({ id: 'r', type: 'reasoning', content: ['private'], summary: ['private'] }), null);
  event('item/started', { item: { id: 'r', type: 'reasoning', content: ['private'] } });
  event('item/reasoning/textDelta', { itemId: 'r', delta: 'private' });
  assert.equal(task.items.length, 0); assert.ok(!JSON.stringify(task).includes('private'));
});
test('final message replaces streamed deltas instead of duplicating them', () => {
  const { task, event } = fixture();
  event('item/agentMessage/delta', { itemId: 'm', delta: 'hello' });
  event('item/agentMessage/delta', { itemId: 'm', delta: ' world' });
  event('item/completed', { item: { id: 'm', type: 'agentMessage', text: 'hello world', phase: 'final_answer' } });
  assert.equal(task.items.length, 1); assert.equal(task.items[0].text, 'hello world');
});
test('history baseline is silent, observed completion notifies once', () => {
  const store = new TaskStore();
  const thread = { id: 'h', preview: 'History', cwd: '/tmp', createdAt: 1, turns: [{ id: 'a', status: 'completed', items: [] }] };
  let task = store.importThread(thread); assert.equal(task.completion, null);
  thread.turns = [{ id: 'b', status: 'inProgress', items: [] }]; task = store.importThread(thread, task);
  assert.equal(task.status, 'observing'); thread.turns[0].status = 'completed';
  task = store.importThread(thread, task); const at = task.completion.at;
  task = store.importThread(thread, task); assert.equal(task.completion.at, at);
});
