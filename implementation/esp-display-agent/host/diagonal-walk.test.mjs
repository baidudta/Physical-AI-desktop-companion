import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { diagonalPhases, observationSteps, PoseSession, rampDuration, runDiagonal } from './diagonal-walk.mjs';
import { crc32 } from './hand-policy.mjs';
import { wire } from './wire.mjs';

const config = { port: 'COM7', python: 'python.exe', camera: 0, mirror: false, calibrated: true,
  centerUs: [1500, 1500, 1500, 1500, 1500], direction: [1, -1, 1, -1, 1],
  amplitudeUs: 140, maxSpeed: 35, targetPalmWidth: .22 };

// Board simulator: actual PWM follows targets at 500us/s and expires without commands.
// The tests use protocol packets, not a mock of the host's phase algorithm.
class Board extends EventEmitter {
  time = 0;
  nonce = 123;
  armed = false;
  expires = 0;
  actual = [1500, 1500, 1500, 1500, 1500];
  targets = [...this.actual];
  packets = [];
  fault = null;
  closed = false;
  ready() {
    const p = Buffer.alloc(6);
    p[0] = 2; p[1] = 117 | (this.armed ? 8 : 0); p.writeUInt32LE(this.nonce, 2);
    this.emit('wire', { type: wire.ready, payload: p });
  }
  async call() { this.ready(); }
  async delay(ms) {
    const end = this.time + ms;
    while (this.time < end) {
      const step = Math.min(10, end - this.time);
      this.time += step;
      if (this.armed && this.time >= this.expires) this.armed = false;
      if (this.armed && this.fault !== 'stuck') this.actual = this.actual.map((v, i) =>
        v + Math.max(-step / 2, Math.min(step / 2, this.targets[i] - v)));
      if (this.time % 1000 === 0) this.ready();
      if (this.pendingStopStatus) {
        this.pendingStopStatus = false;
        this.emit('wire', { type: wire.dogStatus, payload: Buffer.alloc(21) });
      }
    }
  }
  async wire(type, p) {
    if (type === wire.dogStatusRequest) {
      if (this.fault === 'missing-status') return;
      const payload = Buffer.alloc(21);
      if (!this.armed && this.staleStopResponse) {
        this.staleStopResponse = false;
        payload[0] = 1;
        this.actual.forEach((value, i) => payload.writeUInt16LE(Math.round(value) - 1, 11 + i * 2));
        this.pendingStopStatus = true;
        this.emit('wire', { type: wire.dogStatus, payload });
        return;
      }
      payload[0] = this.armed ? 1 : 0;
      this.actual.forEach((value, i) => payload.writeUInt16LE(this.armed ? Math.round(value) - 1 : 0, 11 + i * 2));
      this.emit('wire', { type: wire.dogStatus, payload });
      return;
    }
    assert.equal(type, wire.dog);
    assert.equal(p.readUInt32LE(0), this.nonce);
    assert.equal(p.readUInt32LE(p.length - 4), crc32(p.subarray(0, -4)));
    const op = p[4];
    const pose = op === 4 ? Array.from({ length: 5 }, (_, i) => p.readInt16LE(5 + i * 2)) : undefined;
    this.packets.push({ at: this.time, op, pose, rate: this.phaseRate });
    if (op === 0) this.armed = false;
    if (op === 1) {
      this.centers = Array.from({ length: 5 }, (_, i) => p.readUInt16LE(5 + 2 * i));
      this.signs = Array.from({ length: 5 }, (_, i) => p.readInt8(15 + i));
      this.actual = [...this.centers]; this.targets = [...this.centers];
    }
    if (op === 2) { this.armed = true; this.expires = this.time + 350; }
    if (op === 4) {
      assert.equal(this.armed, true, 'host must not send poses after lease loss');
      this.targets = pose.map((value, i) => this.centers[i] + this.signs[i] * value);
      this.expires = this.time + 350;
      if (this.fault === 'emergency') {
        this.armed = false;
        this.emit('wire', { type: wire.emergency, payload: Buffer.alloc(0) });
      }
      if (this.fault === 'reboot') { this.nonce++; this.armed = false; this.ready(); }
      if (this.fault === 'disconnect') this.emit('disconnected');
    }
  }
  close() { this.closed = true; }
}
function fixture(log = () => {}) {
  const board = new Board();
  return { board, deps: { now: () => board.time, delay: ms => board.delay(ms), log } };
}

