import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  call,
  createTestAgent,
  db,
  devLogin,
  expectProblem,
  makeApp,
  projectKey,
  type Session,
  type TestAgent,
} from './helpers.ts';

/** Chat decisions and mandates via REST (REQ-1.29, ADR-21). */

let app: FastifyInstance;
let alice: Session; // project admin and spec author
let bob: Session; // maintainer
let key: string;
let bot: TestAgent;

beforeAll(async () => {
  ({ app } = await makeApp());
  alice = await devLogin(app, 'Alice');
  bob = await devLogin(app, 'Bob');
});
afterAll(async () => {
  await app.close();
});

const P = () => `/api/v1/projects/${key}`;
const R = () => `${P()}/specs/SPEC-1/revisions/1`;

async function patchProject(body: Record<string, unknown>) {
  const p = (await call(app, alice, 'GET', P())).json();
  return call(app, alice, 'PATCH', P(), { body, ifMatch: p.version });
}

const record = (quote = 'Ja, abnehmen.', human: Session = bob) =>
  call(app, null, 'POST', `${P()}/chat-decisions`, {
    headers: bot.headers,
    body: {
      humanUserId: human.id,
      action: 'approve_revision',
      target: { spec: 'SPEC-1', revision: 1 },
      quote,
    },
  });

beforeEach(async () => {
  key = projectKey();
  await call(app, alice, 'POST', '/api/v1/projects', { body: { key, name: 'Chat' } });
  await call(app, alice, 'PUT', `${P()}/members/${bob.id}`, { body: { role: 'maintainer' } });
  await call(app, alice, 'POST', `${P()}/specs`, {
    body: { title: 'Chat', content: { requirements: [{ priority: 'must', text: 'Works' }] } },
  });
  expect((await call(app, alice, 'POST', `${R()}/submit`, { ifMatch: 1 })).statusCode).toBe(200);
  bot = await createTestAgent(app, alice, key, 'propose');
});

describe('project setting (REST)', () => {
  it('GET exposes chatDecisions; PATCH validates delegation against solo mode', async () => {
    expect((await call(app, bob, 'GET', P())).json()).toMatchObject({ chatDecisions: 'confirm' });
    const bad = expectProblem(
      await patchProject({ chatDecisions: 'delegation' }),
      400,
      'VALIDATION_FAILED',
    );
    expect(bad.hint).toMatch(/solo/);
    const ok = await patchProject({ approvalMode: 'solo', chatDecisions: 'delegation' });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ approvalMode: 'solo', chatDecisions: 'delegation' });
  });
});

