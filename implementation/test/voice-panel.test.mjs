import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../public/voice-task.js', import.meta.url), 'utf8');
class Element {
  value = ''; open = false; disabled = false; textContent = ''; events = {}; children = new Map();
  setAttribute() {}
  querySelector(selector) { if (!this.children.has(selector)) this.children.set(selector, new Element()); return this.children.get(selector); }
  addEventListener(name, fn) { this.events[name] = fn; }
  showModal() { this.open = true; }
  close() { this.open = false; this.events.close?.(); }
}
const settle = () => new Promise(done => setImmediate(done));
async function fixture({ sendFails = false, media } = {}) {
  const panel = new Element(), entrance = new Element(), requests = [];
  let speech;
  class Speech {
    constructor() { speech = this; }
    start() {}
    stop() { this.onend?.(); }
    abort() { this.onend?.(); }
  }
  vm.runInNewContext(source, {
    document: { createElement: () => panel, body: { append() {} }, querySelectorAll: () => [entrance] },
    window: { SpeechRecognition: Speech, MediaRecorder: media ? class {} : undefined, addEventListener() {} },
    navigator: { clipboard: { writeText: async () => {} }, mediaDevices: media },
    crypto: { randomUUID }, location: { origin: 'http://localhost:3210' }, Blob,
    setTimeout: () => 1, clearTimeout() {},
    fetch: async (url, options) => {
      requests.push([url, options]);
      const body = url === '/api/voice/target' ? { available: true, token: 'target-token', label: '原聊天', message: '连接已核对' }
        : url === '/api/state' ? { transcriptionAvailable: Boolean(media) }
          : sendFails ? { error: '发送结果未知' } : { sent: true, message: '任务已发送' };
      return { ok: !sendFails || url !== '/api/voice/send', json: async () => body };
    },
  });
  entrance.events.click(); await settle();
  return { panel, entrance, requests, speech: () => speech, $: id => panel.querySelector('#' + id) };
}
test('recorded text remains a draft until explicit confirmation sends it once', async () => {
  const f = await fixture();
  assert.equal(f.$('voice-send').disabled, true);
  await f.$('voice-record').onclick();
  const results = [[{ transcript: '帮我整理项目' }]]; results[0].isFinal = true;
  f.speech().onresult({ resultIndex: 0, results });
  assert.equal(f.$('voice-draft').value, '帮我整理项目');
  assert.equal(f.requests.filter(([url]) => url === '/api/voice/send').length, 0);
  f.speech().stop();
  assert.equal(f.$('voice-send').disabled, false);
  await f.$('voice-send').onclick(); await f.$('voice-send').onclick();
  const sends = f.requests.filter(([url]) => url === '/api/voice/send');
  assert.equal(sends.length, 1);
  assert.equal(JSON.parse(sends[0][1].body).text, '帮我整理项目');
  assert.equal(JSON.parse(sends[0][1].body).token, 'target-token');
  assert.equal(f.$('voice-draft').value, '');
});
test('uncertain send result keeps the draft and prevents an automatic retry', async () => {
  const f = await fixture({ sendFails: true });
  f.$('voice-draft').value = '待确认的任务'; f.$('voice-draft').oninput();
  await f.$('voice-send').onclick();
  assert.equal(f.$('voice-draft').value, '待确认的任务');
  assert.equal(f.$('voice-send').disabled, true);
  assert.match(f.$('voice-result').textContent, /查看原聊天/);
});
test('closing the panel stops recognition and ignores a late transcript', async () => {
  const f = await fixture(); await f.$('voice-record').onclick();
  const speech = f.speech(); f.panel.close();
  const results = [[{ transcript: '迟到结果' }]]; results[0].isFinal = true;
  speech.onresult({ resultIndex: 0, results });
  assert.equal(f.$('voice-draft').value, '');
  assert.equal(f.requests.filter(([url]) => url === '/api/voice/send').length, 0);
});
test('microphone permission arriving after close releases all tracks', async () => {
  let allow, stopped = 0;
  const f = await fixture({ media: { getUserMedia: () => new Promise(done => { allow = done; }) } });
  const starting = f.$('voice-record').onclick();
  f.panel.close();
  allow({ getTracks: () => [{ stop() { stopped++; } }] });
  await starting;
  assert.equal(stopped, 1);
  assert.equal(f.requests.filter(([url]) => url === '/api/transcribe').length, 0);
});
