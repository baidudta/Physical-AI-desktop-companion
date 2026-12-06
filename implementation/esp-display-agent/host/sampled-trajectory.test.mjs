import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { compileTrajectory, trajectoryPose, encodeTrajectory, uploadTrajectory, streamSampled,
  halfSpeedTrajectory, twoThirdsTrajectory } from './sampled-trajectory.mjs';
import { crc32 } from './hand-policy.mjs';
import { wire } from './wire.mjs';

const source = JSON.parse(await readFile(new URL('../../机器狗_Windows真机操控交接/one_cycle_angles.json', import.meta.url), 'utf8'));
const mapping = { usPerDegree: [1000 / 90, 1000 / 90, 1000 / 90, 1000 / 90] };
const profile = compileTrajectory(source, mapping);

test('all 25 targets are absolute degree offsets, mapped in FL/FR/RL/RR order without using actual positions', () => {
  assert.equal(profile.frames.length, 25); assert.equal(profile.periodUs, 490194);
  for (let frame = 0; frame < 25; frame++) for (let leg = 0; leg < 4; leg++) {
    assert.equal(profile.frames[frame][leg], Math.round(source.frames[frame].target_deg[leg] * 1000 / 90));
  }
  const changedActual = structuredClone(source); changedActual.frames.forEach(f => f.actual_deg.fill(80));
  assert.deepEqual(compileTrajectory(changedActual, mapping).frames, profile.frames);
  assert.deepEqual(profile.limits, [512, 513, 606, 607, 0]);
  assert.ok(profile.frames.every(frame => frame[4] === 0));
});

test('period is not rounded to 25 frames: hold last frame across the boundary until the next original tick', () => {
  assert.deepEqual(trajectoryPose(480000, profile), profile.frames[24]);
  assert.deepEqual(trajectoryPose(490194, profile), profile.frames[24]);
  assert.deepEqual(trajectoryPose(499999, profile), profile.frames[24]);
  assert.deepEqual(trajectoryPose(500000, profile), profile.frames[0]);
  assert.deepEqual(trajectoryPose(1000000, profile), profile.frames[0]);
  assert.deepEqual(trajectoryPose(1500000, profile), profile.frames[1]);
});

test('wrong leg order, units/reference, nonfinite angles, oversized pulses and irregular timing are rejected', () => {
  for (const edit of [s => s.leg_order.reverse(), s => s.zero_reference = 'incremental radians',
    s => s.frames[1].t_ms = 25, s => s.frames[2].target_deg[0] = NaN,
    s => s.frames[2].target_deg[0] = 91, s => s.frames.pop(), s => s.period_ms = 500]) {
    const changed = structuredClone(source); edit(changed);
    assert.throws(() => compileTrajectory(changed, mapping));
  }
  assert.throws(() => compileTrajectory(source, { usPerDegree: [25, 25, 25, 25] }), /行程/);
});

test('half speed keeps the gait targets and fits the existing board protocol', () => {
  const previous = twoThirdsTrajectory(profile);
  const slower = halfSpeedTrajectory(previous);
  const packet = encodeTrajectory(slower);
  assert.equal(slower.frequencyHz, previous.frequencyHz / 2);
  assert.deepEqual(slower.limits, previous.limits);
  assert.equal(packet.readUInt32LE(0), previous.periodUs * 2);
  assert.equal(packet.readUInt32LE(4), 30000);
  assert.equal(packet[8], 50);
  assert.ok((packet[8] - 1) * slower.tickUs < slower.periodUs && packet[8] * slower.tickUs >= slower.periodUs);
  for (let time = 0; time < slower.periodUs; time += slower.tickUs) {
    assert.deepEqual(trajectoryPose(time, slower), trajectoryPose(time / 2, previous));
  }
});