describe('confirm mode (REST)', () => {
  it('AC-1.29.1: agent records, revision stays in review, the human confirms', async () => {
    const res = await record();
    expect(res.statusCode).toBe(201);
    const d = res.json();
    expect(d).toMatchObject({ status: 'pending', mode: 'confirm', tokenId: bot.tokenId });
    expect(
      (await call(app, bob, 'GET', `${P()}/specs/SPEC-1?revision=1`)).json().revision.status,
    ).toBe('in_review');
    const inbox = await call(app, bob, 'GET', '/api/v1/chat-decisions?status=pending');
    expect(inbox.json().items).toEqual([
      expect.objectContaining({ id: d.id, quote: 'Ja, abnehmen.' }),
    ]);
    expect((await call(app, alice, 'GET', '/api/v1/chat-decisions')).json().items).toEqual([]);
    expect(
      (await call(app, alice, 'GET', '/api/v1/chat-decisions?all=true')).json().items,
    ).toHaveLength(1);
    // Only the named human confirms; agents cannot use the inbox.
    expectProblem(
      await call(app, alice, 'POST', `/api/v1/chat-decisions/${d.id}/confirm`),
      403,
      'FORBIDDEN',
    );
    expectProblem(
      await call(app, null, 'POST', `/api/v1/chat-decisions/${d.id}/confirm`, {
        headers: bot.headers,
      }),
      403,
      'FORBIDDEN',
    );
    const ok = await call(app, bob, 'POST', `/api/v1/chat-decisions/${d.id}/confirm`);
    expect(ok.statusCode).toBe(200);
    expect(ok.json().status).toBe('confirmed');
    const s = (await call(app, bob, 'GET', `${P()}/specs/SPEC-1?revision=1`)).json();
    expect(s.revision.status).toBe('approved');
    expect(s.revision.approvals[0]).toMatchObject({
      userId: bob.id,
      viaChat: { quote: 'Ja, abnehmen.', agentLabel: 'claude', tokenId: bot.tokenId },
    });
    // History of the revision shows human + agent + token + quote.
    const audit = await db
      .selectFrom('audit_log')
      .select(['actor_kind', 'actor_user_id', 'after'])
      .where('action', '=', 'spec.revision_approved')
      .where('object_id', '=', `${key}/SPEC-1/1`)
      .executeTakeFirstOrThrow();
    expect(audit).toMatchObject({
      actor_kind: 'human',
      actor_user_id: bob.id,
      after: expect.objectContaining({
        via: 'chat',
        quote: 'Ja, abnehmen.',
        recordedBy: { agentId: bot.id, label: 'claude', tokenId: bot.tokenId },
      }),
    });
  });

  it('discard and batch confirm; mode off and agent hints', async () => {
    const d1 = (await record()).json();
    expectProblem(await record('nochmal'), 409, 'CONFLICT');
    const discard = await call(app, bob, 'POST', `/api/v1/chat-decisions/${d1.id}/discard`);
    expect(discard.json().status).toBe('discarded');
    const d2 = (await record('Doch abnehmen.')).json();
    const batch = await call(app, bob, 'POST', '/api/v1/chat-decisions/batch-confirm', {
      body: { ids: [d1.id, d2.id] },
    });
    expect(batch.statusCode).toBe(200);
    expect(batch.json().items).toEqual([
      expect.objectContaining({
        id: d1.id,
        ok: false,
        error: expect.objectContaining({ code: 'INVALID_TRANSITION' }),
      }),
      expect.objectContaining({ id: d2.id, ok: true, status: 'confirmed' }),
    ]);
    // Agents asking to approve get pointed to chat decisions.
    const human = expectProblem(
      await call(app, null, 'POST', `${R()}/approve`, { headers: bot.headers, ifMatch: 3 }),
      403,
      'HUMAN_APPROVAL_REQUIRED',
    );
    expect(human.hint).toContain('record_human_decision');
    await patchProject({ chatDecisions: 'off' });
    const off = expectProblem(await record(), 403, 'FORBIDDEN');
    expect(off.hint).toMatch(/SpecHub/);
  });
});

describe('delegation mode and mandates (REST)', () => {
  it('AC-1.29.2 / AC-1.29.3: grant, record applies as the human, revoke refuses', async () => {
    expectProblem(
      await call(app, bob, 'POST', `${P()}/mandates`, {
        body: { agentId: bot.id, actions: ['approve_revision'], expiresInDays: 7 },
      }),
      409,
      'CONFLICT',
    );
    await patchProject({ approvalMode: 'solo', chatDecisions: 'delegation' });
    const none = expectProblem(await record(), 403, 'FORBIDDEN');
    expect(none.hint).toMatch(/Vollmachten/);
    const g = await call(app, bob, 'POST', `${P()}/mandates`, {
      body: { agentId: bot.id, actions: ['approve_revision'], expiresInDays: 7 },
    });
    expect(g.statusCode).toBe(201);
    const m = g.json();
    expect(m).toMatchObject({ status: 'active', actions: ['approve_revision'] });
    expect((await call(app, bob, 'GET', '/api/v1/mandates')).json().items).toHaveLength(1);
    expectProblem(
      await call(app, null, 'POST', `${P()}/mandates`, {
        headers: bot.headers,
        body: { agentId: bot.id, actions: ['approve_revision'], expiresInDays: 7 },
      }),
      403,
      'FORBIDDEN',
    );
    const revoke = await call(app, bob, 'DELETE', `${P()}/mandates/${m.id}`);
    expect(revoke.statusCode).toBe(204);
    const revoked = expectProblem(await record(), 403, 'FORBIDDEN');
    expect(revoked.detail).toMatch(/revoked/);
    await call(app, bob, 'POST', `${P()}/mandates`, {
      body: { agentId: bot.id, actions: ['approve_revision'], expiresInDays: 1 },
    });
    const applied = await record('Passt, freigeben.');
    expect(applied.statusCode).toBe(201);
    expect(applied.json()).toMatchObject({ status: 'applied', mode: 'delegation' });
    const s = (await call(app, bob, 'GET', `${P()}/specs/SPEC-1?revision=1`)).json();
    expect(s.revision).toMatchObject({ status: 'approved', approvedBy: ['Bob'] });
  });
});
