const $ = id => document.getElementById(id);
const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const storage = {
  get(key, fallback) { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode */ } },
};
let state = { tasks: [], connection: { status: 'disconnected' } };
let selectedId = storage.get('companion.selected', null);
let view = storage.get('companion.view', 'queue');
let initialized = false, sending = false, attachment = null, toastTimer, renderSignature = '', requestsSignature = '';
let recognition, recorder, recordingTimer, mediaStream, listening = false, audioContext;
let sound = null, soundName = '', soundURL;
let settings = storage.get('companion.sound', { enabled: true, volume: 65, notifications: false });
let syncCatalog = [], syncNextCursor = null, syncListRequest = 0, syncRowsSignature = '', completionSoundQueue = Promise.resolve();
const syncBusy = new Set();
const seen = new Set(storage.get('companion.seen', []));
const statusNames = { idle: '待开始', starting: '正在发送', running: '进行中', waiting: '等待你的输入', completed: '已完成', needsFollowup: '目标尚未全部完成', failed: '执行失败', interrupted: '已中断', unknown: '状态待确认', observing: '历史记录进行中' };
const current = () => state.tasks.find(t => t.id === selectedId);

function toast(message) { $('toast').textContent = message; $('toast').hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').hidden = true; }, 5500); }
function explainError(message) {
  $('interface-error').hidden = false;
  $('interface-error-raw').textContent = String(message);
  return '操作未完成，请检查连接后重试；具体原因见页面下方的问题详情。';
}
async function api(path, data) {
  const response = await fetch(path, data === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  const result = await response.json(); if (!response.ok) throw new Error(result.error || '请求失败'); return result;
}
function select(id) { selectedId = id; storage.set('companion.selected', id); renderSignature = ''; requestsSignature = ''; render(); }
function mergeTask(task) { const i = state.tasks.findIndex(t => t.id === task.id); if (i < 0) state.tasks.push(task); else state.tasks[i] = task; select(task.id); }
function update(next) {
  state = next;
  if (!state.tasks.some(t => t.id === selectedId)) selectedId = state.tasks.at(-1)?.id || null;
  const completed = [];
  const observed = state.tasks.filter(t => t.mode === 'chat');
  for (const task of [...observed, ...state.tasks.filter(t => t.mode !== 'chat')]) if (task.completion) {
    const key = `${task.id}/${task.completion.id}`;
    const shared = `${task.externalThreadId || task.id}/${task.completion.id}`;
    if (!seen.has(key) && !seen.has(shared) && !seen.has(`chat:${shared}`)) {
      seen.add(key);
      seen.add(shared);
      if (initialized) completed.push(task);
    }
  }
  for (const task of completed) notifyCompletion(task);
  if (completed.length > 1) toast(`已完成：${completed.map(task => task.chatTitle || task.title).join('、')}`);
  storage.set('companion.seen', [...seen].slice(-300));
  initialized = true; render();
}
function render() {
  const task = current();
  const sync = state.chatSync || { enabled: false, status: 'disabled' };
  $('chat-sync-enabled').checked = sync.enabled;
  $('chat-sync-status').textContent = sync.status === 'loading' ? '正在连接' : sync.status === 'error' ? '同步异常' : sync.enabled ? '已开启' : '未开启';
  $('chat-sync-status').className = `pill ${sync.status === 'error' ? 'error' : sync.enabled ? 'completed' : ''}`;
  $('chat-sync-action').textContent = sync.enabled ? '关闭同步' : '开启同步';
  $('chat-sync-description').textContent = sync.status === 'error' ? '聊天进度暂时无法读取，请重新选择或稍后重试。' : '选择要关注的聊天，在这里查看进度；继续发消息请回到原聊天。';
  $('chat-sync-target').textContent = sync.title ? `当前绑定：${sync.title}` : '尚未设置当前聊天，请使用「选择要查看的聊天」';
  $('selected-chat-count').textContent = sync.selectedCount || 0;
  renderSyncedChats(); renderSyncList();
  $('tasks').innerHTML = state.tasks.length ? state.tasks.map(t => `<button class="task-nav ${t.id === selectedId ? 'selected' : ''}" data-task="${escapeHTML(t.id)}" title="${escapeHTML(t.title)}"><span class="nav-icon">${t.mode === 'chat' ? '⇄' : t.mode === 'demo' ? '▷' : t.mode === 'watch' ? '◷' : '▧'}</span><span class="task-nav-title">${escapeHTML(t.title)}</span></button>`).join('') : '<p class="nav-empty">你的下一个想法，<br>从这里开始。</p>';
  $('task-count').textContent = state.tasks.length;
  const connected = state.connection.status === 'connected';
  $('connect-button').classList.toggle('connected', connected);
  $('connect-button').title = connected ? '任务助手已连接' : '点击连接后，可以新建任务';
  $('connection-label').textContent = connected ? '任务助手已连接' : state.connection.status === 'connecting' ? '连接中…' : '连接任务助手';
  $('connect-button').disabled = state.connection.status === 'connecting';
  $('task-title').textContent = task?.title || '还没有正在进行的任务';
  $('task-status').textContent = statusNames[task?.status] || '待开始';
  $('task-status').className = `pill ${task?.status || ''}`;
  $('task-source').textContent = task ? task.mode === 'chat' ? `${task.chatTitle || '所选聊天'} · 每 0.5 秒同步` : task.mode === 'demo' ? '演示模式 · 模拟数据' : task.mode === 'watch' ? '只读历史 · 每 2 秒同步' : '可在这里发送消息' : '等待连接';
  $('cwd-label').textContent = task?.cwd || state.cwd || '—';
  $('new-cwd').placeholder = state.cwd || '';
  const plan = task?.plan || [], done = plan.filter(s => s.status === 'completed').length;
  const pct = plan.length ? Math.round(done / plan.length * 100) : null;
  $('progress-number').textContent = pct === null ? '—' : `${pct}%`;
  $('progress-label').textContent = plan.length ? `${done} / ${plan.length} 个目标已完成` : task?.mode === 'watch' ? '历史记录不一定包含任务步骤' : '等待助手列出任务步骤';
  $('progress-fill').style.width = `${pct || 0}%`;
  $('banner-done').textContent = plan.length ? `${done}/${plan.length}` : '—';
  $('plan-explanation').textContent = task?.explanation || '';
  $('steps').classList.toggle('tree', view === 'tree');
  $('view-queue').classList.toggle('selected', view === 'queue'); $('view-queue').setAttribute('aria-pressed', view === 'queue');
  $('view-tree').classList.toggle('selected', view === 'tree'); $('view-tree').setAttribute('aria-pressed', view === 'tree');
  $('steps').innerHTML = plan.length ? plan.map((step, i) => `<div class="step ${escapeHTML(step.status)}"><span class="step-icon">${step.status === 'completed' ? '✓' : step.status === 'inProgress' ? '•' : i + 1}</span><div class="step-content"><h4>${escapeHTML(step.goal)}</h4><p>目标 ${String(i + 1).padStart(2, '0')}${step.status === 'inProgress' ? ' · 正在推进这个目标' : step.status === 'completed' ? ' · 已完成' : ' · 等待前序步骤'}</p></div><span class="step-status">${({ completed: '已完成', inProgress: '进行中', pending: '待开始' })[step.status] || '待开始'}</span></div>`).join('') : `<div class="empty-state"><span class="empty-symbol">☷</span><h3>${task ? task.mode === 'watch' ? '历史记录里还没有任务步骤' : '等待助手列出任务步骤' : '任务步骤会显示在这里'}</h3><p>${task ? '步骤只显示实际发布的计划。<br>你可以在下方查看已有工作动态。' : '助手 发布计划后，每一步的目标与状态<br>会在这里实时更新。'}</p>${task ? '' : '<button class="text-button" data-demo>体验任务演示</button>'}</div>`;
  const busy = ['running', 'waiting'].includes(task?.status);
  $('interrupt-button').disabled = !busy || ['watch', 'chat'].includes(task.mode);
  const canSend = task?.mode === 'live';
  $('send-button').disabled = sending || task?.status === 'starting' || (!!task && !canSend);
  $('send-button').innerHTML = sending ? '正在发送…' : !task ? '开始处理 <span>↵</span>' : busy ? '补充要求 <span>↵</span>' : '发送任务 <span>↵</span>';
  $('control-hint').textContent = task?.mode === 'chat' ? `正在观察「${task.chatTitle || '所选聊天'}」。请回到原聊天继续发消息，这里同步步骤与进度。` : task?.mode === 'watch' ? '正在只读同步历史。继续发消息请回到原聊天。' : task?.mode === 'demo' ? '这是演示任务。新建真实任务后可发送指令。' : busy ? '新指令会发给正在运行的 助手，及时调整方向。' : '写下要做的事情，再点击发送。';
  $('buddy').className = `buddy ${task?.status || ''}`;
  $('buddy-pill').textContent = task?.mode === 'demo' ? '演示模式 · 模拟数据' : task ? statusNames[task.status] : '随时待命';
  $('buddy-title').textContent = ({ running: '我帮你盯着进度，你可以稍微放松一下。', waiting: '有个地方，需要你来拿主意。', completed: '这轮工作完成啦，来看看成果吧！', needsFollowup: '还有目标尚未完成，看看下一步怎么推进。', interrupted: '任务已中断，准备好了就继续。', failed: '遇到一点问题，我们看看发生了什么。', unknown: '上次执行结果还需确认，先检查一下历史。', observing: '正在帮你同步 助手 的工作记录。' })[task?.status] || '我在这里，陪你一起把事情做好。';
  $('buddy-caption').textContent = task?.mode === 'demo' ? '这是模拟流程，不消耗模型额度，也不会执行真实命令。' : task?.status === 'needsFollowup' ? '本轮回复已结束，但计划仍有未完成目标。不会播放完成提示音。' : task?.status === 'completed' ? '完成提醒已经就绪。你也可以继续追加新的目标。' : task ? '步骤、执行动作和回复都会保留在下方，随时回来看看。' : '新建一个任务，或先体验一段完整的工作流程。';
  $('activity-live').textContent = task?.mode === 'chat' ? '聊天同步' : task?.mode === 'watch' ? '历史同步' : busy ? '实时更新' : '工作记录';
  renderActivity(task); renderRequests(task);
}
function renderSyncedChats() {
  const chats = state.tasks.filter(t => t.mode === 'chat');
  $('synced-chats-section').hidden = !chats.length; $('synced-total').textContent = chats.length;
  $('synced-chat-cards').innerHTML = chats.map(task => {
    const plan = task.plan || [], done = plan.filter(s => s.status === 'completed').length, percent = plan.length ? Math.round(done / plan.length * 100) : 0;
    return `<article class="synced-chat-card ${selectedId === task.id ? 'selected' : ''}" data-chat-card="${escapeHTML(task.externalThreadId)}"><div class="synced-card-title"><h3>${escapeHTML(task.chatTitle || task.title)}</h3><span class="pill ${escapeHTML(task.status)}">${escapeHTML(statusNames[task.status] || '待确认')}</span></div><p class="synced-card-task">${escapeHTML(task.title)}</p><div class="synced-card-progress"><span>${plan.length ? `${done} / ${plan.length} 个目标` : '尚未发布步骤计划'}</span><strong>${plan.length ? `${percent}%` : '—'}</strong></div><div class="mini-progress"><span style="width:${percent}%"></span></div>${plan.length ? `<ol class="synced-card-steps">${plan.slice(0, 3).map(s => `<li><span class="mini-step ${escapeHTML(s.status)}">${s.status === 'completed' ? '✓' : s.status === 'inProgress' ? '•' : '○'}</span><span>${escapeHTML(s.goal)}</span></li>`).join('')}</ol>` : '<p class="synced-card-empty">回复与执行动态会独立更新。</p>'}${task.error ? `<details class="sync-card-error"><summary>进度读取遇到问题，查看详情</summary><pre>${escapeHTML(task.error)}</pre></details>` : ''}<div class="synced-card-actions"><button class="text-button" data-open-sync-task="${escapeHTML(task.id)}">${plan.length > 3 ? `查看全部 ${plan.length} 个步骤` : '查看步骤与动态'}</button><button class="text-button stop-sync" data-stop-sync="${escapeHTML(task.externalThreadId)}" ${syncBusy.has(task.externalThreadId) ? 'disabled' : ''}>取消同步</button></div></article>`;
  }).join('');
}
function renderSyncList() {
  $('sync-selection-summary').textContent = `已选择 ${state.chatSync?.selectedCount || 0} 个聊天 · 最多 ${state.chatSync?.maxChats || 20} 个`;
  const active = new Map((state.chatSync?.chats || []).map(c => [c.threadId, c]));
  const rows = new Map(syncCatalog.map(c => [c.threadId, c]));
  for (const chat of active.values()) if (chat.enabled) rows.set(chat.threadId, { ...rows.get(chat.threadId), ...chat });
  const signature = JSON.stringify([[...rows.values()], [...active.values()].map(c => [c.threadId, c.enabled, c.status]), [...syncBusy]]);
  if (signature === syncRowsSignature) return; syncRowsSignature = signature;
  $('sync-chat-list').innerHTML = [...rows.values()].map(chat => {
    const live = active.get(chat.threadId), enabled = live?.enabled || false, busy = syncBusy.has(chat.threadId);
    return `<label class="sync-chat-row"><input type="checkbox" data-select-sync="${escapeHTML(chat.threadId)}" aria-label="同步：${escapeHTML(chat.title)}" ${enabled ? 'checked' : ''} ${busy ? 'disabled' : ''}><span class="sync-chat-row-copy"><strong>${escapeHTML(chat.title)} ${chat.isCurrent ? '<span class="pill">当前聊天</span>' : ''}</strong><small>勾选后查看这个聊天的进度</small></span><span class="sync-chat-row-status ${live?.status === 'error' ? 'error' : ''}">${busy ? '处理中…' : live?.status === 'error' ? '同步异常' : enabled ? '同步中' : '未选择'}</span></label>`;
  }).join('') || '<p class="field-hint">未找到匹配的聊天，可以修改关键词或刷新列表。</p>';
}
async function loadSyncChats(append = false) {
  const request = ++syncListRequest, search = $('sync-chat-search').value.trim();
  $('sync-list-error').hidden = true; $('sync-refresh').disabled = true; $('sync-load-more').disabled = true;
  if (!append) {
    syncCatalog = (state.chatSync?.chats || []).filter(c => c.enabled || c.isCurrent);
    syncRowsSignature = ''; renderSyncList();
    $('sync-selection-summary').textContent = '正在读取聊天列表…';
  }
  try {
    const params = new URLSearchParams({ search }); if (append && syncNextCursor) params.set('cursor', syncNextCursor);
    const result = await api(`/api/chat-sync/chats?${params}`); if (request !== syncListRequest) return;
    syncCatalog = [...new Map([...(append ? syncCatalog : []), ...result.chats].map(c => [c.threadId, c])).values()];
    syncNextCursor = result.nextCursor; $('sync-load-more').hidden = !syncNextCursor;
    syncRowsSignature = ''; renderSyncList();
  } catch (error) {
    if (request !== syncListRequest) return;
    $('sync-list-error').textContent = explainError(error.message); $('sync-list-error').hidden = false; renderSyncList();
  } finally { if (request === syncListRequest) { $('sync-refresh').disabled = false; $('sync-load-more').disabled = false; } }
}
function applySyncResult(result, threadId) {
  const previous = state.chatSync;
  const snapshot = result.chatSync;
  const entries = new Map((previous?.chats || []).map(chat => [chat.threadId, chat]));
  const entry = snapshot.chats.find(chat => chat.threadId === threadId);
  if (entry) entries.set(threadId, entry);
  const chats = [...entries.values()];
  state.chatSync = { ...(previous && threadId !== snapshot.threadId ? previous : snapshot), chats,
    selectedCount: chats.filter(chat => chat.enabled).length };
  if (result.task) mergeTask(result.task);
  else { state.tasks = state.tasks.filter(t => t.id !== `chat:${threadId}`); if (!current()) selectedId = state.tasks.at(-1)?.id || null; render(); }
}
async function setChatSelection(threadId, enabled) {
  if (syncBusy.has(threadId)) return;
  syncBusy.add(threadId); renderSyncList(); renderSyncedChats();
  try {
    const result = await api(`/api/chat-sync/chats/${encodeURIComponent(threadId)}`, { enabled });
    applySyncResult(result, threadId);
    toast(enabled ? '已开启这个聊天的独立同步。' : '已取消这个聊天的同步，其他聊天继续更新。');
  } catch (error) { toast(explainError(error.message)); render(); }
  finally { syncBusy.delete(threadId); renderSyncList(); renderSyncedChats(); }
}
function renderActivity(task) {
  const items = task?.items || [];
  $('activity-count').textContent = items.length;
  const signature = JSON.stringify([task?.id, items]); if (signature === renderSignature) return;
  renderSignature = signature;
  const prior = $('activity').querySelector('.activity-list');
  const nearBottom = !prior || prior.scrollHeight - prior.scrollTop - prior.clientHeight < 60;
  const scroll = prior?.scrollTop || 0;
  const openIds = new Set([...$('activity').querySelectorAll('details[open]')].map(d => d.dataset.id));
  const names = { userMessage: '你', agentMessage: '助手', plan: '任务计划', commandExecution: '执行命令', fileChange: '更新文件', mcpToolCall: '调用工具', dynamicToolCall: '调用工具', webSearch: '检索资料' };
  $('activity').innerHTML = items.length ? `<div class="activity-list">${items.map(item => `<article class="activity-item ${escapeHTML(item.type)} ${escapeHTML(item.phase || '')}"><span class="activity-avatar">${item.type === 'userMessage' ? '你' : item.type === 'agentMessage' ? '伴' : '⌁'}</span><div class="activity-body"><div class="activity-top">${names[item.type] || '执行动态'}${item.status ? ` · ${escapeHTML(({ completed: '完成', inProgress: '执行中', failed: '失败', declined: '已拒绝' })[item.status] || '处理中')}` : ''}${item.exitCode !== undefined && item.exitCode !== null ? ` · 退出码 ${item.exitCode}` : ''}</div>${['userMessage', 'agentMessage', 'plan'].includes(item.type) ? `<pre>${escapeHTML(item.text || '')}</pre>` : `<details><summary>查看操作详情</summary><pre>${escapeHTML(item.text || item.command || item.paths?.join('\n') || item.tool || '')}</pre></details>`}${item.output ? `<details data-id="${escapeHTML(item.id)}" ${openIds.has(item.id) ? 'open' : ''}><summary>查看命令输出</summary><pre>${escapeHTML(item.output)}</pre></details>` : ''}</div></article>`).join('')}</div>` : '<div class="activity-empty">任务开始后，这里会记录指令、执行动作和 助手 的回复。</div>';
  const list = $('activity').querySelector('.activity-list');
  if (list) list.scrollTop = nearBottom ? list.scrollHeight : scroll;
}
function renderRequests(task) {
  const signature = JSON.stringify([task?.id, task?.requests, task?.error]); if (signature === requestsSignature) return;
  requestsSignature = signature;
  $('requests').innerHTML = (task?.requests || []).map((r, i) => `<div class="request-card" data-request-index="${i}"><h3>${r.method === 'item/tool/requestUserInput' ? '助手 需要你补充信息' : '助手 请求操作权限'}</h3>${r.method === 'item/tool/requestUserInput' ? r.params.questions.map((q, qi) => `<label>${escapeHTML(q.question)}${q.options?.length ? `<p>${q.options.map(o => `${escapeHTML(o.label)}：${escapeHTML(o.description)}`).join('<br>')}</p>` : ''}<input ${q.isSecret ? 'type="password"' : ''} data-question-index="${qi}" placeholder="输入你的回答" autocomplete="off"></label>`).join('') : `<p>${escapeHTML(r.params.reason || '请检查具体操作后决定是否允许。')}</p><pre>${escapeHTML(r.params.command || r.params.grantRoot || '文件更改请求')}</pre>`}<div class="settings-row">${r.method === 'item/tool/requestUserInput' ? '<button class="primary" data-answer="input">提交回答</button>' : '<button class="secondary" data-answer="decline">拒绝</button><button class="primary" data-answer="accept">仅允许本次</button>'}</div></div>`).join('') + (task?.error ? `<div class="error-box">操作未完成，请查看问题详情。<details><summary>问题详情</summary><pre>${escapeHTML(task.error)}</pre></details></div>` : '');
}

$('tasks').addEventListener('click', e => { const button = e.target.closest('[data-task]'); if (button) select(button.dataset.task); });
$('chat-sync-enabled').onchange = async e => {
  const enabled = e.target.checked;
  $('chat-sync-enabled').disabled = true;
  try {
    const result = await api('/api/chat-sync', { enabled });
    applySyncResult(result, result.chatSync.threadId);
    toast(result.chatSync.enabled ? '已开启：你可以继续在 助手 当前聊天里发任务。' : '已关闭当前聊天同步。');
  } catch (error) { toast(explainError(error.message)); render(); }
  finally { $('chat-sync-enabled').disabled = false; }
};
$('choose-sync-chats').onclick = () => { $('sync-chats-dialog').showModal(); loadSyncChats(); };
$('sync-search-form').onsubmit = e => { e.preventDefault(); loadSyncChats(); };
$('sync-refresh').onclick = () => loadSyncChats();
$('sync-load-more').onclick = () => loadSyncChats(true);
$('sync-selection-done').onclick = () => $('sync-chats-dialog').close();
$('sync-chat-list').onchange = e => { const input = e.target.closest('[data-select-sync]'); if (input) setChatSelection(input.dataset.selectSync, input.checked); };
$('synced-chat-cards').onclick = e => { const open = e.target.closest('[data-open-sync-task]'), stop = e.target.closest('[data-stop-sync]'); if (open) { select(open.dataset.openSyncTask); $('task-title').scrollIntoView({ behavior: 'smooth', block: 'center' }); } if (stop) setChatSelection(stop.dataset.stopSync, false); };
for (const mode of ['queue', 'tree']) $(`view-${mode}`).onclick = () => { view = mode; storage.set('companion.view', view); render(); };
for (const button of document.querySelectorAll('.close-dialog')) button.onclick = () => button.closest('dialog').close();
for (const dialog of document.querySelectorAll('dialog')) dialog.addEventListener('click', e => { if (e.target === dialog) { const r = dialog.getBoundingClientRect(); if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dialog.close(); } });
function newTask() { $('new-cwd').value = state.cwd || ''; document.querySelector('#new-dialog .advanced-settings').open = false; $('new-title').value = ''; $('new-dialog').showModal(); }
$('new-task').onclick = newTask;
$('load-models').onclick = async () => {
  $('load-models').disabled = true;
  try {
    const models = await api('/api/models');
    $('new-model').innerHTML = '<option value="">账户默认可用模型</option>' + models.map(m => `<option value="${escapeHTML(m.id)}">${escapeHTML(m.name)}${m.inputModalities?.includes('audio') ? ' · 支持音频' : ''}</option>`).join('');
    $('model-hint').textContent = `已读取 ${models.length} 个模型。语音转文字可用于任意模型；原生音频附件需模型支持。`;
  } catch (error) { toast(explainError(error.message)); } finally { $('load-models').disabled = false; }
};
$('connect-button').onclick = async () => { try { await api('/api/connect', {}); toast('助手 已连接，可以开始工作。'); } catch (e) { toast(explainError(e.message)); } };
$('new-form').onsubmit = async e => {
  e.preventDefault(); $('create-button').disabled = true;
  try { const task = await api('/api/tasks', { title: $('new-title').value.trim() || '新任务', cwd: $('new-cwd').value.trim(), model: $('new-model').value || undefined }); mergeTask(task); $('new-dialog').close(); $('command').focus(); toast('任务已创建，发送第一条指令吧。'); }
  catch (error) { toast(explainError(error.message)); } finally { $('create-button').disabled = false; }
};
async function demo() {
  try { if (state.tasks.some(t => t.mode === 'demo' && t.status === 'running')) { select(state.tasks.find(t => t.mode === 'demo' && t.status === 'running').id); return; } mergeTask(await api('/api/demo', {})); }
  catch (e) { toast(explainError(e.message)); }
}
$('demo-button').onclick = demo;
$('steps').addEventListener('click', e => { if (e.target.closest('[data-demo]')) demo(); });
$('interrupt-button').onclick = async () => { try { await api(`/api/tasks/${encodeURIComponent(selectedId)}/interrupt`, {}); toast('已发送中断请求，等待 助手 确认。'); } catch (e) { toast(explainError(e.message)); } };
document.querySelectorAll('[data-prompt]').forEach(button => { button.onclick = () => { $('command').value = button.dataset.prompt; $('command').focus(); }; });
$('command').onkeydown = e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); $('command-form').requestSubmit(); } };
$('command-form').onsubmit = async e => {
  e.preventDefault(); if (sending) return;
  const text = $('command').value.trim(); if (!text && !attachment) { toast('先写下一条指令，或添加语音。'); return; }
  if (current() && current().mode !== 'live') { toast('这个任务仅供查看，请点击「新建任务」再发送。'); return; }
  sending = true; render();
  try {
    let task = current(); if (!task) { task = await api('/api/tasks', {}); mergeTask(task); }
    const sentAttachment = attachment;
    await api(`/api/tasks/${encodeURIComponent(task.id)}/send`, { text, audioId: sentAttachment?.id });
    if ($('command').value.trim() === text) $('command').value = '';
    if (attachment === sentAttachment) { attachment = null; showAttachment(); }
    toast('指令已送达 助手。');
  } catch (error) { toast(explainError(error.message)); } finally { sending = false; render(); }
};
$('requests').onclick = async e => {
  const button = e.target.closest('[data-answer]'); if (!button) return;
  const card = button.closest('[data-request-index]'), task = current(), request = task.requests[Number(card.dataset.requestIndex)];
  button.disabled = true;
  try {
    const payload = { requestId: request.id };
    if (button.dataset.answer === 'input') {
      payload.answers = {};
      for (const [i, q] of request.params.questions.entries()) payload.answers[q.id] = { answers: [card.querySelector(`[data-question-index="${i}"]`).value.trim()] };
    } else payload.decision = button.dataset.answer;
    await api(`/api/tasks/${encodeURIComponent(task.id)}/answer`, payload); toast('已提交给 助手。');
  } catch (error) { toast(explainError(error.message)); button.disabled = false; }
};
$('history-button').onclick = async () => {
  $('history-dialog').showModal(); $('history-list').textContent = '正在读取…';
  try {
    const list = await api('/api/history');
    $('history-list').innerHTML = list.length ? list.map(t => `<button class="history-item" data-watch="${escapeHTML(t.id)}"><strong>${escapeHTML(t.title)}</strong><small>${escapeHTML(new Date(t.updatedAt).toLocaleString('zh-CN'))}</small></button>`).join('') : '<p class="muted">还没有找到 助手 历史任务。</p>';
  } catch (error) { $('history-list').textContent = explainError(error.message); }
};
$('history-list').onclick = async e => { const b = e.target.closest('[data-watch]'); if (!b) return; b.disabled = true; try { mergeTask(await api(`/api/tasks/${encodeURIComponent(b.dataset.watch)}/watch`, {})); $('history-dialog').close(); } catch (error) { toast(explainError(error.message)); b.disabled = false; } };
$('export-button').onclick = () => {
  if (!current()) { toast('还没有可导出的任务。'); return; }
  const url = URL.createObjectURL(new Blob([JSON.stringify(current(), null, 2)], { type: 'application/json' }));
  const link = document.createElement('a'); link.href = url; link.download = `codex-task-${current().id}.json`; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
};

