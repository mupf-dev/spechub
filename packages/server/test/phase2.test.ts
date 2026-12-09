import { randomUUID } from 'node:crypto';
import { setAgentScopeResolver, type AgentActor } from '@spechub/core';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { call, devLogin, expectProblem, makeApp, projectKey, type Session } from './helpers.ts';

let app: FastifyInstance;
let alice: Session; // project admin
let bob: Session; // maintainer
let carl: Session; // contributor
let rita: Session; // reader
let key: string;

const bot: AgentActor = {
  kind: 'agent',
  agentId: randomUUID(),
  tokenId: randomUUID(),
  displayName: 'claude',
};
const AGENT = { authorization: 'Bearer test-agent' };

beforeAll(async () => {
  // Agents have no REST auth yet (phase 5); a test resolver stands in for bearer tokens.
  ({ app } = await makeApp(
    {},
    {
      authResolvers: [
        async (req) =>
          req.headers.authorization === AGENT.authorization ? { actor: bot, via: 'bearer' } : null,
      ],
    },
  ));
  alice = await devLogin(app, 'Alice');
  bob = await devLogin(app, 'Bob');
  carl = await devLogin(app, 'Carl');
  rita = await devLogin(app, 'Rita');
  setAgentScopeResolver(async (_db, agent) =>
    agent.agentId === bot.agentId ? 'propose' : undefined,
  );
});
afterAll(async () => {
  setAgentScopeResolver(null);
  await app.close();
});

beforeEach(async () => {
  key = projectKey();
  await call(app, alice, 'POST', '/api/v1/projects', { body: { key, name: 'Phase 2' } });
  for (const [s, role] of [
    [bob, 'maintainer'],
    [carl, 'contributor'],
    [rita, 'reader'],
  ] as const) {
    await call(app, alice, 'PUT', `/api/v1/projects/${key}/members/${s.id}`, { body: { role } });
  }
  const spec = await call(app, carl, 'POST', `/api/v1/projects/${key}/specs`, {
    body: {
      title: 'Checkout',
      content: {
        requirements: [
          { priority: 'must', text: 'Pay by card', criteria: [{ text: 'Given a card' }] },
          { priority: 'should', text: 'Pay by invoice' },
        ],
      },
    },
  });
  expect(spec.statusCode).toBe(201);
});

const decision = (over: Record<string, unknown> = {}) => ({
  title: 'Use provider A',
  context: 'We need card payments.',
  options: [{ name: 'A', description: 'Hosted', pros: ['cheap'], cons: ['lock-in'] }],
  decision: 'A.',
  consequences: '',
  specs: ['SPEC-1'],
  requirements: ['REQ-1.1'],
  ...over,
});

