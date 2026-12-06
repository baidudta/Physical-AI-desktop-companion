import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { compileTrajectory, uploadTrajectory } from './sampled-trajectory.mjs';
import { validateDog } from './hand-policy.mjs';
import { PoseSession } from './diagonal-walk.mjs';
import { Bridge } from './bridge.mjs';

const root = new URL('../', import.meta.url);
const folder = new URL('.data/sampled-cycle-20261206/', root);
await mkdir(folder, { recursive: true });
const dog = JSON.parse((await readFile(new URL('dog.json', root), 'utf8')).replace(/^\uFEFF/, ''));
if (process.argv[2] === '--prepare') {
  const state = JSON.parse(await readFile(new URL('.data/continuous-walk/state.json', root), 'utf8'));
  if (!['stopped', 'fault'].includes(state.status)) throw new Error('请先停止持续控制器');
  const input = new URL('../../机器狗_Windows真机操控交接/one_cycle_angles.json', import.meta.url);
  const bytes = await readFile(input, 'utf8');
  const selection = { mode: 'sampled-cycle', angleField: 'target_deg', sourceSha256: createHash('sha256').update(bytes).digest('hex'),
    usPerDegree: [1000 / 90, 1000 / 90, 1000 / 90, 1000 / 90],
    mappingSource: 'existing 1500us neutral and direction calibration; nominal 1000/90us per degree, not measured joint-angle calibration',
    sourcePath: fileURLToPath(input) };
  const profile = compileTrajectory(JSON.parse(bytes), selection);
  const config = validateDog({ ...dog, amplitudeUs: Math.max(...profile.limits) });
  await writeFile(new URL('one-cycle-angles.json', root), bytes);
  await writeFile(new URL('selection.json', folder), JSON.stringify(selection, null, 2));
  await writeFile(new URL('prepared.json', folder), JSON.stringify({ selection, profile, config, pulseRanges: [0, 1, 2, 3].map(leg => {
    const pulses = profile.frames.map(p => config.centerUs[leg] + config.direction[leg] * p[leg]);
    return { leg: ['FL', 'FR', 'RL', 'RR'][leg], minUs: Math.min(...pulses), maxUs: Math.max(...pulses) };
  }) }, null, 2));
  console.log(JSON.stringify({ frames: profile.frames.length, periodUs: profile.periodUs, limits: profile.limits, configAmplitudeUs: config.amplitudeUs }));
} else if (process.argv[2] === '--install') {
  const selection = JSON.parse(await readFile(new URL('selection.json', folder), 'utf8'));
  const bytes = await readFile(new URL('one-cycle-angles.json', root), 'utf8');
  if (createHash('sha256').update(bytes).digest('hex') !== selection.sourceSha256) throw new Error('部署源文件校验失败');
  const profile = compileTrajectory(JSON.parse(bytes), selection);
  const config = validateDog({ ...dog, amplitudeUs: Math.max(...profile.limits) });
  const events = [];
  const session = new PoseSession(config, new Bridge(), { log: e => events.push(e) });
  let info;
  try {
    await session.open({ arm: false, requiredCapabilities: 128, requireTrajectory: true });
    info = await uploadTrajectory(session, profile);
  } finally { await session.stop(); }
  if (!info || info.active || events.some(e => e.event === 'phase-start')) throw new Error('部署未保持未解锁状态');
  await writeFile(new URL('gait-controller.json', root), JSON.stringify(selection, null, 2));
  await writeFile(new URL('installed.json', folder), JSON.stringify({ installedAt: new Date().toISOString(), selection, config,
    firmwareTrajectory: info, events, armedDuringInstall: false, motionTestPerformed: false }, null, 2));
  console.log(JSON.stringify({ installed: true, active: info.active, frames: info.count, crc: info.crc, allPwmOff: events.some(e => e.event === 'stopped' && e.pulses.every(p => p === 0)) }));
} else throw new Error('使用 --prepare 或 --install');
