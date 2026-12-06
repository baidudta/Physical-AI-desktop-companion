import { setTimeout as sleep } from 'node:timers/promises';
import { dogPacket, servoConfig, validateDog } from './hand-policy.mjs';
import { wire } from './wire.mjs';

export const tickMs = 50;
export const neutralPose = Object.freeze([0, 0, 0, 0, 0]);
export const legNames = ['前左 GPIO17', '前右 GPIO18', '后左 GPIO21', '后右 GPIO47'];

export function suspendedSweepPlan() {
  return legNames.flatMap((leg, index) => {
    const forward = [...neutralPose];
    const backward = [...neutralPose];
    forward[index] = -1000;
    backward[index] = 1000;
    return [
      { name: `${leg} 校准中位`, pose: neutralPose, rate: 350, dwell: 500 },
      { name: `${leg} 向前摆名义90度`, pose: forward, rate: 350, dwell: 600 },
      { name: `${leg} 向后连续扫过名义180度`, pose: backward, rate: 350, dwell: 600 },
      { name: `${leg} 回正`, pose: neutralPose, rate: 350, dwell: 700 },
    ];
  });
}

export function diagonalPhases(lift, push) {
  if (![lift, push].every(v => Number.isInteger(v) && v >= 30 && v <= 180)) {
    throw new Error('前摆和后推必须是30到180微秒的整数');
  }
  return [
    { name: 'B组前摆恢复', pose: [0, -lift, -lift, 0, 0], rate: 500, dwell: 100 },
    { name: 'A组后推', pose: [push, -lift, -lift, push, 0], rate: 250, dwell: 100 },
    { name: 'B组回中落脚', pose: [push, 0, 0, push, 0], rate: 200, dwell: 150 },
    { name: 'A组前摆恢复', pose: [-lift, 0, 0, -lift, 0], rate: 500, dwell: 100 },
    { name: 'B组后推', pose: [-lift, push, push, -lift, 0], rate: 250, dwell: 100 },
    { name: 'A组回中落脚', pose: [0, push, push, 0, 0], rate: 200, dwell: 150 },
  ];
}

export function rampDuration(from, to, rate) {
  const distance = Math.max(...to.map((value, i) => Math.abs(value - from[i])));
  return Math.ceil(distance / rate * 1000 / tickMs) * tickMs;
}

export function observationSteps(lift, push, cycles = 1, pauseMs = 3000) {
  if (!Number.isInteger(cycles) || cycles < 1 || cycles > 10 ||
      !Number.isInteger(pauseMs) || pauseMs < 2000 || pauseMs > 3000) {
    throw new Error('观察模式周期数应为1到10，每步停顿应为2000到3000毫秒');
  }
  const phases = diagonalPhases(lift, push);
  const steps = Array.from({ length: cycles }, (_, i) => phases.map(p => ({ ...p, cycle: i + 1 }))).flat();
  steps.push({ ...phases[0], name: '收尾：B组前摆恢复', cycle: null },
    { name: '全部回中', pose: [...neutralPose], rate: 200, cycle: null });
  let previous = [...neutralPose];
  return steps.map((step, index) => {
    const changeUs = step.pose.map((value, i) => value - previous[i]);
    previous = [...step.pose];
    return { ...step, pose: [...step.pose], dwell: pauseMs, changeUs,
      step: index + 1, totalSteps: steps.length, name: `第${index + 1}/${steps.length}步 ${step.name}` };
  });
}

