// Legacy motion slews by 500 µs/s; capability bit 128 permits direct gait poses.
// Wide-range diagnostics require capability bit 64.
export const centerSettleMs = 600;
export const neutralMotion = Buffer.from([0, 0]);

export function crc32(bytes) {
  let value = 0xffffffff;
  for (const byte of bytes) {
    value ^= byte;
    for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (0xedb88320 & -(value & 1));
  }
  return (value ^ 0xffffffff) >>> 0;
}

export function dogPacket(nonce, opcode, params = Buffer.alloc(0)) {
  const body = Buffer.alloc(5 + params.length);
  body.writeUInt32LE(nonce);
  body[4] = opcode;
  params.copy(body, 5);
  const check = Buffer.alloc(4);
  check.writeUInt32LE(crc32(body));
  return Buffer.concat([body, check]);
}

export function validateDog(config) {
  if (!/^COM[1-9]\d*$/i.test(config.port || '') || !Number.isInteger(config.camera) ||
      config.camera < 0 || config.camera > 9 || typeof config.python !== 'string' ||
      typeof config.calibrated !== 'boolean' || typeof config.mirror !== 'boolean') throw new Error('机器狗配置无效');
  if (!Array.isArray(config.centerUs) || config.centerUs.length !== 5 ||
      config.centerUs.some(value => !Number.isInteger(value) || value < 1200 || value > 1800) ||
      !Array.isArray(config.direction) || config.direction.length !== 5 ||
      config.direction.some(value => ![1, -1].includes(value))) throw new Error('需要校准五个舵机的中位和方向');
  if (!Number.isInteger(config.amplitudeUs) || config.amplitudeUs < 30 || config.amplitudeUs > 1000 ||
      config.centerUs.some(value => value - config.amplitudeUs < 500 || value + config.amplitudeUs > 2500) ||
      !Number.isInteger(config.maxSpeed) || config.maxSpeed < 1 || config.maxSpeed > 50 ||
      !Number.isFinite(config.targetPalmWidth) || config.targetPalmWidth < 0.12 || config.targetPalmWidth > 0.4) {
    throw new Error('步幅、速度或目标手掌大小超出范围');
  }
  return config;
}

export function servoConfig(config) {
  const bytes = Buffer.alloc(17);
  config.centerUs.forEach((value, i) => bytes.writeUInt16LE(value, 2 * i));
  config.direction.forEach((value, i) => bytes.writeInt8(value, 10 + i));
  bytes.writeUInt16LE(config.amplitudeUs, 15);
  return bytes;
}

export function handMotion(hand, ageMs, config) {
  if (!hand || hand.type !== 'hand' || hand.count !== 1 || !Number.isFinite(ageMs) ||
      ageMs < 0 || ageMs > 250 || !Number.isFinite(hand.age_ms) || hand.age_ms < 0 || hand.age_ms > 200 ||
      !Number.isFinite(hand.x) || hand.x < 0 || hand.x > 1 ||
      !Number.isFinite(hand.width) || hand.width < 0.05 || hand.width > 0.7 ||
      !Number.isFinite(hand.confidence) || hand.confidence < 0.75) {
    return { forward: 0, turn: 0, valid: false, label: '等待单只手掌' };
  }
  const x = config.mirror ? 1 - hand.x : hand.x;
  const turn = Math.abs(x - 0.5) <= 0.12 ? 0 : Math.round(Math.sign(x - 0.5) * config.maxSpeed);
  const distance = config.targetPalmWidth - hand.width;
  const forward = turn || Math.abs(distance) <= 0.04 ? 0 : Math.round(Math.sign(distance) * config.maxSpeed);
  return { forward, turn, valid: true,
    label: turn < 0 ? '向左转' : turn > 0 ? '向右转' : forward > 0 ? '向前跟随' : forward < 0 ? '向后退' : '站立等待' };
}

export function dogIntent(text) {
  const command = text.replace(/[\s，。！？,.!?]/gu, '');
  if (['跟随', '开始跟随', '跟着我的手', '跟着我'].includes(command)) return 'follow';
  if (['停', '停下', '停止', '停止跟随', '站住'].includes(command)) return 'stop';
  return null;
}
