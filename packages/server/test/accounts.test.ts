import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createSetupTokenIfNeeded, MAX_FAILED_LOGINS } from '@spechub/core';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  call,
  db,
  devLogin,
  expectProblem,
  makeApp,
  uid,
  type LogCapture,
  type Session,
} from './helpers.ts';

/** Local accounts, first-admin setup and user management (ADR-25). */
let app: FastifyInstance;
let logs: LogCapture;
let auditFrom = '0';
/** Every password and one-time token used here; none may show up in logs or audit. */
const secrets: string[] = [];

const H = { 'x-requested-with': 'spechub', 'content-type': 'application/json' };
const post = (url: string, body: unknown, headers: Record<string, string> = {}) =>
  app.inject({ method: 'POST', url, headers: { ...H, ...headers }, payload: JSON.stringify(body) });

function sessionOf(res: Awaited<ReturnType<typeof post>>, email: string): Session {
  const c = res.cookies.find((x) => x.name === 'spechub_session');
  if (!c) throw new Error(`no session cookie: ${res.statusCode} ${res.body}`);
  return {
    cookie: `spechub_session=${c.value}`,
    token: c.value,
    id: res.json().id,
    email,
    displayName: res.json().displayName,
  };
}

async function login(email: string, password: string) {
  return post('/auth/local/login', { email, password });
}

const pw = (label: string) => {
  const p = `${label}-${randomBytes(6).toString('hex')}-passphrase`;
  secrets.push(p);
  return p;
};
const tokenOf = (url: string) => {
  const t = new URL(url).searchParams.get('token')!;
  secrets.push(t);
  return t;
};
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

let admin: Session;
let adminPassword: string;

beforeAll(async () => {
  ({ app, logs } = await makeApp({ PUBLIC_URL: 'http://spechub.test' }));
  const last = await db
    .selectFrom('audit_log')
    .select((eb) => eb.fn.max('id').as('id'))
    .executeTakeFirst();
  auditFrom = (last?.id as string | null) ?? '0';
  // Other suites may have created local admins in the shared test database.
  await db
    .updateTable('users')
    .set({ is_workspace_admin: false })
    .where('issuer', '=', 'local')
    .execute();
});
afterAll(async () => {
  await app.close();
});

