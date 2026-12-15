import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { call, devLogin, expectProblem, makeApp, uid, type Session } from './helpers.ts';

/** REST for compliance catalogs, milestone 1 (docs/contracts/phase7.md). */
let app: FastifyInstance;
let admin: Session;
let cm: Session;
let cm2: Session;
let member: Session;
const adminEmail = `catadmin-${uid()}@example.test`;
const key = `K${randomBytes(4).toString('hex').toUpperCase()}`;

async function loginAdmin(): Promise<Session> {
  const res = await app.inject({
    method: 'POST',
    url: '/auth/dev-login',
    headers: { 'x-requested-with': 'spechub', 'content-type': 'application/json' },
    payload: JSON.stringify({ email: adminEmail, displayName: 'Cat Admin' }),
  });
  const c = res.cookies.find((x) => x.name === 'spechub_session')!;
  expect(res.json().isWorkspaceAdmin).toBe(true);
  return {
    cookie: `spechub_session=${c.value}`,
    token: c.value,
    id: res.json().id,
    email: adminEmail,
    displayName: 'Cat Admin',
  };
}

async function agentWithToken(): Promise<{ id: string; headers: { authorization: string } }> {
  const a = await call(app, admin, 'POST', '/api/v1/agents', { body: { name: 'catalog-bot' } });
  expect(a.statusCode).toBe(201);
  const t = await call(app, admin, 'POST', `/api/v1/agents/${a.json().id}/tokens`, {
    body: { name: 'test', expiresInDays: 30 },
  });
  expect(t.statusCode).toBe(201);
  return { id: a.json().id, headers: { authorization: `Bearer ${t.json().token}` } };
}

const asAgent = (
  headers: Record<string, string>,
  method: 'GET' | 'POST',
  url: string,
  body?: unknown,
) =>
  app.inject({
    method,
    url,
    headers: { ...headers, 'content-type': 'application/json', accept: 'application/json' },
    ...(method === 'POST' && { payload: JSON.stringify(body ?? {}) }),
  });

beforeAll(async () => {
  ({ app } = await makeApp({ BOOTSTRAP_ADMIN_EMAIL: adminEmail }));
  admin = await loginAdmin();
  cm = await devLogin(app, 'Clara');
  cm2 = await devLogin(app, 'Conny');
  member = await devLogin(app, 'Mia');
  for (const s of [cm, cm2]) {
    const r = await call(app, admin, 'PUT', `/api/v1/workspace/roles/${s.id}/compliance_manager`);
    expect(r.json()).toEqual({ userId: s.id, role: 'compliance_manager', granted: true });
  }
  const settings = await call(app, member, 'GET', '/api/v1/workspace/settings');
  const p = await call(app, admin, 'PATCH', '/api/v1/workspace/settings', {
    body: {
      catalogApprovalMode: 'team',
      catalogChatDecisions: 'confirm',
      catalogRequiredApprovals: 1,
    },
    ifMatch: settings.headers.etag as string,
  });
  expect(p.statusCode).toBe(200);
});

afterAll(async () => {
  await app.close();
});

