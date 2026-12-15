import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  call,
  createTestAgent,
  db,
  devLogin,
  expectProblem,
  type LogCapture,
  makeApp,
  projectKey,
  uid,
  type Session,
  type TestAgent,
} from './helpers.ts';

let app: FastifyInstance;
let logs: LogCapture;
let alice: Session; // project admin
let bob: Session; // maintainer
let carl: Session; // contributor
let rita: Session; // reader
let wanda: Session; // workspace admin
let key: string;
let bot: TestAgent; // propose
const adminEmail = `wanda-${uid()}@example.test`;
const P = () => `/api/v1/projects/${key}`;
const TOKEN_RE = /^sh_[a-z2-7]{8}_[A-Za-z0-9_-]{43}$/;
const BAD_TOKEN_HINT = 'Token unknown, expired or revoked – ask a project admin for a new token';

const REQ1 = 'Customers pay by card.\nThe card is charged once.';
const AC1 = 'Given a valid card, the order is paid.';
const content = (r1 = REQ1) => ({
  context: 'Checkout is slow.',
  nonGoals: 'No crypto.',
  constraints: 'PCI DSS applies.',
  requirements: [
    { number: 1, priority: 'must', text: r1, criteria: [{ number: 1, text: AC1 }] },
    { number: 2, priority: 'should', text: 'Pay by invoice' },
  ],
});
/** New specs get their numbers assigned; only drafts of existing specs carry them. */
const fresh = () => {
  const c = content();
  return {
    ...c,
    requirements: c.requirements.map(({ number: _n, criteria, ...r }) => ({
      ...r,
      ...(criteria && { criteria: criteria.map(({ number: _c, ...a }) => a) }),
    })),
  };
};

