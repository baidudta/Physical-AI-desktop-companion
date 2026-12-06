import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, appendFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TaskStore } from '../src/task-store.mjs';
import { ChatSync, RolloutTail, newChatTask, applyRollout, applyProgress, resolveSession } from '../src/chat-sync.mjs';

const id = '11111111-1111-1111-1111-111111111111';
const event = (type, extra = {}) => ({ timestamp: new Date().toISOString(), type: 'event_msg', payload: { type, ...extra } });
const started = turn => event('task_started', { turn_id: turn });
const complete = turn => event('task_complete', { turn_id: turn });
const encode = rows => rows.map(row => JSON.stringify(row) + '\n').join('');
async function fixture(t, rows = [started('a')]) {
  const dir = await mkdtemp(join(tmpdir(), 'companion-sync-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = join(dir, 'sessions'), dataDir = join(dir, 'data');
  await mkdir(root); await mkdir(dataDir);
  const filename = `rollout-test-${id}.jsonl`, file = join(root, filename);
  const binding = { threadId: id, title: '指定聊天', cwd: dir, rolloutRelativePath: filename };
  await writeFile(file, encode([{ type: 'session_meta', payload: { id } }, ...rows]));
  await writeFile(join(dataDir, 'current-chat.json'), JSON.stringify(binding));
  const store = new TaskStore(), sync = new ChatSync({ store, dataDir, root });
  return { dir, root, dataDir, file, binding, store, sync };
}
test('default-off initialization and polling do not touch the rollout', async t => {
  const { sync, file, store } = await fixture(t);
  await rm(file); await sync.initialize(); await sync.poll();
  assert.equal(sync.state.enabled, false); assert.equal(sync.state.status, 'disabled');
  assert.equal(store.tasks.size, 0); assert.equal(sync.reader, undefined);
});
test('enable reads only the bound conversation; disable removes it and stops updates', async t => {
  const { sync, store, file } = await fixture(t);
  await sync.setEnabled(true); assert.equal(store.tasks.size, 1);
  assert.equal(store.get(`chat:${id}`).turnId, 'a');
  await sync.setEnabled(false); await appendFile(file, encode([complete('a')])); await sync.poll();
  assert.equal(store.tasks.size, 0); assert.equal(sync.state.enabled, false);
  await sync.setEnabled(true); assert.equal(sync.task.status, 'completed'); assert.equal(sync.task.completion, null);
});
test('first read is silent; later completion generates exactly one stable event', async t => {
  const { sync, file } = await fixture(t, [started('old'), complete('old')]);
  await sync.setEnabled(true); assert.equal(sync.task.completion, null);
  await appendFile(file, encode([started('new')])); await sync.poll();
  await appendFile(file, encode([complete('new')])); await sync.poll();
  const done = sync.task.completion; assert.equal(done.id, 'new');
  await sync.poll(); assert.deepEqual(sync.task.completion, done);
});
test('goals join by thread and turn; old goals cannot leak into a new task', () => {
  const task = newChatTask({ threadId: id }); applyRollout(task, started('a'));
  assert.equal(applyProgress(task, { threadId: 'other', turnId: 'a', plan: [{ goal: 'wrong', status: 'pending' }] }), false);
  assert.equal(applyProgress(task, { threadId: id, turnId: 'old', plan: [{ goal: 'wrong', status: 'pending' }] }), false);
  applyProgress(task, { threadId: id, turnId: 'a', plan: [{ goal: '交付功能', status: 'inProgress' }] });
  applyRollout(task, complete('a')); assert.equal(task.status, 'needsFollowup'); assert.equal(task.completion, null);
  applyProgress(task, { threadId: id, turnId: 'a', plan: [{ goal: '交付功能', status: 'completed' }] });
  assert.equal(task.status, 'completed'); assert.equal(task.completion.id, 'a');
  applyRollout(task, started('b')); assert.deepEqual(task.plan, []); assert.equal(task.completion, null);
});
test('raw reasoning, hidden roles and arbitrary tool arguments never enter public state', () => {
  const task = newChatTask({ threadId: id }); applyRollout(task, started('a'));
  const secret = 'HIDDEN_SECRET';
  for (const payload of [
    { type: 'reasoning', content: secret, summary: secret },
    { type: 'message', role: 'developer', content: [{ text: secret }] },
    { type: 'message', role: 'assistant', phase: 'analysis', content: [{ text: secret }] },
    { type: 'custom_tool_call', name: 'exec', input: secret },
    { type: 'function_call', name: 'other', arguments: secret },
  ]) applyRollout(task, { type: 'response_item', payload });
  applyRollout(task, event('item_completed', { item: { type: 'Reasoning', raw_content: secret, summary_text: secret } }));
  applyRollout(task, { type: 'response_item', payload: { id: 'm', type: 'message', role: 'assistant', phase: 'commentary', content: [{ text: '公开摘要' }] } });
  assert.ok(!JSON.stringify(task).includes(secret)); assert.equal(task.items[0].text, '公开摘要');
});
test('native update_plan works and interruptions never play a completion sound', () => {
  const task = newChatTask({ threadId: id }); applyRollout(task, started('a'));
  applyRollout(task, { type: 'response_item', payload: { type: 'function_call', name: 'update_plan', arguments: JSON.stringify({ plan: [{ step: '验证功能', status: 'in_progress' }] }) } });
  assert.equal(task.plan[0].status, 'inProgress');
  applyRollout(task, event('turn_aborted', { turn_id: 'a' }));
  assert.equal(task.status, 'interrupted'); assert.equal(task.completion, null);
});
test('JSONL tail handles byte-split Chinese, partial records and truncation', async t => {
  const { file } = await fixture(t, []); const tail = new RolloutTail(file); await tail.read();
  const data = Buffer.from(JSON.stringify({ value: '中文' }) + '\n');
  const cut = data.indexOf(Buffer.from('中')) + 1;
  await appendFile(file, data.subarray(0, cut)); assert.equal((await tail.read()).rows.length, 0);
  await appendFile(file, data.subarray(cut)); assert.deepEqual((await tail.read()).rows, [{ value: '中文' }]);
  await writeFile(file, '{}\n'); const result = await tail.read(); assert.equal(result.reset, true); assert.deepEqual(result.rows, [{}]);
});
test('disable cancels an already in-flight read without publishing late data', async t => {
  const { sync, store } = await fixture(t); await sync.setEnabled(true);
  let release;
  sync.reader.read = () => new Promise(resolve => { release = resolve; });
  const pending = sync.poll(); await sync.setEnabled(false); release({ rows: [complete('a')], reset: false }); await pending;
  assert.equal(store.tasks.size, 0); assert.equal(sync.state.enabled, false);
});
test('session paths cannot escape the configured Codex sessions directory', async t => {
  const { binding, dir, root } = await fixture(t);
  const outside = join(dir, `outside-${id}.jsonl`); await writeFile(outside, '{}\n');
  await assert.rejects(resolveSession({ ...binding, rolloutRelativePath: outside }, root), /路径与绑定不匹配/);
});
test('bad identity fails closed rather than reporting a successful connection', async t => {
  const { sync, file, store } = await fixture(t);
  await writeFile(file, encode([{ type: 'session_meta', payload: { id: 'other' } }, started('a')]));
  await assert.rejects(sync.setEnabled(true), /身份不匹配/);
  assert.equal(sync.state.enabled, false); assert.equal(store.tasks.size, 0);
});
