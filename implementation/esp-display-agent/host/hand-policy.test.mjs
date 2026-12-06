import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { crc32, dogPacket, handMotion, dogIntent, servoConfig, validateDog } from './hand-policy.mjs';

const config = validateDog(JSON.parse(await readFile(new URL('../dog.example.json', import.meta.url), 'utf8')));
const hand = { type: 'hand', count: 1, x: 0.5, width: 0.22, confidence: 0.95, age_ms: 10 };
test('one visible hand drives bounded translation and turn priority', () => {
  assert.equal(handMotion(hand, 30, config).forward, 0);
  assert.equal(handMotion({ ...hand, width: 0.13 }, 30, config).forward, config.maxSpeed);
  assert.equal(handMotion({ ...hand, width: 0.35 }, 30, config).forward, -config.maxSpeed);
  assert.deepEqual(handMotion({ ...hand, x: 0.8, width: 0.13 }, 30, config),
    { valid: true, forward: 0, turn: config.maxSpeed, label: '向右转' });
  assert.equal(handMotion({ ...hand, x: 0.8 }, 30, { ...config, mirror: true }).turn, -config.maxSpeed);
});
test('lost, multiple, malformed and stale hands all stop', () => {
  for (const invalid of [null, { ...hand, count: 0 }, { ...hand, count: 2 },
    { ...hand, x: NaN }, { ...hand, width: -1 }, { ...hand, age_ms: 300 },
    { ...hand, confidence: 0.3 }]) {
    const result = handMotion(invalid, 30, config);
    assert.equal(result.valid, false);
    assert.equal(result.forward, 0);
    assert.equal(result.turn, 0);
  }
  assert.equal(handMotion(hand, 251, config).valid, false);
});
test('only explicit follow and stop phrases are accepted after voice confirmation', () => {
  assert.equal(dogIntent('开始跟随。'), 'follow');
  assert.equal(dogIntent('停下！'), 'stop');
  assert.equal(dogIntent('向前走到桌边'), null);
});
test('motor packets bind to boot nonce, use CRC32 and validate calibration limits', () => {
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926);
  const parameters = servoConfig(config);
  const packet = dogPacket(0x12345678, 1, parameters);
  assert.equal(packet.length, 26);
  assert.equal(packet.readUInt32LE(0), 0x12345678);
  assert.equal(packet.readUInt32LE(22), crc32(packet.subarray(0, 22)));
  assert.equal(parameters.readUInt16LE(0), 1500);
  assert.throws(() => validateDog({ ...config, centerUs: [1, 1500, 1500, 1500, 1500] }));
  assert.throws(() => validateDog({ ...config, maxSpeed: 100 }));
  assert.equal(validateDog({ ...config, amplitudeUs: 1000 }).amplitudeUs, 1000);
  assert.throws(() => validateDog({ ...config, amplitudeUs: 1001 }));
  assert.throws(() => validateDog({ ...config, amplitudeUs: 1000, centerUs: [1200, 1500, 1500, 1500, 1500] }));
});
