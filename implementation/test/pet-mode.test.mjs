import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PetMode } from '../src/pet-mode.mjs';

async function harness(t, { fail = false, stuck = false, handshakeDelay = 1 } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'pet-mode-'));
  const folder = join(root, 'esp-display-agent/.data/continuous-walk');
  await mkdir(folder, { recursive: true });
  const events = []; let pid = 5000, walking, live = 0, readFailures = 0;
  const timers = [];
  t.after(async () => { timers.forEach(clearInterval); await rm(root, { recursive: true, force: true }); });
  const launch = (_, [program]) => {
    assert.equal(live, 0, 'old process must close before a new one starts');
    live++;
    const child = new EventEmitter(); child.pid = ++pid;
    child.stderr = new PassThrough(); child.stdout = new PassThrough();
    const mode = program.includes('continuous-walk') ? 'walking' : 'companion';
    events.push(`start:${mode}`);
    child.finish = code => { live--; events.push(`close:${mode}`); child.emit('close', code); };
    if (mode === 'companion') timers.push(setTimeout(() => child.stdout.write('COM7 已收到开发板握手。'), handshakeDelay));
    else {
      walking = { pid: child.pid, status: fail ? 'starting' : 'walking', stopFile: join(folder, `${pid}.stop`) };
      if (fail) setTimeout(() => { child.stderr.write('请先确认四腿校准'); child.finish(1); }, 1);
      else if (!stuck) {
        let checking = false, finished = false;
        const timer = setInterval(async () => {
          if (checking || finished) return;
          checking = true;
          try { await readFile(walking.stopFile); finished = true; clearInterval(timer); child.finish(0); } catch { /* Wait for the existing stop-file protocol. */ }
          finally { checking = false; }
        }, 5);
        timers.push(timer);
      }
    }
    return child;
  };
  const manager = new PetMode(root, { launch, readState: async () => {
    if (readFailures-- > 0) throw new SyntaxError('partial JSON during write');
    return walking;
  }, stopCompanion: async child => child.finish(1), startTimeout: 500, stopTimeout: 100 });
  return { manager, events, setFail: value => { fail = value; }, setReadFailures: count => { readFailures = count; } };
}
test('web adapter switches existing programs only after prior process closes', async t => {
  const { manager, events } = await harness(t);
  await manager.switchTo('companion');
  await manager.switchTo('walking');
  assert.equal(manager.snapshot().mode, 'walking');
  await manager.switchTo('companion');
  await manager.switchTo('stopped');
  assert.deepEqual(events, ['start:companion', 'close:companion', 'start:walking', 'close:walking', 'start:companion', 'close:companion']);
  assert.equal(manager.snapshot().status, 'stopped');
});
test('failed startup is reported and concurrent switches are rejected', async t => {
  const { manager } = await harness(t, { fail: true });
  const pending = manager.switchTo('walking');
  await assert.rejects(manager.switchTo('companion'), /正在切换/);
  await assert.rejects(pending, /校准/);
  assert.equal(manager.snapshot().status, 'error');
  await assert.rejects(manager.switchTo('arbitrary-command'), /未知/);
});
test('stop timeout prevents launching companion while walking still owns the port', async t => {
  const { manager, events } = await harness(t, { stuck: true });
  await manager.switchTo('walking');
  await assert.rejects(manager.switchTo('companion'), /尚未退出/);
  assert.deepEqual(events, ['start:walking']);
  assert.equal(manager.snapshot().mode, 'walking');
});
test('repeated round trips, stop and restart never overlap device processes', async t => {
  const { manager, events } = await harness(t);
  for (let round = 0; round < 3; round++) {
    await manager.switchTo('companion');
    const launches = events.length;
    await manager.switchTo('companion');
    assert.equal(events.length, launches, 'same-mode click must not restart');
    await manager.switchTo('walking');
    await manager.switchTo('companion');
    await manager.switchTo('stopped');
  }
  assert.equal(manager.snapshot().status, 'stopped');
});
test('stop can cancel startup before handshake, then companion can restart', async t => {
  const { manager } = await harness(t, { handshakeDelay: 200 });
  const start = manager.switchTo('companion');
  await new Promise(done => setTimeout(done, 10));
  const stop = manager.switchTo('stopped');
  await Promise.all([start, stop]);
  assert.deepEqual(manager.snapshot(), { mode: null, status: 'stopped', error: null });
  await manager.switchTo('companion');
  await manager.switchTo('stopped');
});
test('transient state file writes do not block stopping or reverse switching', async t => {
  const { manager, setReadFailures } = await harness(t);
  await manager.switchTo('walking');
  setReadFailures(2);
  await manager.switchTo('companion');
  assert.equal(manager.snapshot().mode, 'companion');
  await manager.switchTo('stopped');
});
test('failed walk startup can recover to companion and later walk again', async t => {
  const { manager, setFail } = await harness(t, { fail: true });
  await assert.rejects(manager.switchTo('walking'), /校准/);
  await manager.switchTo('companion');
  setFail(false);
  await manager.switchTo('walking');
  await manager.switchTo('stopped');
});
test('service shutdown during startup cancels and cleans up the child', async t => {
  const { manager } = await harness(t, { handshakeDelay: 200 });
  const start = manager.switchTo('companion');
  await new Promise(done => setTimeout(done, 10));
  await Promise.all([start, manager.close()]);
  assert.equal(manager.child, null);
  assert.equal(manager.snapshot().status, 'stopped');
});
