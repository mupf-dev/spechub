import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  call,
  createTestAgent,
  devLogin,
  expectProblem,
  makeApp,
  projectKey,
  uid,
  type Session,
  type TestAgent,
} from './helpers.ts';

/** REST for compliance in projects, milestone 2 (docs/contracts/phase7.md). */
let app: FastifyInstance;
let admin: Session;
let cm: Session;
let cm2: Session;
let owner: Session;
let maintainer: Session;
let contributor: Session;
let reader: Session;
let bot: TestAgent;
let readBot: TestAgent;
const adminEmail = `compadmin-${uid()}@example.test`;
const K = `K${randomBytes(4).toString('hex').toUpperCase()}`;
const P = projectKey();
const base = `/api/v1/projects/${P}`;

async function loginAdmin(): Promise<Session> {
  const res = await app.inject({
    method: 'POST',
    url: '/auth/dev-login',
    headers: { 'x-requested-with': 'spechub', 'content-type': 'application/json' },
    payload: JSON.stringify({ email: adminEmail, displayName: 'Comp Admin' }),
  });
  const c = res.cookies.find((x) => x.name === 'spechub_session')!;
  return {
    cookie: `spechub_session=${c.value}`,
    token: c.value,
    id: res.json().id,
    email: adminEmail,
    displayName: 'Comp Admin',
  };
}

const asAgent = (a: TestAgent, method: 'GET' | 'POST' | 'PUT', url: string, body?: unknown) =>
  app.inject({
    method,
    url,
    headers: { ...a.headers, 'content-type': 'application/json', accept: 'application/json' },
    ...(method !== 'GET' && { payload: JSON.stringify(body ?? {}) }),
  });

async function ok(res: Awaited<ReturnType<typeof call>>, status = 200) {
  if (res.statusCode !== status)
    throw new Error(`expected ${status}, got ${res.statusCode} ${res.body}`);
  return res.json();
}

beforeAll(async () => {
  ({ app } = await makeApp({ BOOTSTRAP_ADMIN_EMAIL: adminEmail }));
  admin = await loginAdmin();
  cm = await devLogin(app, 'Clara');
  cm2 = await devLogin(app, 'Conny');
  owner = await devLogin(app, 'Olga');
  maintainer = await devLogin(app, 'Maria');
  contributor = await devLogin(app, 'Carl');
  reader = await devLogin(app, 'Rita');
  for (const s of [cm, cm2]) {
    await ok(await call(app, admin, 'PUT', `/api/v1/workspace/roles/${s.id}/compliance_manager`));
  }
  const settings = await call(app, admin, 'GET', '/api/v1/workspace/settings');
  await ok(
    await call(app, admin, 'PATCH', '/api/v1/workspace/settings', {
      body: {
        catalogApprovalMode: 'team',
        catalogChatDecisions: 'confirm',
        catalogRequiredApprovals: 1,
      },
      ifMatch: settings.headers.etag as string,
    }),
  );
  // Catalog K revision 1 approved.
  await ok(
    await call(app, cm, 'POST', '/api/v1/catalogs', { body: { key: K, title: 'Policy' } }),
    201,
  );
  await ok(
    await call(app, cm, 'POST', `/api/v1/catalogs/${K}/revisions`, {
      body: {
        document: {
          groups: [
            {
              id: 'ORG',
              title: 'Organisation',
              controls: [
                { id: 'ORG.1', title: 'Hosting', statement: 'Host on the company forge.' },
                { id: 'Art.13', title: 'Transparency', statement: 'Inform users.' },
                { id: 'ac-2.1', title: 'Accounts', statement: 'Manage accounts.' },
              ],
            },
          ],
        },
      },
    }),
    201,
  );
  await ok(await call(app, cm, 'POST', `/api/v1/catalogs/${K}/revisions/1/submit`, { ifMatch: 1 }));
  await ok(
    await call(app, cm2, 'POST', `/api/v1/catalogs/${K}/revisions/1/approve`, { ifMatch: 2 }),
  );
  // Project with SPEC-1 (REQ-1.1) approved.
  await ok(
    await call(app, owner, 'POST', '/api/v1/projects', { body: { key: P, name: 'Shop' } }),
    201,
  );
  for (const [s, role] of [
    [maintainer, 'maintainer'],
    [contributor, 'contributor'],
    [reader, 'reader'],
    [cm, 'reader'],
  ] as const) {
    await call(app, owner, 'PUT', `${base}/members/${s.id}`, { body: { role } });
  }
  await ok(
    await call(app, contributor, 'POST', `${base}/specs`, {
      body: {
        title: 'Checkout',
        content: { requirements: [{ priority: 'must', text: 'Pay by card' }] },
      },
    }),
    201,
  );
  await ok(
    await call(app, contributor, 'POST', `${base}/specs/SPEC-1/revisions/1/submit`, { ifMatch: 1 }),
  );
  await ok(
    await call(app, owner, 'POST', `${base}/specs/SPEC-1/revisions/1/approve`, { ifMatch: 2 }),
  );
  bot = await createTestAgent(app, owner, P, 'propose', 'mapper');
  readBot = await createTestAgent(app, owner, P, 'read', 'reader-bot');
});

