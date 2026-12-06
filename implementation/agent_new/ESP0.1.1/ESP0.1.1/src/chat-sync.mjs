import { open, readFile, readdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { StringDecoder } from 'node:string_decoder';

export const isThreadId = value => typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);
export const sessionsRoot = () => join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'sessions');
const text = value => typeof value === 'string' ? value.slice(-16000) : '';
const contentText = content => typeof content === 'string' ? text(content) : Array.isArray(content)
  ? text(content.filter(c => typeof c.text === 'string').map(c => c.text).join('\n')) : '';
const nativeStatus = status => status === 'in_progress' ? 'inProgress' : ['inProgress', 'pending', 'completed'].includes(status) ? status : undefined;

export async function resolveSession(binding, root = sessionsRoot()) {
  if (!isThreadId(binding.threadId)) throw new Error('当前聊天绑定无效，请重新绑定。');
  const actualRoot = await realpath(root);
  if (binding.rolloutRelativePath) {
    const file = await realpath(resolve(actualRoot, binding.rolloutRelativePath));
    const rel = relative(actualRoot, file);
    if (rel.startsWith(`..${sep}`) || rel === '..' || isAbsolute(rel) || !file.endsWith(`-${binding.threadId}.jsonl`)) throw new Error('聊天记录路径与绑定不匹配。');
    return file;
  }
  async function find(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith(`-${binding.threadId}.jsonl`)) return join(dir, entry.name);
      if (entry.isDirectory()) { const found = await find(join(dir, entry.name)); if (found) return found; }
    }
  }
  const file = await find(actualRoot);
  if (!file) throw new Error('未找到这个聊天的本地记录。请在当前聊天继续发一条消息后重试。');
  return file;
}

// UTF-8 byte offsets, bounded reads and incomplete-line buffering support live JSONL appends.
export class RolloutTail {
  constructor(file) { this.file = file; this.reset(); }
  reset() { this.offset = 0; this.partial = ''; this.decoder = new StringDecoder('utf8'); }
  async read() {
    const handle = await open(this.file, 'r');
    try {
      const { size } = await handle.stat(); const reset = size < this.offset;
      if (reset) this.reset();
      const rows = [];
      while (this.offset < size) {
        const buffer = Buffer.alloc(Math.min(64 * 1024, size - this.offset));
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, this.offset);
        if (!bytesRead) break; this.offset += bytesRead;
        const lines = (this.partial + this.decoder.write(buffer.subarray(0, bytesRead))).split('\n');
        this.partial = lines.pop();
        for (const line of lines) {
          if (!line.trim()) continue;
          try { rows.push(JSON.parse(line)); } catch { /* a malformed complete record cannot affect state */ }
        }
        if (this.partial.length > 16 * 1024 * 1024) throw new Error('聊天记录单条数据过大，已停止读取。');
      }
      return { rows, reset };
    } finally { await handle.close(); }
  }
}

export function newChatTask(binding) {
  return { id: `chat:${binding.threadId}`, externalThreadId: binding.threadId, chatTitle: binding.title || 'Codex', chatPrefix: binding.displayPrefix || '当前聊天', title: `${binding.displayPrefix || '当前聊天'} · ${binding.title || 'Codex'}`,
    cwd: binding.cwd, mode: 'chat', status: 'idle', turnId: null, plan: [], items: [], requests: [],
    explanation: '', completion: null, error: null, createdAt: Date.now(), updatedAt: Date.now() };
}
function addItem(task, item) {
  const existing = task.items.findIndex(i => i.id === item.id);
  if (existing < 0) task.items.push(item); else task.items[existing] = item;
  task.items = task.items.slice(-160);
}
function applyPlan(task, plan, explanation) {
  if (!Array.isArray(plan) || !plan.length || plan.length > 20 || plan.some(s => !s || typeof (s.step || s.goal) !== 'string' || !nativeStatus(s.status))) return false;
  task.plan = plan.map((s, i) => ({ id: `${task.turnId}-${i}`, goal: text(s.goal || s.step), status: nativeStatus(s.status) }));
  task.explanation = text(explanation || '当前聊天发布的公开目标与执行进度。'); return true;
}
function endTurn(task, status, baseline, at) {
  task.completionCandidate = !baseline && status === 'completed' ? { id: task.turnId, at } : null;
  task.turnEndedSuccessfully = status === 'completed';
  task.status = status;
  if (status === 'completed' && task.plan.some(s => s.status !== 'completed')) task.status = 'needsFollowup';
  task.completion = !baseline && task.status === 'completed' ? { id: task.turnId, at } : null;
}