describe('catalog REST', () => {
  it('workspace roles and settings: admin only, If-Match required', async () => {
    const roles = await call(app, member, 'GET', '/api/v1/workspace/roles');
    expect(roles.json().items.map((r: { userId: string }) => r.userId)).toEqual(
      expect.arrayContaining([cm.id, cm2.id]),
    );
    expectProblem(
      await call(app, cm, 'PUT', `/api/v1/workspace/roles/${member.id}/compliance_manager`),
      403,
      'FORBIDDEN',
    );
    expectProblem(
      await call(app, admin, 'PATCH', '/api/v1/workspace/settings', {
        body: { catalogApprovalMode: 'team' },
      }),
      428,
      'PRECONDITION_REQUIRED',
    );
    const me = await call(app, cm, 'GET', '/api/v1/me');
    expect(me.json().workspaceRoles).toEqual(['compliance_manager']);
  });

  it('creates a catalog and a revision, edits it, reads controls by URL-encoded ID', async () => {
    expectProblem(
      await call(app, member, 'POST', '/api/v1/catalogs', { body: { key, title: 'X' } }),
      403,
      'FORBIDDEN',
    );
    const c = await call(app, cm, 'POST', '/api/v1/catalogs', {
      body: {
        key,
        title: 'EU AI Act',
        kind: 'external',
        source: { publisher: 'European Union', licence: 'EU legislation' },
      },
    });
    expect(c.statusCode).toBe(201);
    expect(c.headers.etag).toBe('"1"');
    const r = await call(app, cm, 'POST', `/api/v1/catalogs/${key}/revisions`, {
      body: {
        document: {
          groups: [
            {
              id: 'Chapter.III',
              title: 'High-risk AI systems',
              controls: [{ id: 'Art.13', title: 'Transparency', statement: 'Be transparent.' }],
            },
          ],
        },
      },
    });
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({ number: 1, status: 'draft', counts: { controls: 1 } });
    const dup = await call(app, cm, 'PATCH', `/api/v1/catalogs/${key}/revisions/1`, {
      body: {
        edits: [{ op: 'add_control', id: 'Art.13', groupId: 'Chapter.III', title: 'Again' }],
      },
      ifMatch: 1,
    });
    expect(expectProblem(dup, 409, 'CONFLICT').detail).toContain('Art.13');
    const e = await call(app, cm, 'PATCH', `/api/v1/catalogs/${key}/revisions/1`, {
      body: {
        edits: [{ op: 'add_control', id: 'Art.14', groupId: 'Chapter.III', title: 'Oversight' }],
      },
      ifMatch: 1,
    });
    expect(e.statusCode).toBe(200);
    expect(e.headers.etag).toBe('"2"');
    const ctl = await call(
      app,
      member,
      'GET',
      `/api/v1/catalogs/${key}/controls/${encodeURIComponent('Art.13')}?revision=latest`,
    );
    expect(ctl.statusCode).toBe(200);
    expect(ctl.json()).toMatchObject({
      catalog: key,
      revision: 1,
      control: { title: 'Transparency' },
    });
    const noApproved = await call(app, member, 'GET', `/api/v1/catalogs/${key}/revisions/approved`);
    expectProblem(noApproved, 404, 'NOT_FOUND');
    const s = await call(app, cm, 'POST', `/api/v1/catalogs/${key}/revisions/1/submit`, {
      ifMatch: 2,
    });
    expect(s.json()).toMatchObject({ status: 'in_review', controls: [] });
  });

  it('AC-2.2.1 / AC-2.14.2 over HTTP: agent and author approvals are refused; comments; approval', async () => {
    const bot = await agentWithToken();
    const scope = await call(app, cm, 'PUT', `/api/v1/agents/${bot.id}/catalog-scope`, {
      body: { catalog: key, scope: 'propose' },
    });
    expect(scope.json()).toEqual({ agent: bot.id, catalog: key, scope: 'propose' });
    const agentApprove = await asAgent(
      bot.headers,
      'POST',
      `/api/v1/catalogs/${key}/revisions/1/approve`,
    );
    expect(expectProblem(agentApprove, 403, 'HUMAN_APPROVAL_REQUIRED').hint).toContain(
      'request_review',
    );
    const own = await call(app, cm, 'POST', `/api/v1/catalogs/${key}/revisions/1/approve`, {
      ifMatch: 3,
    });
    expect(expectProblem(own, 403, 'FORBIDDEN').hint).toContain('another compliance manager');

    const comment = await asAgent(
      bot.headers,
      'POST',
      `/api/v1/catalogs/${key}/revisions/1/comments`,
      {
        anchor: { kind: 'control', key: 'Art.14' },
        body: 'Please add the text.',
      },
    );
    expect(comment.statusCode).toBe(201);
    const threads = await call(app, member, 'GET', `/api/v1/catalogs/${key}/revisions/1/comments`);
    expect(threads.json().items).toHaveLength(1);
    expectProblem(
      await call(app, cm2, 'POST', `/api/v1/catalogs/${key}/revisions/1/approve`, { ifMatch: 3 }),
      409,
      'APPROVAL_BLOCKED',
    );
    const resolved = await call(
      app,
      cm2,
      'POST',
      `/api/v1/catalogs/${key}/comment-threads/${comment.json().threadId}/resolve`,
      { body: { resolved: true } },
    );
    expect(resolved.json().resolved).toBe(true);
    const ok = await call(app, cm2, 'POST', `/api/v1/catalogs/${key}/revisions/1/approve`, {
      ifMatch: 3,
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ status: 'approved', approvedBy: ['Conny'] });

    // The agent proposes a change; the diff shows it; the approved revision stays.
    const prop = await asAgent(bot.headers, 'POST', `/api/v1/catalogs/${key}/revisions`, {
      edits: [{ op: 'update_control', id: 'Art.13', statement: 'Be transparent to deployers.' }],
      note: 'Clarify',
    });
    expect(prop.statusCode).toBe(201);
    expect(prop.json()).toMatchObject({ number: 2, authorKind: 'agent', basedOn: 1 });
    const diff = await call(app, member, 'GET', `/api/v1/catalogs/${key}/diff?from=1&to=2`);
    expect(diff.json().controls).toEqual([
      expect.objectContaining({ id: 'Art.13', change: 'changed', fields: ['statement'] }),
    ]);
    const list = await asAgent(bot.headers, 'GET', '/api/v1/catalogs');
    expect(list.json().items.map((c: { key: string }) => c.key)).toEqual([key]);
    const hist = await call(app, cm, 'GET', `/api/v1/catalogs/${key}/history`);
    expect(
      hist.json().items.some((h: { actor: { kind: string } }) => h.actor.kind === 'agent'),
    ).toBe(true);

    // Catalog chat decision (confirm mode): recorded by the agent, pending for the human.
    const sub = await asAgent(
      { ...bot.headers, 'if-match': '"1"' },
      'POST',
      `/api/v1/catalogs/${key}/revisions/2/submit`,
    );
    expect(sub.statusCode).toBe(200);
    const rev2 = await call(
      app,
      member,
      'GET',
      `/api/v1/catalogs/${key}/revisions/2?content=false`,
    );
    expect(rev2.json().status).toBe('in_review');
    const d = await asAgent(bot.headers, 'POST', '/api/v1/chat-decisions', {
      humanUserId: cm.id,
      action: 'catalog.approve',
      target: { catalog: key, revision: 2 },
      quote: 'Passt, freigeben.',
    });
    expect(d.statusCode).toBe(201);
    expect(d.json()).toMatchObject({ project: null, status: 'pending', target: { catalog: key } });
    const confirmed = await call(app, cm, 'POST', `/api/v1/chat-decisions/${d.json().id}/confirm`);
    expect(confirmed.json().status).toBe('confirmed');
    const c = await call(app, member, 'GET', `/api/v1/catalogs/${key}`);
    expect(c.json()).toMatchObject({ latestApproved: 2, openDrafts: 0 });

    const removed = await app.inject({
      method: 'DELETE',
      url: `/api/v1/agents/${bot.id}/catalog-scope?catalog=${key}`,
      headers: { cookie: cm.cookie, 'x-requested-with': 'spechub' },
    });
    expect(removed.json()).toEqual({ agent: bot.id, catalog: key, scope: null });
    expectProblem(await asAgent(bot.headers, 'GET', `/api/v1/catalogs/${key}`), 403, 'FORBIDDEN');
  });
});
