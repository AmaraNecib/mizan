import assert from 'node:assert/strict';
import test from 'node:test';
import { stopWorkerd } from './workerd.mjs';

for (const onSignal of ['SIGTERM', 'SIGKILL', null]) {
  test(`bounded shutdown: exit on ${onSignal ?? 'neither signal'}`, { timeout: 1500 }, async () => {
    let finish;
    const closed = new Promise(resolve => { finish = resolve; });
    const calls = [];
    const child = { pid: 1, exitCode: null, signalCode: null,
      kill(signal) { calls.push(signal); if (signal === onSignal) finish(); return true; },
      stdout: { destroy() { calls.push('stdout'); } }, stderr: { destroy() { calls.push('stderr'); } },
      unref() { calls.push('unref'); } };
    const shutdown = stopWorkerd(child, closed, 10);
    if (!onSignal) await assert.rejects(shutdown, /did not close/);
    else await shutdown;
    assert.deepEqual(calls, onSignal === 'SIGTERM' ? ['SIGTERM'] : onSignal === 'SIGKILL' ? ['SIGTERM','SIGKILL'] : ['SIGTERM','SIGKILL','stdout','stderr','unref']);
  });
}
