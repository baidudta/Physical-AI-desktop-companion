import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { Bridge } from './bridge.mjs';
import { validateDog } from './hand-policy.mjs';
import { observationSteps, PoseSession, neutralPose } from './diagonal-walk.mjs';

export function lastThreeSteps() {
  return observationSteps(140, 100, 1, 3000).slice(5).map(step => ({ ...step, dwell: 0 }));
}

export async function replayLastThree({ shouldStop = () => false, log = () => {}, onRecord = () => {} } = {}) {
  const raw = JSON.parse((await readFile(new URL('../dog.json', import.meta.url), 'utf8')).replace(/^\uFEFF/, ''));
  const config = validateDog({ ...raw, amplitudeUs: Math.max(raw.amplitudeUs, 140) });
  if (!config.calibrated) throw new Error('请先确认舵机校准');
  const record = { startedAt: new Date().toISOString(), mode: 'last-three-console-replay', config,
    parameters: { sourceSteps: [6, 7, 8], repetitions: 1, liftUs: 140, pushUs: 100, dwellMs: 0 },
    result: 'running', physicalObservation: null, events: [] };
  const folder = new URL('../.data/walk-tests/', import.meta.url);
  await mkdir(folder, { recursive: true });
  const recordPath = new URL(`${record.startedAt.replace(/[:.]/g, '-')}-last-three.json`, folder);
  const stopPath = new URL(recordPath.href + '.stop');
  await writeFile(recordPath, JSON.stringify(record, null, 2));
  onRecord(fileURLToPath(recordPath));
  const session = new PoseSession(config, new Bridge(), {
    shouldStop: () => shouldStop() || existsSync(stopPath),
    log(event) { record.events.push({ at: new Date().toISOString(), ...event }); log(event); },
  });
  let fault;
  try {
    await session.open();
    for (const step of lastThreeSteps()) {
      session.log({ event: 'replay-step', sourceStep: step.step, targetPose: [...step.pose],
        changeUs: step.pose.map((value, i) => value - session.current[i]), dwellMs: 0 });
      await session.move({ ...step, name: `原第${step.step}步` });
    }
    await session.move({ name: '最终回中保持2秒', pose: neutralPose, rate: 200, dwell: 2000 });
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
  return { recordPath: fileURLToPath(recordPath), result: record.result };
}
