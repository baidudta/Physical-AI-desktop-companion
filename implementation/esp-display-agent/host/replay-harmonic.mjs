import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { Bridge } from './bridge.mjs';
import { validateDog } from './hand-policy.mjs';
import { PoseSession, neutralPose, suspendedSweepPlan } from './diagonal-walk.mjs';
import { loadHarmonicProfile, harmonicOffsetLimits, streamHarmonic } from './harmonic-gait.mjs';
import { halfSpeedTrajectory, selectedTrajectory, streamSampled, twoThirdsTrajectory } from './sampled-trajectory.mjs';

export const walkCheckDurationUs = 20_000_000;
const walkCheckSpeedScale = 0.5;

async function loadDogConfig(amplitudeUs) {
  const raw = JSON.parse((await readFile(new URL('../dog.json', import.meta.url), 'utf8')).replace(/^\uFEFF/, ''));
  const config = validateDog({ ...raw, amplitudeUs: amplitudeUs ?? raw.amplitudeUs });
  if (!config.calibrated) throw new Error('请先确认四腿校准');
  return config;
}

export async function resetNeutral({ shouldStop = () => false, log = () => {} } = {}) {
  const config = await loadDogConfig();
  const session = new PoseSession(config, new Bridge(), { shouldStop, log });
  try {
    await session.open({ dwell: 2000 });
  } finally {
    await session.stop();
  }
  return { result: 'centered' };
}

async function recordMotion(config, details, suffix, perform, { shouldStop = () => false, log = () => {}, onRecord = () => {} } = {}) {
  const record = { startedAt: new Date().toISOString(), config, ...details, result: 'running', physicalObservation: null, events: [] };
  const folder = new URL('../.data/walk-tests/', import.meta.url);
  await mkdir(folder, { recursive: true });
  const recordPath = new URL(`${record.startedAt.replace(/[:.]/g, '-')}-${suffix}.json`, folder);
  const stopPath = new URL(recordPath.href + '.stop');
  await writeFile(recordPath, JSON.stringify(record, null, 2));
  onRecord(fileURLToPath(recordPath));
  const session = new PoseSession(config, new Bridge(), {
    shouldStop: () => shouldStop() || existsSync(stopPath),
    log(event) { record.events.push({ at: new Date().toISOString(), ...event }); log(event); },
  });
  let fault;
  try {
    await perform(session, record);
    record.result = 'controller-complete-awaiting-observation';
  } catch (error) {
    fault = error; record.result = 'failed'; record.error = error.message;
  } finally {
    try { await session.stop(); } catch (error) {
      fault ??= error; record.result = 'failed'; record.stopError = error.message;
    }
    record.finishedAt = new Date().toISOString();
    await writeFile(recordPath, JSON.stringify(record, null, 2));
  }
  if (fault) throw fault;
  return { recordPath: fileURLToPath(recordPath), result: record.result, streamStats: record.streamStats };
}

export async function replayHarmonic({ walkCheck = false, ...options } = {}) {
  const sampled = await selectedTrajectory();
  if (walkCheck && !sampled) throw new Error('未找到已部署的行走检测轨迹');
  const profile = walkCheck ? halfSpeedTrajectory(twoThirdsTrajectory(sampled)) : sampled ?? await loadHarmonicProfile();
  const durationUs = walkCheck ? walkCheckDurationUs : profile.periodUs;
  const speedScale = walkCheck ? walkCheckSpeedScale : 1;
  const config = await loadDogConfig(Math.max(...(sampled ? profile.limits : harmonicOffsetLimits(profile))));
  const details = { mode: sampled ? 'sampled-cycle-console-replay' : 'harmonic-gait-console-replay',
    profile, durationMs: sampled ? durationUs / 1000 : profile.durationMs };
  return recordMotion(config, details, 'harmonic', async (session, record) => {
    await session.open({ requiredCapabilities: sampled ? 128 : 0, requireTrajectory: Boolean(sampled) });
    record.streamStats = sampled ? await streamSampled(session, profile, {
      continuous: false, durationUs, approachRate: 400 * speedScale,
    }) : await streamHarmonic(session, profile);
    await session.move({ name: '候选步态结束，回中保持2秒', pose: neutralPose, rate: 200 * speedScale, dwell: 2000 });
  }, options);
}

export async function runSuspendedSweep(options) {
  const config = await loadDogConfig(1000);
  const plan = suspendedSweepPlan();
  return recordMotion(config, { mode: 'suspended-servo-sweep', plan }, 'suspended-sweep', async session => {
    await session.open();
    for (const step of plan) await session.move(step);
  }, options);
}