afterAll(async () => {
  await app.close();
});

describe('subscriptions over REST', () => {
  it('subscribes, reads with ETag, refuses contributors and agents', async () => {
    expectProblem(
      await call(app, contributor, 'POST', `${base}/subscriptions`, {
        body: { catalog: K, revision: 1 },
      }),
      403,
      'FORBIDDEN',
    );
    const agentTry = await asAgent(bot, 'POST', `${base}/subscriptions`, {
      catalog: K,
      revision: 1,
    });
    expect(expectProblem(agentTry, 403, 'FORBIDDEN').hint).toMatch(/propose_mapping/);
    const s = await call(app, maintainer, 'POST', `${base}/subscriptions`, {
      body: { catalog: K, revision: 1 },
    });
    expect(s.statusCode).toBe(201);
    expect(s.headers.etag).toBe('"1"');
    expect(s.json()).toMatchObject({ key: `SUB-${K}`, revision: 1, controlCount: 3 });
    const list = await ok(await call(app, reader, 'GET', `${base}/subscriptions`));
    expect(list).toEqual({ items: [expect.objectContaining({ catalog: K })], nextCursor: null });
    const one = await call(app, reader, 'GET', `${base}/subscriptions/${K}`);
    expect(one.headers.etag).toBe('"1"');
    expectProblem(
      await call(app, maintainer, 'PATCH', `${base}/subscriptions/${K}`, {
        body: { selection: { all: true } },
      }),
      428,
      'PRECONDITION_REQUIRED',
    );
  });
});

