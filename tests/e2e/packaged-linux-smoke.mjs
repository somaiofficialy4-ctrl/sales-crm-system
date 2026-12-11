import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { URL } from 'node:url';
import { chromium } from '@playwright/test';
import { launchOwned, waitFor } from './packaged-linux-processes.mjs';

assert.equal(process.platform, 'linux');
assert.equal(process.argv.length, 3, 'Pass an extracted DEB executable or the AppImage');
const executable = resolve(process.argv[2]);
const appImage = executable.endsWith('.AppImage');
const appRun = executable.endsWith('/AppRun');
if (appImage || appRun) {
  const probe = spawnSync('unshare', ['-Ur', 'true'], { stdio: 'ignore' });
  assert.equal(probe.status, 0, 'AppRun would add --no-sandbox on this host. Use the extracted Electron executable for a separate payload qualification.');
}
const fixture = await mkdtemp(resolve('dist/linux-smoke-'));
const home = join(fixture, 'home');
const data = join(fixture, 'data');
const appData = join(data, 'sales-crm-system');
const env = {
  PATH: process.env.PATH,
  DISPLAY: process.env.DISPLAY,
  XAUTHORITY: process.env.XAUTHORITY,
  HOME: home,
  XDG_DATA_HOME: data,
  XDG_CONFIG_HOME: join(fixture, 'config'),
  XDG_CACHE_HOME: join(fixture, 'cache'),
  APPIMAGE_EXTRACT_AND_RUN: '1'
};
const email = 'packaging-smoke@example.test';
const password = 'Synthetic test password 0123!';
const launches = [];
let interrupted;
let browser;

async function launch(args) {
  assert(!interrupted, 'Smoke test interrupted');
  const cwd = await mkdtemp(join(fixture, 'launch-'));
  assert(!interrupted, 'Smoke test interrupted');
  const owned = launchOwned(executable, args, cwd, { ...env, TMPDIR: cwd });
  launches.push(owned);
  return owned;
}

async function protocol(endpoint, method, params) {
  const socket = new globalThis.WebSocket(endpoint);
  try {
    return await new Promise((resolve, reject) => {
      const fail = () => reject(new Error(`${method}: inspector disconnected`));
      socket.addEventListener('error', fail, { once: true });
      socket.addEventListener('close', fail, { once: true });
      globalThis.AbortSignal.timeout(5000).addEventListener('abort', () => {
        reject(new Error(`${method}: inspector timed out`));
      }, { once: true });
      socket.addEventListener('message', ({ data }) => {
        const response = JSON.parse(data);
        if (response.id !== 1) return;
        const exception = response.result?.exceptionDetails;
        const error = response.error?.message ?? exception?.exception?.description ?? exception?.text;
        if (error) reject(new Error(error));
        else resolve(response.result);
      });
      socket.addEventListener('open', () => {
        socket.send(JSON.stringify({
          id: 1,
          method,
          params
        }));
      }, { once: true });
    });
  } finally {
    socket.close();
  }
}