describe('first admin (setup token)', () => {
  it('is required while no local admin exists; the link is single use and creates the admin', async () => {
    expect((await app.inject({ method: 'GET', url: '/auth/config' })).json()).toMatchObject({
      local: true,
      setupRequired: true,
    });
    const first = (await createSetupTokenIfNeeded(db))!;
    const setup = (await createSetupTokenIfNeeded(db))!;
    secrets.push(first.token, setup.token);
    expect(new Date(setup.expiresAt).getTime() - Date.now()).toBeGreaterThan(23.9 * 3600_000);
    expect(new Date(setup.expiresAt).getTime() - Date.now()).toBeLessThanOrEqual(24 * 3600_000);

    const email = `root-${uid()}@example.test`;
    adminPassword = pw('admin');
    // A newer setup token replaces the older one.
    expectProblem(
      await post('/auth/setup', {
        token: first.token,
        email,
        displayName: 'Root',
        password: adminPassword,
      }),
      404,
      'NOT_FOUND',
    );
    expect((await post('/auth/link-info', { token: setup.token })).json()).toMatchObject({
      kind: 'setup',
    });
    // Policy errors do not burn the link.
    expectProblem(
      await post('/auth/setup', {
        token: setup.token,
        email,
        displayName: 'Root',
        password: 'short',
      }),
      400,
      'VALIDATION_FAILED',
    );
    const ok = await post('/auth/setup', {
      token: setup.token,
      email: email.toUpperCase(),
      displayName: 'Root',
      password: adminPassword,
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({
      email,
      isWorkspaceAdmin: true,
      method: 'local',
      hasPassword: true,
    });
    admin = sessionOf(ok, email);
    expect((await call(app, admin, 'GET', '/auth/me')).json().isWorkspaceAdmin).toBe(true);

    // Single use; afterwards no new setup token is issued.
    expectProblem(
      await post('/auth/setup', {
        token: setup.token,
        email: `x-${uid()}@example.test`,
        displayName: 'X',
        password: pw('x'),
      }),
      404,
      'NOT_FOUND',
    );
    expect(await createSetupTokenIfNeeded(db)).toBeNull();
    expect((await app.inject({ method: 'GET', url: '/auth/config' })).json().setupRequired).toBe(
      false,
    );
    const hash = await db
      .selectFrom('users')
      .select('password_hash')
      .where('id', '=', admin.id)
      .executeTakeFirstOrThrow();
    expect(hash.password_hash).toMatch(/^scrypt\$/);
  });

  it('rejects an expired setup token', async () => {
    const token = randomBytes(32).toString('base64url');
    secrets.push(token);
    await db
      .insertInto('account_tokens')
      .values({
        kind: 'setup',
        token_hash: sha256(token),
        created_at: new Date(Date.now() - 25 * 3600_000),
        expires_at: new Date(Date.now() - 3600_000),
      })
      .execute();
    expectProblem(await post('/auth/link-info', { token }), 404, 'NOT_FOUND');
    expectProblem(
      await post('/auth/setup', {
        token,
        email: `late-${uid()}@example.test`,
        displayName: 'Late',
        password: pw('late'),
      }),
      404,
      'NOT_FOUND',
    );
  });
});

describe('local sign-in', () => {
  it('signs in with e-mail and password; wrong credentials get one generic error', async () => {
    const ok = await login(admin.email.toUpperCase(), adminPassword);
    expect(ok.statusCode).toBe(200);
    expect(ok.cookies.find((c) => c.name === 'spechub_session')?.httpOnly).toBe(true);
    const wrong = expectProblem(
      await login(admin.email, `${adminPassword}x`),
      401,
      'UNAUTHENTICATED',
    );
    const unknown = expectProblem(
      await login(`nobody-${uid()}@example.test`, adminPassword),
      401,
      'UNAUTHENTICATED',
    );
    expect(unknown.detail).toBe(wrong.detail);
    // CSRF header is required for the login too.
    const noCsrf = await app.inject({
      method: 'POST',
      url: '/auth/local/login',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ email: admin.email, password: adminPassword }),
    });
    expectProblem(noCsrf, 403, 'CSRF_HEADER_MISSING');
  });

  it(`locks the account after ${MAX_FAILED_LOGINS} failures for 15 minutes`, async () => {
    const { user, password } = await invitedUser('Lena');
    let generic = '';
    for (let i = 0; i < MAX_FAILED_LOGINS; i++) {
      generic = expectProblem(
        await login(user.email, `${password}-wrong`),
        401,
        'UNAUTHENTICATED',
      ).detail;
    }
    // Locked: even the right password fails, with the same message.
    const locked = expectProblem(await login(user.email, password), 401, 'UNAUTHENTICATED');
    expect(locked.detail).toBe(generic);
    const row = await db
      .selectFrom('users')
      .select(['locked_until', 'failed_logins'])
      .where('id', '=', user.id)
      .executeTakeFirstOrThrow();
    const ms = row.locked_until!.getTime() - Date.now();
    expect(ms).toBeGreaterThan(14 * 60_000);
    expect(ms).toBeLessThanOrEqual(15 * 60_000);
    const audit = await db
      .selectFrom('audit_log')
      .select(['action', 'actor_kind'])
      .where('object_id', '=', user.id)
      .where('action', '=', 'user.locked')
      .execute();
    expect(audit).toEqual([{ action: 'user.locked', actor_kind: 'system' }]);
    // The admin sees the lock; after the lock expires the right password works again.
    const listed = (await call(app, admin, 'GET', '/api/v1/admin/users')).json().items as {
      id: string;
      lockedUntil: string | null;
    }[];
    expect(listed.find((u) => u.id === user.id)?.lockedUntil).toBeTruthy();
    await db
      .updateTable('users')
      .set({ locked_until: new Date(Date.now() - 1000) })
      .where('id', '=', user.id)
      .execute();
    expect((await login(user.email, password)).statusCode).toBe(200);
  });

  it('is rate limited per IP like every sign-in endpoint', async () => {
    const limited = await makeApp({ RATE_LIMIT_AUTH_MAX: '2' });
    try {
      const attempt = () =>
        limited.app.inject({
          method: 'POST',
          url: '/auth/local/login',
          headers: H,
          payload: JSON.stringify({ email: 'rl@example.test', password: 'whatever-long-pw' }),
        });
      expect((await attempt()).statusCode).toBe(401);
      expect((await attempt()).statusCode).toBe(401);
      expectProblem(await attempt(), 429, 'RATE_LIMITED');
    } finally {
      await limited.app.close();
    }
  });
});

