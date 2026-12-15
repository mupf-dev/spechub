import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  call,
  devLogin,
  expectProblem,
  createTestAgent,
  makeApp,
  projectKey,
  uid,
  type Session,
} from './helpers.ts';

let app: FastifyInstance;
let alice: Session; // project admin
let bob: Session; // maintainer
let carl: Session; // contributor (spec author)
let rita: Session; // reader
let wanda: Session; // workspace admin, no project role
let key: string;
const adminEmail = `wanda-${uid()}@example.test`;

/** Real agent with scope `propose` and a bearer token, recreated per test project. */
const bot = { agentId: '' };
const AGENT = { authorization: '' };

beforeAll(async () => {
  ({ app } = await makeApp({ BOOTSTRAP_ADMIN_EMAIL: adminEmail }));
  alice = await devLogin(app, 'Alice');
  bob = await devLogin(app, 'Bob');
  carl = await devLogin(app, 'Carl');
  rita = await devLogin(app, 'Rita');
  const res = await app.inject({
    method: 'POST',
    url: '/auth/dev-login',
    headers: { 'x-requested-with': 'spechub' },
    payload: { email: adminEmail, displayName: 'Wanda' },
  });
  const c = res.cookies.find((x) => x.name === 'spechub_session')!;
  wanda = {
    cookie: `spechub_session=${c.value}`,
    token: c.value,
    id: res.json().id,
    email: adminEmail,
    displayName: 'Wanda',
  };
});
afterAll(async () => {
  await app.close();
});

const R = () => `/api/v1/projects/${key}/specs/SPEC-1/revisions/1`;

beforeEach(async () => {
  key = projectKey();
  await call(app, alice, 'POST', '/api/v1/projects', { body: { key, name: 'Phase 3' } });
  const agent = await createTestAgent(app, alice, key, 'propose');
  bot.agentId = agent.id;
  AGENT.authorization = agent.headers.authorization;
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
  const sub = await call(app, carl, 'POST', `${R()}/submit`, {
    ifMatch: 1,
    body: { reviewers: [bob.id] },
  });
  expect(sub.statusCode).toBe(200);
});

describe('reviews and approval gate (REST)', () => {
  it('review state, my reviews, and null without a review', async () => {
    const review = await call(app, rita, 'GET', `${R()}/review`);
    expect(review.statusCode).toBe(200);
    expect(review.json()).toMatchObject({
      revision: 1,
      reviewers: [{ userId: bob.id, displayName: 'Bob', approvedAt: null }],
      requiredApprovals: 1,
      approvals: 0,
      open: true,
      requestedBy: 'Carl',
    });
    const mine = await call(app, bob, 'GET', '/api/v1/me/reviews');
    expect(mine.json()).toEqual({
      items: [
        {
          project: key,
          spec: 'SPEC-1',
          revision: 1,
          title: 'Checkout',
          requestedBy: 'Carl',
          requestedAt: expect.any(String),
          approvals: 0,
          requiredApprovals: 1,
          approvedByMe: false,
        },
      ],
      nextCursor: null,
    });
    const draft = await call(app, carl, 'POST', `/api/v1/projects/${key}/specs/SPEC-1/revisions`);
    expect(draft.statusCode).toBe(201);
    const none = await call(
      app,
      rita,
      'GET',
      `/api/v1/projects/${key}/specs/SPEC-1/revisions/2/review`,
    );
    expect(none.statusCode).toBe(200);
    expect(none.json()).toBeNull();
    // Re-request by the agent replaces the reviewers.
    const re = await call(app, null, 'POST', `${R()}/review`, {
      headers: AGENT,
      body: { reviewers: [alice.id] },
    });
    expect(re.statusCode).toBe(200);
    expect(re.json().reviewers.map((x: { userId: string }) => x.userId)).toEqual([alice.id]);
    expectProblem(
      await call(app, carl, 'POST', `${R()}/review`, { body: { reviewers: [rita.id] } }),
      400,
      'VALIDATION_FAILED',
    );
  });

  it('AC-1.14.2: an unresolved comment blocks approval with details naming it', async () => {
    const c = await call(app, bob, 'POST', `${R()}/comments`, {
      body: { anchor: { kind: 'requirement', key: 'REQ-1.2' }, body: 'Which provider?' },
    });
    expect(c.statusCode).toBe(201);
    expect(c.headers.etag).toBe('"1"');
    const thread = c.json().threadId;
    const res = await call(app, bob, 'POST', `${R()}/approve`, { ifMatch: 2 });
    const p = expectProblem(res, 409, 'APPROVAL_BLOCKED') as ReturnType<typeof expectProblem> & {
      details: unknown;
    };
    expect(p.detail).toContain(thread);
    expect(p.hint).toBeTruthy();
    expect(p.details).toEqual({
      openComments: [{ id: thread, anchor: { kind: 'requirement', key: 'REQ-1.2' } }],
      blockingQuestions: [],
    });
    const resolved = await call(
      app,
      carl,
      'POST',
      `/api/v1/projects/${key}/comment-threads/${thread}/resolve`,
      {
        body: { resolved: true },
      },
    );
    expect(resolved.json()).toMatchObject({ resolved: true, resolvedBy: 'Carl' });
    const ok = await call(app, bob, 'POST', `${R()}/approve`, { ifMatch: 2 });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().revision.status).toBe('approved');
  });

  it('AC-1.14.3: an agent approval via REST is rejected with the hint to request a review', async () => {
    const res = await call(app, null, 'POST', `${R()}/approve`, { headers: AGENT, ifMatch: 2 });
    const p = expectProblem(res, 403, 'HUMAN_APPROVAL_REQUIRED');
    expect(p.hint).toContain('review');
  });
});

