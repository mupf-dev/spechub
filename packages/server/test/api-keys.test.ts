import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  call,
  db,
  devLogin,
  expectProblem,
  makeApp,
  projectKey,
  uid,
  type LogCapture,
  type Session,
} from './helpers.ts';

/** Personal API keys (ADR-25): shown once, stored hashed, act as their human. */
let app: FastifyInstance;
let logs: LogCapture;
let admin: Session;
const keys: string[] = [];
const adminEmail = `keyadmin-${uid()}@example.test`;

beforeAll(async () => {
  ({ app, logs } = await makeApp({ BOOTSTRAP_ADMIN_EMAIL: adminEmail }));
  const res = await app.inject({
    method: 'POST',
    url: '/auth/dev-login',
    headers: { 'x-requested-with': 'spechub', 'content-type': 'application/json' },
    payload: JSON.stringify({ email: adminEmail, displayName: 'Key Admin' }),
  });
  const c = res.cookies.find((x) => x.name === 'spechub_session')!;
  admin = {
    cookie: `spechub_session=${c.value}`,
    token: c.value,
    id: res.json().id,
    email: adminEmail,
    displayName: 'Key Admin',
  };
  expect(res.json().isWorkspaceAdmin).toBe(true);
});
afterAll(async () => {
  await app.close();
});

async function createKey(s: Session, name = 'script', days = 30) {
  const res = await call(app, s, 'POST', '/api/v1/me/api-keys', {
    body: { name, expiresInDays: days },
  });
  if (res.statusCode !== 201) throw new Error(`key create failed: ${res.statusCode} ${res.body}`);
  keys.push(res.json().key);
  return res.json() as { id: string; key: string; prefix: string; status: string };
}

const bearer = (key: string) => ({ authorization: `Bearer ${key}` });
const withKey = async (key: string, method: 'GET' | 'POST', url: string, body?: unknown) =>
  app.inject({
    method,
    url,
    headers: { ...bearer(key), accept: 'application/json', 'content-type': 'application/json' },
    ...(method === 'POST' && { payload: JSON.stringify(body ?? {}) }),
  });

