import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { Decoder, packet } from './wire.mjs';

export class Bridge extends EventEmitter {
  constructor() {
    super();
    this.requests = new Map();
    this.id = 0;
    this.decoder = new Decoder();
    this.child = spawn('powershell.exe', ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass',
      '-File', fileURLToPath(new URL('./windows.ps1', import.meta.url))], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.exited = new Promise(resolve => this.child.once('close', () => resolve()));
    this.child.stdin.on('error', () => {});
    this.child.stderr.on('data', data => process.stderr.write(data));
    const closed = error => {
      this.closed = error;
      for (const request of this.requests.values()) request.reject(error);
      this.requests.clear();
      this.emit('closed', error);
    };
    this.child.once('error', closed);
    this.child.once('exit', () => closed(new Error('Windows bridge 已退出')));
    createInterface({ input: this.child.stdout }).on('line', line => {
      let response;
      try { response = JSON.parse(line); } catch { return; }
      if (response.wire) {
        for (const message of this.decoder.push(Buffer.from(response.wire, 'base64'))) this.emit('wire', message);
      }
      if (response.disconnected) this.emit('disconnected', response.disconnected);
      const request = this.requests.get(response.id);
      if (!request) return;
      this.requests.delete(response.id);
      if (response.error) {
        const error = new Error(response.error);
        if (response.code) error.code = response.code;
        request.reject(error);
      } else request.resolve(response.data);
    });
  }
  call(command, args = {}) {
    if (this.closed) return Promise.reject(this.closed);
    if (this.shutdown) return Promise.reject(new Error('Windows bridge 正在关闭'));
    return new Promise((resolve, reject) => {
      const id = ++this.id;
      const timer = setTimeout(() => {
        this.requests.delete(id);
        this.child.kill();
        reject(new Error('Windows bridge 响应超时'));
      }, 12000);
      this.requests.set(id, {
        resolve: value => { clearTimeout(timer); resolve(value); },
        reject: error => { clearTimeout(timer); reject(error); },
      });
      this.child.stdin.write(JSON.stringify({ id, command, ...args }) + '\n');
    });
  }
  wire(type, payload) {
    return this.call('wire', { bytes: packet(type, payload).toString('base64') });
  }
  close() {
    if (!this.shutdown) {
      this.child.stdin.end();
      const timeout = setTimeout(() => this.child.kill(), 2000);
      this.shutdown = this.exited.finally(() => clearTimeout(timeout));
    }
    return this.shutdown;
  }
}