describe('comments and questions (REST)', () => {
  it('comments: list shape, replies, edit with If-Match, readers forbidden', async () => {
    const root = (
      await call(app, bob, 'POST', `${R()}/comments`, {
        body: { anchor: { kind: 'section', key: 'goals' }, body: 'Root' },
      })
    ).json();
    const reply = await call(app, null, 'POST', `${R()}/comments`, {
      headers: AGENT,
      body: { body: 'Agent reply', parentId: root.id },
    });
    expect(reply.statusCode).toBe(201);
    expect(reply.json()).toMatchObject({
      parentId: root.id,
      authorKind: 'agent',
      authorId: bot.agentId,
    });
    const list = await call(app, rita, 'GET', `${R()}/comments`);
    expect(list.json()).toMatchObject({
      items: [
        {
          id: root.threadId,
          resolved: false,
          comments: [{ id: root.id }, { body: 'Agent reply' }],
        },
      ],
      nextCursor: null,
    });
    expectProblem(
      await call(app, rita, 'POST', `${R()}/comments`, {
        body: { anchor: { kind: 'section', key: 'goals' }, body: 'x' },
      }),
      403,
      'FORBIDDEN',
    );
    expectProblem(
      await call(app, bob, 'PATCH', `/api/v1/projects/${key}/comments/${root.id}`, {
        body: { body: 'Edited' },
      }),
      428,
      'PRECONDITION_REQUIRED',
    );
    const edited = await call(app, bob, 'PATCH', `/api/v1/projects/${key}/comments/${root.id}`, {
      body: { body: 'Edited' },
      ifMatch: 1,
    });
    expect(edited.statusCode).toBe(200);
    expect(edited.headers.etag).toBe('"2"');
    await call(
      app,
      bob,
      'POST',
      `/api/v1/projects/${key}/comment-threads/${root.threadId}/resolve`,
      {
        body: { resolved: true },
      },
    );
    expect((await call(app, rita, 'GET', `${R()}/comments`)).json().items).toEqual([]);
    expect(
      (await call(app, rita, 'GET', `${R()}/comments?includeResolved=true`)).json().items,
    ).toHaveLength(1);
  });

  it('questions: agents ask, humans answer; blocking blocks; ADR draft and change proposal (AC-1.15.1)', async () => {
    const asked = await call(app, null, 'POST', `/api/v1/projects/${key}/questions`, {
      headers: AGENT,
      body: {
        spec: 'SPEC-1',
        anchor: { kind: 'requirement', key: 'REQ-1.2' },
        text: 'Which provider?',
        blocking: true,
      },
    });
    expect(asked.statusCode).toBe(201);
    const q = asked.json();
    expect(q).toMatchObject({
      spec: 'SPEC-1',
      blocking: true,
      status: 'open',
      askedByKind: 'agent',
    });
    expectProblem(
      await call(app, null, 'POST', `/api/v1/projects/${key}/questions/${q.id}/answer`, {
        headers: AGENT,
        body: { answer: 'A' },
        ifMatch: 1,
      }),
      403,
      'FORBIDDEN',
    );
    expectProblem(
      await call(app, rita, 'POST', `/api/v1/projects/${key}/questions`, {
        body: { spec: 'SPEC-1', text: 'x', blocking: false },
      }),
      403,
      'FORBIDDEN',
    );
    expectProblem(
      await call(app, carl, 'POST', `/api/v1/projects/${key}/questions`, {
        body: { spec: 'SPEC-1', task: 'TASK-1', text: 'x', blocking: false },
      }),
      400,
      'VALIDATION_FAILED',
    );
    const blocked = expectProblem(
      await call(app, bob, 'POST', `${R()}/approve`, { ifMatch: 2 }),
      409,
      'APPROVAL_BLOCKED',
    ) as unknown as { details: unknown };
    expect(blocked.details).toEqual({ openComments: [], blockingQuestions: [{ id: q.id }] });

    const ans = await call(app, carl, 'POST', `/api/v1/projects/${key}/questions/${q.id}/answer`, {
      body: { answer: 'Provider A' },
      ifMatch: 1,
    });
    expect(ans.statusCode).toBe(200);
    expect(ans.headers.etag).toBe('"2"');
    const list = await call(
      app,
      rita,
      'GET',
      `/api/v1/projects/${key}/questions?spec=SPEC-1&status=answered&blocking=true`,
    );
    expect(list.json()).toMatchObject({
      items: [{ id: q.id, answer: 'Provider A' }],
      nextCursor: null,
    });

    const adr = await call(app, carl, 'POST', `/api/v1/projects/${key}/questions/${q.id}/decision`);
    expect(adr.statusCode).toBe(201);
    expect(adr.json()).toMatchObject({
      key: 'ADR-1',
      status: 'proposed',
      specs: ['SPEC-1'],
      requirements: ['REQ-1.2'],
    });
    expect(adr.json().context).toContain('Provider A');
    const approve = await call(app, bob, 'POST', `${R()}/approve`, { ifMatch: 2 });
    expect(approve.statusCode).toBe(200);
    const draft = await call(app, carl, 'POST', `/api/v1/projects/${key}/questions/${q.id}/draft`);
    expect(draft.statusCode).toBe(201);
    expect(draft.json().revision).toMatchObject({ number: 2, basedOn: 1, status: 'draft' });
    const after = await call(app, rita, 'GET', `/api/v1/projects/${key}/questions?spec=SPEC-1`);
    expect(after.json().items[0].followUps).toEqual([
      { type: 'decision', key: 'ADR-1' },
      { type: 'revision', key: 'SPEC-1/2' },
    ]);
    const reopen = await call(
      app,
      bob,
      'POST',
      `/api/v1/projects/${key}/questions/${q.id}/reopen`,
      {
        ifMatch: 4,
      },
    );
    expect(reopen.json()).toMatchObject({ status: 'open', version: 5 });
  });
});

