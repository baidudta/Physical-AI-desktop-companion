import { join } from 'node:path';
import { isThreadId, RolloutTail } from '../../src/chat-sync.mjs';

export class ClaudeSource {
  constructor(dir) { this.dir = dir; }
  clear() { this.current = null; }
  async sync(key, target) {
    const id = target.chat.match(/^Claude Code ([0-9a-f-]{36})$/i)?.[1];
    if (!isThreadId(id)) return null;
    if (this.current?.key !== key) {
      this.current = { key, reader: new RolloutTail(join(this.dir, `${id}.jsonl`)), state: null };
    }
    const current = this.current;
    const { rows, reset } = await current.reader.read();
    const baseline = reset || current.state == null;
    if (reset) current.state = null;
    for (const row of rows) {
      if (!['running', 'waiting', 'completed', 'failed'].includes(row.status)) continue;
      const turnId = row.begins ? row.eventId : current.state?.turnId;
      const plan = Array.isArray(row.plan) ? row.plan : row.begins ? [] : current.state?.plan || [];
      const status = row.status === 'completed' && plan.some(step => step.status !== 'completed')
        ? 'needsFollowup' : row.status;
      current.state = { externalThreadId: id, turnId, cwd: row.cwd, status, plan,
        items: [{ type: 'agentMessage', text: row.summary }],
        completion: !baseline && status === 'completed' && turnId ? { id: turnId } : null };
    }
    return current.state;
  }
}
