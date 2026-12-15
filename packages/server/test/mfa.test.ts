import { createHash } from 'node:crypto';
import { base32Decode, MAX_CHALLENGE_ATTEMPTS, totp } from '@spechub/core';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { call, db, expectProblem, makeApp, uid, type LogCapture, type Session } from './helpers.ts';
import { SoftAuthenticator } from './webauthn-authenticator.ts';

/** Second factor for local accounts (REQ-1.33, ADR-34). */
let app: FastifyInstance;
let logs: LogCapture;
let admin: Session;
let auditFrom = '0';
/** Passwords, TOTP secrets, recovery codes and challenge tokens; none may be logged or audited. */
const secrets: string[] = [];

const ORIGIN = 'http://spechub.test';
const H = { 'x-requested-with': 'spechub', 'content-type': 'application/json' };

function cookieOf(res: LightMyRequestResponse, name: string): string | undefined {
  return res.cookies.find((c) => c.name === name)?.value;
}

/** A browser-like cookie jar for one sign-in (MFA challenge cookie + session). */
class Browser {
  mfa?: string;
  session?: string;
  get cookie() {
    return [
      this.mfa && `spechub_mfa=${this.mfa}`,
      this.session && `spechub_session=${this.session}`,
    ]
      .filter(Boolean)
      .join('; ');
  }
  async post(url: string, body: unknown = {}) {
    const res = await app.inject({
      method: 'POST',
      url,
      headers: { ...H, ...(this.cookie && { cookie: this.cookie }) },
      payload: JSON.stringify(body),
    });
    this.take(res);
    return res;
  }
  async get(url: string) {
    const res = await app.inject({
      method: 'GET',
      url,
      headers: { accept: 'application/json', ...(this.cookie && { cookie: this.cookie }) },
    });
    this.take(res);
    return res;
  }
  private take(res: LightMyRequestResponse) {
    for (const c of res.cookies) {
      if (c.name === 'spechub_mfa') {
        this.mfa = c.value || undefined;
        if (c.value) secrets.push(c.value);
      }
      if (c.name === 'spechub_session') this.session = c.value || undefined;
    }
  }
  asSession(email: string, id: string): Session {
    return {
      cookie: `spechub_session=${this.session}`,
      token: this.session!,
      id,
      email,
      displayName: '',
    };
  }
}

type LocalUser = { id: string; email: string; password: string; session: Session };

const pw = () => {
  const p = `pw-${uid()}${uid()}-correct-horse`;
  secrets.push(p);
  return p;
};

async function setMfaRequired(mode: 'off' | 'admins' | 'all') {
  const cur = await call(app, admin, 'GET', '/api/v1/workspace/settings');
  const res = await call(app, admin, 'PATCH', '/api/v1/workspace/settings', {
    body: { mfaRequired: mode },
    ifMatch: cur.json().version,
  });
  expect(res.statusCode, res.body).toBe(200);
  expect(res.json().mfaRequired).toBe(mode);
}

/** Invites a local user and accepts the invitation (sign-in may stop at the second step). */
async function invite(name: string, isAdmin = false) {
  const email = `${name.toLowerCase()}-${uid()}@example.test`;
  const inv = await call(app, admin, 'POST', '/api/v1/admin/users', {
    body: { email, displayName: name },
  });
  expect(inv.statusCode, inv.body).toBe(201);
  const id = inv.json().user.id as string;
  if (isAdmin) {
    const p = await call(app, admin, 'PATCH', `/api/v1/admin/users/${id}`, {
      body: { isWorkspaceAdmin: true },
    });
    expect(p.statusCode).toBe(200);
  }
  const token = new URL(inv.json().link.url).searchParams.get('token')!;
  secrets.push(token);
  const password = pw();
  const b = new Browser();
  const res = await b.post('/auth/password/set', { token, password });
  return { id, email, password, browser: b, res };
}

async function localUser(name: string, isAdmin = false): Promise<LocalUser> {
  const u = await invite(name, isAdmin);
  expect(u.res.statusCode, u.res.body).toBe(200);
  return {
    id: u.id,
    email: u.email,
    password: u.password,
    session: u.browser.asSession(u.email, u.id),
  };
}

