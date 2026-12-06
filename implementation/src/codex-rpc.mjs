import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { delimiter, join, dirname } from 'node:path';
import { createInterface } from 'node:readline';
import { EventEmitter } from 'node:events';

// Invoke a real executable or the npm JS entry directly. Never interpolate shell commands.
export function resolveCodex(env = process.env) {
  if (env.CODEX_BIN) {
    if (/\.[cm]?js$/i.test(env.CODEX_BIN)) return { command: process.execPath, args: [env.CODEX_BIN] };
    if (/\.(cmd|ps1|bat)$/i.test(env.CODEX_BIN)) throw new Error('CODEX_BIN 请指向 codex.exe 或 bin/codex.js。');
    return { command: env.CODEX_BIN, args: [] };
  }
  for (const dir of (env.PATH || env.Path || '').split(delimiter)) {
    const executable = join(dir, process.platform === 'win32' ? 'codex.exe' : 'codex');
    if (existsSync(executable)) return { command: executable, args: [] };
    const entry = join(dir, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
    if (existsSync(entry)) return { command: process.execPath, args: [entry] };
    const unixEntry = join(dirname(dir), 'lib', 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
    if (existsSync(unixEntry)) return { command: process.execPath, args: [unixEntry] };
  }
  throw new Error('未找到 Codex CLI。请安装 @openai/codex 并运行 codex login，或设置 CODEX_BIN。');
}

export class CodexRPC extends EventEmitter {
  constructor({ cwd = process.cwd(), timeout = 30000 } = {}) {
    super(); this.cwd = cwd; this.timeout = timeout; this.nextId = 1; this.pending = new Map();
  }
  async connect() {
    if (this.ready) return;
    if (this.connecting) return this.connecting;
    this.connecting = this.start().finally(() => { this.connecting = null; });
    return this.connecting;
  }
  async start() {
    this.startupError = '';
    const { command, args } = resolveCodex();
    this.child = spawn(command, [...args, 'app-server', '--listen', 'stdio://'], {
      cwd: this.cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child.stdin.on('error', () => {});
    this.child.on('error', error => this.disconnected(error));
    this.child.on('exit', (code, signal) => this.disconnected(new Error(this.startupError || `Codex 连接已关闭 (${signal || code})`)));
    this.child.stderr.on('data', chunk => {
      const text = chunk.toString();
      if (!this.ready) {
        const startupError = text.split('\n').find(line => line.startsWith('Error: failed to initialize'));
        if (startupError) this.startupError = startupError.slice(0, 500);
      }
      this.emit('diagnostic', text.slice(-2000));
    });
    this.lines = createInterface({ input: this.child.stdout });
    this.lines.on('line', line => {
      let msg; try { msg = JSON.parse(line); } catch { return; }
      if (msg.method) this.emit(msg.id === undefined ? 'notification' : 'request', msg);
      else if (this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id); this.pending.delete(msg.id); clearTimeout(p.timer);
        if (msg.error) p.reject(Object.assign(new Error(msg.error.message), { code: msg.error.code }));
        else p.resolve(msg.result);
      }
    });
    try {
      const info = await this.request('initialize', {
        clientInfo: { name: 'codex_companion', title: 'Codex 伴伴', version: '0.1.0' },
        capabilities: { experimentalApi: true, optOutNotificationMethods: [
          'item/reasoning/textDelta', 'item/reasoning/summaryTextDelta',
          'item/reasoning/summaryPartAdded', 'rawResponseItem/completed', 'rawResponse/completed',
        ] },
      });
      this.send({ method: 'initialized', params: {} });
      this.ready = true; this.emit('connected', info); return info;
    } catch (error) { this.close(); throw error; }
  }
  send(message) {
    if (!this.child || this.child.killed || !this.child.stdin.writable) throw new Error('Codex 尚未连接。');
    this.child.stdin.write(JSON.stringify(message) + '\n');
  }
  request(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`${method} 请求超时，请重连后检查任务状态。`)); }, this.timeout);
      this.pending.set(id, { resolve, reject, timer });
      try { this.send({ id, method, params }); }
      catch (error) { clearTimeout(timer); this.pending.delete(id); reject(error); }
    });
  }
  respond(id, result) { this.send({ id, result }); }
  rejectRequest(id, message) { this.send({ id, error: { code: -32601, message } }); }
  disconnected(error) {
    const wasOpen = this.ready || this.pending.size;
    this.ready = false;
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(error); }
    this.pending.clear();
    if (wasOpen) this.emit('disconnected', error);
  }
  close() { this.ready = false; this.child?.stdin.end(); this.child?.kill(); this.lines?.close(); }
}
