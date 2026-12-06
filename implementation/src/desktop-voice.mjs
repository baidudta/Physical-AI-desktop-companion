import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { isThreadId, sessionsRoot } from './chat-sync.mjs';

const key = target => target?.agent && target?.window && target?.chatKey && target?.windowStamp
  ? [target.agent, target.window, target.windowStamp, target.chatKey].join(':') : null;

class NativeVoice {
  constructor(root) {
    this.requests = new Map(); this.id = 0;
    this.child = spawn('powershell.exe', ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-File', join(root, 'src/desktop-voice-native.ps1')], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    this.child.stdin.on('error', () => {});
    this.child.stderr.on('data', data => { this.error = String(data).slice(-2000); });
    const closed = error => {
      this.error = error.message;
      for (const pending of this.requests.values()) pending.reject(error);
      this.requests.clear(); this.closed = true;
    };
    this.child.on('error', closed);
    this.child.on('close', () => closed(new Error(this.error || '助手窗口连接已关闭。')));
    createInterface({ input: this.child.stdout }).on('line', line => {
      let value; try { value = JSON.parse(line); } catch { return; }
      const request = this.requests.get(value.id); if (!request) return;
      this.requests.delete(value.id); value.error ? request.reject(new Error(value.error)) : request.resolve(value.data);
    });
  }
  call(command, args = {}) {
    if (this.closed) return Promise.reject(new Error(this.error));
    return new Promise((resolve, reject) => {
      const id = ++this.id;
      const timer = setTimeout(() => { this.requests.delete(id); reject(new Error('助手窗口读取超时，请重试。')); }, 15000);
      this.requests.set(id, { resolve: value => { clearTimeout(timer); resolve(value); }, reject: error => { clearTimeout(timer); reject(error); } });
      this.child.stdin.write(JSON.stringify({ id, command, ...args }) + '\n');
    });
  }
  close() { this.child.stdin.end(); setTimeout(() => this.child.kill(), 2000).unref(); }
}

export async function desktopThread(title, indexPath = join(dirname(sessionsRoot()), 'session_index.jsonl')) {
  const rows = new Map();
  for (const line of (await readFile(indexPath, 'utf8')).split('\n')) {
    try { const row = JSON.parse(line); if (isThreadId(row.id) && typeof row.thread_name === 'string') rows.set(row.id, row.thread_name.trim()); } catch { /* Partial index line. */ }
  }
  const matches = [...rows].filter(([, name]) => name === title);
  if (matches.length !== 1) throw new Error('无法唯一确定这个聊天，请在电脑上打开目标聊天后重新连接。');
  return matches[0][0];
}

export class DesktopVoice {
  constructor(root, { bridge, getMode, sendThread, resolveThread = desktopThread, now = Date.now } = {}) {
    this.root = root; this.bridge = bridge; this.getMode = getMode; this.sendThread = sendThread; this.resolveThread = resolveThread; this.now = now;
    this.tokens = new Map(); this.results = new Map();
  }
  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.poll(), 1200); this.timer.unref();
    this.poll();
  }
  async poll() {
    if (this.pollWork) return this.pollWork;
    if (this.sending || this.closed) return;
    if (this.getMode()?.mode !== 'companion' || this.getMode()?.status !== 'running') return;
    this.pollWork = (async () => {
      try {
        if (!this.bridge || this.bridge.closed) this.bridge = new NativeVoice(this.root);
        const target = await this.bridge.call('front');
        if (key(target)) { this.lastTarget = target; this.seenAt = this.now(); }
      } catch (error) { this.error = error.message; }
    })();
    try { await this.pollWork; } finally { this.pollWork = null; }
  }
  async capture() {
    await this.poll();
    const mode = this.getMode();
    if (mode.mode !== 'companion' || mode.status !== 'running') return { available: false, message: '请先开启陪伴模式，再连接电脑上的助手聊天。' };
    if (!key(this.lastTarget) || this.now() - this.seenAt > 10 * 60000) return { available: false, message: '请先切到要接收任务的助手聊天，停留两秒，再回到这里点击「刷新连接」。' };
    const target = structuredClone(this.lastTarget);
    const supported = target.codexDesktop || target.canSend;
    if (!supported) return { available: false, label: target.chat, message: '已识别这个聊天，但它暂不支持从网页发送。可以录音后复制文字到原聊天。' };
    let threadId;
    if (target.codexDesktop) {
      try { threadId = await this.resolveThread(target.chat); }
      catch { return { available: false, label: target.chat, message: '这个聊天暂时无法唯一确认。请在电脑上打开目标聊天，确认名称不同于其他聊天，再刷新连接。' }; }
    }
    const token = randomUUID();
    this.tokens.set(token, { target, threadId, at: this.now() });
    for (const [id, value] of this.tokens) if (this.now() - value.at > 10 * 60000) this.tokens.delete(id);
    return { available: true, token, label: target.chat, message: '发送时会重新核对聊天，并切回助手窗口。' };
  }
  async send({ token, text, requestId }) {
    if (typeof requestId !== 'string' || !isThreadId(requestId)) throw new Error('请重新打开语音入口后再发送。');
    if (this.results.has(requestId)) return this.results.get(requestId);
    const job = this.dispatch(token, text);
    this.results.set(requestId, job);
    if (this.results.size > 200) this.results.delete(this.results.keys().next().value);
    return job;
  }
  async dispatch(token, text) {
    if (typeof text !== 'string' || !text.trim() || text.length > 24000) throw new Error('请先录音或填写任务，最多两万四千字。');
    if (this.sending) throw new Error('上一条任务正在发送，请稍候。');
    const selection = this.tokens.get(token);
    if (!selection || this.now() - selection.at > 10 * 60000) throw new Error('聊天连接已过期，请刷新连接并重新核对。');
    this.tokens.delete(token);
    if (this.getMode()?.mode !== 'companion' || this.getMode()?.status !== 'running') throw new Error('陪伴模式已停止或切换，请重新连接后发送。');
    this.sending = true;
    try {
      if (this.pollWork) await this.pollWork;
      if (key(this.lastTarget) !== key(selection.target)) throw new Error('当前连接的聊天已变化，请刷新连接再核对。');
      if (!await this.bridge.call('focus', { target: selection.target })) throw new Error('无法切回助手窗口，请手动打开原聊天后重试。');
      const current = await this.bridge.call('front');
      if (key(current) !== key(selection.target)) throw new Error('聊天已切换，未发送。请重新选择目标聊天。');
      if (current.approval || current.status === 'waiting') throw new Error('助手正在等你确认权限，请先到原聊天处理。');
      if (current.codexDesktop) {
        const threadId = await this.resolveThread(current.chat);
        if (threadId !== selection.threadId) throw new Error('聊天身份已变化，未发送。请刷新连接重新核对。');
        await this.sendThread(threadId, text.trim());
        return { sent: true, label: current.chat, message: '任务已发送到这个聊天。需要确认权限时，请在任务工作台处理。' };
      }
      if (!current.canSend) throw new Error('当前助手还不能接收任务，请回到原聊天检查。');
      const result = await this.bridge.call('submit', { target: current, text: text.trim() });
      if (result !== 'sent') throw new Error(({ occupied: '原聊天输入框已有文字，未发送。请先处理原来的文字。', draft: '文字已填入原聊天，但尚未发送，请在原聊天核对。', changed: '聊天或权限已变化，未发送。请刷新连接。' })[result] || '无法确认发送结果，请查看原聊天，勿重复发送。');
      return { sent: true, label: current.chat, message: '任务已发送到这个聊天。' };
    } finally { this.sending = false; }
  }
  close() { this.closed = true; clearInterval(this.timer); this.bridge?.close(); }
}