/** Sets up TOTP on the account page; returns the decoded key and the recovery codes. */
async function enrolTotp(u: LocalUser) {
  const start = await call(app, u.session, 'POST', '/api/v1/me/mfa/totp');
  expect(start.statusCode, start.body).toBe(200);
  expect(start.headers['cache-control']).toBe('no-store');
  const { secret, uri } = start.json() as { secret: string; uri: string };
  secrets.push(secret);
  expect(uri).toMatch(/^otpauth:\/\/totp\/SpecHub:/);
  expect(new URL(uri).searchParams.get('secret')).toBe(secret);
  const key = base32Decode(secret);
  const confirm = await call(app, u.session, 'POST', '/api/v1/me/mfa/totp/confirm', {
    body: { code: totp(key, Date.now()) },
  });
  expect(confirm.statusCode, confirm.body).toBe(200);
  const codes = confirm.json().recoveryCodes as string[] | null;
  if (codes) secrets.push(...codes);
  return { key, codes };
}

/** Allows another TOTP code in the same 30-second window (tests only). */
const forgetTotpUse = (userId: string) =>
  db.updateTable('user_totp').set({ last_used_step: 0 }).where('user_id', '=', userId).execute();

const age = (session: Session, minutes: number) =>
  db
    .updateTable('sessions')
    .set({ authenticated_at: new Date(Date.now() - minutes * 60_000) })
    .where('id_hash', '=', sha256(session.token))
    .execute();

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

async function auditSince(action: string, objectId: string) {
  return db
    .selectFrom('audit_log')
    .selectAll()
    .where('id', '>', auditFrom)
    .where('action', '=', action)
    .where('object_id', '=', objectId)
    .execute();
}

beforeAll(async () => {
  const adminEmail = `mfa-admin-${uid()}@example.test`;
  ({ app, logs } = await makeApp({ PUBLIC_URL: ORIGIN, BOOTSTRAP_ADMIN_EMAIL: adminEmail }));
  const last = await db
    .selectFrom('audit_log')
    .select((eb) => eb.fn.max('id').as('id'))
    .executeTakeFirst();
  auditFrom = (last?.id as string | null) ?? '0';
  const res = await app.inject({
    method: 'POST',
    url: '/auth/dev-login',
    headers: H,
    payload: JSON.stringify({ email: adminEmail, displayName: 'MFA Admin' }),
  });
  const token = cookieOf(res, 'spechub_session')!;
  admin = {
    cookie: `spechub_session=${token}`,
    token,
    id: res.json().id,
    email: adminEmail,
    displayName: 'MFA Admin',
  };
  expect(res.json().isWorkspaceAdmin).toBe(true);
});
afterAll(async () => {
  // The workspace is shared with the other suites.
  await setMfaRequired('off');
  await app.close();
});