beforeAll(async () => {
  ({ app, logs } = await makeApp({ BOOTSTRAP_ADMIN_EMAIL: adminEmail }));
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

async function approve(n: number) {
  const R = `${P()}/specs/SPEC-1/revisions/${n}`;
  expect((await call(app, carl, 'POST', `${R}/submit`, { ifMatch: 1 })).statusCode).toBe(200);
  expect((await call(app, bob, 'POST', `${R}/approve`, { ifMatch: 2 })).statusCode).toBe(200);
}

/** SPEC-1 revision 1 approved, PLAN-1 with TASK-1 (REQ-1.1, AC-1.1.1), a `propose` agent. */
beforeEach(async () => {
  key = projectKey();
  await call(app, alice, 'POST', '/api/v1/projects', { body: { key, name: 'Phase 5' } });
  for (const [s, role] of [
    [bob, 'maintainer'],
    [carl, 'contributor'],
    [rita, 'reader'],
  ] as const) {
    await call(app, alice, 'PUT', `${P()}/members/${s.id}`, { body: { role } });
  }
  const spec = await call(app, carl, 'POST', `${P()}/specs`, {
    body: { title: 'Checkout', content: fresh() },
  });
  expect(spec.statusCode).toBe(201);
  await approve(1);
  const plan = await call(app, carl, 'POST', `${P()}/plans`, {
    body: { spec: 'SPEC-1', title: 'Build it' },
  });
  expect(plan.statusCode).toBe(201);
  const task = await call(app, carl, 'POST', `${P()}/plans/PLAN-1/tasks`, {
    body: {
      title: 'Card payment',
      description: 'Wire the PSP.',
      requirements: ['REQ-1.1'],
      criteria: ['AC-1.1.1'],
    },
  });
  expect(task.statusCode).toBe(201);
  bot = await createTestAgent(app, alice, key, 'propose');
});

const asAgent = (
  a: TestAgent,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  url: string,
  o: { body?: unknown; ifMatch?: number } = {},
) => call(app, null, method, url, { ...o, headers: a.headers, csrf: false });

describe('agents, scopes and tokens (REQ-1.17)', () => {
  it('project admins create agents in their project; workspace admins also without one', async () => {
    expectProblem(
      await call(app, carl, 'POST', '/api/v1/agents', {
        body: { name: 'x', project: key, scope: 'read' },
      }),
      403,
      'FORBIDDEN',
    );
    const noProject = expectProblem(
      await call(app, alice, 'POST', '/api/v1/agents', { body: { name: 'x' } }),
      403,
      'FORBIDDEN',
    );
    expect(noProject.hint).toMatch(/project/);
    const free = await call(app, wanda, 'POST', '/api/v1/agents', {
      body: { name: 'Unassigned', description: 'spare' },
    });
    expect(free.statusCode).toBe(201);
    expect(free.json()).toMatchObject({ name: 'Unassigned', scopes: [], disabledAt: null });

    const created = await call(app, alice, 'POST', '/api/v1/agents', {
      body: { name: 'Reviewer bot', project: key, scope: 'read' },
    });
    expect(created.statusCode).toBe(201);
    const id = created.json().id as string;
    expect(created.json()).toMatchObject({
      name: 'Reviewer bot',
      createdBy: alice.id,
      scopes: [{ project: key, scope: 'read' }],
    });

    // Project admins see agents of their projects and unassigned ones.
    const list = (await call(app, alice, 'GET', '/api/v1/agents')).json().items as {
      id: string;
    }[];
    expect(list.map((a) => a.id)).toEqual(expect.arrayContaining([id, bot.id, free.json().id]));
    const scoped = (await call(app, rita, 'GET', `/api/v1/agents?project=${key}`)).json().items;
    expect(scoped.map((a: { id: string }) => a.id).sort()).toEqual([id, bot.id].sort());

    const renamed = await call(app, alice, 'PATCH', `/api/v1/agents/${id}`, {
      body: { name: 'Review bot' },
    });
    expect(renamed.json().name).toBe('Review bot');
    expectProblem(
      await call(app, carl, 'PATCH', `/api/v1/agents/${id}`, { body: { name: 'x' } }),
      403,
      'FORBIDDEN',
    );
    // Scope changes: project admins only.
    expectProblem(
      await call(app, bob, 'PUT', `${P()}/agents/${id}/scope`, { body: { scope: 'propose' } }),
      403,
      'FORBIDDEN',
    );
    const set = await call(app, alice, 'PUT', `${P()}/agents/${id}/scope`, {
      body: { scope: 'propose' },
    });
    expect(set.json()).toEqual({ agent: id, project: key, scope: 'propose' });
    const removed = await call(app, alice, 'DELETE', `${P()}/agents/${id}/scope`);
    expect(removed.json()).toEqual({ agent: id, project: key, scope: null });
    expectProblem(
      await call(app, alice, 'PUT', `${P()}/agents/${randomId()}/scope`, {
        body: { scope: 'read' },
      }),
      404,
      'NOT_FOUND',
    );

    const disabled = await call(app, alice, 'DELETE', `/api/v1/agents/${id}`);
    expect(disabled.json().disabledAt).not.toBeNull();
    const enabled = await call(app, alice, 'PATCH', `/api/v1/agents/${id}`, {
      body: { disabled: false },
    });
    expect(enabled.json().disabledAt).toBeNull();

    // Agents never manage agents.
    expectProblem(await asAgent(bot, 'GET', '/api/v1/agents'), 403, 'FORBIDDEN');
    expectProblem(
      await asAgent(bot, 'POST', `/api/v1/agents/${bot.id}/tokens`, {
        body: { name: 'more', expiresInDays: 1 },
      }),
      403,
      'FORBIDDEN',
    );

    const audit = await call(app, bob, 'GET', `${P()}/audit?objectType=agent_scope`);
    expect(audit.json().items.map((e: { action: string }) => e.action)).toContain(
      'agent.scope_set',
    );
    const actions = (
      await db
        .selectFrom('audit_log')
        .select('action')
        .where('object_id', 'like', `%${id}%`)
        .orderBy('id')
        .execute()
    ).map((r) => r.action);
    expect(actions).toEqual([
      'agent.created',
      'agent.scope_set',
      'agent.updated',
      'agent.scope_set',
      'agent.scope_set',
      'agent.disabled',
      'agent.updated',
    ]);
  });

  it('tokens: plaintext once, only SHA-256 stored (AC-1.17.2), expiry mandatory', async () => {
    const created = await call(app, alice, 'POST', `/api/v1/agents/${bot.id}/tokens`, {
      body: { name: 'ci', expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString() },
    });
    expect(created.statusCode).toBe(201);
    expect(created.headers['cache-control']).toBe('no-store');
    const token = created.json().token as string;
    expect(token).toMatch(TOKEN_RE);
    expect(created.json()).toMatchObject({ name: 'ci', status: 'active', revokedAt: null });
    expect(token.startsWith(`sh_${created.json().prefix}_`)).toBe(true);

    const list = await call(app, alice, 'GET', `/api/v1/agents/${bot.id}/tokens`);
    expect(list.body).not.toContain(token);
    expect(list.json().items).toHaveLength(2);
    for (const t of list.json().items) expect(t).not.toHaveProperty('token');

    // No plaintext anywhere in the token table or the audit log.
    const secret = token.split('_').slice(2).join('_');
    const rows = await db.selectFrom('agent_tokens').selectAll().execute();
    const dump = JSON.stringify(rows);
    expect(dump).not.toContain(token);
    expect(dump).not.toContain(secret);
    const mine = rows.find((r) => r.id === created.json().id)!;
    expect(mine.secret_hash).toBe(createHash('sha256').update(secret).digest('hex'));
    const audit = JSON.stringify(await db.selectFrom('audit_log').selectAll().execute());
    expect(audit).not.toContain(secret);

    for (const body of [
      { name: 'x' },
      { name: 'x', expiresInDays: 366 },
      { name: 'x', expiresInDays: 0 },
      { name: 'x', expiresAt: new Date(Date.now() + 400 * 86_400_000).toISOString() },
      { name: 'x', expiresAt: new Date(Date.now() - 1000).toISOString() },
      { name: 'x', expiresInDays: 3, expiresAt: new Date().toISOString() },
    ]) {
      expectProblem(
        await call(app, alice, 'POST', `/api/v1/agents/${bot.id}/tokens`, { body }),
        400,
        'VALIDATION_FAILED',
      );
    }
    expectProblem(
      await call(app, carl, 'POST', `/api/v1/agents/${bot.id}/tokens`, {
        body: { name: 'x', expiresInDays: 1 },
      }),
      403,
      'FORBIDDEN',
    );
  });

  it('revoked, expired, unknown or disabled tokens get 401 with hint (AC-1.17.1)', async () => {
    expect((await asAgent(bot, 'GET', `${P()}`)).statusCode).toBe(200);
    const unknown = { ...bot, headers: { authorization: `Bearer sh_aaaaaaaa_${'A'.repeat(43)}` } };
    const malformed = { ...bot, headers: { authorization: 'Bearer nonsense' } };
    for (const a of [unknown, malformed]) {
      const p = expectProblem(await asAgent(a, 'GET', P()), 401, 'UNAUTHENTICATED');
      expect(p.hint).toBe(BAD_TOKEN_HINT);
    }
    // Wrong secret with a valid prefix.
    const prefix = bot.token.slice(0, 12);
    const wrong = { ...bot, headers: { authorization: `Bearer ${prefix}${'B'.repeat(43)}` } };
    expectProblem(await asAgent(wrong, 'GET', P()), 401, 'UNAUTHENTICATED');

    // Bearer wins over a valid session cookie.
    const both = await call(app, alice, 'GET', P(), {
      headers: { authorization: unknown.headers.authorization },
    });
    expectProblem(both, 401, 'UNAUTHENTICATED');

    // Expired.
    const second = await createTestAgent(app, alice, key, 'propose', 'second');
    await db
      .updateTable('agent_tokens')
      .set({
        created_at: new Date(Date.now() - 2 * 86_400_000),
        expires_at: new Date(Date.now() - 1000),
      })
      .where('id', '=', second.tokenId)
      .execute();
    expect(expectProblem(await asAgent(second, 'GET', P()), 401, 'UNAUTHENTICATED').hint).toBe(
      BAD_TOKEN_HINT,
    );

    // Revoked: immediately.
    const rev = await call(
      app,
      alice,
      'POST',
      `/api/v1/agents/${bot.id}/tokens/${bot.tokenId}/revoke`,
    );
    expect(rev.json()).toMatchObject({ status: 'revoked' });
    expectProblem(await asAgent(bot, 'GET', P()), 401, 'UNAUTHENTICATED');

    // Disabled agent.
    const third = await createTestAgent(app, alice, key, 'read', 'third');
    expect((await asAgent(third, 'GET', P())).statusCode).toBe(200);
    await call(app, alice, 'DELETE', `/api/v1/agents/${third.id}`);
    expectProblem(await asAgent(third, 'GET', P()), 401, 'UNAUTHENTICATED');

    const actions = (
      await db
        .selectFrom('audit_log')
        .select(['action', 'actor_kind'])
        .where('object_id', '=', `${bot.id}/${bot.tokenId}`)
        .orderBy('id')
        .execute()
    ).map((r) => r.action);
    expect(actions).toEqual(['agent.token_created', 'agent.token_revoked']);
  });

  it('updates last_used_at at most once per minute; bearer needs no CSRF header', async () => {
    const before = await db
      .selectFrom('agent_tokens')
      .select('last_used_at')
      .where('id', '=', bot.tokenId)
      .executeTakeFirstOrThrow();
    expect(before.last_used_at).toBeNull();
    await asAgent(bot, 'GET', P());
    const first = await db
      .selectFrom('agent_tokens')
      .select('last_used_at')
      .where('id', '=', bot.tokenId)
      .executeTakeFirstOrThrow();
    expect(first.last_used_at).not.toBeNull();
    await asAgent(bot, 'GET', P());
    const again = await db
      .selectFrom('agent_tokens')
      .select('last_used_at')
      .where('id', '=', bot.tokenId)
      .executeTakeFirstOrThrow();
    expect(again.last_used_at!.getTime()).toBe(first.last_used_at!.getTime());

    const q = await asAgent(bot, 'POST', `${P()}/questions`, {
      body: { task: 'TASK-1', text: 'Which PSP?' },
    });
    expect(q.statusCode).toBe(201);
  });

  it('/api/v1/me describes humans and agents with scopes', async () => {
    const human = await call(app, alice, 'GET', '/api/v1/me');
    expect(human.json()).toMatchObject({
      kind: 'human',
      id: alice.id,
      projects: expect.arrayContaining([{ project: key, role: 'admin' }]),
    });
    const agent = await asAgent(bot, 'GET', '/api/v1/me');
    expect(agent.json()).toEqual({
      kind: 'agent',
      id: bot.id,
      name: 'claude',
      tokenId: bot.tokenId,
      tokenExpiresAt: expect.any(String),
      scopes: [{ project: key, scope: 'propose' }],
      catalogScopes: [],
    });
  });

  it('read tokens cannot claim (AC-1.17.3); agents without scope see nothing', async () => {
    const reader = await createTestAgent(app, alice, key, 'read', 'reader');
    expect((await asAgent(reader, 'GET', `${P()}/tasks/TASK-1`)).statusCode).toBe(200);
    const p = expectProblem(
      await asAgent(reader, 'POST', `${P()}/tasks/TASK-1/claim`),
      403,
      'SCOPE_INSUFFICIENT',
    );
    expect(p.hint).toMatch(/propose/);

    // Another project without a scope for the agent.
    const other = projectKey();
    await call(app, alice, 'POST', '/api/v1/projects', { body: { key: other, name: 'Other' } });
    expectProblem(await asAgent(bot, 'GET', `/api/v1/projects/${other}`), 403, 'FORBIDDEN');
    expectProblem(await asAgent(bot, 'GET', `/api/v1/projects/${other}/specs`), 403, 'FORBIDDEN');
    expectProblem(await asAgent(bot, 'GET', '/api/v1/projects/NOPE1'), 404, 'NOT_FOUND');
    const visible = (await asAgent(bot, 'GET', '/api/v1/projects')).json().items;
    expect(visible.map((x: { key: string }) => x.key)).toEqual([key]);
  });

  it('propose tokens work tasks, propose, ask and draft via REST; approvals stay human', async () => {
    const claim = await asAgent(bot, 'POST', `${P()}/tasks/TASK-1/claim`);
    expect(claim.statusCode).toBe(200);
    expect(claim.json()).toMatchObject({
      status: 'in_progress',
      assignee: { kind: 'agent', id: bot.id, label: 'claude' },
    });
    const notes = await asAgent(bot, 'PATCH', `${P()}/tasks/TASK-1`, {
      body: { notes: 'PSP wired' },
      ifMatch: claim.json().version,
    });
    expect(notes.statusCode).toBe(200);
    const ev = await asAgent(bot, 'POST', `${P()}/tasks/TASK-1/evidence`, {
      body: { type: 'pr', url: 'https://git.example/pr/1' },
    });
    expect(ev.statusCode).toBe(201);
    const review = await asAgent(bot, 'PATCH', `${P()}/tasks/TASK-1`, {
      body: { status: 'in_review' },
      ifMatch: ev.json().version,
    });
    expect(review.json().status).toBe('in_review');
    const dec = await asAgent(bot, 'POST', `${P()}/decisions`, {
      body: { title: 'Use Stripe', requirements: ['REQ-1.1'], originTask: 'TASK-1' },
    });
    expect(dec.statusCode).toBe(201);
    expect(dec.json()).toMatchObject({ status: 'proposed', origin: { kind: 'agent' } });
    const q = await asAgent(bot, 'POST', `${P()}/questions`, {
      body: { spec: 'SPEC-1', anchor: { kind: 'requirement', key: 'REQ-1.1' }, text: 'Refunds?' },
    });
    expect(q.statusCode).toBe(201);
    const draft = await asAgent(bot, 'POST', `${P()}/specs/SPEC-1/revisions`, {
      body: { content: content('Customers pay by card or wallet.') },
    });
    expect(draft.statusCode).toBe(201);
    expect(draft.json().revision).toMatchObject({
      number: 2,
      authorKind: 'agent',
      approved: false,
    });
    const sub = await asAgent(bot, 'POST', `${P()}/specs/SPEC-1/revisions/2/submit`, {
      ifMatch: 1,
    });
    expect(sub.statusCode).toBe(200);

    // Approve and accept are human-only, with a hint.
    const ap = expectProblem(
      await asAgent(bot, 'POST', `${P()}/specs/SPEC-1/revisions/2/approve`, { ifMatch: 2 }),
      403,
      'HUMAN_APPROVAL_REQUIRED',
    );
    expect(ap.hint).toMatch(/review/);
    const ac = expectProblem(
      await asAgent(bot, 'POST', `${P()}/decisions/ADR-1/accept`, { ifMatch: 1 }),
      403,
      'HUMAN_APPROVAL_REQUIRED',
    );
    expect(ac.hint).toMatch(/human maintainer/);

    // Every agent write is audited with agent id and token id.
    const audit = await call(app, bob, 'GET', `${P()}/audit?actorKind=agent&limit=200`);
    const items = audit.json().items as {
      action: string;
      actor: { kind: string; id: string; tokenId: string };
    }[];
    expect(items.map((e) => e.action).sort()).toEqual(
      [
        'task.claimed',
        'task.updated',
        'task.evidence_added',
        'task.status_changed',
        'decision.proposed',
        'question.asked',
        'spec.draft_created',
        'spec.revision_submitted',
      ].sort(),
    );
    for (const e of items) {
      expect(e.actor).toMatchObject({ kind: 'agent', id: bot.id, tokenId: bot.tokenId });
    }
  });

  it('never logs the token', async () => {
    logs.lines.length = 0;
    await asAgent(bot, 'GET', P());
    await asAgent(bot, 'POST', `${P()}/tasks/TASK-1/claim`);
    await call(app, null, 'GET', P(), {
      headers: { authorization: `${bot.headers.authorization}x` },
    });
    const created = await call(app, alice, 'POST', `/api/v1/agents/${bot.id}/tokens`, {
      body: { name: 'log', expiresInDays: 1 },
    });
    const fresh = created.json().token as string;
    expect(logs.lines.length).toBeGreaterThan(3);
    for (const t of [bot.token, fresh]) {
      expect(logs.text).not.toContain(t);
      expect(logs.text).not.toContain(t.slice(12));
    }
  });
});

const randomId = () => '00000000-0000-4000-8000-000000000000';

describe('context bundle (REQ-1.21)', () => {
  const bundle = (url: string, accept = 'text/markdown') =>
    call(app, null, 'GET', url, { headers: { ...bot.headers, accept } });

  it('task bundle: header, task, verbatim REQ/AC, sections, decisions, answers, refs', async () => {
    // Project-wide accepted decision, a linked one, and a merely proposed one.
    for (const body of [
      { title: 'Postgres everywhere', scope: 'project', decision: 'We use PostgreSQL.' },
      {
        title: 'Card PSP',
        scope: 'spec',
        specs: ['SPEC-1'],
        requirements: ['REQ-1.1'],
        decision: 'Stripe it is.',
        consequences: 'Vendor lock-in.',
      },
      { title: 'Proposed only', scope: 'project', decision: 'Maybe.' },
    ]) {
      expect((await call(app, carl, 'POST', `${P()}/decisions`, { body })).statusCode).toBe(201);
    }
    for (const adr of ['ADR-1', 'ADR-2']) {
      const r = await call(app, bob, 'POST', `${P()}/decisions/${adr}/accept`, { ifMatch: 1 });
      expect(r.statusCode).toBe(200);
    }
    const q = await call(app, carl, 'POST', `${P()}/questions`, {
      body: { task: 'TASK-1', text: 'Which currency?' },
    });
    await call(app, carl, 'POST', `${P()}/questions/${q.json().id}/answer`, {
      body: { answer: 'EUR only.' },
      ifMatch: 1,
    });
    const open = await call(app, carl, 'POST', `${P()}/questions`, {
      body: { task: 'TASK-1', text: 'Still open?' },
    });
    expect(open.statusCode).toBe(201);
    await call(app, carl, 'POST', `${P()}/tasks/TASK-1/external-refs`, {
      body: { system: 'github', type: 'issue', url: 'https://github.com/a/b/issues/7' },
    });

    const res = await bundle(`${P()}/tasks/TASK-1/context`);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/markdown/);
    const md = res.body;
    const lines = md.split('\n');
    expect(lines[0]).toBe('# Context bundle – TASK-1');
    expect(lines[1]).toMatch(
      new RegExp(
        `^> Spec SPEC-1 · revision 1 \\(approved \\d{4}-\\d{2}-\\d{2}\\) · project ${key} · generated \\d{4}-`,
      ),
    );
    expect(md).not.toContain('STALE');
    expect(md).not.toContain('NOT APPROVED');
    const headings = lines.filter((l) => l.startsWith('## '));
    // REQ-1.32 deliberately added "## Working agreement" right after the header.
    expect(headings).toEqual([
      '## Working agreement',
      '## Task',
      '## Requirements',
      '## Acceptance criteria',
      '## Context and problem',
      '## Non-goals',
      '## Constraints',
      '## Decisions',
      '## Answered questions',
      '## References',
    ]);
    expect(md).toContain(REQ1);
    expect(md).toContain(AC1);
    expect(md).toContain('### REQ-1.1 (Must)');
    expect(md).not.toContain('Pay by invoice'); // not linked
    expect(md).toContain('PCI DSS applies.');
    expect(md).toContain('Wire the PSP.');
    // Linked decision first, then project-wide; proposed ones never.
    expect(md.indexOf('### ADR-2 – Card PSP')).toBeGreaterThan(0);
    expect(md.indexOf('### ADR-2')).toBeLessThan(md.indexOf('### ADR-1 – Postgres everywhere'));
    expect(md).toContain('Stripe it is.');
    expect(md).toContain('Vendor lock-in.');
    expect(md).not.toContain('Proposed only');
    expect(md).toContain('EUR only.');
    expect(md).not.toContain('Still open?');
    expect(md).toContain('https://github.com/a/b/issues/7');

    // Deterministic apart from the timestamp.
    const again = await bundle(`${P()}/tasks/TASK-1/context`);
    const strip = (s: string) => s.replace(/generated \S+/, '');
    expect(strip(again.body)).toBe(strip(md));

    // JSON via ?format=json or Accept.
    for (const r of [
      await bundle(`${P()}/tasks/TASK-1/context?format=json`),
      await bundle(`${P()}/tasks/TASK-1/context`, 'application/json'),
    ]) {
      expect(r.headers['content-type']).toMatch(/^application\/json/);
      expect(r.json()).toMatchObject({
        markdown: expect.stringContaining('# Context bundle – TASK-1'),
        meta: { spec: 'SPEC-1', revision: 1, approvedAt: expect.any(String), stale: false },
      });
    }
  });

  it('stale tasks carry a warning with the changes (AC-1.21.1)', async () => {
    const d = await call(app, carl, 'POST', `${P()}/specs/SPEC-1/revisions`, {
      body: { content: content('Customers pay by card, wallet or voucher.') },
    });
    expect(d.statusCode).toBe(201);
    await approve(2);
    expect((await call(app, rita, 'GET', `${P()}/tasks/TASK-1`)).json().stale).toBe(true);
    const r = await bundle(`${P()}/tasks/TASK-1/context?format=json`);
    const { markdown, meta } = r.json();
    expect(meta).toMatchObject({ revision: 2, stale: true });
    const warning = markdown.split('\n')[2] as string;
    expect(warning).toMatch(/^> ⚠ STALE: /);
    expect(warning).toContain('REQ-1.1 changed');
    expect(warning).toMatch(/[Rr]ebase/);
    expect(markdown).toContain('Customers pay by card, wallet or voucher.');
    expect(markdown).not.toContain(REQ1);
  });

  it('an accepted decision appears in the next bundle, a proposed one does not (AC-1.21.2)', async () => {
    const prop = await asAgent(bot, 'POST', `${P()}/decisions`, {
      body: { title: 'Retry payments', requirements: ['REQ-1.1'], decision: 'Retry 3 times.' },
    });
    expect(prop.statusCode).toBe(201);
    expect((await bundle(`${P()}/tasks/TASK-1/context`)).body).not.toContain('Retry payments');
    await call(app, bob, 'POST', `${P()}/decisions/${prop.json().key}/accept`, { ifMatch: 1 });
    const md = (await bundle(`${P()}/tasks/TASK-1/context`)).body;
    expect(md).toContain(`### ${prop.json().key} – Retry payments`);
    expect(md).toContain('Retry 3 times.');
  });

  it('spec bundle: all requirements; explicit drafts marked NOT APPROVED', async () => {
    const md = (await bundle(`${P()}/specs/SPEC-1/context`)).body;
    expect(md.split('\n')[0]).toBe('# Context bundle – SPEC-1');
    expect(md).not.toContain('## Task');
    expect(md).toContain(REQ1);
    expect(md).toContain('Pay by invoice');
    expect(md).not.toContain('NOT APPROVED');
    await call(app, carl, 'POST', `${P()}/specs/SPEC-1/revisions`, {
      body: { content: content('Draft text') },
    });
    const draft = await bundle(`${P()}/specs/SPEC-1/context?revision=2&format=json`);
    expect(draft.json().meta).toMatchObject({ revision: 2, approvedAt: null });
    expect(draft.json().markdown.split('\n')[2]).toMatch(/^> ⚠ NOT APPROVED/);
    expect(draft.json().markdown).toContain('Draft text');
    // Default stays on the approved revision.
    expect((await bundle(`${P()}/specs/SPEC-1/context`)).body).not.toContain('Draft text');
    expectProblem(
      await bundle(`${P()}/tasks/TASK-9/context`, 'application/json'),
      404,
      'NOT_FOUND',
    );
    // Humans can read it too (UI "Kontext für Agenten kopieren").
    expect(
      (await call(app, rita, 'GET', `${P()}/specs/SPEC-1/context?format=json`)).statusCode,
    ).toBe(200);
  });
});

describe('OpenAPI (REQ-1.19)', () => {
  it('documents bearer auth and request + response schemas for every /api/v1 route', async () => {
    const doc = (await call(app, null, 'GET', '/api/v1/openapi.json')).json() as {
      components: { securitySchemes: Record<string, { type: string; scheme?: string }> };
      paths: Record<string, Record<string, Operation>>;
    };
    type Operation = {
      parameters?: { in: string; name: string; schema?: unknown }[];
      requestBody?: { content: Record<string, { schema?: unknown }> };
      responses?: Record<string, { content?: Record<string, { schema?: unknown }> }>;
    };
    expect(doc.components.securitySchemes.bearer).toMatchObject({ type: 'http', scheme: 'bearer' });
    const missing: string[] = [];
    let count = 0;
    for (const [path, ops] of Object.entries(doc.paths)) {
      if (!path.startsWith('/api/v1/')) continue;
      for (const [method, op] of Object.entries(ops)) {
        count++;
        const id = `${method.toUpperCase()} ${path}`;
        for (const name of [...path.matchAll(/\{(\w+)\}/g)].map((m) => m[1])) {
          if (!op.parameters?.some((p) => p.in === 'path' && p.name === name && p.schema))
            missing.push(`${id}: path parameter ${name}`);
        }
        if (['post', 'put', 'patch'].includes(method)) {
          const schemas = Object.values(op.requestBody?.content ?? {});
          if (schemas.length === 0 || schemas.some((c) => !c.schema))
            missing.push(`${id}: request body`);
        }
        const ok = Object.entries(op.responses ?? {}).filter(([code]) => /^2/.test(code));
        if (ok.length === 0) missing.push(`${id}: success response`);
        for (const [code, r] of ok) {
          const contents = Object.values(r.content ?? {});
          if (code !== '204' && (contents.length === 0 || contents.some((c) => !c.schema)))
            missing.push(`${id}: ${code} schema`);
        }
        const problem = op.responses?.['4XX']?.content;
        if (!problem || !Object.values(problem)[0]?.schema) missing.push(`${id}: 4XX problem`);
      }
    }
    expect(missing).toEqual([]);
    expect(count).toBeGreaterThan(80);
  });
});