async function start(...args) {
  const owned = await launch(['--inspect=127.0.0.1:0', '--remote-debugging-port=0', ...args]);
  const endpointFrom = (pattern, name) => waitFor(() => {
    if (owned.status) throw new Error(`Launcher exited during startup: ${JSON.stringify(owned.status)}\n${owned.output}`);
    return owned.output.match(pattern)?.[1];
  }, 30000, () => `Timed out waiting for ${name}\n${owned.output}`);
  const inspector = await endpointFrom(/Debugger listening on (ws:\/\/127\.0\.0\.1:\d+\/\S+)/, 'Electron main inspector');
  const endpoint = await endpointFrom(/DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/\S+)/, 'Chromium inspector');
  const { processInfo } = await protocol(endpoint, 'SystemInfo.getProcessInfo');
  const main = owned.identifyMain(processInfo.find(entry => entry.type === 'browser')?.id);
  const mainArgs = (await readFile(`/proc/${main.pid}/cmdline`, 'utf8')).split('\0');
  assert(!mainArgs.includes('--no-sandbox'));
  globalThis.console.log(`Identified Electron main PID ${main.pid}; launcher PID ${owned.pid}`);
  // Wait for the CRM page to finish initial navigation before attaching Playwright.
  const targetList = new URL(endpoint);
  targetList.protocol = 'http:';
  targetList.pathname = '/json/list';

  await waitFor(async () => {
    const response = await globalThis.fetch(targetList, {
      signal: globalThis.AbortSignal.timeout(2000)
    });
    assert.equal(response.status, 200);
    const targets = await response.json();
    return targets.some(target => {
      if (target.type !== 'page' || !target.url) return false;
      try {
        const url = new URL(target.url);
        return url.protocol === 'http:' &&
          url.hostname === '127.0.0.1' &&
          Boolean(url.port) &&
          ['/setup', '/login'].includes(url.pathname);
      } catch {
        return false;
      }
    });
  }, 20000, 'CRM page did not become ready before Playwright attachment');

  globalThis.console.log('PASS: CRM page ready before Playwright attachment');
  browser = await chromium.connectOverCDP(endpoint, { timeout: 15000, noDefaults: true }).catch(error => {
    throw new Error(`Playwright initialization failed after raw browser CDP answered SystemInfo.getProcessInfo (Electron PID ${main.pid})\n${owned.output}`, { cause: error });
  });
  const browserCdp = await browser.newBrowserCDPSession();
  const page = await waitFor(() => browser.contexts()[0]?.pages()[0], 20000, 'Electron window missing');
  await page.waitForURL(/^http:\/\/127\.0\.0\.1:\d+\/(setup|login)$/);
  const origin = new URL(page.url()).origin;
  // Inspect the actual window preference. A preload-free renderer may expose no named Electron world.
  const preferences = await protocol(inspector, 'Runtime.evaluate', {
    expression: `(() => {
      const require = process.getBuiltinModule('module').createRequire(process.resourcesPath + '/app.asar/package.json');
      const { BrowserWindow } = require('electron');
      const window = BrowserWindow.getAllWindows().find(window => window.webContents.getURL() === ${JSON.stringify(page.url())});
      return window?.webContents.getLastWebPreferences()?.contextIsolation;
    })()`,
    returnByValue: true
  });
  assert.equal(preferences.result?.value, true, 'Electron contextIsolation must be enabled on the CRM window');
  assert.deepEqual(await page.evaluate(() => [
    typeof globalThis.require, typeof globalThis.process, typeof globalThis.electron,
    globalThis.window.open('about:blank') === null
  ]), ['undefined', 'undefined', 'undefined', true]);
  assert.equal(await page.evaluate(() => new Promise(resolve => {
    globalThis.navigator.geolocation.getCurrentPosition(() => resolve(0), error => resolve(error.code));
  })), 1);
  const running = await browserCdp.send('SystemInfo.getProcessInfo');
  const renderers = running.processInfo.filter(entry => entry.type === 'renderer');
  assert(renderers.length > 0);
  for (const renderer of renderers) {
    const status = await readFile(`/proc/${renderer.id}/status`, 'utf8');
    assert.match(status, /^Seccomp:\s+2$/m);
    const args = (await readFile(`/proc/${renderer.id}/cmdline`, 'utf8')).split('\0');
    assert(!args.includes('--no-sandbox'));
  }
  assert.deepEqual(await page.evaluate(async () => (await globalThis.fetch('/api/health')).json()), { status: 'ok' });
  assert.equal((await globalThis.fetch(origin + '/api/health')).status, 403);
  assert.equal((await stat(appData)).mode & 0o777, 0o700);
  assert.equal((await stat(join(appData, 'desktop.sqlite'))).mode & 0o777, 0o600);
  return { page, origin, owned, inspector, endpoint };
}

async function submit(page, emailLabel, button, route, expectedStatus) {
  await page.getByLabel(emailLabel).fill(email);
  await page.getByLabel('Password').fill(password);
  const response = page.waitForResponse(res => res.url().endsWith(route) && res.request().method() === 'POST');
  await page.getByRole('button', { name: button }).click();
  assert.equal((await response).status(), expectedStatus);
  if (route === '/api/auth/setup') {
    await page.waitForURL(url => url.pathname === '/login');
    await page.getByRole('button', { name: 'Sign In' }).waitFor();
    globalThis.console.log('PASS: administrator created and redirected to login');
    return;
  }

  await page.waitForURL(url => !['/setup', '/login'].includes(url.pathname));
  assert.equal(await page.evaluate(async () => (await globalThis.fetch('/api/auth/me')).status), 200);
  globalThis.console.log('PASS: authenticated login');
}

async function login({ page, inspector, origin }) {
  await page.getByRole('button', { name: 'Sign In' }).waitFor();
  assert.equal(await page.evaluate(async () => (await globalThis.fetch('/api/auth/me')).status), 401);
  await submit(page, 'Email', 'Sign In', '/api/auth/login', 200);
  // The CRM uses a custom Electron session partition. Query that partition directly.
  const flags = await protocol(inspector, 'Runtime.evaluate', {
    expression: `(async () => {
      const require = process.getBuiltinModule('module').createRequire(process.resourcesPath + '/app.asar/package.json');
      const { BrowserWindow } = require('electron');
      const origin = ${JSON.stringify(origin)};
      const window = BrowserWindow.getAllWindows().find(window => new URL(window.webContents.getURL()).origin === origin);
      const [cookie] = await window.webContents.session.cookies.get({ url: origin, name: 'session' });
      return cookie && { httpOnly: cookie.httpOnly, sameSite: cookie.sameSite };
    })()`,
    awaitPromise: true,
    returnByValue: true
  });
  assert.deepEqual(flags.result?.value, { httpOnly: true, sameSite: 'strict' });
}

