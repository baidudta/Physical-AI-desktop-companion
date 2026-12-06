import { emitKeypressEvents } from 'node:readline';
import { mkdir, open, readFile, unlink, writeFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { replayHarmonic, resetNeutral, runSuspendedSweep, walkCheckDurationUs } from './replay-harmonic.mjs';
import { selectedTrajectory } from './sampled-trajectory.mjs';

export function createReplayControl({ play, bindings = { l: play }, onChange = () => {}, now = () => Date.now() }) {
  let busy = false, closing = false, stopRequested = false, active = Promise.resolve();
  const lastPress = new Map();
  function trigger(name = 'l') {
    if (busy || closing || !Object.hasOwn(bindings, name)) return false;
    busy = true; stopRequested = false;
    onChange({ type: 'playing', name });
    active = Promise.resolve().then(() => bindings[name]({ shouldStop: () => stopRequested })).then(
      result => onChange({ type: 'completed', result }),
      error => onChange({ type: 'error', message: error.message }),
    ).finally(() => { busy = false; if (!closing) onChange({ type: 'ready' }); });
    return true;
  }
  async function close() {
    closing = true; stopRequested = true;
    await active;
    onChange({ type: 'closed' });
  }
  function keypress(text, key = {}) {
    const name = (key.name ?? text ?? '').toLowerCase();
    if (!Object.hasOwn(bindings, name) || key.ctrl || key.meta) return false;
    const at = now();
    const quiet = at - (lastPress.get(name) ?? -Infinity);
    lastPress.set(name, at);
    // Auto-repeat refreshes the timestamp even while an action is active.
    if (quiet < 400 || busy || closing) return false;
    return trigger(name);
  }
  return { trigger, keypress, close, waitForIdle: () => active, get busy() { return busy; } };
}

async function main() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('请在专用控制窗口运行此程序');
  const walkCheck = process.argv.includes('--walk-check');
  const title = walkCheck ? '机器狗行走检测' : '机器狗 L 键控制';
  process.title = title;
  const selected = walkCheck ? null : await selectedTrajectory();
  const folder = new URL('../.data/replay-hotkey/', import.meta.url);
  await mkdir(folder, { recursive: true });
  const lockPath = new URL('instance.lock', folder);
  let lock;
  try { lock = await open(lockPath, 'wx'); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const previous = JSON.parse(await readFile(lockPath, 'utf8'));
    let alive = true;
    try { process.kill(previous.pid, 0); } catch (e) { if (e.code === 'ESRCH') alive = false; }
    if (alive) throw new Error('机器狗键盘控制窗口已经运行，请先关闭已有窗口');
    await unlink(lockPath); lock = await open(lockPath, 'wx');
  }
  await lock.writeFile(JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }));
  await lock.close();
  const statePath = new URL('state.json', folder);
  const state = { pid: process.pid, keyScope: 'focused-console', tty: true, status: 'starting',
    playMode: walkCheck ? 'walk-check' : selected ? 'sampled-cycle-target-deg' : 'harmonic-gait', activeLegs: ['FL', 'FR', 'RL', 'RR'],
    durationMs: walkCheck ? walkCheckDurationUs / 1000 : selected ? selected.periodUs / 1000 : 1600,
    repetitions: 1, startedAt: new Date().toISOString() };
  let writes = Promise.resolve(), finishing;
  function update(patch) {
    Object.assign(state, patch, { updatedAt: new Date().toISOString() });
    const snapshot = JSON.stringify(state, null, 2);
    writes = writes.then(() => writeFile(statePath, snapshot)).catch(e => console.error('状态写入失败：', e.message));
  }
  function log(event) {
    if (event.event === 'phase-start') { console.log(event.name); update({ currentPhase: event.name }); }
    if (event.event === 'phase-arrived') console.log('  PWM到位：' + event.pulses.join(', '));
    if (event.event === 'stream-start') { console.log(`开始摆腿，时长 ${event.durationMs / 1000} 秒，步频 ${event.effectiveFrequencyHz.toFixed(2)} Hz。`); update({ currentPhase: 'gait-stream' }); }
    if (event.event === 'stream-complete') console.log(`摆腿结束，主板回读 ${event.elapsedMs / 1000} 秒。`);
  }
  function onRecord(recordPath) { update({ lastRecord: recordPath }); }
  const play = ({ shouldStop }) => replayHarmonic({ walkCheck, shouldStop, log, onRecord });
  const control = createReplayControl({
    bindings: walkCheck ? {
      '1': options => resetNeutral({ ...options, log }),
      '2': play,
      '3': options => runSuspendedSweep({ ...options, log, onRecord }),
    } : { l: play },
    onChange(event) {
      if (event.type === 'playing') {
        const action = { '1': '复位', '2': '试走', '3': '架空扫角', l: '试走' }[event.name];
        console.log(`\n开始${action}。`); update({ status: 'playing', lastError: null });
      }
      if (event.type === 'completed') { console.log('完成：已回中并关闭输出。'); update({ lastResult: event.result.result }); }
      if (event.type === 'error') { console.error('本轮中止：' + event.message); update({ lastResult: 'failed', lastError: event.message }); }
      if (event.type === 'ready') { console.log(walkCheck ? '\n按 1 复位，按 2 试走，按 3 架空扫角，按 Esc 停车并退出。' : '\n按 L 再播一轮，按 Esc 停车并退出。'); update({ status: 'ready', currentPhase: null }); }
      if (event.type === 'closed') update({ status: 'stopped', currentPhase: null });
    },
  });
  async function finish() {
    if (finishing) return finishing;
    finishing = (async () => {
      await control.close();
      process.stdin.setRawMode(false); process.stdin.pause();
      process.stdin.off('keypress', onKey);
      await writes;
      await unlink(lockPath).catch(() => {});
      process.off('SIGINT', finish); process.off('SIGTERM', finish);
    })();
    return finishing;
  }
  function onKey(text, key = {}) {
    if (key.name === 'escape' || (key.ctrl && key.name === 'c')) { void finish(); return; }
    control.keypress(text, key);
  }
  process.stdout.write(`\x1b]0;${title}\x07`);
  console.log('专用控制窗口：请聚焦本窗口，使用英文输入法。');
  if (walkCheck) {
    console.log('1：回到校准中位，保持 2 秒后关闭输出。');
    console.log('2：半速试走 20 秒，随后回中并关闭输出。');
    console.log('3：四脚离地且支架稳固后使用。逐腿回中、前摆 90°、向后扫过 180°、回正，再关闭输出。');
  } else {
    console.log(`L：播放四腿步态 ${state.durationMs / 1000} 秒，随后回中并关闭输出。`);
  }
  console.log('运行中重复按键忽略；Esc 或 Ctrl+C 退出并停车。');
  emitKeypressEvents(process.stdin); process.stdin.setRawMode(true); process.stdin.resume();
  process.stdin.on('keypress', onKey);
  process.on('SIGINT', finish); process.on('SIGTERM', finish);
  update({ status: 'ready' });
  if (process.argv.includes('--play-once')) control.trigger(walkCheck ? '2' : 'l');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
