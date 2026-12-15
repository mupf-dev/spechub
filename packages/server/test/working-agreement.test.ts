import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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

/** Working agreement and default reviewers over REST (REQ-1.32). */
let app: FastifyInstance;
let alice: Session; // project admin
let maria: Session; // maintainer
let carl: Session; // contributor
let wanda: Session; // workspace admin
let bot: TestAgent;
const key = projectKey();
const P = `/api/v1/projects/${key}`;

beforeAll(async () => {
  ({ app } = await makeApp());
  [alice, maria, carl, wanda] = (await Promise.all(
    ['Alice', 'Maria', 'Carl', 'Wanda'].map((n) => devLogin(app, n)),
  )) as [Session, Session, Session, Session];
  await db
    .updateTable('users')
    .set({ is_workspace_admin: true })
    .where('id', '=', wanda.id)
    .execute();
  expect(
    (await call(app, alice, 'POST', '/api/v1/projects', { body: { key, name: 'WA' } })).statusCode,
  ).toBe(201);
  for (const [s, role] of [
    [maria, 'maintainer'],
    [carl, 'contributor'],
  ] as const) {
    await call(app, alice, 'PUT', `${P}/members/${s.id}`, { body: { role } });
  }
  bot = await createTestAgent(app, alice, key, 'propose');
});

afterAll(async () => {
  await app.close();
});

const asAgent = (method: 'GET' | 'PUT', url: string, body?: unknown, ifMatch?: number) =>
  app.inject({
    method,
    url,
    headers: {
      ...bot.headers,
      accept: 'application/json',
      ...(body !== undefined && { 'content-type': 'application/json' }),
      ...(ifMatch !== undefined && { 'if-match': `"${ifMatch}"` }),
    },
    ...(body !== undefined && { payload: JSON.stringify(body) }),
  });

describe('working agreement REST (REQ-1.32)', () => {
  it('project: default first, then own versions with history, ETag and If-Match', async () => {
    const first = await call(app, carl, 'GET', `${P}/working-agreement`);
    expect(first.statusCode).toBe(200);
    expect(first.headers.etag).toBe('"0"');
    expect(first.json()).toMatchObject({ project: key, source: 'workspace', canEdit: false });
    expect(first.json().text).toContain('propose_spec_change');

    expectProblem(
      await call(app, maria, 'PUT', `${P}/working-agreement`, { body: { text: '- A' } }),
      428,
      'PRECONDITION_REQUIRED',
    );
    expectProblem(
      await call(app, carl, 'PUT', `${P}/working-agreement`, { body: { text: '- A' }, ifMatch: 0 }),
      403,
      'FORBIDDEN',
    );
    const saved = await call(app, maria, 'PUT', `${P}/working-agreement`, {
      body: { text: '- Always add evidence', note: 'Start' },
      ifMatch: 0,
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.headers.etag).toBe('"1"');
    expect(saved.json()).toMatchObject({ source: 'project', version: 1, canEdit: true });
    expectProblem(
      await call(app, maria, 'PUT', `${P}/working-agreement`, {
        body: { text: '- B' },
        ifMatch: 0,
      }),
      412,
      'VERSION_MISMATCH',
    );
    const history = await call(app, carl, 'GET', `${P}/working-agreement/history`);
    expect(history.json().items).toEqual([
      expect.objectContaining({ version: 1, note: 'Start', author: 'Maria', authorKind: 'human' }),
    ]);

    const audit = await call(app, alice, 'GET', `${P}/audit?action=working_agreement.updated`);
    expect(audit.statusCode).toBe(200);
    expect(audit.json().items).toHaveLength(1);
  });

  it('agents read both agreements but cannot change them', async () => {
    const own = await asAgent('GET', `${P}/working-agreement`);
    expect(own.json()).toMatchObject({ source: 'project', canEdit: false });
    const ws = await asAgent('GET', '/api/v1/workspace/working-agreement');
    expect(ws.json()).toMatchObject({ project: null, source: 'workspace', canEdit: false });
    for (const url of [`${P}/working-agreement`, '/api/v1/workspace/working-agreement']) {
      const r = await asAgent('PUT', url, { text: '- agents rule' }, 1);
      const body = expectProblem(r, 403, 'FORBIDDEN');
      expect(body.hint).toContain('ask_question');
    }
    const history = await call(app, carl, 'GET', `${P}/working-agreement/history`);
    expect(history.json().items).toHaveLength(1);
  });

  it('workspace default: only workspace admins save; history lists the seed', async () => {
    const cur = await call(app, carl, 'GET', '/api/v1/workspace/working-agreement');
    const v = cur.json().version as number;
    expect(cur.headers.etag).toBe(`"${v}"`);
    expectProblem(
      await call(app, alice, 'PUT', '/api/v1/workspace/working-agreement', {
        body: { text: '- x' },
        ifMatch: v,
      }),
      403,
      'FORBIDDEN',
    );
    const ok = await call(app, wanda, 'PUT', '/api/v1/workspace/working-agreement', {
      body: { text: cur.json().text, note: 'REST test' },
      ifMatch: v,
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().version).toBe(v + 1);
    const history = await call(app, carl, 'GET', '/api/v1/workspace/working-agreement/history');
    expect(history.json().items.at(-1)).toMatchObject({ version: 1, authorKind: 'system' });
  });

  it('default reviewers are a project setting applied on submit without reviewers', async () => {
    const p = await call(app, alice, 'GET', P);
    expect(p.json().defaultReviewers).toEqual([]);
    expectProblem(
      await call(app, alice, 'PATCH', P, {
        body: { defaultReviewers: ['00000000-0000-4000-8000-000000000000'] },
        ifMatch: p.json().version,
      }),
      400,
      'VALIDATION_FAILED',
    );
    const set = await call(app, alice, 'PATCH', P, {
      body: { defaultReviewers: [maria.id] },
      ifMatch: p.json().version,
    });
    expect(set.statusCode).toBe(200);
    expect(set.json().defaultReviewers).toEqual([maria.id]);

    const spec = await call(app, carl, 'POST', `${P}/specs`, { body: { title: 'Payments' } });
    expect(spec.statusCode).toBe(201);
    const sub = await call(app, carl, 'POST', `${P}/specs/SPEC-1/revisions/1/submit`, {
      ifMatch: 1,
    });
    expect(sub.statusCode).toBe(200);
    const review = await call(app, carl, 'GET', `${P}/specs/SPEC-1/revisions/1/review`);
    expect(review.json().reviewers.map((r: { userId: string }) => r.userId)).toEqual([maria.id]);
  });
});