export class PoseSession {
  constructor(config, bridge, { now = () => performance.now(), delay = sleep, log = () => {}, shouldStop = () => false } = {}) {
    this.config = validateDog(config);
    this.bridge = bridge;
    this.now = now;
    this.delay = delay;
    this.log = log;
    this.shouldStop = shouldStop;
    this.current = [...neutralPose];
    this.statusSequence = 0;
    this.listeners = {
      closed: () => { this.failure ??= '串口桥已关闭'; },
      disconnected: () => { this.failure ??= '串口断开'; },
      wire: ({ type, payload: p }) => {
        if (type === wire.emergency) this.failure ??= '实体按键已停车';
        if (type === wire.ready && p.length === 6 && p[0] === 2) {
          const boot = p.readUInt32LE(2);
          if (this.nonce !== undefined && boot !== this.nonce) this.failure ??= '开发板已重启';
          this.board = { boot, caps: p[1], at: this.now() };
          if (this.monitorArmed && !(p[1] & 8)) this.failure ??= '开发板已关闭舵机输出';
        }
        if (type === wire.dogStatus && p.length === 21) {
          this.status = {
            sequence: ++this.statusSequence, at: this.now(), armed: Boolean(p[0] & 1),
            pulses: Array.from({ length: 5 }, (_, i) => p.readUInt16LE(11 + 2 * i)),
            offsets: Array.from({ length: 5 }, (_, i) => p.readInt16LE(1 + 2 * i)),
          };
          if (this.monitorArmed && !this.status.armed) this.failure ??= '开发板已关闭舵机输出';
        }
        if (type === wire.trajectoryStatus && p.length === 20 && p[0] === 1) {
          this.trajectoryStatus = { at: this.now(), count: p[1], active: Boolean(p[2]), index: p[3],
            periodUs: p.readUInt32LE(4), elapsedUs: Number(p.readBigUInt64LE(8)), crc: p.readUInt32LE(16) };
        }
      },
    };
    for (const [event, listener] of Object.entries(this.listeners)) bridge.on(event, listener);
  }

  check() {
    if (this.shouldStop()) this.failure ??= '已收到现场停止请求';
    if (this.failure) throw new Error(this.failure);
    if (this.board && this.now() - this.board.at > 1500) throw new Error('开发板心跳超时');
    if (this.monitorArmed && this.now() - this.status.at > 500) throw new Error('PWM状态回读超时');
  }

  async send(opcode, params) {
    this.check();
    await this.bridge.wire(wire.dog, dogPacket(this.nonce, opcode, params));
    this.check();
  }

  async open({ dwell = 600, requiredCapabilities = 0, requireTrajectory = false, arm = true } = {}) {
    const port = this.config.port;
    for (let attempt = 1; ; attempt++) {
      this.check();
      try {
        await this.bridge.call('open', { port });
        break;
      } catch (error) {
        if (error.code !== 'SERIAL_ACCESS_DENIED') throw error;
        if (attempt === 3) {
          throw new Error(
            `${port} 访问被拒绝。请关闭正在使用该串口的程序（例如伴伴屏幕、跟随控制或串口监视器），再按键重试。`,
            { cause: error },
          );
        }
        await this.delay(attempt * 150);
      }
    }
    const deadline = this.now() + 3500;
    while (!this.board && this.now() < deadline) { this.check(); await this.delay(tickMs); }
    this.check();
    if (!this.board || (this.board.caps & 52) !== 52) throw new Error('需要支持分段姿态和PWM回读的舵机固件');
    if (this.board.caps & 8) throw new Error('开发板正被其他程序控制，请先停车');
    if ((this.board.caps & requiredCapabilities) !== requiredCapabilities) throw new Error('固件未支持所需步态模式，请先更新固件');
    if (this.config.amplitudeUs > 180 && !(this.board.caps & 64)) throw new Error('固件未支持扩大行程，请先更新固件');
    if (requireTrajectory) {
      await this.bridge.wire(wire.trajectoryRequest);
      const trajectoryDeadline = this.now() + 500;
      while (!this.trajectoryStatus && this.now() < trajectoryDeadline) { this.check(); await this.delay(20); }
      if (!this.trajectoryStatus) throw new Error('固件未支持本地轨迹播放，请先更新固件');
    }
    this.nonce = this.board.boot;
    await this.send(1, servoConfig(this.config));
    if (!arm) return;
    await this.send(2);
    await this.move({ name: '启动回中', pose: neutralPose, rate: 500, dwell });
    this.monitorArmed = true;
  }

