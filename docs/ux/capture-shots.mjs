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
  const r = await ctx.request.post('/auth/dev-login', {
    headers: H,
    data: { email, displayName: name },
  });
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
  if (!r.ok()) {
    log('FAIL', method, url, r.status(), txt.slice(0, 400));
    return null;
  }
  try {
    return txt ? JSON.parse(txt) : {};
  } catch {
    return {};
  }
}
const A = await login('lead@example.com', 'Lea Lead');
const B = await login('dev@example.com', 'Dirk Dev');

for (const spec of ['SPEC-1', 'SPEC-2']) {
  let v = await call(A, 'GET', `${P}/specs/${spec}/revisions/1`);
  if (v?.revision.status === 'draft')
    v = await call(A, 'POST', `${P}/specs/${spec}/revisions/1/submit`, {}, v.revision.version);
  if (v)
    v = await call(A, 'POST', `${P}/specs/${spec}/revisions/1/approve`, {}, v.revision.version);
  log(spec, v?.revision.status);
}
const rev1 = await call(A, 'GET', `${P}/specs/SPEC-1/revisions/1`);
writeFileSync(`${OUT}/spec1-r1.json`, JSON.stringify(rev1, null, 1));
const reqs = rev1.content.requirements;
const R = (k) => reqs.find((x) => x.key === k);
const ac = (k, i = 0) => R(k)?.criteria[i]?.key;

const plan = await call(A, 'POST', `${P}/plans`, {
  spec: 'SPEC-1',
  title: 'Rückverfolgbarkeit umsetzen',
  approach: 'Trace-Ansichten zuerst, dann Coverage.',
});
log('plan', plan?.key);
const mk = async (title, requirements, criteria, dependsOn = []) =>
  call(A, 'POST', `${P}/plans/${plan.key}/tasks`, {
    title,
    description: 'Siehe verknüpfte Anforderungen.',
    requirements,
    criteria: criteria.filter(Boolean),
    dependsOn,
  });
const t1 = await mk(
  'Trace-Ansicht je Anforderung',
  ['REQ-1.12'],
  [ac('REQ-1.12'), ac('REQ-1.12', 1)],
);
const t2 = await mk('Entscheidungen mit Anforderungen verknüpfen', ['REQ-1.8'], [ac('REQ-1.8')]);
const t3 = await mk(
  'Stale-Markierung bei neuer Revision',
  ['REQ-1.11', 'REQ-1.9'],
  [ac('REQ-1.11')],
  [t1?.key].filter(Boolean),
);
const t4 = await mk('Volltextsuche über Specs und ADRs', ['REQ-1.21'], []);
const t5 = await mk('Import/Export Markdown', ['REQ-1.26'], [ac('REQ-1.26')]);
log(
  'tasks',
  [t1, t2, t3, t4, t5].map((t) => t?.key),
);
await call(A, 'POST', `${P}/tasks/${t1.key}/claim`, {});
await call(A, 'POST', `${P}/tasks/${t1.key}/evidence`, {
  type: 'pr',
  url: 'https://git.example.org/spechub/pulls/42',
  label: 'PR #42 Trace-Panel',
});
await call(A, 'POST', `${P}/tasks/${t1.key}/evidence`, {
  type: 'test_run',
  url: 'https://ci.example.org/runs/1337',
  label: 'CI-Lauf 1337',
});
let t = await call(A, 'GET', `${P}/tasks/${t1.key}`);
t = await call(A, 'PATCH', `${P}/tasks/${t1.key}`, { status: 'in_review' }, t.version);
if (t) t = await call(A, 'PATCH', `${P}/tasks/${t1.key}`, { status: 'done' }, t.version);
log('t1', t?.status);
await call(A, 'POST', `${P}/tasks/${t2.key}/claim`, {});
await call(A, 'POST', `${P}/tasks/${t2.key}/evidence`, {
  type: 'commit',
  url: 'https://git.example.org/spechub/commit/abc123',
  label: null,
});
await call(A, 'POST', `${P}/tasks/${t4.key}/claim`, {});

