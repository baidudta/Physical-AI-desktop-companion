import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { EventEmitter } from 'node:events';
import { loadHarmonicProfile, validateHarmonic, harmonicOffsetLimits, harmonicPose, limitHarmonicPose, streamHarmonic } from './harmonic-gait.mjs';
import { PoseSession, neutralPose } from './diagonal-walk.mjs';
import { wire } from './wire.mjs';
import { crc32 } from './hand-policy.mjs';

const profile = await loadHarmonicProfile();
const config = { port: 'COM7', python: 'python.exe', camera: 0, mirror: false, calibrated: true,
  centerUs: [1500, 1500, 1500, 1500, 1500], direction: [1, -1, 1, -1, 1],
  amplitudeUs: 100, maxSpeed: 35, targetPalmWidth: .22 };

test('harmonic profile rejects offsets beyond the requested range and malformed mappings', () => {
  for (const patch of [{ maxOffsetUs: 301 }, { slewUsPerSecond: 401 }, { angleScale: NaN },
    { durationMs: 10000 }, { maxFrameGapMs: 351 }, { usPerDegree: [10, 10] }, { frequencyScale: 0 },
    { rearScale: NaN }, { rearScale: 0 }, { rearScale: 1.01 }, { frontScale: NaN },
    { frontScale: 0 }, { frontScale: 1.21 }, { frontSlewUsPerSecond: NaN },
    { frontSlewUsPerSecond: 0 }, { frontSlewUsPerSecond: 501 }, { slewLimited: 'false' }, { slewLimited: 0 }]) {
    assert.throws(() => validateHarmonic({ ...profile, ...patch }));
  }
});

test('79 source-firmware samples match the imported waveform and 400us/s limiter', async () => {
  const reference = JSON.parse(await readFile(new URL('./fixtures/harmonic-source-reference.json', import.meta.url), 'utf8'));
  let previous = [...neutralPose], lastTime = 0;
  assert.equal(reference.rows.length, 79);
  for (const [time, ...pulses] of reference.rows) {
    const pose = limitHarmonicPose(previous, harmonicPose(time, profile), time - lastTime, profile);
    pose.slice(0, 4).forEach((q, i) => assert.ok(Math.abs(config.centerUs[i] + config.direction[i] * q - pulses[i]) <= 1,
      `source mismatch at ${time}ms leg ${i}`));
    assert.ok(pose.every((v, i) => Math.abs(v - previous[i]) <= 8));
    assert.equal(pose[4], 0);
    previous = pose; lastTime = time;
  }
});

test('envelopes and all sampled targets stay inside the per-leg commissioning range', () => {
  assert.deepEqual(harmonicPose(0, profile), [...neutralPose]);
  assert.deepEqual(harmonicPose(1600, profile), [...neutralPose]);
  assert.throws(() => harmonicPose(NaN, profile));
  const active = [false, false, false, false];
  for (let t = 0; t <= 1600; t++) {
    const pose = harmonicPose(t, profile);
    assert.ok(pose.every(q => Number.isInteger(q) && Math.abs(q) <= 100));
    pose.slice(0, 4).forEach((q, i) => { if (q !== 0) active[i] = true; });
    assert.equal(pose[4], 0);
  }
  assert.ok(active.every(Boolean));
});