async function uploadAudio(file) {
  if (file.size > 20 * 1024 * 1024) throw new Error('音频不能超过 20 兆字节。');
  if (!file.size) throw new Error('音频是空的，请重新录音。');
  $('voice-status').textContent = '音频上传中…';
  const fallback = { mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', webm: 'audio/webm', ogg: 'audio/ogg', flac: 'audio/flac', aac: 'audio/aac' };
  const type = file.type || fallback[file.name.split('.').at(-1).toLowerCase()] || 'application/octet-stream';
  if (state.transcriptionAvailable) {
    $('voice-status').textContent = '正在转写语音…';
    const response = await fetch('/api/transcribe', { method: 'POST', headers: { 'Content-Type': type }, body: file });
    const result = await response.json(); if (!response.ok) throw new Error(result.error);
    $('command').value += ($('command').value ? '\n' : '') + result.text;
    $('voice-status').textContent = '转写完成 · 确认后发送';
    toast('语音已转为文字，请检查后发送。'); return;
  }
  if (current()?.inputModalities && !current().inputModalities.includes('audio')) throw new Error('当前模型不支持音频文件。可用麦克风转文字，或配置 OPENAI_TRANSCRIPTION_API_KEY 开启文件转写。');
  const response = await fetch('/api/audio', { method: 'POST', headers: { 'Content-Type': type }, body: file });
  const result = await response.json(); if (!response.ok) throw new Error(result.error);
  attachment = { id: result.audioId, name: file.name }; showAttachment(); toast('语音已添加，点击发送后交给 助手 处理。');
}
function showAttachment() {
  $('audio-attachment').hidden = !attachment;
  $('audio-attachment').innerHTML = attachment ? `♪ ${escapeHTML(attachment.name)} <button type="button" id="remove-audio" aria-label="移除语音附件">×</button>` : '';
  if (attachment) $('remove-audio').onclick = () => { attachment = null; showAttachment(); };
  $('voice-status').textContent = attachment ? '音频附件待发送' : '文字 / 语音';
}
$('attach-button').onclick = () => $('audio-input').click();
$('audio-input').onchange = async () => { const f = $('audio-input').files[0]; if (!f) return; try { await uploadAudio(f); } catch (e) { toast(explainError(e.message)); showAttachment(); } finally { $('audio-input').value = ''; } };
function stopTracks() { mediaStream?.getTracks().forEach(t => t.stop()); mediaStream = null; clearTimeout(recordingTimer); }
function voiceUI(active) { listening = active; $('mic-button').classList.toggle('recording', active); $('mic-button').setAttribute('aria-label', active ? '停止语音输入' : '语音输入'); $('voice-status').textContent = active ? '正在听…点击停止' : '文字 / 语音'; }
$('mic-button').onclick = async () => {
  if (listening) { recognition?.stop(); if (recorder?.state === 'recording') recorder.stop(); return; }
  const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (Speech && !state.transcriptionAvailable) {
    try {
      recognition = new Speech(); recognition.lang = 'zh-CN'; recognition.interimResults = true; recognition.continuous = true;
      const base = $('command').value; let final = '';
      recognition.onresult = e => { let interim = ''; for (let i = e.resultIndex; i < e.results.length; i++) { if (e.results[i].isFinal) final += e.results[i][0].transcript; else interim += e.results[i][0].transcript; } $('command').value = base + (base ? '\n' : '') + final + interim; };
      recognition.onerror = e => { voiceUI(false); toast(`语音识别${({ 'not-allowed': '权限未开启', network: '网络不可用', 'no-speech': '未听到声音', 'audio-capture': '找不到麦克风' })[e.error] || '暂不可用'}。可用「＋」上传音频。`); };
      recognition.onend = () => { voiceUI(false); clearTimeout(recordingTimer); showAttachment(); };
      recognition.start(); voiceUI(true); recordingTimer = setTimeout(() => recognition?.stop(), 60000);
    } catch (e) { voiceUI(false); toast(explainError(e.message)); }
  } else {
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) { toast('当前浏览器不支持录音，请使用 支持语音识别的浏览器，或上传音频文件。'); return; }
    try {
      mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      recorder = new MediaRecorder(mediaStream); const chunks = [];
      recorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
      recorder.onerror = () => { voiceUI(false); stopTracks(); toast('录音失败，请检查麦克风。'); };
      recorder.onstop = async () => { voiceUI(false); stopTracks(); const mime = recorder.mimeType; try { await uploadAudio(new File(chunks, mime.includes('mp4') ? '语音指令.m4a' : '语音指令.webm', { type: mime })); } catch (e) { toast(explainError(e.message)); showAttachment(); } };
      recorder.start(); voiceUI(true); recordingTimer = setTimeout(() => { if (recorder.state === 'recording') recorder.stop(); }, 60000);
    } catch (e) { stopTracks(); voiceUI(false); toast(`无法使用麦克风：${e.message}`); }
  }
};

