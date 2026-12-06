import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { TaskStore } from './task-store.mjs';

const instructions = `你正在通过 Codex 伴伴执行用户任务。对长程任务，在开始时使用 update_plan 工具创建 3–7 个简洁的步骤，每一步写清要达成的可验证目标；执行时及时更新步骤状态，并随实际工作调整计划。仅报告公开的步骤目标、执行摘要、产物和阻塞，不输出内部思维链。简短问题无需强行拆解。使用中文向用户汇报。`;

export class Companion {
  constructor(rpc, { cwd, store = new TaskStore() } = {}) {
    this.rpc = rpc; this.cwd = cwd; this.store = store; this.loaded = new Set(); this.locks = new Set(); this.demoTimers = new Map();
    this.connection = { status: 'disconnected', message: '点击连接，使用本机 Codex 登录状态' };
    rpc.on('notification', msg => store.event(msg));
    rpc.on('request', msg => this.handleRequest(msg));
    rpc.on('connected', () => { this.connection = { status: 'connected', message: 'Codex App Server 已连接' }; this.update(); });
    rpc.on('disconnected', error => {
      this.connection = { status: 'disconnected', message: error.message }; this.loaded.clear();
      for (const task of store.tasks.values()) if (task.mode === 'live' && ['running', 'waiting', 'starting'].includes(task.status)) {
        task.status = 'unknown'; task.error = '连接中断，执行结果未知；请重新连接并检查历史。'; task.requests = []; store.changed(task);
      }
      this.update();
    });
  }
  update() { this.store.emit('connection', this.connection); }
  snapshot() { return { connection: this.connection, tasks: [...this.store.tasks.values()], cwd: this.cwd }; }
  async connect() {
    this.connection = { status: 'connecting', message: '正在连接本机 Codex…' }; this.update();
    try {
      await this.rpc.connect();
      const { account, requiresOpenaiAuth } = await this.rpc.request('account/read', { refreshToken: false });
      if (!account && requiresOpenaiAuth) throw new Error('Codex 尚未登录。请在终端运行 codex login 后重试。');
      this.connection = { status: 'connected', message: 'Codex 已连接 · 使用本机配置', accountType: account?.type || 'configured' };
      this.update(); return this.connection;
    } catch (error) { this.connection = { status: 'error', message: error.message }; this.update(); throw error; }
  }
  async connected() { if (this.connection.status !== 'connected') await this.connect(); }
  async models() {
    await this.connected();
    const result = await this.rpc.request('model/list', { limit: 100 });
    return result.data.map(m => ({ id: m.model, name: m.displayName, isDefault: m.isDefault, inputModalities: m.inputModalities }));
  }
  async create({ cwd = this.cwd, title = '新任务', model } = {}) {
    await this.connected(); cwd = resolve(cwd);
    if (!(await stat(cwd)).isDirectory()) throw new Error('工作目录不是文件夹。');
    const models = await this.models();
    const selected = model ? models.find(m => m.id === model) : models.find(m => m.isDefault) || models[0];
    if (!selected) throw new Error('没有找到可用模型，请检查 Codex 登录与模型配置。');
    const result = await this.rpc.request('thread/start', { cwd, model: selected.id, developerInstructions: instructions,
      sandbox: 'workspace-write', approvalPolicy: 'on-request' });
    this.loaded.add(result.thread.id);
    return this.store.create({ id: result.thread.id, title: title.slice(0, 80), cwd, model: result.model, inputModalities: selected.inputModalities });
  }
  async send(id, { text, audioPath }) {
    const task = this.store.get(id);
    if (task.mode !== 'live') throw new Error(task.mode === 'demo' ? '演示任务不能接收真实指令，请创建真实任务。' : task.mode === 'chat' ? '当前聊天为只读同步，请在 Codex 原聊天中发送指令。' : '历史任务为只读观察。请新建任务后发送指令。');
    if (!text?.trim() && !audioPath) throw new Error('请输入指令或添加音频。');
    if (audioPath && task.inputModalities && !task.inputModalities.includes('audio')) throw new Error('当前 Codex 模型不支持原生音频。请用 Chrome / Edge 的麦克风语音转文字，再确认发送。');
    if (this.locks.has(id)) throw new Error('上一条指令正在发送，请稍后。');
    this.locks.add(id);
    try {
      await this.connected();
      if (!this.loaded.has(id)) {
        await this.rpc.request('thread/resume', { threadId: id, developerInstructions: instructions, sandbox: 'workspace-write', approvalPolicy: 'on-request' });
        this.loaded.add(id);
      }
      const input = [];
      if (text?.trim()) input.push({ type: 'text', text: text.trim(), text_elements: [] });
      if (audioPath) input.push({ type: 'localAudio', path: audioPath });
      let result;
      if (['running', 'waiting'].includes(task.status)) {
        result = await this.rpc.request('turn/steer', { threadId: id, expectedTurnId: task.turnId, input });
      } else {
        const old = task.status; task.status = 'starting'; this.store.changed(task);
        try {
          result = await this.rpc.request('turn/start', { threadId: id, input });
          // turn/started usually arrives before the response; never overwrite a later terminal state.
          if (task.status === 'starting') this.store.event({ method: 'turn/started', params: { threadId: id, turn: result.turn } });
        } catch (error) { if (task.status === 'starting') task.status = old; throw error; }
      }
      if (task.title === '新任务') task.title = text?.trim().slice(0, 60) || '语音任务';
      this.store.changed(task); return result;
    } catch (error) { task.error = error.message; this.store.changed(task); throw error; }
    finally { this.locks.delete(id); }
  }
  async interrupt(id) {
    const task = this.store.get(id);
    if (task.mode === 'demo') {
      this.clearDemo(id); task.status = 'interrupted'; this.store.changed(task); return;
    }
    if (task.mode !== 'live' || !['running', 'waiting'].includes(task.status)) throw new Error('该任务当前无法中断。');
    await this.rpc.request('turn/interrupt', { threadId: id, turnId: task.turnId });
  }
  async sendDesktop(id, text) {
    await this.connected();
    if (this.locks.has(id)) throw new Error('这个聊天正在发送上一条指令，请稍后。');
    const previous = this.store.tasks.get(id);
    if (previous?.requests?.length || previous?.status === 'waiting') throw new Error('这个聊天正在等待确认，请先处理权限或问题。');
    // Resume the exact thread identified in the desktop window. Do not select a latest thread.
    const { thread } = await this.rpc.request('thread/resume', { threadId: id });
    if (!thread || thread.id !== id) throw new Error('聊天身份确认失败，未发送。');
    const last = thread.turns?.at(-1);
    let task = this.store.tasks.get(id);
    if (task?.requests?.length) throw new Error('这个聊天正在等待确认，请先处理权限或问题。');
    if (!task || task.mode !== 'live') task = this.store.importThread(thread, previous);
    task.mode = 'live';
    task.status = ({ inProgress: 'running', completed: 'completed', interrupted: 'interrupted', failed: 'failed' })[last?.status] || 'idle';
    task.turnId = last?.id || task.turnId;
    this.loaded.add(id);
    this.store.changed(task);
    return this.send(id, { text });
  }
  handleRequest(msg) {
    const task = this.store.tasks.get(msg.params?.threadId);
    const supported = ['item/commandExecution/requestApproval', 'item/fileChange/requestApproval', 'item/tool/requestUserInput'];
    if (!task || !supported.includes(msg.method)) {
      this.rpc.rejectRequest(msg.id, '此助手暂不支持该交互，请在 Codex 原客户端处理。'); return;
    }
    task.requests.push({ id: msg.id, method: msg.method, params: msg.params });
    task.status = 'waiting'; this.store.changed(task);
  }
  answer(id, requestId, { decision, answers }) {
    const task = this.store.get(id); const request = task.requests.find(r => r.id === requestId);
    if (!request) throw new Error('该请求已失效，请刷新任务状态。');
    if (request.method === 'item/tool/requestUserInput') {
      const result = {};
      for (const q of request.params.questions) {
        if (!Array.isArray(answers?.[q.id]?.answers) || !answers[q.id].answers.some(a => typeof a === 'string' && a.trim())) throw new Error('请回答所有问题。');
        result[q.id] = { answers: answers[q.id].answers.map(String) };
      }
      this.rpc.respond(requestId, { answers: result });
    } else {
      if (!['accept', 'decline', 'cancel'].includes(decision)) throw new Error('无效的审批决定。');
      this.rpc.respond(requestId, { decision });
    }
    task.requests = task.requests.filter(r => r.id !== requestId);
    if (!task.requests.length) task.status = 'running'; this.store.changed(task);
  }
  async history() {
    await this.connected();
    const result = await this.rpc.request('thread/list', { limit: 30, sortKey: 'updated_at', modelProviders: [], useStateDbOnly: true });
    return result.data.map(t => ({ id: t.id, title: t.name || t.preview?.slice(0, 70) || '未命名任务', cwd: t.cwd, updatedAt: t.updatedAt * 1000 }));
  }
  async watch(id) {
    const existing = this.store.tasks.get(id); if (existing?.mode === 'live') return existing;
    await this.connected();
    const { thread } = await this.rpc.request('thread/read', { threadId: id, includeTurns: true });
    return this.store.importThread(thread, existing);
  }
  async poll() {
    if (this.polling || this.connection.status !== 'connected') return;
    this.polling = true;
    try { for (const task of this.store.tasks.values()) if (task.mode === 'watch') {
      try { await this.watch(task.id); } catch (error) { task.error = `历史同步失败：${error.message}`; this.store.changed(task); }
    } } finally { this.polling = false; }
  }
  demo() {
    const id = `demo-${randomUUID()}`;
    const task = this.store.create({ id, title: '为桌宠搭建 Codex 连接能力', cwd: '演示工作区 · 不执行真实命令', mode: 'demo' });
    const turnId = randomUUID();
    this.store.event({ method: 'turn/started', params: { threadId: id, turn: { id: turnId } } });
    const goals = ['确认 Codex 接口与事件格式', '建立连接，接收任务状态更新', '将长程任务展示为目标步骤', '接入文字与语音指令', '验证完成提醒并交付结果'];
    const timers = []; this.demoTimers.set(id, timers);
    const event = (method, rest) => this.store.event({ method, params: { threadId: id, turnId, ...rest } });
    const plan = index => event('turn/plan/updated', { plan: goals.map((step, i) => ({ step, status: i < index ? 'completed' : i === index ? 'inProgress' : 'pending' })), explanation: '演示数据：按可验证的目标逐步推进。真实任务由 Codex 事件更新。' });
    plan(0);
    goals.forEach((goal, i) => timers.push(setTimeout(() => {
      plan(i); event('item/completed', { item: { type: 'agentMessage', id: `demo-item-${i}`, phase: 'commentary', text: `正在${goal}。这条动态来自演示，不会调用 Codex。` } });
    }, i * 3500)));
    timers.push(setTimeout(() => {
      plan(goals.length); event('item/completed', { item: { type: 'agentMessage', id: 'demo-final', phase: 'final_answer', text: '演示已完成。你已经体验了任务步骤、实时动态和完成提醒。点击「新建任务」即可连接本机 Codex，开始真实工作。' } });
      event('turn/completed', { turn: { id: turnId, status: 'completed' } }); this.demoTimers.delete(id);
    }, goals.length * 3500));
    return task;
  }
  clearDemo(id) { for (const timer of this.demoTimers.get(id) || []) clearTimeout(timer); this.demoTimers.delete(id); }
  close() { for (const id of this.demoTimers.keys()) this.clearDemo(id); this.rpc.close(); }
}
