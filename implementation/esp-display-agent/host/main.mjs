import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { transcribe, transcriptionAvailable } from '../../src/transcription.mjs';
import { Bridge } from './bridge.mjs';
import { CodexSource } from './codex-source.mjs';
import { ClaudeSource } from './claude-source.mjs';
import { displayView, targetKey, risky, completionChange, buttonIntent } from './view.mjs';
import { recordPC } from './mic.mjs';
import { wav, wire } from './wire.mjs';

const path = relative => fileURLToPath(new URL(relative, import.meta.url));
try { process.loadEnvFile(path('../.env')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
const chime = path('../assets/finish.wav');
const preview = process.argv.includes('--preview');
const demo = process.argv.includes('--demo');
const config = JSON.parse((await readFile(path(preview || demo ? '../config.example.json' : '../config.json'), 'utf8')).replace(/^\uFEFF/, ''));
const port = preview || demo ? '' : config.port;
if (!preview && !demo && !/^COM[1-9]\d*$/i.test(port || '')) throw new Error('请在 config.json 填写主板 UART 的 COM 端口');
if (!Array.isArray(config.rules) || !['esp', 'pc'].includes(config.microphone)) {
  throw new Error('请核对 config.json 的 Agent 匹配规则和麦克风选项');
}
const bridge = new Bridge();
const codex = new CodexSource(path('../../.data'));
const claude = new ClaudeSource(path('../.data/claude'));

const sample = { agent: 'codex', window: 'demo', chatKey: 'demo', chat: '小屏助手开发', project: 'esp-display-agent' };
const sampleTask = {
  status: 'running', plan: [
    { goal: '核对开发板和小屏驱动', status: 'completed' },
    { goal: '接入实时聊天与语音', status: 'inProgress' },
    { goal: '验证完成提示音', status: 'pending' },
  ], items: [{ type: 'agentMessage', text: '已确认工作区，正在更新当前任务的公开进度。' }],
};

let target, task, voice, note, noteUntil, stopped, activeBoard = false, firmwareMic = false;
let sequence = 0, lastFrame = '', displayed, buttonBusy = false, lastBoardAt = 0;
let lastTargetKey, lastSourceTry = 0, sourceRead, played = new Set(), chimeQueue = Promise.resolve();
let serialOpen = false, nextPortTry = 0, portWarning = false;

function message(text) { note = text; noteUntil = Date.now() + 6000; }
function clearVoice() {
  const prior = voice;
  voice = null;
  prior?.pc?.cancel();
  if (prior?.stage === 'recording' && !prior.pc) bridge.wire(wire.stop, prior.id).catch(() => {});
}
function play(key) {
  if (!key || played.has(key)) return;
  played.add(key);
  if (played.size > 200) played.delete(played.values().next().value);
  chimeQueue = chimeQueue.then(async () => {
    await bridge.call('chime', { path: chime });
    await delay(3600);
  }).catch(() => message('电脑提示音播放失败'));
}
function micReady() {
  return transcriptionAvailable() && (config.microphone === 'pc' ? Boolean(config.pcMicrophoneName) : firmwareMic);
}
async function finishRecording(job, pcm) {
  if (voice !== job || job.stage !== 'recording') return;
  if (pcm.length < 6400 || pcm.length > 320000 || pcm.length % 2 !== 0 ||
      pcm.every(byte => byte === 0)) { clearVoice(); message('录音过短或无声音'); return; }
  job.stage = 'transcribing';
  try {
    const text = (await transcribe(wav(pcm), 'audio/wav', 'speech.wav'))
      .replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu, ' ').replace(/\s+/gu, ' ').trim();
    if (voice !== job) return;
    if (Array.from(text).length > 60) { clearVoice(); message('指令太长，请分句重说'); return; }
    if (!text) { clearVoice(); message('没有识别到文字'); return; }
    job.stage = 'draft';
    job.text = text;
    job.risk = risky(text) || target?.approval === true;
    job.expires = Date.now() + 60000;
  } catch {
    if (voice !== job) return;
    clearVoice();
    message('转写失败，请检查网络和转写配置');
  }
}

async function onButton(payload) {
  if (payload.length !== 5 || !displayed || payload.readUInt32LE(0) !== displayed.sequence || buttonBusy) return;
  const action = payload[4];
  if (action !== 1 && action !== 2) return;
  const shown = displayed;
  if (shown.job !== voice || shown.stage !== voice?.stage) return;
  buttonBusy = true;
  try {
    const now = await bridge.call('front');
    const intent = buttonIntent(shown, voice, now, action);
    if (intent === 'changed') {
      clearVoice();
      message('会话或权限已变化，请重新录音');
      return;
    }
    if (intent === 'cancel') clearVoice();
    if (intent === 'record') {
      if (!micReady()) return;
      note = null;
      const job = voice = { stage: 'recording', id: Buffer.from(payload.subarray(0, 4)),
        chunks: [], bytes: 0, expires: Date.now() + 15000 };
      if (config.microphone === 'pc') {
        job.pc = recordPC(config.pcMicrophoneName, bytes => void finishRecording(job, bytes), () => {
          if (voice === job && job.stage === 'recording') { clearVoice(); message('电脑麦克风录音失败'); }
        });
      } else {
        await bridge.wire(wire.record, job.id);
      }
    } else if (intent === 'stop' && !voice.stopRequested) {
      voice.stopRequested = true;
      if (voice.pc) voice.pc.stop();
      else await bridge.wire(wire.stop, voice.id);
    } else if (intent === 'submit' || intent === 'copy') {
      const job = voice;
      voice = null; // Consume confirmation once even if the native UI reports an error.
      const result = await bridge.call(intent, { target: now, text: job.text });
      message({ sent: '已提交到当前会话', copied: '已复制，请回电脑核对并粘贴',
        occupied: '输入框已有内容，请在电脑处理', draft: '文字已填入，请在电脑核对',
        changed: '当前会话或权限已变化' }[result] || '请在电脑检查提交状态');
    }
  } catch { clearVoice(); message('请在电脑检查连接或操作权限'); }
  finally { buttonBusy = false; }
}

bridge.on('wire', ({ type, payload }) => {
  if (type === wire.ready && ((payload.length === 2 && payload[0] === 1) ||
      (payload.length === 6 && payload[0] === 2))) {
    if (!activeBoard || !(payload[1] & 2)) { clearVoice(); lastFrame = ''; displayed = null; }
    activeBoard = true;
    lastBoardAt = Date.now();
    firmwareMic = Boolean(payload[1] & 1);
  }
  if (!activeBoard) return;
  if (type === wire.button) void onButton(payload);
  if (voice?.stage !== 'recording' || voice.pc || payload.length < 4 || !voice.id.equals(payload.subarray(0, 4))) return;
  const audio = payload.subarray(4);
  if (type === wire.pcm && audio.length && audio.length <= 640 && audio.length % 2 === 0) {
    voice.bytes += audio.length;
    if (voice.bytes <= 320000) voice.chunks.push(audio);
  }
  if (type === wire.recordingEnded) {
    if (voice.bytes > 320000) { clearVoice(); message('录音数据超出范围'); }
    else void finishRecording(voice, Buffer.concat(voice.chunks));
  }
  if (type === wire.recordingError) { clearVoice(); message('检查 ICS43434 接线'); }
});
bridge.on('disconnected', () => {
  serialOpen = false;
  activeBoard = false;
  displayed = null;
  bridge.decoder.pending = Buffer.alloc(0);
  clearVoice();
  console.error('UART 已断开，正在等待串口恢复。');
});
bridge.on('closed', () => { stopped = true; });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { stopped = true; });

