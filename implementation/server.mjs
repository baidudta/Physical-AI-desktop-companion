import http from 'node:http';
import { readFile, writeFile, mkdir, rename, readdir } from 'node:fs/promises';
import { extname, join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { CodexRPC } from './src/codex-rpc.mjs';
import { Companion } from './src/companion.mjs';
import { transcribe, transcriptionAvailable } from './src/transcription.mjs';
import { ChatSyncGroup } from './src/chat-sync-group.mjs';
import { PetMode } from './src/pet-mode.mjs';
import { DesktopVoice } from './src/desktop-voice.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const petMode = new PetMode(root);
if (process.loadEnvFile) {
  try { process.loadEnvFile(join(root, '.env')); }
  catch (error) { if (error.code !== 'ENOENT') console.warn('未能读取 .env，请检查格式。'); }
}
const dataDir = process.env.COMPANION_DATA_DIR ? resolve(process.env.COMPANION_DATA_DIR) : join(root, '.data');
const syncDataDir = process.env.COMPANION_SYNC_DATA_DIR ? resolve(process.env.COMPANION_SYNC_DATA_DIR) : dataDir;
const uploadDir = join(dataDir, 'audio');
const port = Number(process.env.PORT || 3210);
const app = new Companion(new CodexRPC({ cwd: root }), { cwd: root });
const desktopVoice = new DesktopVoice(root, { getMode: () => petMode.snapshot(), sendThread: (id, text) => app.sendDesktop(id, text) });
desktopVoice.start();
const chatSync = new ChatSyncGroup({ store: app.store, dataDir: syncDataDir,
  listThreads: async ({ search, cursor }) => {
    await app.connected();
    const result = await app.rpc.request('thread/list', { limit: 40, sortKey: 'updated_at', modelProviders: [], useStateDbOnly: true, searchTerm: search || null, cursor: cursor || null });
    return { chats: result.data.map(t => ({ threadId: t.id, title: t.name || t.preview?.slice(0, 80) || '未命名聊天', cwd: t.cwd, updatedAt: t.updatedAt * 1000 })), nextCursor: result.nextCursor };
  },
  lookupThread: async threadId => {
    await app.connected();
    const { thread } = await app.rpc.request('thread/read', { threadId, includeTurns: false });
    return { threadId: thread.id, title: thread.name || thread.preview?.slice(0, 80) || '未命名聊天', cwd: thread.cwd };
  },
});
await chatSync.initialize();
const clients = new Set();
const snapshot = () => ({ ...app.snapshot(), chatSync: chatSync.state, transcriptionAvailable: transcriptionAvailable() });
let persistenceTimer, broadcastingTimer;
let saveQueue = Promise.resolve();
let stopping = false;
await mkdir(uploadDir, { recursive: true });
try {
  const saved = JSON.parse(await readFile(join(dataDir, 'tasks.json'), 'utf8'));
  for (const t of saved) if (!['demo', 'chat'].includes(t.mode)) app.store.create({ ...t, requests: [],
    status: ['running', 'waiting', 'starting'].includes(t.status) ? 'unknown' : t.status,
    error: ['running', 'waiting', 'starting'].includes(t.status) ? '助手已重启，请检查历史确认上次执行结果。' : t.error });
} catch (error) { if (error.code !== 'ENOENT') console.warn('未能恢复本地任务记录：', error.message); }
async function persist() {
  const tasks = [...app.store.tasks.values()].filter(t => !['demo', 'chat'].includes(t.mode)).map(t => ({ ...t, requests: [] }));
  const contents = JSON.stringify(tasks);
  saveQueue = saveQueue.catch(() => {}).then(async () => {
    await writeFile(join(dataDir, 'tasks.json.tmp'), contents);
    await rename(join(dataDir, 'tasks.json.tmp'), join(dataDir, 'tasks.json'));
  });
  return saveQueue;
}
function broadcast() {
  if (broadcastingTimer) return;
  broadcastingTimer = setTimeout(() => {
    broadcastingTimer = null;
    const message = `event: state\ndata: ${JSON.stringify(snapshot())}\n\n`;
    for (const client of clients) {
      if (client.writableLength > 2 * 1024 * 1024) { client.destroy(); clients.delete(client); }
      else client.write(message);
    }
  }, 70);
}
app.store.on('change', task => {
  broadcast();
  if (task?.mode === 'chat' || task?.mode === 'demo') return;
  clearTimeout(persistenceTimer);
  persistenceTimer = setTimeout(() => persist().catch(e => console.warn('任务保存失败：', e.message)), 800);
});
app.store.on('connection', broadcast);
const polling = setInterval(() => app.poll(), 2000);
const chatPolling = setInterval(() => chatSync.poll(), 500);
const heartbeat = setInterval(() => { for (const client of clients) client.write(': heartbeat\n\n'); }, 15000);

function json(res, code, body) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}
async function body(req, max = 128 * 1024) {
  const chunks = []; let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > max) throw Object.assign(new Error('上传内容过大。音频上限 20 MB。'), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
const audioTypes = { 'audio/webm': '.webm', 'video/webm': '.webm', 'audio/ogg': '.ogg', 'audio/wav': '.wav', 'audio/x-wav': '.wav', 'audio/mpeg': '.mp3', 'audio/mp4': '.m4a', 'audio/flac': '.flac', 'audio/aac': '.aac' };
const server = http.createServer(async (req, res) => {
  const allowedHosts = [`127.0.0.1:${port}`, `localhost:${port}`];
  const host = req.headers.host;
  if (!allowedHosts.includes(host)) return json(res, 403, { error: '只允许从本机访问。' });
  if (req.headers.origin && !allowedHosts.map(h => `http://${h}`).includes(req.headers.origin)) return json(res, 403, { error: '拒绝跨站请求。' });
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; media-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'");
  const url = new URL(req.url, `http://${host}`);
  try {
    if (req.method === 'GET' && url.pathname === '/api/state') return json(res, 200, snapshot());
    if (req.method === 'GET' && url.pathname === '/api/pet-mode') return json(res, 200, petMode.snapshot());
    if (req.method === 'GET' && url.pathname === '/api/voice/target') return json(res, 200, await desktopVoice.capture());
    if (req.method === 'GET' && url.pathname === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(`event: state\ndata: ${JSON.stringify(snapshot())}\n\n`); clients.add(res);
      req.on('close', () => clients.delete(res)); return;
    }
    if (req.method === 'GET' && url.pathname === '/api/history') return json(res, 200, await app.history());
    if (req.method === 'GET' && url.pathname === '/api/models') return json(res, 200, await app.models());
    if (req.method === 'GET' && url.pathname === '/api/chat-sync/chats') return json(res, 200, await chatSync.list({ search: (url.searchParams.get('search') || '').slice(0, 160), cursor: url.searchParams.get('cursor') || undefined }));
    if (req.method === 'POST' && url.pathname === '/api/transcribe') {
      const type = (req.headers['content-type'] || '').split(';')[0];
      if (!audioTypes[type]) throw new Error('不支持这个音频格式。');
      if (!transcriptionAvailable()) throw new Error('音频文件转写需要配置 OPENAI_TRANSCRIPTION_API_KEY。也可在 Chrome / Edge 使用麦克风语音转文字。');
      const bytes = await body(req, 20 * 1024 * 1024);
      if (!bytes.length) throw new Error('音频内容为空。');
      return json(res, 200, { text: await transcribe(bytes, type, `speech${audioTypes[type]}`) });
    }
    if (req.method === 'POST' && url.pathname === '/api/audio') {
      const type = (req.headers['content-type'] || '').split(';')[0];
      if (!audioTypes[type]) throw new Error('支持 MP3、WAV、M4A、WebM、OGG、FLAC、AAC 音频。');
      const bytes = await body(req, 20 * 1024 * 1024);
      if (!bytes.length) throw new Error('音频内容为空。');
      const files = await readdir(uploadDir);
      if (files.length >= 40) throw new Error('本地音频暂存已达 40 个，请清理 .data/audio 后再上传。');
      const audioId = randomUUID() + audioTypes[type];
      await writeFile(join(uploadDir, audioId), bytes, { flag: 'wx' });
      return json(res, 201, { audioId });
    }
    if (req.method === 'POST' && url.pathname.startsWith('/api/')) {
      if (!req.headers['content-type']?.startsWith('application/json')) return json(res, 415, { error: '需要 application/json。' });
      const raw = await body(req); let input;
      try { input = JSON.parse(raw.toString()); } catch { return json(res, 400, { error: '请求格式错误。' }); }
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('无效的请求。');
      if (url.pathname === '/api/pet-mode') return json(res, 200, await petMode.switchTo(input.mode));
      if (url.pathname === '/api/voice/send') return json(res, 200, await desktopVoice.send(input));
      if (url.pathname === '/api/chat-sync') {
        const sync = await chatSync.setEnabled(input.enabled);
        return json(res, 200, { chatSync: sync, task: sync.enabled ? chatSync.task : null });
      }
      const chatSelection = url.pathname.match(/^\/api\/chat-sync\/chats\/([^/]+)$/);
      if (chatSelection) {
        const threadId = decodeURIComponent(chatSelection[1]);
        const task = await chatSync.setChat(threadId, input.enabled);
        return json(res, 200, { chatSync: chatSync.state, task, threadId });
      }
      if (url.pathname === '/api/connect') return json(res, 200, await app.connect());
      if (url.pathname === '/api/tasks') {
        if (input.cwd !== undefined && typeof input.cwd !== 'string') throw new Error('工作目录需要是文本。');
        if (input.title !== undefined && typeof input.title !== 'string') throw new Error('标题需要是文本。');
        return json(res, 201, await app.create(input));
      }
      if (url.pathname === '/api/demo') return json(res, 201, app.demo());
      const match = url.pathname.match(/^\/api\/tasks\/([^/]+)\/(send|interrupt|answer|watch)$/);
      if (match) {
        const id = decodeURIComponent(match[1]);
        if (match[2] === 'watch') return json(res, 200, await app.watch(id));
        if (match[2] === 'send') {
          if (input.text !== undefined && typeof input.text !== 'string') throw new Error('指令需要是文本。');
          let audioPath;
          if (input.audioId) {
            if (typeof input.audioId !== 'string' || !/^[0-9a-f-]{36}\.(webm|ogg|wav|mp3|m4a|flac|aac)$/.test(input.audioId)) throw new Error('无效的音频附件。');
            audioPath = join(uploadDir, input.audioId); await statAudio(audioPath);
          }
          const result = await app.send(id, { text: input.text, audioPath });
          // Keep the accepted file for Codex to read asynchronously; the local user may clear it later.
          return json(res, 200, { accepted: true, turnId: result.turn?.id || result.turnId });
        }
        if (match[2] === 'interrupt') { await app.interrupt(id); return json(res, 200, { ok: true }); }
        if (match[2] === 'answer') { app.answer(id, input.requestId, input); return json(res, 200, { ok: true }); }
      }
      return json(res, 404, { error: '接口不存在。' });
    }
    if (req.method !== 'GET' || !['/', '/index.html', '/app.js', '/style.css', '/pet.html', '/pet.css', '/pet.js', '/voice-task.js', '/voice-task.css'].includes(url.pathname)) return json(res, 404, { error: '页面不存在。' });
    const path = join(root, 'public', url.pathname === '/' ? 'index.html' : url.pathname.slice(1));
    const content = await readFile(path); res.writeHead(200, { 'Content-Type': types[extname(path)], 'Cache-Control': 'no-cache' }); res.end(content);
  } catch (error) { json(res, error.status || 400, { error: error.message }); }
});
async function statAudio(path) { const bytes = await readFile(path); if (!bytes.length) throw new Error('音频附件已失效。'); }
server.listen(port, '127.0.0.1', () => console.log(`Codex 伴伴：http://127.0.0.1:${port}`));
server.on('error', error => { console.error(error.message); shutdown(); process.exitCode = 1; });
async function shutdown() {
  if (stopping) return; stopping = true;
  desktopVoice.close();
  await petMode.close().catch(error => console.warn('桌宠停止：', error.message));
  clearInterval(polling); clearInterval(chatPolling); chatSync.close(); clearInterval(heartbeat); clearTimeout(persistenceTimer); clearTimeout(broadcastingTimer);
  app.close(); for (const c of clients) c.end(); server.close();
  await persist().catch(error => console.warn('退出时保存任务失败：', error.message));
}
process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown);