type Invited = { user: Session; password: string };

/** Invites a user as admin and accepts the invitation. */
async function invitedUser(name: string): Promise<Invited> {
  const email = `${name.toLowerCase()}-${uid()}@example.test`;
  const inv = await call(app, admin, 'POST', '/api/v1/admin/users', {
    body: { email, displayName: name },
  });
  if (inv.statusCode !== 201) throw new Error(`invite failed: ${inv.statusCode} ${inv.body}`);
  const password = pw(name);
  const res = await post('/auth/password/set', { token: tokenOf(inv.json().link.url), password });
  return { user: sessionOf(res, email), password };
}

describe('user management (workspace admins)', () => {
  it('invites a user with a one-time link (72 h) that sets the password and signs in', async () => {
    const email = `ina-${uid()}@example.test`;
    const inv = await call(app, admin, 'POST', '/api/v1/admin/users', {
      body: { email, displayName: 'Ina' },
    });
    expect(inv.statusCode).toBe(201);
    expect(inv.headers['cache-control']).toBe('no-store');
    const body = inv.json();
    expect(body.user).toMatchObject({ email, method: 'local', pending: true, disabled: false });
    expect(body.link.url).toMatch(/^http:\/\/spechub\.test\/password\?token=/);
    const hours = (new Date(body.link.expiresAt).getTime() - Date.now()) / 3600_000;
    expect(hours).toBeGreaterThan(71.9);
    expect(hours).toBeLessThanOrEqual(72);
    const token = tokenOf(body.link.url);

    expect((await post('/auth/link-info', { token })).json()).toEqual({
      kind: 'invite',
      email,
      displayName: 'Ina',
    });
    // Pending accounts cannot sign in yet.
    expectProblem(await login(email, 'some-long-password'), 401, 'UNAUTHENTICATED');
    expectProblem(
      await post('/auth/password/set', { token, password: email }),
      400,
      'VALIDATION_FAILED',
    );
    const password = pw('ina');
    const set = await post('/auth/password/set', { token, password });
    expect(set.statusCode).toBe(200);
    expect(set.json()).toMatchObject({ email, method: 'local', isWorkspaceAdmin: false });
    expectProblem(
      await post('/auth/password/set', { token, password: pw('again') }),
      404,
      'NOT_FOUND',
    );
    expect((await login(email, password)).statusCode).toBe(200);
    // Inviting the same e-mail again is a conflict.
    expectProblem(
      await call(app, admin, 'POST', '/api/v1/admin/users', {
        body: { email, displayName: 'Ina' },
      }),
      409,
      'CONFLICT',
    );
  });

  it('rejects expired invitation links', async () => {
    const email = `exp-${uid()}@example.test`;
    const inv = await call(app, admin, 'POST', '/api/v1/admin/users', {
      body: { email, displayName: 'Exp' },
    });
    const token = tokenOf(inv.json().link.url);
    await db
      .updateTable('account_tokens')
      .set({
        created_at: new Date(Date.now() - 73 * 3600_000),
        expires_at: new Date(Date.now() - 3600_000),
      })
      .where('token_hash', '=', sha256(token))
      .execute();
    expectProblem(await post('/auth/link-info', { token }), 404, 'NOT_FOUND');
    expectProblem(
      await post('/auth/password/set', { token, password: pw('exp') }),
      404,
      'NOT_FOUND',
    );
  });

  it('converts a dev-login user on invitation and keeps the user id', async () => {
    const dev = await devLogin(app, 'Devin');
    const inv = await call(app, admin, 'POST', '/api/v1/admin/users', {
      body: { email: dev.email, displayName: 'Devin' },
    });
    expect(inv.statusCode).toBe(201);
    expect(inv.json().user).toMatchObject({ id: dev.id, method: 'dev' });
    const password = pw('devin');
    const set = await post('/auth/password/set', { token: tokenOf(inv.json().link.url), password });
    expect(set.json()).toMatchObject({ id: dev.id, method: 'local' });
    // The old dev session ended with the password set.
    expect((await call(app, dev, 'GET', '/auth/me')).statusCode).toBe(401);
    expect((await login(dev.email, password)).json().id).toBe(dev.id);
  });

  it('resets a password via a one-time link; old password and sessions stop working', async () => {
    const { user, password } = await invitedUser('Rosa');
    const link = await call(app, admin, 'POST', `/api/v1/admin/users/${user.id}/password-link`);
    expect(link.statusCode).toBe(201);
    const hours = (new Date(link.json().expiresAt).getTime() - Date.now()) / 3600_000;
    expect(hours).toBeLessThanOrEqual(24);
    const token = tokenOf(link.json().url);
    expect((await post('/auth/link-info', { token })).json().kind).toBe('reset');
    // A second link replaces the first.
    const link2 = await call(app, admin, 'POST', `/api/v1/admin/users/${user.id}/password-link`);
    const token2 = tokenOf(link2.json().url);
    expectProblem(await post('/auth/password/set', { token, password: pw('r') }), 404, 'NOT_FOUND');

    const fresh = pw('rosa2');
    expect((await post('/auth/password/set', { token: token2, password: fresh })).statusCode).toBe(
      200,
    );
    expect((await call(app, user, 'GET', '/auth/me')).statusCode).toBe(401);
    expectProblem(await login(user.email, password), 401, 'UNAUTHENTICATED');
    expect((await login(user.email, fresh)).statusCode).toBe(200);
    expectProblem(
      await post('/auth/password/set', { token: token2, password: pw('r') }),
      404,
      'NOT_FOUND',
    );
  });

  it('only workspace admins manage users', async () => {
    const { user } = await invitedUser('Nora');
    for (const res of [
      await call(app, user, 'GET', '/api/v1/admin/users'),
      await call(app, user, 'POST', '/api/v1/admin/users', {
        body: { email: `z-${uid()}@example.test`, displayName: 'Z' },
      }),
      await call(app, user, 'PATCH', `/api/v1/admin/users/${admin.id}`, {
        body: { disabled: true },
      }),
      await call(app, user, 'POST', `/api/v1/admin/users/${admin.id}/password-link`),
    ]) {
      expectProblem(res, 403, 'FORBIDDEN');
    }
    expectProblem(await call(app, null, 'GET', '/api/v1/admin/users'), 401, 'UNAUTHENTICATED');
  });

  it('lists users with method, admin flag and disabled state', async () => {
    const dev = await devLogin(app, 'Dana');
    const items = (await call(app, admin, 'GET', '/api/v1/admin/users')).json().items as {
      id: string;
      method: string;
      isWorkspaceAdmin: boolean;
      disabled: boolean;
    }[];
    expect(items.find((u) => u.id === admin.id)).toMatchObject({
      method: 'local',
      isWorkspaceAdmin: true,
      disabled: false,
    });
    expect(items.find((u) => u.id === dev.id)).toMatchObject({ method: 'dev', disabled: false });
  });

  it('disabling ends all sessions and blocks sign-in; re-enabling allows it again', async () => {
    const { user, password } = await invitedUser('Dirk');
    const second = sessionOf(await login(user.email, password), user.email);
    const off = await call(app, admin, 'PATCH', `/api/v1/admin/users/${user.id}`, {
      body: { disabled: true },
    });
    expect(off.json()).toMatchObject({ disabled: true });
    for (const s of [user, second]) {
      expectProblem(await call(app, s, 'GET', '/auth/me'), 401, 'UNAUTHENTICATED');
    }
    const left = await db
      .selectFrom('sessions')
      .select('id_hash')
      .where('user_id', '=', user.id)
      .execute();
    expect(left).toEqual([]);
    expectProblem(await login(user.email, password), 401, 'UNAUTHENTICATED');
    // No reset link for disabled users either.
    const link = await call(app, admin, 'POST', `/api/v1/admin/users/${user.id}/password-link`);
    expectProblem(
      await post('/auth/password/set', { token: tokenOf(link.json().url), password: pw('d') }),
      404,
      'NOT_FOUND',
    );

    await call(app, admin, 'PATCH', `/api/v1/admin/users/${user.id}`, {
      body: { disabled: false },
    });
    expect((await login(user.email, password)).statusCode).toBe(200);

    // Disabled dev-login users cannot sign in either.
    const dev = await devLogin(app, 'Dex');
    await call(app, admin, 'PATCH', `/api/v1/admin/users/${dev.id}`, { body: { disabled: true } });
    const again = await app.inject({
      method: 'POST',
      url: '/auth/dev-login',
      headers: H,
      payload: JSON.stringify({ email: dev.email, displayName: 'Dex' }),
    });
    expectProblem(again, 401, 'UNAUTHENTICATED');
  });

  it('protects the last workspace admin; admins cannot disable themselves', async () => {
    // Only `admin` stays workspace admin for this test.
    await db
      .updateTable('users')
      .set({ is_workspace_admin: false })
      .where('id', '!=', admin.id)
      .execute();
    expectProblem(
      await call(app, admin, 'PATCH', `/api/v1/admin/users/${admin.id}`, {
        body: { isWorkspaceAdmin: false },
      }),
      409,
      'INVALID_TRANSITION',
    );
    expectProblem(
      await call(app, admin, 'PATCH', `/api/v1/admin/users/${admin.id}`, {
        body: { disabled: true },
      }),
      409,
      'INVALID_TRANSITION',
    );
    const { user: carl } = await invitedUser('Carl');
    const grant = await call(app, admin, 'PATCH', `/api/v1/admin/users/${carl.id}`, {
      body: { isWorkspaceAdmin: true },
    });
    expect(grant.json()).toMatchObject({ isWorkspaceAdmin: true });
    // Two admins: one may step down; then the other is the last one.
    expect(
      (
        await call(app, carl, 'PATCH', `/api/v1/admin/users/${admin.id}`, {
          body: { isWorkspaceAdmin: false },
        })
      ).json(),
    ).toMatchObject({ isWorkspaceAdmin: false });
    expectProblem(
      await call(app, carl, 'PATCH', `/api/v1/admin/users/${carl.id}`, {
        body: { isWorkspaceAdmin: false },
      }),
      409,
      'INVALID_TRANSITION',
    );
    expectProblem(await call(app, admin, 'GET', '/api/v1/admin/users'), 403, 'FORBIDDEN');
    await call(app, carl, 'PATCH', `/api/v1/admin/users/${admin.id}`, {
      body: { isWorkspaceAdmin: true },
    });
    const actions = await db
      .selectFrom('audit_log')
      .select(['action', 'actor_user_id'])
      .where('object_id', 'in', [admin.id, carl.id])
      .where('action', 'like', 'user.admin_%')
      .orderBy('id')
      .execute();
    expect(actions.map((a) => a.action)).toEqual([
      'user.admin_granted',
      'user.admin_revoked',
      'user.admin_granted',
    ]);
  });
});

