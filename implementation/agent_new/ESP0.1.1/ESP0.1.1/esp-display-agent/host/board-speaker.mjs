import { EventEmitter, once } from 'node:events';
import { wire } from './wire.mjs';

const CHIME_CAPABILITY = 0x10;
const errors = {
  1: 'ESP 未打开 USB 音频输出，请检查摄像头音频模块的供电和 GPIO20/19 数据线',
  2: 'ESP 扬声器正在播放',
  3: 'ESP USB 音频播放失败',
};

export class BoardSpeaker extends EventEmitter {
  constructor(bridge) {
    super();
    this.bridge = bridge;
    this.nextId = 0;
    bridge.on('wire', ({ type, payload }) => {
      if (type === 30 && payload.length === 1 && payload[0] === 1) this.speechSupported = true;
      if (type === 31 && payload.length === 5) this.emit('speech-result', payload);
      if (type === wire.ready && payload.length === 2 && payload[0] === 1) {
        this.protocol = 1;
        this.supported = Boolean(payload[1] & CHIME_CAPABILITY);
        this.emit('ready');
      }
      // Protocol v2 uses bit 0x10 for motors, not the v1 speaker capability.
      if (type === wire.ready && payload.length === 6 && payload[0] === 2) {
        if (this.protocol !== 2) this.supported = false;
        this.emit('ready');
      }
      if (type === wire.chimeAvailable && payload.length === 1 && payload[0] === 1) {
        if (!this.supported || this.protocol !== 2) console.log('已识别板端奶龙提示音接口。');
        this.protocol = 2;
        this.supported = true;
        this.emit('ready');
      }
      const resultType = this.protocol === 2 ? wire.chimeResultV2 : wire.chimeResult;
      if (type !== resultType || payload.length !== 5 ||
          payload.readUInt32LE(0) !== this.pending?.id) return;
      const status = payload[4];
      if (status === 0) this.pending.resolve();
      else this.pending.reject(new Error(errors[status] || `ESP 播放失败（状态 ${status}）`));
    });
    const disconnected = () => {
      this.supported = undefined;
      this.protocol = undefined;
      this.speechSupported = false;
      this.pending?.reject(new Error('ESP 播放时串口已断开'));
    };
    bridge.on('disconnected', disconnected);
    bridge.on('closed', disconnected);
  }

  async play() {
    if (this.supported === undefined) {
      try { await once(this, 'ready', { signal: AbortSignal.timeout(6000) }); }
      catch { throw new Error('ESP 没有通过串口返回握手'); }
    }
    if (!this.supported) throw new Error('当前 ESP 固件不支持完成提示音，请更新板端应用');
    if (this.pending) throw new Error(errors[2]);

    const id = this.nextId = (this.nextId + 1) >>> 0;
    const request = Buffer.alloc(4);
    request.writeUInt32LE(id);
    const result = Promise.withResolvers();
    this.pending = { id, ...result };
    const timer = setTimeout(() => result.reject(new Error('等待 ESP 播放回执超时')), 25000);
    try { await Promise.all([this.bridge.wire(this.protocol === 2 ? wire.playChimeV2 : wire.playChime, request), result.promise]); }
    finally { clearTimeout(timer); this.pending = null; }
  }

  async speakPCM(pcm) {
    if (!this.speechSupported) throw new Error('当前板端未提供进度语音接口');
    if (this.pending || this.speechBusy) throw new Error('扬声器正在使用');
    if (!pcm.length || pcm.length > 480000 || pcm.length % 2) throw new Error('进度语音过长');
    this.speechBusy = true;
    const id = ++this.nextId;
    const header = Buffer.alloc(8); header.writeUInt32LE(id);
    const exchange = (type, payload, expected, timeout = 5000) => new Promise((resolve, reject) => {
      const cleanup = () => { clearTimeout(timer); this.off('speech-result', receive); this.bridge.off('closed', closed); this.bridge.off('disconnected', closed); };
      const closed = () => { cleanup(); reject(new Error('语音播放时串口断开')); };
      const receive = reply => {
        if (reply.readUInt32LE(0) !== id) return;
        cleanup();
        if (reply[4] === expected) resolve(); else reject(new Error(`板端语音状态 ${reply[4]}`));
      };
      const timer = setTimeout(() => { cleanup(); reject(new Error('板端语音响应超时')); }, timeout);
      this.on('speech-result', receive); this.bridge.once('closed', closed); this.bridge.once('disconnected', closed);
      this.bridge.wire(type, payload).catch(error => { cleanup(); reject(error); });
    });
    try {
      header.writeUInt32LE(pcm.length, 4);
      await exchange(12, header, 10);
      for (let offset = 0; offset < pcm.length; offset += 2048) {
        header.writeUInt32LE(offset, 4);
        await exchange(13, Buffer.concat([header, pcm.subarray(offset, offset + 2048)]), 10);
      }
      await exchange(14, header.subarray(0, 4), 0, 45000);
    } finally { this.speechBusy = false; }
  }
}
