import { randomUUID } from 'node:crypto';
import { setAgentScopeResolver, type AgentActor } from '@spechub/core';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { call, db, devLogin, expectProblem, makeApp, projectKey, type Session } from './helpers.ts';

/** Solo mode via REST (REQ-1.28, ADR-20). */

let app: FastifyInstance;
let alice: Session; // project admin and spec author (the solo user)
let bob: Session; // maintainer
let key: string;

const bot: AgentActor = {
  kind: 'agent',
  agentId: randomUUID(),
  tokenId: randomUUID(),
  displayName: 'claude',
};
const AGENT = { authorization: 'Bearer test-agent' };

beforeAll(async () => {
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
  setAgentScopeResolver(async (_db, agent) =>
    agent.agentId === bot.agentId ? 'propose' : undefined,
  );
});
afterAll(async () => {
  setAgentScopeResolver(null);
  await app.close();
});

const P = () => `/api/v1/projects/${key}`;
const R = () => `${P()}/specs/SPEC-1/revisions/1`;

async function setMode(mode: string, who: Session = alice) {
  const p = (await call(app, alice, 'GET', P())).json();
  return call(app, who, 'PATCH', P(), { body: { approvalMode: mode }, ifMatch: p.version });
}

beforeEach(async () => {
  key = projectKey();
  await call(app, alice, 'POST', '/api/v1/projects', { body: { key, name: 'Solo' } });
  await call(app, alice, 'PUT', `${P()}/members/${bob.id}`, { body: { role: 'maintainer' } });
  const spec = await call(app, alice, 'POST', `${P()}/specs`, {
    body: { title: 'Alone', content: { requirements: [{ priority: 'must', text: 'Works' }] } },
  });
  expect(spec.statusCode).toBe(201);
  expect((await call(app, alice, 'POST', `${R()}/submit`, { ifMatch: 1 })).statusCode).toBe(200);
});

describe('approval mode (REST)', () => {
  it('PATCH approvalMode: admin only, validated, audited; GET exposes it', async () => {
    expect((await call(app, bob, 'GET', P())).json()).toMatchObject({ approvalMode: 'team' });
    expectProblem(await setMode('solo', bob), 403, 'FORBIDDEN');
    expectProblem(await setMode('alone'), 400, 'VALIDATION_FAILED');
    const res = await setMode('solo');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ approvalMode: 'solo', requiredApprovals: 1, version: 2 });
    const audit = await db
      .selectFrom('audit_log')
      .select(['action', 'before', 'after'])
      .where('object_type', '=', 'project')
      .where('object_id', '=', key)
      .where('action', '=', 'project.updated')
      .execute();
    expect(audit).toEqual([
      {
        action: 'project.updated',
        before: expect.objectContaining({ approvalMode: 'team' }),
        after: expect.objectContaining({ approvalMode: 'solo' }),
      },
    ]);
  });

  it('OpenAPI documents approvalMode and the approve override body', async () => {
    const doc = (await app.inject({ method: 'GET', url: '/api/v1/openapi.json' })).body;
    expect(doc).toContain('approvalMode');
    expect(doc).toContain('override');
  });
});