describe('controls and applicability over REST', () => {
  it('maps a control (URL-encoded ID), lists controls with filters and shows the trace', async () => {
    const url = `${base}/controls/${K}/${encodeURIComponent('ac-2.1')}/applicability`;
    expectProblem(
      await call(app, maintainer, 'PUT', url, { body: { status: 'not_applicable' } }),
      400,
      'VALIDATION_FAILED',
    );
    const a = await call(app, maintainer, 'PUT', url, {
      body: { status: 'applicable', requirements: ['REQ-1.1'] },
    });
    expect(a.statusCode).toBe(200);
    expect(a.headers.etag).toBe('"1"');
    expectProblem(
      await call(app, maintainer, 'PUT', url, { body: { status: 'applicable', scope: 'project' } }),
      428,
      'PRECONDITION_REQUIRED',
    );
    const list = await ok(
      await asAgent(
        readBot,
        'GET',
        `${base}/controls?status=mapped_uncovered,unmapped&catalog=${K}`,
      ),
    );
    expect(list.items.map((c: { id: string; status: string }) => [c.id, c.status])).toEqual([
      ['ORG.1', 'unmapped'],
      ['Art.13', 'unmapped'],
      ['ac-2.1', 'mapped_uncovered'],
    ]);
    const filtered = await ok(
      await call(app, reader, 'GET', `${base}/controls?requirement=REQ-1.1`),
    );
    expect(filtered.items).toHaveLength(1);
    const trace = await ok(await call(app, reader, 'GET', `${base}/requirements/REQ-1.1/trace`));
    expect(trace.controls).toEqual([expect.objectContaining({ catalog: K, id: 'ac-2.1' })]);
    const c = await ok(
      await asAgent(readBot, 'GET', `/api/v1/catalogs/${K}/controls/ac-2.1?project=${P}`),
    );
    expect(c.project).toMatchObject({ key: P, applicability: { requirements: ['REQ-1.1'] } });
  });

  it('AC-2.13.3: an agent cannot approve a deviation; humans follow deviationApproval', async () => {
    const url = `${base}/controls/${K}/Art.13`;
    const deadline = new Date(Date.now() + 90 * 86_400_000).toISOString().slice(0, 10);
    const d = await call(app, maintainer, 'PUT', `${url}/applicability`, {
      body: {
        status: 'deviation',
        justification: 'Vendor fix pending.',
        deviation: { owner: maintainer.id, deadline },
      },
    });
    expect(d.json()).toMatchObject({
      deviation: { state: 'proposed', owner: { userId: maintainer.id } },
    });
    const agentTry = await asAgent(bot, 'POST', `${url}/approve-deviation`);
    expect(expectProblem(agentTry, 403, 'HUMAN_APPROVAL_REQUIRED').hint).toMatch(/human/);
    // Owner may not approve own deviation in team mode; compliance_manager mode lets cm approve.
    expectProblem(
      await call(app, maintainer, 'POST', `${url}/approve-deviation`, { ifMatch: 1 }),
      403,
      'FORBIDDEN',
    );
    const proj = await call(app, owner, 'GET', base);
    const patched = await call(app, owner, 'PATCH', base, {
      body: { deviationApproval: 'compliance_manager', deviationReminderDays: 7 },
      ifMatch: proj.headers.etag as string,
    });
    expect(patched.json()).toMatchObject({
      deviationApproval: 'compliance_manager',
      deviationReminderDays: 7,
    });
    const approved = await call(app, cm, 'POST', `${url}/approve-deviation`, { ifMatch: 1 });
    expect(approved.statusCode).toBe(200);
    expect(approved.json().deviation).toMatchObject({ state: 'approved', approvedBy: ['Clara'] });
  });

  it('proposals: an agent proposes, a maintainer accepts or rejects', async () => {
    const p = await asAgent(bot, 'POST', `${base}/mapping-proposals`, {
      catalog: K,
      control: 'ORG.1',
      status: 'applicable',
      scope: 'project',
      note: 'Applies to all repositories.',
    });
    expect(p.statusCode).toBe(201);
    expect(p.json()).toMatchObject({
      state: 'open',
      proposedByKind: 'agent',
      proposedBy: 'mapper',
    });
    expectProblem(
      await asAgent(readBot, 'POST', `${base}/mapping-proposals`, {
        catalog: K,
        control: 'ORG.1',
        status: 'applicable',
        scope: 'project',
      }),
      403,
      'SCOPE_INSUFFICIENT',
    );
    const open = await ok(await call(app, reader, 'GET', `${base}/mapping-proposals?state=open`));
    expect(open.items).toHaveLength(1);
    expectProblem(
      await call(app, contributor, 'POST', `${base}/mapping-proposals/${p.json().id}/accept`),
      403,
      'FORBIDDEN',
    );
    const acc = await call(
      app,
      maintainer,
      'POST',
      `${base}/mapping-proposals/${p.json().id}/accept`,
    );
    expect(acc.json()).toMatchObject({ control: 'ORG.1', scope: 'project' });
    const q = await call(app, contributor, 'POST', `${base}/mapping-proposals`, {
      body: { catalog: K, control: 'ORG.1', status: 'not_applicable', justification: 'x' },
    });
    const rej = await call(
      app,
      maintainer,
      'POST',
      `${base}/mapping-proposals/${q.json().id}/reject`,
      {
        body: { reason: 'It applies.' },
      },
    );
    expect(rej.json()).toMatchObject({ state: 'rejected', reason: 'It applies.' });
  });

  it('coverage and the statement of applicability in all formats', async () => {
    const cov = await ok(await call(app, reader, 'GET', `${base}/compliance/coverage`));
    expect(cov.summary).toMatchObject({ total: 3, unmapped: 0, project_wide: 1, deviation: 1 });
    const csv = await call(app, reader, 'GET', `${base}/compliance/soa`);
    expect(csv.headers['content-type']).toMatch(/^text\/csv/);
    expect(csv.headers['content-disposition']).toMatch(/attachment; filename="soa-/);
    expect(csv.body.trimEnd().split('\r\n')).toHaveLength(4);
    const json = await call(app, reader, 'GET', `${base}/compliance/soa?format=json`);
    expect(json.headers['content-type']).toMatch(/^application\/json/);
    expect(json.json().catalogs[0].controls).toHaveLength(3);
    const md = await call(app, reader, 'GET', `${base}/compliance/soa?format=markdown`);
    expect(md.headers['content-type']).toMatch(/^text\/markdown/);
    expect(md.body).toContain(`# Statement of applicability – ${P}`);
    const oscal = await call(app, reader, 'GET', `${base}/compliance/soa?format=oscal`);
    expect(oscal.json()).toHaveProperty('component-definition');
    // The context bundle of the spec contains the controls section.
    const bundle = await asAgent(readBot, 'GET', `${base}/specs/SPEC-1/context?format=json`);
    // Mapped first, then project-wide; the deviation of Art.13 maps no requirement.
    expect(bundle.json().meta.controls).toEqual([`${K}/ac-2.1`, `${K}/ORG.1`]);
  });

  it('documents the compliance routes in OpenAPI', async () => {
    const doc = (await call(app, null, 'GET', '/api/v1/openapi.json')).json() as {
      paths: Record<string, Record<string, { tags?: string[] }>>;
    };
    expect(doc.paths['/api/v1/projects/{key}/compliance/soa']!.get!.tags).toEqual(['compliance']);
    expect(
      doc.paths['/api/v1/projects/{key}/controls/{catalog}/{control}/applicability']!.put,
    ).toBeDefined();
    for (const op of ['accept', 'reject'])
      expect(doc.paths[`/api/v1/projects/{key}/compliance/proposals/${op}`]!.post!.tags).toEqual([
        'compliance',
      ]);
  });

  it('REQ-2.18: bulk accept and reject of proposals with per-item results', async () => {
    const propose = async (control: string, body: Record<string, unknown>) =>
      (
        await asAgent(bot, 'POST', `${base}/mapping-proposals`, { catalog: K, control, ...body })
      ).json() as { id: string };
    const a = await propose('ORG.1', { status: 'applicable', scope: 'project' });
    const n = await propose('ac-2.1', { status: 'not_applicable', justification: 'SSO only.' });
    const r = await propose('Art.13', { status: 'not_applicable', justification: 'No users.' });
    const url = `${base}/compliance/proposals`;
    expectProblem(
      await call(app, contributor, 'POST', `${url}/accept`, { body: { ids: [a.id] } }),
      403,
      'FORBIDDEN',
    );
    expectProblem(await asAgent(bot, 'POST', `${url}/accept`, { ids: [a.id] }), 403, 'FORBIDDEN');
    expectProblem(
      await call(app, maintainer, 'POST', `${url}/accept`, { body: {} }),
      400,
      'VALIDATION_FAILED',
    );
    const rej = await ok(
      await call(app, maintainer, 'POST', `${url}/reject`, {
        body: { ids: [r.id], reason: 'Check again.' },
      }),
    );
    expect(rej).toMatchObject({ action: 'reject', succeeded: 1, failed: 0 });
    const acc = await ok(
      await call(app, maintainer, 'POST', `${url}/accept`, {
        body: { filter: { catalog: K, status: 'not_applicable' }, note: 'Bulk review.' },
      }),
    );
    expect(acc).toMatchObject({
      action: 'accept',
      requested: 1,
      succeeded: 1,
      byStatus: { not_applicable: 1 },
      items: [{ id: n.id, control: 'ac-2.1', outcome: 'accepted', error: null }],
    });
    const mixed = await ok(
      await call(app, maintainer, 'POST', `${url}/accept`, { body: { ids: [a.id, r.id] } }),
    );
    expect(mixed).toMatchObject({ succeeded: 1, failed: 1 });
    expect(mixed.items[1]).toMatchObject({
      id: r.id,
      outcome: 'failed',
      error: { code: 'INVALID_TRANSITION' },
    });
  });

  it('unsubscribing needs If-Match and keeps decisions archived', async () => {
    expectProblem(
      await call(app, maintainer, 'DELETE', `${base}/subscriptions/${K}`),
      428,
      'PRECONDITION_REQUIRED',
    );
    const del = await call(app, maintainer, 'DELETE', `${base}/subscriptions/${K}`, { ifMatch: 1 });
    expect(del.statusCode).toBe(204);
    expect((await ok(await call(app, reader, 'GET', `${base}/subscriptions`))).items).toEqual([]);
    const audit = await ok(await call(app, owner, 'GET', `${base}/audit?objectType=subscription`));
    expect(audit.items.map((e: { action: string }) => e.action)).toEqual(
      expect.arrayContaining(['subscription.created', 'subscription.removed']),
    );
  });
});
