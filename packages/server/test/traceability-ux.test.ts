import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  call,
  createTestAgent,
  devLogin,
  expectProblem,
  makeApp,
  projectKey,
  type Session,
} from './helpers.ts';

/** REST side of the UX backend additions B1–B5 (docs/ux/traceability-ux.md). */

let app: FastifyInstance;
let alice: Session; // project admin
let bob: Session; // maintainer
let carl: Session; // contributor
let rita: Session; // reader
let key: string;

beforeAll(async () => {
  ({ app } = await makeApp({}));
  alice = await devLogin(app, 'Alice');
  bob = await devLogin(app, 'Bob');
  carl = await devLogin(app, 'Carl');
  rita = await devLogin(app, 'Rita');
});
afterAll(async () => {
  await app.close();
});

const P = () => `/api/v1/projects/${key}`;

/** SPEC-1 r1 approved (REQ-1.1 with AC-1.1.1, REQ-1.2); ADR-1 accepted on both; PLAN-1/TASK-1. */
beforeEach(async () => {
  key = projectKey();
  await call(app, alice, 'POST', '/api/v1/projects', { body: { key, name: 'UX' } });
  for (const [s, role] of [
    [bob, 'maintainer'],
    [carl, 'contributor'],
    [rita, 'reader'],
  ] as const) {
    await call(app, alice, 'PUT', `${P()}/members/${s.id}`, { body: { role } });
  }
  await call(app, carl, 'POST', `${P()}/specs`, {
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
  const R = `${P()}/specs/SPEC-1/revisions/1`;
  expect((await call(app, carl, 'POST', `${R}/submit`, { ifMatch: 1 })).statusCode).toBe(200);
  expect((await call(app, bob, 'POST', `${R}/approve`, { ifMatch: 2 })).statusCode).toBe(200);
  const d = await call(app, carl, 'POST', `${P()}/decisions`, {
    body: {
      title: 'Card provider',
      scope: 'spec',
      decision: '## Decision\n\nWe use **Provider A** for cards.\n\nMore details.',
      specs: ['SPEC-1'],
      requirements: ['REQ-1.2', 'REQ-1.1'],
    },
  });
  expect(d.statusCode).toBe(201);
  expect(
    (await call(app, bob, 'POST', `${P()}/decisions/ADR-1/accept`, { ifMatch: 1 })).statusCode,
  ).toBe(200);
  await call(app, carl, 'POST', `${P()}/plans`, { body: { spec: 'SPEC-1', title: 'Build' } });
  const task = await call(app, carl, 'POST', `${P()}/plans/PLAN-1/tasks`, {
    body: { title: 'Cards', requirements: ['REQ-1.1'], criteria: ['AC-1.1.1'] },
  });
  expect(task.statusCode).toBe(201);
  await call(app, carl, 'POST', `${P()}/tasks/TASK-1/evidence`, {
    body: { type: 'commit', url: 'https://git.example/c/abc', label: 'abc' },
  });
});

describe('traceability UX additions (REST)', () => {
  it('B1: decision summaries carry a plain-text excerpt', async () => {
    const list = await call(app, rita, 'GET', `${P()}/decisions`);
    expect(list.json().items[0]).toMatchObject({
      key: 'ADR-1',
      excerpt: 'We use Provider A for cards.',
    });
  });

  it('B2: GET …/decisions/:adr/trace lists requirements with state and tasks', async () => {
    // r2 drops REQ-1.2.
    const d = await call(app, carl, 'POST', `${P()}/specs/SPEC-1/revisions`, {
      body: {
        content: {
          requirements: [
            {
              number: 1,
              priority: 'must',
              text: 'Pay by card',
              criteria: [{ number: 1, text: 'Given a card' }],
            },
          ],
        },
      },
    });
    expect(d.statusCode).toBe(201);
    const R = `${P()}/specs/SPEC-1/revisions/2`;
    expect((await call(app, carl, 'POST', `${R}/submit`, { ifMatch: 1 })).statusCode).toBe(200);
    expect((await call(app, bob, 'POST', `${R}/approve`, { ifMatch: 2 })).statusCode).toBe(200);

    const res = await call(app, rita, 'GET', `${P()}/decisions/ADR-1/trace`);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      decision: expect.objectContaining({ key: 'ADR-1', excerpt: 'We use Provider A for cards.' }),
      specs: [{ key: 'SPEC-1', title: 'Checkout', latestApprovedRevision: 2 }],
      requirements: [
        {
          key: 'REQ-1.1',
          spec: 'SPEC-1',
          priority: 'must',
          text: 'Pay by card',
          revision: 2,
          state: 'current',
        },
        {
          key: 'REQ-1.2',
          spec: 'SPEC-1',
          priority: 'should',
          text: 'Pay by invoice',
          revision: 1,
          state: 'removed',
        },
      ],
      tasks: [
        {
          key: 'TASK-1',
          title: 'Cards',
          status: 'todo',
          stale: false,
          plan: 'PLAN-1',
          evidence: 1,
          evidenceItems: [{ type: 'commit', url: 'https://git.example/c/abc', label: 'abc' }],
        },
      ],
    });
    expectProblem(await call(app, rita, 'GET', `${P()}/decisions/ADR-9/trace`), 404, 'NOT_FOUND');
    const agent = await createTestAgent(app, alice, key, 'read');
    const asAgent = await call(app, null, 'GET', `${P()}/decisions/ADR-1/trace`, {
      headers: agent.headers,
    });
    expect(asAgent.statusCode).toBe(200);
  });

  it('B3: requirement trace with state, latestApprovedRevision and ?revision', async () => {
    const res = await call(app, rita, 'GET', `${P()}/requirements/REQ-1.1/trace`);
    expect(res.json()).toMatchObject({
      key: 'REQ-1.1',
      revision: 1,
      latestApprovedRevision: 1,
      state: 'current',
      tasks: [{ key: 'TASK-1', plan: 'PLAN-1', evidence: 1, evidenceItems: [{ type: 'commit' }] }],
    });
    // r2 draft adds REQ-1.3.
    await call(app, carl, 'POST', `${P()}/specs/SPEC-1/revisions`, {
      body: {
        content: {
          requirements: [
            { number: 1, priority: 'must', text: 'Pay by card v2' },
            { number: 2, priority: 'should', text: 'Pay by invoice' },
            { priority: 'could', text: 'Gift cards' },
          ],
        },
      },
    });
    const draft = await call(app, rita, 'GET', `${P()}/requirements/REQ-1.3/trace`);
    expect(draft.json()).toMatchObject({ state: 'draft_only', revision: 2 });
    const r2 = await call(app, rita, 'GET', `${P()}/requirements/REQ-1.1/trace?revision=2`);
    expect(r2.json()).toMatchObject({ text: 'Pay by card v2', revision: 2, state: 'current' });
    expectProblem(
      await call(app, rita, 'GET', `${P()}/requirements/REQ-1.3/trace?revision=1`),
      404,
      'NOT_FOUND',
    );
    expectProblem(
      await call(app, rita, 'GET', `${P()}/requirements/REQ-1.1/trace?revision=x`),
      400,
      'VALIDATION_FAILED',
    );
  });

  it('B5: an exact key is the first search hit (also criterion and plan)', async () => {
    const first = async (q: string) =>
      (
        await call(app, rita, 'GET', `/api/v1/search?q=${encodeURIComponent(q)}&project=${key}`)
      ).json().items[0];
    expect(await first('req-1.2')).toMatchObject({
      type: 'requirement',
      key: 'REQ-1.2',
      spec: 'SPEC-1',
      project: key,
    });
    expect(await first('AC-1.1.1')).toMatchObject({ type: 'criterion', key: 'AC-1.1.1' });
    expect(await first('ADR-1')).toMatchObject({ type: 'decision', key: 'ADR-1' });
    expect(await first('TASK-1')).toMatchObject({ type: 'task', key: 'TASK-1' });
    expect(await first('PLAN-1')).toMatchObject({ type: 'plan', key: 'PLAN-1', spec: 'SPEC-1' });
    const none = await call(app, rita, 'GET', `/api/v1/search?q=REQ-9.9&project=${key}`);
    expect(none.json().items).toEqual([]);
    const typed = await call(
      app,
      rita,
      'GET',
      `/api/v1/search?q=AC-1.1.1&project=${key}&types=criterion`,
    );
    expect(typed.json().items).toEqual([
      expect.objectContaining({ type: 'criterion', key: 'AC-1.1.1' }),
    ]);
  });
});