describe('audit (REST)', () => {
  it('lists with filters and cursor, history by encoded object id, permissions', async () => {
    await call(app, bob, 'POST', `${R()}/comments`, {
      body: { anchor: { kind: 'section', key: 'goals' }, body: 'c' },
    });
    const all = await call(app, bob, 'GET', `/api/v1/projects/${key}/audit?limit=200`);
    expect(all.statusCode).toBe(200);
    const items = all.json().items as { id: string; action: string; at: string }[];
    expect(items[0]!.action).toBe('comment.created');
    expect(all.json().nextCursor).toBeNull();
    const p1 = (await call(app, bob, 'GET', `/api/v1/projects/${key}/audit?limit=3`)).json();
    expect(p1.items).toHaveLength(3);
    const p2 = (
      await call(app, bob, 'GET', `/api/v1/projects/${key}/audit?limit=3&cursor=${p1.nextCursor}`)
    ).json();
    expect([...p1.items, ...p2.items].map((e: { id: string }) => e.id)).toEqual(
      items.slice(0, p1.items.length + p2.items.length).map((e) => e.id),
    );
    const spec = (
      await call(app, bob, 'GET', `/api/v1/projects/${key}/audit?action=spec.&actorId=${carl.id}`)
    ).json();
    expect(spec.items.map((e: { action: string }) => e.action)).toEqual([
      'spec.revision_submitted',
      'spec.created',
    ]);
    const from = encodeURIComponent(items[0]!.at);
    expect(
      (await call(app, bob, 'GET', `/api/v1/projects/${key}/audit?from=${from}`)).json().items,
    ).toHaveLength(1);
    expectProblem(
      await call(app, bob, 'GET', `/api/v1/projects/${key}/audit?from=yesterday`),
      400,
      'VALIDATION_FAILED',
    );
    expectProblem(await call(app, carl, 'GET', `/api/v1/projects/${key}/audit`), 403, 'FORBIDDEN');
    expect((await call(app, wanda, 'GET', `/api/v1/projects/${key}/audit`)).statusCode).toBe(200);

    const objectId = encodeURIComponent(`${key}/SPEC-1/1`);
    const hist = await call(
      app,
      rita,
      'GET',
      `/api/v1/projects/${key}/history/spec_revision/${objectId}`,
    );
    expect(hist.statusCode).toBe(200);
    expect(hist.json()).toMatchObject({ nextCursor: null });
    expect(hist.json().items.map((e: { action: string }) => e.action)).toEqual([
      'spec.revision_submitted',
      'comment.created',
    ]);
    const specHist = await call(
      app,
      rita,
      'GET',
      `/api/v1/projects/${key}/history/spec/${encodeURIComponent(`${key}/SPEC-1`)}`,
    );
    expect(specHist.json().items[0]).toMatchObject({
      action: 'spec.created',
      objectType: 'spec',
      objectId: `${key}/SPEC-1`,
      projectKey: key,
      actor: { kind: 'human', id: carl.id, label: 'Carl', tokenId: null },
    });
  });

  it('exports CSV and JSON as attachments with the same filters', async () => {
    await call(app, bob, 'POST', `${R()}/comments`, {
      body: { anchor: { kind: 'section', key: 'goals' }, body: 'a "quoted", text\nwith newline' },
    });
    const csv = await call(
      app,
      bob,
      'GET',
      `/api/v1/projects/${key}/audit/export?format=csv&action=comment.`,
    );
    expect(csv.statusCode).toBe(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.headers['content-disposition']).toMatch(
      new RegExp(`^attachment; filename="audit-${key}-\\d{4}-\\d{2}-\\d{2}\\.csv"$`),
    );
    const lines = csv.body.split('\r\n');
    expect(lines[0]).toBe(
      'id,at,project,actor_kind,actor_id,actor_label,token_id,action,object_type,object_id,request_id,before,after',
    );
    expect(csv.body).toContain('comment.created');
    expect(csv.body).toContain('a \\""quoted\\"", text\\nwith newline');
    const json = await call(app, bob, 'GET', `/api/v1/projects/${key}/audit/export?format=json`);
    expect(json.headers['content-type']).toContain('application/json');
    expect(json.headers['content-disposition']).toContain('.json"');
    const entries = json.json() as { action: string; requestId: string | null }[];
    expect(entries.map((e) => e.action)[0]).toBe('project.created');
    expect(entries.at(-1)!.action).toBe('comment.created');
    expect(entries.at(-1)!.requestId).toEqual(expect.any(String));
    expectProblem(
      await call(app, carl, 'GET', `/api/v1/projects/${key}/audit/export?format=csv`),
      403,
      'FORBIDDEN',
    );
  });

  it('chain verification is for workspace admins', async () => {
    expectProblem(await call(app, alice, 'GET', '/api/v1/audit/verify'), 403, 'FORBIDDEN');
    const res = await call(app, wanda, 'GET', '/api/v1/audit/verify');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      ok: true,
      checked: expect.any(Number),
      firstBrokenId: null,
    });
  });

  it('SESSION_SECRET signs the OIDC state cookie', async () => {
    const secret = 's'.repeat(40);
    const a = (await makeApp({ SESSION_SECRET: secret })).app;
    const b = (await makeApp({ SESSION_SECRET: secret })).app;
    const c = (await makeApp({ SESSION_SECRET: 't'.repeat(40) })).app;
    const signed = a.signCookie('state');
    expect(b.unsignCookie(signed)).toMatchObject({ valid: true, value: 'state' });
    expect(c.unsignCookie(signed).valid).toBe(false);
    await Promise.all([a.close(), b.close(), c.close()]);
  });
});

