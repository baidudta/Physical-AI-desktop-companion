import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { isThreadId } from '../../src/chat-sync.mjs';

const { values: { terminal, resume }, positionals } = parseArgs({
  allowPositionals: true, options: { terminal: { type: 'boolean' }, resume: { type: 'boolean' } },
});
const session = positionals[0] ?? (resume ? null : randomUUID());
if (positionals.length > 1 || !isThreadId(session)) throw new Error('请提供有效的会话 UUID；新建会话可不填。');
const title = `Claude Code ${session}`;

function claudeExecutable() {
  if (process.env.DISPLAY_CLAUDE_BIN) return process.env.DISPLAY_CLAUDE_BIN;
  for (const dir of (process.env.PATH || '').split(delimiter).filter(isAbsolute)) {
    const native = join(dir, 'claude.exe');
    if (existsSync(native)) return native;
    // The Windows npm install puts only claude.cmd on PATH. Launch its native binary
    // directly so cmd.exe doesn't reinterpret the quoted --settings JSON.
    const npmNative = join(dir, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
    if (existsSync(join(dir, 'claude.cmd')) && existsSync(npmNative)) return npmNative;
  }
  return 'claude.exe';
}
const hook = fileURLToPath(new URL('./claude-hook.mjs', import.meta.url));
const events = ['SessionStart', 'UserPromptSubmit', 'PermissionRequest', 'PostToolUse', 'PostToolUseFailure', 'Stop', 'StopFailure'];
const settings = { hooks: Object.fromEntries(events.map(event => [event, [{
  hooks: [{ type: 'command', command: process.execPath, args: [hook] }],
}]])) };

// Pin the tab name, not just the initial window title: Claude changes its own title as it runs.
const child = terminal
  ? spawn('wt.exe', ['-w', '-1', 'new-tab', '--title', title, '--suppressApplicationTitle',
    '-d', process.cwd(), process.execPath, fileURLToPath(import.meta.url), session, ...(resume ? ['--resume'] : [])],
  { stdio: 'inherit' })
  : spawn(claudeExecutable(), [resume ? '--resume' : '--session-id', session, '--settings', JSON.stringify(settings)],
    { stdio: 'inherit', env: { ...process.env, DISPLAY_CLAUDE_SESSION: session } });
if (!terminal) console.log(`小屏对应的 Windows Terminal 标签名：${title}`);
child.on('error', error => {
  console.error(terminal ? `无法启动 Windows Terminal：${error.message}` : `无法启动 Claude Code：${error.message}`);
  process.exitCode = 1;
});
child.on('exit', (code, signal) => { process.exitCode = code ?? (signal ? 1 : 0); });
