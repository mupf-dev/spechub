/* global document */
// UI smoke test of the core human flow (T-6.5) against a running stack (BASE, default
// http://localhost:3000). Runs in mcr.microsoft.com/playwright:v1.65.2-noble; see
// scripts/e2e-compose.sh. Test data is set up via REST; the checks go through the web UI:
// local login form (ADR-25, ADMIN_EMAIL/ADMIN_PASSWORD of the first admin), inviting a user on
// the "Benutzer" page and accepting the invitation link, spec page, "Verknüpfungen" panel of a
// requirement, coverage tab with an uncovered requirement, audit page with entries.
// Exit code != 0 on any failed check.
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';

const BASE = (process.env.BASE || 'http://localhost:3000').replace(/\/$/, '');
const OUT = process.env.OUT || 'ui-smoke-shots';
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@e2e.example.test';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'e2e-admin-passphrase';
mkdirSync(OUT, { recursive: true });
const H = { 'X-Requested-With': 'spechub', 'Content-Type': 'application/json' };
const id = randomBytes(4).toString('hex');
const key = `U${randomBytes(5).toString('hex').toUpperCase()}`;
const P = `/api/v1/projects/${key}`;
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ui: ${name}${detail ? ` (${detail})` : ''}`);
  if (!ok) throw new Error(`UI smoke failed: ${name} ${detail}`);
};

const browser = await chromium.launch();
let page;
try {
  async function api(ctx, method, url, data, ifMatch) {
    const headers = { ...H };
    if (ifMatch !== undefined) headers['If-Match'] = `"${ifMatch}"`;
    const r = await ctx.request.fetch(BASE + url, { method, headers, data });
    const txt = await r.text();
    if (!r.ok()) throw new Error(`${method} ${url} -> ${r.status()} ${txt.slice(0, 300)}`);
    return txt ? JSON.parse(txt) : {};
  }

  const watch = (p) => {
    p.on('pageerror', (e) => console.log(`browser error: ${e.message}`));
    p.on('console', (m) => {
      if (m.type() === 'error' || m.type() === 'warning')
        console.log(`browser ${m.type()}: ${m.text()}`);
    });
    p.on('requestfailed', (r) =>
      console.log(`request failed: ${r.url()} ${r.failure()?.errorText}`),
    );
    // "Close without copying?" confirmations.
    p.on('dialog', (d) => void d.accept());
  };

  // 1. The first admin signs in through the local login form (e-mail + password).
  const adminCtx = await browser.newContext({ baseURL: BASE, locale: 'de-DE' });
  page = await adminCtx.newPage();
  watch(page);
  await page.goto('/');
  const loginForm = page.locator('form', { hasText: 'Mit E-Mail und Passwort anmelden' });
  await loginForm.getByLabel('E-Mail').fill(ADMIN_EMAIL);
  await loginForm.getByLabel('Passwort').fill(ADMIN_PASSWORD);
  await loginForm.getByRole('button', { name: 'Anmelden' }).click();
  await page.getByRole('button', { name: 'Abmelden' }).waitFor({ timeout: 15000 });
  check('login via local login form', true);

  // 2. The admin invites the lead on the "Benutzer" page and copies the one-time link.
  await page.getByRole('link', { name: 'Benutzer', exact: true }).click();
  await page.getByRole('heading', { name: 'Benutzer', exact: true }).waitFor();
  const invite = page.locator('form', { hasText: 'Benutzer einladen' });
  await invite.getByLabel('E-Mail').fill(`ui-lead-${id}@e2e.example.test`);
  await invite.getByLabel('Name').fill('Uma UI');
  await invite.getByRole('button', { name: 'Einladungslink erzeugen' }).click();
  const linkField = page.getByLabel('Einmal-Link');
  await linkField.waitFor({ timeout: 10000 });
  const link = new URL(await linkField.inputValue());
  check(
    'invite link shown once',
    link.pathname === '/password' && !!link.searchParams.get('token'),
  );
  await page.getByRole('button', { name: 'Fertig' }).click();
  const row = page.locator('table tbody tr', { hasText: 'Uma UI' });
  await row.waitFor({ timeout: 10000 });
  check('invited user listed as pending', (await row.innerText()).includes('eingeladen'));
  await page.screenshot({ path: `${OUT}/users.png`, fullPage: true });

  // 3. The lead opens the invitation link, sets a password and is signed in.
  const ctx = await browser.newContext({ baseURL: BASE, locale: 'de-DE' });
  page = await ctx.newPage();
  watch(page);
  await page.goto(link.pathname + link.search);
  await page.getByRole('heading', { name: 'Einladung annehmen' }).waitFor({ timeout: 10000 });
  const leadPassword = `uma-${id}-passphrase`;
  await page.getByLabel('Neues Passwort').fill(leadPassword);
  await page.getByLabel('Passwort wiederholen').fill(leadPassword);
  await page.getByRole('button', { name: 'Passwort setzen und anmelden' }).click();
  await page.getByRole('button', { name: 'Abmelden' }).waitFor({ timeout: 15000 });
  check('invitation accepted, lead signed in', true);

  // Test data via REST: spec with two requirements, approved by a second human, one task.
  const reviewerCtx = await browser.newContext({ baseURL: BASE });
  const revInvite = await api(adminCtx, 'POST', '/api/v1/admin/users', {
    email: `ui-rev-${id}@e2e.example.test`,
    displayName: 'Rita Review',
  });
  const reviewer = await api(reviewerCtx, 'POST', '/auth/password/set', {
    token: new URL(revInvite.link.url).searchParams.get('token'),
    password: `rita-${id}-passphrase`,
  });
  await api(ctx, 'POST', '/api/v1/projects', { key, name: 'UI smoke' });
  await api(ctx, 'PUT', `${P}/members/${reviewer.id}`, { role: 'maintainer' });
  await api(ctx, 'POST', `${P}/specs`, {
    title: 'Login',
    content: {
      context: 'Users sign in.',
      requirements: [
        { priority: 'must', text: 'Users sign in with SSO.', criteria: [{ text: 'SSO works.' }] },
        { priority: 'should', text: 'Users sign out.', criteria: [{ text: 'Sign-out works.' }] },
      ],
    },
  });
  const sub = await api(ctx, 'POST', `${P}/specs/SPEC-1/revisions/1/submit`, {}, 1);
  await api(reviewerCtx, 'POST', `${P}/specs/SPEC-1/revisions/1/approve`, {}, sub.revision.version);
  await api(ctx, 'POST', `${P}/plans`, { spec: 'SPEC-1', title: 'Build login' });
  await api(ctx, 'POST', `${P}/plans/PLAN-1/tasks`, {
    title: 'SSO',
    description: 'Implement REQ-1.1.',
    requirements: ['REQ-1.1'],
    criteria: ['AC-1.1.1'],
  });

  // 2. Open the spec from the project page.
  await page.goto(`/projects/${key}`);
  await page.getByRole('link', { name: 'Login', exact: true }).click();
  await page.waitForURL(`**/projects/${key}/specs/SPEC-1**`);
  await page.getByText('Users sign in with SSO.').first().waitFor();
  check('open spec', true);

  // 3. "Verknüpfungen" panel of a requirement.
  await page.getByRole('button', { name: 'Verknüpfungen von REQ-1.1 anzeigen (l)' }).click();
  const panelTitle = page.getByRole('heading', { name: 'Verknüpfungen von REQ-1.1', exact: true });
  await panelTitle.waitFor({ timeout: 10000 });
  const panel = page.locator('[aria-labelledby="links-title"]');
  await panel.getByText('TASK-1').first().waitFor({ timeout: 10000 });
  check('Verknüpfungen panel of REQ-1.1 lists TASK-1', true);
  await page.screenshot({ path: `${OUT}/links-panel.png`, fullPage: true });

  // 4. Coverage tab shows the uncovered requirement.
  await page.goto(`/projects/${key}/specs/SPEC-1`);
  await page.getByRole('tab', { name: 'Abdeckung' }).click();
  const uncovered = page.locator('.cov-row-uncovered');
  await uncovered.first().waitFor({ timeout: 10000 });
  const uncoveredText = await uncovered.first().innerText();
  check(
    'coverage tab shows REQ-1.2 as uncovered',
    uncoveredText.includes('REQ-1.2') && uncoveredText.includes('nicht abgedeckt'),
    uncoveredText.replace(/\s+/g, ' ').slice(0, 120),
  );
  const coveredText = await page.locator('.cov-row-covered').first().innerText();
  check('coverage tab shows REQ-1.1 as covered', coveredText.includes('REQ-1.1'));
  await page.screenshot({ path: `${OUT}/coverage.png`, fullPage: true });

  // 5. Audit page lists entries.
  await page.goto(`/projects/${key}/audit`);
  await page.getByRole('heading', { name: 'Audit-Log' }).waitFor();
  const rows = page.locator('table tbody tr');
  await rows.first().waitFor({ timeout: 10000 });
  const n = await rows.count();
  const body = await page.evaluate(() => document.body.innerText);
  check('audit page lists entries', n >= 5 && body.includes('Uma UI'), `${n} rows`);
  await page.screenshot({ path: `${OUT}/audit.png`, fullPage: true });
} catch (err) {
  console.error(String(err?.stack || err));
  if (page) await page.screenshot({ path: `${OUT}/failure.png`, fullPage: true }).catch(() => {});
  process.exitCode = 1;
} finally {
  await browser.close();
}
console.log(
  `ui smoke: ${results.filter((r) => r.ok).length} checks passed, exit ${process.exitCode ?? 0}`,
);
