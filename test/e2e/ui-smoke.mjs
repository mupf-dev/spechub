/* global document */
// UI smoke test of the core human flow (T-6.5) against a running stack (BASE, default
// http://localhost:3000). Runs in mcr.microsoft.com/playwright:v1.65.2-noble; see
// scripts/e2e-compose.sh. Test data is set up via REST; the checks go through the web UI:
// login form, spec page, "Verknüpfungen" panel of a requirement, coverage tab with an
// uncovered requirement, audit page with entries. Exit code != 0 on any failed check.
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';

const BASE = (process.env.BASE || 'http://localhost:3000').replace(/\/$/, '');
const OUT = process.env.OUT || 'ui-smoke-shots';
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

  // 1. Login through the UI form (dev login).
  const ctx = await browser.newContext({ baseURL: BASE, locale: 'de-DE' });
  page = await ctx.newPage();
  page.on('pageerror', (e) => console.log(`browser error: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning')
      console.log(`browser ${m.type()}: ${m.text()}`);
  });
  page.on('requestfailed', (r) =>
    console.log(`request failed: ${r.url()} ${r.failure()?.errorText}`),
  );
  await page.goto('/');
  const devForm = page.locator('form', { hasText: 'Entwicklungs-Anmeldung' });
  await devForm.getByLabel('E-Mail').fill(`ui-lead-${id}@e2e.example.test`);
  await devForm.getByLabel('Name').fill('Uma UI');
  await devForm.getByRole('button', { name: 'Anmelden' }).click();
  await page.getByRole('button', { name: 'Abmelden' }).waitFor({ timeout: 15000 });
  check('login via dev-login form', true);

  // Test data via REST: spec with two requirements, approved by a second human, one task.
  const reviewerCtx = await browser.newContext({ baseURL: BASE });
  const reviewer = await api(reviewerCtx, 'POST', '/auth/dev-login', {
    email: `ui-rev-${id}@e2e.example.test`,
    displayName: 'Rita Review',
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
