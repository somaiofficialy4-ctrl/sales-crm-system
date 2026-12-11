import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import process from 'node:process';
import test from 'node:test';
import { launchOwned, waitFor } from './packaged-linux-processes.mjs';

const idle = 'setInterval(() => {}, 1000)';

test('cleans up a reparented main without Playwright and preserves launcher exit 127', { skip: process.platform !== 'linux' }, async () => {
  const fixture = await mkdtemp(resolve('dist/lifecycle-test-'));
  const owned = launchOwned(process.execPath, ['-e', `
    const child = require('node:child_process').spawn(process.execPath,
      ['-e', ${JSON.stringify(idle)}], { stdio: 'ignore' });
    require('node:fs').writeSync(2, String(child.pid));
    child.unref();
    process.exit(127);
  `], fixture, {});
  try {
    assert.deepEqual(await owned.exited, { code: 127, signal: null });
    const main = owned.identifyMain(Number(owned.output.trim()));
    assert.notEqual(main.pid, owned.pid);
    assert.deepEqual(owned.live().map(entry => entry.pid), [main.pid]);
  } finally {
    await owned.cleanup();
    assert.deepEqual(owned.live(), []);
    await rm(fixture, { recursive: true, force: true });
  }
});

test('duplicate timeout cleanup leaves the primary launch running', { skip: process.platform !== 'linux' }, async () => {
  const fixture = await mkdtemp(resolve('dist/lifecycle-test-'));
  const primaryDir = join(fixture, 'primary');
  const duplicateDir = join(fixture, 'duplicate');
  await Promise.all([mkdir(primaryDir), mkdir(duplicateDir)]);
  const primary = launchOwned(process.execPath, ['-e', idle], primaryDir, {});
  const duplicate = launchOwned(process.execPath, ['-e', idle], duplicateDir, {});
  try {
    await waitFor(() => primary.live().length && duplicate.live().length, 3000, 'Synthetic launches missing');
    await assert.rejects(duplicate.drained(100), /still owns PIDs/);
    await duplicate.cleanup();
    assert.deepEqual(duplicate.live(), []);
    assert.deepEqual(primary.live().map(entry => entry.pid), [primary.pid]);
  } finally {
    await Promise.all([primary.cleanup(), duplicate.cleanup()]);
    await rm(fixture, { recursive: true, force: true });
  }
});
