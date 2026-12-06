import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { Bridge } from './bridge.mjs';
import { centerSettleMs, dogPacket, neutralMotion, servoConfig, validateDog } from './hand-policy.mjs';
import { wire } from './wire.mjs';
import { diagonalPhases, observationSteps, runDiagonal } from './diagonal-walk.mjs';

const cycleMs = 900;
const intervalMs = 75;
const poseControl = 16;
const minimumStepMs = 240;

// Front left, front right, rear left, rear right.
function stagedPoses(amplitude) {
  return [
    [0, -1, -1, 0],
    [1, -1, -1, 1],
    [1, 0, 0, 1],
    [0, 0, 0, 0],
    [-1, 0, 0, -1],
    [-1, 1, 1, -1],
    [0, 1, 1, 0],
    [0, 0, 0, 0],
  ].map(pose => pose.map(offset => offset * amplitude));
}

async function walk(config, cycles, swingPercent, staged) {
  if (!config.calibrated) throw new Error('配置仍标为待校准，请先核对五个舵机的中位、方向和行程。');

  const bridge = new Bridge();
  let board, nonce, stopReason;
  const interrupt = () => { stopReason ??= '已收到停止请求'; };
  const connectionLost = () => { stopReason ??= '开发板通信已断开'; };
  bridge.on('disconnected', connectionLost);
  bridge.on('closed', connectionLost);
  bridge.on('wire', ({ type, payload }) => {
    if (type === wire.emergency) stopReason ??= '实体按键已停车';
    if (type !== wire.ready || payload.length !== 6 || payload[0] !== 2) return;
    const boot = payload.readUInt32LE(2);
    if (nonce !== undefined && boot !== nonce) stopReason ??= '开发板已重启';
    board = { boot, caps: payload[1], at: performance.now() };
  });
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);

  const send = (opcode, params) => bridge.wire(wire.dog, dogPacket(nonce, opcode, params));
  const checkStopped = () => {
    if (stopReason) throw new Error(stopReason);
  };
  const checkArmed = () => {
    checkStopped();
    if (!(board.caps & 8) || performance.now() - board.at > 1500) {
      throw new Error('开发板已停车或响应超时。');
    }
  };
  async function hold(opcode, params, durationMs) {
    const end = performance.now() + durationMs;
    while (performance.now() < end) {
      checkArmed();
      await send(opcode, params);
      await delay(intervalMs);
    }
  }
  try {
    await bridge.call('open', { port: config.port });
    const readyBy = performance.now() + 3500;
    while (!board && performance.now() < readyBy) {
      checkStopped();
      await delay(intervalMs);
    }
    checkStopped();
    if (!board || !(board.caps & 4)) throw new Error(`${config.port} 未报告舵机控制就绪。`);
    if (board.caps & 8) throw new Error('开发板正在控制舵机，请先停车。');
    if (staged && !(board.caps & poseControl)) throw new Error('开发板固件尚不支持分段步态。');

    nonce = board.boot;
    await send(1, servoConfig(config));
    checkStopped();
    await send(2);

    const centerUntil = performance.now() + centerSettleMs;
    const armedBy = centerUntil + 1100;
    while (performance.now() < centerUntil || (!(board.caps & 8) && performance.now() < armedBy)) {
      checkStopped();
      await send(3, neutralMotion);
      await delay(intervalMs);
    }
    checkStopped();
    if (!(board.caps & 8)) throw new Error('开发板未确认舵机已启用。');

    if (staged) {
      const amplitude = Math.round(config.amplitudeUs * swingPercent / 100);
      const poses = stagedPoses(amplitude);
      let previous = [0, 0, 0, 0];
      async function holdPose(pose) {
        const bytes = Buffer.alloc(10);
        pose.forEach((offset, index) => bytes.writeInt16LE(offset, index * 2));
        const change = Math.max(...pose.map((offset, index) => Math.abs(offset - previous[index])));
        // The firmware needs 2 ms per µs of target change at its maximum slew rate.
        await hold(4, bytes, Math.max(minimumStepMs, change * 2 + 60));
        previous = pose;
      }
      const description = `摆幅 ±${amplitude} 微秒`;
      console.log(`开始分段前进，共 ${cycles} 个周期，${description}。`);
      for (let cycle = 0; cycle < cycles; cycle++) {
        for (const pose of poses) await holdPose(pose);
      }
    } else {
      const forward = Buffer.from([swingPercent, 0]);
      const durationMs = cycles * cycleMs;
      console.log(`开始以 ${swingPercent}% 摆幅前进，约 ${(durationMs / 1000).toFixed(1)} 秒后回中位。`);
      await hold(3, forward, durationMs);
    }
    await hold(3, neutralMotion, centerSettleMs);
    checkArmed();
  } finally {
    try {
      if (nonce !== undefined) await send(0);
    } finally {
      process.off('SIGINT', interrupt);
      process.off('SIGTERM', interrupt);
      bridge.close();
    }
  }
  console.log('已发送回中和停车指令。');
}

