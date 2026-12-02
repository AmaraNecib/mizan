import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { stopWorkerd, testWorkerd } from './workerd.mjs';

// Exercise the same child listeners and finally block as the packed runtime probe.
for (const scenario of ['captures output after exit', 'reports both failures', 'reports only the verification failure after error then close']) {
  test(`failed runtime probe ${scenario}`, async t => {
    const closes = scenario === 'captures output after exit';
    const errorThenClose = scenario.startsWith('reports only');
    const cwd = await mkdtemp(join(tmpdir(), 'mizan-probe-'));
    t.after(() => rm(cwd, { recursive: true, force: true }));
    await mkdir(join(cwd, 'node_modules/@mizan/core/dist'), { recursive: true });
    let spawned = false;
    const signalError = new Error('signal failed');
    const spawnChild = () => {
      spawned = true;
      const child = Object.assign(new EventEmitter(), {
        pid: 123, exitCode: closes ? 1 : null, signalCode: null,
        stdout: new PassThrough(), stderr: new PassThrough(), unref() {},
        kill() {
          // Advance the shutdown deadline only after the signal has been attempted.
          if (!closes && !errorThenClose) setImmediate(() => t.mock.timers.tick(2000));
          throw signalError;
        },
      });
      if (closes) setImmediate(() => {
        child.emit('exit', 1);
        setImmediate(() => { child.stderr.write('last diagnostic'); child.emit('close', 1); });
      });
      else queueMicrotask(() => {
        child.emit('error', new Error('probe failed'));
        if (errorThenClose) setImmediate(() => child.emit('close', 1));
      });
      return child;
    };
    t.mock.timers.enable({ apis: ['setTimeout'] });
    await assert.rejects(testWorkerd({ cwd, mode: 'core', executable: process.execPath, spawnChild }), error => {
      if (errorThenClose) {
        assert.equal(error.code, 'ERR_ASSERTION');
        assert.match(error.message, /workerd did not become ready: Error: probe failed/);
      } else if (closes) assert.match(error.message, /did not become ready/);
      else {
        assert(error instanceof AggregateError);
        assert.equal(error.errors.length, 2);
        assert.match(error.errors[0].message, /did not become ready: Error: probe failed/);
        assert.match(error.errors[1].message, /did not close.*pid 123/);
        assert.equal(error.errors[1].cause, signalError);
      }
      return true;
    });
    assert(spawned);
    if (closes) assert.equal(await readFile(join(cwd, 'workerd.log'), 'utf8'), 'last diagnostic');
  });
}

test('a failed signal racing with close is not proof the child is still running', async () => {
  let attempts = 0;
  const child = { pid: 1, exitCode: null, signalCode: null, kill() { attempts++; throw Error('already gone'); } };
  await stopWorkerd(child, Promise.resolve());
  assert.equal(attempts, 1);
});

for (const onSignal of ['SIGTERM', 'SIGKILL', null]) {
  test(`bounded shutdown: exit on ${onSignal ?? 'neither signal'}`, { timeout: 1500 }, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let finish;
    const closed = new Promise(resolve => { finish = resolve; });
    const calls = [];
    const child = { pid: 1, exitCode: null, signalCode: null,
      kill(signal) {
        calls.push(signal);
        if (signal === onSignal) finish();
        else queueMicrotask(() => t.mock.timers.tick(2000));
        return true;
      },
      stdout: { destroy() { calls.push('stdout'); } }, stderr: { destroy() { calls.push('stderr'); } },
      unref() { calls.push('unref'); } };
    const shutdown = stopWorkerd(child, closed);
    if (!onSignal) await assert.rejects(shutdown, /did not close/);
    else await shutdown;
    assert.deepEqual(calls, onSignal === 'SIGTERM' ? ['SIGTERM'] : onSignal === 'SIGKILL' ? ['SIGTERM','SIGKILL'] : ['SIGTERM','SIGKILL','stdout','stderr','unref']);
  });
}
