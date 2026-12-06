import { readFile } from 'node:fs/promises';
import { wire } from './wire.mjs';

export const directPoseCapability = 128;
const directPoseCommand = 5;

export function validateHarmonic(profile) {
  const finite = ['frequencyHz', 'frequencyScale', 'angleScale', 'durationMs', 'rampInMs', 'rampOutMs',
    'frontBiasRad', 'rearBiasRad', 'frontAmplitudeRad', 'rearAmplitudeRad', 'frontSecondHarmonic',
    'rearSecondHarmonic', 'harmonicPhaseRad', 'frontRearPhaseRad', 'leftRightPhaseRad',
    'maxOffsetUs', 'slewUsPerSecond', 'tickMs', 'statusPollMs', 'maxFrameGapMs'];
  if (!profile || finite.some(key => !Number.isFinite(profile[key])) ||
      profile.frequencyHz <= 0 || profile.frequencyHz * profile.frequencyScale > 5 ||
      profile.frequencyScale <= 0 || profile.frequencyScale > 1 || profile.angleScale <= 0 || profile.angleScale > 1 ||
      (profile.slewLimited !== undefined && typeof profile.slewLimited !== 'boolean') ||
      (profile.frontScale !== undefined && (!Number.isFinite(profile.frontScale) || profile.frontScale <= 0 || profile.frontScale > 1.2)) ||
      (profile.rearScale !== undefined && (!Number.isFinite(profile.rearScale) || profile.rearScale <= 0 || profile.rearScale > 1)) ||
      !Number.isInteger(profile.durationMs) || profile.durationMs < 100 || profile.durationMs > 5000 ||
      profile.rampInMs <= 0 || profile.rampOutMs <= 0 || profile.rampInMs + profile.rampOutMs > profile.durationMs ||
      !Number.isInteger(profile.maxOffsetUs) || profile.maxOffsetUs < 30 || profile.maxOffsetUs > 300 ||
      profile.slewUsPerSecond <= 0 || profile.slewUsPerSecond > 400 ||
      (profile.frontSlewUsPerSecond !== undefined && (!Number.isFinite(profile.frontSlewUsPerSecond) ||
        profile.frontSlewUsPerSecond <= 0 || profile.frontSlewUsPerSecond > 500)) ||
      !Number.isInteger(profile.tickMs) || profile.tickMs < 20 || profile.tickMs > 50 ||
      profile.statusPollMs < 50 || profile.statusPollMs > 150 ||
      profile.maxFrameGapMs < profile.tickMs || profile.maxFrameGapMs > 200 ||
      !Array.isArray(profile.usPerDegree) || profile.usPerDegree.length !== 4 ||
      profile.usPerDegree.some(value => !Number.isFinite(value) || value <= 0 || value > 25)) {
    throw new Error('连续步态参数不完整或超出允许范围');
  }
  return profile;
}

export async function loadHarmonicProfile({ larger = false } = {}) {
  const filename = larger ? '../harmonic-gait-large.json' : '../harmonic-gait.json';
  return validateHarmonic(JSON.parse(await readFile(new URL(filename, import.meta.url), 'utf8')));
}

const clamp = (value, lo, hi) => Math.max(lo, Math.min(hi, value));
const roundSigned = value => value < 0 ? -Math.round(-value) : Math.round(value);

export function harmonicOffsetLimits(profile) {
  const front = Math.round(profile.maxOffsetUs * (profile.frontScale ?? 1));
  const rear = Math.round(profile.maxOffsetUs * (profile.rearScale ?? 1));
  return [front, front, rear, rear, 0];
}

export function harmonicPose(timeMs, profile, { continuous = false } = {}) {
  if (!Number.isFinite(timeMs)) throw new Error('步态时间无效');
  if (timeMs <= 0 || (!continuous && timeMs >= profile.durationMs)) return [0, 0, 0, 0, 0];
  const envelope = Math.min(1, timeMs / profile.rampInMs) *
    (continuous ? 1 : Math.min(1, (profile.durationMs - timeMs) / profile.rampOutMs));
  const result = [];
  for (let i = 0; i < 4; i++) {
    const front = i < 2;
    const phase = 2 * Math.PI * profile.frequencyHz * profile.frequencyScale * timeMs / 1000 +
      (front ? 0 : profile.frontRearPhaseRad) + (i % 2 ? profile.leftRightPhaseRad : 0);
    const bias = front ? profile.frontBiasRad : profile.rearBiasRad;
    const amplitude = front ? profile.frontAmplitudeRad : profile.rearAmplitudeRad;
    const second = front ? profile.frontSecondHarmonic : profile.rearSecondHarmonic;
    const q = bias + amplitude * (Math.sin(phase) + second * Math.sin(2 * phase + profile.harmonicPhaseRad));
    const us = q * 180 / Math.PI * profile.usPerDegree[i] * profile.angleScale * envelope;
    // Scale each pair after clipping, including both its bias and excursion.
    const legScale = front ? (profile.frontScale ?? 1) : (profile.rearScale ?? 1);
    result.push(roundSigned(clamp(us, -profile.maxOffsetUs, profile.maxOffsetUs) * legScale));
  }
  return [...result, 0];
}

