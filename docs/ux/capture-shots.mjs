/* global window, document */
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
const BASE = process.env.BASE || 'http://localhost:34000';
const OUT = process.env.OUT || 'ux-shots';
mkdirSync(OUT, { recursive: true });
const P = '/api/v1/projects/SPECHUB';
const H = { 'X-Requested-With': 'spechub', 'Content-Type': 'application/json' };
const log = (...a) => console.log(...a);
const browser = await chromium.launch();

async function login(email, name) {
  const ctx = await browser.newContext({ baseURL: BASE });
  const r = await ctx.request.post('/auth/dev-login', { headers: H, data: { email, displayName: name } });
  if (!r.ok()) throw new Error('login ' + r.status() + (await r.text()));
  return ctx;
}
async function call(ctx, method, url, data, ifm) {
  const headers = { ...H };
  if (ifm !== undefined) headers['If-Match'] = `"${ifm}"`;
  const opts = { method, headers };
  if (data !== undefined) opts.data = data;
  const r = await ctx.request.fetch(url, opts);
  const txt = await r.text();
  if (!r.ok()) { log('FAIL', method, url, r.status(), txt.slice(0, 400)); return null; }
  try { return txt ? JSON.parse(txt) : {}; } catch { return {}; }
}
const A = await login('lead@example.com', 'Lea Lead');
const B = await login('dev@example.com', 'Dirk Dev');

for (const spec of ['SPEC-1', 'SPEC-2']) {
  let v = await call(A, 'GET', `${P}/specs/${spec}/revisions/1`);
  if (v?.revision.status === 'draft') v = await call(A, 'POST', `${P}/specs/${spec}/revisions/1/submit`, {}, v.revision.version);
  if (v) v = await call(A, 'POST', `${P}/specs/${spec}/revisions/1/approve`, {}, v.revision.version);
  log(spec, v?.revision.status);
}
const rev1 = await call(A, 'GET', `${P}/specs/SPEC-1/revisions/1`);
writeFileSync(`${OUT}/spec1-r1.json`, JSON.stringify(rev1, null, 1));
const reqs = rev1.content.requirements;
const R = (k) => reqs.find((x) => x.key === k);
const ac = (k, i = 0) => R(k)?.criteria[i]?.key;

const plan = await call(A, 'POST', `${P}/plans`, { spec: 'SPEC-1', title: 'Rückverfolgbarkeit umsetzen', approach: 'Trace-Ansichten zuerst, dann Coverage.' });
log('plan', plan?.key);
const mk = async (title, requirements, criteria, dependsOn = []) =>
  call(A, 'POST', `${P}/plans/${plan.key}/tasks`, { title, description: 'Siehe verknüpfte Anforderungen.', requirements, criteria: criteria.filter(Boolean), dependsOn });
const t1 = await mk('Trace-Ansicht je Anforderung', ['REQ-1.12'], [ac('REQ-1.12'), ac('REQ-1.12', 1)]);
const t2 = await mk('Entscheidungen mit Anforderungen verknüpfen', ['REQ-1.8'], [ac('REQ-1.8')]);
const t3 = await mk('Stale-Markierung bei neuer Revision', ['REQ-1.11', 'REQ-1.9'], [ac('REQ-1.11')], [t1?.key].filter(Boolean));
const t4 = await mk('Volltextsuche über Specs und ADRs', ['REQ-1.21'], []);
const t5 = await mk('Import/Export Markdown', ['REQ-1.26'], [ac('REQ-1.26')]);
log('tasks', [t1, t2, t3, t4, t5].map((t) => t?.key));
await call(A, 'POST', `${P}/tasks/${t1.key}/claim`, {});
await call(A, 'POST', `${P}/tasks/${t1.key}/evidence`, { type: 'pr', url: 'https://git.example.org/spechub/pulls/42', label: 'PR #42 Trace-Panel' });
await call(A, 'POST', `${P}/tasks/${t1.key}/evidence`, { type: 'test_run', url: 'https://ci.example.org/runs/1337', label: 'CI-Lauf 1337' });
let t = await call(A, 'GET', `${P}/tasks/${t1.key}`);
t = await call(A, 'PATCH', `${P}/tasks/${t1.key}`, { status: 'in_review' }, t.version);
if (t) t = await call(A, 'PATCH', `${P}/tasks/${t1.key}`, { status: 'done' }, t.version);
log('t1', t?.status);
await call(A, 'POST', `${P}/tasks/${t2.key}/claim`, {});
await call(A, 'POST', `${P}/tasks/${t2.key}/evidence`, { type: 'commit', url: 'https://git.example.org/spechub/commit/abc123', label: null });
await call(A, 'POST', `${P}/tasks/${t4.key}/claim`, {});

