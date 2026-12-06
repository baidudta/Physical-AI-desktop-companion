import { randomBytes } from 'node:crypto';
import { on } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Bridge } from './bridge.mjs';
import { wire } from './wire.mjs';

const HEADER_SIZE = 18;
const BOX_SIZE = 10;
const MAX_BOXES = 8;
const MAX_JPEG_BYTES = 128 * 1024;
const PHOTO_HEADER_SIZE = 12;
const statuses = [
  '', '摄像头正在使用', 'ESP32 没有枚举到 USB 摄像头', '无法打开摄像头',
  '无法设置可用的 JPEG 采集模式', '无法启动 USB 摄像头视频流',
  '未收到有效摄像头帧', '无法解码摄像头 JPEG', '板端内存不足', '无法释放摄像头', '相片超过串口回传的大小上限',
];

export function decodePersonResult(payload) {
  if (payload.length < HEADER_SIZE) throw new Error('ESP32 返回的行人检测数据不完整');
  const status = payload[4];
  if (status) {
    const error = payload.readUInt32LE(5).toString(16);
    throw new Error(`${statuses[status] || '板端行人检测失败'}（0x${error}）`);
  }
  const width = payload.readUInt16LE(9);
  const height = payload.readUInt16LE(11);
  const inferenceMs = payload.readUInt32LE(13);
  const count = payload[17];
  if (!width || !height || count > MAX_BOXES || payload.length !== HEADER_SIZE + BOX_SIZE * count) {
    throw new Error('ESP32 返回的行人检测尺寸或数量无效');
  }
  const people = [];
  for (let i = 0; i < count; i++) {
    const offset = HEADER_SIZE + i * BOX_SIZE;
    const left = payload.readUInt16LE(offset);
    const top = payload.readUInt16LE(offset + 2);
    const right = payload.readUInt16LE(offset + 4);
    const bottom = payload.readUInt16LE(offset + 6);
    const score = payload.readUInt16LE(offset + 8);
    if (left >= right || top >= bottom || right >= width || bottom >= height || score > 1000) {
      throw new Error('ESP32 返回的行人检测框无效');
    }
    people.push({ left, top, right, bottom, confidence: score / 1000 });
  }
  return { width, height, inferenceMs, people };
}

async function receive(bridge, matches, timeout, timeoutMessage, signal) {
  try {
    for await (const [packet] of on(bridge, 'wire', {
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
      close: ['disconnected', 'closed'],
    })) {
      if (matches(packet)) return packet.payload;
    }
  } catch (error) {
    if (error.name === 'AbortError' && !signal.aborted) throw new Error(timeoutMessage());
    throw error;
  }
  throw new Error('ESP32 串口已断开');
}

async function receiveCapture(bridge, request, photo, signal) {
  let detection;
  let jpeg;
  let received = 0;
  try {
    for await (const [{ type, payload }] of on(bridge, 'wire', {
      signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
      close: ['disconnected', 'closed'],
    })) {
      if (payload.length < 4 || !payload.subarray(0, 4).equals(request)) continue;
      if (type === wire.personResult) {
        detection = decodePersonResult(payload);
        if (!photo) return detection;
      } else if (type === wire.photoChunk && photo) {
        if (!detection || payload.length <= PHOTO_HEADER_SIZE) throw new Error('ESP32 返回不完整的照片数据');
        const offset = payload.readUInt32LE(4);
        const total = payload.readUInt32LE(8);
        const bytes = payload.subarray(PHOTO_HEADER_SIZE);
        if (!total || total > MAX_JPEG_BYTES || offset !== received || bytes.length > total - received ||
            (jpeg && jpeg.length !== total)) throw new Error('ESP32 返回的照片数据顺序或长度无效');
        jpeg ??= Buffer.alloc(total);
        bytes.copy(jpeg, received);
        received += bytes.length;
        if (received === jpeg.length) {
          const end = jpeg.lastIndexOf(Buffer.of(0xff, 0xd9));
          if (jpeg[0] !== 0xff || jpeg[1] !== 0xd8 || end < 2) throw new Error('ESP32 返回的照片不是完整 JPEG');
          return { ...detection, jpeg: jpeg.subarray(0, end + 2) };
        }
      }
    }
  } catch (error) {
    if (error.name === 'AbortError' && !signal.aborted) {
      throw new Error(photo ? '等待 ESP32 照片超时' : '等待 ESP32 行人检测结果超时');
    }
    throw error;
  }
  throw new Error('ESP32 串口已断开');
}

export async function checkPerson(bridge, port, { photo = false } = {}) {
  const abort = new AbortController();
  let boardSeen = false;
  try {
    await bridge.call('open', { port });
    await receive(bridge, ({ type, payload }) => {
      if (type === wire.ready && payload.length === 6 && payload[0] === 2) boardSeen = true;
      return type === (photo ? wire.photoAvailable : wire.personAvailable) && payload.length === 1 && payload[0] === 1;
    }, 3500, () => boardSeen
      ? `ESP32 已连接，当前固件未启用${photo ? '照片回传' : '行人检测'}`
      : '未收到 ESP32 握手',
    abort.signal);

    const request = randomBytes(4);
    const [result] = await Promise.all([
      receiveCapture(bridge, request, photo, abort.signal),
      bridge.wire(photo ? wire.photoRequest : wire.personRequest, request),
    ]);
    return result;
  } finally {
    abort.abort();
  }
}

async function main() {
  const [port, flag, output, ...extra] = process.argv.slice(2);
  const configuredPort = port || JSON.parse((await readFile(new URL('../dog.json', import.meta.url), 'utf8'))
    .replace(/^\uFEFF/, '')).port;
  if (!/^COM[1-9]\d*$/i.test(configuredPort || '') || extra.length ||
      (flag !== undefined && (flag !== '--photo' || !/\.jpe?g$/i.test(output || '')))) {
    throw new Error('用法：node host/check-person.mjs [COM7] [--photo 照片.jpg]');
  }
  const bridge = new Bridge();
  try {
    const { jpeg, ...result } = await checkPerson(bridge, configuredPort, { photo: Boolean(output) });
    if (jpeg) {
      result.photo = resolve(output);
      await writeFile(result.photo, jpeg, { flag: 'wx' });
    }
    console.log(JSON.stringify(result, null, 2));
  } finally {
    bridge.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