describe('decisions via REST', () => {
  it('propose, get with ETag, update (428/412), accept, reject, filters', async () => {
    const D = `/api/v1/projects/${key}/decisions`;
    const created = await call(app, carl, 'POST', D, { body: decision() });
    expect(created.statusCode).toBe(201);
    expect(created.headers.etag).toBe('"1"');
    expect(created.json()).toMatchObject({
      key: 'ADR-1',
      status: 'proposed',
      origin: { kind: 'human', actor: 'Carl', task: null },
    });
    expectProblem(
      await call(app, carl, 'POST', D, { body: decision({ scope: 'spec', specs: [] }) }),
      400,
      'VALIDATION_FAILED',
    );
    expectProblem(
      await call(app, carl, 'POST', D, { body: decision({ requirements: ['REQ-1.9'] }) }),
      400,
      'VALIDATION_FAILED',
    );
    expectProblem(await call(app, rita, 'POST', D, { body: decision() }), 403, 'FORBIDDEN');

    const got = await call(app, rita, 'GET', `${D}/ADR-1`);
    expect(got.headers.etag).toBe('"1"');
    expectProblem(await call(app, rita, 'GET', `${D}/ADR-9`), 404, 'NOT_FOUND');

    expectProblem(
      await call(app, carl, 'PUT', `${D}/ADR-1`, { body: decision({ title: 'x' }) }),
      428,
      'PRECONDITION_REQUIRED',
    );
    expectProblem(
      await call(app, carl, 'PUT', `${D}/ADR-1`, { body: decision({ title: 'x' }), ifMatch: 4 }),
      412,
      'VERSION_MISMATCH',
    );
    const put = await call(app, carl, 'PUT', `${D}/ADR-1`, {
      body: decision({ title: 'Provider A' }),
      ifMatch: 1,
    });
    expect(put.statusCode).toBe(200);
    expect(put.headers.etag).toBe('"2"');

    expectProblem(
      await call(app, carl, 'POST', `${D}/ADR-1/accept`, { ifMatch: 2 }),
      403,
      'FORBIDDEN',
    );
    expectProblem(await call(app, bob, 'POST', `${D}/ADR-1/accept`), 428, 'PRECONDITION_REQUIRED');
    const acc = await call(app, bob, 'POST', `${D}/ADR-1/accept`, { ifMatch: 2 });
    expect(acc.statusCode).toBe(200);
    expect(acc.json()).toMatchObject({ status: 'accepted', decider: 'Bob', version: 3 });
    expect(acc.headers.etag).toBe('"3"');

    await call(app, carl, 'POST', D, { body: decision({ title: 'B' }) });
    const rej = await call(app, bob, 'POST', `${D}/ADR-2/reject`, {
      body: { reason: 'No' },
      ifMatch: 1,
    });
    expect(rej.json()).toMatchObject({ status: 'rejected', rejectionReason: 'No' });
    // AC-1.7.2
    expectProblem(
      await call(app, bob, 'POST', `${D}/ADR-2/accept`, { ifMatch: 2 }),
      409,
      'INVALID_TRANSITION',
    );

    const list = await call(app, rita, 'GET', `${D}?status=accepted,rejected&spec=SPEC-1`);
    expect(list.json().nextCursor).toBeNull();
    expect(list.json().items.map((d: { key: string }) => d.key)).toEqual(['ADR-1', 'ADR-2']);
    expect(
      (await call(app, rita, 'GET', `${D}?status=rejected`))
        .json()
        .items.map((d: { key: string }) => d.key),
    ).toEqual(['ADR-2']);
    expect((await call(app, rita, 'GET', `${D}?requirement=REQ-1.2`)).json().items).toEqual([]);
    expectProblem(await call(app, rita, 'GET', `${D}?status=done`), 400, 'VALIDATION_FAILED');
  });

  it('AC-1.7.1: accept with supersedes links both decisions', async () => {
    const D = `/api/v1/projects/${key}/decisions`;
    await call(app, carl, 'POST', D, { body: decision({ title: 'A' }) });
    await call(app, bob, 'POST', `${D}/ADR-1/accept`, { ifMatch: 1 });
    await call(app, carl, 'POST', D, { body: decision({ title: 'B' }) });
    const b = await call(app, bob, 'POST', `${D}/ADR-2/accept`, {
      body: { supersedes: 'ADR-1' },
      ifMatch: 1,
    });
    expect(b.json()).toMatchObject({ status: 'accepted', supersedes: 'ADR-1' });
    expect((await call(app, rita, 'GET', `${D}/ADR-1`)).json()).toMatchObject({
      status: 'superseded',
      supersededBy: 'ADR-2',
    });
  });

  it('agents propose with task origin but cannot accept or reject (HUMAN_APPROVAL_REQUIRED)', async () => {
    const D = `/api/v1/projects/${key}/decisions`;
    const p = await call(app, null, 'POST', D, {
      headers: AGENT,
      body: decision({ originTask: 'TASK-3' }),
    });
    expect(p.statusCode).toBe(201);
    expect(p.json().origin).toEqual({ kind: 'agent', actor: 'claude', task: 'TASK-3' });
    for (const action of ['accept', 'reject']) {
      const res = await call(app, null, 'POST', `${D}/ADR-1/${action}`, {
        headers: AGENT,
        ifMatch: 1,
      });
      const prob = expectProblem(res, 403, 'HUMAN_APPROVAL_REQUIRED');
      expect(prob.hint).toBe(
        'A human maintainer must accept it; leave a comment or question instead.',
      );
    }
    expect((await call(app, rita, 'GET', `${D}/ADR-1`)).json().status).toBe('proposed');
  });

  it('links, trace in both directions, export and import as Markdown', async () => {
    const P = `/api/v1/projects/${key}`;
    await call(app, carl, 'POST', `${P}/decisions`, { body: decision() });
    const links = await call(app, carl, 'PUT', `${P}/decisions/ADR-1/links`, {
      body: { specs: ['SPEC-1'], requirements: ['REQ-1.1', 'REQ-1.2'] },
      ifMatch: 1,
    });
    expect(links.statusCode).toBe(200);
    expect(links.headers.etag).toBe('"2"');
    expectProblem(
      await call(app, carl, 'PUT', `${P}/decisions/ADR-1/links`, {
        body: { specs: [], requirements: [] },
      }),
      428,
      'PRECONDITION_REQUIRED',
    );

    const rt = await call(app, rita, 'GET', `${P}/requirements/REQ-1.2/trace`);
    expect(rt.statusCode).toBe(200);
    expect(rt.json()).toMatchObject({
      key: 'REQ-1.2',
      spec: 'SPEC-1',
      text: 'Pay by invoice',
      criteria: [],
      decisions: [{ key: 'ADR-1' }],
    });
    const st = await call(app, rita, 'GET', `${P}/specs/SPEC-1/trace`);
    expect(st.json()).toMatchObject({
      spec: 'SPEC-1',
      decisions: [{ key: 'ADR-1' }],
      requirements: [
        { key: 'REQ-1.1', decisions: ['ADR-1'] },
        { key: 'REQ-1.2', decisions: ['ADR-1'] },
      ],
    });
    expectProblem(
      await call(app, rita, 'GET', `${P}/requirements/REQ-1.7/trace`),
      404,
      'NOT_FOUND',
    );

    const exp = await call(app, rita, 'GET', `${P}/decisions/ADR-1/export`);
    expect(exp.statusCode).toBe(200);
    expect(exp.headers['content-type']).toMatch(/^text\/markdown/);
    expect(exp.headers['content-disposition']).toBe(
      'attachment; filename="ADR-1-use-provider-a.md"',
    );
    expect(exp.body).toMatch(/^---\nid: ADR-1\n/);

    const other = projectKey();
    await call(app, bob, 'POST', '/api/v1/projects', { body: { key: other, name: 'Other' } });
    await call(app, bob, 'POST', `/api/v1/projects/${other}/specs`, {
      body: {
        title: 'Checkout',
        content: {
          requirements: [
            { priority: 'must', text: 'a' },
            { priority: 'must', text: 'b' },
          ],
        },
      },
    });
    const imp = await call(app, bob, 'POST', `/api/v1/projects/${other}/decisions/import`, {
      text: exp.body,
    });
    expect(imp.statusCode).toBe(201);
    expect(imp.json()).toMatchObject({ key: 'ADR-1', requirements: ['REQ-1.1', 'REQ-1.2'] });
    const again = await call(app, bob, 'GET', `/api/v1/projects/${other}/decisions/ADR-1/export`);
    expect(again.body).toBe(exp.body);
    expectProblem(
      await call(app, bob, 'POST', `/api/v1/projects/${other}/decisions/import`, {
        text: exp.body,
      }),
      409,
      'CONFLICT',
    );
    expectProblem(
      await call(app, carl, 'POST', `${P}/decisions/import`, { text: exp.body }),
      403,
      'FORBIDDEN',
    );
  });
});