describe('solo mode approvals (REST)', () => {
  it('AC-1.28.1: author overrides an own unresolved comment with a reason', async () => {
    expect((await setMode('solo')).statusCode).toBe(200);
    const c = await call(app, alice, 'POST', `${R()}/comments`, {
      body: { anchor: { kind: 'section', key: 'goals' }, body: 'Note to self' },
    });
    expect(c.statusCode).toBe(201);
    const threadId = c.json().threadId;
    const blocked = expectProblem(
      await call(app, alice, 'POST', `${R()}/approve`, { ifMatch: 2 }),
      409,
      'APPROVAL_BLOCKED',
    ) as ReturnType<typeof expectProblem> & { details: unknown };
    expect(blocked.hint).toMatch(/solo mode/i);
    expect(blocked.details).toMatchObject({
      openComments: [{ id: threadId }],
      overrideAllowed: true,
    });
    const ok = await call(app, alice, 'POST', `${R()}/approve`, {
      ifMatch: 2,
      body: { override: { reason: 'Reminder only' } },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.headers.etag).toBe('"3"');
    expect(ok.json().revision).toMatchObject({
      status: 'approved',
      approvedWithOverride: true,
      approvals: [
        {
          userId: alice.id,
          override: true,
          overrideReason: 'Reminder only',
          openPoints: { openComments: [{ id: threadId }], blockingQuestions: [] },
        },
      ],
    });
    const got = await call(app, bob, 'GET', `${P()}/specs/SPEC-1?revision=1`);
    expect(got.json().revision).toMatchObject({ approvedWithOverride: true });
    const audit = await db
      .selectFrom('audit_log')
      .select(['action', 'after'])
      .where('object_id', '=', `${key}/SPEC-1/1`)
      .where('action', '=', 'spec.revision_approved')
      .executeTakeFirstOrThrow();
    expect(audit.after).toMatchObject({
      override: { reason: 'Reminder only', openPoints: { openComments: [{ id: threadId }] } },
    });
  });

  it('AC-1.28.2: override without reason is rejected with a hint', async () => {
    await setMode('solo');
    await call(app, alice, 'POST', `${R()}/comments`, {
      body: { anchor: { kind: 'section', key: 'goals' }, body: 'Open' },
    });
    for (const body of [{ override: { reason: '  ' } }, { override: {} }]) {
      const p = expectProblem(
        await call(app, alice, 'POST', `${R()}/approve`, { ifMatch: 2, body }),
        400,
        'VALIDATION_FAILED',
      );
      expect(p.hint).toBeTruthy();
    }
    const v = await call(app, alice, 'GET', `${P()}/specs/SPEC-1?revision=1`);
    expect(v.json().revision).toMatchObject({ status: 'in_review', approvals: [] });
  });

  it('AC-1.28.3: agents get HUMAN_APPROVAL_REQUIRED for approve and accept in solo mode', async () => {
    await setMode('solo');
    expectProblem(
      await call(app, null, 'POST', `${R()}/approve`, {
        headers: AGENT,
        ifMatch: 2,
        body: { override: { reason: 'x' } },
      }),
      403,
      'HUMAN_APPROVAL_REQUIRED',
    );
    const d = await call(app, null, 'POST', `${P()}/decisions`, {
      headers: AGENT,
      body: { title: 'Agent idea' },
    });
    expect(d.statusCode).toBe(201);
    expectProblem(
      await call(app, null, 'POST', `${P()}/decisions/ADR-1/accept`, {
        headers: AGENT,
        ifMatch: 1,
      }),
      403,
      'HUMAN_APPROVAL_REQUIRED',
    );
    const own = await call(app, alice, 'POST', `${P()}/decisions`, { body: { title: 'Mine' } });
    const acc = await call(app, alice, 'POST', `${P()}/decisions/ADR-2/accept`, {
      ifMatch: own.json().version,
    });
    expect(acc.statusCode).toBe(200);
    expect(acc.json()).toMatchObject({ status: 'accepted', decider: 'Alice' });
  });

  it('solo author approves without open points; team mode rejects author and override', async () => {
    expectProblem(
      await call(app, bob, 'POST', `${R()}/approve`, {
        ifMatch: 2,
        body: { override: { reason: 'x' } },
      }),
      400,
      'VALIDATION_FAILED',
    );
    expectProblem(
      await call(app, alice, 'POST', `${R()}/approve`, { ifMatch: 2 }),
      403,
      'FORBIDDEN',
    );
    await setMode('solo');
    const ok = await call(app, alice, 'POST', `${R()}/approve`, { ifMatch: 2 });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().revision).toMatchObject({
      status: 'approved',
      approvedWithOverride: false,
      approvals: [{ userId: alice.id, override: false, overrideReason: null }],
    });
  });
});