try {
  await bridge.call('setup', { rules: config.rules });
  if (demo) {
    await bridge.call('frame', { preview: path('../preview.png'), view: displayView(sample, sampleTask, null, null, true) });
    console.log(path('../preview.png'));
  } else {
    console.log(port ? `正在等待设备 ${port}。请切换到目标 PC Agent。` : '预览模式，按 Ctrl+C 退出。');
    while (!stopped) {
      const now = Date.now();
      if (port && !serialOpen && now >= nextPortTry) {
        nextPortTry = now + 2500;
        try {
          await bridge.call('open', { port });
          serialOpen = true;
          portWarning = false;
        } catch {
          if (!portWarning) console.error(`暂时无法打开 ${port}。请确认主板连在 UART 口，且烧录工具已退出。`);
          portWarning = true;
        }
      }
      const current = activeBoard || preview ? await bridge.call('front').catch(() => ({})) : {};
      const key = targetKey(current);
      if (key !== lastTargetKey) {
        task = null; lastSourceTry = 0;
        if (voice) { clearVoice(); message('会话已切换，已清除语音草稿'); }
        lastTargetKey = key;
      }
      if (voice?.expires < now) { clearVoice(); message('语音操作已超时'); }
      if (activeBoard && now - lastBoardAt > 4500) {
        activeBoard = false; firmwareMic = false; displayed = null; clearVoice();
      }
      if (key && key === targetKey(target) && ['running', 'waiting'].includes(target?.status) &&
          current.status === 'idle' && current.messageKey && current.messageKey !== target.messageKey && current.summary) {
        if (!task) play(`${key}:${current.messageKey}`);
      }
      target = current?.agent ? current : null;
      const source = target?.agent === 'codex' ? codex : target?.agent === 'claude' ? claude : null;
      if (key && source && !sourceRead && now - lastSourceTry >= (task ? 1000 : 2500)) {
        lastSourceTry = now;
        sourceRead = source.sync(key, target).then(next => {
          if (lastTargetKey !== key) { source.clear(); return; }
          if (completionChange(task, next)) play(`${target.agent}:${next.externalThreadId}:${next.turnId}`);
          task = next;
        }).catch(() => { if (lastTargetKey === key) task = null; source.clear(); })
          .finally(() => { sourceRead = null; });
      }
      if (!sourceRead) {
        if (source !== codex) codex.clear();
        if (source !== claude) claude.clear();
      }
      const hint = transcriptionAvailable() ? '录音设备未就绪' : '配置转写密钥后可语音输入';
      const screenTarget = target?.agent === 'codex' && !task ? { ...target, canSend: false } : target;
      const screen = displayView(screenTarget, task, voice, noteUntil > now ? note : null, micReady(), hint);
      const serialized = JSON.stringify([key, screen]);
      if ((activeBoard || preview) && (serialized !== lastFrame || displayed?.job !== voice)) {
        const job = voice;
        const b64 = await bridge.call('frame', { view: screen, preview: preview ? path('../preview.png') : '' });
        if (activeBoard) {
          const id = Buffer.alloc(4);
          id.writeUInt32LE(++sequence);
          try {
            await bridge.wire(wire.frame, Buffer.concat([id, Buffer.from(b64, 'base64')]));
            displayed = { sequence, view: screen, target: key, job, stage: job?.stage };
          } catch (error) {
            if (serialOpen) throw error;
          }
        }
        lastFrame = serialized;
      } else if (activeBoard && displayed) {
        try { await bridge.wire(wire.heartbeat); } catch (error) { if (serialOpen) throw error; }
      }
      await delay(700);
    }
  }
} finally {
  clearVoice();
  codex.close();
  bridge.close();
}
