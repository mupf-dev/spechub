import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { call, db, devLogin, expectProblem, makeApp, projectKey, type Session } from './helpers.ts';

/** REQ-1.38: correction, erasure (crypto-shredding, ADR-26), privacy links over REST. */
let app: FastifyInstance;
let admin: Session;

beforeAll(async () => {
  ({ app } = await makeApp({
    PRIVACY_URL: 'https://operator.example/privacy',
    IMPRINT_URL: 'https://operator.example/imprint',
  }));
  admin = await devLogin(app, 'PrivacyAdmin');
  await db
    .updateTable('users')
    .set({ is_workspace_admin: true })
    .where('id', '=', admin.id)
    .execute();
});
afterAll(async () => {
  await app.close();
});

describe('privacy notice and imprint (REQ-1.38, DSGVO Art. 13)', () => {
  it('/auth/config names the links when configured, and omits them otherwise', async () => {
    const res = await app.inject({ method: 'GET', url: '/auth/config' });
    expect(res.json()).toMatchObject({
      privacyUrl: 'https://operator.example/privacy',
      imprintUrl: 'https://operator.example/imprint',
    });
    const plain = (await makeApp()).app;
    try {
      const r = (await plain.inject({ method: 'GET', url: '/auth/config' })).json();
      expect(r.privacyUrl).toBeUndefined();
      expect(r.imprintUrl).toBeUndefined();
    } finally {
      await plain.close();
    }
  });
});

describe('PATCH /api/v1/me (correction)', () => {
  it('changes the own display name; empty names are refused', async () => {
    const u = await devLogin(app, 'Quirin');
    const res = await call(app, u, 'PATCH', '/api/v1/me', { body: { displayName: 'Quirin Q.' } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ kind: 'human', displayName: 'Quirin Q.' });
    const me = await call(app, u, 'GET', '/api/v1/me');
    expect(me.json().displayName).toBe('Quirin Q.');
    expectProblem(
      await call(app, u, 'PATCH', '/api/v1/me', { body: { displayName: ' ' } }),
      400,
      'VALIDATION_FAILED',
    );
  });
});

describe('erasure over REST (AC-1.38.1)', () => {
  it('erases a disabled user: browser session only, exact name; export unreadable, chain ok', async () => {
    const paula: Session = await devLogin(app, 'PaulaPrivat');
    const key = projectKey();
    const created = await call(app, paula, 'POST', '/api/v1/projects', {
      body: { key, name: `Project of Paula ${key}` },
    });
    expect(created.statusCode).toBe(201);
    const exportCsv = async () =>
      (await call(app, admin, 'GET', `/api/v1/projects/${key}/audit/export?format=csv`)).body;
    expect(await exportCsv()).toContain('PaulaPrivat');

    const url = `/api/v1/admin/users/${paula.id}/erase`;
    // Not before the user is disabled.
    expectProblem(
      await call(app, admin, 'POST', url, { body: { confirm: 'PaulaPrivat' } }),
      409,
      'INVALID_TRANSITION',
    );
    const off = await call(app, admin, 'PATCH', `/api/v1/admin/users/${paula.id}`, {
      body: { disabled: true },
    });
    expect(off.statusCode).toBe(200);
    // API keys cannot erase (browser session only).
    const k = await call(app, admin, 'POST', '/api/v1/me/api-keys', {
      body: { name: 'erase', expiresInDays: 1 },
    });
    const bearer = await app.inject({
      method: 'POST',
      url,
      headers: { authorization: `Bearer ${k.json().key}`, 'content-type': 'application/json' },
      payload: JSON.stringify({ confirm: 'PaulaPrivat' }),
    });
    expectProblem(bearer, 403, 'FORBIDDEN');
    expectProblem(
      await call(app, admin, 'POST', url, { body: { confirm: 'paulaprivat' } }),
      400,
      'VALIDATION_FAILED',
    );
    // A recent re-authentication is required (REQ-1.33 step-up).
    const setAuth = (at: Date) =>
      db
        .updateTable('sessions')
        .set({ authenticated_at: at })
        .where('user_id', '=', admin.id)
        .execute();
    await setAuth(new Date(Date.now() - 3_600_000));
    expectProblem(
      await call(app, admin, 'POST', url, { body: { confirm: 'PaulaPrivat' } }),
      403,
      'REAUTH_REQUIRED',
    );
    await setAuth(new Date());
    const erased = await call(app, admin, 'POST', url, { body: { confirm: 'PaulaPrivat' } });
    expect(erased.statusCode).toBe(200);
    expect(erased.json()).toMatchObject({
      id: paula.id,
      displayName: `Erased person (#${paula.id.slice(0, 8)})`,
      email: null,
      disabled: true,
      erased: true,
    });
    const csv = await exportCsv();
    expect(csv).not.toContain('PaulaPrivat');
    expect(csv).not.toContain(paula.email);
    expect(csv).toContain(`Erased person (#${paula.id.slice(0, 8)})`);
    const v = await call(app, admin, 'GET', '/api/v1/audit/verify');
    expect(v.json()).toMatchObject({ ok: true, firstBrokenId: null, legacy: { entries: 0 } });
    // The erased session is gone.
    expect((await call(app, paula, 'GET', '/api/v1/me')).statusCode).toBe(401);
  });

  it('e-mail correction needs the browser session', async () => {
    const inv = await call(app, admin, 'POST', '/api/v1/admin/users', {
      body: { email: `rolf-${Date.now()}@example.test`, displayName: 'Rolf' },
    });
    expect(inv.statusCode).toBe(201);
    const id = inv.json().user.id as string;
    const next = `rolf.new-${Date.now()}@example.test`;
    const res = await call(app, admin, 'PATCH', `/api/v1/admin/users/${id}`, {
      body: { email: next },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ email: next, erased: false });
    const k = await call(app, admin, 'POST', '/api/v1/me/api-keys', {
      body: { name: 'mail', expiresInDays: 1 },
    });
    const bearer = await app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/users/${id}`,
      headers: { authorization: `Bearer ${k.json().key}`, 'content-type': 'application/json' },
      payload: JSON.stringify({ email: `x-${next}` }),
    });
    expectProblem(bearer, 403, 'FORBIDDEN');
  });
});
