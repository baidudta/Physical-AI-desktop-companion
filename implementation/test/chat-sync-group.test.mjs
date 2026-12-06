import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, appendFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TaskStore } from '../src/task-store.mjs';
import { ChatSyncGroup } from '../src/chat-sync-group.mjs';

const ids = [1, 2, 3].map(n => `00000000-0000-0000-0000-00000000000${n}`);
const event = type => ({ type: 'event_msg', payload: { type, turn_id: 'round-1' } });
const rows = (...records) => records.map(record => JSON.stringify(record) + '\n').join('');

async function fixture(t, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'companion-group-'));
  const root = join(dir, 'sessions'), reports = join(dir, 'chat-progress');
  t.after(() => rm(dir, { recursive: true, force: true }));
  await Promise.all([mkdir(root), mkdir(reports)]);
  const bindings = ids.map((threadId, i) => ({ threadId, title: `测试聊天 ${i + 1}`, rolloutRelativePath: `rollout-${threadId}.jsonl` }));
  const [first, second, third] = bindings;
  const file = chat => join(root, chat.rolloutRelativePath);
  const publish = (chat, goal, status, updatedAt) => writeFile(join(reports, `${chat.threadId}.json`),
    JSON.stringify({ threadId: chat.threadId, turnId: 'round-1', plan: [{ goal, status }], updatedAt }));
  await Promise.all([
    writeFile(join(dir, 'current-chat.json'), JSON.stringify(first)),
    ...[first, second].map(chat => writeFile(file(chat), rows({ type: 'session_meta', payload: { id: chat.threadId } }, event('task_started')))),
  ]);
  const store = new TaskStore();
  const group = new ChatSyncGroup({ store, dataDir: dir, root,
    maxChats: options.maxChats,
    listThreads: async ({ search, cursor }) => ({ chats: cursor ? [third] : bindings.slice(0, 2).filter(chat => chat.title.includes(search)), nextCursor: cursor ? null : 'next' }),
    lookupThread: options.lookupThread || (async threadId => bindings.find(chat => chat.threadId === threadId)),
  });
  await group.initialize();
  t.after(() => group.close());
  return { group, store, first, second, third, file, publish, dir };
}

test('selected conversations carry independent plans and completion events, even with matching turn IDs', async t => {
  const { group, store, first, second, third, file, publish } = await fixture(t);
  const task = chat => store.tasks.get(`chat:${chat.threadId}`);
  const initial = await group.list();
  assert.equal(initial.nextCursor, 'next');
  assert.ok(initial.chats.every(chat => !chat.enabled));
  assert.equal((await group.list({ cursor: 'next' })).chats[0].threadId, third.threadId);
  await group.poll();
  assert.equal(store.tasks.size, 0);

  await Promise.all([
    publish(first, '完成第一个聊天的目标', 'completed', 1),
    publish(second, '完成第二个聊天的目标', 'inProgress', 1),
  ]);
  await Promise.all([group.setEnabled(true), group.setChat(second.threadId, true)]);
  assert.equal(group.state.selectedCount, 2);
  assert.equal(task(first).plan[0].goal, '完成第一个聊天的目标');
  assert.equal(task(second).plan[0].goal, '完成第二个聊天的目标');
  assert.equal((await group.list({ search: '无匹配项' })).chats.filter(chat => chat.enabled).length, 2);
  await Promise.all([first, second].map(chat => appendFile(file(chat), rows(event('task_complete')))));
  await group.poll();
  assert.equal(task(first).completion.id, 'round-1');
  assert.equal(task(second).status, 'needsFollowup');
  assert.equal(task(second).completion, null);

  await group.setEnabled(false);
  assert.equal(task(first), undefined);
  assert.equal(group.state.selectedCount, 1);
  await publish(second, '完成第二个聊天的目标', 'completed', 2);
  await group.poll();
  assert.equal(task(second).completion.id, 'round-1');
  await group.setChat(first.threadId, true);
  assert.equal(task(first).completion, null, 'enabling again does not replay a historical completion');
});

test('pending selections count toward the limit and a cancelled lookup cannot reopen a conversation', async t => {
  let release;
  const { group, store, first, second } = await fixture(t, { maxChats: 1,
    lookupThread: () => new Promise(resolve => { release = resolve; }),
  });
  const pending = group.setChat(second.threadId, true);
  await assert.rejects(group.setEnabled(true), /最多同步 1 个聊天/);
  await group.setChat(second.threadId, false);
  await group.setEnabled(true);
  release(second);
  assert.equal(await pending, null);
  assert.deepEqual(group.state.chats.filter(chat => chat.enabled).map(chat => chat.threadId), [first.threadId]);
  assert.equal(store.tasks.size, 1);
});
