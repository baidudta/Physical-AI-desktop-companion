import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, parse } from 'node:path';
import { isThreadId, RolloutTail } from '../../src/chat-sync.mjs';
import { short } from './view.mjs';

// A plain `claude` window has no companion hooks or UUID in the tab title. Use
// only the PID already matched to that foreground tab, never a "latest" chat.
export async function nativeClaudeTarget(tab, binding, root = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')) {
  if (!tab?.terminalKey || !Number.isSafeInteger(binding?.pid) || binding.pid <= 0 ||
      typeof binding.start !== 'string' || !/^\d{1,20}$/.test(binding.start)) return null;
  let row;
  try { row = JSON.parse(await readFile(join(root, 'sessions', `${binding.pid}.json`), 'utf8')); }
  catch { return null; } // A new or closing CLI may not have a current record.
  if (row?.pid !== binding.pid || row.procStart !== binding.start || row.kind !== 'interactive' ||
      row.entrypoint !== 'cli' || !isThreadId(row.sessionId) || typeof row.cwd !== 'string' || !isAbsolute(row.cwd)) return null;
  const status = row.status === 'busy' || row.status === 'running' ? 'running'
    : row.status === 'waiting' ? 'waiting' : row.status === 'idle' ? 'idle' : 'unknown';
  const summary = { running: 'Claude 正在处理当前任务', waiting: '请在 Claude 窗口查看提示',
    idle: '会话已连接，等待下一条指令', unknown: '会话已连接' }[status];
  return { ...tab, agent: 'claude', nativeClaude: true, chatKey: `${tab.terminalKey}|${row.sessionId}`,
    chat: short(typeof row.name === 'string' ? row.name : '', 52) || 'Claude Code',
    project: short(basename(row.cwd) || parse(row.cwd).root, 36), status, summary,
    messageKey: `${row.sessionId}:${row.statusUpdatedAt}:${status}`, canSend: false };
}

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
      if (!['idle', 'running', 'waiting', 'completed', 'failed'].includes(row.status)) continue;
      const turnId = row.begins ? row.eventId : row.status === 'idle' ? null : current.state?.turnId;
      const plan = Array.isArray(row.plan) ? row.plan : row.begins || row.status === 'idle' ? [] : current.state?.plan || [];
      const status = row.status === 'completed' && plan.some(step => step.status !== 'completed')
        ? 'needsFollowup' : row.status;
      current.state = { externalThreadId: id, turnId, cwd: row.cwd, status, plan,
        items: [{ type: 'agentMessage', text: row.summary }],
        completion: !baseline && status === 'completed' && turnId ? { id: turnId } : null };
    }
    return current.state;
  }
}
