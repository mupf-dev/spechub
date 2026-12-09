import { randomUUID } from 'node:crypto';
import { setAgentScopeResolver, type AgentActor } from '@spechub/core';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { call, devLogin, expectProblem, makeApp, projectKey, type Session } from './helpers.ts';

let app: FastifyInstance;
let alice: Session; // project admin
let bob: Session; // maintainer
let carl: Session; // contributor (spec author)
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

const P = () => `/api/v1/projects/${key}`;
const content = (r2 = 'Pay by invoice') => ({
  requirements: [
    { number: 1, priority: 'must', text: 'Pay by card', criteria: [{ number: 1, text: 'Card' }] },
    { number: 2, priority: 'must', text: r2 },
    { number: 3, priority: 'should', text: 'Refunds' },
  ],
});

async function approveNext(n: number, r2: string) {
  const d = await call(app, carl, 'POST', `${P()}/specs/SPEC-1/revisions`, {
    body: { content: content(r2) },
  });
  expect(d.statusCode).toBe(201);
  expect(d.json().revision.number).toBe(n);
  const R = `${P()}/specs/SPEC-1/revisions/${n}`;
  expect((await call(app, carl, 'POST', `${R}/submit`, { ifMatch: 1 })).statusCode).toBe(200);
  expect((await call(app, bob, 'POST', `${R}/approve`, { ifMatch: 2 })).statusCode).toBe(200);
}

/** SPEC-1 revision 1 approved; SPEC-2 only a draft. */
beforeEach(async () => {
  key = projectKey();
  await call(app, alice, 'POST', '/api/v1/projects', { body: { key, name: 'Phase 4' } });
  for (const [s, role] of [
    [bob, 'maintainer'],
    [carl, 'contributor'],
    [rita, 'reader'],
  ] as const) {
    await call(app, alice, 'PUT', `${P()}/members/${s.id}`, { body: { role } });
  }
  const c = content();
  const spec = await call(app, carl, 'POST', `${P()}/specs`, {
    body: {
      title: 'Checkout',
      content: {
        requirements: c.requirements.map((r) => ({
          priority: r.priority,
          text: r.text,
          criteria: (r.criteria ?? []).map((a) => ({ text: a.text })),
        })),
      },
    },
  });
  expect(spec.statusCode).toBe(201);
  const R = `${P()}/specs/SPEC-1/revisions/1`;
  expect((await call(app, carl, 'POST', `${R}/submit`, { ifMatch: 1 })).statusCode).toBe(200);
  expect((await call(app, bob, 'POST', `${R}/approve`, { ifMatch: 2 })).statusCode).toBe(200);
  await call(app, carl, 'POST', `${P()}/specs`, { body: { title: 'Draft only' } });
});

async function createPlanAndTask() {
  const plan = await call(app, carl, 'POST', `${P()}/plans`, {
    body: { spec: 'SPEC-1', title: 'Build it', approach: 'Step by step' },
  });
  expect(plan.statusCode).toBe(201);
  const task = await call(app, carl, 'POST', `${P()}/plans/PLAN-1/tasks`, {
    body: { title: 'Invoices', description: 'Zebrafish invoices', requirements: ['REQ-1.2'] },
  });
  expect(task.statusCode).toBe(201);
  return { plan: plan.json(), task: task.json() };
}

