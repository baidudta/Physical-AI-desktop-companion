import { spawn } from 'node:child_process';

export function recordPC(name, finished, failed) {
  const capture = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'dshow', '-i', `audio=${name}`,
    '-t', '10', '-ac', '1', '-ar', '16000', '-f', 's16le', 'pipe:1'], { windowsHide: true });
  const data = [];
  let bytes = 0;
  let diagnostics = '', launchError, cancelled = false;
  const timeout = setTimeout(() => capture.kill(), 13000);
  capture.stdin.on('error', () => {});
  capture.stderr.setEncoding('utf8');
  capture.stderr.on('data', chunk => { diagnostics = (diagnostics + chunk).slice(-2000); });
  capture.stdout.on('data', chunk => {
    bytes += chunk.length;
    if (bytes <= 320000) data.push(chunk);
    else capture.kill();
  });
  capture.once('error', error => { launchError = error; });
  capture.once('close', code => {
    clearTimeout(timeout);
    if (cancelled) return;
    if (code === 0) finished(Buffer.concat(data));
    else failed(launchError || new Error(diagnostics.trim() || '录音进程提前退出'));
  });
  return {
    stop() { if (capture.stdin.writable) capture.stdin.write('q\n'); },
    cancel() { cancelled = true; capture.kill(); },
  };
}
