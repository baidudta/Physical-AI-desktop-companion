import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const run = promisify(execFile);
export function progressSentence(task) {
  const plan = task?.plan || [];
  if (!plan.length) return '';
  const done = plan.filter(s => s.status === 'completed').length;
  const active = plan.find(s => s.status === 'inProgress') || plan.find(s => s.status === 'pending');
  if (['failed', 'interrupted'].includes(task.status)) return '当前任务已停止，请在电脑查看处理结果。';
  const goal = String(active?.goal || '').replace(/[\p{Cc}\p{Cf}]/gu, ' ').slice(0, 30);
  return `当前进度：${plan.length}项已完成${done}项。${goal ? `正在${goal}。` : '本轮步骤已完成。'}`;
}

export class ProgressNarrator {
  constructor({ intervalSeconds = 60, speak, clock = Date.now }) {
    this.interval = Math.max(60, Number(intervalSeconds) || 60) * 1000;
    this.speak = speak; this.clock = clock;
  }
  async introduce(text, blocked = false) {
    if (this.introDone || this.busy || blocked || this.clock() < (this.introRetryAt || 0)) return;
    this.busy = true;
    this.introRetryAt = this.clock() + this.interval;
    try {
      const played = await this.speak(text, () => true);
      if (played !== false) this.introDone = true;
      this.next = this.clock() + this.interval;
    } catch (error) { console.error('启动介绍暂不可用：', error.message); }
    finally { this.busy = false; }
  }
  async consider(task, key, blocked = false) {
    const now = this.clock();
    const text = progressSentence(task);
    this.latest = text;
    if (key !== this.key) { this.key = key; this.last = text; this.next = now + this.interval; return; }
    if (!key || !text || blocked || this.busy || now < this.next || text === this.last) return;
    this.busy = true; this.next = now + this.interval;
    try {
      const played = await this.speak(text, () => this.key === key && this.latest === text);
      if (played !== false && this.key === key) this.last = text;
    } catch (error) { console.error('进度语音暂不可用：', error.message); }
    finally { this.busy = false; }
  }
}

export async function synthesizeProgress(text, options = {}, signal) {
  const work = await mkdtemp(join(tmpdir(), 'companion-speech-'));
  try {
    const mp3 = join(work, 'speech.mp3');
    const python = fileURLToPath(new URL('../../../../../esp-display-agent/.toolchain/python_env/idf5.5_py3.12_env/Scripts/python.exe', import.meta.url));
    await run(python, [fileURLToPath(new URL('./synthesize-progress.py', import.meta.url)), text, mp3,
      options.voice || 'zh-CN-YunxiaNeural', options.rate || '-8%', options.pitch || '+16Hz'], { windowsHide: true, timeout: 45000, signal });
    const gain = Math.min(3, Math.max(0.1, Number(options.volumeGain) || 1.6));
    const { stdout } = await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', mp3, '-t', '19',
      '-af', `loudnorm=I=-14:TP=-1:LRA=7,volume=${gain},alimiter=limit=0.95:level=false`,
      '-ac', '1', '-ar', '12000', '-f', 's16le', 'pipe:1'], { windowsHide: true, encoding: 'buffer', maxBuffer: 500000, timeout: 20000, signal });
    return stdout;
  } finally { await rm(work, { recursive: true, force: true }); }
}