async function request(page, path, status, body, { includeCsrf = true, method = body === undefined ? 'GET' : 'POST' } = {}) {
  const result = await page.evaluate(async ({ path, body, includeCsrf, method }) => {
    const headers = {};
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
      if (includeCsrf) {
        const session = await (await globalThis.fetch('/api/auth/me')).json();
        headers['x-csrf-token'] = session.csrfToken;
      }
    }
    const response = await globalThis.fetch(path, {
      method,
      headers,
      body: JSON.stringify(body)
    });
    return { status: response.status, body: await response.json() };
  }, { path, body, includeCsrf, method });
  assert.equal(result.status, status, path);
  return result.body;
}

async function stop({ origin, owned, inspector, endpoint }) {
  owned.signal(owned.main, 'SIGTERM');
  await owned.drained(15000);
  for (const address of [origin, inspector, endpoint]) {
    const url = new URL(address);
    await assert.rejects(
      globalThis.fetch(`http://${url.host}/`, { signal: globalThis.AbortSignal.timeout(3000) }),
      error => error?.cause?.code === 'ECONNREFUSED',
      `Expected closed listener at ${url.host} after Electron shutdown`
    );
  }
  globalThis.console.log('PASS: Electron processes exited and the backend and both inspectors refuse connections');
  const status = await waitFor(() => owned.status, 3000, 'Launcher did not report its exit status');
  const role = owned.main.pid === owned.pid ? 'Electron executable' : 'AppImage wrapper';
  assert.deepEqual(status, { code: 0, signal: null }, `${role} must exit cleanly after Electron stops\n${owned.output}`);
  globalThis.console.log(`PASS: ${role} exited with status 0`);
  await browser.close();
  browser = undefined;
}

let cleanupPromise;
function cleanup() {
  cleanupPromise ??= (async () => {
    const results = await Promise.allSettled(launches.map(owned => owned.cleanup()));
    const errors = results.filter(result => result.status === 'rejected').map(result => result.reason);
    if (errors.length) throw new AggregateError(errors, `Synthetic fixture retained at ${fixture}`);
    await rm(fixture, { recursive: true, force: true });
  })();
  return cleanupPromise;
}

for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]]) {
  process.once(signal, () => {
    interrupted = signal;
    void cleanup().then(() => process.exit(code), error => {
      globalThis.console.error(error);
      process.exit(1);
    });
  });
}

try {
  await mkdir(home, { mode: 0o700 });
  const first = await start();
  await first.page.getByRole('button', { name: 'Create Admin' }).waitFor();
  const duplicate = await launch([]);
  await duplicate.drained(20000);
  assert.deepEqual(await waitFor(() => duplicate.status, 3000, 'Duplicate did not report its exit status'),
    { code: 0, signal: null }, `Duplicate launch should exit successfully\n${duplicate.output}`);
  await submit(first.page, 'Admin Email', 'Create Admin', '/api/auth/setup', 201);
  await stop(first);

  const second = await start();
  await login(second);
  await request(second.page, '/api/business', 200, { name: 'Synthetic packaged business' }, { method: 'PUT' });
  const customer = { name: 'Synthetic packaged qualification customer', type: 'individual' };
  await request(second.page, '/api/customers', 403, customer, { includeCsrf: false });
  const backups = '/api/admin/operations/backups/';
  const { id: backup } = await request(second.page, backups + 'create', 200, {});
  await request(second.page, backups + 'verify', 200, { id: backup });
  const { staged } = await request(second.page, backups + 'stage', 200, { id: backup });
  assert.match(staged, /^[0-9a-f-]{36}$/);
  const { id: customerId } = await request(second.page, '/api/customers', 201, customer);
  await stop(second);

  const restored = await start(`--crm-restore=${staged}`);
  await login(restored);
  const customerPath = `/api/customers/${customerId}`;
  await request(restored.page, customerPath, 404);
  await stop(restored);

  const recovered = await start('--crm-recover-previous');
  await login(recovered);
  await request(recovered.page, customerPath, 200);
  await stop(recovered);
  globalThis.console.log('PASS: setup, restart authentication, cookie flags, CSRF, single instance, sandbox, loopback gating, backup, restore, previous-generation recovery and clean shutdown');
} finally {
  await cleanup();
  await browser?.close();
}