describe('own account', () => {
  it('changes the own password (current one required) and ends the other sessions', async () => {
    const { user, password } = await invitedUser('Paula');
    const other = sessionOf(await login(user.email, password), user.email);
    expectProblem(
      await call(app, user, 'POST', '/api/v1/me/password', {
        body: { currentPassword: `${password}x`, newPassword: pw('p') },
      }),
      400,
      'VALIDATION_FAILED',
    );
    const next = pw('paula2');
    const res = await call(app, user, 'POST', '/api/v1/me/password', {
      body: { currentPassword: password, newPassword: next },
    });
    expect(res.json()).toEqual({ endedSessions: 1 });
    expect((await call(app, user, 'GET', '/auth/me')).statusCode).toBe(200);
    expect((await call(app, other, 'GET', '/auth/me')).statusCode).toBe(401);
    expectProblem(await login(user.email, password), 401, 'UNAUTHENTICATED');
    expect((await login(user.email, next)).statusCode).toBe(200);
  });

  it('signs out the other sessions', async () => {
    const { user, password } = await invitedUser('Otto');
    const s2 = sessionOf(await login(user.email, password), user.email);
    const s3 = sessionOf(await login(user.email, password), user.email);
    const res = await call(app, user, 'POST', '/api/v1/me/sessions/end-others');
    expect(res.json()).toEqual({ endedSessions: 2 });
    expect((await call(app, user, 'GET', '/auth/me')).statusCode).toBe(200);
    for (const s of [s2, s3]) expect((await call(app, s, 'GET', '/auth/me')).statusCode).toBe(401);
  });

  it('dev-login users have no password to change', async () => {
    const dev = await devLogin(app, 'Dolly');
    expect((await call(app, dev, 'GET', '/auth/me')).json()).toMatchObject({
      method: 'dev',
      hasPassword: false,
    });
    expectProblem(
      await call(app, dev, 'POST', '/api/v1/me/password', {
        body: { currentPassword: 'x'.repeat(12), newPassword: pw('d') },
      }),
      409,
      'INVALID_TRANSITION',
    );
  });
});

