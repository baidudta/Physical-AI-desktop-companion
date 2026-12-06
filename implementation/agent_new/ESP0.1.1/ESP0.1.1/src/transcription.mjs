export const transcriptionAvailable = (env = process.env) => Boolean(env.OPENAI_TRANSCRIPTION_API_KEY);

export async function transcribe(bytes, type, filename, { env = process.env, fetchImpl = fetch } = {}) {
  if (!transcriptionAvailable(env)) throw new Error('音频转写尚未配置。请使用 Chrome / Edge 麦克风语音转文字，或在本地 .env 配置 OPENAI_TRANSCRIPTION_API_KEY。');
  const form = new FormData();
  form.set('model', env.OPENAI_TRANSCRIPTION_MODEL || 'gpt-4o-mini-transcribe');
  form.set('file', new Blob([bytes], { type }), filename);
  form.set('language', 'zh');
  form.set('response_format', 'json');
  let response;
  try {
    response = await fetchImpl('https://api.openai.com/v1/audio/transcriptions', {
      method: 'POST', headers: { Authorization: `Bearer ${env.OPENAI_TRANSCRIPTION_API_KEY}` }, body: form,
      signal: AbortSignal.timeout(60000),
    });
  } catch { throw new Error('音频转写服务连接失败，请检查网络后重试。'); }
  if (!response.ok) {
    // Do not forward provider payloads that might contain credentials or request details.
    throw new Error(`音频转写失败（HTTP ${response.status}）。请检查转写 API 密钥、额度和音频格式。`);
  }
  const result = await response.json();
  if (typeof result.text !== 'string' || !result.text.trim()) throw new Error('没有识别到文字，请重新录音。');
  return result.text.trim();
}
