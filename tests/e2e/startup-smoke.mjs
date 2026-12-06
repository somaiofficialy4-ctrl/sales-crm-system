/* global fetch, AbortSignal, setTimeout, process, performance, console */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import assert from 'node:assert/strict';

const directory = mkdtempSync(
  join(tmpdir(), 'sales-crm-smoke-')
);

const processes = [];

function start(command, args, cwd) {
  const child = spawn(command, args, {
    cwd,
    stdio: 'inherit'
  });

  processes.push(child);
  return child;
}

async function waitFor(url) {
  for (let i = 0; i < 60; i++) {
    try {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(1000)
      });

      if (response.ok) return response;
    } catch {
      // Server may still be starting.
    }

    await new Promise(resolve => setTimeout(resolve, 250));
  }

  throw new Error(`Startup timeout: ${url}`);
}

const root = process.cwd();

try {
  const started = performance.now();

  start(
    join(root, 'node_modules/.bin/tsx'),
    [join(root, 'src/server/index.ts')],
    directory
  );

  start(
    join(root, 'node_modules/.bin/vite'),
    [],
    root
  );

  const health = await waitFor(
    'http://127.0.0.1:3000/api/health'
  );

  assert.equal((await health.json()).status, 'ok');

  const frontend = await waitFor(
    'http://127.0.0.1:5173/'
  );

  assert.match(await frontend.text(), /id="root"/);

  const proxy = await waitFor(
    'http://127.0.0.1:5173/api/auth/status'
  );

  assert.equal(
    (await proxy.json()).setupRequired,
    true
  );

  const unauthorized = await fetch(
    'http://127.0.0.1:5173/api/auth/me'
  );

  assert.equal(unauthorized.status, 401);

  console.log('PASS: Backend startup');
  console.log('PASS: Frontend startup');
  console.log('PASS: API proxy');
  console.log('PASS: First-run setup status');
  console.log('PASS: Unauthorized access rejected');

  console.log(
    'Startup verification:',
    Math.round(performance.now() - started),
    'ms'
  );
} finally {
  await Promise.all(processes.map(async child => {
    if (child.exitCode !== null ||
        child.signalCode !== null) return;

    const exited = once(child, 'exit');
    child.kill('SIGTERM');
    await exited;
  }));

  rmSync(directory, {
    recursive: true,
    force: true
  });

  console.log('PASS: Temporary test database removed');
}
