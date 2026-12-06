import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CodexRPC } from '../../src/codex-rpc.mjs';
import { isThreadId, resolveSession, newChatTask, RolloutTail, applyProgress, applyRollout } from '../../src/chat-sync.mjs';

export class CodexSource {
  constructor(data) {
    this.data = data;
    this.rpc = new CodexRPC({ timeout: 3500 });
  }
  clear() { this.current = null; }
  close() { this.rpc.close(); }
  async sync(key, target) {
    if (this.current?.key !== key) {
      this.clear();
      const marker = target.chat.match(/^Codex\s+([0-9a-f-]{36})(?:\s*\|.*)?$/i)?.[1];
      let binding;
      if (isThreadId(marker)) {
        binding = { threadId: marker, title: target.chat.includes('|') ? target.chat.split('|').slice(1).join('|').trim() : 'Codex' };
      } else {
        await this.rpc.connect();
        const { data } = await this.rpc.request('thread/list', { limit: 100, sortKey: 'updated_at',
          modelProviders: [], useStateDbOnly: true, searchTerm: target.chat });
        const matches = data.filter(thread => thread.name === target.chat
          || (!thread.name && thread.preview?.trim() === target.chat));
        if (matches.length !== 1) return null;
        const [thread] = matches;
        binding = { threadId: thread.id, title: target.chat, cwd: thread.cwd };
      }
      const file = await resolveSession(binding);
      this.current = { key, binding, reader: new RolloutTail(file), task: newChatTask(binding), baseline: true };
    }
    const current = this.current;
    const { rows, reset } = await current.reader.read();
    if (reset) current.task = newChatTask(current.binding);
    const baseline = reset || current.baseline;
    current.baseline = false;
    for (const row of rows) {
      applyRollout(current.task, row, { baseline });
      if (row.type === 'session_meta' && typeof row.payload?.cwd === 'string') current.task.cwd = row.payload.cwd;
    }
    try {
      const raw = await readFile(join(this.data, 'chat-progress', `${current.binding.threadId}.json`), 'utf8');
      applyProgress(current.task, JSON.parse(raw));
    } catch (error) {
      if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
    }
    return structuredClone(current.task);
  }
}