describe('CLI create-admin', () => {
  it('creates a local admin and prints a one-time password link', async () => {
    const email = `cli-${uid()}@example.test`;
    const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [cli, 'create-admin', '--email', email, '--name', 'Cli Admin'],
      {
        env: {
          ...process.env,
          NODE_ENV: 'test',
          DATABASE_URL: inject('databaseUrl'),
          PUBLIC_URL: 'http://spechub.test',
        },
      },
    );
    const url = /http:\/\/spechub\.test\/password\?token=\S+/.exec(stdout)?.[0];
    expect(url).toBeTruthy();
    const token = tokenOf(url!);
    expect((await post('/auth/link-info', { token })).json()).toMatchObject({
      kind: 'invite',
      email,
      displayName: 'Cli Admin',
    });
    const password = pw('cli');
    const set = await post('/auth/password/set', { token, password });
    expect(set.json()).toMatchObject({ email, isWorkspaceAdmin: true, method: 'local' });
    const audit = await db
      .selectFrom('audit_log')
      .select(['action', 'actor_kind'])
      .where('object_id', '=', set.json().id)
      .orderBy('id')
      .execute();
    expect(audit).toEqual([
      { action: 'user.admin_created', actor_kind: 'system' },
      { action: 'user.invitation_accepted', actor_kind: 'human' },
    ]);
  });
});