export function applyRollout(task, row, { baseline = false } = {}) {
  const p = row.payload || {}, at = Date.parse(row.timestamp) || Date.now();
  if (row.type === 'session_meta') {
    if (p.id !== task.externalThreadId) throw new Error('聊天记录身份不匹配，已停止同步。');
    return false;
  }
  if (row.type === 'event_msg' && p.type === 'task_started') {
    const turnId = p.turn_id || p.turn_attribution?.turn_id;
    if (!turnId) return false;
    if (turnId !== task.turnId) {
      task.turnId = turnId; task.status = 'running'; task.startedAt = at;
      task.plan = []; task.items = []; task.completion = null; task.error = null; task.explanation = '';
      task.completionCandidate = null; task.turnEndedSuccessfully = false;
      task.title = `${task.chatPrefix || '当前聊天'} · ${task.chatTitle || 'Codex'}`;
    }
    return true;
  }
  if (!task.turnId) return false;
  if (p.turn_id && p.turn_id !== task.turnId) return false;
  if (row.type === 'event_msg' && ['task_complete', 'turn_aborted', 'task_failed'].includes(p.type)) {
    endTurn(task, p.type === 'turn_aborted' ? 'interrupted' : p.type === 'task_failed' ? 'failed' : 'completed', baseline, at);
    return true;
  }
  if (row.type === 'event_msg' && p.type === 'item_completed') {
    const item = p.item || {}, id = item.id;
    if (item.type === 'AgentMessage') {
      if (!['commentary', 'final_answer', 'partial_answer', 'final'].includes(item.phase)) return false;
      addItem(task, { id, type: 'agentMessage', text: contentText(item.content), phase: item.phase }); return true;
    }
    if (item.type === 'UserMessage') {
      addItem(task, { id, type: 'userMessage', text: contentText(item.content) }); return true;
    }
    if (item.type === 'CommandExecution') {
      addItem(task, { id, type: 'dynamicToolCall', tool: '执行本地命令', status: item.status === 'Failed' || item.status === 'failed' ? 'failed' : 'completed' }); return true;
    }
    if (item.type === 'FileChange') {
      addItem(task, { id, type: 'fileChange', paths: (Array.isArray(item.changes) ? item.changes : Object.values(item.changes || {})).map(c => c.path).filter(Boolean), status: 'completed' }); return true;
    }
    if (item.type === 'McpToolCall') {
      addItem(task, { id, type: 'mcpToolCall', tool: text(item.tool), status: 'completed' }); return true;
    }
    return false; // In particular, Reasoning / raw_content / summary_text are never exposed.
  }
  if (row.type === 'response_item' && p.type === 'message') {
    if (p.role === 'assistant' && ['commentary', 'final_answer', 'partial_answer', 'final'].includes(p.phase)) {
      addItem(task, { id: p.id, type: 'agentMessage', text: contentText(p.content), phase: p.phase }); return true;
    }
    // User messages are taken from item_completed, avoiding injected environment/developer payloads.
    return false;
  }
  if (row.type === 'response_item' && p.type === 'function_call' && p.name === 'update_plan') {
    try { const args = JSON.parse(p.arguments); return applyPlan(task, args.plan, args.explanation); } catch { return false; }
  }
  return false;
}

export function applyProgress(task, report) {
  if (report?.threadId !== task.externalThreadId || report.turnId !== task.turnId) return false;
  if (!applyPlan(task, report.plan, report.summary)) return false;
  if (typeof report.title === 'string' && report.title.trim()) task.title = `${task.chatPrefix || '当前聊天'} · ${report.title.trim().slice(0, 80)}`;
  if (task.turnEndedSuccessfully) {
    task.status = task.plan.some(s => s.status !== 'completed') ? 'needsFollowup' : 'completed';
    task.completion = task.status === 'completed' ? task.completionCandidate : null;
  }
  return true;
}