export function limitHarmonicPose(previous, target, elapsedMs, profile) {
  if (!Number.isFinite(elapsedMs) || elapsedMs < 0) throw new Error('帧间隔无效');
  if (profile.slewLimited === false) {
    const limits = harmonicOffsetLimits(profile);
    return target.map((value, i) => i === 4 ? 0 : clamp(value, -limits[i], limits[i]));
  }
  return target.map((value, i) => {
    if (i === 4) return 0;
    const rate = i < 2 ? (profile.frontSlewUsPerSecond ?? profile.slewUsPerSecond) : profile.slewUsPerSecond;
    const change = Math.floor(rate * elapsedMs / 1000 + 1e-8);
    return clamp(value, previous[i] - change, previous[i] + change);
  });
}

export async function streamHarmonic(session, profile, { continuous = false, shouldFinish = () => false } = {}) {
  validateHarmonic(profile);
  const offsetLimits = harmonicOffsetLimits(profile);
  if (session.config.amplitudeUs < Math.max(...offsetLimits)) throw new Error('固件配置行程小于候选步态限幅');
  const direct = profile.slewLimited === false;
  if (direct && !(session.board?.caps & directPoseCapability)) throw new Error('固件未支持无限速步态，请先更新固件');
  const started = session.now();
  let lastFrameAt = started, statusAt = started, sequence = session.statusSequence;
  let frameCount = 0, maxGapMs = 0;
  session.log({ event: 'stream-start', name: '仿真派生连续步态', durationMs: continuous ? null : profile.durationMs, continuous,
    effectiveFrequencyHz: profile.frequencyHz * profile.frequencyScale, mappingSource: profile.mappingSource });
  while ((continuous || session.now() - started < profile.durationMs) && !shouldFinish()) {
    session.check();
    const frameAt = session.now(), elapsed = frameAt - started, gap = frameAt - lastFrameAt;
    if (frameCount && gap > profile.maxFrameGapMs) throw new Error(`姿态发送间隔${Math.round(gap)}ms超过${profile.maxFrameGapMs}ms`);
    maxGapMs = Math.max(maxGapMs, gap);
    const desired = harmonicPose(elapsed, profile, { continuous });
    const pose = limitHarmonicPose(session.current, desired, gap, profile);
    const bytes = Buffer.alloc(10);
    pose.forEach((value, i) => bytes.writeInt16LE(value, 2 * i));
    await session.send(direct ? directPoseCommand : 4, bytes);
    session.current = [...pose];
    lastFrameAt = frameAt;
    session.log({ event: 'stream-frame', timeMs: elapsed, gapMs: gap, desired, pose,
      targetPulses: pose.map((p, i) => session.config.centerUs[i] + session.config.direction[i] * p) });
    frameCount++;
    if (session.now() >= statusAt) {
      await session.bridge.wire(wire.dogStatusRequest);
      statusAt = session.now() + profile.statusPollMs;
    }
    session.check();
    if (session.statusSequence !== sequence) {
      sequence = session.statusSequence;
      const sample = session.status;
      if (!sample.armed || sample.pulses.some((pulse, i) => Math.abs(pulse - session.config.centerUs[i]) >
          offsetLimits[i] + 3)) throw new Error('连续步态PWM回读越界或输出已停止');
      session.log({ event: 'stream-status', timeMs: session.now() - started, pulses: [...sample.pulses] });
    }
    await session.delay(Math.max(0, profile.tickMs - (session.now() - frameAt)));
  }
  const stats = { event: 'stream-complete', frames: frameCount, elapsedMs: session.now() - started, maxGapMs };
  session.log(stats);
  return stats;
}
