import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { Decoder, packet } from './wire.mjs';

export class Bridge extends EventEmitter {
  constructor({ claudeProbe = false } = {}) {
    super();
    this.requests = new Map();
    this.id = 0;
    this.decoder = new Decoder();
    this.child = spawn('powershell.exe', ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass',
      '-File', fileURLToPath(new URL('./windows.ps1', import.meta.url)), ...(claudeProbe ? ['-ClaudeProbe'] : [])], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    });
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
      if (response.error) request.reject(new Error(response.error));
      else request.resolve(response.data);
    });
  }
  call(command, args = {}) {
    if (this.closed) return Promise.reject(this.closed);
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
  close() { this.child.stdin.end(); }
}