test('six phases keep tail centered and use the selected diagonal pairs and rates', () => {
  const phases = diagonalPhases(100, 50);
  assert.deepEqual(phases.map(p => p.pose), [
    [0, -100, -100, 0, 0], [50, -100, -100, 50, 0], [50, 0, 0, 50, 0],
    [-100, 0, 0, -100, 0], [-100, 50, 50, -100, 0], [0, 50, 50, 0, 0],
  ]);
  assert.deepEqual(phases.map(p => p.rate), [500, 250, 200, 500, 250, 200]);
  assert.deepEqual(phases.map(p => p.dwell), [100, 100, 150, 100, 100, 150]);
  assert.equal(rampDuration(phases[5].pose, phases[0].pose, 500), 300);
  assert.throws(() => diagonalPhases(181, 50));
  assert.throws(() => diagonalPhases(100, NaN));
});

for (const [lift, push] of [[100, 50], [140, 70]]) {
  test(`simulated board completes two ${lift}/${push} cycles with bounded ramps and verified stop`, async () => {
    const events = [];
    const { board, deps } = fixture(e => {
      events.push({ time: board.time, ...e });
      if (e.event === 'phase-start') board.phaseRate = e.rate;
    });
    await runDiagonal(config, { cycles: 2, lift, push }, board, deps);
    assert.equal(events.filter(e => e.event === 'cycle-start').length, 2);
    assert.equal(board.packets.filter(p => p.op === 1).length, 1, 'never reconfigure middle during walking');
    assert.equal(board.packets.at(-1).op, 0);
    assert.equal(board.closed, true);
    assert.equal(board.armed, false);
    const poses = board.packets.filter(p => p.pose);
    for (let i = 1; i < poses.length; i++) {
      assert.ok(poses[i].at - poses[i - 1].at <= 100, 'keep lease alive');
      assert.ok(poses[i].pose.every((v, leg) => Math.abs(v - poses[i - 1].pose[leg]) <= 25));
      assert.ok(poses[i].pose.every((v, leg) => Math.abs(v - poses[i - 1].pose[leg]) <=
        Math.ceil(poses[i].rate * (poses[i].at - poses[i - 1].at) / 1000) + 1), 'respect each phase speed');
      assert.equal(poses[i].pose[4], 0);
    }
    const arrived = events.findLast(e => e.event === 'phase-arrived');
    const complete = events.findLast(e => e.event === 'phase-complete');
    assert.ok(complete.time - arrived.time >= 2000, 'hold neutral for full two seconds after verification');
    assert.deepEqual(arrived.pulses, [1499, 1499, 1499, 1499, 1499]);
  });
}

test('direction check exercises exactly one leg at a time and returns all four to neutral', async () => {
  const { board, deps } = fixture();
  await runDiagonal(config, { checkDirections: true }, board, deps);
  const moving = board.packets.filter(p => p.pose?.some(v => v));
  assert.ok(moving.every(p => p.pose.filter(v => v).length === 1));
  assert.deepEqual([...new Set(moving.map(p => p.pose.findIndex(v => v)))], [0, 1, 2, 3]);
  assert.deepEqual(board.packets.at(-2).pose, [0, 0, 0, 0, 0]);
});

for (const fault of ['stuck', 'missing-status', 'emergency', 'reboot', 'disconnect']) {
  test(`${fault} aborts the gait without forcing a centering move or rearming`, async () => {
    let injectedAt;
    const { board, deps } = fixture(e => {
      if (e.event === 'phase-start' && e.name === 'B组前摆恢复') {
        board.fault = fault;
        injectedAt = board.time;
      }
    });
    // A real board rejects the old boot nonce after reboot; stop still must be attempted.
    const originalWire = board.wire.bind(board);
    board.wire = async (type, p) => {
      if (fault === 'reboot' && type === wire.dog && p[4] === 0) {
        board.packets.push({ at: board.time, op: 0 }); board.armed = false; return;
      }
      return originalWire(type, p);
    };
    await assert.rejects(runDiagonal(config, { cycles: 2 }, board, deps));
    assert.ok(board.packets.find(p => p.op === 0).at - injectedAt <= 750, 'issue stop promptly on fault');
    assert.ok(board.time - injectedAt <= 1250, 'allow a bounded extra wait for stop confirmation');
    assert.equal(board.closed, true);
    assert.equal(board.armed, false);
    assert.equal(board.packets.at(-1).op, 0);
    assert.equal(board.packets.filter(p => p.op === 2).length, 1);
    if (['stuck', 'missing-status'].includes(fault)) {
      assert.ok(board.packets.filter(p => p.pose).at(-1).pose.some(v => v !== 0), 'fault must not execute a normal return');
    }
  });
}

test('already armed board is not stopped or taken over', async () => {
  const { board, deps } = fixture();
  board.armed = true;
  await assert.rejects(runDiagonal(config, {}, board, deps), /其他程序/);
  assert.equal(board.packets.length, 0);
  assert.equal(board.closed, true);
});