class Board extends EventEmitter {
  time = 0; armed = false; expires = 0; nonce = 42; packets = [];
  caps = 245; direct = false;
  positions = [1500, 1500, 1500, 1500, 1500]; targets = [...this.positions];
  ready() {
    const p = Buffer.from([2, this.caps | (this.armed ? 8 : 0), 42, 0, 0, 0]);
    this.emit('wire', { type: wire.ready, payload: p });
  }
  async call() { this.ready(); }
  async delay(ms) {
    const until = this.time + ms;
    while (this.time < until) {
      const step = Math.min(5, until - this.time); this.time += step;
      if (this.armed && this.time >= this.expires) this.armed = false;
      if (this.armed) this.positions = this.positions.map((p, i) => this.direct ? this.targets[i] : p + Math.max(-step / 2, Math.min(step / 2, this.targets[i] - p)));
      if (this.time % 1000 === 0) this.ready();
    }
  }
  async wire(type, p) {
    if (type === wire.trajectoryRequest) return; // Old firmware ignores the new query.
    if (type === wire.dogStatusRequest) {
      if (this.dropStatus) return;
      const payload = Buffer.alloc(21); payload[0] = this.armed ? 1 : 0;
      this.positions.forEach((v, i) => payload.writeUInt16LE(this.armed ? Math.round(v) - 1 : 0, 11 + 2 * i));
      this.emit('wire', { type: wire.dogStatus, payload }); return;
    }
    assert.equal(type, wire.dog);
    assert.equal(p.readUInt32LE(0), this.nonce);
    assert.equal(p.readUInt32LE(p.length - 4), crc32(p.subarray(0, -4)));
    const op = p[4], pose = [4, 5].includes(op) ? Array.from({ length: 5 }, (_, i) => p.readInt16LE(5 + i * 2)) : undefined;
    this.packets.push({ at: this.time, op, pose });
    if (op === 1) {
      this.centers = Array.from({ length: 5 }, (_, i) => p.readUInt16LE(5 + 2 * i));
      this.signs = Array.from({ length: 5 }, (_, i) => p.readInt8(15 + i));
      this.positions = [...this.centers]; this.targets = [...this.centers];
    }
    if (op === 0) this.armed = false;
    if (op === 2) { this.direct = false; this.armed = true; this.expires = this.time + 350; }
    if (op === 4 || op === 5) {
      assert.equal(this.armed, true);
      this.direct = op === 5;
      this.targets = pose.map((q, i) => this.centers[i] + this.signs[i] * q);
      this.expires = this.time + 350;
      if (this.lateFrame) { this.lateFrame = false; await this.delay(210); }
    }
  }
  close() { this.closed = true; }
}

function fixture(onEvent = () => {}, boardConfig = config) {
  const board = new Board(), events = [];
  const session = new PoseSession(boardConfig, board, { now: () => board.time, delay: ms => board.delay(ms),
    log: event => { events.push(event); onEvent(event, board, session); } });
  return { board, session, events };
}

test('stream uses the existing nonce/CRC protocol, drives four legs, centers and turns outputs off', async () => {
  const { board, session, events } = fixture();
  await session.open();
  const stats = await streamHarmonic(session, profile);
  assert.equal(stats.frames, 80); assert.equal(stats.elapsedMs, 1600);
  const frames = events.filter(e => e.event === 'stream-frame');
  assert.ok([0, 1, 2, 3].every(i => frames.some(e => e.pose[i] !== 0)));
  assert.ok(frames.every(e => e.pose[4] === 0 && e.pose.every(v => Math.abs(v) <= 100)));
  await session.move({ name: 'center', pose: neutralPose, rate: 200, dwell: 2000 });
  await session.stop();
  assert.equal(board.packets.filter(p => p.op === 1).length, 1);
  assert.equal(board.armed, false); assert.equal(board.closed, true);
  assert.ok(events.some(e => e.event === 'stopped' && e.pulses.every(p => p === 0)));
});

for (const fault of ['emergency', 'status-timeout', 'frame-gap', 'cancel']) {
  test(`continuous ${fault} aborts and stops without a forced centering motion`, async () => {
    let frames = 0;
    const { board, session, events } = fixture((event, b, s) => {
      if (event.event === 'stream-start' && fault === 'frame-gap') b.lateFrame = true;
      if (event.event === 'stream-frame' && ++frames === 4) {
        if (fault === 'emergency') b.emit('wire', { type: wire.emergency, payload: Buffer.alloc(0) });
        if (fault === 'status-timeout') b.dropStatus = true;
        if (fault === 'cancel') s.shouldStop = () => true;
      }
    });
    await session.open();
    await assert.rejects(streamHarmonic(session, profile));
    board.dropStatus = false;
    await session.stop();
    assert.equal(board.armed, false);
    assert.equal(events.some(e => e.event === 'stream-complete'), false);
    assert.equal(board.packets.at(-1).op, 0);
  });
}

