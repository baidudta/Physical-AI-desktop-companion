import { EventEmitter } from 'node:events';

const MAX_ITEMS = 160;
const limit = (s, n = 16000) => typeof s === 'string' ? s.slice(-n) : '';
export function publicItem(item) {
  // Deliberately whitelist public work artifacts; raw reasoning never enters UI or persistence.
  switch (item.type) {
    case 'agentMessage': case 'plan': return { id: item.id, type: item.type, text: limit(item.text), phase: item.phase };
    case 'userMessage': return { id: item.id, type: item.type, text: item.content.map(i => i.type === 'text' ? i.text : ['audio', 'localAudio'].includes(i.type) ? '[语音指令]' : '[附件]').join('\n') };
    case 'commandExecution': return { id: item.id, type: item.type, command: limit(item.command, 2000), output: limit(item.aggregatedOutput), status: item.status, exitCode: item.exitCode };
    case 'fileChange': return { id: item.id, type: item.type, status: item.status, paths: item.changes?.map(c => c.path) || [] };
    case 'mcpToolCall': case 'dynamicToolCall': return { id: item.id, type: item.type, tool: item.tool, status: item.status };
    case 'webSearch': return { id: item.id, type: item.type, text: item.query || '检索资料' };
    default: return null;
  }
}

export class TaskStore extends EventEmitter {
  constructor() { super(); this.tasks = new Map(); }
  create({ id, title = '新任务', cwd, mode = 'live', ...rest }) {
    const task = { id, title, cwd, mode, status: 'idle', turnId: null, plan: [], explanation: '',
      items: [], requests: [], createdAt: Date.now(), updatedAt: Date.now(), completion: null, error: null, ...rest };
    this.tasks.set(id, task); this.changed(task); return task;
  }
  get(id) { const task = this.tasks.get(id); if (!task) throw new Error('任务不存在。'); return task; }
  changed(task) { task.updatedAt = Date.now(); this.emit('change', task); }
  upsertItem(task, item) {
    const clean = publicItem(item); if (!clean) return;
    const index = task.items.findIndex(i => i.id === clean.id);
    if (index < 0) task.items.push(clean); else task.items[index] = clean;
    task.items = task.items.slice(-MAX_ITEMS);
  }
  event({ method, params: p }) {
    const task = this.tasks.get(p.threadId); if (!task || task.mode === 'watch') return;
    if (method === 'turn/started') {
      task.turnId = p.turn.id; task.status = 'running'; task.startedAt = Date.now();
      task.plan = []; task.explanation = ''; task.error = null; task.completion = null; task.requests = [];
    } else if (method === 'turn/plan/updated') {
      if (p.turnId !== task.turnId) return;
      task.plan = p.plan.map((s, i) => ({ id: `${p.turnId}-${i}`, goal: s.step, status: s.status }));
      task.explanation = p.explanation || '';
    } else if (method === 'turn/completed') {
      if (task.turnId && p.turn.id !== task.turnId) return;
      task.status = ({ completed: 'completed', interrupted: 'interrupted', failed: 'failed' })[p.turn.status] || 'idle';
      if (task.status === 'completed' && task.plan.some(step => step.status !== 'completed')) task.status = 'needsFollowup';
      task.error = p.turn.error?.message || null; task.requests = [];
      task.completion = task.status === 'completed' ? { id: p.turn.id, at: Date.now() } : null;
    } else if (method === 'item/started' || method === 'item/completed') {
      if (p.turnId && task.turnId && p.turnId !== task.turnId) return;
      if (p.item.type === 'reasoning') return;
      this.upsertItem(task, p.item);
    } else if (method === 'item/agentMessage/delta') {
      if (p.turnId && p.turnId !== task.turnId) return;
      let item = task.items.find(i => i.id === p.itemId);
      if (!item) { item = { id: p.itemId, type: 'agentMessage', text: '' }; task.items.push(item); }
      item.text = limit(item.text + p.delta);
    } else if (method === 'item/commandExecution/outputDelta') {
      const item = task.items.find(i => i.id === p.itemId); if (!item) return;
      item.output = limit((item.output || '') + p.delta);
    } else if (method === 'serverRequest/resolved') {
      task.requests = task.requests.filter(r => r.id !== p.requestId);
      if (!task.requests.length && task.status === 'waiting') task.status = 'running';
    } else if (method === 'error') {
      task.error = p.error?.message || 'Codex 执行异常';
    } else return;
    this.changed(task);
  }
  importThread(thread, previous) {
    const turns = thread.turns || []; const last = turns.at(-1);
    const task = { id: thread.id, title: thread.name || thread.preview?.slice(0, 80) || 'Codex 历史任务',
      cwd: thread.cwd, mode: 'watch', status: last ? ({ inProgress: 'observing', completed: 'completed', failed: 'failed', interrupted: 'interrupted' })[last.status] || 'unknown' : 'unknown',
      turnId: last?.id || null, plan: [], explanation: '', items: [], requests: [],
      createdAt: thread.createdAt * 1000, updatedAt: Date.now(), error: last?.error?.message || null,
      completion: null, syncAt: Date.now(),
    };
    for (const turn of turns.slice(-3)) for (const item of turn.items || []) this.upsertItem(task, item);
    // History does not reliably retain update_plan events. Do not invent a plan from prose.
    if (previous?.turnId === last?.id && previous.completion) task.completion = previous.completion;
    if (previous?.status === 'observing' && task.status === 'completed' && previous.turnId === task.turnId) task.completion = { id: task.turnId, at: Date.now() };
    this.tasks.set(task.id, task); this.changed(task); return task;
  }
}