  async move({ name, pose, rate, dwell }) {
    if (pose.length !== 5 || pose[4] !== 0 || !pose.every(v => Number.isInteger(v) && Math.abs(v) <= this.config.amplitudeUs) ||
        !Number.isFinite(rate) || rate <= 0 || rate > 500 || !Number.isFinite(dwell) || dwell < 0) {
      throw new Error('姿态、速度或停顿超出范围');
    }
    this.check();
    const from = [...this.current];
    const duration = rampDuration(from, pose, rate);
    const started = this.now();
    const arrivalDeadline = started + duration + 500;
    const expected = pose.map((p, i) => this.config.centerUs[i] + this.config.direction[i] * p);
    let requestAt = -Infinity, freshAfter = Infinity, consumed = this.statusSequence;
    let firstMatchAt, confirmedAt;
    this.log({ event: 'phase-start', name, pose: [...pose], rate, rampMs: duration, dwellMs: dwell });
    while (true) {
      this.check();
      const elapsed = this.now() - started;
      const progress = duration ? Math.min(1, elapsed / duration) : 1;
      const bytes = Buffer.alloc(10);
      pose.forEach((value, i) => bytes.writeInt16LE(Math.round(from[i] + (value - from[i]) * progress), i * 2));
      await this.send(4, bytes);
      // Require fresh responses received after the final target was sent.
      if (progress === 1 && freshAfter === Infinity) freshAfter = this.statusSequence;
      if (this.now() >= requestAt) {
        await this.bridge.wire(wire.dogStatusRequest);
        requestAt = this.now() + 100;
      }
      const sample = this.status;
      if (progress === 1 && sample && sample.sequence > freshAfter && sample.sequence > consumed) {
        consumed = sample.sequence;
        if (confirmedAt === undefined) this.log({ event: 'phase-verification', name,
          elapsedMs: this.now() - started, pulses: [...sample.pulses], expectedPulses: expected,
          sampleAgeMs: this.now() - sample.at, firstMatchAt });
        if (!sample.armed) throw new Error('开发板未保持舵机输出');
        const matched = sample.pulses.every((p, i) => Math.abs(p - expected[i]) <= 3);
        if (matched) {
          // Reaching the target and confirming it twice are separate deadlines.
          if (firstMatchAt === undefined && sample.at <= arrivalDeadline) firstMatchAt = sample.at;
          if (firstMatchAt !== undefined && sample.at - firstMatchAt >= 100 &&
              sample.at - firstMatchAt <= 500 && confirmedAt === undefined) {
            confirmedAt = this.now();
            this.log({ event: 'phase-arrived', name, pulses: [...sample.pulses], atMs: this.now() });
          }
        } else {
          if (confirmedAt !== undefined) throw new Error(`${name}保持期间PWM偏离目标`);
          firstMatchAt = undefined;
        }
      }
      if (confirmedAt !== undefined && this.now() - confirmedAt >= dwell) break;
      const verificationDeadline = firstMatchAt === undefined ? arrivalDeadline : firstMatchAt + 500;
      if (confirmedAt === undefined && this.now() >= verificationDeadline) {
        this.log({ event: 'phase-timeout', name, elapsedMs: this.now() - started, rampMs: duration,
          expectedPulses: expected, lastStatus: this.status, firstMatchAt });
        const reason = firstMatchAt === undefined ? '未在预计时间加500ms内到位' : '到位后500ms内未完成双次确认';
        throw new Error(`${name}${reason}（回读${this.status?.pulses.join(',') ?? '缺失'}微秒）`);
      }
      await this.delay(tickMs);
    }
    this.current = [...pose];
    this.log({ event: 'phase-complete', name, elapsedMs: this.now() - started });
  }

  async stop() {
    try {
      if (this.nonce !== undefined) {
        // Stop is permitted even after a fault; never re-arm or force a centering move here.
        this.monitorArmed = false;
        await this.bridge.wire(wire.dog, dogPacket(this.nonce, 0));
        const sequence = this.statusSequence;
        const deadline = this.now() + 500;
        let nextRequest = -Infinity;
        const stopped = () => this.statusSequence > sequence && !this.status.armed && this.status.pulses.every(p => p === 0);
        // A reply from the last holding request may still be in transit. Wait for
        // an actual zero-output reply rather than treating that older reply as failure.
        while (!stopped() && this.now() < deadline) {
          if (this.now() >= nextRequest) {
            await this.bridge.wire(wire.dogStatusRequest);
            nextRequest = this.now() + 100;
          }
          if (!stopped()) await this.delay(25);
        }
        if (!stopped()) {
          throw new Error('未确认PWM已全部关闭: ' + JSON.stringify(this.status));
        }
        this.log({ event: 'stopped', pulses: [...this.status.pulses] });
      }
    } finally {
      for (const [event, listener] of Object.entries(this.listeners)) this.bridge.off(event, listener);
      await this.bridge.close();
    }
  }
}