// r2 by B: change REQ-1.8 text, drop REQ-1.26 => stale tasks
let d = await call(B, 'POST', `${P}/specs/SPEC-1/revisions`, {});
if (d) {
  const c = d.content;
  const newReqs = c.requirements
    .filter((x) => x.key !== 'REQ-1.26')
    .map((x) => ({
      number: x.number,
      priority: x.priority,
      text:
        x.key === 'REQ-1.8'
          ? x.text + '\n\nEntscheidungen zeigen zusätzlich ihren Gültigkeitsbereich (Projekt/Spec).'
          : x.text,
      criteria: x.criteria.map((y) => ({ number: y.number, text: y.text })),
    }));
  const content = {
    context: c.context,
    goals: c.goals,
    nonGoals: c.nonGoals,
    constraints: c.constraints,
    openQuestions: c.openQuestions,
    requirements: newReqs,
  };
  d = await call(
    B,
    'PUT',
    `${P}/specs/SPEC-1/revisions/${d.revision.number}`,
    content,
    d.revision.version,
  );
  if (d)
    d = await call(
      B,
      'POST',
      `${P}/specs/SPEC-1/revisions/${d.revision.number}/submit`,
      {},
      d.revision.version,
    );
  if (d)
    d = await call(
      A,
      'POST',
      `${P}/specs/SPEC-1/revisions/${d.revision.number}/approve`,
      {},
      d.revision.version,
    );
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
    } catch (e) {
      log('ERR', name, e.message);
    }
  };
  const S = '/projects/SPECHUB/specs/SPEC-1';
  await go('01-spec-top', S);
  await go('02-spec-req-trace', `${S}?req=REQ-1.8#REQ-1.8`);
  await go('03-spec-req-trace-12', `${S}?req=REQ-1.12#REQ-1.12`);
  await go('04-spec-coverage', `${S}?view=coverage`);
  await go('05-spec-draft-r3', `${S}?revision=3&req=REQ-1.8#REQ-1.8`);
  await go('06-decisions-tab', '/projects/SPECHUB?tab=decisions');
  await go('07-decision-adr15', '/projects/SPECHUB/decisions/ADR-15');
  await go('08-decision-adr15-bottom', '/projects/SPECHUB/decisions/ADR-15', async () =>
    page.evaluate(() => window.scrollTo(0, document.body.scrollHeight)),
  );
  await go('09-plans-tab', '/projects/SPECHUB?tab=plans');
  await go('10-plan', `/projects/SPECHUB/plans/${plan.key}`);
  await go('11-task-stale', `/projects/SPECHUB/tasks/${t2.key}`);
  await go('12-task-stale-bottom', `/projects/SPECHUB/tasks/${t2.key}`, async () =>
    page.evaluate(() => window.scrollTo(0, document.body.scrollHeight)),
  );
  await go('13-task-removed-req', `/projects/SPECHUB/tasks/${t5.key}`);
  await go('14-search', '/projects/SPECHUB', async () => {
    const box = page.getByRole('combobox');
    await box.click();
    await box.fill('Entscheidung');
    await page.waitForTimeout(1200);
  });
  await go('15-search-req', '/projects/SPECHUB', async () => {
    const box = page.getByRole('combobox');
    await box.click();
    await box.fill('REQ-1.8');
    await page.waitForTimeout(1200);
  });
  await go('16-adr-project-scope', '/projects/SPECHUB/decisions/ADR-5');
  await page.close();
}
if (!process.env.ONLY_AFTER) {
  await shots('light', 1600, 1000, 'light-1600');
  await shots('dark', 1280, 900, 'dark-1280');
}
{
  const page = await A.newPage();
  await page.addInitScript(() => localStorage.setItem('spechub.theme', 'light'));
  await page.setViewportSize({ width: 1280, height: 900 });
  for (const [n, u] of [
    ['20-full-spec', '/projects/SPECHUB/specs/SPEC-1?req=REQ-1.8'],
    ['21-full-decision', '/projects/SPECHUB/decisions/ADR-15'],
    ['22-full-task', `/projects/SPECHUB/tasks/${t2.key}`],
    ['23-full-coverage', '/projects/SPECHUB/specs/SPEC-1?view=coverage'],
    ['24-full-plan', `/projects/SPECHUB/plans/${plan.key}`],
    ['25-full-decisions-tab', '/projects/SPECHUB?tab=decisions'],
  ]) {
    try {
      await page.goto(BASE + u, { waitUntil: 'networkidle' });
      await page.waitForTimeout(500);
      await page.screenshot({ path: `${OUT}/${n}-light-1280.png`, fullPage: true });
      log('shot', n);
    } catch (e) {
      log('ERR', n, e.message);
    }
  }
}
// After the traceability UX round (docs/ux/traceability-ux.md, "Implementation notes"):
// screenshots of the new views plus checks mirroring the P1 acceptance criteria.
if (process.env.AFTER) {
  const check = (name, ok, detail = '') => log(ok ? 'PASS' : 'FAIL', name, detail);
  const S = '/projects/SPECHUB/specs/SPEC-1';
  const open = async (theme, w, h) => {
    const page = await A.newPage();
    await page.addInitScript((th) => localStorage.setItem('spechub.theme', th), theme);
    await page.setViewportSize({ width: w, height: h });
    return page;
  };
  const snap = async (page, name) => {
    await page.waitForTimeout(350);
    await page.screenshot({ path: `${OUT}/after-${name}.png` });
    log('shot', `after-${name}`);
  };
  const go = async (page, url) => {
    await page.goto(BASE + url, { waitUntil: 'networkidle' });
    await page.waitForTimeout(400);
  };
  for (const [theme, w, h] of [
    ['light', 1600, 1000],
    ['dark', 1280, 900],
  ]) {
    const page = await open(theme, w, h);
    const sfx = `${theme}-${w}`;
    try {
      await go(page, S);
      await snap(page, `01-spec-top-${sfx}`);
      // P1.2: click REQ-1.11 after scrolling there; the panel is in view next to it.
      await page.locator('#REQ-1\\.11').scrollIntoViewIfNeeded();
      await page.locator('#REQ-1\\.11 button.req-key').click();
      await page.waitForSelector('.links-panel .lp-section');
      await page.waitForTimeout(500);
      const panel = await page.locator('.links-panel').boundingBox();
      const reqBox = await page.locator('#REQ-1\\.11').boundingBox();
      check(
        `panel visible next to REQ-1.11 (${sfx})`,
        panel && reqBox && panel.y >= 0 && panel.y < h && reqBox.y < h && reqBox.y + 20 > 0,
        JSON.stringify({ panel: panel?.y, req: reqBox?.y }),
      );
      await snap(page, `02-spec-req-1.11-${sfx}`);
      await page
        .locator('#REQ-1\\.11 h3')
        .click({ position: { x: 300, y: 5 } })
        .catch(() => {});
      await page.keyboard.press('Escape');
      await page.waitForTimeout(300);
      const focused = await page.evaluate(
        () => document.activeElement?.closest('.requirement')?.id ?? null,
      );
      check(
        `Esc closes panel and focuses REQ-1.11 (${sfx})`,
        focused === 'REQ-1.11' && (await page.locator('.links-panel').count()) === 0,
        String(focused),
      );
      await go(page, `${S}?req=REQ-1.12#REQ-1.12`);
      const ev = await page.locator('.links-panel .lp-evidence li').count();
      check(`REQ-1.12 lists 2 evidence entries (${sfx})`, ev === 2, String(ev));
      await snap(page, `03-spec-req-1.12-${sfx}`);
      await go(page, `${S}?revision=3&req=REQ-1.8#REQ-1.8`);
      const mismatch = await page.locator('.lp-mismatch').count();
      check(`draft r3 shows the revision mismatch line (${sfx})`, mismatch === 1);
      await snap(page, `05-spec-draft-r3-${sfx}`);
      await go(page, `${S}#REQ-1.8`);
      const top = await page.locator('#REQ-1\\.8 h3').boundingBox();
      const bar = await page.locator('.topbar').boundingBox();
      check(
        `hash navigation shows REQ-1.8 below the top bar (${sfx})`,
        top && bar && top.y >= bar.height,
        JSON.stringify({ top: top?.y, bar: bar?.height }),
      );
      await go(page, S);
      await page.locator('#REQ-1\\.1 button.req-key').focus();
      await page.locator('#REQ-1\\.1 button.req-key').blur();
      await page.locator('h1').click();
      for (let i = 0; i < 3; i++) await page.keyboard.press('j');
      await page.keyboard.press('l');
      await page.waitForTimeout(600);
      const third = await page.locator('.spec-content .requirement').nth(2).getAttribute('id');
      const title = await page.locator('#links-title').textContent();
      check(
        `j j j l opens the panel of the third requirement (${sfx})`,
        title?.includes(third),
        `${third} / ${title}`,
      );
      await page.keyboard.press('?');
      await page.waitForTimeout(300);
      const help = await page.locator('dialog').textContent();
      check(
        `shortcut overlay lists j, J and l (${sfx})`,
        help.includes('Nächste Anforderung') &&
          help.includes('Vorherige Anforderung') &&
          help.includes('Verknüpfungen ein-/ausblenden'),
      );
      await snap(page, `09-shortcuts-${sfx}`);
      await page.keyboard.press('Escape');
      await go(page, `${S}?req=REQ-1.26#orphans`);
      await snap(page, `04-spec-orphans-${sfx}`);
      await go(page, '/projects/SPECHUB?tab=decisions');
      await snap(page, `06-decisions-tab-${sfx}`);
      await go(page, '/projects/SPECHUB/decisions/ADR-15');
      await snap(page, `07-decision-adr15-${sfx}`);
      await go(page, '/projects/SPECHUB/decisions/ADR-5');
      const removedChip = await page.locator('.affects .ref-removed').count();
      check(`ADR-5 shows REQ-1.26 as removed (${sfx})`, removedChip >= 1, String(removedChip));
      await snap(page, `16-adr5-${sfx}`);
      await go(page, `/projects/SPECHUB/plans/${plan.key}`);
      const boardChips = await page.locator('.task-card .ref-req').count();
      check(`plan board shows REQ chips (${sfx})`, boardChips >= 5, String(boardChips));
      await snap(page, `10-plan-${sfx}`);
      await go(page, `/projects/SPECHUB/tasks/${t2.key}`);
      await page.evaluate(() => document.getElementById('task-links')?.scrollIntoView());
      const pw = await page.locator('.task-links .lp-group summary').first().textContent();
      check(`TASK-2 shows project-wide decisions (${sfx})`, /\(\d+\)/.test(pw ?? ''), pw ?? '');
      await snap(page, `11-task2-links-${sfx}`);
      await go(page, `/projects/SPECHUB/tasks/${t5.key}`);
      const rm = await page.locator('.requirement.is-removed').count();
      check(`TASK-5 marks REQ-1.26 removed (${sfx})`, rm === 1);
      await snap(page, `13-task-removed-req-${sfx}`);
      for (const [q, name] of [
        ['REQ-1.8', '15-search-req'],
        ['adr-15', '17-search-adr'],
        ['AC-1.8.2', '18-search-ac'],
      ]) {
        await go(page, '/projects/SPECHUB');
        const box = page.getByRole('combobox');
        await box.click();
        await box.fill(q);
        await page.waitForTimeout(1300);
        const first = await page.locator('.search-hit').first().textContent();
        check(
          `search ${q}: first hit is the key (${sfx})`,
          first?.toUpperCase().includes(q.toUpperCase()),
          first ?? '',
        );
        await snap(page, `${name}-${sfx}`);
        if (q === 'REQ-1.8') {
          await page.keyboard.press('Enter');
          await page.waitForTimeout(900);
          check(
            `search REQ-1.8 + Enter opens the panel (${sfx})`,
            page.url().includes('req=REQ-1.8') &&
              (await page.locator('.links-panel').count()) === 1,
            page.url(),
          );
        }
      }
      await go(page, `${S}?req=REQ-1.14#REQ-1.14`);
      const chip = page.locator('#REQ-1\\.14 .req-strip a.ref-adr').first();
      if ((await chip.count()) > 0) {
        await chip.focus();
        await page.waitForTimeout(900);
        const peek = await page.locator('[role=tooltip]').count();
        check(`peek on focus (${sfx})`, peek === 1);
        await snap(page, `08-peek-${sfx}`);
        await page.keyboard.press('Escape');
        await page.waitForTimeout(200);
        check(`Esc hides peek (${sfx})`, (await page.locator('[role=tooltip]').count()) === 0);
      }
    } catch (e) {
      log('ERR', sfx, e.message);
    }
    await page.close();
  }
  {
    const page = await open('light', 1024, 800);
    try {
      await go(page, `${S}?req=REQ-1.8#REQ-1.8`);
      const role = await page.locator('.links-panel').getAttribute('role');
      check('1024 px: panel is a drawer', role === 'dialog', String(role));
      await snap(page, '12-drawer-light-1024');
    } catch (e) {
      log('ERR', 'drawer', e.message);
    }
    await page.close();
  }
  {
    const page = await open('light', 1280, 900);
    for (const [n, u] of [
      ['20-full-spec', `${S}?req=REQ-1.8`],
      ['21-full-decision', '/projects/SPECHUB/decisions/ADR-15'],
      ['22-full-task', `/projects/SPECHUB/tasks/${t2.key}`],
      ['23-full-coverage', `${S}?view=coverage`],
    ]) {
      try {
        await go(page, u);
        await page.screenshot({ path: `${OUT}/after-${n}-light-1280.png`, fullPage: true });
        log('shot', n);
      } catch (e) {
        log('ERR', n, e.message);
      }
    }
    await page.close();
  }
}
await browser.close();
