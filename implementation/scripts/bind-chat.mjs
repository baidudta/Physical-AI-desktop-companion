import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isThreadId, resolveSession, sessionsRoot } from '../src/chat-sync.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const args = process.argv.slice(2);
const option = name => args[args.indexOf(name) + 1];
const threadId = args.includes('--thread') ? option('--thread') : process.env.CODEX_THREAD_ID || process.env.CODEX_SESSION_ID;
if (!isThreadId(threadId)) throw new Error('请在要同步的 Codex 聊天终端运行，或使用 --thread 指定聊天 ID。');
const binding = { threadId, title: args.includes('--title') ? option('--title') : '当前 Codex 聊天', cwd: root };
binding.rolloutRelativePath = relative(sessionsRoot(), await resolveSession(binding));
await mkdir(join(root, '.data'), { recursive: true });
await writeFile(join(root, '.data', 'current-chat.json'), JSON.stringify(binding, null, 2));
console.log(`已绑定：${binding.title}。同步仍为关闭，请在网页点击「同步此聊天」开启。`);