describe('TOTP', () => {
  it('is set up on the account page with a QR URI and confirmed with a code', async () => {
    const u = await localUser('Tina');
    const before = await call(app, u.session, 'GET', '/api/v1/me/mfa');
    expect(before.json()).toMatchObject({
      required: false,
      available: true,
      totp: { enabled: false },
      passkeys: [],
      recoveryCodes: { remaining: 0 },
    });
    expect(new Date(before.json().reauthUntil).getTime()).toBeGreaterThan(Date.now());

    const start = await call(app, u.session, 'POST', '/api/v1/me/mfa/totp');
    const key = base32Decode(start.json().secret);
    secrets.push(start.json().secret);
    expectProblem(
      await call(app, u.session, 'POST', '/api/v1/me/mfa/totp/confirm', {
        body: { code: totp(key, Date.now() + 5 * 60_000) },
      }),
      400,
      'VALIDATION_FAILED',
    );
    const ok = await call(app, u.session, 'POST', '/api/v1/me/mfa/totp/confirm', {
      body: { code: totp(key, Date.now()) },
    });
    expect(ok.statusCode).toBe(200);
    const codes = ok.json().recoveryCodes as string[];
    secrets.push(...codes);
    expect(codes).toHaveLength(10);
    for (const c of codes) expect(c).toMatch(/^[a-z2-9]{4}(-[a-z2-9]{4}){3}$/);
    expect(new Set(codes).size).toBe(10);

    // Stored encrypted and hashed only.
    const row = await db
      .selectFrom('user_totp')
      .selectAll()
      .where('user_id', '=', u.id)
      .executeTakeFirstOrThrow();
    expect(row.secret_encrypted).not.toContain(start.json().secret);
    expect(row.confirmed_at).not.toBeNull();
    const stored = await db
      .selectFrom('user_recovery_codes')
      .select('code_hash')
      .where('user_id', '=', u.id)
      .execute();
    expect(stored).toHaveLength(10);
    expect(stored.map((s) => s.code_hash)).not.toContain(codes[0]);

    const after = await call(app, u.session, 'GET', '/api/v1/me/mfa');
    expect(after.json()).toMatchObject({
      totp: { enabled: true },
      recoveryCodes: { remaining: 10 },
    });
    expect(await auditSince('user.mfa_totp_enabled', u.id)).toHaveLength(1);
    // A second app needs the first one removed.
    expectProblem(await call(app, u.session, 'POST', '/api/v1/me/mfa/totp'), 409, 'CONFLICT');
  });

  it('sign-in: the password alone creates no session; a valid code does, each code only once', async () => {
    const u = await localUser('Theo');
    const { key } = await enrolTotp(u);
    await forgetTotpUse(u.id);

    const b = new Browser();
    const step = await b.post('/auth/local/login', { email: u.email, password: u.password });
    expect(step.statusCode).toBe(202);
    expect(step.json()).toMatchObject({ next: 'verify', methods: ['totp', 'recovery'] });
    expect(cookieOf(step, 'spechub_session')).toBeUndefined();
    const mfaCookie = step.cookies.find((c) => c.name === 'spechub_mfa')!;
    expect(mfaCookie).toMatchObject({ httpOnly: true, path: '/auth' });
    expect((await b.get('/auth/mfa')).json()).toMatchObject({ next: 'verify' });
    // The challenge cookie is no session.
    expect((await b.get('/auth/me')).statusCode).toBe(401);

    const code = totp(key, Date.now());
    const ok = await b.post('/auth/mfa/totp', { code });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json()).toMatchObject({ id: u.id, method: 'local' });
    expect(b.session).toBeTruthy();
    expect((await b.get('/auth/me')).statusCode).toBe(200);
    expect(await auditSince('user.mfa_failed', u.id)).toHaveLength(0);

    // Replay: the same code cannot be used again.
    const b2 = new Browser();
    expect(
      (await b2.post('/auth/local/login', { email: u.email, password: u.password })).statusCode,
    ).toBe(202);
    expectProblem(await b2.post('/auth/mfa/totp', { code }), 401, 'UNAUTHENTICATED');
    expect(b2.session).toBeUndefined();
  });

  it('AC-1.33.1: required second factor, correct password, invalid code: no session, attempt logged', async () => {
    const u = await localUser('Ada');
    await enrolTotp(u);
    await setMfaRequired('all');
    const sessionsOf = () =>
      db.selectFrom('sessions').select('id_hash').where('user_id', '=', u.id).execute();
    const before = (await sessionsOf()).length;
    try {
      const b = new Browser();
      const step = await b.post('/auth/local/login', { email: u.email, password: u.password });
      expect(step.statusCode).toBe(202);
      expect(cookieOf(step, 'spechub_session')).toBeUndefined();
      const bad = await b.post('/auth/mfa/totp', { code: '000000' });
      expectProblem(bad, 401, 'UNAUTHENTICATED');
      expect(cookieOf(bad, 'spechub_session')).toBeUndefined();
      expect(b.session).toBeUndefined();
      expect(await sessionsOf()).toHaveLength(before);
      const failed = await auditSince('user.mfa_failed', u.id);
      expect(failed).toHaveLength(1);
      expect(failed[0]!.after).toMatchObject({ method: 'totp', step: 'login', attempts: 1 });
      const events = logs.lines
        .map((l) => JSON.parse(l) as Record<string, unknown>)
        .filter((l) => l.event === 'auth.failed' && l.accountId === u.id);
      expect(events.at(-1)).toMatchObject({ method: 'totp', reason: 'wrong_factor' });
    } finally {
      await setMfaRequired('off');
    }
  });

  it('wrong codes end the challenge after the limit and count towards the lockout', async () => {
    const u = await localUser('Lars');
    const { key } = await enrolTotp(u);
    const b = new Browser();
    await b.post('/auth/local/login', { email: u.email, password: u.password });
    for (let i = 0; i < MAX_CHALLENGE_ATTEMPTS; i++) {
      expectProblem(await b.post('/auth/mfa/totp', { code: '000000' }), 401, 'UNAUTHENTICATED');
    }
    await forgetTotpUse(u.id);
    // The challenge is gone: even the right code needs the password again.
    const gone = await b.post('/auth/mfa/totp', { code: totp(key, Date.now()) });
    expectProblem(gone, 401, 'UNAUTHENTICATED');
    expect(gone.json().detail).toMatch(/Sign in again/);
    // The correct password does not reset the failure counter while a factor is pending.
    const b2 = new Browser();
    await b2.post('/auth/local/login', { email: u.email, password: u.password });
    for (let i = 0; i < MAX_CHALLENGE_ATTEMPTS; i++)
      await b2.post('/auth/mfa/totp', { code: '000000' });
    const row = await db
      .selectFrom('users')
      .select(['locked_until'])
      .where('id', '=', u.id)
      .executeTakeFirstOrThrow();
    expect(row.locked_until!.getTime()).toBeGreaterThan(Date.now());
    expect(await auditSince('user.locked', u.id)).toHaveLength(1);
    const b3 = new Browser();
    expectProblem(
      await b3.post('/auth/local/login', { email: u.email, password: u.password }),
      401,
      'UNAUTHENTICATED',
    );
  });

  it('recovery codes sign in once each', async () => {
    const u = await localUser('Rita');
    const { codes } = await enrolTotp(u);
    const code = codes![3]!;
    const b = new Browser();
    await b.post('/auth/local/login', { email: u.email, password: u.password });
    const ok = await b.post('/auth/mfa/recovery', {
      code: code.toUpperCase().replaceAll('-', ' '),
    });
    expect(ok.statusCode, ok.body).toBe(200);
    const used = await auditSince('user.mfa_recovery_code_used', u.id);
    expect(used[0]!.after).toMatchObject({ remaining: 9 });
    const b2 = new Browser();
    await b2.post('/auth/local/login', { email: u.email, password: u.password });
    expectProblem(await b2.post('/auth/mfa/recovery', { code }), 401, 'UNAUTHENTICATED');
  });
});

