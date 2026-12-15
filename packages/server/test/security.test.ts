import { createHash } from 'node:crypto';
import { ensureDefaultWorkspace, hashPassword, MAX_FAILED_LOGINS } from '@spechub/core';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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

/** Password policy (REQ-1.34), security events and session management (REQ-1.37). */
let app: FastifyInstance;
let logs: LogCapture;
let admin: Session;
const breachUrls: string[] = [];
const BREACHED = 'tulpen-im-maerz-breached';
const sha1 = (s: string) => createHash('sha1').update(s).digest('hex').toUpperCase();

const UA_FIREFOX = 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0';
const UA_PHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

type Event = Record<string, unknown> & { event: string };
const events = (name?: string): Event[] =>
  logs.lines
    .map((l) => JSON.parse(l) as Record<string, unknown>)
    .filter((l): l is Event => typeof l.event === 'string')
    .filter((l) => !name || l.event === name);

/** A local account with a password, created directly (the setup flow is tested elsewhere). */
async function localUser(password: string): Promise<{ id: string; email: string }> {
  const ws = await ensureDefaultWorkspace(db);
  const email = `local-${uid()}@example.test`;
  const row = await db
    .insertInto('users')
    .values({
      workspace_id: ws.id,
      issuer: 'local',
      subject: email,
      email,
      display_name: 'Local User',
      password_hash: await hashPassword(password),
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return { id: row.id, email };
}

async function login(email: string, password: string, ua = UA_FIREFOX) {
  return app.inject({
    method: 'POST',
    url: '/auth/local/login',
    headers: {
      'x-requested-with': 'spechub',
      'content-type': 'application/json',
      'user-agent': ua,
    },
    payload: JSON.stringify({ email, password }),
  });
}

function sessionOf(res: Awaited<ReturnType<typeof login>>, email: string): Session {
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

const me = (s: Session) => call(app, s, 'GET', '/auth/me');

beforeAll(async () => {
  ({ app, logs } = await makeApp(
    { PASSWORD_CONTEXT_WORDS: 'acme, Umbrella Corp', PASSWORD_BREACH_CHECK: 'on' },
    {
      passwordFetch: (async (url: string | URL | Request) => {
        breachUrls.push(String(url));
        return new Response(`${sha1(BREACHED).slice(5)}:7\n`);
      }) as typeof fetch,
    },
  ));
  admin = await devLogin(app, 'SecAdmin');
  await db
    .updateTable('users')
    .set({ is_workspace_admin: true })
    .where('id', '=', admin.id)
    .execute();
});
afterAll(async () => {
  await app.close();
});

describe('password policy over REST (REQ-1.34)', () => {
  it('AC-1.34.2: a password with the context word "acme" is rejected with VALIDATION_FAILED', async () => {
    const pw = `start-${uid()}-tulpen`;
    const u = await localUser(pw);
    const s = sessionOf(await login(u.email, pw), u.email);
    const res = await call(app, s, 'POST', '/api/v1/me/password', {
      body: { currentPassword: pw, newPassword: 'acme-acme-2027' },
    });
    const p = expectProblem(res, 400, 'VALIDATION_FAILED');
    expect(p.detail).toContain('organisation name');
    // Configured multi-word context words count word by word.
    expectProblem(
      await call(app, s, 'POST', '/api/v1/me/password', {
        body: { currentPassword: pw, newPassword: 'blue-umbrella-in-the-rain' },
      }),
      400,
      'VALIDATION_FAILED',
    );
  });

  it('checks breached passwords via k-anonymity when PASSWORD_BREACH_CHECK=on', async () => {
    const pw = `start-${uid()}-tulpen`;
    const u = await localUser(pw);
    const s = sessionOf(await login(u.email, pw), u.email);
    breachUrls.length = 0;
    expectProblem(
      await call(app, s, 'POST', '/api/v1/me/password', {
        body: { currentPassword: pw, newPassword: BREACHED },
      }),
      400,
      'VALIDATION_FAILED',
    );
    const ok = await call(app, s, 'POST', '/api/v1/me/password', {
      body: { currentPassword: pw, newPassword: `fresh-${uid()}-gelbe-tulpen` },
    });
    expect(ok.statusCode).toBe(200);
    expect(breachUrls).toHaveLength(2);
    expect(breachUrls[0]).toBe(
      `https://api.pwnedpasswords.com/range/${sha1(BREACHED).slice(0, 5)}`,
    );
    expect(logs.text).not.toContain(BREACHED);
  });
});

describe('security events (REQ-1.37)', () => {
  it('AC-1.37.1: a failed local sign-in writes one auth.failed line without the password', async () => {
    const pw = `right-${uid()}-tulpen`;
    const u = await localUser(pw);
    const wrong = `wrong-${uid()}-tulpen`;
    const before = events('auth.failed').length;
    expectProblem(await login(u.email, wrong), 401, 'UNAUTHENTICATED');
    const lines = events('auth.failed').slice(before);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      event: 'auth.failed',
      level: 40,
      method: 'local',
      accountId: u.id,
      reason: 'wrong_password',
      clientIp: '127.0.0.1',
    });
    expect(logs.text).not.toContain(wrong);
    expect(logs.text).not.toContain(pw);
    // Unknown accounts: no account id.
    expectProblem(await login(`nobody-${uid()}@example.test`, wrong), 401, 'UNAUTHENTICATED');
    expect(events('auth.failed').at(-1)).toMatchObject({ accountId: null, reason: 'unknown_user' });
  });

  it('account.locked when the failures lock the account', async () => {
    const pw = `right-${uid()}-tulpen`;
    const u = await localUser(pw);
    for (let i = 0; i < MAX_FAILED_LOGINS; i++) await login(u.email, `wrong-${i}-tulpen-xyz`);
    const locked = events('account.locked').filter((e) => e.accountId === u.id);
    expect(locked).toHaveLength(1);
    await login(u.email, pw);
    expect(events('auth.failed').at(-1)).toMatchObject({ accountId: u.id, reason: 'locked' });
  });

  it('auth.failed for invalid bearer tokens (never the token)', async () => {
    const token = `shu_abcdefgh_${uid()}${uid()}`;
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/me/api-keys',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(401);
    expect(events('auth.failed').at(-1)).toMatchObject({
      method: 'api_key',
      reason: 'invalid_token',
    });
    expect(logs.text).not.toContain(token);
  });

  it('authz.denied with actor and object for a refused request', async () => {
    const u = await devLogin(app, 'Plain');
    expectProblem(await call(app, u, 'GET', '/api/v1/admin/users'), 403, 'FORBIDDEN');
    expect(events('authz.denied').at(-1)).toMatchObject({
      actor: { kind: 'human', id: u.id },
      object: 'GET /api/v1/admin/users',
      code: 'FORBIDDEN',
      clientIp: '127.0.0.1',
    });
  });

  it('authz.denied names the permission when the permission matrix refuses', async () => {
    const owner = await devLogin(app, 'Owner');
    const reader = await devLogin(app, 'Reader');
    const key = `SEC${uid().toUpperCase()}`.slice(0, 10);
    expect(
      (await call(app, owner, 'POST', '/api/v1/projects', { body: { key, name: 'Security' } }))
        .statusCode,
    ).toBe(201);
    const add = await call(app, owner, 'PUT', `/api/v1/projects/${key}/members/${reader.id}`, {
      body: { role: 'reader' },
    });
    expect(add.statusCode).toBeLessThan(300);
    const res = await call(app, reader, 'POST', `/api/v1/projects/${key}/specs`, {
      body: { title: 'Nope' },
    });
    expect(res.statusCode).toBe(403);
    expect(events('authz.denied').at(-1)).toMatchObject({
      actor: { kind: 'human', id: reader.id },
      permission: 'spec.create',
      object: `POST /api/v1/projects/${key}/specs`,
    });
    // The permission is not part of the response.
    expect(res.json()).not.toHaveProperty('permission');
  });

  it('csrf.missing for a cookie write without X-Requested-With', async () => {
    const res = await call(app, admin, 'POST', '/api/v1/me/sessions/end-others', { csrf: false });
    expectProblem(res, 403, 'CSRF_HEADER_MISSING');
    expect(events('csrf.missing').at(-1)).toMatchObject({
      method: 'POST',
      path: '/api/v1/me/sessions/end-others',
      actor: { kind: 'human', id: admin.id },
    });
  });

  it('rate_limit.exceeded when a limit hits', async () => {
    const limited = await makeApp({ RATE_LIMIT_AUTH_MAX: '2' });
    try {
      for (let i = 0; i < 3; i++) {
        await limited.app.inject({ method: 'GET', url: '/auth/login' });
      }
      const line = limited.logs.lines
        .map((l) => JSON.parse(l) as Record<string, unknown>)
        .find((l) => l.event === 'rate_limit.exceeded');
      expect(line).toMatchObject({ limit: 'sign-in requests', path: '/auth/login' });
    } finally {
      await limited.app.close();
    }
  });
});

describe('sessions (REQ-1.37)', () => {
  it('AC-1.37.2: with two sessions, ending one in the list rejects only that one', async () => {
    const pw = `sess-${uid()}-tulpen`;
    const u = await localUser(pw);
    const desk = sessionOf(await login(u.email, pw, UA_FIREFOX), u.email);
    const phone = sessionOf(await login(u.email, pw, UA_PHONE), u.email);

    const list = await call(app, desk, 'GET', '/api/v1/me/sessions');
    expect(list.statusCode).toBe(200);
    const items = list.json().items as {
      id: string;
      current: boolean;
      userAgent: string;
      createdAt: string;
      lastSeenAt: string;
    }[];
    expect(items).toHaveLength(2);
    const current = items.find((s) => s.current)!;
    const other = items.find((s) => !s.current)!;
    expect(current.userAgent).toBe(UA_FIREFOX);
    expect(other.userAgent).toBe(UA_PHONE);
    expect(other.createdAt).toBeTruthy();
    expect(other.lastSeenAt).toBeTruthy();
    // Neither the token nor its hash leaves the server.
    expect(list.body).not.toContain(desk.token);
    expect(list.body).not.toContain(createHash('sha256').update(phone.token).digest('hex'));

    const ended = await call(app, desk, 'POST', `/api/v1/me/sessions/${other.id}/end`);
    expect(ended.json()).toEqual({ endedSessions: 1 });
    expectProblem(await me(phone), 401, 'UNAUTHENTICATED');
    expect((await me(desk)).statusCode).toBe(200);
    const again = await call(app, desk, 'GET', '/api/v1/me/sessions');
    expect(again.json().items).toHaveLength(1);
    // Ending it again or a session of someone else: NOT_FOUND.
    expectProblem(
      await call(app, desk, 'POST', `/api/v1/me/sessions/${other.id}/end`),
      404,
      'NOT_FOUND',
    );
    const adminList = await call(app, admin, 'GET', '/api/v1/me/sessions');
    const adminSession = (adminList.json().items as { id: string }[])[0]!;
    expectProblem(
      await call(app, desk, 'POST', `/api/v1/me/sessions/${adminSession.id}/end`),
      404,
      'NOT_FOUND',
    );
    expect((await me(admin)).statusCode).toBe(200);
    expectProblem(
      await call(app, desk, 'POST', '/api/v1/me/sessions/not-a-uuid/end'),
      404,
      'NOT_FOUND',
    );
    // Audited.
    const audit = await db
      .selectFrom('audit_log')
      .select(['action', 'actor_user_id', 'after'])
      .where('object_id', '=', u.id)
      .where('action', '=', 'user.sessions_ended')
      .execute();
    expect(audit).toHaveLength(1);
    expect(audit[0]!.actor_user_id).toBe(u.id);
  });

  it('API keys can list but not end sessions', async () => {
    const u = await devLogin(app, 'Keyholder');
    const k = await call(app, u, 'POST', '/api/v1/me/api-keys', {
      body: { name: 'script', expiresInDays: 1 },
    });
    const headers = { authorization: `Bearer ${k.json().key as string}` };
    const list = await call(app, null, 'GET', '/api/v1/me/sessions', { headers });
    expect(list.statusCode).toBe(200);
    expect((list.json().items as { current: boolean }[]).every((s) => !s.current)).toBe(true);
    const id = (list.json().items as { id: string }[])[0]!.id;
    expectProblem(
      await call(app, null, 'POST', `/api/v1/me/sessions/${id}/end`, { headers }),
      403,
      'FORBIDDEN',
    );
  });

  it('workspace admins end all sessions of a user (audited); others may not', async () => {
    const pw = `adm-${uid()}-tulpen`;
    const u = await localUser(pw);
    const a = sessionOf(await login(u.email, pw), u.email);
    const b = sessionOf(await login(u.email, pw), u.email);
    const plain = await devLogin(app, 'NotAdmin');
    expectProblem(
      await call(app, plain, 'POST', `/api/v1/admin/users/${u.id}/sessions/end`),
      403,
      'FORBIDDEN',
    );
    expect((await me(a)).statusCode).toBe(200);
    const res = await call(app, admin, 'POST', `/api/v1/admin/users/${u.id}/sessions/end`);
    expect(res.json()).toEqual({ endedSessions: 2 });
    expectProblem(await me(a), 401, 'UNAUTHENTICATED');
    expectProblem(await me(b), 401, 'UNAUTHENTICATED');
    expectProblem(
      await call(
        app,
        admin,
        'POST',
        `/api/v1/admin/users/${'0'.repeat(8)}-0000-0000-0000-${'0'.repeat(12)}/sessions/end`,
      ),
      404,
      'NOT_FOUND',
    );
    const audit = await db
      .selectFrom('audit_log')
      .select(['actor_user_id', 'after'])
      .where('object_id', '=', u.id)
      .where('action', '=', 'user.sessions_ended')
      .executeTakeFirstOrThrow();
    expect(audit.actor_user_id).toBe(admin.id);
    expect(audit.after).toMatchObject({ endedSessions: 2, by: 'workspace_admin' });
    // For the own account, the admin's current session stays.
    const second = await devLogin(app, 'SecAdmin2');
    await db
      .updateTable('users')
      .set({ is_workspace_admin: true })
      .where('id', '=', second.id)
      .execute();
    const self = await call(app, second, 'POST', `/api/v1/admin/users/${second.id}/sessions/end`);
    expect(self.statusCode).toBe(200);
    expect((await me(second)).statusCode).toBe(200);
  });

  it('workspace admins end the sessions of all users except their own (audited)', async () => {
    const pw = `all-${uid()}-tulpen`;
    const u = await localUser(pw);
    const s = sessionOf(await login(u.email, pw), u.email);
    const other = await devLogin(app, 'Bystander');
    expectProblem(
      await call(app, other, 'POST', '/api/v1/admin/sessions/end-all'),
      403,
      'FORBIDDEN',
    );
    const res = await call(app, admin, 'POST', '/api/v1/admin/sessions/end-all');
    expect(res.statusCode).toBe(200);
    expect(res.json().endedSessions).toBeGreaterThanOrEqual(2);
    expectProblem(await me(s), 401, 'UNAUTHENTICATED');
    expectProblem(await me(other), 401, 'UNAUTHENTICATED');
    expect((await me(admin)).statusCode).toBe(200);
    const audit = await db
      .selectFrom('audit_log')
      .select(['actor_user_id', 'object_type', 'after'])
      .where('action', '=', 'workspace.sessions_ended')
      .orderBy('id', 'desc')
      .executeTakeFirstOrThrow();
    expect(audit.actor_user_id).toBe(admin.id);
    expect(audit.object_type).toBe('workspace');
  });
});
