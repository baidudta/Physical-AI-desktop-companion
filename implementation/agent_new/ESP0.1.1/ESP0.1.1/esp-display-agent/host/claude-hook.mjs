import { appendFile, mkdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isThreadId } from '../../src/chat-sync.mjs';
import { short } from './view.mjs';

let raw = '';
for await (const chunk of process.stdin.setEncoding('utf8')) {
  raw += chunk;
  if (raw.length > 1024 * 1024) process.exit(0);
}
try {
  const event = JSON.parse(raw);
  if (event.session_id !== process.env.DISPLAY_CLAUDE_SESSION || !isThreadId(event.session_id)) process.exit(0);
  if (event.hook_event_name === 'SessionStart' && event.source === 'compact') process.exit(0);
  const state = {
    SessionStart: 'idle',
    UserPromptSubmit: 'running',
    PermissionRequest: 'waiting',
    PostToolUse: 'running',
    PostToolUseFailure: 'running',
    Stop: 'completed',
    StopFailure: 'failed',
  }[event.hook_event_name];
  if (typeof state !== 'string') process.exit(0);
  const record = {
    eventId: randomUUID(), at: Date.now(), cwd: short(event.cwd, 512), status: state,
    begins: event.hook_event_name === 'UserPromptSubmit',
    summary: event.hook_event_name === 'Stop' ? short(event.last_assistant_message, 320)
      : event.hook_event_name === 'PermissionRequest' ? '请在 Claude Code 查看权限请求'
      : event.hook_event_name === 'PostToolUse' ? '工具步骤已完成，等待后续进展'
      : event.hook_event_name === 'PostToolUseFailure' ? '工具步骤失败，等待后续进展'
      : event.hook_event_name === 'StopFailure' ? 'Claude Code 回合失败'
      : event.hook_event_name === 'SessionStart' ? '已连接 Claude Code，等待输入任务'
      : '已收到任务，正在处理',
  };
  if (event.hook_event_name === 'PostToolUse' && event.tool_name === 'TodoWrite' && Array.isArray(event.tool_input?.todos)) {
    const statuses = { pending: 'pending', in_progress: 'inProgress', completed: 'completed' };
    record.plan = event.tool_input.todos.slice(0, 20).flatMap(todo => {
      const goal = typeof todo?.content === 'string' ? short(todo.content, 100) : '';
      return goal && Object.hasOwn(statuses, todo.status) ? [{ goal, status: statuses[todo.status] }] : [];
    });
  }
  const dir = fileURLToPath(new URL('../.data/claude', import.meta.url));
  await mkdir(dir, { recursive: true });
  await appendFile(join(dir, `${event.session_id}.jsonl`), JSON.stringify(record) + '\n');
} catch {
  // This companion hook has no control over permissions or the Claude Code turn.
}