describe('workspace requirement and enrolment', () => {
  it('admins: only local workspace admins without a factor must enrol; off: nobody', async () => {
    const plain = await localUser('Paul');
    const boss = await localUser('Bea', true);
    await setMfaRequired('admins');
    try {
      const settings = await auditSince('workspace.settings_updated', 'workspace');
      expect(settings.at(-1)!.after).toMatchObject({ mfaRequired: 'admins' });
      const p = new Browser();
      expect(
        (await p.post('/auth/local/login', { email: plain.email, password: plain.password }))
          .statusCode,
      ).toBe(200);
      const a = new Browser();
      const step = await a.post('/auth/local/login', {
        email: boss.email,
        password: boss.password,
      });
      expect(step.statusCode).toBe(202);
      expect(step.json()).toMatchObject({ next: 'enrol', methods: ['totp', 'passkey'] });
      expect(a.session).toBeUndefined();
      // Only the enrolment is possible with this challenge.
      expectProblem(await a.post('/auth/mfa/totp', { code: '123456' }), 401, 'UNAUTHENTICATED');
      const start = await a.post('/auth/mfa/enrol/totp');
      expect(start.statusCode, start.body).toBe(200);
      secrets.push(start.json().secret);
      const key = base32Decode(start.json().secret);
      expectProblem(
        await a.post('/auth/mfa/enrol/totp/confirm', { code: totp(key, Date.now() - 600_000) }),
        400,
        'VALIDATION_FAILED',
      );
      const done = await a.post('/auth/mfa/enrol/totp/confirm', { code: totp(key, Date.now()) });
      expect(done.statusCode, done.body).toBe(200);
      expect(done.json().user.id).toBe(boss.id);
      expect(done.json().recoveryCodes).toHaveLength(10);
      secrets.push(...(done.json().recoveryCodes as string[]));
      expect(a.session).toBeTruthy();
      // The admin now has a factor; removing the last one is refused while required.
      const s = a.asSession(boss.email, boss.id);
      expectProblem(await call(app, s, 'DELETE', '/api/v1/me/mfa/totp'), 409, 'INVALID_TRANSITION');
      const users = await call(app, admin, 'GET', '/api/v1/admin/users');
      const view = (users.json().items as { id: string; mfa: boolean }[]).find(
        (x) => x.id === boss.id,
      );
      expect(view?.mfa).toBe(true);
    } finally {
      await setMfaRequired('off');
    }
    const p2 = new Browser();
    expect(
      (await p2.post('/auth/local/login', { email: plain.email, password: plain.password }))
        .statusCode,
    ).toBe(200);
  });

  it('all: an invitation is accepted only together with the enrolment', async () => {
    await setMfaRequired('all');
    try {
      const u = await invite('Ines');
      expect(u.res.statusCode).toBe(202);
      expect(u.res.json().next).toBe('enrol');
      expect(u.browser.session).toBeUndefined();
    } finally {
      await setMfaRequired('off');
    }
  });

  it('a password reset by link does not bypass the second factor', async () => {
    const u = await localUser('Rolf');
    const { key } = await enrolTotp(u);
    const link = await call(app, admin, 'POST', `/api/v1/admin/users/${u.id}/password-link`);
    const token = new URL(link.json().url).searchParams.get('token')!;
    secrets.push(token);
    const b = new Browser();
    const res = await b.post('/auth/password/set', { token, password: pw() });
    expect(res.statusCode).toBe(202);
    expect(res.json()).toMatchObject({ next: 'verify', methods: ['totp', 'recovery'] });
    expect(b.session).toBeUndefined();
    await forgetTotpUse(u.id);
    const ok = await b.post('/auth/mfa/totp', { code: totp(key, Date.now()) });
    expect(ok.statusCode).toBe(200);
  });

  it('workspace admins reset a lost factor; the user can then sign in with the password', async () => {
    const u = await localUser('Lotte');
    await enrolTotp(u);
    const other = await localUser('Nina');
    expectProblem(
      await call(app, other.session, 'POST', `/api/v1/admin/users/${u.id}/mfa/reset`),
      403,
      'FORBIDDEN',
    );
    const reset = await call(app, admin, 'POST', `/api/v1/admin/users/${u.id}/mfa/reset`);
    expect(reset.statusCode, reset.body).toBe(204);
    expect((await call(app, u.session, 'GET', '/auth/me')).statusCode).toBe(401);
    const audit = await auditSince('user.mfa_reset', u.id);
    expect(audit[0]!.after).toMatchObject({ totp: true, passkeys: 0, recoveryCodes: 10 });
    const b = new Browser();
    expect(
      (await b.post('/auth/local/login', { email: u.email, password: u.password })).statusCode,
    ).toBe(200);
    expectProblem(
      await call(app, admin, 'POST', `/api/v1/admin/users/${admin.id}/mfa/reset`),
      409,
      'INVALID_TRANSITION',
    );
  });
});