async function main() {
  const { values, positionals: [cyclesArg = '2', ...extra] } = parseArgs({
    allowPositionals: true,
    options: {
      'full-swing': { type: 'boolean' },
      'swing-percent': { type: 'string' },
      staged: { type: 'boolean' },
      'lift-us': { type: 'string' },
      'push-us': { type: 'string' },
      'check-directions': { type: 'boolean' },
      'check-amplitude-us': { type: 'string' },
      'check-both-sides': { type: 'boolean' },
      'check-angle-deg': { type: 'string' },
      'check-leg': { type: 'string' },
      'dry-run': { type: 'boolean' },
      'step-pause-ms': { type: 'string' },
    },
  });
  if (!/^(?:[1-9]|10)$/.test(cyclesArg) || extra.length) throw new Error('摆动周期数必须是 1 到 10，默认 2。');
  const requested = values['swing-percent'];
  if (requested !== undefined && (!/^(?:[1-9][0-9]?|100)$/.test(requested) || values['full-swing'])) {
    throw new Error('摆幅百分比必须是 1 到 100 的整数，且不能和 --full-swing 一起使用。');
  }
  const [lift, push] = [values['lift-us'], values['push-us']];
  let stroke;
  if (lift !== undefined || push !== undefined) {
    if (!values.staged || requested !== undefined || values['full-swing'] ||
        ![lift, push].every(value => value && /^\d{2,3}$/.test(value) && Number(value) >= 30 && Number(value) <= 180)) {
      throw new Error('请同时使用 --staged、--lift-us 和 --push-us，前摆和后推各为 30 到 180 微秒。');
    }
    stroke = { lift: Number(lift), push: Number(push) };
  }
  const raw = await readFile(new URL('../dog.json', import.meta.url), 'utf8');
  const config = validateDog(JSON.parse(raw.replace(/^\uFEFF/, '')));
  const pause = values['step-pause-ms'];
  if (pause !== undefined && (!/^\d{4}$/.test(pause) || Number(pause) < 2000 || Number(pause) > 3000 || !stroke || values['check-directions'])) {
    throw new Error('--step-pause-ms需要--staged及前摆/后推参数，范围为2000到3000毫秒');
  }
  if (values['check-directions'] && (stroke || requested !== undefined || values['full-swing'])) {
    throw new Error('--check-directions不能与步幅参数同时使用');
  }
  const checkAmplitude = values['check-amplitude-us'] ?? '100';
  if (!/^\d{2,4}$/.test(checkAmplitude) || Number(checkAmplitude) < 30 || Number(checkAmplitude) > 1000) {
    throw new Error('方向检查幅度必须为30到1000微秒');
  }
  const checkAngle = values['check-angle-deg'];
  if (checkAngle !== undefined && (!/^[1-9]\d?$/.test(checkAngle) || Number(checkAngle) > 90 || values['check-amplitude-us'] !== undefined)) {
    throw new Error('--check-angle-deg必须为1到90，且不能同时设置--check-amplitude-us');
  }
  const legs = ['front-left', 'front-right', 'rear-left', 'rear-right'];
  const checkLeg = values['check-leg'];
  if (checkLeg !== undefined && !legs.includes(checkLeg)) throw new Error('--check-leg应为' + legs.join('/'));
  if (!values['check-directions'] && (values['check-amplitude-us'] !== undefined || values['check-both-sides'] || checkAngle !== undefined || checkLeg !== undefined)) {
    throw new Error('诊断范围和单腿参数需要--check-directions');
  }
  if (values['dry-run'] && !stroke && !values['check-directions']) {
    throw new Error('--dry-run请配合--staged --lift-us/--push-us，或--check-directions');
  }
  if (stroke || values['check-directions']) {
    if (!config.calibrated) throw new Error('请先确认舵机中位校准');
    const options = { cycles: Number(cyclesArg), lift: stroke?.lift ?? 100, push: stroke?.push ?? 50,
      checkDirections: Boolean(values['check-directions']),
      checkAmplitude: checkAngle === undefined ? Number(checkAmplitude) : Math.round(Number(checkAngle) / 90 * 1000),
      checkAngle: checkAngle === undefined ? undefined : Number(checkAngle),
      checkLeg: checkLeg === undefined ? undefined : legs.indexOf(checkLeg),
      stepPauseMs: pause === undefined ? undefined : Number(pause),
      checkBothSides: Boolean(values['check-both-sides']) };
    const phases = diagonalPhases(options.lift, options.push);
    const steps = options.stepPauseMs === undefined ? undefined
      : observationSteps(options.lift, options.push, options.cycles, options.stepPauseMs);
    if (values['dry-run']) {
      console.log(JSON.stringify({ options, centerUs: config.centerUs, direction: config.direction,
        phases, steps: steps?.map(step => ({ ...step,
          targetPulsesUs: step.pose.map((p, i) => config.centerUs[i] + config.direction[i] * p) })),
        tickMs: 50, arrivalToleranceUs: 3, arrivalSamples: '两次匹配回读间隔至少100ms',
        arrivalTimeoutMarginMs: 500, confirmationTimeoutMs: 500,
        finalCenterHoldMs: options.stepPauseMs ?? 2000, hardwareOpened: false }, null, 2));
      return;
    }
    const testConfig = { ...config, amplitudeUs: Math.max(config.amplitudeUs,
      ...(options.checkDirections ? [options.checkAmplitude] : [options.lift, options.push])) };
    const record = { startedAt: new Date().toISOString(), options, config: testConfig,
      result: 'running', physicalObservation: null, stepObservations: [], events: [] };
    const folder = new URL('../.data/walk-tests/', import.meta.url);
    await mkdir(folder, { recursive: true });
    const recordPath = new URL(`${record.startedAt.replace(/[:.]/g, '-')}.json`, folder);
    const stopPath = new URL(`${recordPath.href}.stop`);
    await writeFile(recordPath, JSON.stringify(record, null, 2));
    console.log(`测试记录：${fileURLToPath(recordPath)}`);
    try {
      console.log(options.checkDirections ? `架空方向检查：${checkLeg ?? '前左→前右→后左→后右'}，${options.checkBothSides ? '双向' : '前摆'}${options.checkAmplitude}微秒${checkAngle === undefined ? '' : `（名义${checkAngle}度，逐15度递增）`}，每侧偏转后回中。`
        : `对角直走：${options.cycles}周期，前摆${options.lift}微秒、后推${options.push}微秒。`);
      if (steps) console.log(`观察模式：准备归中后，共${steps.length}个动作，每步到位后保持${options.stepPauseMs / 1000}秒。`);
      await runDiagonal(testConfig, options, new Bridge(), { shouldStop: () => existsSync(stopPath), log(event) {
        record.events.push({ at: new Date().toISOString(), ...event });
        if (event.event === 'phase-start') console.log(event.name);
        if (event.event === 'phase-arrived') console.log(`  PWM到位：${event.pulses.join(', ')} µs`);
        if (steps && event.event === 'phase-arrived') console.log(`  保持${options.stepPauseMs / 1000}秒，请记录。`);
      } });
      record.result = 'controller-complete-awaiting-observation';
      console.log(`已核对回中、保持${(options.stepPauseMs ?? 2000) / 1000}秒及关闭输出；实物动作与前进距离等待现场确认。`);
    } catch (error) {
      record.result = 'failed';
      record.error = error.message;
      throw error;
    } finally {
      record.finishedAt = new Date().toISOString();
      await writeFile(recordPath, JSON.stringify(record, null, 2));
    }
    return;
  }
  const swingPercent = requested !== undefined ? Number(requested)
    : values['full-swing'] ? 100 : Math.min(config.maxSpeed, 25);
  await walk(config, Number(cyclesArg), swingPercent, Boolean(values.staged));
}
main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