// r2 by B: change REQ-1.8 text, drop REQ-1.26 => stale tasks
let d = await call(B, 'POST', `${P}/specs/SPEC-1/revisions`, {});
if (d) {
  const c = d.content;
  const newReqs = c.requirements
    .filter((x) => x.key !== 'REQ-1.26')
    .map((x) => ({ number: x.number, priority: x.priority, text: x.key === 'REQ-1.8' ? x.text + '\n\nEntscheidungen zeigen zusätzlich ihren Gültigkeitsbereich (Projekt/Spec).' : x.text, criteria: x.criteria.map((y) => ({ number: y.number, text: y.text })) }));
  const content = { context: c.context, goals: c.goals, nonGoals: c.nonGoals, constraints: c.constraints, openQuestions: c.openQuestions, requirements: newReqs };
  d = await call(B, 'PUT', `${P}/specs/SPEC-1/revisions/${d.revision.number}`, content, d.revision.version);
  if (d) d = await call(B, 'POST', `${P}/specs/SPEC-1/revisions/${d.revision.number}/submit`, {}, d.revision.version);
  if (d) d = await call(A, 'POST', `${P}/specs/SPEC-1/revisions/${d.revision.number}/approve`, {}, d.revision.version);
  log('r2', d?.revision.status);
}
const d3 = await call(B, 'POST', `${P}/specs/SPEC-1/revisions`, {});
log('r3', d3?.revision.number, d3?.revision.status);

const dumps = {
  specTrace: `${P}/specs/SPEC-1/trace`,
  reqTrace: `${P}/requirements/REQ-1.8/trace`,
  reqTrace26: `${P}/requirements/REQ-1.26/trace`,
  coverage: `${P}/specs/SPEC-1/coverage`,
  task: `${P}/tasks/${t2.key}`,
  taskTrace: `${P}/tasks/${t2.key}/trace`,
  task5: `${P}/tasks/${t5.key}`,
  plan: `${P}/plans/${plan.key}`,
  decisions: `${P}/decisions`,
  decision: `${P}/decisions/ADR-15`,
  search: `/api/v1/search?q=stale`,
  searchReq: `/api/v1/search?q=REQ-1.8`,
};
for (const [n, u] of Object.entries(dumps)) {
  const j = await call(A, 'GET', u);
  writeFileSync(`${OUT}/${n}.json`, JSON.stringify(j, null, 1));
}

async function shots(theme, w, h, suffix) {
  const page = await A.newPage();
  await page.addInitScript((th) => localStorage.setItem('spechub.theme', th), theme);
  await page.setViewportSize({ width: w, height: h });
  const go = async (name, url, after) => {
    try {
      await page.goto(BASE + url, { waitUntil: 'networkidle' });
      await page.waitForTimeout(400);
      if (after) await after();
      await page.waitForTimeout(300);
      await page.screenshot({ path: `${OUT}/${name}-${suffix}.png` });
      log('shot', name, suffix);
    } catch (e) { log('ERR', name, e.message); }
  };
  const S = '/projects/SPECHUB/specs/SPEC-1';
  await go('01-spec-top', S);
  await go('02-spec-req-trace', `${S}?req=REQ-1.8#REQ-1.8`);
  await go('03-spec-req-trace-12', `${S}?req=REQ-1.12#REQ-1.12`);
  await go('04-spec-coverage', `${S}?view=coverage`);
  await go('05-spec-draft-r3', `${S}?revision=3&req=REQ-1.8#REQ-1.8`);
  await go('06-decisions-tab', '/projects/SPECHUB?tab=decisions');
  await go('07-decision-adr15', '/projects/SPECHUB/decisions/ADR-15');
  await go('08-decision-adr15-bottom', '/projects/SPECHUB/decisions/ADR-15', async () => page.evaluate(() => window.scrollTo(0, document.body.scrollHeight)));
  await go('09-plans-tab', '/projects/SPECHUB?tab=plans');
  await go('10-plan', `/projects/SPECHUB/plans/${plan.key}`);
  await go('11-task-stale', `/projects/SPECHUB/tasks/${t2.key}`);
  await go('12-task-stale-bottom', `/projects/SPECHUB/tasks/${t2.key}`, async () => page.evaluate(() => window.scrollTo(0, document.body.scrollHeight)));
  await go('13-task-removed-req', `/projects/SPECHUB/tasks/${t5.key}`);
  await go('14-search', '/projects/SPECHUB', async () => {
    const box = page.getByRole('combobox');
    await box.click(); await box.fill('Entscheidung'); await page.waitForTimeout(1200);
  });
  await go('15-search-req', '/projects/SPECHUB', async () => {
    const box = page.getByRole('combobox');
    await box.click(); await box.fill('REQ-1.8'); await page.waitForTimeout(1200);
  });
  await go('16-adr-project-scope', '/projects/SPECHUB/decisions/ADR-5');
  await page.close();
}
await shots('light', 1600, 1000, 'light-1600');
await shots('dark', 1280, 900, 'dark-1280');
{
  const page = await A.newPage();
  await page.addInitScript(() => localStorage.setItem('spechub.theme', 'light'));
  await page.setViewportSize({ width: 1280, height: 900 });
  for (const [n, u] of [['20-full-spec', '/projects/SPECHUB/specs/SPEC-1?req=REQ-1.8'], ['21-full-decision', '/projects/SPECHUB/decisions/ADR-15'], ['22-full-task', `/projects/SPECHUB/tasks/${t2.key}`], ['23-full-coverage', '/projects/SPECHUB/specs/SPEC-1?view=coverage'], ['24-full-plan', `/projects/SPECHUB/plans/${plan.key}`], ['25-full-decisions-tab', '/projects/SPECHUB?tab=decisions']]) {
    try {
      await page.goto(BASE + u, { waitUntil: 'networkidle' }); await page.waitForTimeout(500);
      await page.screenshot({ path: `${OUT}/${n}-light-1280.png`, fullPage: true });
      log('shot', n);
    } catch (e) { log('ERR', n, e.message); }
  }
}
await browser.close();
