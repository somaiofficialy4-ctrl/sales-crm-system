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

  await page.getByRole('link', { name: 'Business Profile' }).click();
  await page.getByRole('heading', { name: 'Create business profile' }).waitFor();
  await page.getByRole('button', { name: 'Create profile' }).click();
  await page.getByRole('alert').filter({ hasText: 'Enter a business name.' }).waitFor();
  pass('Business profile required-field validation');

  await page.getByLabel('Business name').fill('Synthetic Browser Business');
  await page.getByLabel('Email', { exact: false }).last().fill('office@example.test');
  await page.getByLabel('Phone').fill('+1 555 0101');
  await page.getByLabel('Address').fill('1 Synthetic Road');
  await page.getByLabel('Currency').fill('usd');
  await page.getByRole('button', { name: 'Create profile' }).click();
  await page.getByRole('status').filter({ hasText: 'Business profile saved successfully.' }).waitFor();
  await page.getByRole('heading', { name: 'Synthetic Browser Business' }).waitFor();
  await page.getByText('USD', { exact: true }).waitFor();
  pass('Administrator creates profile with CSRF-protected API');

  await page.getByRole('button', { name: 'Edit profile' }).click();
  await page.getByLabel('Business name').fill('Synthetic Browser Business Updated');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await page.getByRole('heading', { name: 'Synthetic Browser Business Updated' }).waitFor();
  pass('Administrator edits business profile');

  await page.reload();
  await page.getByRole('heading', { name: 'Business Profile', exact: true }).waitFor();
  await page.getByRole('heading', { name: 'Synthetic Browser Business Updated' }).waitFor();

  pass('Session and business profile survive page refresh');

  await page.getByRole('link', { name: 'Customers', exact: true }).click();
  await page.getByRole('heading', { name: 'Customers', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Add customer' }).first().click();
  await page.locator('#customer-type').selectOption('company');
  await page.locator('#customer-name').fill('Synthetic Customer One');
  await page.getByLabel('Email', { exact: true }).fill('customer-one@example.test');
  await page.getByLabel('Phone').fill('+1 555 0110');
  await page.getByLabel('Address').fill('10 Synthetic Avenue');
  await page.getByRole('button', { name: 'Create customer' }).click();
  await page.getByRole('status').filter({ hasText: 'Customer created successfully.' }).waitFor();
  await page.getByRole('cell', { name: 'customer-one@example.test' }).waitFor();
  await page.getByRole('cell', { name: 'company', exact: true }).waitFor();
  pass('Create company customer through authenticated CSRF-protected API');

  const firstRow = page.getByRole('row').filter({ hasText: 'Synthetic Customer One' });
  await firstRow.getByRole('button', { name: 'Edit' }).click();
  await page.locator('#customer-name').fill('Synthetic Customer Updated');
  await page.locator('#customer-type').selectOption('individual');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await page.getByRole('row').filter({ hasText: 'Synthetic Customer Updated' }).waitFor();
  await page.getByRole('cell', { name: 'individual', exact: true }).waitFor();
  pass('Edit customer details and customer type');

  await page.getByRole('button', { name: 'Add customer' }).first().click();
  await page.locator('#customer-name').fill('Another Synthetic Person');
  await page.getByRole('button', { name: 'Create customer' }).click();
  await page.getByRole('status').filter({ hasText: 'Customer created successfully.' }).waitFor();
  await page.getByLabel('Search customers').fill('Another Synthetic');
  await page.getByRole('row').filter({ hasText: 'Another Synthetic Person' }).waitFor();
  await page.getByRole('row').filter({ hasText: 'Synthetic Customer Updated' }).waitFor({ state: 'detached' });
  pass('Search customer directory');

  await page.getByLabel('Search customers').fill('Synthetic Customer Updated');
  const archiveRow = page.getByRole('row').filter({ hasText: 'Synthetic Customer Updated' });
  let archivePrompt = '';
  page.once('dialog', async dialog => {
    archivePrompt = dialog.message();
    await dialog.accept();
  });
  await archiveRow.getByRole('button', { name: 'Archive' }).click();
  assert.match(archivePrompt, /Archive Synthetic Customer Updated/);
  await page.getByRole('status').filter({ hasText: 'Customer archived.' }).waitFor();
  await page.getByRole('button', { name: 'archived', exact: true }).click();
  await page.getByRole('row').filter({ hasText: 'Synthetic Customer Updated' }).waitFor();
  const archivedRow = page.getByRole('row').filter({ hasText: 'Synthetic Customer Updated' });
  assert.equal(await archivedRow.getByRole('button', { name: 'Edit' }).count(), 0);
  assert.equal(await archivedRow.getByRole('button', { name: 'Archive' }).count(), 0);
  await archivedRow.getByRole('button', { name: 'View' }).click();
  await page.getByText('Archived · read only').waitFor();
  pass('Confirm archive and verify archived customer is read-only');

  await page.getByRole('link', { name: 'Contacts', exact: true }).click();
  await page.getByRole('heading', { name: 'Contacts', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Add contact', exact: true }).first().click();
  await page.locator('#contact-customer').selectOption({ label: 'Another Synthetic Person' });
  await page.locator('#contact-name').fill('Synthetic Contact One');
  await page.locator('#contact-email').fill('contact-one@example.test');
  await page.locator('#contact-phone').fill('+1 555 0120');
  await page.locator('#contact-position').fill('Synthetic Buyer');
  await page.getByRole('button', { name: 'Create contact', exact: true }).click();
  await page.getByRole('status').filter({ hasText: 'Contact created successfully.' }).waitFor();
  const contactRow = page.getByRole('row').filter({ hasText: 'Synthetic Contact One' });
  await contactRow.waitFor();
  await contactRow.getByRole('cell', { name: 'Another Synthetic Person', exact: true }).waitFor();
  pass('Create contact associated with customer through authenticated CSRF-protected API');

  await contactRow.getByRole('button', { name: 'Edit', exact: true }).click();
  await page.locator('#contact-name').fill('Synthetic Contact Updated');
  await page.locator('#contact-position').fill('Synthetic Director');
  await page.getByRole('button', { name: 'Save changes', exact: true }).click();
  const updatedContactRow = page.getByRole('row').filter({ hasText: 'Synthetic Contact Updated' });
  await updatedContactRow.waitFor();
  await updatedContactRow.getByRole('cell', { name: 'Synthetic Director' }).waitFor();
  pass('Edit contact details');

  await page.locator('#contact-customer-filter').selectOption({ label: 'Synthetic Customer Updated (archived)' });
  await page.getByText('No contacts yet').waitFor();
  await page.locator('#contact-customer-filter').selectOption({ label: 'All customers' });
  await updatedContactRow.waitFor();
  await page.locator('#contact-customer-filter').selectOption({ label: 'Another Synthetic Person' });
  await updatedContactRow.waitFor();
  await page.locator('#contact-customer-filter').selectOption({ label: 'All customers' });
  pass('Filter contact directory by customer');

  let contactArchivePrompt = '';
  page.once('dialog', async dialog => {
    contactArchivePrompt = dialog.message();
    await dialog.accept();
  });
  await updatedContactRow.getByRole('button', { name: 'Archive', exact: true }).click();
  assert.match(contactArchivePrompt, /Archive Synthetic Contact Updated/);
  await page.getByRole('status').filter({ hasText: 'Contact archived successfully.' }).waitFor();
  await page.getByRole('button', { name: 'archived', exact: true }).click();
  const archivedContactRow = page.getByRole('row').filter({ hasText: 'Synthetic Contact Updated' });
  await archivedContactRow.waitFor();
  assert.equal(await archivedContactRow.getByRole('button', { name: 'Edit', exact: true }).count(), 0);
  assert.equal(await archivedContactRow.getByRole('button', { name: 'Archive', exact: true }).count(), 0);
  await archivedContactRow.getByRole('button', { name: 'View', exact: true }).click();
  await page.getByText('Read only · Archived contact').waitFor();
  pass('Confirm contact archive and verify archived contact is read-only');

  await page.getByRole('button', { name: 'active', exact: true }).click();
  await page.getByRole('button', { name: 'Add contact', exact: true }).first().click();
  await page.locator('#contact-customer').selectOption({ label: 'Another Synthetic Person' });
  await page.locator('#contact-name').fill('Synthetic Parent Protected Contact');
  await page.getByRole('button', { name: 'Create contact', exact: true }).click();
  await page.getByRole('status').filter({ hasText: 'Contact created successfully.' }).waitFor();
  await page.getByRole('row').filter({ hasText: 'Synthetic Parent Protected Contact' }).waitFor();
  await page.getByRole('link', { name: 'Customers', exact: true }).click();
  await page.getByLabel('Search customers').fill('Another Synthetic Person');
  const parentRow = page.getByRole('row').filter({ hasText: 'Another Synthetic Person' });
  page.once('dialog', dialog => dialog.accept());
  await parentRow.getByRole('button', { name: 'Archive', exact: true }).click();
  await page.getByRole('status').filter({ hasText: 'Customer archived.' }).waitFor();
  await page.getByRole('link', { name: 'Contacts', exact: true }).click();
  const parentProtectedRow = page.getByRole('row').filter({ hasText: 'Synthetic Parent Protected Contact' });
  await parentProtectedRow.getByText('Archived · read only').waitFor();
  assert.equal(await parentProtectedRow.getByRole('button', { name: 'Edit', exact: true }).count(), 0);
  assert.equal(await parentProtectedRow.getByRole('button', { name: 'Archive', exact: true }).count(), 0);
  await page.getByRole('button', { name: 'Add contact', exact: true }).first().click();
  const customerOptions = await page.locator('#contact-customer option').allTextContents();
  assert.equal(customerOptions.some(option => option.includes('Synthetic Customer Updated')), false);
  assert.equal(customerOptions.some(option => option.includes('Another Synthetic Person')), false);
  pass('Archived parent customer protects associated contacts and blocks new association');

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

  assert.equal(passed, 28);

  console.log(`BROWSER E2E: ${passed}/28 PASS`);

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
