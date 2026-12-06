import { on } from 'node:events';
import { wire } from './wire.mjs';

const CAPABILITY = 0x20;
const failures = [
  '', 'ESP 未枚举到 USB 摄像头', 'ESP 摄像头当前被占用', 'ESP 找到摄像头但无法打开',
  'ESP 已打开摄像头，但没有采集到有效帧', 'ESP 已采集一帧，但释放相机时发生错误',
  'ESP 摄像头格式协商失败', 'ESP 摄像头缓冲区初始化失败', 'ESP 摄像头视频流启动失败',
];

async function receive(bridge, kind, matches, timeout, timeoutMessage) {
  try {
    for await (const [{ type, payload }] of on(bridge, 'wire', { signal: AbortSignal.timeout(timeout) })) {
      if (type === kind && matches(payload)) return payload;
    }
  } catch (error) {
    if (error.name === 'AbortError') throw new Error(timeoutMessage);
    throw error;
  }
}

export async function checkBoardCamera(bridge) {
  const ready = await receive(bridge, wire.ready, payload => payload.length === 2 && payload[0] === 1,
    8000, 'ESP 没有通过串口返回握手');
  if (!(ready[1] & CAPABILITY)) throw new Error('ESP 当前固件不支持串口摄像头自检');
  const request = Buffer.alloc(4);
  const id = 1;
  request.writeUInt32LE(id);
  const [reply] = await Promise.all([
    receive(bridge, wire.cameraResult, payload => payload.length === 21 && payload.readUInt32LE(0) === id,
      20000, '等待 ESP 摄像头取帧结果超时'),
    bridge.wire(wire.checkCamera, request),
  ]);
  const status = reply[4];
  if (status) throw new Error(`${failures[status] || 'ESP 摄像头自检失败'}（0x${reply.readUInt32LE(17).toString(16)}）`);
  const width = reply.readUInt16LE(5);
  const height = reply.readUInt16LE(7);
  const format = reply.toString('ascii', 9, 13);
  const bytes = reply.readUInt32LE(13);
  if (!width || !height || !bytes || !/^[ -~]{4}$/.test(format)) throw new Error('ESP 返回的帧信息无效');
  return { width, height, format, bytes };
}