describe('re-authentication (5 minutes)', () => {
  it('AC-1.33.2: an older session must re-authenticate before creating an API key', async () => {
    const u = await localUser('Kai');
    await age(u.session, 6);
    const res = await call(app, u.session, 'POST', '/api/v1/me/api-keys', {
      body: { name: 'ci', expiresInDays: 30 },
    });
    expectProblem(res, 403, 'REAUTH_REQUIRED');
    expect(res.json().hint).toMatch(/auth\/reauth/);
    expectProblem(
      await call(app, u.session, 'POST', '/auth/reauth', {
        body: { password: 'wrong-password-123' },
      }),
      401,
      'UNAUTHENTICATED',
    );
    const re = await call(app, u.session, 'POST', '/auth/reauth', {
      body: { password: u.password },
    });
    expect(re.statusCode, re.body).toBe(200);
    expect(new Date(re.json().reauthUntil).getTime() - Date.now()).toBeGreaterThan(4 * 60_000);
    const key = await call(app, u.session, 'POST', '/api/v1/me/api-keys', {
      body: { name: 'ci', expiresInDays: 30 },
    });
    expect(key.statusCode).toBe(201);
    secrets.push(key.json().key);
    // A key cannot re-authenticate or change factors.
    const bearer = { authorization: `Bearer ${key.json().key}` };
    expectProblem(
      await app.inject({
        method: 'POST',
        url: '/api/v1/me/mfa/totp',
        headers: { ...bearer, 'content-type': 'application/json' },
        payload: '{}',
      }),
      403,
      'FORBIDDEN',
    );
    expectProblem(
      await app.inject({
        method: 'POST',
        url: '/auth/reauth',
        headers: { ...bearer, 'content-type': 'application/json' },
        payload: JSON.stringify({ password: u.password }),
      }),
      403,
      'FORBIDDEN',
    );
  });

  it('changing factors needs a recent authentication; with a factor only the factor counts', async () => {
    const u = await localUser('Uwe');
    const { key } = await enrolTotp(u);
    await age(u.session, 10);
    expectProblem(
      await call(app, u.session, 'DELETE', '/api/v1/me/mfa/totp'),
      403,
      'REAUTH_REQUIRED',
    );
    expectProblem(
      await call(app, u.session, 'POST', '/api/v1/me/mfa/recovery-codes'),
      403,
      'REAUTH_REQUIRED',
    );
    expectProblem(
      await call(app, u.session, 'POST', '/auth/reauth', { body: { password: u.password } }),
      400,
      'VALIDATION_FAILED',
    );
    await forgetTotpUse(u.id);
    const re = await call(app, u.session, 'POST', '/auth/reauth', {
      body: { code: totp(key, Date.now()) },
    });
    expect(re.statusCode, re.body).toBe(200);
    const fresh = await call(app, u.session, 'POST', '/api/v1/me/mfa/recovery-codes');
    expect(fresh.statusCode).toBe(200);
    expect(fresh.json().recoveryCodes).toHaveLength(10);
    secrets.push(...(fresh.json().recoveryCodes as string[]));
    const del = await call(app, u.session, 'DELETE', '/api/v1/me/mfa/totp');
    expect(del.statusCode).toBe(204);
    // No factor left: the recovery codes are gone too.
    expect((await call(app, u.session, 'GET', '/api/v1/me/mfa')).json()).toMatchObject({
      totp: { enabled: false },
      recoveryCodes: { remaining: 0 },
    });
    expect(await auditSince('user.mfa_totp_removed', u.id)).toHaveLength(1);
    expect(await auditSince('user.mfa_recovery_codes_generated', u.id)).toHaveLength(1);
  });

  it('dev-login users re-authenticate without a credential (development only)', async () => {
    await age(admin, 6);
    expectProblem(
      await call(app, admin, 'POST', '/api/v1/me/api-keys', {
        body: { name: 'x', expiresInDays: 1 },
      }),
      403,
      'REAUTH_REQUIRED',
    );
    expect((await call(app, admin, 'POST', '/auth/reauth')).statusCode).toBe(200);
  });
});