export class ChatSync {
  constructor({ store, dataDir, root = sessionsRoot(), binding }) {
    this.store = store; this.dataDir = dataDir; this.root = root;
    this.explicitBinding = binding;
    this.enabled = false; this.generation = 0; this.state = { enabled: false, status: 'disabled', title: '', threadId: null, message: '未开启，不读取当前聊天进度。' };
  }
  async loadBinding() {
    if (this.explicitBinding) return this.explicitBinding;
    try {
      const binding = JSON.parse(await readFile(join(this.dataDir, 'current-chat.json'), 'utf8'));
      if (!isThreadId(binding.threadId)) throw new Error('绑定无效');
      return binding;
    } catch { throw new Error('尚未绑定当前聊天。请在 Codex 终端运行 npm run bind:chat，再开启同步。'); }
  }
  async initialize() {
    try { this.binding = await this.loadBinding(); this.state.title = this.binding.title; this.state.threadId = this.binding.threadId; } catch { /* optional until enabled */ }
  }
  notify() { this.store.emit('connection'); }
  async setEnabled(enabled) {
    if (typeof enabled !== 'boolean') throw new Error('同步开关需要 true 或 false。');
    if (!enabled) {
      this.enabled = false; ++this.generation; this.reader = null; this.task = null;
      if (this.binding) this.store.tasks.delete(`chat:${this.binding.threadId}`);
      this.state = { ...this.state, enabled: false, status: 'disabled', message: '同步已关闭，不再读取或接收新进度。' };
      this.notify(); return this.state;
    }
    if (this.enabled) return this.state;
    const generation = ++this.generation;
    this.state = { ...this.state, enabled: false, status: 'loading', message: '正在查找这个聊天的本地记录…' }; this.notify();
    try {
      const binding = await this.loadBinding();
      const file = await resolveSession(binding, this.root);
      if (generation !== this.generation) return this.state;
      this.binding = binding; this.reader = new RolloutTail(file); this.task = newChatTask(binding); this.progressStamp = null;
      this.enabled = true;
      this.state = { enabled: true, status: 'loading', threadId: binding.threadId, title: binding.title, message: '正在读取本轮公开进度…' }; this.notify();
      await this.poll(true, generation); return this.state;
    } catch (error) {
      if (generation !== this.generation) return this.state;
      this.enabled = false; this.reader = null; this.task = null;
      this.state = { ...this.state, enabled: false, status: 'error', message: error.message }; this.notify(); throw error;
    }
  }
  async poll(baseline = false, generation = this.generation) {
    if (!this.enabled || (this.polling && !baseline)) return;
    this.polling = true; this.pollingGeneration = generation;
    try {
      const reader = this.reader, original = this.task;
      const task = structuredClone(original);
      const { rows, reset } = await reader.read();
      if (generation !== this.generation || !this.enabled) return;
      if (reset) Object.assign(task, newChatTask(this.binding));
      let dirty = original.error != null;
      for (const row of rows) dirty = applyRollout(task, row, { baseline: baseline || reset }) || dirty;
      try {
        let contents;
        try { contents = await readFile(join(this.dataDir, 'chat-progress', `${task.externalThreadId}.json`), 'utf8'); }
        catch (error) { if (error.code !== 'ENOENT') throw error; contents = await readFile(join(this.dataDir, 'chat-progress.json'), 'utf8'); }
        const report = JSON.parse(contents);
        const stamp = `${report?.turnId}:${report?.updatedAt}`;
        if (stamp !== this.progressStamp || rows.length || baseline) { dirty = applyProgress(task, report) || dirty; this.progressStamp = stamp; }
      } catch (error) { if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error; }
      if (generation !== this.generation || !this.enabled) return;
      if (baseline || reset) task.completion = null;
      task.error = null;
      this.task = task;
      this.state = { ...this.state, status: 'syncing', lastSyncAt: Date.now(), message: '已开启 · 只读同步这个聊天的公开进度' };
      if (dirty || baseline || reset) {
        task.syncAt = Date.now(); this.store.tasks.set(task.id, task); this.store.changed(task);
      }
      if (baseline) this.notify();
    } catch (error) {
      if (generation !== this.generation) return;
      if (baseline) throw error;
      this.state = { ...this.state, status: 'error', message: `同步暂时中断：${error.message}` };
      if (this.task) { this.task.error = this.state.message; this.store.changed(this.task); }
      this.notify();
    } finally { if (this.pollingGeneration === generation) this.polling = false; }
  }
  close() { this.enabled = false; ++this.generation; this.reader = null; }
}
