import { spawn } from 'node:child_process';

export function recordPC(name, finished, failed) {
  const capture = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'dshow', '-i', `audio=${name}`,
    '-t', '10', '-ac', '1', '-ar', '16000', '-f', 's16le', 'pipe:1'], { windowsHide: true });
  const data = [];
  let bytes = 0;
  const timeout = setTimeout(() => capture.kill(), 13000);
  capture.stdin.on('error', () => {});
  capture.stderr.resume();
  capture.stdout.on('data', chunk => {
    bytes += chunk.length;
    if (bytes <= 320000) data.push(chunk);
    else capture.kill();
  });
  capture.once('error', () => {
    clearTimeout(timeout);
    failed();
  });
  capture.once('close', code => {
    clearTimeout(timeout);
    if (code === 0) finished(Buffer.concat(data));
    else failed();
  });
  return {
    stop() { if (capture.stdin.writable) capture.stdin.write('q\n'); },
    cancel() { capture.kill(); },
  };
}
