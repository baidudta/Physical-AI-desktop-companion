import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

// Run in a Windows Terminal tab whose tab title is pinned to the printed title.
const session = process.argv[2] || randomUUID();
if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(session)) throw new Error('需要有效的 UUID');
const resume = process.argv.includes('--resume');
const hook = fileURLToPath(new URL('./claude-hook.mjs', import.meta.url));
const events = ['UserPromptSubmit', 'PermissionRequest', 'PostToolUse', 'PostToolUseFailure', 'Stop', 'StopFailure'];
const settings = { hooks: Object.fromEntries(events.map(event => [event, [{
  hooks: [{ type: 'command', command: `"${process.execPath}" "${hook}"` }],
}]])) };
const title = `Claude Code ${session}`;
console.log(`请将当前 Windows Terminal 标签页命名为 ${title}`);
const child = spawn(process.env.DISPLAY_CLAUDE_BIN || 'claude.exe',
  [resume ? '--resume' : '--session-id', session, '--settings', JSON.stringify(settings)],
  { stdio: 'inherit', env: { ...process.env, DISPLAY_CLAUDE_SESSION: session } });
child.on('error', () => { console.error('未找到 PATH 中的 claude.exe，请安装 Claude Code 原生 CLI。'); process.exitCode = 1; });
child.on('exit', code => { process.exitCode = code ?? 1; });
