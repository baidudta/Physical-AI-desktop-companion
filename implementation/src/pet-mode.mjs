import { spawn, execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join, dirname, resolve, sep } from 'node:path';

// Web adapter: invoke existing programs without changing device logic.
export class PetMode {
  constructor(root, { launch = spawn, readState, stopCompanion, startTimeout = 20000, stopTimeout = 15000 } = {}) {
    this.programs = {
      companion: join(root, 'agent_new/ESP0.1.1/ESP0.1.1/esp-display-agent/host/main.mjs'),
      walking: join(root, 'esp-display-agent/host/continuous-walk.mjs'),
    };
    this.controlFolder = resolve(root, 'esp-display-agent/.data/continuous-walk');
    this.readState = readState ?? (async () => JSON.parse(await readFile(join(this.controlFolder, 'state.json'), 'utf8')));
    this.stopCompanion = stopCompanion ?? (child => new Promise((done, fail) => {
      if (process.platform !== 'win32') { child.kill('SIGTERM'); done(); return; }
      execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, error => error && this.child === child ? fail(error) : done());
    }));
    this.launch = launch; this.startTimeout = startTimeout; this.stopTimeout = stopTimeout;
    this.state = { mode: null, status: 'stopped', error: null };
  }
  snapshot() { return { ...this.state }; }
  async switchTo(mode) {
    if (this.closing) throw new Error('服务正在关闭。');
    if (!Object.hasOwn(this.programs, mode) && mode !== 'stopped') throw new Error('未知桌宠模式。');
    if (this.busy) {
      if (mode !== 'stopped') throw new Error('正在切换模式，请稍候。');
      this.cancelRequested = true;
      await this.operationFinished;
      if (this.child) return this.switchTo('stopped');
      return this.snapshot();
    }
    if (this.state.mode === mode && this.state.status === 'running') return this.snapshot();
    this.busy = true;
    this.cancelRequested = false;
    let finishOperation;
    this.operationFinished = new Promise(done => { finishOperation = done; });
    try {
      await this.stop();
      if (this.closing || this.cancelRequested) return this.snapshot();
      if (mode === 'stopped') return this.snapshot();
      this.state = { mode, status: 'starting', error: null };
      const child = this.launch(process.execPath, [this.programs[mode]], {
        cwd: dirname(this.programs[mode]), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      });
      this.child = child;
      let output = '', ready = false, launchError;
      child.stderr?.on('data', data => { output = (output + data).slice(-2000); });
      child.stdout?.on('data', data => { this.lastOutput = (this.lastOutput + data).slice(-2000); if (this.lastOutput.includes('已收到开发板握手')) ready = true; });
      this.lastOutput = '';
      child.on('error', error => { launchError = error; });
      this.closed = new Promise(done => child.once('close', code => {
        if (this.child === child) {
          this.child = null;
          const stopped = code === 0 || this.stoppingCompanion === child;
          this.state = { mode: null, status: stopped ? 'stopped' : 'error',
            error: stopped ? null : output.trim() || launchError?.message || '设备程序异常退出。' };
        }
        done();
      }));
      const deadline = Date.now() + this.startTimeout;
      while (Date.now() < deadline) {
        if (this.cancelRequested || this.closing) throw new Error('已取消启动。');
        if (launchError) throw launchError;
        if (this.child !== child) throw new Error(this.state.error || '设备程序在连接就绪前退出。');
        if (mode === 'walking') {
          try { const s = await this.readState(); ready = s.pid === child.pid && s.status === 'walking'; } catch { /* Retry partial state writes. */ }
        }
        if (ready && this.child === child) { this.state = { mode, status: 'running', error: null }; return this.snapshot(); }
        await new Promise(done => setTimeout(done, 100));
      }
      throw new Error('设备启动超时，请检查 USB、端口或是否有其他程序占用串口。');
    } catch (error) {
      let cleanupError;
      try { await this.stop(); } catch (failure) { cleanupError = failure; }
      if ((this.cancelRequested || this.closing) && !cleanupError && !this.child) return this.snapshot();
      if (cleanupError) error = new Error(`${error.message} ${cleanupError.message}`);
      this.state = { mode: this.child ? this.state.mode : null, status: 'error', error: error.message };
      throw error;
    } finally { this.busy = false; finishOperation(); }
  }
  async stop() {
    const child = this.child;
    if (!child) { this.state = { mode: null, status: 'stopped', error: null }; return; }
    this.state.status = 'stopping';
    if (this.state.mode === 'walking') {
      let state;
      const readDeadline = Date.now() + Math.min(this.stopTimeout, 2000);
      while (this.child === child && Date.now() < readDeadline) {
        try {
          const next = await this.readState();
          if (next.pid === child.pid) { state = next; break; }
        } catch (error) {
          if (!(error instanceof SyntaxError) && !['ENOENT', 'EBUSY'].includes(error.code)) throw error;
        }
        await new Promise(done => setTimeout(done, 25));
      }
      if (this.child !== child) return;
      if (!state) throw new Error('暂时无法确认走路程序状态，请稍后重试停止；未操作其他进程。');
      const target = resolve(state.stopFile);
      if (!target.startsWith(this.controlFolder + sep)) throw new Error('停车文件路径无效。');
      await writeFile(target, 'web requested stop');
    } else {
      this.stoppingCompanion = child;
      await this.stopCompanion(child);
    }
    let timer;
    try {
      await Promise.race([this.closed, new Promise((_, fail) => {
        timer = setTimeout(() => fail(new Error('设备程序尚未退出，未启动另一模式。请检查设备或关闭原程序后重试。')), this.stopTimeout);
      })]);
      if (this.state.status === 'error') throw new Error(this.state.error);
    } finally { clearTimeout(timer); this.stoppingCompanion = null; }
  }
  async close() {
    this.closing = true;
    this.cancelRequested = true;
    if (this.busy) await this.operationFinished;
    await this.stop();
  }
}
