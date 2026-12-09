import { describe, expect, it } from 'vitest';
import {
  createProject,
  getProject,
  listMembers,
  listProjects,
  setMember,
  updateProject,
} from '../src/services/projects.ts';
import {
  createSession,
  deleteSession,
  ensureDefaultWorkspace,
  listUsers,
  resolveSession,
  upsertOidcUser,
} from '../src/services/users.ts';
import {
  auditOf,
  ctx,
  db,
  expectCode,
  makeAgent,
  makeTeam,
  makeUser,
  projectKey,
  uid,
} from './helpers.ts';

describe('users and sessions', () => {
  it('ensureDefaultWorkspace is idempotent', async () => {
    const a = await ensureDefaultWorkspace(db);
    const b = await ensureDefaultWorkspace(db);
    expect(a.id).toBe(b.id);
  });

  it('upsertOidcUser creates once per issuer+subject and refreshes profile data', async () => {
    const subject = `s-${uid()}`;
    const a = await upsertOidcUser(db, {
      issuer: 'https://i',
      subject,
      email: 'x@example.test',
      displayName: 'X',
    });
    const b = await upsertOidcUser(db, {
      issuer: 'https://i',
      subject,
      email: 'y@example.test',
      displayName: 'Y',
    });
    expect(b.id).toBe(a.id);
    expect(b.email).toBe('y@example.test');
    expect(b.display_name).toBe('Y');
    expect(b.is_workspace_admin).toBe(false);
  });

  it('bootstrap admin email grants workspace admin (case-insensitive), never revoked', async () => {
    const subject = `s-${uid()}`;
    const email = `Boss-${uid()}@Example.test`;
    const a = await upsertOidcUser(db, {
      issuer: 'https://i',
      subject,
      email,
      displayName: 'Boss',
      bootstrapAdminEmail: email.toLowerCase(),
    });
    expect(a.is_workspace_admin).toBe(true);
    const b = await upsertOidcUser(db, {
      issuer: 'https://i',
      subject,
      email,
      displayName: 'Boss',
    });
    expect(b.is_workspace_admin).toBe(true);
  });

  it('sessions store only a hash, resolve to the user and can be deleted', async () => {
    const u = await makeUser('Sam');
    const { token, expiresAt } = await createSession(db, u.userId, 1);
    expect(expiresAt.getTime()).toBeGreaterThan(Date.now());
    const stored = await db
      .selectFrom('sessions')
      .selectAll()
      .where('user_id', '=', u.userId)
      .execute();
    expect(stored).toHaveLength(1);
    expect(stored[0]!.id_hash).not.toBe(token);
    expect(JSON.stringify(stored)).not.toContain(token);
    const actor = await resolveSession(db, token, 60);
    expect(actor).toEqual({
      kind: 'human',
      userId: u.userId,
      displayName: 'Sam',
      isWorkspaceAdmin: false,
    });
    expect(await resolveSession(db, 'wrong', 60)).toBeNull();
    await deleteSession(db, token);
    expect(await resolveSession(db, token, 60)).toBeNull();
  });

  it('expired and idle sessions are rejected and removed', async () => {
    const u = await makeUser('Ida');
    const expired = await createSession(db, u.userId, 1);
    await db
      .updateTable('sessions')
      .set({ expires_at: new Date(Date.now() - 1000) })
      .where('user_id', '=', u.userId)
      .execute();
    expect(await resolveSession(db, expired.token, 60)).toBeNull();
    const idle = await createSession(db, u.userId, 10);
    await db
      .updateTable('sessions')
      .set({ last_seen_at: new Date(Date.now() - 61 * 60_000) })
      .where('user_id', '=', u.userId)
      .execute();
    expect(await resolveSession(db, idle.token, 60)).toBeNull();
    expect(
      await db.selectFrom('sessions').selectAll().where('user_id', '=', u.userId).execute(),
    ).toHaveLength(0);
  });

  it('resolveSession updates last_seen_at', async () => {
    const u = await makeUser('Lea');
    const s = await createSession(db, u.userId, 1);
    const old = new Date(Date.now() - 5 * 60_000);
    await db
      .updateTable('sessions')
      .set({ last_seen_at: old })
      .where('user_id', '=', u.userId)
      .execute();
    await resolveSession(db, s.token, 60);
    const row = await db
      .selectFrom('sessions')
      .selectAll()
      .where('user_id', '=', u.userId)
      .executeTakeFirstOrThrow();
    expect(row.last_seen_at.getTime()).toBeGreaterThan(old.getTime());
  });

  it('listUsers returns humans for humans and is forbidden for agents', async () => {
    const u = await makeUser('Una');
    const users = await listUsers(ctx(u));
    expect(users.find((x) => x.id === u.userId)).toMatchObject({
      displayName: 'Una',
      isWorkspaceAdmin: false,
    });
    await expectCode(listUsers(ctx(makeAgent())), 'FORBIDDEN');
  });
});