test('a brief serial access denial is retried before configuring the board', async () => {
  const { board, deps } = fixture();
  const attempts = [];
  board.call = async (command, args) => {
    assert.equal(command, 'open');
    assert.equal(args.port, 'COM7');
    assert.equal(board.packets.length, 0);
    attempts.push(board.time);
    if (attempts.length < 3) throw Object.assign(new Error('access denied'), { code: 'SERIAL_ACCESS_DENIED' });
    board.ready();
  };
  await runDiagonal(config, { cycles: 1 }, board, deps);
  assert.deepEqual(attempts, [0, 150, 450]);
  assert.equal(board.armed, false);
});

for (const outcome of ['persistent denial', 'stop during retry', 'other open error']) {
  test(`${outcome} leaves the board untouched and closes the bridge`, async () => {
    const { board, deps } = fixture();
    let attempts = 0;
    board.call = async () => {
      attempts++;
      throw Object.assign(new Error('open failed'), {
        code: outcome === 'other open error' ? 'INVALID_PORT' : 'SERIAL_ACCESS_DENIED',
      });
    };
    const session = new PoseSession(config, board, {
      ...deps, shouldStop: () => outcome === 'stop during retry' && board.time >= 150,
    });
    try {
      const expected = {
        'persistent denial': /COM7.*关闭正在使用/,
        'stop during retry': /停止请求/,
        'other open error': /open failed/,
      };
      await assert.rejects(session.open(), expected[outcome]);
    } finally {
      await session.stop();
    }
    assert.equal(attempts, outcome === 'persistent denial' ? 3 : 1);
    assert.deepEqual(board.packets, []);
    assert.equal(board.closed, true);
  });
}

test('a finished pose session waits for the bridge to release its port', async () => {
  const { board, deps } = fixture();
  let release, closing;
  const closeStarted = new Promise(resolve => { closing = resolve; });
  board.close = () => {
    closing();
    return new Promise(resolve => { release = resolve; });
  };
  let completed = false;
  const session = new PoseSession(config, board, deps);
  await session.open();
  const finished = session.stop().then(() => { completed = true; });
  await closeStarted;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(board.armed, false);
  assert.equal(completed, false);
  release();
  await finished;
  assert.equal(completed, true);
});

test('invalid pose is rejected before output', async () => {
  const { board, deps } = fixture();
  const session = new PoseSession(config, board, deps);
  await session.open();
  const count = board.packets.length;
  await assert.rejects(session.move({ name: 'invalid', pose: [0, 0, 0, 0, 1], rate: 500, dwell: 0 }));
  assert.equal(board.packets.length, count);
  await session.stop();
});

test('a late armed reply after stop does not mask the following zero-output confirmation', async () => {
  const { board, deps } = fixture();
  board.staleStopResponse = true;
  await runDiagonal(config, { cycles: 1 }, board, deps);
  assert.equal(board.armed, false);
  assert.equal(board.pendingStopStatus, false);
  assert.equal(board.closed, true);
});

test('maximum software diagnostic moves each leg both ways, one at a time, and centers between sides', async () => {
  const events = [];
  const { board, deps } = fixture(e => events.push(e));
  await runDiagonal({ ...config, amplitudeUs: 180 },
    { checkDirections: true, checkAmplitude: 180, checkBothSides: true }, board, deps);
  const targets = events.filter(e => e.event === 'phase-start' && e.pose.some(v => v));
  assert.equal(targets.length, 8);
  targets.forEach((phase, i) => {
    assert.equal(phase.pose.filter(v => v).length, 1);
    assert.equal(phase.pose[Math.floor(i / 2)], i % 2 ? 180 : -180);
  });
  const sequence = events.filter(e => e.event === 'phase-complete');
  assert.equal(sequence.filter(e => e.name.endsWith('回中')).length, 9);
  assert.equal(board.armed, false);
});

test('nominal 90 degree diagnostic ramps one selected leg in 15 degree increments to both endpoints', async () => {
  const events = [];
  const { board, deps } = fixture(e => events.push(e));
  await runDiagonal({ ...config, amplitudeUs: 1000 },
    { checkDirections: true, checkAngle: 90, checkAmplitude: 1000, checkLeg: 0, checkBothSides: true }, board, deps);
  const targets = events.filter(e => e.event === 'phase-start' && e.pose.some(v => v));
  assert.deepEqual(targets.map(e => e.pose[0]), [-167, -333, -500, -667, -833, -1000, 167, 333, 500, 667, 833, 1000]);
  assert.ok(targets.every(e => e.pose.slice(1).every(v => v === 0)));
  const arrived = events.filter(e => e.event === 'phase-arrived').flatMap(e => e.pulses);
  assert.ok(arrived.includes(499) && arrived.includes(2499));
  assert.equal(board.armed, false);
});