describe('inbox (REQ-1.31, REST)', () => {
  it('lists what waits for me with counts; readers see nothing; agents get 403', async () => {
    const res = await call(app, bob, 'GET', '/api/v1/me/inbox');
    expect(res.statusCode).toBe(200);
    const body = res.json();
    const mine = body.items.filter((i: { project: string | null }) => i.project === key);
    expect(mine).toEqual([
      {
        id: expect.stringMatching(/^spec_review:/),
        kind: 'spec_review',
        reason: 'review_requested',
        why: expect.any(String),
        project: key,
        catalog: null,
        key: 'SPEC-1 r1',
        title: 'Checkout',
        since: expect.any(String),
        facts: { by: 'Carl', approvals: 0, requiredApprovals: 1, deadline: null, count: null },
        target: {
          project: key,
          spec: 'SPEC-1',
          revision: 1,
          decision: null,
          task: null,
          question: null,
          catalog: null,
          control: null,
          chatDecision: null,
        },
      },
    ]);
    expect(body.counts.spec_review).toBeGreaterThanOrEqual(1);
    expect(body.byProject[key]).toBe(1);
    expect(body.truncated).toEqual([]);

    const count = await call(app, bob, 'GET', '/api/v1/me/inbox/count');
    expect(count.statusCode).toBe(200);
    expect(count.json()).toMatchObject({ total: body.total, byProject: { [key]: 1 } });
    expect(Object.keys(count.json().counts)).toEqual(Object.keys(body.counts));

    const reader = await call(app, rita, 'GET', '/api/v1/me/inbox/count');
    expect(reader.json().byProject[key]).toBeUndefined();

    for (const url of ['/api/v1/me/inbox', '/api/v1/me/inbox/count']) {
      const agent = await call(app, null, 'GET', url, { headers: AGENT });
      expect(expectProblem(agent, 403, 'FORBIDDEN').hint).toMatch(/human/i);
    }
  });
});
