export const names = { codex: 'Codex', chatgpt: 'ChatGPT', claude: 'Claude Code', deepseek: 'DeepSeek Harness',
  antigravity: 'Antigravity', workbuddy: 'WorkBuddy' };

const states = { running: '进行中', waiting: '待确认', completed: '已完成',
  failed: '任务失败', interrupted: '已中断', needsFollowup: '有未完成步骤', idle: '等待任务',
  recognized: '已识别', unknown: '状态未识别' };

export function short(value, max) {
  const clean = Array.from(String(value || '').replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu, ' ')
    .replace(/\s+/gu, ' ').trim());
  return clean.length <= max ? clean.join('') : clean.slice(0, max - 1).join('') + '…';
}

const destructive = /^\s*\/|删除|清空|覆盖|格式化|重置|强制推送|付款|支付|转账|发布|部署|上传|刷机|生产环境|密钥|密码|凭据|提权|管理员|\brm\s|\bdelete\b|\bremove\b|\bdrop\b|\bformat\b|\bforce\b|\bproduction\b|\bdeploy\b|\b(?:sudo|chmod|secret|password)\b/i;
export const risky = text => destructive.test(text);
export const targetKey = target => target?.chatKey && [target.agent, target.window, target.chatKey].join(':');

export function buttonIntent(shown, voice, current, action) {
  if (!shown || shown.job !== voice || shown.stage !== voice?.stage || ![1, 2].includes(action)) return null;
  if (!shown.target || targetKey(current) !== shown.target) return 'changed';
  if (action === 2) return shown.view.secondary ? 'cancel' : null;
  if (shown.view.primary === '语音输入' && !voice) return 'record';
  if (shown.view.primary === '结束录音' && voice?.stage === 'recording') return 'stop';
  if (shown.view.primary === '复制文字' && voice?.stage === 'draft') return 'copy';
  if (shown.view.primary === '确认发送' && voice?.stage === 'draft') {
    return current.canSend && !current.approval && !voice.risk ? 'submit' : 'changed';
  }
  return null;
}

export function displayView(target, task, voice, note, configured, hint = '') {
  const plan = task?.plan || [];
  const approval = target?.approval || task?.status === 'waiting';
  const active = plan.findIndex(step => step.status === 'inProgress');
  const next = plan.findIndex(step => step.status === 'pending');
  const pivot = active < 0 ? next : active;
  const offset = Math.min(Math.max(0, pivot - 1), Math.max(0, plan.length - 3));
  const taskMessage = task?.items?.findLast(item => ['agentMessage', 'fileChange', 'dynamicToolCall', 'mcpToolCall'].includes(item.type));
  const activity = {
    agentMessage: taskMessage?.text, fileChange: '已更新项目文件',
    dynamicToolCall: taskMessage?.status === 'failed' ? '本地命令执行失败' : '已执行本地命令',
    mcpToolCall: '已完成工具步骤',
  }[taskMessage?.type];
  const summary = activity
    || target?.summary || (target ? '等待可读取的公开进度' : '请切换到电脑上的 Agent 窗口');
  const status = voice?.stage === 'draft' ? voice.risk ? '风险 · 请核对' : '请核对语音文字'
    : voice?.stage === 'recording' ? '正在录音'
    : voice?.stage === 'transcribing' ? '正在转写'
    : approval ? '权限待确认' : states[task?.status || target?.status] || (target ? states.unknown : '等待 Agent');
  return {
    agent: names[target?.agent] || 'PC 小助手',
    project: short(task?.cwd?.split(/[\\/]/).filter(Boolean).at(-1) || target?.project || '项目未识别', 36),
    chat: short(target?.chat || '会话未识别', 52),
    status,
    voice: Boolean(voice),
    hint: !voice && targetKey(target) && !configured ? hint : '',
    warning: Boolean(voice?.risk || approval || task?.status === 'failed'),
    progress: plan.length ? `${plan.filter(step => step.status === 'completed').length}/${plan.length}` : '',
    steps: voice ? [] : plan.slice(offset, offset + 3).map(step => ({ text: short(step.goal, 38), status: step.status })),
    summary: short(voice?.text || note || (voice?.stage === 'recording' ? '再次点击结束录音，最长 10 秒'
      : voice?.stage === 'transcribing' ? '等待语音识别结果' : summary), voice?.stage === 'draft' ? 87 : 58),
    primary: voice?.stage === 'recording' ? '结束录音' : voice?.stage === 'draft'
      ? voice.risk || approval || !target?.canSend ? '复制文字' : '确认发送'
      : !voice && targetKey(target) && configured ? '语音输入' : '',
    secondary: voice?.stage === 'draft' || voice?.stage === 'transcribing' ? '取消' : '',
  };
}

export function completionChange(previous, next) {
  return Boolean(previous && next && previous.externalThreadId === next.externalThreadId &&
    next.turnId && next.status === 'completed' && next.completion?.id === next.turnId &&
    (previous.turnId !== next.turnId || ['running', 'waiting', 'needsFollowup'].includes(previous.status)));
}