test('wide diagnostic refuses older firmware before configuring or arming', async () => {
  const { board, deps } = fixture();
  board.ready = function () {
    const p = Buffer.from([2, 53, 123, 0, 0, 0]);
    this.emit('wire', { type: wire.ready, payload: p });
  };
  await assert.rejects(runDiagonal({ ...config, amplitudeUs: 1000 }, { checkDirections: true }, board, deps), /更新固件/);
  assert.equal(board.packets.length, 0);
  assert.equal(board.closed, true);
});

test('observation plan exposes all six gait steps and both ending moves with true transition distances', () => {
  const steps = observationSteps(100, 70, 1, 3000);
  assert.equal(steps.length, 8);
  assert.deepEqual(steps.map(s => s.changeUs), [
    [0, -100, -100, 0, 0], [70, 0, 0, 70, 0], [0, 100, 100, 0, 0],
    [-170, 0, 0, -170, 0], [0, 70, 70, 0, 0], [100, 0, 0, 100, 0],
    [0, -170, -170, 0, 0], [0, 100, 100, 0, 0],
  ]);
  assert.ok(steps.every(s => s.dwell === 3000 && s.totalSteps === 8));
  assert.deepEqual(steps.at(-1).pose, [0, 0, 0, 0, 0]);
  assert.equal(observationSteps(100, 70, 2, 2000).length, 14);
  assert.throws(() => observationSteps(100, 70, 1, 1999));
  assert.throws(() => observationSteps(100, 70, 1, 3001));
});

test('every observation step holds its reached pose for three seconds while renewing the lease', async () => {
  const events = [];
  const { board, deps } = fixture(e => events.push({ time: board.time, ...e }));
  await runDiagonal(config, { cycles: 1, lift: 100, push: 70, stepPauseMs: 3000 }, board, deps);
  const steps = events.filter(e => e.event === 'observation-step');
  assert.equal(steps.length, 8);
  const phases = events.filter(e => e.event === 'phase-complete' && /^第/.test(e.name));
  assert.equal(phases.length, 8, 'no hidden ending move');
  for (const phase of phases) {
    const arrival = events.find(e => e.event === 'phase-arrived' && e.name === phase.name);
    assert.ok(phase.time - arrival.time >= 3000);
  }
  const poses = board.packets.filter(p => p.pose);
  for (let i = 1; i < poses.length; i++) assert.ok(poses[i].at - poses[i - 1].at <= 100);
  assert.deepEqual(poses.at(-1).pose, [0, 0, 0, 0, 0]);
  assert.equal(board.armed, false);
});

test('a live stop request during observation dwell stops output without advancing to the next step', async () => {
  let cancel = false, requestedAt;
  const events = [];
  const { board, deps } = fixture(e => {
    events.push(e);
    if (e.event === 'phase-arrived' && e.name.startsWith('第1/')) { cancel = true; requestedAt = board.time; }
  });
  deps.shouldStop = () => cancel;
  await assert.rejects(runDiagonal(config, { cycles: 1, lift: 100, push: 70, stepPauseMs: 3000 }, board, deps), /停止请求/);
  assert.equal(events.filter(e => e.event === 'observation-step').length, 1);
  assert.ok(board.packets.find(p => p.op === 0).at - requestedAt <= 50);
  assert.equal(board.armed, false);
});

test('a timely first matching sample gets a bounded window for the second confirmation', async () => {
  const { board, deps } = fixture();
  const session = new PoseSession(config, board, deps);
  await session.open();
  const start = board.time;
  const realWire = board.wire.bind(board);
  let delayed = true;
  board.wire = async (type, payload) => {
    if (delayed && type === wire.dogStatusRequest) {
      await board.delay(90);
      const p = Buffer.alloc(21); p[0] = 1;
      const values = board.time - start >= 600 ? [1399, 1499, 1499, 1499, 1499] : [1499, 1499, 1499, 1499, 1499];
      values.forEach((v, i) => p.writeUInt16LE(v, 11 + i * 2));
      board.emit('wire', { type: wire.dogStatus, payload: p });
      return;
    }
    return realWire(type, payload);
  };
  // Ramp is 200ms; first match at 660ms is within 200+500ms, second at
  // 850ms is later than that movement deadline but within the confirmation window.
  await session.move({ name: 'delayed confirmation', pose: [-100, 0, 0, 0, 0], rate: 500, dwell: 0 });
  assert.equal(board.time - start, 850);
  delayed = false;
  await session.stop();
  assert.equal(board.armed, false);
});
