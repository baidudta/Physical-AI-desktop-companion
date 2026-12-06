import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { crc32 } from './hand-policy.mjs';
import { wire } from './wire.mjs';

export const trajectoryCommands = Object.freeze({ upload: 6, start: 7, lease: 8, hold: 9 });
export async function selectedTrajectory() {
  try {
    const selection = JSON.parse(await readFile(new URL('../gait-controller.json', import.meta.url), 'utf8'));
    if (selection.mode !== 'sampled-cycle') throw new Error('未知步态选择');
    const source = await readFile(new URL('../one-cycle-angles.json', import.meta.url), 'utf8');
    if (createHash('sha256').update(source).digest('hex') !== selection.sourceSha256) throw new Error('轨迹文件与部署校验值不符');
    return compileTrajectory(JSON.parse(source), selection);
  } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

export function compileTrajectory(source, mapping) {
  if (!source || JSON.stringify(source.leg_order) !== JSON.stringify(['FL', 'FR', 'RL', 'RR']) ||
      !Number.isFinite(source.frequency_hz) || source.frequency_hz <= 0 ||
      !Number.isFinite(source.period_ms) || source.period_ms < 100 || source.period_ms > 5000 ||
      Math.abs(source.frequency_hz * source.period_ms - 1000) > .01 ||
      source.control_step_ms !== 20 || !source.zero_reference?.includes('absolute offset from neutral') ||
      !Array.isArray(source.frames) || source.frames.length !== Math.ceil(source.period_ms / 20) || source.frames.length > 64 ||
      !Array.isArray(mapping.usPerDegree) || mapping.usPerDegree.length !== 4 ||
      mapping.usPerDegree.some(v => !Number.isFinite(v) || v <= 0 || v > 25)) throw new Error('轨迹单位、周期、腿序或角度映射无效');
  const frames = source.frames.map((frame, i) => {
    if (frame.t_ms !== i * 20 || !Array.isArray(frame.target_deg) || frame.target_deg.length !== 4 ||
        frame.target_deg.some(v => !Number.isFinite(v) || Math.abs(v) > 90) ||
        !Array.isArray(frame.actual_deg) || frame.actual_deg.length !== 4 || frame.actual_deg.some(v => !Number.isFinite(v))) {
      throw new Error('轨迹帧时间或四腿角度无效');
    }
    return [...frame.target_deg.map((angle, leg) => Math.round(angle * mapping.usPerDegree[leg])), 0];
  });
  const limits = [0, 1, 2, 3, 4].map(leg => Math.max(...frames.map(frame => Math.abs(frame[leg]))));
  if (Math.max(...limits) > 1000) throw new Error('完整轨迹超过允许脉宽行程，未截断执行');
  return { mode: 'sampled-cycle', angleField: 'target_deg', frames, limits,
    periodUs: Math.round(source.period_ms * 1000), tickUs: 20000, frequencyHz: source.frequency_hz,
    mappingSource: mapping.mappingSource, usPerDegree: mapping.usPerDegree, sourceSha256: mapping.sourceSha256,
    sourceWindowStartSimS: source.window_start_sim_s, noAmplitudeScaling: true, noSlewLimiting: true };
}

export function trajectoryPose(elapsedUs, profile) {
  if (!Number.isFinite(elapsedUs) || elapsedUs < 0) throw new Error('轨迹时间无效');
  const sampled = Math.floor(elapsedUs / profile.tickUs) * profile.tickUs;
  return [...profile.frames[Math.floor((sampled % profile.periodUs) / profile.tickUs)]];
}

export function twoThirdsTrajectory(profile) {
  return {
    ...profile,
    periodUs: Math.round(profile.periodUs * 1.5),
    tickUs: Math.round(profile.tickUs * 1.5),
    frequencyHz: profile.frequencyHz * 2 / 3,
  };
}

export function halfSpeedTrajectory(profile) {
  const periodUs = profile.periodUs * 2;
  const count = Math.ceil(periodUs / profile.tickUs);
  if (count > 64 || periodUs > 5_000_000) throw new Error('半速轨迹超出主板的帧数或周期限制');
  // Keep the accepted firmware tick. Each existing pose is held for twice as long.
  const frames = Array.from({ length: count }, (_, i) => [...profile.frames[Math.floor(i / 2)]]);
  return { ...profile, frames, periodUs, frequencyHz: profile.frequencyHz / 2 };
}

export function encodeTrajectory(profile) {
  const params = Buffer.alloc(9 + profile.frames.length * 8);
  params.writeUInt32LE(profile.periodUs, 0); params.writeUInt32LE(profile.tickUs, 4);
  params[8] = profile.frames.length;
  profile.frames.forEach((frame, i) => frame.slice(0, 4).forEach((value, leg) => params.writeInt16LE(value, 9 + i * 8 + leg * 2)));
  return params;
}

export async function queryTrajectory(session) {
  const before = session.trajectoryStatus;
  await session.bridge.wire(wire.trajectoryRequest);
  const deadline = session.now() + 400;
  while (session.trajectoryStatus === before && session.now() < deadline) { session.check(); await session.delay(10); }
  if (session.trajectoryStatus === before) throw new Error('主板轨迹状态回读超时');
  return session.trajectoryStatus;
}

export async function uploadTrajectory(session, profile) {
  if (session.config.amplitudeUs < Math.max(...profile.limits)) throw new Error('主板配置行程不足以容纳完整轨迹');
  const params = encodeTrajectory(profile);
  await session.send(trajectoryCommands.upload, params);
  const info = await queryTrajectory(session);
  if (info.active || info.count !== profile.frames.length || info.periodUs !== profile.periodUs || info.crc !== crc32(params)) {
    throw new Error('主板轨迹帧数、周期或CRC与上传数据不符');
  }
  return info;
}

export async function freezeTrajectory(session) {
  await session.send(trajectoryCommands.hold);
  const before = session.statusSequence;
  await session.bridge.wire(wire.dogStatusRequest);
  const deadline = session.now() + 300;
  while (session.statusSequence === before && session.now() < deadline) { session.check(); await session.delay(10); }
  if (session.statusSequence === before || !session.status.offsets) throw new Error('轨迹暂停后姿态回读超时');
  session.current = [...session.status.offsets];
}

export async function streamSampled(session, profile, { continuous = true, durationUs = profile.periodUs,
  approachRate = 400, shouldFinish = () => false } = {}) {
  if (!continuous && (!Number.isInteger(durationUs) || durationUs < profile.periodUs || durationUs > 30_000_000)) {
    throw new Error('定时步态时长应为一个周期到30秒');
  }
  await uploadTrajectory(session, profile);
  await session.move({ name: '移动到仿真片段起始姿态', pose: profile.frames[0], rate: approachRate, dwell: 100 });
  const duration = continuous ? undefined : Buffer.alloc(4);
  if (duration) duration.writeUInt32LE(durationUs);
  await session.send(trajectoryCommands.start, duration);
  session.log({ event: 'stream-start', name: '主板本地播放采样轨迹', continuous,
    effectiveFrequencyHz: profile.frequencyHz, durationMs: continuous ? null : durationUs / 1000 });
  let lastAt = session.now(), maxGap = 0, info;
  while (!shouldFinish()) {
    session.check();
    const gap = session.now() - lastAt;
    if (gap > 200) throw new Error('主板轨迹保活间隔超过200ms');
    maxGap = Math.max(maxGap, gap); lastAt = session.now();
    await session.send(trajectoryCommands.lease);
    info = await queryTrajectory(session);
    if (info.crc !== crc32(encodeTrajectory(profile)) || info.count !== profile.frames.length || info.periodUs !== profile.periodUs) throw new Error('主板轨迹已改变');
    if (!info.active) { if (!continuous && info.elapsedUs >= durationUs) break; throw new Error('主板轨迹意外停止'); }
    await session.bridge.wire(wire.dogStatusRequest);
    session.check();
    if (session.status.pulses.some((pulse, leg) => Math.abs(pulse - session.config.centerUs[leg]) > profile.limits[leg] + 3)) throw new Error('主板轨迹PWM超出每腿行程');
    session.current = [...session.status.offsets];
    session.log({ event: 'stream-status', pulses: [...session.status.pulses] });
    session.log({ event: 'stream-frame', timeMs: info.elapsedUs / 1000, gapMs: gap, pose: [...session.current],
      deviceFrameIndex: info.index, deviceUpdates: Math.floor(info.elapsedUs / profile.tickUs) + 1,
      targetPulses: session.current.map((p, leg) => session.config.centerUs[leg] + session.config.direction[leg] * p) });
    // Include serial round trips in the keepalive cadence.
    const remaining = 100 - (session.now() - lastAt);
    if (remaining > 0) await session.delay(remaining);
  }
  await freezeTrajectory(session);
  const result = { event: 'stream-complete', elapsedMs: (info?.elapsedUs ?? 0) / 1000, maxGapMs: maxGap, frames: info ? Math.floor(info.elapsedUs / profile.tickUs) + 1 : 0 };
  session.log(result);
  return result;
}
