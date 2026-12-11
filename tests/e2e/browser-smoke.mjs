/* global fetch, AbortSignal, setTimeout, process, performance, console, localStorage, sessionStorage, document, requestAnimationFrame, window */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createServer } from 'node:net';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';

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
  // Refuse to drive an existing development server with synthetic credentials.
  for (const port of [3000, 5173]) {
    const probe = createServer().listen(port, '127.0.0.1');
    await once(probe, 'listening');
    const closed = once(probe, 'close');
    probe.close();
    await closed;
  }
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
    chromiumSandbox: true,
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


  // Batch 03B: Leads browser regression.

  await page.getByRole('link', {
    name: 'Leads', exact: true
  }).click();

  await page.getByRole('heading', {
    name: 'Leads', exact: true
  }).waitFor();

  await page.getByText('No leads yet', {
    exact: true
  }).waitFor();

  pass('Leads navigation and empty state');

  await page.getByRole('button', {
    name: 'Add lead', exact: true
  }).click();

  await page.getByRole('button', {
    name: 'Create lead', exact: true
  }).click();

  await page.getByRole('alert').filter({
    hasText: 'Enter a lead title'
  }).waitFor();

  pass('Lead required-title validation');

  await page.locator('#lead-title').fill('Synthetic Browser Lead');

  await page.locator('#lead-assignee').selectOption({
    label: email + ' (admin)'
  });

  await page.getByRole('button', {
    name: 'Create lead', exact: true
  }).click();

  await page.getByRole('status').filter({
    hasText: 'Lead created successfully.'
  }).waitFor();

  const leadRow = page.getByRole('row').filter({
    hasText: 'Synthetic Browser Lead'
  });

  await leadRow.waitFor();
  await leadRow.getByRole('cell', {
    name: email, exact: true
  }).waitFor();

  pass('Create lead with assigned user');

  await leadRow.getByRole('button', {
    name: 'Edit', exact: true
  }).click();

  await page.locator('#lead-title').fill('Synthetic Updated Lead');
  await page.locator('#lead-form-status').selectOption('qualified');

  await page.getByRole('button', {
    name: 'Save changes', exact: true
  }).click();

  await page.getByRole('status').filter({
    hasText: 'Lead updated successfully.'
  }).waitFor();

  const updatedLeadRow = page.getByRole('row').filter({
    hasText: 'Synthetic Updated Lead'
  });

  await updatedLeadRow.waitFor();

  await updatedLeadRow.getByRole('cell', {
    name: 'qualified', exact: true
  }).waitFor();

  pass('Edit lead title and status');

  await page.locator('#lead-search').fill('NoMatchingLeadXYZ');

  await page.getByText('No leads match your search', {
    exact: true
  }).waitFor();

  await page.locator('#lead-search').fill('Synthetic Updated');
  await updatedLeadRow.waitFor();

  pass('Lead server-side search');

  await page.locator('#lead-search').fill('');
  await page.locator('#lead-status').selectOption('lost');

  await page.getByText('No lost leads', {
    exact: true
  }).waitFor();

  await page.locator('#lead-status').selectOption('qualified');
  await updatedLeadRow.waitFor();

  pass('Lead status filter');

  await page.locator('#lead-assignee-filter').selectOption({
    label: email
  });

  await updatedLeadRow.waitFor();

  assert.equal(
    await page.locator('#lead-assignee-filter').inputValue() === 'all',
    false
  );

  pass('Lead assigned-user filter selection');

  await page.getByRole('button', {
    name: 'Clear filters', exact: true
  }).click();

  await updatedLeadRow.waitFor();

  assert.equal(await page.locator('#lead-search').inputValue(), '');
  assert.equal(await page.locator('#lead-status').inputValue(), 'all');
  assert.equal(await page.locator('#lead-customer-filter').inputValue(), 'all');
  assert.equal(await page.locator('#lead-assignee-filter').inputValue(), 'all');

  pass('Clear lead filters');

  const leadArchiveButton = updatedLeadRow.getByRole('button', {
    name: 'Archive', exact: true
  });

  await leadArchiveButton.click();

  const leadDialog = page.getByRole('alertdialog');
  await leadDialog.waitFor();

  const leadCancel = leadDialog.getByRole('button', {
    name: 'Cancel', exact: true
  });

  const leadConfirm = leadDialog.getByRole('button', {
    name: 'Archive lead', exact: true
  });

  assert.equal(
    await leadCancel.evaluate(el => el === document.activeElement),
    true
  );

  await page.keyboard.press('Shift+Tab');

  assert.equal(
    await leadConfirm.evaluate(el => el === document.activeElement),
    true
  );

  await page.keyboard.press('Tab');

  assert.equal(
    await leadCancel.evaluate(el => el === document.activeElement),
    true
  );

  await page.keyboard.press('Escape');
  await leadDialog.waitFor({ state: 'detached' });

  assert.equal(
    await leadArchiveButton.evaluate(el => el === document.activeElement),
    true
  );

  pass('Lead archive dialog keyboard focus and cancellation');

  await leadArchiveButton.click();
  await leadConfirm.click();

  await page.getByRole('status').filter({
    hasText: 'was archived.'
  }).waitFor();

  await page.getByRole('button', {
    name: 'archived', exact: true
  }).click();

  await updatedLeadRow.waitFor();

  assert.equal(
    await updatedLeadRow.getByRole('button', {
      name: 'Edit', exact: true
    }).count(), 0
  );

  assert.equal(
    await updatedLeadRow.getByRole('button', {
      name: 'Archive', exact: true
    }).count(), 0
  );

  await updatedLeadRow.getByText('Archived · read only').waitFor();

  pass('Lead archive and read-only protection');


  // Verify role permissions using only the temporary test database.
  const roleDb = new DatabaseSync(
    join(directory, 'data', 'studio.sqlite')
  );

  try {
    roleDb.exec('PRAGMA busy_timeout = 5000');

    const admin = roleDb.prepare(
      'SELECT password_hash, salt FROM users WHERE email = ?'
    ).get(email);

    assert.ok(admin);

    for (const role of ['sales', 'manager']) {
      roleDb.prepare(`
        INSERT INTO users
          (id, email, password_hash, salt, role, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(
        randomUUID(),
        `browser-${role}@example.test`,
        admin.password_hash,
        admin.salt,
        role,
        new Date().toISOString()
      );
    }
  } finally {
    roleDb.close();
  }

  await page.getByRole('button', {
    name: 'active', exact: true
  }).click();

  await page.getByRole('button', {
    name: 'Add lead', exact: true
  }).click();

  await page.locator('#lead-title').fill('Synthetic Role Test Lead');

  await page.getByRole('button', {
    name: 'Create lead', exact: true
  }).click();

  await page.getByRole('status').filter({
    hasText: 'Lead created successfully.'
  }).waitFor();

  await page.getByRole('row').filter({
    hasText: 'Synthetic Role Test Lead'
  }).waitFor();

  for (const role of ['sales', 'manager']) {
    const roleContext = await browser.newContext({
      viewport: { width: 1366, height: 768 }
    });

    try {
      const rolePage = await roleContext.newPage();
      rolePage.setDefaultTimeout(15000);

      rolePage.on('pageerror', error => {
        pageErrors.push(error.message);
      });

      await rolePage.goto(base);
      await rolePage.waitForURL('**/login');

      await rolePage.getByLabel('Email').fill(
        `browser-${role}@example.test`
      );

      await rolePage.getByLabel('Password').fill(password);

      await rolePage.getByRole('button', {
        name: 'Sign In'
      }).click();

      await rolePage.getByRole('link', {
        name: 'Leads', exact: true
      }).click();

      const roleRow = rolePage.getByRole('row').filter({
        hasText: 'Synthetic Role Test Lead'
      });

      await roleRow.waitFor();

      assert.equal(
        await roleRow.getByRole('button', {
          name: 'Edit', exact: true
        }).count(), 1
      );

      const archive = roleRow.getByRole('button', {
        name: 'Archive', exact: true
      });

      if (role === 'sales') {
        assert.equal(await archive.count(), 0);

        await roleRow.getByRole('button', {
          name: 'Edit', exact: true
        }).click();

        await rolePage.locator('#lead-form-status')
          .selectOption('contacted');

        await rolePage.getByRole('button', {
          name: 'Save changes', exact: true
        }).click();

        await roleRow.getByRole('cell', {
          name: 'contacted', exact: true
        }).waitFor();

        pass('Sales can edit leads but cannot archive');
      } else {
        await archive.click();

        await rolePage.getByRole('alertdialog')
          .getByRole('button', {
            name: 'Archive lead', exact: true
          }).click();

        await rolePage.getByRole('status').filter({
          hasText: 'was archived.'
        }).waitFor();

        await rolePage.getByRole('button', {
          name: 'archived', exact: true
        }).click();

        await roleRow.waitFor();

        assert.equal(
          await roleRow.getByRole('button', {
            name: 'Edit', exact: true
          }).count(), 0
        );

        pass('Manager can archive leads with read-only protection');
      }
    } finally {
      await roleContext.close();
    }
  }

  await page.reload();

  await page.getByRole('heading', {
    name: 'Leads', exact: true
  }).waitFor();


  // Batch 03B: Customer associations and pagination.

  await page.getByRole('link', {
    name: 'Customers', exact: true
  }).click();

  await page.getByRole('button', {
    name: 'Add customer'
  }).first().click();

  await page.locator('#customer-name')
    .fill('Synthetic Lead Customer');

  await page.getByRole('button', {
    name: 'Create customer', exact: true
  }).click();

  await page.getByRole('status').filter({
    hasText: 'Customer created successfully.'
  }).waitFor();

  await page.getByRole('link', {
    name: 'Leads', exact: true
  }).click();

  await page.getByRole('button', {
    name: 'Add lead', exact: true
  }).click();

  await page.locator('#lead-title')
    .fill('Synthetic Associated Lead');

  await page.locator('#lead-customer').selectOption({
    label: 'Synthetic Lead Customer'
  });

  const leadCustomerId = await page.locator('#lead-customer')
    .inputValue();

  assert.ok(leadCustomerId);

  await page.getByRole('button', {
    name: 'Create lead', exact: true
  }).click();

  await page.getByRole('status').filter({
    hasText: 'Lead created successfully.'
  }).waitFor();

  const associatedLead = page.getByRole('row').filter({
    hasText: 'Synthetic Associated Lead'
  });

  await associatedLead.getByRole('cell', {
    name: 'Synthetic Lead Customer', exact: true
  }).waitFor();

  pass('Create lead with active customer association');

  await page.getByRole('button', {
    name: 'Add lead', exact: true
  }).click();

  await page.locator('#lead-title')
    .fill('Synthetic Unassociated Lead');

  await page.getByRole('button', {
    name: 'Create lead', exact: true
  }).click();

  await page.getByRole('status').filter({
    hasText: 'Lead created successfully.'
  }).waitFor();

  const unassociatedLead = page.getByRole('row').filter({
    hasText: 'Synthetic Unassociated Lead'
  });

  await unassociatedLead.waitFor();

  await page.locator('#lead-customer-filter')
    .selectOption(leadCustomerId);

  await associatedLead.waitFor();
  await unassociatedLead.waitFor({ state: 'detached' });

  await page.getByRole('button', {
    name: 'Clear filters', exact: true
  }).click();

  await unassociatedLead.waitFor();

  pass('Customer filter excludes unrelated leads');

  const authResponse = await page.request.get(
    base + '/api/auth/me'
  );

  assert.equal(authResponse.status(), 200);

  const { csrfToken } = await authResponse.json();

  for (let i = 1; i <= 21; i++) {
    const response = await page.request.post(
      base + '/api/leads',
      {
        headers: {
          Origin: base,
          'X-CSRF-Token': csrfToken
        },
        data: {
          title: 'Pagination Synthetic Lead ' +
            String(i).padStart(2, '0')
        }
      }
    );

    assert.equal(response.status(), 201);
  }

  await page.reload();

  await page.locator('#lead-search')
    .fill('Pagination Synthetic Lead');

  await page.getByText(
    'Page 1 of 2 · 21 matching leads',
    { exact: true }
  ).waitFor();

  const paginationRows = page.getByRole('row').filter({
    hasText: 'Pagination Synthetic Lead'
  });

  assert.equal(await paginationRows.count(), 20);

  const nextLeadPage = page.getByRole('button', {
    name: 'Next', exact: true
  });

  const previousLeadPage = page.getByRole('button', {
    name: 'Previous', exact: true
  });

  assert.equal(await previousLeadPage.isDisabled(), true);

  await nextLeadPage.click();

  await page.getByText(
    'Page 2 of 2 · 21 matching leads',
    { exact: true }
  ).waitFor();

  assert.equal(await paginationRows.count(), 1);
  assert.equal(await nextLeadPage.isDisabled(), true);

  await previousLeadPage.click();

  await page.getByText(
    'Page 1 of 2 · 21 matching leads',
    { exact: true }
  ).waitFor();

  assert.equal(await paginationRows.count(), 20);

  pass('Lead pagination and page boundaries');

  await nextLeadPage.click();

  await page.getByText(
    'Page 2 of 2 · 21 matching leads',
    { exact: true }
  ).waitFor();

  await page.locator('#lead-search')
    .fill('Pagination Synthetic Lead 01');

  await page.getByText(
    'Page 1 of 1 · 1 matching lead',
    { exact: true }
  ).waitFor();

  assert.equal(await paginationRows.count(), 1);
  assert.equal(await previousLeadPage.isDisabled(), true);
  assert.equal(await nextLeadPage.isDisabled(), true);

  pass('Lead search resets pagination');

  await page.getByRole('button', {
    name: 'Clear filters', exact: true
  }).click();

  // Batch 03C.3E: Deals browser regression.

  await page.getByRole('link', {
    name: 'Deals', exact: true
  }).click();

  await page.getByRole('heading', {
    name: 'Deals', exact: true
  }).waitFor();

  await page.getByText('No deals yet', { exact: true }).waitFor();
  pass('Deals route loads');
  pass('Deals empty state');

  async function createDeal({ title, amount, currency = 'USD', status = 'open', customer, lead, assignedUser } = {}) {
    await page.getByRole('button', { name: 'Add deal', exact: true }).click();
    await page.locator('#deal-title').fill(title);
    await page.locator('#deal-amount').fill(amount);
    await page.locator('#deal-currency').selectOption(currency);
    await page.locator('#deal-form-status').selectOption(status);
    if (customer) await page.locator('#deal-customer').selectOption({ label: customer });
    if (lead) await page.locator('#deal-lead').selectOption({ label: lead });
    if (assignedUser) await page.locator('#deal-assignee').selectOption({ label: assignedUser });
    await page.getByRole('button', { name: 'Create deal', exact: true }).click();
    await page.getByRole('status').filter({ hasText: 'Deal created successfully.' }).waitFor();
  }

  await createDeal({ title: 'Synthetic Browser Deal', amount: '125.50' });
  pass('Deal create form submits');

  const dealRow = page.getByRole('row').filter({ hasText: 'Synthetic Browser Deal' });
  await dealRow.getByRole('cell', { name: '$125.50', exact: true }).waitFor();
  pass('Deal amount formatted correctly');

  await dealRow.getByRole('button', { name: 'Edit', exact: true }).click();
  await page.locator('#deal-title').fill('Synthetic Updated Deal');
  await page.locator('#deal-amount').fill('200');
  await page.locator('#deal-form-status').selectOption('won');
  await page.getByRole('button', { name: 'Save changes', exact: true }).click();
  await page.getByRole('status').filter({ hasText: 'Deal updated successfully.' }).waitFor();
  pass('Deal edit form submits');

  const updatedDealRow = page.getByRole('row').filter({ hasText: 'Synthetic Updated Deal' });
  await updatedDealRow.waitFor();
  await page.getByText(/200\.00/).waitFor();
  await updatedDealRow.getByRole('cell', { name: 'won', exact: true }).waitFor();
  pass('Deal edit reflected in table');

  await updatedDealRow.getByRole('button', { name: 'Archive', exact: true }).click();
  const dealArchiveDialog = page.getByRole('alertdialog');
  await dealArchiveDialog.getByRole('heading', { name: 'Archive deal?', exact: true }).waitFor();
  await dealArchiveDialog.getByRole('button', { name: 'Archive deal', exact: true }).click();
  await page.getByRole('status').filter({ hasText: 'Deal archived.' }).waitFor();
  pass('Deal archive action');

  await updatedDealRow.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'archived', exact: true }).click();
  await updatedDealRow.waitFor();
  await page.getByRole('button', { name: 'active', exact: true }).click();
  await updatedDealRow.waitFor({ state: 'detached' });
  await page.getByText('No deals yet', { exact: true }).waitFor();
  pass('Deal archive moves to archived view');

  await createDeal({
    title: 'Synthetic Customer Deal', amount: '75',
    customer: 'Synthetic Lead Customer',
    lead: 'Synthetic Associated Lead',
    assignedUser: email + ' (admin)'
  });
  const customerDealRow = page.getByRole('row').filter({ hasText: 'Synthetic Customer Deal' });
  await customerDealRow.waitFor();

  await createDeal({ title: 'Synthetic Unrelated Deal', amount: '25' });
  const unrelatedDealRow = page.getByRole('row').filter({ hasText: 'Synthetic Unrelated Deal' });
  await unrelatedDealRow.waitFor();

  await page.locator('#deal-customer-filter').selectOption({ label: 'Synthetic Lead Customer' });
  await customerDealRow.waitFor();
  await unrelatedDealRow.waitFor({ state: 'detached' });
  pass('Deal customer filter');

  await page.locator('#deal-customer-filter').selectOption({ label: 'All customers' });
  await page.locator('#deal-lead-filter').selectOption({ label: 'Synthetic Associated Lead' });
  await customerDealRow.waitFor();
  await unrelatedDealRow.waitFor({ state: 'detached' });
  pass('Deal lead filter');

  await page.locator('#deal-lead-filter').selectOption({ label: 'All leads' });
  await page.locator('#deal-assignee-filter').selectOption({ label: email });
  await customerDealRow.waitFor();
  await unrelatedDealRow.waitFor({ state: 'detached' });
  pass('Deal assigned user filter');

  await page.getByRole('button', { name: 'Clear filters', exact: true }).click();
  await customerDealRow.waitFor();
  await unrelatedDealRow.waitFor();
  assert.equal(await page.locator('#deal-customer-filter').inputValue(), 'all');
  assert.equal(await page.locator('#deal-lead-filter').inputValue(), 'all');
  assert.equal(await page.locator('#deal-assignee-filter').inputValue(), 'all');
  pass('Deal clear filters');

  await createDeal({ title: 'Synthetic UGX Deal', amount: '12550', currency: 'UGX' });
  const ugxDealRow = page.getByRole('row').filter({ hasText: 'Synthetic UGX Deal' });
  await ugxDealRow.getByRole('cell', { name: 'UGX 12,550', exact: true }).waitFor();
  pass('UGX zero-decimal formatting');

  await createDeal({ title: 'Synthetic KWD Deal', amount: '12.550', currency: 'KWD' });
  const kwdDealRow = page.getByRole('row').filter({ hasText: 'Synthetic KWD Deal' });
  await kwdDealRow.getByRole('cell', { name: 'KWD 12.550', exact: true }).waitFor();
  pass('KWD three-decimal formatting');

  // TODO(Module 1): sales role archive gating requires user management API.
  // Skipped until Batch 04 (user management).
  // Sales-role archive gating (resolved without a user-management API).
  {
    const salesContext = await browser.newContext({
      viewport: { width: 1366, height: 768 }
    });
    try {
      const salesPage = await salesContext.newPage();
      salesPage.setDefaultTimeout(15000);
      await salesPage.goto(base);
      await salesPage.waitForURL('**/login');
      await salesPage.getByLabel('Email').fill('browser-sales@example.test');
      await salesPage.getByLabel('Password').fill(password);
      await salesPage.getByRole('button', { name: 'Sign In' }).click();
      await salesPage.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor();
      await salesPage.getByRole('link', { name: 'Deals', exact: true }).click();
      await salesPage.getByRole('heading', { name: 'Deals', exact: true }).waitFor();
      const activeDealRow = salesPage.getByRole('row').filter({ hasText: 'Synthetic Customer Deal' });
      await activeDealRow.waitFor();
      assert.equal(await activeDealRow.getByRole('button', { name: 'Edit', exact: true }).count(), 1,
        'Sales role must still see Edit on active deals');
      assert.equal(await activeDealRow.getByRole('button', { name: 'Archive', exact: true }).count(), 0,
        'Sales role must not see Archive on deals');
      const dealId = await salesPage.evaluate(async () => {
        const res = await fetch('/api/deals?search=Synthetic%20Customer%20Deal&archived=0&limit=5', { credentials: 'same-origin' });
        if (!res.ok) return null;
        const data = await res.json();
        const row = (data.deals || []).find(d => d.title === 'Synthetic Customer Deal');
        return row ? row.id : null;
      });
      assert.ok(dealId, 'expected to locate Synthetic Customer Deal via API');
      const csrf = await salesPage.evaluate(async () => {
        const res = await fetch('/api/auth/me', { credentials: 'same-origin' });
        if (!res.ok) return null;
        const body = await res.json();
        return body ? body.csrfToken : null;
      });
      assert.ok(csrf, 'expected CSRF token for sales user');
      const apiStatus = await salesPage.evaluate(async ({ id, token }) => {
        const res = await fetch(`/api/deals/${id}/archive`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
          body: '{}'
        });
        return res.status;
      }, { id: dealId, token: csrf });
      assert.equal(apiStatus, 403, 'Sales archive API must return 403');
    } finally {
      await salesContext.close();
    }
    pass('Sales role cannot archive deals');
  }


  await customerDealRow.getByRole('button', { name: 'Archive', exact: true }).click();
  const escapeDialog = page.getByRole('alertdialog');
  await escapeDialog.waitFor();
  await page.keyboard.press('Escape');
  await escapeDialog.waitFor({ state: 'detached' });
  assert.equal(await customerDealRow.getByRole('button', { name: 'Archive', exact: true }).evaluate(el => el === document.activeElement), true);
  pass('Archive dialog Escape closes');

  // Batch 03D: interactive Kanban board.
  await page.getByRole('link', { name: 'Deals', exact: true }).click();
  await page.getByRole('heading', { name: 'Deals', exact: true }).waitFor();

  // Create a deal to move on the board.
  await page.getByRole('button', { name: 'Add deal', exact: true }).click();
  await page.locator('#deal-title').fill('Synthetic Kanban Deal');
  await page.locator('#deal-amount').fill('42');
  await page.locator('#deal-currency').selectOption('USD');
  await page.locator('#deal-form-status').selectOption('open');
  await page.getByRole('button', { name: 'Create deal', exact: true }).click();
  await page.getByRole('status').filter({ hasText: 'Deal created successfully.' }).waitFor();

  await page.getByRole('button', { name: 'kanban', exact: true }).click();
  await page.getByRole('region', { name: 'Kanban board' }).waitFor();
  pass('Kanban board renders');

  const kanbanCard = page.getByRole('listitem').filter({ hasText: 'Synthetic Kanban Deal' });
  await kanbanCard.waitFor();
  await kanbanCard.getByRole('button', { name: 'Move to won', exact: true }).click();
  await page.getByRole('status').filter({ hasText: 'Deal moved to won.' }).waitFor();
  pass('Kanban move updates status');

  // Persisted after reload.
  await page.reload();
  await page.getByRole('button', { name: 'kanban', exact: true }).click();
  await page.getByRole('region', { name: 'Kanban board' }).waitFor();
  const reloadedCard = page.getByRole('listitem').filter({ hasText: 'Synthetic Kanban Deal' });
  await reloadedCard.waitFor();
  await reloadedCard.getByRole('button', { name: 'Move to open', exact: true }).waitFor();
  pass('Kanban status persisted after reload');

  // List view shows the persisted status.
  await page.getByRole('button', { name: 'list', exact: true }).click();
  await page.getByRole('row').filter({ hasText: 'Synthetic Kanban Deal' }).getByText('won', { exact: true }).waitFor();
  pass('Kanban move reflected in list');

  // Kanban keeps pagination controls.
  await page.getByRole('button', { name: 'kanban', exact: true }).click();
  await page.getByRole('region', { name: 'Kanban board' }).waitFor();
  await page.getByText(/Page \d+ of \d+/).first().waitFor();
  pass('Kanban shows pagination controls');

  await page.getByRole('button', { name: 'list', exact: true }).click();

  // Batch 03E: activities browser regression.
  // Create a dedicated synthetic customer for this block so the test does
  // not depend on any customer created by earlier sections.

  await page.getByRole('link', { name: 'Customers', exact: true }).click();
  await page.getByRole('heading', { name: 'Customers', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Add customer', exact: true }).click();
  await page.locator('#customer-type').selectOption('individual');
  await page.locator('#customer-name').fill('Activities Dedicated Customer');
  await page.getByRole('button', { name: 'Create customer', exact: true }).click();
  await page.getByRole('status').filter({ hasText: 'Customer created successfully.' }).waitFor();
  await page.getByRole('row').filter({ hasText: 'Activities Dedicated Customer' }).waitFor();
  pass('Activities precondition: dedicated active customer created');

  await page.getByRole('link', { name: 'Activities', exact: true }).click();
  await page.getByRole('heading', { name: 'Activities', exact: true }).waitFor();
  pass('Activities route loads');

  await page.locator('#activity-overdue').check();
  await page.getByText('No activities yet', { exact: true }).waitFor();
  await page.locator('#activity-overdue').uncheck();
  pass('Overdue filter initially empty');

  await page.getByRole('button', { name: 'Add activity', exact: true }).click();
  await page.locator('#activity-title').fill('Synthetic Browser Task');
  await page.locator('#activity-type').selectOption('task');
  await page.locator('#activity-customer').selectOption({ label: 'Activities Dedicated Customer' });
  const pastLocal = new Date(Date.now() - 3600 * 1000);
  const pad = n => String(n).padStart(2, '0');
  const pastLocalStr = `${pastLocal.getFullYear()}-${pad(pastLocal.getMonth() + 1)}-${pad(pastLocal.getDate())}T${pad(pastLocal.getHours())}:${pad(pastLocal.getMinutes())}`;
  await page.locator('#activity-due').fill(pastLocalStr);
  await page.getByRole('button', { name: 'Create activity', exact: true }).click();
  await page.getByRole('status').filter({ hasText: 'Activity created successfully.' }).waitFor();
  pass('Activity created with past due date');

  await page.locator('#activity-overdue').check();
  await page.getByRole('row').filter({ hasText: 'Synthetic Browser Task' }).waitFor();
  await page.getByText('Overdue', { exact: true }).first().waitFor();
  pass('Overdue filter shows the overdue activity');

  await page.reload();
  await page.getByRole('heading', { name: 'Activities', exact: true }).waitFor();
  await page.locator('#activity-overdue').check();
  await page.getByRole('row').filter({ hasText: 'Synthetic Browser Task' }).waitFor();
  pass('Overdue activity persists after reload');
  await page.locator('#activity-overdue').uncheck();

  const actRow = page.getByRole('row').filter({ hasText: 'Synthetic Browser Task' });
  await actRow.getByRole('button', { name: 'Complete', exact: true }).click();
  await page.getByRole('status').filter({ hasText: 'Activity status updated.' }).waitFor();
  await actRow.getByText('completed', { exact: true }).waitFor();
  pass('Activity complete action');

  await actRow.getByRole('button', { name: 'Archive', exact: true }).click();
  const actDialog = page.getByRole('alertdialog');
  await actDialog.getByRole('heading', { name: 'Archive activity?', exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await actDialog.waitFor({ state: 'detached' });
  pass('Archive dialog closes with Escape');

  await actRow.getByRole('button', { name: 'Archive', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Archive activity', exact: true }).click();
  await page.getByRole('status').filter({ hasText: 'Activity archived.' }).waitFor();
  await actRow.waitFor({ state: 'detached' });
  pass('Archive confirmed');

  await page.getByRole('button', { name: 'archived', exact: true }).click();
  await page.getByRole('row').filter({ hasText: 'Synthetic Browser Task' }).waitFor();
  await page.getByRole('button', { name: 'active', exact: true }).click();
  pass('Archived view contains archived activity');

  // Batch 03F: real CRM dashboard.

  // Precondition: create one dedicated active activity via the existing
  // authenticated CSRF-protected API and an existing active customer. The
  // earlier browser flow archives its own activity, so the dashboard would
  // otherwise show 0 total activities.

  const browserCustomerId = await page.evaluate(async () => {
    const res = await fetch('/api/customers?archived=0&limit=100', { credentials: 'same-origin' });
    if (!res.ok) return null;
    const data = await res.json();
    const customer = (data.customers || []).find(c => c.archived === 0);
    return customer ? customer.id : null;
  });
  assert.ok(browserCustomerId, 'expected at least one active customer for the dashboard activity precondition');

  const browserCsrfToken = await page.evaluate(async () => {
    const res = await fetch('/api/auth/me', { credentials: 'same-origin' });
    if (!res.ok) return null;
    const body = await res.json();
    return body ? body.csrfToken : null;
  });
  assert.ok(browserCsrfToken, 'expected a CSRF token from the authenticated session');

  const activityCreate = await page.evaluate(async ({ customerId, csrf }) => {
    const res = await fetch('/api/activities', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
      body: JSON.stringify({
        type: 'task',
        title: 'Dashboard KPI Precondition Activity',
        customer_id: customerId,
        status: 'planned'
      })
    });
    return { ok: res.ok, status: res.status };
  }, { customerId: browserCustomerId, csrf: browserCsrfToken });
  assert.ok(activityCreate.ok, `expected activity creation to succeed, got HTTP ${activityCreate.status}`);

  const activeActivityCount = await page.evaluate(async () => {
    const res = await fetch('/api/activities?archived=0&limit=1', { credentials: 'same-origin' });
    if (!res.ok) return -1;
    const data = await res.json();
    return Number(data.total ?? 0);
  });
  assert.ok(activeActivityCount >= 1, `expected at least one active activity, got ${activeActivityCount}`);

  await page.getByRole('link', { name: 'Dashboard', exact: true }).click();
  await page.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor();
  pass('Dashboard route loads');

  await page.locator('[data-kpi="active-customers"] [data-value]').first().waitFor();

  const readKpis = async () => ({
    customers: await page.locator('[data-kpi="active-customers"] [data-value]').first().getAttribute('data-value'),
    leads: await page.locator('[data-kpi="total-leads"] [data-value]').first().getAttribute('data-value'),
    deals: await page.locator('[data-kpi="total-deals"] [data-value]').first().getAttribute('data-value'),
    activities: await page.locator('[data-kpi="overdue-activities"] [data-total-activities]').getAttribute('data-total-activities')
  });

  const before = await readKpis();
  assert.match(before.customers, /^\d+$/);
  assert.match(before.leads, /^\d+$/);
  assert.match(before.deals, /^\d+$/);
  assert.match(before.activities, /^\d+$/);
  assert.ok(Number(before.customers) >= 1, 'expected at least one active customer');
  assert.ok(Number(before.deals) >= 1, 'expected at least one deal');
  assert.ok(Number(before.activities) >= 1, 'expected at least one active activity');
  pass('Dashboard KPI values match synthetic data');

  await page.getByText('Open pipeline by currency', { exact: true }).waitFor();
  const pipelineBuckets = await page.locator('[data-currency]').count();
  assert.ok(pipelineBuckets >= 1, 'expected at least one currency bucket');
  pass('Dashboard pipeline shows per-currency buckets');

  // Wait for the actual chart SVG, not legend swatches. Recharts renders the
  // chart with role="application" on the svg and legend swatches as plain
  // svg elements; targeting role="application" avoids Playwright strict
  // mode violations from the legend.
  const leadsChart = page.locator('[data-chart="leads-by-status"] svg[role="application"]');
  const dealsChart = page.locator('[data-chart="deals-by-status"] svg[role="application"]');
  const activitiesChart = page.locator('[data-chart="activities-by-status"] svg[role="application"]');
  await leadsChart.waitFor();
  await dealsChart.waitFor();
  await activitiesChart.waitFor();
  pass('Dashboard charts render SVG');

  await page.getByText('Upcoming follow-ups', { exact: true }).waitFor();
  await page.getByText('Recent activity', { exact: true }).waitFor();
  pass('Dashboard list sections render');

  await page.reload();
  await page.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor();
  await page.locator('[data-kpi="active-customers"] [data-value]').first().waitFor();
  // Wait for the chart SVGs again after reload so the mobile overflow check
  // runs with the charts fully rendered, not mid-layout.
  await page.locator('[data-chart="leads-by-status"] svg[role="application"]').waitFor();
  await page.locator('[data-chart="deals-by-status"] svg[role="application"]').waitFor();
  await page.locator('[data-chart="activities-by-status"] svg[role="application"]').waitFor();
  const after = await readKpis();
  assert.deepEqual(after, before);
  pass('Dashboard values unchanged after reload');

  await page.setViewportSize({ width: 320, height: 640 });
  await page.evaluate(() => new Promise(resolve => {
    requestAnimationFrame(() => requestAnimationFrame(resolve));
  }));
  // Charts must still be present at 320px before we measure overflow.
  await page.locator('[data-chart="leads-by-status"] svg[role="application"]').waitFor();
  await page.locator('[data-chart="deals-by-status"] svg[role="application"]').waitFor();
  await page.locator('[data-chart="activities-by-status"] svg[role="application"]').waitFor();
  const mobileDims = await page.evaluate(() => ({
    content: document.documentElement.scrollWidth,
    viewport: window.innerWidth
  }));
  assert.ok(mobileDims.content <= mobileDims.viewport + 1, 'Dashboard causes horizontal overflow at 320px');
  await page.setViewportSize({ width: 1366, height: 768 });
  pass('Dashboard responsive without horizontal overflow');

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


  // Batch 04B inventory browser checks.

  await page.goto(base + '/product-categories');

  await page.getByRole('heading', {
    name: 'Categories', exact: true
  }).waitFor();

  pass('Categories page navigation');

  await page.getByRole('button', {
    name: 'Add category', exact: true
  }).click();

  await page.getByLabel('Name', { exact: true })
    .fill('Inventory Browser Category');

  await page.getByLabel('Description', { exact: true })
    .fill('Synthetic browser category');

  await page.getByRole('button', {
    name: 'Create category', exact: true
  }).click();

  await page.getByText('Record created successfully.', {
    exact: true
  }).waitFor();

  const categoryRow = page.getByRole('row').filter({
    hasText: 'Inventory Browser Category'
  });

  await categoryRow.waitFor();

  pass('Category creation through browser');

  await categoryRow.getByRole('button', {
    name: 'Edit', exact: true
  }).click();

  try {
    await page.getByRole('heading', {
      name: 'Edit category', exact: true
    }).waitFor({ timeout: 5000 });

    await page.locator('#inventory-description')
      .fill('Updated synthetic category');
  } catch (error) {
    console.error('=== EDIT FAILURE DIAGNOSTICS ===');
    console.error('URL:', page.url());
    console.error('Page errors:', pageErrors);
    console.error('Visible page:', await page.locator('main').innerText());
    console.error('Description fields:',
      await page.locator('#inventory-description').count());
    throw error;
  }

  await page.getByRole('button', {
    name: 'Save changes', exact: true
  }).click();

  await categoryRow.getByText('Updated synthetic category', {
    exact: true
  }).waitFor();

  pass('Category editing through browser');

  await page.goto(base + '/products');

  await page.getByRole('heading', {
    name: 'Products', exact: true
  }).waitFor();

  pass('Products page navigation');

  await page.getByRole('button', {
    name: 'Add product', exact: true
  }).click();

  await page.getByLabel('Name', { exact: true })
    .fill('Inventory Browser Product');

  await page.getByLabel('SKU', { exact: true })
    .fill('BROWSER-04B-001');

  await page.getByLabel('Category', { exact: true })
    .selectOption({ label: 'Inventory Browser Category' });

  await page.getByLabel('Currency', { exact: true })
    .selectOption('USD');

  await page.getByLabel('Selling price (USD)', { exact: true })
    .fill('125.50');

  await page.getByLabel('Cost price (USD)', { exact: true })
    .fill('80.25');

  await page.getByLabel('Low-stock threshold', { exact: true })
    .fill('5');

  await page.getByRole('button', {
    name: 'Create product', exact: true
  }).click();

  await page.getByText('Record created successfully.', {
    exact: true
  }).waitFor();

  await page.getByLabel('Search products', { exact: true })
    .fill('BROWSER-04B-001');

  const productRow = page.getByRole('row').filter({
    hasText: 'BROWSER-04B-001'
  });

  await productRow.waitFor();

  pass('Product creation through browser');

  assert.match(await productRow.innerText(), /125[.,]50/);

  await productRow.getByText('Low stock', {
    exact: true
  }).waitFor();

  pass('Product price and low-stock display');

  await productRow.getByRole('button', {
    name: 'View', exact: true
  }).click();

  const details = page.getByRole('region', {
    name: 'Record details'
  });

  await details.waitFor();

  assert.match(await details.innerText(), /80[.,]25/);

  await details.getByRole('button', {
    name: 'Close details', exact: true
  }).click();

  pass('Product details and internal cost');

  await productRow.getByRole('button', {
    name: 'Edit', exact: true
  }).click();

  await page.getByLabel('Selling price (USD)', { exact: true })
    .fill('150.75');

  await page.getByRole('button', {
    name: 'Save changes', exact: true
  }).click();

  await page.getByText('Record updated successfully.', {
    exact: true
  }).waitFor();

  await page.getByLabel('Search products', { exact: true })
    .fill('BROWSER-04B-001');

  await productRow.waitFor();

  assert.match(await productRow.innerText(), /150[.,]75/);

  pass('Product editing and monetary precision');

  // Batch 04B inventory role checks.

  for (const role of ['sales', 'manager']) {
    const inventoryContext = await browser.newContext({
      viewport: { width: 1366, height: 768 }
    });

    try {
      const rolePage = await inventoryContext.newPage();
      rolePage.setDefaultTimeout(15000);

      rolePage.on('pageerror', error => {
        pageErrors.push(error.message);
      });

      await rolePage.goto(base);
      await rolePage.waitForURL('**/login');

      await rolePage.getByLabel('Email').fill(
        `browser-${role}@example.test`
      );

      await rolePage.getByLabel('Password').fill(password);

      await rolePage.getByRole('button', {
        name: 'Sign In'
      }).click();

      await rolePage.getByRole('heading', {
        name: 'Dashboard', exact: true
      }).waitFor();

      await rolePage.goto(base + '/products');

      const roleProduct = rolePage.getByRole('row').filter({
        hasText: 'BROWSER-04B-001'
      });

      await roleProduct.waitFor();

      const canManage = role === 'manager';

      for (const action of ['Edit', 'Archive']) {
        assert.equal(await roleProduct.getByRole('button', {
          name: action, exact: true
        }).count(), canManage ? 1 : 0);
      }

      assert.equal(await rolePage.getByRole('button', {
        name: 'Add product', exact: true
      }).count(), canManage ? 1 : 0);

      await roleProduct.getByRole('button', {
        name: 'View', exact: true
      }).click();

      const roleDetails = rolePage.getByRole('region', {
        name: 'Record details'
      });

      await roleDetails.waitFor();

      assert.equal(await roleDetails.getByText('Cost price', {
        exact: true
      }).count(), canManage ? 1 : 0);

      if (canManage) {
        assert.match(await roleDetails.innerText(), /80[.,]25/);
      } else {
        assert.doesNotMatch(await roleDetails.innerText(), /80[.,]25/);
      }

      pass(`${role} product permissions and cost visibility`);

      await rolePage.goto(base + '/product-categories');

      const roleCategory = rolePage.getByRole('row').filter({
        hasText: 'Inventory Browser Category'
      });

      await roleCategory.waitFor();

      assert.equal(await rolePage.getByRole('button', {
        name: 'Add category', exact: true
      }).count(), canManage ? 1 : 0);

      for (const action of ['Edit', 'Archive']) {
        assert.equal(await roleCategory.getByRole('button', {
          name: action, exact: true
        }).count(), canManage ? 1 : 0);
      }

      pass(`${role} category permissions`);

    } finally {
      await inventoryContext.close();
    }
  }



  await page.getByLabel('Filter by category', { exact: true })
    .selectOption({ label: 'Inventory Browser Category' });

  await productRow.waitFor();

  await page.getByLabel('Stock availability', { exact: true })
    .selectOption('1');

  await productRow.waitFor();

  await page.getByLabel('Stock availability', { exact: true })
    .selectOption('0');

  await page.getByRole('heading', {
    name: 'No products found', exact: true
  }).waitFor();

  await page.getByLabel('Stock availability', { exact: true })
    .selectOption('all');

  await productRow.waitFor();

  pass('Product category and stock filters');

  page.once('dialog', dialog => dialog.accept());

  await productRow.getByRole('button', {
    name: 'Archive', exact: true
  }).click();

  await page.getByText(
    'Record archived successfully. It is now read-only.',
    { exact: true }
  ).waitFor();

  await page.getByRole('button', {
    name: 'Archived', exact: true
  }).click();

  await productRow.waitFor();

  assert.equal(await productRow.getByRole('button', {
    name: 'Edit', exact: true
  }).count(), 0);

  assert.equal(await productRow.getByRole('button', {
    name: 'Archive', exact: true
  }).count(), 0);

  pass('Product archive and read-only protection');

  await page.goto(base + '/product-categories');

  await page.getByLabel('Search categories', { exact: true })
    .fill('Inventory Browser Category');

  await categoryRow.waitFor();

  page.once('dialog', dialog => dialog.accept());

  await categoryRow.getByRole('button', {
    name: 'Archive', exact: true
  }).click();

  await page.getByText(
    'Record archived successfully. It is now read-only.',
    { exact: true }
  ).waitFor();

  await page.getByRole('button', {
    name: 'Archived', exact: true
  }).click();

  await categoryRow.waitFor();

  assert.equal(await categoryRow.getByRole('button', {
    name: 'Edit', exact: true
  }).count(), 0);

  pass('Category archive and read-only protection');

  await page.goto(base + '/products');

  await page.getByRole('button', {
    name: 'Archived', exact: true
  }).click();

  await page.getByLabel('Search products', { exact: true })
    .fill('BROWSER-04B-001');

  await productRow.waitFor();

  await productRow.getByText(
    'Inventory Browser Category (archived)',
    { exact: true }
  ).waitFor();

  await checkLayout(1366, 768);
  await checkLayout(390, 844);
  await checkLayout(320, 640);

  pass('Historical category visibility and responsive products layout');

  // Batch 04B pagination and recovery.

  await page.setViewportSize({
    width: 1366, height: 768
  });

  const inventoryAuth = await page.request.get(
    base + '/api/auth/me'
  );

  assert.equal(inventoryAuth.status(), 200);

  const inventoryCsrf = (await inventoryAuth.json()).csrfToken;
  assert.ok(inventoryCsrf);

  for (const module of [
    {
      path: '/products',
      title: 'products',
      prefix: 'Pagination Inventory Product'
    },
    {
      path: '/product-categories',
      title: 'categories',
      prefix: 'Pagination Inventory Category'
    }
  ]) {
    for (let i = 1; i <= 21; i++) {
      const suffix = String(i).padStart(2, '0');

      const data = module.title === 'products'
        ? {
            name: `${module.prefix} ${suffix}`,
            sku: `PAGE-04B-${suffix}`,
            currency: 'USD',
            price_minor: 10000,
            cost_minor: 5000
          }
        : {
            name: `${module.prefix} ${suffix}`
          };

      const response = await page.request.post(
        base + '/api' + module.path,
        {
          headers: {
            Origin: base,
            'X-CSRF-Token': inventoryCsrf
          },
          data
        }
      );

      assert.equal(response.status(), 201);
    }

    await page.goto(base + module.path);

    const search = page.locator('#inventory-search');
    await search.fill(module.prefix);

    const rows = page.getByRole('row').filter({
      hasText: module.prefix
    });

    const next = page.getByRole('button', {
      name: 'Next', exact: true
    });

    const previous = page.getByRole('button', {
      name: 'Previous', exact: true
    });

    await page.getByText(
      'Page 1 of 2 · 21 matching records',
      { exact: true }
    ).waitFor();

    await rows.nth(19).waitFor();
    await rows.nth(20).waitFor({ state: 'hidden' });
    assert.equal(await rows.count(), 20);
    assert.equal(await previous.isDisabled(), true);

    await next.click();

    await page.getByText(
      'Page 2 of 2 · 21 matching records',
      { exact: true }
    ).waitFor();

    await rows.nth(0).waitFor();
    await rows.nth(1).waitFor({ state: 'hidden' });
    assert.equal(await rows.count(), 1);
    assert.equal(await next.isDisabled(), true);

    await previous.click();

    await page.getByText(
      'Page 1 of 2 · 21 matching records',
      { exact: true }
    ).waitFor();

    await rows.nth(19).waitFor();
    await rows.nth(20).waitFor({ state: 'hidden' });
    assert.equal(await rows.count(), 20);

    pass(`${module.title} pagination and boundaries`);

    await next.click();

    await page.getByText(
      'Page 2 of 2 · 21 matching records',
      { exact: true }
    ).waitFor();

    await search.fill(`${module.prefix} 01`);

    await page.getByText(
      'Page 1 of 1 · 1 matching records',
      { exact: true }
    ).waitFor();

    await rows.nth(0).waitFor();
    await rows.nth(1).waitFor({ state: 'hidden' });
    assert.equal(await rows.count(), 1);
    assert.equal(await previous.isDisabled(), true);
    assert.equal(await next.isDisabled(), true);

    pass(`${module.title} search resets pagination`);

    const pattern = `**/api${module.path}?*`;

    const failDirectory = async route => {
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({
          error: 'Synthetic directory failure'
        })
      });
    };

    await page.route(pattern, failDirectory);

    try {
      await search.fill(module.prefix);

      await page.getByText(
        `Unable to load ${module.title}. Please try again.`,
        { exact: true }
      ).waitFor();

      assert.equal(await rows.count(), 0);

    } finally {
      await page.unroute(pattern, failDirectory);
    }

    await page.getByRole('button', {
      name: 'Retry', exact: true
    }).click();

    await page.getByText(
      'Page 1 of 2 · 21 matching records',
      { exact: true }
    ).waitFor();

    await rows.nth(19).waitFor();
    await rows.nth(20).waitFor({ state: 'hidden' });
    assert.equal(await rows.count(), 20);

    pass(`${module.title} directory failure and retry`);
  }




  // Batch 04C inventory browser validation.
  {
    await page.setViewportSize({ width: 1366, height: 768 });

    const identity = await page.request.get(base + '/api/auth/me');
    assert.equal(identity.status(), 200);

    const token = (await identity.json()).csrfToken;
    assert.ok(token);

    const created = await page.request.post(base + '/api/products', {
      headers: {
        Origin: base,
        'X-CSRF-Token': token
      },
      data: {
        name: 'Synthetic 04C Browser Product',
        sku: 'BROWSER-04C-001',
        price_minor: 5000,
        cost_minor: 3000,
        currency: 'USD',
        low_stock_threshold: 5
      }
    });

    assert.equal(created.status(), 201);
    const productId = (await created.json()).id;

    await page.goto(base + '/inventory');

    await page.getByRole('heading', {
      name: 'Inventory Management',
      exact: true
    }).waitFor();

    const search = page.getByLabel('Search inventory', {
      exact: true
    });

    await search.fill('BROWSER-04C-001');

    const row = page.getByRole('row').filter({
      hasText: 'BROWSER-04C-001'
    });

    await row.waitFor();

    assert.match(await row.innerText(), /Out of stock/);

    pass('Inventory stock overview and search');

    const record = page.getByRole('button', {
      name: 'Record movement for Synthetic 04C Browser Product',
      exact: true
    });

    const form = page.getByRole('region', {
      name: 'Record Stock Movement'
    });

    async function recordMovement(type, quantity, reason) {
      await record.click();
      await form.waitFor();

      await form.getByLabel('Movement type', {
        exact: true
      }).selectOption(type);

      await form.getByLabel(
        type === 'adjustment' ? 'New stock quantity' : 'Quantity',
        { exact: true }
      ).fill(String(quantity));

      await form.getByLabel('Reason', {
        exact: true
      }).fill(reason);

      const saved = page.waitForResponse(response =>
        response.url().endsWith('/api/inventory/movements') &&
        response.request().method() === 'POST'
      );

      await form.getByRole('button', {
        name: 'Save Movement',
        exact: true
      }).click();

      assert.equal((await saved).status(), 201);

      await form.waitFor({ state: 'hidden' });
      await row.waitFor();
    }

    async function verifyStock(expected) {
      const response = await page.request.get(
        base + '/api/products/' + productId
      );

      assert.equal(response.status(), 200);
      assert.equal((await response.json()).stock_quantity, expected);
    }

    await recordMovement('in', 10, 'Synthetic browser stock in');
    await verifyStock(10);

    pass('Inventory stock in through browser form');

    await recordMovement('out', 4, 'Synthetic browser stock out');
    await verifyStock(6);

    pass('Inventory stock out through browser form');

    await recordMovement('adjustment', 3, 'Synthetic browser adjustment');
    await verifyStock(3);

    pass('Inventory absolute stock adjustment');

    await record.click();
    await form.waitFor();

    await form.getByLabel('Movement type', {
      exact: true
    }).selectOption('out');

    await form.getByLabel('Quantity', {
      exact: true
    }).fill('100');

    await form.getByLabel('Reason', {
      exact: true
    }).fill('Synthetic invalid movement');

    assert.equal(await form.getByRole('button', {
      name: 'Save Movement',
      exact: true
    }).isDisabled(), true);

    await form.getByRole('button', {
      name: 'Cancel',
      exact: true
    }).click();

    await form.waitFor({ state: 'hidden' });
    await row.waitFor();
    await verifyStock(3);

    pass('Inventory rejects invalid stock and supports cancellation');

    await page.getByLabel('Low stock only', {
      exact: true
    }).check();

    await row.waitFor();
    assert.match(await row.innerText(), /Low stock/);

    pass('Inventory low-stock filter');

    await page.getByRole('button', {
      name: 'Movement History',
      exact: true
    }).click();

    await search.fill('BROWSER-04C-001');

    const history = page.locator('article').filter({
      hasText: 'BROWSER-04C-001'
    });

    await history.nth(2).waitFor();
    assert.equal(await history.count(), 3);

    assert.match(
      await history.allTextContents().then(items => items.join(' ')),
      /Synthetic browser adjustment/
    );

    pass('Inventory movement history displays all three movements');

    await page.getByLabel('Movement type', {
      exact: true
    }).selectOption('out');

    await page.getByText('1 movements', {
      exact: true
    }).waitFor();

    await history.nth(0).waitFor();
    await history.nth(1).waitFor({ state: 'hidden' });

    assert.equal(await history.count(), 1);
    assert.match(await history.first().innerText(), /Stock Out/);

    pass('Inventory movement type filtering');

    await checkLayout(390, 844);
    await checkLayout(320, 640);

    await page.getByRole('button', {
      name: 'Stock Overview',
      exact: true
    }).click();

    await search.fill('BROWSER-04C-001');
    await row.waitFor();

    await checkLayout(390, 844);
    await checkLayout(320, 640);

    await record.click();
    await form.waitFor();

    await checkLayout(390, 844);
    await checkLayout(320, 640);

    await form.getByRole('button', {
      name: 'Cancel',
      exact: true
    }).click();

    await form.waitFor({ state: 'hidden' });

    pass('Inventory overview, history and form mobile layout');

    await page.goto(base);

    const overview = page.getByRole('region', {
      name: 'Inventory alerts',
      exact: true
    });

    await overview.waitFor();

    const active = overview.locator(
      '[data-kpi="active-products"] [data-value]'
    );

    const low = overview.locator(
      '[data-kpi="low-stock-products"] [data-value]'
    );

    const dashboardResponse = await page.request.get(
      base + '/api/dashboard'
    );

    assert.equal(dashboardResponse.status(), 200);
    const dashboardData = (await dashboardResponse.json()).inventory;

    assert.equal(
      Number(await active.getAttribute('data-value')),
      dashboardData.activeProducts
    );

    assert.equal(
      Number(await low.getAttribute('data-value')),
      dashboardData.lowStock
    );

    await overview.getByRole('link', {
      name: 'View Inventory',
      exact: true
    }).click();

    await page.waitForURL('**/inventory');

    pass('Dashboard inventory indicators and navigation');

    // Verify stale adjustment recovery against a real competing movement.
    await search.fill('BROWSER-04C-001');
    await row.waitFor();

    await record.click();
    await form.waitFor();

    await form.getByLabel('Movement type', {
      exact: true
    }).selectOption('adjustment');

    await form.getByLabel('New stock quantity', {
      exact: true
    }).fill('8');

    await form.getByLabel('Reason', {
      exact: true
    }).fill('Synthetic stale adjustment');

    const competing = await page.request.post(
      base + '/api/inventory/movements',
      {
        headers: {
          Origin: base,
          'X-CSRF-Token': token
        },
        data: {
          product_id: productId,
          movement_type: 'in',
          quantity: 2,
          reason: 'Synthetic competing stock movement'
        }
      }
    );

    assert.equal(competing.status(), 201);

    const rejected = page.waitForResponse(response =>
      response.url().endsWith('/api/inventory/movements') &&
      response.request().method() === 'POST'
    );

    await form.getByRole('button', {
      name: 'Save Movement',
      exact: true
    }).click();

    assert.equal((await rejected).status(), 409);

    await form.getByText(
      'Stock has changed. Refresh and try again.',
      { exact: true }
    ).waitFor();

    assert.equal(await form.getByRole('button', {
      name: 'Save Movement',
      exact: true
    }).isDisabled(), true);

    await form.getByRole('button', {
      name: 'Close and Refresh',
      exact: true
    }).click();

    await form.waitFor({ state: 'hidden' });
    await row.waitFor();
    await verifyStock(5);

    pass('Inventory stale adjustment rejected and stock refreshed');

    // Verify list error recovery without changing database contents.
    const inventoryPattern = '**/api/products?*';

    const failInventory = async route => {
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({
          error: 'Synthetic inventory loading failure'
        })
      });
    };

    await page.route(inventoryPattern, failInventory);

    try {
      await search.fill('Synthetic 04C Browser Product');

      await page.getByText(
        'Synthetic inventory loading failure',
        { exact: true }
      ).waitFor();

      assert.equal(await row.count(), 0);
    } finally {
      await page.unroute(inventoryPattern, failInventory);
    }

    await page.getByRole('button', {
      name: 'Retry',
      exact: true
    }).click();

    await row.waitFor();
    await verifyStock(5);

    pass('Inventory list error and retry recovery');

    // Verify failed mutation is not silently retried.
    await record.click();
    await form.waitFor();

    await form.getByLabel('Quantity', {
      exact: true
    }).fill('2');

    await form.getByLabel('Reason', {
      exact: true
    }).fill('Synthetic interrupted movement');

    const mutationPattern = '**/api/inventory/movements';
    let mutationAttempts = 0;

    const failMutation = async route => {
      if (route.request().method() !== 'POST') {
        await route.continue();
        return;
      }

      mutationAttempts += 1;

      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({
          error: 'Synthetic mutation failure'
        })
      });
    };

    await page.route(mutationPattern, failMutation);

    try {
      await form.getByRole('button', {
        name: 'Save Movement',
        exact: true
      }).click();

      await form.getByText(
        'Synthetic mutation failure',
        { exact: true }
      ).waitFor();

      assert.equal(await form.getByRole('button', {
        name: 'Save Movement',
        exact: true
      }).isDisabled(), true);

      assert.equal(mutationAttempts, 1);
    } finally {
      await page.unroute(mutationPattern, failMutation);
    }

    await form.getByRole('button', {
      name: 'Close and Refresh',
      exact: true
    }).click();

    await form.waitFor({ state: 'hidden' });
    await row.waitFor();
    await verifyStock(5);

    pass('Inventory failed mutation prevents automatic resubmission');

    await record.click();
    await form.waitFor();
    await form.getByLabel('Quantity', { exact: true }).fill('1');
    await form.getByLabel('Reason', { exact: true }).fill('Synthetic session change');

    const rotated = await page.request.post(base + '/api/auth/login', {
      headers: { Origin: base },
      data: { email, password }
    });
    assert.equal(rotated.status(), 200);

    const refused = page.waitForResponse(response =>
      response.url().endsWith('/api/inventory/movements') &&
      response.request().method() === 'POST'
    );
    await form.getByRole('button', { name: 'Save Movement', exact: true }).click();
    assert.equal((await refused).status(), 403);
    await form.getByText('Session expired or permission denied. Sign in again.', {
      exact: true
    }).waitFor();
    await verifyStock(5);
    await page.reload();
    await form.waitFor({ state: 'hidden' });

    pass('Inventory submission stays bound to the session that opened the form');

    // Inventory permissions using existing synthetic role accounts.
    for (const role of ['sales', 'manager']) {
      const inventoryRoleContext = await browser.newContext({
        viewport: { width: 1366, height: 768 }
      });

      try {
        const rolePage = await inventoryRoleContext.newPage();
        rolePage.setDefaultTimeout(15000);

        rolePage.on('pageerror', error => {
          pageErrors.push(error.message);
        });

        await rolePage.goto(base);
        await rolePage.waitForURL('**/login');

        await rolePage.getByLabel('Email').fill(
          `browser-${role}@example.test`
        );

        await rolePage.getByLabel('Password').fill(password);

        await rolePage.getByRole('button', {
          name: 'Sign In'
        }).click();

        await rolePage.getByRole('heading', {
          name: 'Dashboard', exact: true
        }).waitFor();

        await rolePage.goto(base + '/inventory');

        await rolePage.getByRole('heading', {
          name: 'Inventory Management', exact: true
        }).waitFor();

        const roleSearch = rolePage.getByLabel(
          'Search inventory', { exact: true }
        );

        await roleSearch.fill('BROWSER-04C-001');

        const roleRow = rolePage.getByRole('row').filter({
          hasText: 'BROWSER-04C-001'
        });

        await roleRow.waitFor();

        const roleRecord = rolePage.getByRole('button', {
          name: 'Record movement for Synthetic 04C Browser Product',
          exact: true
        });

        if (role === 'sales') {
          assert.equal(await roleRecord.count(), 0);

          await rolePage.getByRole('button', {
            name: 'Movement History', exact: true
          }).click();

          await roleSearch.fill('BROWSER-04C-001');

          const roleHistory = rolePage.locator('article').filter({
            hasText: 'BROWSER-04C-001'
          });

          await roleHistory.nth(3).waitFor();

          assert.equal(await roleHistory.count(), 4);
          assert.equal(await roleRecord.count(), 0);

          pass('Sales inventory access is read-only');
        } else {
          await roleRecord.click();

          const roleForm = rolePage.getByRole('region', {
            name: 'Record Stock Movement'
          });

          await roleForm.waitFor();

          await roleForm.getByLabel('Movement type', {
            exact: true
          }).selectOption('in');

          await roleForm.getByLabel('Quantity', {
            exact: true
          }).fill('1');

          await roleForm.getByLabel('Reason', {
            exact: true
          }).fill('Synthetic manager stock movement');

          const saved = rolePage.waitForResponse(response =>
            response.url().endsWith('/api/inventory/movements') &&
            response.request().method() === 'POST'
          );

          await roleForm.getByRole('button', {
            name: 'Save Movement', exact: true
          }).click();

          assert.equal((await saved).status(), 201);

          await roleForm.waitFor({ state: 'hidden' });
          await roleRow.waitFor();

          await verifyStock(6);

          pass('Manager can record inventory movements');
        }
      } finally {
        await inventoryRoleContext.close();
      }
    }


  }

  // Batch 05 sale and invoice workflow.
  {
    const identity = await page.request.get(base + '/api/auth/me');
    assert.equal(identity.status(), 200);
    const headers = { Origin: base, 'X-CSRF-Token': (await identity.json()).csrfToken };
    const post = (path, data) => page.request.post(base + path, { headers, data });
    const customer = await post('/api/customers', { name: 'Synthetic Batch 05 Buyer', type: 'company' });
    assert.equal(customer.status(), 201);
    const productIds = [];

    for (const sku of ['BROWSER-05-A', 'BROWSER-05-B']) {
      const product = await post('/api/products', {
        name: sku, sku, price_minor: 1000, cost_minor: 0, currency: 'USD'
      });
      assert.equal(product.status(), 201);
      const id = (await product.json()).id;
      productIds.push(id);
      const movement = await post('/api/inventory/movements', {
        product_id: id, quantity: 6, movement_type: 'in', reason: 'Synthetic opening stock'
      });
      assert.equal(movement.status(), 201);
    }

    const navigation = page.getByRole('navigation', { name: 'Application navigation' });
    await navigation.getByRole('link', { name: 'Sales', exact: true }).click();
    await page.getByRole('button', { name: 'Create sale draft' }).click();
    await page.getByLabel('Customer', { exact: true }).selectOption((await customer.json()).id);
    const firstLine = page.getByRole('group', { name: 'Line 1', exact: true });
    await firstLine.getByLabel('Product').selectOption(productIds[0]);
    await firstLine.getByLabel('Quantity').fill('2');
    await firstLine.getByLabel('Discount').fill('1.00');
    await firstLine.getByLabel('Tax').fill('0.40');
    await page.getByRole('button', { name: 'Add line', exact: true }).click();
    const secondLine = page.getByRole('group', { name: 'Line 2', exact: true });
    await secondLine.getByLabel('Product').selectOption(productIds[1]);
    await checkLayout(320, 640);
    await page.getByRole('button', { name: 'Save draft' }).click();
    await page.getByText('Draft sale saved.', { exact: true }).waitFor();
    const saleDetail = page.getByRole('region', { name: 'Sale details' });
    await saleDetail.getByText('BROWSER-05-B', { exact: true }).first().waitFor();
    pass('Sales creates a multi-line draft on mobile');

    page.once('dialog', dialog => dialog.accept());
    await saleDetail.getByRole('button', { name: 'Finalize sale' }).click();
    await saleDetail.getByText('finalized', { exact: true }).waitFor();
    for (const [index, id] of productIds.entries()) {
      const result = await page.request.get(base + '/api/products/' + id);
      assert.equal((await result.json()).stock_quantity, index === 0 ? 4 : 5);
    }
    pass('Finalizing a sale deducts ledger stock');

    await navigation.getByRole('link', { name: 'Invoices', exact: true }).click();
    await page.getByRole('button', { name: 'Create invoice draft' }).click();
    const source = page.getByLabel('Finalized sale', { exact: true });
    await source.locator('option').filter({ hasText: 'Synthetic Batch 05 Buyer' }).waitFor({ state: 'attached' });
    await source.selectOption({ index: 1 });
    await page.getByRole('button', { name: 'Save draft' }).click();
    await page.getByText('Draft invoice saved.', { exact: true }).waitFor();

    const invoice = page.getByRole('region', { name: 'Invoice details' });
    page.once('dialog', dialog => dialog.accept());
    await invoice.getByRole('button', { name: 'Issue invoice' }).click();
    const print = invoice.getByRole('button', { name: 'Print / Save as PDF' });
    await print.waitFor();
    await invoice.getByText('Synthetic Batch 05 Buyer', { exact: true }).waitFor();
    pass('Invoices generates and issues a snapshot from a finalized sale');

    await checkLayout(320, 640);
    await checkLayout(1366, 768);
    await page.emulateMedia({ media: 'print' });
    await invoice.locator('[data-print-invoice]').waitFor({ state: 'visible' });
    assert.equal(await navigation.isVisible(), false);
    assert.equal(await print.isVisible(), false);
    await page.emulateMedia({ media: 'screen' });
    pass('Invoice print layout hides app chrome and fits desktop and mobile');

    const issuedInvoices = await page.request.get(base + '/api/invoices?status=issued&search=Synthetic%20Batch%2005%20Buyer');
    assert.equal(issuedInvoices.status(), 200);
    const listed = (await issuedInvoices.json()).records;
    assert.equal(listed.length, 1);
    assert.equal(await invoice.locator('.document-reference').textContent(), listed[0].reference);
    pass('Invoice number displays the full stored reference');


    await page.getByLabel('Search invoices', { exact: true }).fill('Synthetic Batch 05');
    await page.getByLabel('Status', { exact: true }).selectOption('issued');
    await page.getByRole('region', { name: 'Invoices directory' })
      .getByText('Synthetic Batch 05 Buyer', { exact: true }).waitFor();
    await page.goto(base);
    const finance = page.getByRole('region', { name: 'Sales and invoices overview' });
    const cashOverview = finance.getByRole('region', {
      name: 'Payments and expenses overview',
      exact: true
    });

    await cashOverview.waitFor();

    const totals = finance.getByText('29.40 USD', { exact: true });
    await totals.nth(2).waitFor();
    assert.equal(await totals.count(), 3);

    const outstanding = cashOverview.locator('dl > div').filter({
      has: page.getByText('Outstanding invoice balances', { exact: true })
    });

    assert.equal(
      (await outstanding.locator('dd').innerText()).trim(),
      '29.40 USD'
    );

    for (const label of [
      'Recorded payments after reversals',
      'Recorded expenses after reversals'
    ]) {
      const metric = cashOverview.locator('dl > div').filter({
        has: page.getByText(label, { exact: true })
      });

      assert.equal(
        (await metric.locator('dd').innerText()).trim(),
        '0.00 USD'
      );
    }
    pass('Invoice search and status filters and separate dashboard totals');
  }


  // Batch 06 payments, expenses and reporting workflow.
  {
    const navigation = page.getByRole('navigation', {
      name: 'Application navigation'
    });

    await navigation.getByRole('link', {
      name: 'Payments', exact: true
    }).click();

    await page.getByRole('button', {
      name: 'Record payment', exact: true
    }).click();

    const invoice = page.getByLabel('Issued invoice', { exact: true });
    const option = invoice.locator('option').filter({
      hasText: 'Synthetic Batch 05 Buyer'
    });

    await option.waitFor({ state: 'attached' });
    const invoiceId = await option.getAttribute('value');
    assert.ok(invoiceId);

    await invoice.selectOption(invoiceId);
    await page.getByLabel('Amount', { exact: true }).fill('10.00');
    await page.getByLabel('Reference', { exact: true }).fill('BROWSER-06-PARTIAL');

    await checkLayout(320, 640);

    await page.getByRole('button', {
      name: 'Save payment', exact: true
    }).click();

    await page.getByText('Payment recorded.', { exact: true }).waitFor();

    async function verifyInvoice(status, paid, outstanding) {
      const response = await page.request.get(base + '/api/invoices/' + invoiceId);
      assert.equal(response.status(), 200);
      const record = await response.json();
      assert.equal(record.payment_status, status);
      assert.equal(record.paid_minor, paid);
      assert.equal(record.outstanding_minor, outstanding);
    }

    await verifyInvoice('partial', 1000, 1940);
    pass('Batch 06 records a partial payment on mobile');

    await page.getByRole('button', {
      name: 'Record payment', exact: true
    }).click();

    await page.getByLabel('Issued invoice', {
      exact: true
    }).selectOption(invoiceId);

    await page.getByLabel('Amount', { exact: true }).fill('19.40');
    await page.getByLabel('Reference', { exact: true }).fill('BROWSER-06-FINAL');

    await page.getByRole('button', {
      name: 'Save payment', exact: true
    }).click();

    await page.getByText('Payment recorded.', { exact: true }).waitFor();
    await verifyInvoice('paid', 2940, 0);

    pass('Batch 06 full payment settles the invoice');

    const paymentDetail = page.getByRole('region', {
      name: 'payment details', exact: true
    });

    await paymentDetail.getByText('BROWSER-06-FINAL', {
      exact: true
    }).waitFor();

    await paymentDetail.getByLabel('Reversal reason', {
      exact: true
    }).fill('Synthetic payment reversal');

    page.once('dialog', dialog => dialog.accept());

    await paymentDetail.getByRole('button', {
      name: 'Reverse payment', exact: true
    }).click();

    await page.getByText('Payment reversed.', { exact: true }).waitFor();
    await verifyInvoice('partial', 1000, 1940);

    pass('Batch 06 payment reversal restores outstanding balance');

    await navigation.getByRole('link', {
      name: 'Expenses', exact: true
    }).click();

    await page.getByRole('button', {
      name: 'Expense categories', exact: true
    }).click();

    const categories = page.getByRole('region', {
      name: 'Manage expense categories'
    });

    await categories.getByLabel('Category name', {
      exact: true
    }).fill('Synthetic Office Expenses');

    await categories.getByRole('button', {
      name: 'Add category', exact: true
    }).click();

    await page.getByText('Expense category saved.', {
      exact: true
    }).waitFor();

    await categories.getByText('Synthetic Office Expenses', {
      exact: true
    }).waitFor();

    pass('Batch 06 creates an expense category');

    await page.getByRole('button', {
      name: 'Record expense', exact: true
    }).click();

    await page.getByLabel('Expense category', {
      exact: true
    }).selectOption({ label: 'Synthetic Office Expenses' });

    await page.getByLabel('Currency', { exact: true }).selectOption('USD');
    await page.getByLabel('Amount', { exact: true }).fill('3.00');
    await page.getByLabel('Description', { exact: true }).fill('Synthetic Batch 06 expense');

    await checkLayout(320, 640);

    await page.getByRole('button', {
      name: 'Save expense', exact: true
    }).click();

    await page.getByText('Expense recorded.', { exact: true }).waitFor();

    const expenseDetail = page.getByRole('region', {
      name: 'expense details', exact: true
    });

    await expenseDetail.getByText('Synthetic Batch 06 expense', {
      exact: true
    }).waitFor();

    pass('Batch 06 records an expense on mobile');

    await expenseDetail.getByLabel('Reversal reason', {
      exact: true
    }).fill('Synthetic expense reversal');

    page.once('dialog', dialog => dialog.accept());

    await expenseDetail.getByRole('button', {
      name: 'Reverse expense', exact: true
    }).click();

    await page.getByText('Expense reversed.', { exact: true }).waitFor();

    await expenseDetail.getByText('Synthetic expense reversal', {
      exact: false
    }).waitFor();

    pass('Batch 06 expense reversal preserves history');

    await navigation.getByRole('link', {
      name: 'Reports', exact: true
    }).click();

    const report = page.getByRole('region', {
      name: 'USD report', exact: true
    });

    await report.waitFor();

    for (const [label, value] of [
      ['Payments received', '29.40 USD'],
      ['Payment reversals', '19.40 USD'],
      ['Outstanding invoices', '19.40 USD'],
      ['Expenses recorded', '3.00 USD'],
      ['Expense reversals', '3.00 USD'],
      ['Net recorded cash flow', '10.00 USD']
    ]) {
      const metric = report.locator('dl > div').filter({
        has: page.getByText(label, { exact: true })
      });

      assert.equal(
        (await metric.locator('dd').innerText()).trim(),
        value
      );
    }

    await checkLayout(320, 640);
    await checkLayout(390, 844);
    await checkLayout(1366, 768);

    pass('Batch 06 reports exact cash flow and responsive layout');

    const chart = report.locator('.workspace-chart svg[role="application"]');
    const ticks = chart.locator('.recharts-yAxis-tick-labels .recharts-cartesian-axis-tick-value');
    async function axisColorAndBounds() {
      await ticks.first().waitFor();
      return ticks.evaluateAll(elements => {
        const svg = elements[0].ownerSVGElement.getBoundingClientRect();
        return {
          color: window.getComputedStyle(elements[0]).fill,
          inside: elements.every(element => {
            const tick = element.getBoundingClientRect();
            return tick.left >= svg.left - 1 && tick.right <= svg.right + 1;
          })
        };
      });
    }

    await checkLayout(320, 640);
    const lightAxis = await axisColorAndBounds();
    assert.equal(lightAxis.inside, true);
    await page.getByRole('button', { name: 'Dark mode', exact: true }).click();
    await page.waitForFunction(() => document.documentElement.classList.contains('dark'));
    const darkAxis = await axisColorAndBounds();
    assert.equal(darkAxis.inside, true);
    assert.notEqual(darkAxis.color, lightAxis.color);
    await page.getByRole('button', { name: 'Light mode', exact: true }).click();
    await page.waitForFunction(() => !document.documentElement.classList.contains('dark'));
    await checkLayout(768, 1024);
    assert.equal((await axisColorAndBounds()).inside, true);
    await checkLayout(1366, 768);
    pass('Financial chart axes fit small mobile and tablet and adapt to both themes');


    const exportLink = page.getByRole('link', {
      name: 'Export CSV', exact: true
    });

    const href = await exportLink.getAttribute('href');
    assert.ok(href);

    const csv = await page.request.get(base + href);
    assert.equal(csv.status(), 200);
    assert.match(csv.headers()['content-type'], /text\/csv/i);

    const contents = await csv.text();
    assert.ok(contents.includes('Net recorded cash flow'));
    assert.ok(contents.includes('Synthetic Office Expenses'));

    pass('Batch 06 CSV export returns financial report data');
  }

  // Batch 07 uses the same synthetic database and no real AI provider.
  {
    const navigation = page.getByRole('navigation', { name: 'Application navigation' });
    const assistantLink = navigation.getByRole('link', { name: 'AI Assistant', exact: true });
    const settingsLink = navigation.getByRole('link', { name: 'Settings', exact: true });
    const tasksLink = navigation.getByRole('link', { name: 'Tasks', exact: true });

    await assistantLink.click();
    await page.getByText(/AI is disabled/).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Send', exact: true }).count(), 0);
    pass('AI assistant is disabled by default');

    await settingsLink.click();
    await page.getByLabel('Enable local reminders').check();
    await page.getByLabel('Enable AI assistant').check();
    await page.getByLabel('Local model tag').fill('synthetic:local');
    await page.getByRole('button', { name: 'Save settings', exact: true }).click();
    await page.getByText('Settings saved.', { exact: true }).waitFor();

    let sent = 0;
    const pattern = '**/api/assistant/chat';
    const syntheticAssistant = async route => {
      const payload = route.request().postDataJSON();
      assert.equal(payload.shareSummary, true);
      assert.equal(payload.history.at(-1).content, 'Summarize the synthetic business');
      sent += 1;
      await route.fulfill({ json: { reply: 'Synthetic local assistant response' } });
    };
    await page.route(pattern, syntheticAssistant);
    try {
      await assistantLink.click();
      const consent = page.getByLabel('Include business counts with this message');
      assert.equal(await consent.isChecked(), false);
      await consent.check();
      await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Summarize the synthetic business');
      await page.getByRole('button', { name: 'Send', exact: true }).click();
      await page.getByText('Synthetic local assistant response', { exact: true }).waitFor();
      assert.equal(await consent.isChecked(), false);
      assert.equal(sent, 1);
      await checkLayout(320, 640);
    } finally {
      await page.unroute(pattern, syntheticAssistant);
    }
    pass('Assistant interaction requests consent per message on small mobile');

    const identity = await page.request.get(base + '/api/auth/me');
    const headers = { Origin: base, 'X-CSRF-Token': (await identity.json()).csrfToken };
    const customer = await page.request.post(base + '/api/customers', {
      headers, data: { name: 'Synthetic Batch 07 Customer', type: 'individual' }
    });
    assert.equal(customer.status(), 201);
    await tasksLink.click();
    await page.getByRole('button', { name: 'Add task', exact: true }).click();
    await page.getByLabel('Title').fill('Synthetic Batch 07 Task');
    await page.getByLabel('Customer', { exact: true }).selectOption((await customer.json()).id);
    await page.getByLabel('Due', { exact: true }).fill('2020-01-01T10:00');
    await page.getByRole('button', { name: 'Create activity', exact: true }).click();
    await page.getByRole('row', { name: /Synthetic Batch 07 Task/ }).waitFor();
    await page.getByLabel('Overdue only').check();

    await settingsLink.click();
    await page.getByRole('button', { name: 'Scan now', exact: true }).click();
    await page.getByText(/Reminders recorded:/).waitFor();
    await page.getByRole('button', { name: 'Scan now', exact: true }).click();
    await page.getByText('Reminders recorded: 0.', { exact: true }).waitFor();
    await tasksLink.click();
    const reminder = page.getByRole('region', { name: 'Follow-up reminders' })
      .getByText('Synthetic Batch 07 Task', { exact: true });
    await reminder.waitFor();
    const task = page.getByRole('row', { name: /Synthetic Batch 07 Task/ });
    await task.getByRole('button', { name: 'Complete', exact: true }).click();
    await reminder.waitFor({ state: 'hidden' });
    await checkLayout(390, 844);
    pass('Tasks and reminders reuse the activity workflow and deduplicate scans');

    await settingsLink.click();
    await page.getByRole('button', { name: 'Create backup', exact: true }).click();
    await page.getByText('Verified backup created.', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Verify backup', exact: true }).click();
    await page.getByText('Backup verification passed.', { exact: true }).waitFor();
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: 'Stage restore', exact: true }).click();
    await page.getByText(/Staged restore identifier:/).waitFor();
    await page.getByLabel('Search audit history').fill('backup_restore_staged');
    await page.getByRole('region', { name: 'Audit history' }).getByText('backup_restore_staged', { exact: true }).waitFor();
    await checkLayout(320, 640);
    await checkLayout(1366, 768);
    pass('Settings creates and verifies a synthetic backup, stages restore and searches audit history');
  }

  await page.goto(base);

  await checkLayout(1366, 768);

  pass('Desktop layout without horizontal overflow');

  await page.getByRole('region', { name: 'Recent activity' }).waitFor();
  await page.evaluate(() => window.scrollTo(0, 800));
  await page.waitForFunction(() => window.scrollY > 0);
  const customerLink = page.getByRole('navigation', { name: 'Application navigation' })
    .getByRole('link', { name: 'Customers', exact: true });
  await customerLink.focus();
  await customerLink.press('Enter');
  await page.getByRole('heading', { name: 'Customers', exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.scrollY), 0);
  assert.equal(await page.locator('main').evaluate(element => element === document.activeElement), true);
  pass('Keyboard module navigation resets scroll and moves focus to content');
  await page.goto(base);
  await dashboard();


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

  assert.equal(passed, 140);

  console.log(`BROWSER E2E: ${passed}/140 PASS`);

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