describe('passkeys (WebAuthn)', () => {
  it('registers named passkeys and signs in with one as second factor', async () => {
    const u = await localUser('Petra');
    const auth = new SoftAuthenticator('spechub.test', ORIGIN);
    const opts = await call(app, u.session, 'POST', '/api/v1/me/mfa/passkeys/options');
    expect(opts.statusCode, opts.body).toBe(200);
    expect(opts.json()).toMatchObject({ rp: { id: 'spechub.test', name: 'SpecHub' } });
    // A response from another origin is refused.
    const evil = await call(app, u.session, 'POST', '/api/v1/me/mfa/passkeys', {
      body: { name: 'Laptop', response: auth.register(opts.json(), 'http://evil.test') },
    });
    expectProblem(evil, 400, 'VALIDATION_FAILED');
    const opts2 = await call(app, u.session, 'POST', '/api/v1/me/mfa/passkeys/options');
    const reg = await call(app, u.session, 'POST', '/api/v1/me/mfa/passkeys', {
      body: { name: 'Laptop', response: auth.register(opts2.json()) },
    });
    expect(reg.statusCode, reg.body).toBe(201);
    expect(reg.json().passkey).toMatchObject({ name: 'Laptop', deviceType: 'singleDevice' });
    expect(reg.json().recoveryCodes).toHaveLength(10);
    secrets.push(...(reg.json().recoveryCodes as string[]));
    // The challenge is single use.
    expectProblem(
      await call(app, u.session, 'POST', '/api/v1/me/mfa/passkeys', {
        body: { name: 'Again', response: auth.register(opts2.json()) },
      }),
      409,
      'INVALID_TRANSITION',
    );
    // A second passkey; no new recovery codes.
    const auth2 = new SoftAuthenticator('spechub.test', ORIGIN);
    const o3 = await call(app, u.session, 'POST', '/api/v1/me/mfa/passkeys/options');
    expect((o3.json().excludeCredentials as { id: string }[]).map((c) => c.id)).toEqual([auth.id]);
    const reg2 = await call(app, u.session, 'POST', '/api/v1/me/mfa/passkeys', {
      body: { name: 'Phone', response: auth2.register(o3.json()) },
    });
    expect(reg2.statusCode).toBe(201);
    expect(reg2.json().recoveryCodes).toBeNull();

    const b = new Browser();
    const step = await b.post('/auth/local/login', { email: u.email, password: u.password });
    expect(step.json()).toMatchObject({ next: 'verify', methods: ['passkey', 'recovery'] });
    const a = await b.post('/auth/mfa/passkey/options');
    expect(a.statusCode, a.body).toBe(200);
    expect((a.json().allowCredentials as { id: string }[]).map((c) => c.id).sort()).toEqual(
      [auth.id, auth2.id].sort(),
    );
    // A forged signature (other key, same credential id) fails and ends that WebAuthn challenge.
    const forger = new SoftAuthenticator('spechub.test', ORIGIN);
    const forged = forger.assert(a.json());
    forged.id = auth.id;
    forged.rawId = auth.id;
    expectProblem(await b.post('/auth/mfa/passkey', { response: forged }), 401, 'UNAUTHENTICATED');
    expectProblem(
      await b.post('/auth/mfa/passkey', { response: auth.assert(a.json()) }),
      401,
      'UNAUTHENTICATED',
    );
    const a2 = await b.post('/auth/mfa/passkey/options');
    const ok = await b.post('/auth/mfa/passkey', { response: auth.assert(a2.json()) });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(b.session).toBeTruthy();
    const status = await call(app, u.session, 'GET', '/api/v1/me/mfa');
    const keys = status.json().passkeys as { name: string; lastUsedAt: string | null }[];
    expect(keys.map((k) => k.name)).toEqual(['Laptop', 'Phone']);
    expect(keys[0]!.lastUsedAt).not.toBeNull();

    // Re-authentication with a passkey; then remove one.
    await age(u.session, 6);
    const ro = await call(app, u.session, 'POST', '/auth/reauth/passkey/options');
    expect(ro.statusCode, ro.body).toBe(200);
    const re = await call(app, u.session, 'POST', '/auth/reauth/passkey', {
      body: { response: auth2.assert(ro.json()) },
    });
    expect(re.statusCode, re.body).toBe(200);
    const id = (status.json().passkeys as { id: string }[])[1]!.id;
    expect((await call(app, u.session, 'DELETE', `/api/v1/me/mfa/passkeys/${id}`)).statusCode).toBe(
      204,
    );
    expect(await auditSince('user.mfa_passkey_removed', u.id)).toHaveLength(1);
    expect(await auditSince('user.mfa_passkey_added', u.id)).toHaveLength(2);
  });

  it('forced enrolment with a passkey', async () => {
    const boss = await localUser('Petr', true);
    await setMfaRequired('admins');
    try {
      const b = new Browser();
      const step = await b.post('/auth/local/login', {
        email: boss.email,
        password: boss.password,
      });
      expect(step.json().next).toBe('enrol');
      const opts = await b.post('/auth/mfa/enrol/passkey/options');
      expect(opts.statusCode, opts.body).toBe(200);
      const auth = new SoftAuthenticator('spechub.test', ORIGIN);
      const done = await b.post('/auth/mfa/enrol/passkey', {
        name: 'YubiKey',
        response: auth.register(opts.json()),
      });
      expect(done.statusCode, done.body).toBe(200);
      expect(done.json().recoveryCodes).toHaveLength(10);
      secrets.push(...(done.json().recoveryCodes as string[]));
      expect(b.session).toBeTruthy();
    } finally {
      await setMfaRequired('off');
    }
  });
});

describe('secrets', () => {
  it('never appear in the application log or the audit log', async () => {
    const audit = await db
      .selectFrom('audit_log')
      .selectAll()
      .where('id', '>', auditFrom)
      .execute();
    const auditText = JSON.stringify(audit);
    for (const s of secrets) {
      expect(logs.text.includes(s), 'secret in log').toBe(false);
      expect(auditText.includes(s), 'secret in audit').toBe(false);
    }
    expect(secrets.length).toBeGreaterThan(20);
  });
});
