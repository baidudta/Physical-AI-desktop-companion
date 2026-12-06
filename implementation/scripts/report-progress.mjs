import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isThreadId, resolveSession } from '../src/chat-sync.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url))), data = join(root, '.data');
const args = process.argv.slice(2), action = args[0];
const threadId = process.env.CODEX_THREAD_ID || process.env.CODEX_SESSION_ID;
if (!isThreadId(threadId)) throw new Error('请在要报告进度的 Codex 聊天中运行。');
let binding;
try { binding = JSON.parse(await readFile(join(data, 'current-chat.json'), 'utf8')); } catch { /* the current thread can report without a default binding */ }
const isCurrentBinding = binding?.threadId === threadId;
if (!isCurrentBinding) binding = { threadId };
const rows = (await readFile(await resolveSession(binding), 'utf8')).split('\n');
let turnId;
for (let i = rows.length - 1; i >= 0; i--) {
  try { const row = JSON.parse(rows[i]); if (row.type === 'event_msg' && row.payload?.type === 'task_started') { turnId = row.payload.turn_id; break; } } catch { /* incomplete line */ }
}
if (!turnId) throw new Error('尚未找到当前回合。');
const option = name => args[args.indexOf(name) + 1];
const reportsDir = join(data, 'chat-progress');
const file = join(reportsDir, `${threadId}.json`);
let report;
if (action === 'start') {
  const index = args.indexOf('--goals'); const goals = index >= 0 ? args.slice(index + 1) : [];
  if (!goals.length || goals.length > 20) throw new Error('请通过 --goals 给出 1–20 个公开目标。');
  report = { threadId, turnId, title: args.includes('--title') ? option('--title') : '', plan: goals.map((goal, i) => ({ goal, status: i ? 'pending' : 'inProgress' })) };
} else if (action === 'step') {
  try { report = JSON.parse(await readFile(file, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT' || !isCurrentBinding) throw error; report = JSON.parse(await readFile(join(data, 'chat-progress.json'), 'utf8')); }
  if (report.threadId !== threadId || report.turnId !== turnId) throw new Error('请先为当前回合发布新的目标计划。');
  const index = Number(args[1]) - 1, status = args[2];
  if (!Number.isInteger(index) || !report.plan[index] || !['pending', 'inProgress', 'completed'].includes(status)) throw new Error('用法：step 步骤序号 pending|inProgress|completed [--summary 公开摘要]');
  report.plan[index].status = status;
} else throw new Error('用法：start [--title 标题] --goals 目标1 目标2；或 step 序号 状态');
if (args.includes('--summary')) report.summary = option('--summary');
report.updatedAt = Date.now();
await mkdir(reportsDir, { recursive: true });
await writeFile(file + '.tmp', JSON.stringify(report)); await rename(file + '.tmp', file);
// Retain the single-chat file only for the existing default binding during upgrades.
if (isCurrentBinding) { const legacy = join(data, 'chat-progress.json'); await writeFile(legacy + '.tmp', JSON.stringify(report)); await rename(legacy + '.tmp', legacy); }
console.log(`公开进度已发布：${report.plan.filter(s => s.status === 'completed').length}/${report.plan.length}。是否同步由网页开关控制。`);