class Session {
  time = 0; started = 0; duration = 0; failure = null; moves = []; commands = [];
  current = [0, 0, 0, 0, 0]; active = false; loaded = null;
  config = { amplitudeUs: 607, centerUs: [1500, 1500, 1500, 1500, 1500], direction: [1, -1, 1, -1, 1] };
  statusSequence = 0; events = [];
  now = () => this.time;
  delay = async ms => { this.time += ms; };
  check = () => { if (this.failure) throw new Error(this.failure); };
  log = e => { this.events.push(e); if (e.event === 'stream-frame') this.onFrame?.(e); };
  bridge = { wire: async type => {
    if (type === wire.trajectoryRequest && !this.dropInfo) {
      let elapsed = this.active ? (this.time - this.started) * 1000 : this.elapsed ?? 0;
      if (this.duration && elapsed >= this.duration) { elapsed = this.duration; this.active = false; }
      this.elapsed = elapsed;
      this.trajectoryStatus = { at: this.time, count: this.loaded ? 25 : 0, active: this.active,
        index: 0, periodUs: profile.periodUs, elapsedUs: elapsed, crc: this.badCrc ? 0 : crc32(this.loaded) };
    }
    if (type === wire.dogStatusRequest) {
      const offsets = this.active ? trajectoryPose((this.time - this.started) * 1000, profile) : this.current;
      this.status = { offsets, armed: true, pulses: offsets.map((q, leg) => 1500 + this.config.direction[leg] * q) };
      this.statusSequence++;
    }
  }};
  async send(op, data) {
    this.check(); this.commands.push(op);
    if (op === 6) this.loaded = data;
    if (op === 7) { this.active = true; this.started = this.time; this.duration = data?.readUInt32LE(0) ?? 0; }
    if (op === 9) { this.current = trajectoryPose(Math.max(0, (this.time - this.started) * 1000 - 1), profile); this.active = false; }
  }
  async move(phase) { this.moves.push(phase); this.current = phase.pose; }
}

test('table encoding and device CRC acknowledgment agree, and a mismatch prevents start', async () => {
  const bytes = encodeTrajectory(profile);
  assert.equal(bytes.length, 209); assert.equal(bytes[8], 25);
  assert.equal(bytes.readUInt32LE(0), 490194); assert.equal(bytes.readUInt32LE(4), 20000);
  const session = new Session(); session.badCrc = true;
  await assert.rejects(uploadTrajectory(session, profile), /CRC/);
  assert.deepEqual(session.commands, [6]);
  const narrow = new Session(); narrow.config.amplitudeUs = 360;
  await assert.rejects(uploadTrajectory(narrow, profile), /行程/);
  assert.equal(narrow.commands.length, 0);
});

test('finite replay delegates exact one-cycle duration to the board, then freezes before returning', async () => {
  const session = new Session();
  const result = await streamSampled(session, profile, { continuous: false });
  assert.equal(session.duration, 490194); assert.equal(result.elapsedMs, 490.194);
  assert.equal(session.commands.filter(op => op === 7).length, 1);
  assert.equal(session.commands.at(-1), 9); assert.equal(session.active, false);
  assert.deepEqual(session.moves[0].pose, profile.frames[0]);
});

test('30-second playback uses the board timer and rejects durations above the firmware limit', async () => {
  const session = new Session();
  const result = await streamSampled(session, profile, { continuous: false, durationUs: 30_000_000 });
  assert.equal(session.duration, 30_000_000);
  assert.equal(result.elapsedMs, 30_000);
  const rejected = new Session();
  await assert.rejects(streamSampled(rejected, profile, { continuous: false, durationUs: 30_000_001 }), /时长/);
  assert.equal(rejected.commands.length, 0);
});

test('continuous playback has no duration and holds on operator stop without taking over trajectory timing', async () => {
  const session = new Session();
  await streamSampled(session, profile, { shouldFinish: () => session.time >= 2600 });
  assert.equal(session.duration, 0); assert.equal(session.commands.at(-1), 9);
  assert.ok(session.events.some(e => e.event === 'stream-frame' && e.timeMs > 1600));
  assert.equal(session.commands.includes(5), false);
});

for (const fault of ['emergency', 'late-heartbeat', 'missing-info']) {
  test(`sampled playback propagates ${fault} without a forced centering motion`, async () => {
    const session = new Session();
    session.onFrame = () => {
      if (fault === 'emergency') session.failure = '实体按键已停车';
      if (fault === 'late-heartbeat') session.time += 250;
      if (fault === 'missing-info') session.dropInfo = true;
    };
    await assert.rejects(streamSampled(session, profile));
    assert.equal(session.commands.includes(9), false);
    assert.equal(session.moves.length, 1);
  });
}