test('continuous mode runs beyond the short-test duration and ends only on the explicit finish callback', async () => {
  const { board, session } = fixture();
  await session.open();
  const start = board.time;
  assert.notDeepEqual(harmonicPose(1600, profile, { continuous: true }), [...neutralPose]);
  assert.deepEqual(harmonicPose(1600, profile), [...neutralPose]);
  const stats = await streamHarmonic(session, profile, { continuous: true, shouldFinish: () => board.time - start >= 8000 });
  assert.equal(stats.elapsedMs, 8000);
  assert.equal(stats.frames, 400);
  assert.equal(board.armed, true, 'no automatic disarm at 1.6 seconds or between cycles');
  await session.move({ name: 'operator stop center', pose: neutralPose, rate: 200, dwell: 2000 });
  await session.stop();
  assert.equal(board.armed, false);
});

test('continuous mode still honors an emergency after the original short-test duration', async () => {
  let count = 0;
  const { board, session, events } = fixture((event, b) => {
    if (event.event === 'stream-frame' && ++count === 150) b.emit('wire', { type: wire.emergency, payload: Buffer.alloc(0) });
  });
  await session.open();
  await assert.rejects(streamHarmonic(session, profile, { continuous: true }), /实体按键/);
  await session.stop();
  assert.equal(count, 150);
  assert.equal(events.some(e => e.event === 'stream-complete'), false);
  assert.equal(board.armed, false);
});

test('front targets grow 20 percent and move faster while rear targets, timing and tail remain unchanged', async () => {
  const larger = { ...await loadHarmonicProfile({ larger: true }), slewLimited: true };
  assert.equal(larger.angleScale, .6); assert.equal(larger.maxOffsetUs, 300);
  assert.equal(larger.rearScale, .5);
  assert.equal(larger.frontScale, 1.2);
  assert.equal(larger.frontSlewUsPerSecond, 500);
  assert.deepEqual(harmonicOffsetLimits(larger), [360, 360, 150, 150, 0]);
  const previous = { ...larger, frontScale: 1, frontSlewUsPerSecond: 400 };
  for (let t = 0; t <= 4000; t += 7) {
    const before = harmonicPose(t, previous, { continuous: true });
    const after = harmonicPose(t, larger, { continuous: true });
    after.forEach((q, leg) => {
      if (leg >= 2) assert.equal(q, before[leg], `unchanged leg ${leg} at ${t}ms`);
      else assert.ok(Math.abs(q - before[leg] * 1.2) <= 1,
        `front target must grow 20 percent within rounding at ${t}ms leg ${leg}`);
    });
  }
  for (const key of ['frequencyHz', 'frequencyScale', 'rearBiasRad', 'frontBiasRad', 'slewUsPerSecond',
    'frontRearPhaseRad', 'leftRightPhaseRad', 'frontAmplitudeRad', 'rearAmplitudeRad']) assert.equal(larger[key], profile[key]);
  assert.deepEqual(limitHarmonicPose(neutralPose, [100, 100, 100, 100, 0], 20, larger), [10, 10, 8, 8, 0]);
  const tooNarrow = fixture(undefined, { ...config, amplitudeUs: 300 });
  await assert.rejects(streamHarmonic(tooNarrow.session, larger), /固件配置行程/);
  assert.equal(tooNarrow.board.packets.length, 0);
  const { board, session, events } = fixture(undefined, { ...config, amplitudeUs: 360 });
  await session.open();
  const start = board.time;
  await streamHarmonic(session, larger, { continuous: true, shouldFinish: () => board.time - start >= 3200 });
  const frames = events.filter(e => e.event === 'stream-frame');
  assert.ok(frames.every(f => f.pose.every(q => Math.abs(q) <= 360) && f.pose[4] === 0));
  assert.ok(frames.every(f => Math.abs(f.pose[2]) <= 150 && Math.abs(f.pose[3]) <= 150));
  assert.ok(frames.some(f => f.pose.some(q => Math.abs(q) > 150)));
  for (let i = 1; i < frames.length; i++) assert.ok(frames[i].pose.every((q, leg) =>
    Math.abs(q - frames[i - 1].pose[leg]) <= (leg < 2 ? 500 : 400) * frames[i].gapMs / 1000 + 1e-6));
  await session.move({ name: 'center', pose: neutralPose, rate: 200, dwell: 2000 });
  await session.stop();
  assert.equal(board.armed, false);
});

