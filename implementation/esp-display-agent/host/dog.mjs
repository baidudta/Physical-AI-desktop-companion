import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Bridge } from './bridge.mjs';
import { wire, wav } from './wire.mjs';
import { displayView } from './view.mjs';
import { centerSettleMs, neutralMotion, validateDog, servoConfig, dogPacket, handMotion, dogIntent } from './hand-policy.mjs';
import { transcribe, transcriptionAvailable } from '../../src/transcription.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const demo = process.argv.includes('--demo');
const calibration = process.argv.includes('--calibrate');
try { process.loadEnvFile(resolve(root, '.env')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
const config = validateDog(JSON.parse((await readFile(resolve(root, demo ? 'dog.example.json' : 'dog.json'), 'utf8')).replace(/^\uFEFF/, '')));
const bridge = new Bridge();
let nonce, caps = 0, boardAt = 0, configured = false, serialOpen = false, retryAt = 0;
let follow = false, armed = false, stopped = false, hand = null, handAt = 0, tracker;
let voice = null, sequence = 0, displayed, lastView = '', busy = false, note = '', heartbeatAt = 0;
let calibrationStarted = false, calibrationUntil = 0;
let centerBeforeMoveUntil = 0, centerBeforeStopUntil = 0;

function command(opcode, params) {
  if (nonce == null) return Promise.resolve();
  return bridge.wire(wire.dog, dogPacket(nonce, opcode, params));
}
async function halt(text) {
  follow = armed = false;
  note = text;
  await command(0).catch(() => {});
}
function cancelVoice() {
  const prior = voice;
  voice = null;
  if (prior?.stage === 'recording') bridge.wire(wire.stop, prior.id).catch(() => {});
}

async function finishVoice(job) {
  if (voice !== job || job.stage !== 'recording') return;
  const pcm = Buffer.concat(job.chunks);
  if (job.bytes < 6400 || job.bytes > 320000 || pcm.every(byte => byte === 0)) {
    cancelVoice(); note = '未录到有效声音'; return;
  }
  job.stage = 'transcribing';
  try {
    const text = await transcribe(wav(pcm), 'audio/wav', 'dog.wav');
    if (voice !== job) return;
    job.text = text.slice(0, 60);
    job.intent = dogIntent(text);
    job.stage = 'draft';
    job.expires = Date.now() + 30000;
  } catch {
    if (voice === job) { cancelVoice(); note = '转写失败，请检查密钥或网络'; }
  }
}

async function button(payload) {
  if (payload.length !== 5 || busy || !displayed || payload.readUInt32LE(0) !== displayed.sequence ||
      displayed.job !== voice || displayed.stage !== voice?.stage) return;
  busy = true;
  try {
    if (calibration) {
      await halt('中位校准已停车');
      stopped = true;
      console.log(note);
      return;
    }
    if (payload[4] === 2) { cancelVoice(); await halt('已急停，短按可重新语音启用'); return; }
    if (payload[4] !== 1) return;
    if (!voice) {
      await halt('');
      if (!transcriptionAvailable() || !(caps & 1)) { note = '请检查麦克风和转写密钥'; return; }
      const id = Buffer.from(payload.subarray(0, 4));
      voice = { id, stage: 'recording', chunks: [], bytes: 0, expires: Date.now() + 15000 };
      await bridge.wire(wire.record, id);
    } else if (voice.stage === 'recording') {
      await bridge.wire(wire.stop, voice.id);
    } else if (voice.stage === 'draft') {
      const intent = voice.intent;
      cancelVoice();
      if (intent === 'follow' && configured && config.calibrated) {
        follow = true;
        note = '等待单只手掌，长按实体按键急停';
      } else {
        await halt(intent === 'stop' ? '已停止跟随' : !config.calibrated
          ? '请先校准五个舵机' : '请说“开始跟随”或“停止”');
      }
    }
  } catch { cancelVoice(); await halt('通信错误，已停止'); }
  finally { busy = false; }
}

function startTracker() {
  tracker = spawn(resolve(root, config.python), [
    resolve(root, 'host/hand_tracker.py'), '--model', resolve(root, 'models/hand_landmarker.task'),
    '--camera', String(config.camera),
  ], { windowsHide: true, env: { ...process.env, PYTHONUTF8: '1' } });
  tracker.stderr.on('data', chunk => process.stderr.write(chunk));
  createInterface({ input: tracker.stdout }).on('line', line => {
    try {
      const data = JSON.parse(line);
      if (data.type === 'hand') { hand = data; handAt = Date.now(); }
      else { hand = null; void halt('摄像头或识别器未就绪'); }
    } catch { hand = null; }
  });
  tracker.on('error', () => { hand = null; void halt('请先运行 setup-dog.ps1'); });
  tracker.on('exit', () => { hand = null; void halt('识别器已退出，请检查摄像头后重启'); });
}

bridge.on('wire', ({ type, payload }) => {
  if (type === wire.ready && payload.length === 6 && payload[0] === 2) {
    const next = payload.readUInt32LE(2);
    if (next !== nonce) {
      nonce = next; configured = false; follow = armed = false;
      cancelVoice(); lastView = ''; displayed = null;
    }
    caps = payload[1]; boardAt = Date.now();
    if (!(caps & 8)) armed = false;
    if (!(caps & 2)) lastView = '';
  }
  if (type === wire.emergency) {
    const moving = follow || armed;
    follow = armed = false;
    if (moving && calibration) {
      stopped = true;
      console.log('中位校准已停车');
    } else if (moving) note = '按键已停车，再短按可语音输入';
  }
  if (type === wire.button) void button(payload);
  if (voice?.stage !== 'recording' || payload.length < 4 || !voice.id.equals(payload.subarray(0, 4))) return;
  if (type === wire.pcm) {
    const chunk = payload.subarray(4);
    if (!chunk.length || chunk.length > 640 || chunk.length % 2) return;
    voice.bytes += chunk.length;
    if (voice.bytes <= 320000) voice.chunks.push(chunk);
  }
  if (type === wire.recordingEnded) void finishVoice(voice);
  if (type === wire.recordingError) { cancelVoice(); note = '请检查 ICS43434 接线'; }
});
bridge.on('disconnected', () => {
  serialOpen = false; nonce = undefined; configured = false;
  follow = armed = false; cancelVoice(); displayed = null; lastView = '';
});
bridge.on('closed', () => { stopped = true; });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { stopped = true; });

try {
  await bridge.call('setup', { rules: [] });
  if (!demo && !calibration) startTracker();
  console.log(calibration
    ? `五舵机中位校准，等待开发板通过 ${config.port} 连接。按 Ctrl+C 可退出。`
    : '机器狗跟随模式。摄像头接电脑 USB，开发板接 UART USB。短按语音启停，长按急停。');
  while (!stopped) {
    const now = Date.now();
    if (!demo && !serialOpen && now >= retryAt) {
      retryAt = now + 2500;
      try {
        await bridge.call('open', { port: config.port });
        serialOpen = true;
        if (calibration) console.log(`已打开 ${config.port}，等待舵机控制固件响应。`);
      } catch (error) {
        if (calibration && note !== '等待 UART 串口连接') console.warn(error.message);
        note = '等待 UART 串口连接';
      }
    }
    if (nonce != null && now - boardAt > 2500) {
      await halt('设备响应超时');
      nonce = undefined; configured = false; displayed = null;
    }
    if (nonce != null && (caps & 4) && !configured && (config.calibrated || calibration)) {
      await command(1, servoConfig(config));
      configured = true;
    }
    if (calibration && configured && !calibrationStarted) {
      calibrationStarted = true;
      calibrationUntil = now + 30000;
      follow = true;
      note = '五舵机保持中位，按键立即停车';
      console.log('舵机控制固件已响应，开始发送中位指令。按实体按键可停车。');
    }
    if (calibration && calibrationUntil && now >= calibrationUntil) {
      await halt('中位校准已结束');
      console.log(note);
      break;
    }
    if (voice?.expires < now) { cancelVoice(); await halt('语音操作超时'); }
    const motion = calibration ? { valid: true, forward: 0, turn: 0, label: '中位校准' }
      : handMotion(hand, now - handAt, config);
    const wantsMotion = follow && !voice && configured && motion.valid;
    if (!armed) centerBeforeStopUntil = 0;
    if (armed && !wantsMotion && !centerBeforeStopUntil) {
      centerBeforeStopUntil = performance.now() + centerSettleMs;
    }
    if (centerBeforeStopUntil) {
      if (performance.now() < centerBeforeStopUntil) await command(3, neutralMotion);
      else {
        armed = false;
        centerBeforeStopUntil = 0;
        await command(0);
      }
    } else if (wantsMotion) {
      if (!armed) {
        await command(2);
        armed = follow && configured && !stopped;
        centerBeforeMoveUntil = performance.now() + centerSettleMs;
      }
      if (armed) {
        const commandMotion = performance.now() < centerBeforeMoveUntil ? neutralMotion
          : Buffer.from([motion.forward & 255, motion.turn & 255]);
        await command(3, commandMotion);
      }
    }
    const state = calibration ? follow ? '中位校准' : '已停车'
      : !config.calibrated ? '待校准' : follow ? motion.label : '已停车';
    const target = { agent: 'dog', project: '单摄像头手部跟随', chat: '前腿 / 后腿 / 尾巴',
      chatKey: 'dog', window: 'dog', canSend: true };
    const view = displayView(target, null, voice, voice ? null : note ||
      '短按说“开始跟随”，确认后移动手掌。', Boolean(caps & 1) && transcriptionAvailable());
    if (!voice) { view.status = state; view.warning = !config.calibrated; }
    if (calibration) { view.primary = ''; view.secondary = ''; }
    else if (voice?.stage === 'draft') view.primary = voice.intent ? '确认执行' : '取消指令';
    if (demo) {
      await bridge.call('frame', { view, preview: resolve(root, 'dog-preview.png') });
      break;
    }
    const serialized = JSON.stringify(view);
    if (nonce != null && (serialized !== lastView || displayed?.job !== voice)) {
      const job = voice;
      const encoded = await bridge.call('frame', { view });
      const id = Buffer.alloc(4);
      id.writeUInt32LE(++sequence);
      await bridge.wire(wire.frame, Buffer.concat([id, Buffer.from(encoded, 'base64')]));
      displayed = { sequence, job, stage: job?.stage };
      lastView = serialized;
    }
    if (nonce != null && now - heartbeatAt >= 800) {
      await bridge.wire(wire.heartbeat);
      heartbeatAt = now;
    }
    await delay(80);
  }
} finally {
  await halt('已关闭').catch(() => {});
  cancelVoice();
  tracker?.kill();
  bridge.close();
}