export async function runDiagonal(config, { cycles = 2, lift = 100, push = 50, checkDirections = false,
  checkAmplitude = 100, checkBothSides = false, checkAngle, checkLeg, stepPauseMs } = {}, bridge, dependencies) {
  const phases = diagonalPhases(lift, push);
  const steps = stepPauseMs === undefined ? undefined : observationSteps(lift, push, cycles, stepPauseMs);
  if (steps && checkDirections) throw new Error('逐步观察模式不能与逐腿诊断同时使用');
  if (!Number.isInteger(cycles) || cycles < 1 || cycles > 10) throw new Error('周期数必须为1到10');
  if (!Number.isInteger(checkAmplitude) || checkAmplitude < (checkAngle === undefined ? 30 : 1) || checkAmplitude > 1000) {
    throw new Error('方向检查脉宽超出范围');
  }
  if (checkAngle !== undefined && (!Number.isInteger(checkAngle) || checkAngle < 1 || checkAngle > 90)) throw new Error('名义诊断角度必须为1到90度');
  if (checkLeg !== undefined && (!Number.isInteger(checkLeg) || checkLeg < 0 || checkLeg > 3)) throw new Error('诊断腿编号无效');
  if (!config.calibrated) throw new Error('请先确认舵机中位校准');
  const session = new PoseSession(config, bridge, dependencies);
  const interrupt = () => { session.failure ??= '已收到停止请求'; };
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  let fault;
  try {
    await session.open({ dwell: stepPauseMs ?? 600 });
    if (checkDirections) {
      for (const [index, name] of legNames.entries()) {
        if (checkLeg !== undefined && index !== checkLeg) continue;
        for (const sign of checkBothSides ? [-1, 1] : [-1]) {
          const levels = checkAngle === undefined ? [checkAmplitude]
            : Array.from({ length: Math.ceil(checkAngle / 15) }, (_, i) => Math.min(checkAngle, (i + 1) * 15));
          for (const level of levels) {
            const pose = [...neutralPose];
            pose[index] = sign * (checkAngle === undefined ? level : Math.round(level / 90 * 1000));
            await session.move({ name: `${name}${sign < 0 ? '前摆，请观察是否抬脚' : '后摆，请观察脚尖轨迹'}（${level}${checkAngle === undefined ? '微秒' : '名义度'}）`,
              pose, rate: 500, dwell: level === levels.at(-1) ? 1800 : 800 });
          }
          await session.move({ name: `${name}回中`, pose: neutralPose, rate: 200, dwell: 800 });
        }
      }
    } else if (steps) {
      for (const step of steps) {
        session.log({ event: 'observation-step', step: step.step, totalSteps: step.totalSteps,
          cycle: step.cycle, changeUs: step.changeUs, targetPose: step.pose, dwellMs: step.dwell });
        await session.move(step);
      }
    } else {
      for (let cycle = 1; cycle <= cycles; cycle++) {
        session.log({ event: 'cycle-start', cycle });
        for (const phase of phases) await session.move(phase);
      }
      // Recover the last pushing pair before lowering both pairs to neutral.
      await session.move(phases[0]);
    }
    if (!steps) await session.move({ name: '结束回中并保持2秒', pose: neutralPose, rate: 200, dwell: 2000 });
  } catch (error) {
    fault = error;
    session.log({ event: 'fault', message: error.message });
  } finally {
    try { await session.stop(); } catch (error) {
      session.log({ event: 'stop-error', message: error.message });
      fault ??= error;
    }
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
  }
  if (fault) throw fault;
}
