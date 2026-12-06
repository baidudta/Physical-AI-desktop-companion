import test from 'node:test';
import assert from 'node:assert/strict';
import { transcribe } from '../src/transcription.mjs';

test('unconfigured transcription never sends audio to a provider', async () => {
  let called = false;
  await assert.rejects(transcribe(Buffer.from('test'), 'audio/wav', 'a.wav', { env: {}, fetchImpl: async () => { called = true; } }), /尚未配置/);
  assert.equal(called, false);
});
test('transcription sends multipart audio and returns a reviewable draft', async () => {
  const text = await transcribe(Buffer.from('test'), 'audio/wav', 'a.wav', {
    env: { OPENAI_TRANSCRIPTION_API_KEY: 'test-secret' },
    fetchImpl: async (url, opts) => {
      assert.equal(url, 'https://api.openai.com/v1/audio/transcriptions');
      assert.equal(opts.headers.Authorization, 'Bearer test-secret');
      assert.equal(opts.body.get('file').name, 'a.wav');
      assert.equal(opts.body.get('model'), 'gpt-4o-mini-transcribe');
      return { ok: true, json: async () => ({ text: ' 请先完成连接 ' }) };
    },
  });
  assert.equal(text, '请先完成连接');
});
test('transcription errors do not forward sensitive provider payloads', async () => {
  await assert.rejects(transcribe(Buffer.from('test'), 'audio/wav', 'a.wav', {
    env: { OPENAI_TRANSCRIPTION_API_KEY: 'test-secret' },
    fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({ error: 'test-secret' }) }),
  }), e => e.message.includes('401') && !e.message.includes('test-secret'));
});