function soundDB() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('codex-companion', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('settings');
    request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
  });
}
async function soundStore(value, write = false) {
  const db = await soundDB();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('settings', write ? 'readwrite' : 'readonly'); const store = tx.objectStore('settings');
      const request = write ? value === null ? store.delete('sound') : store.put(value, 'sound') : store.get('sound');
      tx.oncomplete = () => resolve(request.result); tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error || new Error('保存被取消'));
    });
  } finally { db.close(); }
}
function soundLabels() {
  $('sound-enabled').checked = settings.enabled; $('volume').value = settings.volume;
  $('sound-label').textContent = soundName ? `自定义提示音 · ${soundName}` : '默认提示音';
  $('custom-sound-name').textContent = soundName || '选择电脑里的音频文件';
}
function saveSoundSettings() { storage.set('companion.sound', settings); soundLabels(); }
function unlockAudio() {
  try { const AudioCtx = window.AudioContext || window.webkitAudioContext; if (AudioCtx) { audioContext ||= new AudioCtx(); if (audioContext.state === 'suspended') audioContext.resume().catch(() => {}); } } catch { /* handled when playing */ }
}
document.addEventListener('pointerdown', unlockAudio);
document.addEventListener('keydown', unlockAudio);
async function playSound(force = false) {
  if (!settings.enabled && !force) return;
  if (sound) {
    const audio = new Audio(soundURL); audio.volume = settings.volume / 100;
    const ended = new Promise(resolve => { audio.onended = resolve; audio.onerror = resolve; });
    await audio.play(); await ended; return;
  }
  unlockAudio(); if (!audioContext || audioContext.state !== 'running') throw new Error('浏览器暂未允许播放声音，请点击页面或试听。');
  [659.25, 830.61, 987.77].forEach((frequency, index) => {
    const oscillator = audioContext.createOscillator(), gain = audioContext.createGain();
    oscillator.type = 'sine'; oscillator.frequency.value = frequency;
    const at = audioContext.currentTime + index * .14;
    gain.gain.setValueAtTime(0, at); gain.gain.linearRampToValueAtTime(.16 * settings.volume / 100, at + .025); gain.gain.exponentialRampToValueAtTime(.001, at + .35);
    oscillator.connect(gain); gain.connect(audioContext.destination); oscillator.start(at); oscillator.stop(at + .4);
  });
  await new Promise(resolve => setTimeout(resolve, 850));
}
function notifyCompletion(task) {
  const source = task.chatTitle ? `聊天「${task.chatTitle}」` : task.mode === 'demo' ? '演示' : '助手';
  toast(`${source}：${task.title}，本轮已完成。`);
  completionSoundQueue = completionSoundQueue.catch(() => {}).then(() => {
    if (task.mode === 'chat' && !state.chatSync?.chats.some(chat => chat.threadId === task.externalThreadId && chat.enabled)) return;
    return playSound();
  }).catch(error => toast(`任务已完成。${error.message}`));
  if (settings.notifications && window.Notification?.permission === 'granted') {
    try { new Notification(task.chatTitle ? `助手 · ${task.chatTitle}` : task.mode === 'demo' ? '演示完成' : '助手 工作完成', { body: task.title, tag: `${task.id}/${task.completion.id}` }); } catch { /* some mobile browsers require service workers */ }
  }
}
const openSettings = () => $('settings-dialog').showModal();
$('settings-button').onclick = openSettings; $('sound-settings').onclick = openSettings;
$('sound-enabled').onchange = e => { settings.enabled = e.target.checked; saveSoundSettings(); };
$('volume').oninput = e => { settings.volume = Number(e.target.value); saveSoundSettings(); };
$('test-sound').onclick = () => playSound(true).catch(error => toast(explainError(error.message)));
$('sound-input').onchange = async () => {
  const file = $('sound-input').files[0]; if (!file) return;
  let url;
  try {
    if (file.size > 10 * 1024 * 1024) throw new Error('提示音上限 10 兆字节，建议使用较短的片段。');
    url = URL.createObjectURL(file); const probe = new Audio(url);
    await new Promise((resolve, reject) => { const timeout = setTimeout(() => reject(new Error('音频读取超时。')), 5000); probe.onloadedmetadata = () => { clearTimeout(timeout); resolve(); }; probe.onerror = () => { clearTimeout(timeout); reject(new Error('浏览器无法播放这个音频格式。')); }; });
    await soundStore({ blob: file, name: file.name }, true);
    if (soundURL) URL.revokeObjectURL(soundURL); sound = file; soundName = file.name; soundURL = url; url = null; soundLabels(); toast('提示音已保存，下次打开仍然可用。');
  } catch (error) { toast(explainError(error.message)); } finally { if (url) URL.revokeObjectURL(url); $('sound-input').value = ''; }
};
$('reset-sound').onclick = async () => { try { await soundStore(null, true); if (soundURL) URL.revokeObjectURL(soundURL); sound = null; soundName = ''; soundURL = null; soundLabels(); toast('已恢复默认提示音。'); } catch (error) { toast(explainError(error.message)); } };
$('notification-button').onclick = async () => {
  if (!window.Notification) { toast('浏览器不支持桌面通知。'); return; }
  const permission = await Notification.requestPermission(); settings.notifications = permission === 'granted'; saveSoundSettings(); toast(settings.notifications ? '桌面通知已开启。' : '未开启通知，可在浏览器权限设置中调整。');
};
soundLabels();
soundStore().then(saved => { if (saved?.blob) { sound = saved.blob; soundName = saved.name; soundURL = URL.createObjectURL(sound); soundLabels(); } }).catch(() => {});
const stream = new EventSource('/api/events');
stream.addEventListener('state', e => { try { update(JSON.parse(e.data)); $('stream-status').textContent = '实时连接正常'; $('stream-status').classList.remove('offline'); } catch (error) { console.error(error); } });
stream.onerror = () => { $('stream-status').textContent = '连接中断，自动重连中'; $('stream-status').classList.add('offline'); };
window.addEventListener('beforeunload', () => { stream.close(); recognition?.abort(); if (recorder?.state === 'recording') recorder.stop(); stopTracks(); if (soundURL) URL.revokeObjectURL(soundURL); });
render();

if (location.hash === '#sound') openSettings();
window.addEventListener('hashchange', () => { if (location.hash === '#sound' && !$('settings-dialog').open) openSettings(); });

$('new-cwd').addEventListener('invalid', () => { document.querySelector('#new-dialog .advanced-settings').open = true; });