describe('search and external references via REST', () => {
  it('search returns { items, nextCursor } with typed hits; filters by type', async () => {
    await call(app, carl, 'POST', `/api/v1/projects/${key}/decisions`, {
      body: decision({ context: 'Card payments via quokkapay.' }),
    });
    const res = await call(app, rita, 'GET', `/api/v1/search?q=card&project=${key}`);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.nextCursor).toBeNull();
    const kinds = body.items.map((h: { type: string; key: string }) => `${h.type}:${h.key}`);
    expect(kinds).toEqual(
      expect.arrayContaining(['spec:SPEC-1', 'requirement:REQ-1.1', 'decision:ADR-1']),
    );
    const req = body.items.find((h: { type: string }) => h.type === 'requirement');
    expect(req).toMatchObject({ project: key, spec: 'SPEC-1', revision: 1 });
    expect(req.snippet).toContain('<mark>');
    const only = await call(app, rita, 'GET', `/api/v1/search?q=quokka&types=decision,spec`);
    expect(only.json().items).toEqual([
      expect.objectContaining({ type: 'decision', key: 'ADR-1', project: key }),
    ]);
    expectProblem(
      await call(app, rita, 'GET', `/api/v1/search?q=x&types=task`),
      400,
      'VALIDATION_FAILED',
    );
    expectProblem(await call(app, rita, 'GET', `/api/v1/search`), 400, 'VALIDATION_FAILED');
  });

  it('external references: add, list, remove (creator or maintainer)', async () => {
    const R = `/api/v1/projects/${key}/specs/SPEC-1/external-refs`;
    const add = await call(app, carl, 'POST', R, {
      body: { system: 'github', type: 'issue', url: 'https://github.com/a/b/issues/1' },
    });
    expect(add.statusCode).toBe(201);
    const ref = add.json();
    expect(ref).toMatchObject({ system: 'github', type: 'issue', externalId: null });
    expectProblem(
      await call(app, carl, 'POST', R, {
        body: { system: 'x', type: 'y', url: 'javascript:alert(1)' },
      }),
      400,
      'VALIDATION_FAILED',
    );
    const list = await call(app, rita, 'GET', R);
    expect(list.json()).toEqual({ items: [ref], nextCursor: null });
    expectProblem(
      await call(app, rita, 'DELETE', `/api/v1/projects/${key}/external-refs/${ref.id}`),
      403,
      'FORBIDDEN',
    );
    expect(
      (await call(app, carl, 'DELETE', `/api/v1/projects/${key}/external-refs/${ref.id}`))
        .statusCode,
    ).toBe(204);
    expect((await call(app, rita, 'GET', R)).json().items).toEqual([]);
  });
});
