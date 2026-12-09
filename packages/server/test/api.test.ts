import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { call, devLogin, expectProblem, makeApp, projectKey, type Session } from './helpers.ts';

let app: FastifyInstance;
let alice: Session; // project admin, spec author
let bob: Session; // maintainer
let carl: Session; // outsider

beforeAll(async () => {
  ({ app } = await makeApp());
  alice = await devLogin(app, 'Alice');
  bob = await devLogin(app, 'Bob');
  carl = await devLogin(app, 'Carl');
});
afterAll(async () => {
  await app.close();
});

describe('projects', () => {
  it('create, list, get with ETag, update with If-Match (428/412), members', async () => {
    const key = projectKey();
    const created = await call(app, alice, 'POST', '/api/v1/projects', {
      body: { key, name: 'Shop', description: 'd' },
    });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({
      key,
      name: 'Shop',
      description: 'd',
      version: 1,
      myRole: 'admin',
    });
    expect(typeof created.json().createdAt).toBe('string');

    // core reports a taken key as VALIDATION_FAILED (field-level problem)
    expectProblem(
      await call(app, alice, 'POST', '/api/v1/projects', { body: { key, name: 'Dup' } }),
      400,
      'VALIDATION_FAILED',
    );
    const invalid = expectProblem(
      await call(app, alice, 'POST', '/api/v1/projects', { body: { key: 'lower', name: '' } }),
      400,
      'VALIDATION_FAILED',
    );
    expect((invalid as unknown as { issues: unknown[] }).issues.length).toBeGreaterThan(0);

    const list = await call(app, alice, 'GET', '/api/v1/projects');
    expect(list.json().nextCursor).toBeNull();
    expect(list.json().items.map((p: { key: string }) => p.key)).toContain(key);
    expect(
      (await call(app, carl, 'GET', '/api/v1/projects'))
        .json()
        .items.map((p: { key: string }) => p.key),
    ).not.toContain(key);

    const got = await call(app, alice, 'GET', `/api/v1/projects/${key}`);
    expect(got.headers.etag).toBe('"1"');
    expectProblem(await call(app, carl, 'GET', `/api/v1/projects/${key}`), 404, 'NOT_FOUND');

    expectProblem(
      await call(app, alice, 'PATCH', `/api/v1/projects/${key}`, { body: { name: 'Shop 2' } }),
      428,
      'PRECONDITION_REQUIRED',
    );
    const stale = expectProblem(
      await call(app, alice, 'PATCH', `/api/v1/projects/${key}`, {
        body: { name: 'Shop 2' },
        ifMatch: 7,
      }),
      412,
      'VERSION_MISMATCH',
    );
    expect(stale.hint).toBeTruthy();
    expectProblem(
      await call(app, alice, 'PATCH', `/api/v1/projects/${key}`, {
        body: { name: 'Shop 2' },
        ifMatch: 'garbage',
      }),
      400,
      'VALIDATION_FAILED',
    );
    const patched = await call(app, alice, 'PATCH', `/api/v1/projects/${key}`, {
      body: { name: 'Shop 2', requiredApprovals: 1 },
      ifMatch: 1,
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json()).toMatchObject({ name: 'Shop 2', version: 2 });
    expect(patched.headers.etag).toBe('"2"');
    // Weak ETag form is accepted too.
    expect(
      (
        await call(app, alice, 'PATCH', `/api/v1/projects/${key}`, {
          body: { description: 'x' },
          ifMatch: 'W/"2"',
        })
      ).statusCode,
    ).toBe(200);

    // Members: no If-Match (members carry no version).
    expect(
      (
        await call(app, alice, 'PUT', `/api/v1/projects/${key}/members/${bob.id}`, {
          body: { role: 'reader' },
        })
      ).statusCode,
    ).toBe(204);
    expectProblem(
      await call(app, alice, 'PUT', `/api/v1/projects/${key}/members/${bob.id}`, {
        body: { role: 'owner' },
      }),
      400,
      'VALIDATION_FAILED',
    );
    const members = (await call(app, alice, 'GET', `/api/v1/projects/${key}/members`)).json();
    expect(members.nextCursor).toBeNull();
    expect(members.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ userId: bob.id, role: 'reader', displayName: 'Bob' }),
      ]),
    );
    expectProblem(
      await call(app, bob, 'PUT', `/api/v1/projects/${key}/members/${carl.id}`, {
        body: { role: 'reader' },
      }),
      403,
      'FORBIDDEN',
    );
    expect(
      (await call(app, alice, 'DELETE', `/api/v1/projects/${key}/members/${bob.id}`)).statusCode,
    ).toBe(204);
    expectProblem(await call(app, bob, 'GET', `/api/v1/projects/${key}`), 404, 'NOT_FOUND');

    const users = await call(app, alice, 'GET', '/api/v1/users');
    expect(users.json().items).toEqual(
      expect.arrayContaining([
        { id: bob.id, displayName: 'Bob', email: bob.email, isWorkspaceAdmin: false },
      ]),
    );
  });
});