describe('secrets', () => {
  it('never writes passwords or one-time tokens to logs or the audit log', async () => {
    expect(secrets.length).toBeGreaterThan(20);
    const text = logs.text;
    expect(text).toContain('local login');
    const audit = await db
      .selectFrom('audit_log')
      .selectAll()
      .where('id', '>', auditFrom)
      .execute();
    const actions = new Set(audit.map((a) => a.action));
    for (const a of [
      'user.setup_completed',
      'user.invited',
      'user.invitation_accepted',
      'user.password_link_created',
      'user.password_reset',
      'user.disabled',
      'user.enabled',
      'user.admin_granted',
      'user.admin_revoked',
      'user.password_changed',
      'user.sessions_ended',
      'user.locked',
    ]) {
      expect(actions.has(a), a).toBe(true);
    }
    const dump = JSON.stringify(audit);
    for (const s of secrets) {
      expect(text.includes(s), 'secret in log').toBe(false);
      expect(dump.includes(s), 'secret in audit').toBe(false);
      expect(dump.includes(sha256(s)), 'token hash in audit').toBe(false);
    }
    expect(dump).not.toMatch(/scrypt\$/);
    expect(dump).not.toMatch(/password_hash|"password"/);
  });

  it('drops the query of one-time link pages and the referer from request logs', async () => {
    const before = logs.lines.length;
    const token = randomBytes(32).toString('base64url');
    await app.inject({
      method: 'GET',
      url: `/password?token=${token}`,
      headers: { referer: `http://spechub.test/setup?token=${token}` },
    });
    await app.inject({ method: 'GET', url: `/setup?token=${token}` });
    const lines = logs.lines.slice(before).join('');
    expect(lines).toContain('/password');
    expect(lines).not.toContain(token);
  });
});
