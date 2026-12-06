import { existsSync } from 'node:fs';
import { mkdir, open, readFile, unlink, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { Bridge } from './bridge.mjs';
import { validateDog } from './hand-policy.mjs';
import { PoseSession, neutralPose } from './diagonal-walk.mjs';
import { loadHarmonicProfile, harmonicOffsetLimits, streamHarmonic, directPoseCapability } from './harmonic-gait.mjs';
import { selectedTrajectory, streamSampled } from './sampled-trajectory.mjs';

if (process.argv.slice(2).some(arg => arg !== '--larger')) throw new Error('仅支持--larger参数');
const larger = process.argv.includes('--larger');
const folder = new URL('../.data/continuous-walk/', import.meta.url);
await mkdir(folder, { recursive: true });
const lockPath = new URL('owner.lock', folder);
let lock;
try { lock = await open(lockPath, 'wx'); }
catch (error) {
  if (error.code !== 'EEXIST') throw error;
  const old = JSON.parse(await readFile(lockPath, 'utf8'));
  let alive = true;
  try { process.kill(old.pid, 0); } catch (e) { if (e.code === 'ESRCH') alive = false; }
  if (alive) throw new Error('已有持续步态控制进程，未重复启动');
  await unlink(lockPath); lock = await open(lockPath, 'wx');
}
const startedAt = new Date().toISOString();
await lock.writeFile(JSON.stringify({ pid: process.pid, startedAt })); await lock.close();
const id = startedAt.replace(/[:.]/g, '-');
const stopFile = new URL(`${id}.stop`, folder), emergencyFile = new URL(`${id}.emergency`, folder);
const statePath = new URL('state.json', folder), tracePath = new URL(`${id}.jsonl`, folder);
const state = { pid: process.pid, startedAt, mode: 'continuous-harmonic', status: 'starting',
  profileVariant: larger ? 'larger-amplitude' : 'source-commissioning',
  automaticDurationLimit: false, completionCondition: 'operator stop or control fault',
  stopFile: fileURLToPath(stopFile), emergencyFile: fileURLToPath(emergencyFile),
  traceFile: fileURLToPath(tracePath), frames: 0, uptimeMs: 0, maxFrameGapMs: 0, lastPulses: null };
let pending = Promise.resolve(), trace, session, stopSignal = false, emergencySignal = false, lastReport = -Infinity;
const save = patch => {
  Object.assign(state, patch, { updatedAt: new Date().toISOString() });
  const snapshot = JSON.stringify(state, null, 2);
  pending = pending.then(() => writeFile(statePath, snapshot));
  pending.catch(() => { emergencySignal = true; });
};
function audit(event) {
  const line = JSON.stringify({ at: new Date().toISOString(), ...event }) + '\n';
  pending = pending.then(() => trace.write(line));
  pending.catch(() => { emergencySignal = true; });
}
function log(event) {
  if (event.event === 'stream-status') { state.lastPulses = event.pulses; return; }
  if (event.event === 'stream-frame') {
    state.frames = event.deviceUpdates ?? state.frames + 1; state.uptimeMs = event.timeMs; state.maxFrameGapMs = Math.max(state.maxFrameGapMs, event.gapMs);
    if (event.timeMs - lastReport >= 1000) {
      lastReport = event.timeMs;
      save({ status: 'walking' });
      audit({ event: 'heartbeat', timeMs: event.timeMs, frames: state.frames, pose: event.pose,
        targetPulses: event.targetPulses, lastPulses: state.lastPulses, maxFrameGapMs: state.maxFrameGapMs,
        deviceFrameIndex: event.deviceFrameIndex, deviceClock: event.deviceUpdates !== undefined });
    }
    return;
  }
  if (event.event === 'stream-start') save({ status: 'walking' });
  audit(event);
}
const requestStop = () => { stopSignal = true; };
const requestEmergency = () => { emergencySignal = true; };
process.on('SIGINT', requestStop); process.on('SIGTERM', requestEmergency);
let fault;
try {
  trace = await open(tracePath, 'a');
  const sampled = await selectedTrajectory();
  const profile = sampled ?? await loadHarmonicProfile({ larger });
  const raw = JSON.parse((await readFile(new URL('../dog.json', import.meta.url), 'utf8')).replace(/^\uFEFF/, ''));
  const config = validateDog({ ...raw, amplitudeUs: Math.max(...(sampled ? profile.limits : harmonicOffsetLimits(profile))) });
  if (!config.calibrated) throw new Error('请先确认四腿校准');
  save({ profile, config, mode: sampled ? 'continuous-sampled-cycle' : 'continuous-harmonic',
    profileVariant: sampled ? 'sampled-cycle-target-deg' : state.profileVariant });
  audit({ event: 'start', profile, config, noAutomaticDurationLimit: true });
  session = new PoseSession(config, new Bridge(), {
    shouldStop: () => emergencySignal || existsSync(emergencyFile), log,
  });
  await session.open({ requiredCapabilities: sampled || profile.slewLimited === false ? directPoseCapability : 0, requireTrajectory: Boolean(sampled) });
  await (sampled ? streamSampled : streamHarmonic)(session, profile, { continuous: true,
    shouldFinish: () => stopSignal || existsSync(stopFile) });
  save({ status: 'stopping' });
  await session.move({ name: '收到停车请求，回中保持2秒', pose: neutralPose, rate: 200, dwell: 2000 });
} catch (error) {
  fault = error;
  if (trace) audit({ event: 'fault', message: error.message });
} finally {
  if (session) {
    try { await session.stop(); } catch (error) { fault ??= error; }
  }
  save({ status: fault ? 'fault' : 'stopped', finishedAt: new Date().toISOString(), error: fault?.message ?? null });
  try { await pending; } catch (error) { fault ??= error; }
  if (trace) await trace.close();
  await unlink(lockPath).catch(() => {});
  process.off('SIGINT', requestStop); process.off('SIGTERM', requestEmergency);
}
if (fault) { console.error(fault.message); process.exitCode = 1; }
