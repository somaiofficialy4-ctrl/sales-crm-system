import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync, readdirSync, readlinkSync } from 'node:fs';
import process from 'node:process';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';

function procStat(pid) {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const fields = stat.slice(stat.lastIndexOf(')') + 2).trim().split(/\s+/);
    if (['Z', 'X'].includes(fields[0])) return;
    return { pid, session: Number(fields[3]), started: fields[19] };
  } catch (error) {
    if (!['ENOENT', 'ESRCH', 'EACCES', 'EPERM'].includes(error.code)) throw error;
  }
}

export async function waitFor(check, timeout, message) {
  const deadline = performance.now() + timeout;
  do {
    const result = await check();
    if (result) return result;
    await delay(100);
  } while (performance.now() < deadline);
  throw new Error(typeof message === 'function' ? message() : message);
}

export function launchOwned(executable, args, cwd, env) {
  // A new Linux session survives reparenting and is unique to this launch.
  const child = spawn(executable, args, { cwd, env, detached: true, stdio: ['ignore', 'ignore', 'pipe'] });
  let output = '';
  let status;
  child.stderr.on('data', chunk => { output += chunk; });
  const exited = new Promise(resolve => {
    child.once('error', error => {
      status = { error: error.message };
      resolve(status);
    });
    child.once('close', (code, signal) => {
      status ??= { code, signal };
      resolve(status);
    });
  });

  function owns(entry) {
    if (!entry || !child.pid) return false;
    if (entry.session === child.pid) return true;
    // Also track helpers that start a new session while retaining the private cwd.
    try {
      return readlinkSync(`/proc/${entry.pid}/cwd`) === cwd;
    } catch (error) {
      if (!['ENOENT', 'ESRCH', 'EACCES', 'EPERM'].includes(error.code)) throw error;
      return false;
    }
  }

  function live() {
    return readdirSync('/proc')
      .filter(name => /^\d+$/.test(name))
      .map(name => procStat(Number(name)))
      .filter(owns);
  }

  function signal(entry, name) {
    const current = procStat(entry.pid);
    if (!owns(current) || current.started !== entry.started) return;
    try {
      process.kill(entry.pid, name);
    } catch (error) {
      if (error.code !== 'ESRCH') throw error;
    }
  }

  async function drained(timeout) {
    await waitFor(() => live().length === 0, timeout,
      () => `Launch ${child.pid} still owns PIDs ${live().map(entry => entry.pid).join(', ')}`);
  }

  async function cleanup() {
    const deadline = performance.now() + 8000;
    // Give the application a chance to close before terminating its launcher.
    if (launch.main) signal(launch.main, 'SIGTERM');
    else for (const entry of live()) signal(entry, 'SIGTERM');
    while (live().length && performance.now() < deadline) await delay(100);
    // Rescan after each round in case a wrapper forked during cleanup.
    await waitFor(() => {
      const remaining = live();
      for (const entry of remaining) signal(entry, 'SIGKILL');
      return remaining.length === 0;
    }, 5000, () => `Preserving fixture: launch ${child.pid} still owns PIDs ${live().map(entry => entry.pid).join(', ')}`);
  }

  const launch = {
    pid: child.pid,
    get output() { return output; },
    get status() { return status; },
    exited,
    live,
    signal,
    drained,
    cleanup,
    identifyMain(pid) {
      const entry = procStat(pid);
      assert(owns(entry), `Inspector PID ${pid} does not belong to launch ${child.pid}`);
      launch.main = entry;
      return entry;
    }
  };
  return launch;
}