describe('spec flow via REST', () => {
  it('create, edit draft, submit, four-eyes approval, new draft, diff, export, import', async () => {
    const key = projectKey();
    await call(app, alice, 'POST', '/api/v1/projects', { body: { key, name: 'Flow' } });
    await call(app, alice, 'PUT', `/api/v1/projects/${key}/members/${bob.id}`, {
      body: { role: 'maintainer' },
    });
    const S = `/api/v1/projects/${key}/specs`;

    const created = await call(app, alice, 'POST', S, {
      body: {
        title: 'Login',
        tags: ['auth'],
        content: {
          goals: 'Users can sign in.',
          requirements: [
            {
              priority: 'must',
              text: 'Sign in via OIDC',
              criteria: [{ text: 'Given a user, when ...' }],
            },
          ],
        },
      },
    });
    expect(created.statusCode).toBe(201);
    const spec = created.json();
    expect(spec).toMatchObject({
      key: 'SPEC-1',
      title: 'Login',
      tags: ['auth'],
      revision: { number: 1, status: 'draft' },
    });
    expect(spec.content.requirements[0]).toMatchObject({
      key: 'REQ-1.1',
      criteria: [{ key: 'AC-1.1.1' }],
    });
    const SP = `${S}/${spec.key}`;

    // Revision ETag and draft edit with If-Match.
    const r1 = await call(app, alice, 'GET', `${SP}/revisions/1`);
    expect(r1.statusCode).toBe(200);
    const v1 = r1.json().revision.version as number;
    expect(r1.headers.etag).toBe(`"${v1}"`);
    const content = {
      context: 'Why',
      goals: 'Users can sign in quickly.',
      nonGoals: '',
      constraints: '',
      openQuestions: '',
      requirements: [
        {
          number: 1,
          priority: 'must',
          text: 'Sign in via OIDC',
          criteria: [{ number: 1, text: 'Given a user, when ...' }],
        },
      ],
    };
    expectProblem(
      await call(app, alice, 'PUT', `${SP}/revisions/1`, { body: content }),
      428,
      'PRECONDITION_REQUIRED',
    );
    expectProblem(
      await call(app, alice, 'PUT', `${SP}/revisions/1`, { body: content, ifMatch: v1 + 5 }),
      412,
      'VERSION_MISMATCH',
    );
    expectProblem(
      await call(app, alice, 'PUT', `${SP}/revisions/1`, {
        body: { ...content, criteria: [] },
        ifMatch: v1,
      }),
      400,
      'VALIDATION_FAILED',
    );
    const edited = await call(app, alice, 'PUT', `${SP}/revisions/1`, {
      body: content,
      ifMatch: v1,
    });
    expect(edited.statusCode).toBe(200);
    expect(edited.json().content.goals).toBe('Users can sign in quickly.');
    const v1b = edited.json().revision.version as number;
    expect(edited.headers.etag).toBe(`"${v1b}"`);

    // Submit (UI sends {} with If-Match = revision version).
    const submitted = await call(app, alice, 'POST', `${SP}/revisions/1/submit`, {
      body: {},
      ifMatch: v1b,
    });
    expect(submitted.statusCode).toBe(200);
    expect(submitted.json().revision.status).toBe('in_review');
    const v1c = submitted.json().revision.version as number;

    // The author may not approve.
    const denied = expectProblem(
      await call(app, alice, 'POST', `${SP}/revisions/1/approve`, { ifMatch: v1c }),
      403,
      'FORBIDDEN',
    );
    expect(denied.hint).toMatch(/another maintainer/i);
    // Second human (maintainer) approves; payload-less POST with an empty body works too.
    const approved = await app.inject({
      method: 'POST',
      url: `${SP}/revisions/1/approve`,
      headers: { cookie: bob.cookie, 'x-requested-with': 'spechub', 'if-match': `"${v1c}"` },
    });
    expect(approved.statusCode).toBe(200);
    expect(approved.json()).toMatchObject({
      latestApprovedRevision: 1,
      revision: { status: 'approved', approved: true },
    });

    // GET spec = latest approved, ETag = spec meta version.
    const got = await call(app, carl, 'GET', SP);
    expectProblem(got, 404, 'NOT_FOUND');
    const view = await call(app, bob, 'GET', SP);
    expect(view.headers.etag).toBe(`"${view.json().version}"`);
    expect(view.json().revision.number).toBe(1);

    // New draft based on revision 1, edit, submit, approve.
    const draft = await call(app, alice, 'POST', `${SP}/revisions`, { body: {} });
    expect(draft.statusCode).toBe(201);
    expect(draft.json().revision).toMatchObject({ number: 2, status: 'draft', basedOn: 1 });
    const changed = {
      ...content,
      goals: 'Users sign in with SSO.',
      requirements: [
        content.requirements[0],
        {
          priority: 'should',
          text: 'Remember the last provider',
          criteria: [{ text: 'Given a returning user ...' }],
        },
      ],
    };
    const e2 = await call(app, alice, 'PUT', `${SP}/revisions/2`, {
      body: changed,
      ifMatch: draft.json().revision.version,
    });
    expect(e2.statusCode).toBe(200);
    expect(e2.json().content.requirements.map((r: { key: string }) => r.key)).toEqual([
      'REQ-1.1',
      'REQ-1.2',
    ]);
    const s2 = await call(app, alice, 'POST', `${SP}/revisions/2/submit`, {
      ifMatch: e2.json().revision.version,
    });
    const a2 = await call(app, bob, 'POST', `${SP}/revisions/2/approve`, {
      ifMatch: s2.json().revision.version,
    });
    expect(a2.statusCode).toBe(200);

    const revisions = (await call(app, alice, 'GET', `${SP}/revisions`)).json();
    expect(revisions.nextCursor).toBeNull();
    expect(
      revisions.items.map((r: { number: number; status: string }) => [r.number, r.status]),
    ).toEqual([
      [1, 'superseded'],
      [2, 'approved'],
    ]);
    expect((await call(app, alice, 'GET', `${SP}?revision=1`)).json().revision.number).toBe(1);
    expect((await call(app, alice, 'GET', `${SP}?revision=latest`)).json().revision.number).toBe(2);
    expectProblem(await call(app, alice, 'GET', `${SP}?revision=nope`), 400, 'VALIDATION_FAILED');

    // Diff.
    const diff = await call(app, alice, 'GET', `${SP}/diff?from=1&to=2`);
    expect(diff.statusCode).toBe(200);
    expect(diff.json().sections).toEqual(
      expect.arrayContaining([expect.objectContaining({ section: 'goals', change: 'changed' })]),
    );
    expect(diff.json().requirements).toEqual(
      expect.arrayContaining([expect.objectContaining({ key: 'REQ-1.2', change: 'added' })]),
    );
    expectProblem(await call(app, alice, 'GET', `${SP}/diff?from=1`), 400, 'VALIDATION_FAILED');

    // Export.
    const exp = await call(app, alice, 'GET', `${SP}/export?revision=2`);
    expect(exp.statusCode).toBe(200);
    expect(exp.headers['content-type']).toContain('text/markdown');
    expect(exp.headers['content-disposition']).toMatch(
      /^attachment; filename="SPEC-1-[a-z0-9-]+\.md"$/,
    );
    expect(exp.body).toContain('id: SPEC-1');

    // Import into another project: identical export.
    const other = projectKey();
    await call(app, bob, 'POST', '/api/v1/projects', { body: { key: other, name: 'Copy' } });
    const imported = await call(app, bob, 'POST', `/api/v1/projects/${other}/specs/import`, {
      text: exp.body,
    });
    expect(imported.statusCode).toBe(201);
    expect(imported.json()).toMatchObject({
      key: 'SPEC-1',
      revision: { number: 2, status: 'approved' },
    });
    const reexp = await call(
      app,
      bob,
      'GET',
      `/api/v1/projects/${other}/specs/SPEC-1/export?revision=2`,
    );
    expect(reexp.body).toBe(exp.body);
    expectProblem(
      await call(app, bob, 'POST', `/api/v1/projects/${other}/specs/import`, { text: exp.body }),
      409,
      'CONFLICT',
    );

    // Spec meta update and archive (If-Match = spec version), archived filter.
    const meta = (await call(app, alice, 'GET', SP)).json();
    const renamed = await call(app, alice, 'PATCH', SP, {
      body: { title: 'Sign-in' },
      ifMatch: meta.version,
    });
    expect(renamed.statusCode).toBe(200);
    expectProblem(
      await call(app, alice, 'POST', `${SP}/archive`, { ifMatch: meta.version }),
      412,
      'VERSION_MISMATCH',
    );
    const archived = await call(app, alice, 'POST', `${SP}/archive`, {
      ifMatch: renamed.json().version,
    });
    expect(archived.statusCode).toBe(200);
    expect(archived.json().archived).toBe(true);
    expect((await call(app, alice, 'GET', S)).json().items).toEqual([]);
    const all = (await call(app, alice, 'GET', `${S}?includeArchived=true`)).json();
    expect(all.items).toEqual([
      expect.objectContaining({
        key: 'SPEC-1',
        title: 'Sign-in',
        archived: true,
        latestApprovedRevision: 2,
      }),
    ]);
  });

  it('readers cannot write; withdraw and reject work', async () => {
    const key = projectKey();
    await call(app, alice, 'POST', '/api/v1/projects', { body: { key, name: 'Roles' } });
    await call(app, alice, 'PUT', `/api/v1/projects/${key}/members/${carl.id}`, {
      body: { role: 'reader' },
    });
    await call(app, alice, 'PUT', `/api/v1/projects/${key}/members/${bob.id}`, {
      body: { role: 'maintainer' },
    });
    const S = `/api/v1/projects/${key}/specs`;
    expectProblem(await call(app, carl, 'POST', S, { body: { title: 'Nope' } }), 403, 'FORBIDDEN');
    const spec = (await call(app, alice, 'POST', S, { body: { title: 'T' } })).json();
    const SP = `${S}/${spec.key}`;
    const sub = await call(app, alice, 'POST', `${SP}/revisions/1/submit`, {
      ifMatch: spec.revision.version,
    });
    const wd = await call(app, alice, 'POST', `${SP}/revisions/1/withdraw`, {
      ifMatch: sub.json().revision.version,
    });
    expect(wd.json().revision.status).toBe('draft');
    const sub2 = await call(app, alice, 'POST', `${SP}/revisions/1/submit`, {
      ifMatch: wd.json().revision.version,
    });
    expectProblem(
      await call(app, alice, 'POST', `${SP}/revisions/1/submit`, {
        ifMatch: sub2.json().revision.version,
      }),
      409,
      'INVALID_TRANSITION',
    );
    const rej = await call(app, bob, 'POST', `${SP}/revisions/1/reject`, {
      ifMatch: sub2.json().revision.version,
    });
    expect(rej.json().revision.status).toBe('rejected');
    const other = (await call(app, alice, 'POST', S, { body: { title: 'U' } })).json();
    expectProblem(
      await call(app, alice, 'POST', `${S}/${other.key}/revisions/1/submit`),
      428,
      'PRECONDITION_REQUIRED',
    );
  });
});
