(() => {
  const panel = document.createElement('dialog');
  panel.id = 'voice-task-dialog'; panel.className = 'voice-dialog'; panel.setAttribute('aria-labelledby', 'voice-task-title');
  panel.innerHTML = `<div class="voice-heading"><h2 id="voice-task-title">语音派任务</h2><button type="button" class="voice-close" aria-label="关闭语音入口">关闭</button></div>
    <p>说出要做的事情，核对文字后再发送给电脑上的助手。</p>
    <section class="voice-target"><strong>接收任务的聊天</strong><p id="voice-target-label">正在查看连接…</p><p id="voice-target-hint" role="status"></p><button type="button" id="voice-refresh">刷新连接</button></section>
    <div class="voice-tools"><button type="button" id="voice-record">开始录音</button><button type="button" id="voice-upload">选择录音文件</button><input id="voice-file" type="file" accept="audio/*,.wav,.mp3,.m4a,.webm,.ogg" hidden></div>
    <p id="voice-status" role="status">点击开始录音，最多录制一分钟。</p>
    <label for="voice-draft">核对要发送的任务</label><textarea id="voice-draft" rows="5" maxlength="24000" placeholder="例如：帮我整理这个项目，列出接下来要做的事情。"></textarea>
    <p class="voice-note">录音不会自动发送。你可以先修改文字；发送时会切回原聊天。</p>
    <div class="voice-tools"><button type="button" id="voice-send" class="voice-primary" disabled>确认发送任务</button><button type="button" id="voice-copy">复制文字</button><a href="/">查看任务和确认请求</a></div>
    <p id="voice-result" role="status"></p><details><summary>录音用不了怎么办？</summary><p>先允许浏览器使用麦克风。如果内置浏览器不支持语音识别，可以用电脑上的浏览器打开本网页再试。</p><button type="button" id="voice-copy-url">复制网页地址</button><details><summary>录音文件识别的配置方法</summary><p>在项目的 .env 文件中配置 OPENAI_TRANSCRIPTION_API_KEY，重启本地助手。网页沿用已有的语音转写接口；密钥只保留在服务端。</p></details></details><details id="voice-error" hidden><summary>查看问题详情</summary><pre></pre></details>`;
  document.body.append(panel);
  const $ = id => panel.querySelector(`#${id}`);
  let target, available = false, active = false, transcribing = false, sending = false, sent = false, refreshing = false;
  let recognition, recorder, stream, recordTimer, requestId, generation = 0, pendingPermission = false;
  const browserSpeech = Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
  const showError = (message, raw) => {
    $('voice-result').textContent = message;
    $('voice-error').hidden = !raw;
    $('voice-error').querySelector('pre').textContent = raw || '';
  };
  function update() {
    $('voice-send').disabled = refreshing || sending || transcribing || active || pendingPermission || sent || !target?.available || !$('voice-draft').value.trim();
    $('voice-send').textContent = sending ? '正在发送…' : sent ? '任务已发送' : '确认发送任务';
    $('voice-record').disabled = refreshing || sending || transcribing || pendingPermission;
    $('voice-record').textContent = active ? '结束录音' : pendingPermission ? '等待麦克风权限…' : '开始录音';
    $('voice-upload').disabled = sending || transcribing || active || pendingPermission || !available;
    $('voice-refresh').disabled = refreshing || sending || active || transcribing || pendingPermission;
    $('voice-draft').readOnly = sending || active || transcribing || pendingPermission;
    panel.querySelector('.voice-close').disabled = sending;
  }
  async function json(path, options) {
    const response = await fetch(path, options);
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || '请求未完成。');
    return result;
  }
  async function refresh() {
    if (refreshing) return;
    refreshing = true;
    target = null; update();
    $('voice-target-label').textContent = '正在查看连接…';
    const version = generation;
    try {
      const [selection, state] = await Promise.all([json('/api/voice/target'), json('/api/state')]);
      if (version !== generation || !panel.open) return;
      target = selection; available = state.transcriptionAvailable;
      requestId = crypto.randomUUID(); sent = false;
      $('voice-target-label').textContent = selection.label || '尚未连接到聊天';
      $('voice-target-hint').textContent = selection.message;
      $('voice-status').textContent = available ? '点击开始录音，最多录制一分钟。' : browserSpeech ? '可使用浏览器语音识别；如果无法录音，也可以在下方输入文字。' : '当前浏览器没有语音识别功能。请展开「录音用不了怎么办」，复制地址到电脑浏览器打开。';
    } catch (error) {
      if (version !== generation) return;
      $('voice-target-label').textContent = '连接读取失败';
      $('voice-target-hint').textContent = '请检查本地助手是否运行，再点击刷新连接。';
      showError('暂时无法读取连接。', error.message);
    } finally { if (version === generation) { refreshing = false; update(); } }
  }
  const release = () => { stream?.getTracks().forEach(track => track.stop()); stream = null; clearTimeout(recordTimer); };
  async function transcribe(file) {
    if (!file.size || file.size > 20 * 1024 * 1024) { showError('请使用有声音且不超过二十兆字节的录音。'); update(); return; }
    if (!available) { showError('录音文件识别尚未配置，请改用浏览器语音识别或输入文字。'); update(); return; }
    transcribing = true; update(); $('voice-status').textContent = '正在把语音转成文字…';
    const version = generation;
    try {
      const types = { mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', webm: 'audio/webm', ogg: 'audio/ogg', flac: 'audio/flac', aac: 'audio/aac' };
      const type = file.type || types[file.name?.split('.').at(-1)?.toLowerCase()] || 'audio/webm';
      const result = await json('/api/transcribe', { method: 'POST', headers: { 'Content-Type': type }, body: file });
      if (version !== generation) return;
      $('voice-draft').value += ($('voice-draft').value ? '\n' : '') + result.text;
      sent = false; requestId = crypto.randomUUID();
      $('voice-status').textContent = '已识别，请核对文字，再点击确认发送。';
    } catch (error) { if (version === generation) showError('语音识别未完成。请检查麦克风或稍后重试，已有文字仍保留。', error.message); }
    finally { if (version === generation) { transcribing = false; update(); } }
  }
  $('voice-record').onclick = async () => {
    if (active) { recognition?.stop(); if (recorder?.state === 'recording') recorder.stop(); return; }
    showError('');
    const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
    const version = generation;
    if (!available && Speech) {
      const base = $('voice-draft').value; let final = '';
      recognition = new Speech(); recognition.lang = 'zh-CN'; recognition.interimResults = true; recognition.continuous = true;
      recognition.onresult = event => {
        if (version !== generation) return;
        let interim = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
          if (event.results[i].isFinal) final += event.results[i][0].transcript; else interim += event.results[i][0].transcript;
        }
        $('voice-draft').value = base + (base ? '\n' : '') + final + interim;
      };
      recognition.onerror = event => {
        if (version !== generation) return;
        showError(({ 'not-allowed': '麦克风权限未开启，请在浏览器中允许录音。', network: '语音识别网络不可用，请稍后重试。', 'no-speech': '没有听到声音，请靠近麦克风重试。', 'audio-capture': '找不到麦克风，请检查电脑声音设置。' })[event.error] || '这个浏览器暂时无法识别语音，请换用支持语音识别的浏览器。');
      };
      recognition.onend = () => {
        if (version !== generation) return;
        clearTimeout(recordTimer); active = false; sent = false; requestId = crypto.randomUUID();
        $('voice-status').textContent = '录音已结束，请核对文字后发送。'; update();
      };
      try { recognition.start(); active = true; $('voice-status').textContent = '正在录音，说完后点击「结束录音」。'; recordTimer = setTimeout(() => recognition.stop(), 60000); update(); }
      catch { showError('无法开始语音识别，请检查麦克风权限。'); }
      return;
    }
    if (!available) { showError('当前浏览器没有语音识别功能。请使用支持语音识别的浏览器，或配置录音转文字后再使用。'); return; }
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) { showError('当前浏览器不支持录音，可以选择已有录音文件。'); return; }
    pendingPermission = true; update();
    try {
      const captured = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (version !== generation || !panel.open) { captured.getTracks().forEach(track => track.stop()); return; }
      stream = captured; const recording = recorder = new MediaRecorder(stream); const chunks = [];
      recording.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      recording.onerror = () => { if (version === generation) { active = false; release(); showError('录音失败，请检查麦克风后重试。'); update(); } };
      recording.onstop = () => {
        captured.getTracks().forEach(track => track.stop());
        if (version !== generation) return;
        release();
        active = false;
        transcribe(new Blob(chunks, { type: recording.mimeType }));
      };
      recorder.start(); active = true; $('voice-status').textContent = '正在录音，说完后点击「结束录音」。';
      recordTimer = setTimeout(() => { if (recorder?.state === 'recording') recorder.stop(); }, 60000);
    } catch (error) { release(); if (version === generation) showError('无法使用麦克风，请允许录音权限，并检查电脑声音设置。', error.message); }
    finally { if (version === generation) { pendingPermission = false; update(); } }
  };
  $('voice-upload').onclick = () => $('voice-file').click();
  $('voice-file').onchange = async () => { const file = $('voice-file').files[0]; if (file) await transcribe(file); $('voice-file').value = ''; };
  $('voice-draft').oninput = () => { sent = false; requestId = crypto.randomUUID(); update(); };
  $('voice-refresh').onclick = refresh;
  $('voice-copy').onclick = async () => {
    try { await navigator.clipboard.writeText($('voice-draft').value); showError('文字已复制，可以到原聊天粘贴。'); }
    catch { showError('无法访问剪贴板，请选中文字后手动复制。'); }
  };
  $('voice-copy-url').onclick = async () => {
    try { await navigator.clipboard.writeText(location.origin + '/pet.html'); showError('网页地址已复制，可以到电脑上的浏览器粘贴打开。'); }
    catch { showError('无法复制，请使用浏览器地址栏中的本机地址。'); }
  };
  $('voice-send').onclick = async () => {
    if ($('voice-send').disabled) return;
    sending = true; update(); showError('正在核对聊天并发送任务…');
    try {
      const result = await json('/api/voice/send', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: target.token, text: $('voice-draft').value, requestId }) });
      sent = true; $('voice-draft').value = ''; showError(result.message);
    } catch (error) {
      // Do not automatically retry: a disconnected response may follow a successful submission.
      target = null;
      showError('未能确认发送成功，请先查看原聊天。已有文字已保留；确认未发送后，可刷新连接重试。', error.message);
    } finally { sending = false; update(); }
  };
  function cleanup() {
    generation++; recognition?.abort(); recognition = null;
    if (recorder?.state === 'recording') recorder.stop();
    release(); active = false; transcribing = false; pendingPermission = false; refreshing = false;
  }
  panel.querySelector('.voice-close').onclick = () => { if (!sending) panel.close(); };
  panel.addEventListener('cancel', event => { if (sending) event.preventDefault(); });
  panel.addEventListener('close', cleanup);
  window.addEventListener('beforeunload', cleanup);
  document.querySelectorAll('[data-voice-open]').forEach(button => button.addEventListener('click', () => {
    if (panel.open) return;
    generation++; panel.showModal(); refresh();
  }));
})();