describe('plans and tasks (REST)', () => {
  it('AC-1.9.1: plan on a draft revision is rejected; plan CRUD with ETag/If-Match', async () => {
    expectProblem(
      await call(app, carl, 'POST', `${P()}/plans`, { body: { spec: 'SPEC-2', title: 'x' } }),
      409,
      'INVALID_TRANSITION',
    );
    expectProblem(
      await call(app, rita, 'POST', `${P()}/plans`, { body: { spec: 'SPEC-1', title: 'x' } }),
      403,
      'FORBIDDEN',
    );
    expectProblem(
      await call(app, null, 'POST', `${P()}/plans`, {
        headers: AGENT,
        body: { spec: 'SPEC-1', title: 'x' },
      }),
      403,
      'FORBIDDEN',
    );
    const { plan } = await createPlanAndTask();
    expect(plan).toMatchObject({ key: 'PLAN-1', spec: 'SPEC-1', revision: 1, stale: false });
    const get = await call(app, rita, 'GET', `${P()}/plans/PLAN-1`);
    expect(get.headers.etag).toBe('"1"');
    expect(get.json().tasks).toMatchObject([
      { key: 'TASK-1', status: 'todo', requirements: ['REQ-1.2'], evidenceCount: 0 },
    ]);
    expectProblem(
      await call(app, carl, 'PATCH', `${P()}/plans/PLAN-1`, { body: { title: 'New' } }),
      428,
      'PRECONDITION_REQUIRED',
    );
    expectProblem(
      await call(app, carl, 'PATCH', `${P()}/plans/PLAN-1`, { body: { title: 'New' }, ifMatch: 5 }),
      412,
      'VERSION_MISMATCH',
    );
    const patched = await call(app, carl, 'PATCH', `${P()}/plans/PLAN-1`, {
      body: { title: 'New' },
      ifMatch: 1,
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.headers.etag).toBe('"2"');
    const list = await call(app, rita, 'GET', `${P()}/plans?spec=SPEC-1&stale=false`);
    expect(list.json()).toMatchObject({
      items: [{ key: 'PLAN-1', taskCounts: { total: 1, todo: 1, done: 0 } }],
      nextCursor: null,
    });
  });

  it('tasks: validation, cycle, status rules, evidence, delete', async () => {
    const { task } = await createPlanAndTask();
    expect(task).toMatchObject({ key: 'TASK-1', plan: 'PLAN-1', spec: 'SPEC-1', version: 1 });
    expectProblem(
      await call(app, carl, 'POST', `${P()}/plans/PLAN-1/tasks`, {
        body: { title: 'x', requirements: ['REQ-1.9'] },
      }),
      400,
      'VALIDATION_FAILED',
    );
    const b = await call(app, carl, 'POST', `${P()}/plans/PLAN-1/tasks`, {
      body: { title: 'B', dependsOn: ['TASK-1'] },
    });
    expect(b.json().dependsOn).toEqual(['TASK-1']);
    // AC-1.10.1
    const cycle = expectProblem(
      await call(app, carl, 'PATCH', `${P()}/tasks/TASK-1`, {
        body: { dependsOn: ['TASK-2'] },
        ifMatch: 1,
      }),
      400,
      'VALIDATION_FAILED',
    );
    expect(cycle.detail).toContain('TASK-1 → TASK-2 → TASK-1');
    // Dependency gate
    const gate = expectProblem(
      await call(app, carl, 'PATCH', `${P()}/tasks/TASK-2`, {
        body: { status: 'in_progress' },
        ifMatch: 1,
      }),
      409,
      'INVALID_TRANSITION',
    );
    expect(gate.hint).toContain('TASK-1');
    // AC-1.10.2
    expectProblem(
      await call(app, carl, 'POST', `${P()}/tasks/TASK-1/evidence`, {
        body: { type: 'pr', url: 'ftp://nope' },
      }),
      400,
      'VALIDATION_FAILED',
    );
    // done needs evidence; a maintainer may force it
    expectProblem(
      await call(app, carl, 'PATCH', `${P()}/tasks/TASK-1`, {
        body: { status: 'done' },
        ifMatch: 1,
      }),
      409,
      'INVALID_TRANSITION',
    );
    const ev = await call(app, carl, 'POST', `${P()}/tasks/TASK-1/evidence`, {
      body: { type: 'pr', url: 'https://git.example/pr/1', label: 'PR' },
    });
    expect(ev.statusCode).toBe(201);
    expect(ev.headers.etag).toBe('"2"');
    const done = await call(app, carl, 'PATCH', `${P()}/tasks/TASK-1`, {
      body: { status: 'done' },
      ifMatch: 2,
    });
    expect(done.json()).toMatchObject({ status: 'done', version: 3 });
    const started = await call(app, carl, 'PATCH', `${P()}/tasks/TASK-2`, {
      body: { status: 'in_progress' },
      ifMatch: 1,
    });
    expect(started.json().status).toBe('in_progress');
    const evId = ev.json().evidence[0].id;
    const rm = await call(app, carl, 'DELETE', `${P()}/tasks/TASK-1/evidence/${evId}`);
    expect(rm.statusCode).toBe(200);
    expect(rm.json().evidence).toEqual([]);
    const filtered = await call(
      app,
      rita,
      'GET',
      `${P()}/tasks?status=done,in_progress&plan=PLAN-1`,
    );
    expect(filtered.json().items.map((x: { key: string }) => x.key)).toEqual(['TASK-1', 'TASK-2']);
    expectProblem(
      await call(app, rita, 'GET', `${P()}/tasks?status=nope`),
      400,
      'VALIDATION_FAILED',
    );
    // delete: maintainer, If-Match, only todo
    const c = await call(app, carl, 'POST', `${P()}/plans/PLAN-1/tasks`, { body: { title: 'C' } });
    expect(c.statusCode).toBe(201);
    expectProblem(
      await call(app, carl, 'DELETE', `${P()}/tasks/TASK-3`, { ifMatch: 1 }),
      403,
      'FORBIDDEN',
    );
    expectProblem(
      await call(app, bob, 'DELETE', `${P()}/tasks/TASK-3`),
      428,
      'PRECONDITION_REQUIRED',
    );
    expectProblem(
      await call(app, bob, 'DELETE', `${P()}/tasks/TASK-3`, { ifMatch: 9 }),
      412,
      'VERSION_MISMATCH',
    );
    expect((await call(app, bob, 'DELETE', `${P()}/tasks/TASK-3`, { ifMatch: 1 })).statusCode).toBe(
      204,
    );
    expectProblem(await call(app, rita, 'GET', `${P()}/tasks/TASK-3`), 404, 'NOT_FOUND');
  });

  it('agents claim, update and add evidence via REST but cannot create tasks or change links', async () => {
    await createPlanAndTask();
    expectProblem(
      await call(app, null, 'POST', `${P()}/plans/PLAN-1/tasks`, {
        headers: AGENT,
        body: { title: 'x' },
      }),
      403,
      'FORBIDDEN',
    );
    const claim = await call(app, null, 'POST', `${P()}/tasks/TASK-1/claim`, { headers: AGENT });
    expect(claim.statusCode).toBe(200);
    expect(claim.json()).toMatchObject({
      status: 'in_progress',
      assignee: { kind: 'agent', id: bot.agentId, label: 'claude' },
    });
    expect(claim.headers.etag).toBe('"2"');
    const ev = await call(app, null, 'POST', `${P()}/tasks/TASK-1/evidence`, {
      headers: AGENT,
      body: { type: 'commit', url: 'https://git.example/c/1' },
    });
    expect(ev.statusCode).toBe(201);
    const links = expectProblem(
      await call(app, null, 'PATCH', `${P()}/tasks/TASK-1`, {
        headers: AGENT,
        body: { requirements: ['REQ-1.1'] },
        ifMatch: 3,
      }),
      403,
      'FORBIDDEN',
    );
    expect(links.hint).toBeTruthy();
    expectProblem(
      await call(app, null, 'PATCH', `${P()}/tasks/TASK-1`, {
        headers: AGENT,
        body: { status: 'done' },
        ifMatch: 3,
      }),
      403,
      'FORBIDDEN',
    );
    const review = await call(app, null, 'PATCH', `${P()}/tasks/TASK-1`, {
      headers: AGENT,
      body: { status: 'in_review', notes: 'Ready' },
      ifMatch: 3,
    });
    expect(review.json()).toMatchObject({ status: 'in_review', notes: 'Ready', version: 4 });
    // Readers cannot work on tasks.
    expectProblem(await call(app, rita, 'POST', `${P()}/tasks/TASK-1/claim`), 403, 'FORBIDDEN');
    expectProblem(
      await call(app, rita, 'PATCH', `${P()}/tasks/TASK-1`, { body: { notes: 'x' }, ifMatch: 4 }),
      403,
      'FORBIDDEN',
    );
    // History of the task lists the agent's writes.
    const hist = await call(
      app,
      rita,
      'GET',
      `${P()}/history/task/${encodeURIComponent(`${key}/TASK-1`)}`,
    );
    expect(hist.json().items.map((e: { action: string }) => e.action)).toEqual([
      'task.created',
      'task.claimed',
      'task.evidence_added',
      'task.status_changed',
    ]);
  });

  it('stale marking, rebase, coverage, trace, search and external refs', async () => {
    await createPlanAndTask();
    await call(app, carl, 'POST', `${P()}/plans/PLAN-1/tasks`, {
      body: { title: 'Cards', criteria: ['AC-1.1.1'] },
    });
    const cov = await call(app, rita, 'GET', `${P()}/specs/SPEC-1/coverage`);
    expect(cov.statusCode).toBe(200);
    expect(
      cov.json().requirements.map((r: { key: string; status: string }) => [r.key, r.status]),
    ).toEqual([
      ['REQ-1.1', 'covered'],
      ['REQ-1.2', 'covered'],
      ['REQ-1.3', 'uncovered'],
    ]);
    expectProblem(await call(app, rita, 'GET', `${P()}/specs/SPEC-2/coverage`), 404, 'NOT_FOUND');

    await approveNext(2, 'Pay by invoice in 30 days');
    const stale = await call(app, rita, 'GET', `${P()}/tasks/TASK-1`);
    expect(stale.json()).toMatchObject({
      stale: true,
      staleChanges: [{ key: 'REQ-1.2', change: 'changed' }],
    });
    expect((await call(app, rita, 'GET', `${P()}/tasks/TASK-2`)).json().stale).toBe(false);
    expect((await call(app, rita, 'GET', `${P()}/plans?stale=true`)).json().items).toHaveLength(1);
    expectProblem(
      await call(app, carl, 'POST', `${P()}/plans/PLAN-1/rebase`, { ifMatch: 2 }),
      409,
      'INVALID_TRANSITION',
    );
    expectProblem(
      await call(app, carl, 'POST', `${P()}/tasks/TASK-1/rebase`),
      428,
      'PRECONDITION_REQUIRED',
    );
    const rebased = await call(app, carl, 'POST', `${P()}/tasks/TASK-1/rebase`, {
      ifMatch: stale.json().version,
    });
    expect(rebased.json()).toMatchObject({ stale: false, revision: 2 });
    const plan = await call(app, carl, 'POST', `${P()}/plans/PLAN-1/rebase`, { ifMatch: 2 });
    expect(plan.json()).toMatchObject({ revision: 2, stale: false });

    const trace = await call(app, rita, 'GET', `${P()}/requirements/REQ-1.2/trace`);
    expect(trace.json().tasks).toEqual([
      { key: 'TASK-1', title: 'Invoices', status: 'todo', stale: false, evidence: 0 },
    ]);
    const tt = await call(app, rita, 'GET', `${P()}/tasks/TASK-1/trace`);
    expect(tt.json()).toMatchObject({
      task: { key: 'TASK-1' },
      requirements: [{ key: 'REQ-1.2', text: 'Pay by invoice in 30 days' }],
      decisions: [],
    });

    const hits = await call(
      app,
      rita,
      'GET',
      `/api/v1/search?q=zebrafish&project=${key}&types=task`,
    );
    expect(hits.json().items).toMatchObject([
      { type: 'task', key: 'TASK-1', project: key, spec: 'SPEC-1' },
    ]);

    const ref = await call(app, carl, 'POST', `${P()}/tasks/TASK-1/external-refs`, {
      body: { system: 'jira', type: 'issue', url: 'https://jira.example/X-1', externalId: 'X-1' },
    });
    expect(ref.statusCode).toBe(201);
    const refs = await call(app, rita, 'GET', `${P()}/tasks/TASK-1/external-refs`);
    expect(refs.json()).toMatchObject({
      items: [{ system: 'jira', externalId: 'X-1' }],
      nextCursor: null,
    });
    expectProblem(
      await call(app, carl, 'POST', `${P()}/tasks/TASK-9/external-refs`, {
        body: { system: 'jira', type: 'issue', url: 'https://jira.example/X-2' },
      }),
      404,
      'NOT_FOUND',
    );
    const q = await call(app, carl, 'POST', `${P()}/questions`, {
      body: { task: 'TASK-1', text: 'Which provider?', blocking: false },
    });
    expect(q.statusCode).toBe(201);
    expectProblem(
      await call(app, carl, 'POST', `${P()}/questions`, {
        body: { task: 'TASK-9', text: 'x', blocking: false },
      }),
      404,
      'NOT_FOUND',
    );
  });
});
