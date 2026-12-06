/* global fetch, AbortSignal, setTimeout, process, performance, console, localStorage, sessionStorage, document, requestAnimationFrame, window */
import { chromium } from 'playwright';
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
let browser;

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

  browser = await chromium.launch({
    executablePath: '/usr/bin/google-chrome',
    headless: true
  });

  const context = await browser.newContext({
    viewport: { width: 1366, height: 768 },
    colorScheme: 'light'
  });

  const page = await context.newPage();
  page.setDefaultTimeout(15000);

  const pageErrors = [];

  page.on('pageerror', error => {
    pageErrors.push(error.message);
  });

  const base = 'http://127.0.0.1:5173';
  const email = 'browser-admin@example.test';
  const password = 'Synthetic-Browser-Test-2026';

  let passed = 0;

  function pass(message) {
    passed++;
    console.log(`PASS ${passed}: ${message}`);
  }

  async function dashboard() {
    await page.getByRole('heading', {
      name: 'Dashboard',
      exact: true
    }).waitFor();
  }

  async function loginForm() {
    await page.getByRole('heading', {
      name: 'Login',
      exact: true
    }).waitFor();
  }

  await page.goto(base);

  await page.waitForURL('**/setup');

  await page.getByRole('button', {
    name: 'Create Admin'
  }).waitFor();

  pass('First-run setup routing');

  await page.getByLabel('Admin Email').fill(email);
  await page.getByLabel('Password').fill(password);

  await page.getByRole('button', {
    name: 'Create Admin'
  }).click();

  await loginForm();

  pass('Administrator setup');

  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(
    'Incorrect-Browser-Password'
  );

  await page.getByRole('button', {
    name: 'Sign In'
  }).click();

  await page.getByRole('alert').filter({
    hasText: 'Invalid credentials'
  }).waitFor();

  pass('Incorrect password rejected');

  await page.getByLabel('Password').fill(password);

  await page.getByRole('button', {
    name: 'Sign In'
  }).click();

  await dashboard();

  await page.getByText(email, {
    exact: true
  }).waitFor();

  pass('Administrator login and dashboard');

  const cookies = await context.cookies(base);
  const session = cookies.find(c => c.name === 'session');

  assert.ok(session);
  assert.equal(session.httpOnly, true);
  assert.equal(session.sameSite, 'Strict');

  pass('Protected browser session cookie');

  const storage = await page.evaluate(() => ({
    local: localStorage.length,
    session: sessionStorage.length,
    visibleCookies: document.cookie
  }));

  assert.equal(storage.local, 0);
  assert.equal(storage.session, 0);
  assert.ok(!storage.visibleCookies.includes('session='));

  pass('No browser-accessible authentication token');

  await page.reload();
  await dashboard();

  pass('Session survives page refresh');

  async function checkLayout(width, height) {
    await page.setViewportSize({ width, height });

    await page.evaluate(() => new Promise(resolve => {
      requestAnimationFrame(() => {
        requestAnimationFrame(resolve);
      });
    }));

    const dimensions = await page.evaluate(() => ({
      content: document.documentElement.scrollWidth,
      viewport: window.innerWidth
    }));

    assert.ok(
      dimensions.content <= dimensions.viewport + 1,
      `Horizontal overflow at ${width}px`
    );
  }

  await checkLayout(1366, 768);

  pass('Desktop layout without horizontal overflow');

  await checkLayout(390, 844);

  pass('Mobile layout without horizontal overflow');

  await checkLayout(320, 640);

  pass('Small mobile layout without horizontal overflow');

  await page.getByRole('button', {
    name: 'Dark mode',
    exact: true
  }).click();

  assert.equal(
    await page.locator('html').evaluate(
      element => element.classList.contains('dark')
    ),
    true
  );

  pass('Dark mode');

  await page.getByRole('button', {
    name: 'Light mode',
    exact: true
  }).click();

  assert.equal(
    await page.locator('html').evaluate(
      element => element.classList.contains('dark')
    ),
    false
  );

  pass('Light mode');

  const guest = await browser.newContext();

  try {
    const guestPage = await guest.newPage();
    await guestPage.goto(base);
    await guestPage.waitForURL('**/login');

    await guestPage.getByRole('heading', {
      name: 'Login',
      exact: true
    }).waitFor();

    pass('Protected dashboard in unauthenticated browser');
  } finally {
    await guest.close();
  }

  await page.getByRole('button', {
    name: 'Logout',
    exact: true
  }).click();

  await loginForm();

  const me = await page.request.get(
    base + '/api/auth/me'
  );

  assert.equal(me.status(), 401);

  pass('Logout invalidates server session');

  await page.goto(base);
  await page.waitForURL('**/login');
  await loginForm();

  pass('Protected routing after logout');

  assert.deepEqual(pageErrors, []);

  pass('No uncaught browser JavaScript errors');

  assert.equal(passed, 16);

  console.log(`BROWSER E2E: ${passed}/16 PASS`);

  await context.close();

} finally {
  if (browser) await browser.close();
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