describe('projects', () => {
  it('creator becomes admin; one audit entry project.created', async () => {
    const u = await makeUser('Pia');
    const key = projectKey();
    let view: Awaited<ReturnType<typeof createProject>> | undefined;
    const { entries } = await auditOf(async () => {
      view = await createProject(ctx(u), { key, name: '  Demo  ' });
    });
    expect(view).toMatchObject({
      key,
      name: 'Demo',
      description: '',
      requiredApprovals: 1,
      authorMayApprove: false,
      version: 1,
      myRole: 'admin',
    });
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      action: 'project.created',
      actor_kind: 'human',
      actor_user_id: u.userId,
      object_id: key,
    });
    expect(await listMembers(ctx(u), key)).toEqual([
      { userId: u.userId, displayName: 'Pia', email: expect.any(String), role: 'admin' },
    ]);
  });

  it('AC-1.1.1: duplicate key is rejected with a validation error naming the key', async () => {
    const u = await makeUser('Dora');
    const key = projectKey();
    await createProject(ctx(u), { key, name: 'One' });
    const err = await createProject(ctx(u), { key, name: 'Two' }).catch((e) => e);
    expect(err).toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(err.message).toContain(key);
  });

  it('invalid input is rejected with VALIDATION_FAILED', async () => {
    const u = await makeUser('Vic');
    await expectCode(createProject(ctx(u), { key: 'lower', name: 'x' }), 'VALIDATION_FAILED');
    await expectCode(createProject(ctx(u), { key: projectKey(), name: '' }), 'VALIDATION_FAILED');
  });

  it('agents cannot create projects', async () => {
    await expectCode(
      createProject(ctx(makeAgent()), { key: projectKey(), name: 'x' }),
      'FORBIDDEN',
    );
  });

  it('listProjects shows only own projects; workspace admins see all; getProject hides foreign projects', async () => {
    const t = await makeTeam();
    const own = await listProjects(ctx(t.reader));
    expect(own.find((p) => p.key === t.key)).toMatchObject({ myRole: 'reader' });
    expect((await listProjects(ctx(t.outsider))).find((p) => p.key === t.key)).toBeUndefined();
    await expectCode(getProject(ctx(t.outsider), t.key), 'NOT_FOUND');
    const wsAdmin = await makeUser('Wanda', { workspaceAdmin: true });
    expect((await listProjects(ctx(wsAdmin))).find((p) => p.key === t.key)).toMatchObject({
      myRole: null,
    });
    expect(await getProject(ctx(wsAdmin), t.key)).toMatchObject({ key: t.key, myRole: null });
    await expectCode(getProject(ctx(t.admin), 'NOSUCHKEY'), 'NOT_FOUND');
  });

  it('agents without scope see no projects (phase 1)', async () => {
    const t = await makeTeam();
    expect(await listProjects(ctx(makeAgent()))).toEqual([]);
    await expectCode(getProject(ctx(makeAgent()), t.key), 'FORBIDDEN');
  });

  it('updateProject: admin only, optimistic locking, version++ and audit', async () => {
    const t = await makeTeam();
    await expectCode(updateProject(ctx(t.maintainer), t.key, { name: 'X' }, 1), 'FORBIDDEN');
    await expectCode(
      updateProject(ctx(t.admin), t.key, { name: 'X' }, undefined),
      'PRECONDITION_REQUIRED',
    );
    await expectCode(updateProject(ctx(t.admin), t.key, { name: 'X' }, 7), 'VERSION_MISMATCH');
    const { entries } = await auditOf(async () => {
      const v = await updateProject(
        ctx(t.admin),
        t.key,
        { requiredApprovals: 2, authorMayApprove: true },
        1,
      );
      expect(v).toMatchObject({
        requiredApprovals: 2,
        authorMayApprove: true,
        version: 2,
        myRole: 'admin',
      });
    });
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      action: 'project.updated',
      actor_user_id: t.admin.userId,
      before: expect.objectContaining({ requiredApprovals: 1, version: 1 }),
      after: expect.objectContaining({ requiredApprovals: 2, version: 2 }),
    });
    await expectCode(
      updateProject(ctx(t.admin), t.key, { requiredApprovals: 0 }, 2),
      'VALIDATION_FAILED',
    );
  });

  it('setMember: admin only, change/remove, unknown user, last admin protected, audited', async () => {
    const t = await makeTeam();
    await expectCode(setMember(ctx(t.maintainer), t.key, t.outsider.userId, 'reader'), 'FORBIDDEN');
    const { entries } = await auditOf(() =>
      setMember(ctx(t.admin), t.key, t.outsider.userId, 'contributor'),
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      action: 'project.member_set',
      before: { userId: t.outsider.userId, role: null },
      after: { userId: t.outsider.userId, role: 'contributor' },
    });
    await setMember(ctx(t.admin), t.key, t.outsider.userId, null);
    expect(
      (await listMembers(ctx(t.admin), t.key)).find((m) => m.userId === t.outsider.userId),
    ).toBeUndefined();
    await expectCode(
      setMember(ctx(t.admin), t.key, '00000000-0000-0000-0000-000000000000', 'reader'),
      'NOT_FOUND',
    );
    await expectCode(setMember(ctx(t.admin), t.key, 'not-a-uuid', 'reader'), 'NOT_FOUND');
    await expectCode(
      setMember(ctx(t.admin), t.key, t.reader.userId, 'owner' as never),
      'VALIDATION_FAILED',
    );
    await expectCode(setMember(ctx(t.admin), t.key, t.admin.userId, null), 'CONFLICT');
    await expectCode(setMember(ctx(t.admin), t.key, t.admin.userId, 'maintainer'), 'CONFLICT');
    await setMember(ctx(t.admin), t.key, t.maintainer.userId, 'admin');
    await setMember(ctx(t.admin), t.key, t.admin.userId, 'reader');
    expect((await getProject(ctx(t.admin), t.key)).myRole).toBe('reader');
  });
});