test('unlimited gait sends exact bounded targets through the direct command and still centers and stops', async () => {
  const direct = await loadHarmonicProfile({ larger: true });
  assert.equal(direct.slewLimited, false);
  const { board, session, events } = fixture(undefined, { ...config, amplitudeUs: 360 });
  await session.open({ requiredCapabilities: 128 });
  const start = board.time;
  await streamHarmonic(session, direct, { continuous: true, shouldFinish: () => board.time - start >= 3200 });
  const frames = events.filter(e => e.event === 'stream-frame');
  assert.ok(frames.every(e => e.pose.every((q, leg) => q === e.desired[leg])));
  assert.ok(frames.some((e, i) => i && Math.abs(e.pose[0] - frames[i - 1].pose[0]) > 500 * e.gapMs / 1000));
  assert.ok(frames.every(e => e.pose.every((q, leg) => Math.abs(q) <= [360, 360, 150, 150, 0][leg])));
  assert.equal(board.packets.filter(p => p.op === 5).length, frames.length);
  await session.move({ name: 'center', pose: neutralPose, rate: 200, dwell: 2000 });
  assert.equal(board.direct, false);
  await session.stop();
  assert.ok(events.some(e => e.event === 'stopped' && e.pulses.every(p => p === 0)));
});

test('unlimited mode refuses older firmware before configuration or arming', async () => {
  const { board, session } = fixture(undefined, { ...config, amplitudeUs: 360 });
  board.caps = 117;
  await assert.rejects(session.open({ requiredCapabilities: 128 }), /固件未支持/);
  assert.equal(board.packets.length, 0);
  const direct = await loadHarmonicProfile({ larger: true });
  await assert.rejects(streamHarmonic(session, direct), /固件未支持无限速/);
});

test('local trajectory mode rejects firmware without its telemetry before configuration', async () => {
  const { board, session } = fixture(undefined, { ...config, amplitudeUs: 607 });
  await assert.rejects(session.open({ requiredCapabilities: 128, requireTrajectory: true, arm: false }), /本地轨迹/);
  assert.equal(board.packets.length, 0);
});

test('deployment can configure the board without ever arming or moving a leg', async () => {
  const { board, session, events } = fixture(undefined, { ...config, amplitudeUs: 607 });
  const original = board.wire.bind(board);
  board.wire = async (type, payload) => {
    if (type !== wire.trajectoryRequest) return original(type, payload);
    const info = Buffer.alloc(20); info[0] = 1;
    board.emit('wire', { type: wire.trajectoryStatus, payload: info });
  };
  await session.open({ requiredCapabilities: 128, requireTrajectory: true, arm: false });
  assert.deepEqual(board.packets.map(p => p.op), [1]);
  assert.equal(board.armed, false);
  assert.equal(events.some(e => e.event === 'phase-start'), false);
  await session.stop();
});

for (const fault of ['emergency', 'status-timeout', 'frame-gap', 'cancel']) {
  test(`unlimited gait retains ${fault} protection`, async () => {
    const direct = await loadHarmonicProfile({ larger: true });
    let frames = 0;
    const { board, session, events } = fixture((event, b, s) => {
      if (event.event === 'stream-start' && fault === 'frame-gap') b.lateFrame = true;
      if (event.event === 'stream-frame' && ++frames === 4) {
        if (fault === 'emergency') b.emit('wire', { type: wire.emergency, payload: Buffer.alloc(0) });
        if (fault === 'status-timeout') b.dropStatus = true;
        if (fault === 'cancel') s.shouldStop = () => true;
      }
    }, { ...config, amplitudeUs: 360 });
    await session.open({ requiredCapabilities: 128 });
    await assert.rejects(streamHarmonic(session, direct, { continuous: true }));
    board.dropStatus = false;
    await session.stop();
    assert.equal(board.armed, false);
    assert.equal(events.some(e => e.event === 'stream-complete'), false);
  });
}
