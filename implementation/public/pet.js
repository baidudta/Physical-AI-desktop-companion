const tabs = document.querySelectorAll('[data-tab]');
function showTab(name) {
  for (const tab of tabs) {
    const active = tab.dataset.tab === name;
    tab.classList.toggle('active', active);
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
    document.getElementById(`panel-${tab.dataset.tab}`).hidden = !active;
  }
}
tabs.forEach((tab, index) => {
  tab.addEventListener('click', () => showTab(tab.dataset.tab));
  tab.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
    showTab(tabs[next].dataset.tab); tabs[next].focus();
  });
});
let toastTimer;
function toast(message) { const el = document.getElementById('toast'); el.textContent = message; el.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { el.hidden = true; }, 2500); }
document.querySelectorAll('[data-copy]').forEach(button => button.addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(button.dataset.copy); toast('命令已复制'); }
  catch { toast('无法访问剪贴板，请手动复制'); }
}));
async function updateStatus() {
  const label = document.getElementById('service-status');
  const detail = document.getElementById('service-detail');
  const dot = document.getElementById('status-dot');
  try {
    const response = await fetch('/api/state', { cache: 'no-store' });
    if (!response.ok) throw new Error('状态读取失败');
    const state = await response.json();
    dot.classList.add('ok');
    label.textContent = '本地助手正在运行';
    const tasks = Array.isArray(state.tasks) ? state.tasks : [];
    detail.textContent = `${tasks.length} 个任务记录 · ${state.connection?.status === 'connected' ? '任务助手已连接' : '任务助手尚未连接，查看任务时可连接'}`;
  } catch {
    dot.classList.remove('ok'); label.textContent = '暂时读不到助手状态'; detail.textContent = '刷新页面或重新启动本地助手';
  }
}
updateStatus();
setInterval(updateStatus, 15000);

let modeState, switching = false, stoppingRequest = false, modeReadVersion = 0;
const modeButton = document.getElementById('mode-switch');
const stopButton = document.getElementById('mode-stop');
const modeStatus = document.getElementById('mode-status');
function renderMode() {
  const pending = switching || stoppingRequest || ['starting', 'stopping'].includes(modeState?.status);
  const stopping = stoppingRequest || modeState?.status === 'stopping';
  modeButton.disabled = pending || !modeState;
  stopButton.disabled = stoppingRequest || (!modeState?.mode && !switching);
  stopButton.textContent = stoppingRequest ? '正在停止…' : '停止桌宠';
  modeButton.textContent = stopping ? '正在停止，请稍候…' : pending ? '正在切换，请稍候…' : modeState?.mode === 'walking' ? '切换为陪伴' : modeState?.mode === 'companion' ? '切换为走路' : '开始陪伴';
  const error = modeState?.error;
  document.getElementById('mode-error-details').hidden = !error;
  document.getElementById('mode-error-raw').textContent = error || '';
  const reason = error ? /校准/.test(error) ? '暂时不能走路：请先完成机器狗校准，再重试。' : /尚未退出|停车|停止/.test(error) ? '桌宠还没有确认停止，请检查设备后重试停止。' : '没有连接成功。请检查数据线，关闭其他设备程序后重试。' : '';
  modeStatus.textContent = stopping ? '正在停止，请稍候。确认停止后可以重新开始。' : pending ? '正在切换，请稍候。完成后这里会显示当前模式。' : reason || (modeState?.status === 'running' ? `当前：${modeState.mode === 'walking' ? '走路模式' : '陪伴模式'}` : '当前：已停止。点击「开始陪伴」即可开始。');
}
async function readMode() {
  const version = ++modeReadVersion;
  try {
    const response = await fetch('/api/pet-mode', { cache: 'no-store' });
    if (!response.ok) throw new Error();
    const result = await response.json();
    if (version !== modeReadVersion) return;
    modeState = result; renderMode();
  } catch {
    if (version !== modeReadVersion) return;
    modeState = null; renderMode(); modeStatus.textContent = '无法读取模式，请重启本地助手后刷新。';
  }
}
async function setMode(mode) {
  if (mode === 'stopped' ? stoppingRequest : switching) return;
  const isStop = mode === 'stopped';
  if (isStop) stoppingRequest = true;
  else switching = true;
  ++modeReadVersion;
  renderMode();
  try {
    const response = await fetch('/api/pet-mode', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode }) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || '切换失败');
    if (!stoppingRequest || isStop) modeState = result;
  } catch (error) { toast('操作未完成，请查看桌宠状态下的问题说明。'); }
  finally {
    if (isStop) stoppingRequest = false;
    else switching = false;
    if (!switching && !stoppingRequest) await readMode();
    else renderMode();
  }
}
modeButton.addEventListener('click', () => setMode(modeState?.mode === 'companion' ? 'walking' : 'companion'));
stopButton.addEventListener('click', () => setMode('stopped'));
readMode(); setInterval(() => { if (!switching && !stoppingRequest) readMode(); }, 2000);