describe('personal API keys', () => {
  it('are shown once with prefix shu_, stored hashed and listed without the secret', async () => {
    const u = await devLogin(app, 'Kim');
    const res = await call(app, u, 'POST', '/api/v1/me/api-keys', {
      body: { name: 'ci', expiresInDays: 365 },
    });
    expect(res.statusCode).toBe(201);
    expect(res.headers['cache-control']).toBe('no-store');
    const k = res.json();
    keys.push(k.key);
    expect(k.key).toMatch(/^shu_[a-z2-7]{8}_[A-Za-z0-9_-]{43}$/);
    expect(k).toMatchObject({ name: 'ci', status: 'active', userId: u.id });
    expect(k.key.startsWith(`shu_${k.prefix}_`)).toBe(true);
    const row = await db
      .selectFrom('user_api_keys')
      .selectAll()
      .where('id', '=', k.id)
      .executeTakeFirstOrThrow();
    const secret = k.key.split('_').slice(2).join('_');
    expect(row.secret_hash).toBe(createHash('sha256').update(secret).digest('hex'));
    const list = await call(app, u, 'GET', '/api/v1/me/api-keys');
    expect(list.json().items).toHaveLength(1);
    expect(list.body).not.toContain(secret);
    // Expiry is mandatory and at most 365 days.
    for (const body of [{ name: 'x' }, { name: 'x', expiresInDays: 366 }]) {
      expectProblem(
        await call(app, u, 'POST', '/api/v1/me/api-keys', { body }),
        400,
        'VALIDATION_FAILED',
      );
    }
  });

  it("acts as the human with the human's roles; audit entries carry the key id", async () => {
    const u = await devLogin(app, 'Kai');
    const other = await devLogin(app, 'Olaf');
    const k = await createKey(u);
    const me = await withKey(k.key, 'GET', '/api/v1/me');
    expect(me.json()).toMatchObject({ kind: 'human', id: u.id });
    // Writes need no CSRF header with a bearer key.
    const key = projectKey();
    const created = await withKey(k.key, 'POST', '/api/v1/projects', { key, name: 'Via key' });
    expect(created.statusCode).toBe(201);
    const audit = await db
      .selectFrom('audit_log')
      .select(['actor_kind', 'actor_user_id', 'actor_token_id', 'action'])
      .where('object_type', '=', 'project')
      .orderBy('id', 'desc')
      .limit(1)
      .executeTakeFirstOrThrow();
    expect(audit).toMatchObject({ actor_kind: 'human', actor_user_id: u.id, actor_token_id: k.id });
    // The human's roles: the creator is project admin; another user's key sees nothing.
    expect((await withKey(k.key, 'GET', `/api/v1/projects/${key}/members`)).statusCode).toBe(200);
    const ok = await createKey(other);
    expectProblem(await withKey(ok.key, 'GET', `/api/v1/projects/${key}`), 404, 'NOT_FOUND');
    // Not a workspace admin: no user management.
    expectProblem(await withKey(k.key, 'GET', '/api/v1/admin/users'), 403, 'FORBIDDEN');
  });

  it('cannot create keys, change the password or end sessions', async () => {
    const u = await devLogin(app, 'Ken');
    const k = await createKey(u);
    expectProblem(
      await withKey(k.key, 'POST', '/api/v1/me/api-keys', { name: 'more', expiresInDays: 1 }),
      403,
      'FORBIDDEN',
    );
    expectProblem(
      await withKey(k.key, 'POST', '/api/v1/me/password', {
        currentPassword: 'x'.repeat(12),
        newPassword: 'y'.repeat(12),
      }),
      403,
      'FORBIDDEN',
    );
    expectProblem(await withKey(k.key, 'POST', '/api/v1/me/sessions/end-others'), 403, 'FORBIDDEN');
  });

  it('stop working when revoked or expired; unknown keys are 401', async () => {
    const u = await devLogin(app, 'Kira');
    const a = await createKey(u, 'a');
    const b = await createKey(u, 'b');
    expect((await withKey(a.key, 'GET', '/api/v1/me')).statusCode).toBe(200);
    const rev = await call(app, u, 'POST', `/api/v1/me/api-keys/${a.id}/revoke`);
    expect(rev.json()).toMatchObject({ status: 'revoked' });
    const p = expectProblem(await withKey(a.key, 'GET', '/api/v1/me'), 401, 'UNAUTHENTICATED');
    expect(p.hint).toContain('API');
    await db
      .updateTable('user_api_keys')
      .set({
        created_at: new Date(Date.now() - 2 * 86_400_000),
        expires_at: new Date(Date.now() - 1000),
      })
      .where('id', '=', b.id)
      .execute();
    expectProblem(await withKey(b.key, 'GET', '/api/v1/me'), 401, 'UNAUTHENTICATED');
    expectProblem(
      await withKey(`shu_aaaaaaaa_${'A'.repeat(43)}`, 'GET', '/api/v1/me'),
      401,
      'UNAUTHENTICATED',
    );
    // Another user cannot revoke the key.
    const other = await devLogin(app, 'Kurt');
    const c = await createKey(u, 'c');
    expectProblem(
      await call(app, other, 'POST', `/api/v1/me/api-keys/${c.id}/revoke`),
      404,
      'NOT_FOUND',
    );
  });

  it('workspace admins list and revoke any key; disabling a user revokes all keys', async () => {
    const u = await devLogin(app, 'Kevin');
    const a = await createKey(u, 'a');
    const b = await createKey(u, 'b');
    const list = await call(app, admin, 'GET', `/api/v1/admin/users/${u.id}/api-keys`);
    expect(
      list
        .json()
        .items.map((k: { id: string }) => k.id)
        .sort(),
    ).toEqual([a.id, b.id].sort());
    expectProblem(
      await call(app, u, 'GET', `/api/v1/admin/users/${admin.id}/api-keys`),
      403,
      'FORBIDDEN',
    );
    const rev = await call(
      app,
      admin,
      'POST',
      `/api/v1/admin/users/${u.id}/api-keys/${a.id}/revoke`,
    );
    expect(rev.json()).toMatchObject({ status: 'revoked' });
    expectProblem(await withKey(a.key, 'GET', '/api/v1/me'), 401, 'UNAUTHENTICATED');
    expect((await withKey(b.key, 'GET', '/api/v1/me')).statusCode).toBe(200);

    await call(app, admin, 'PATCH', `/api/v1/admin/users/${u.id}`, { body: { disabled: true } });
    expectProblem(await withKey(b.key, 'GET', '/api/v1/me'), 401, 'UNAUTHENTICATED');
    await call(app, admin, 'PATCH', `/api/v1/admin/users/${u.id}`, { body: { disabled: false } });
    // Re-enabling does not bring keys back.
    expectProblem(await withKey(b.key, 'GET', '/api/v1/me'), 401, 'UNAUTHENTICATED');
    const rows = await db
      .selectFrom('user_api_keys')
      .select(['revoked_at', 'revoked_by'])
      .where('user_id', '=', u.id)
      .execute();
    expect(rows.every((r) => r.revoked_at && r.revoked_by === admin.id)).toBe(true);
  });

  it('never writes keys to logs or the audit log', async () => {
    expect(keys.length).toBeGreaterThan(5);
    const audit = JSON.stringify(
      await db.selectFrom('audit_log').selectAll().where('object_type', '=', 'api_key').execute(),
    );
    expect(audit).toContain('user.api_key_created');
    expect(audit).toContain('user.api_key_revoked');
    for (const k of keys) {
      const secret = k.split('_').slice(2).join('_');
      expect(logs.text.includes(secret), 'key in log').toBe(false);
      expect(audit.includes(secret), 'key in audit').toBe(false);
      expect(audit.includes(createHash('sha256').update(secret).digest('hex'))).toBe(false);
    }
  });
});
