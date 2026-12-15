import { describe, expect, it } from 'vitest';
import { call, devLogin, expectProblem, makeApp, projectKey } from './helpers.ts';

describe('auth', () => {
  it('reports the offered sign-in methods', async () => {
    const { app } = await makeApp();
    const res = await app.inject({ method: 'GET', url: '/auth/config' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      methods: ['local'],
      oidc: false,
      local: true,
      devLogin: true,
      setupRequired: expect.any(Boolean),
    });
    expectProblem(await app.inject({ method: 'GET', url: '/auth/login' }), 404, 'NOT_FOUND');
    await app.close();
  });

  it('dev login creates a session cookie, /auth/me returns the user, logout ends the session', async () => {
    const { app } = await makeApp();
    expectProblem(await app.inject({ method: 'GET', url: '/auth/me' }), 401, 'UNAUTHENTICATED');

    const email = `dora-${Date.now()}@example.test`;
    const login = await app.inject({
      method: 'POST',
      url: '/auth/dev-login',
      headers: { 'x-requested-with': 'spechub' },
      payload: { email, displayName: 'Dora' },
    });
    expect(login.statusCode).toBe(200);
    const cookie = login.cookies.find((c) => c.name === 'spechub_session')!;
    expect(cookie).toBeDefined();
    expect(cookie.httpOnly).toBe(true);
    expect(cookie.sameSite).toBe('Lax');
    expect(cookie.secure).toBeFalsy(); // PUBLIC_URL is http in tests
    expect(cookie.path).toBe('/');

    const s = {
      cookie: `spechub_session=${cookie.value}`,
      token: cookie.value,
      id: '',
      email,
      displayName: 'Dora',
    };
    const me = await call(app, s, 'GET', '/auth/me');
    expect(me.statusCode).toBe(200);
    expect(me.json()).toEqual({
      id: login.json().id,
      displayName: 'Dora',
      email,
      isWorkspaceAdmin: false,
      method: 'dev',
      hasPassword: false,
    });

    // Same e-mail again = same user (issuer dev-login, subject = e-mail).
    const again = await devLogin(app, 'x').then(() =>
      app.inject({
        method: 'POST',
        url: '/auth/dev-login',
        headers: { 'x-requested-with': 'spechub' },
        payload: { email, displayName: 'Dora D.' },
      }),
    );
    expect(again.json().id).toBe(login.json().id);

    // Logout with an empty body (no Content-Type) and with the UI's `{}` both work.
    const out = await app.inject({
      method: 'POST',
      url: '/auth/logout',
      headers: { cookie: s.cookie, 'x-requested-with': 'spechub' },
    });
    expect(out.statusCode).toBe(204);
    expect(out.cookies.find((c) => c.name === 'spechub_session')?.value).toBe('');
    expectProblem(await call(app, s, 'GET', '/auth/me'), 401, 'UNAUTHENTICATED');
    expect((await call(app, s, 'POST', '/auth/logout', { body: {} })).statusCode).toBe(204);
    await app.close();
  });

  it('secure cookie when PUBLIC_URL is https', async () => {
    const { app } = await makeApp({ PUBLIC_URL: 'https://spechub.example.test' });
    const login = await app.inject({
      method: 'POST',
      url: '/auth/dev-login',
      headers: { 'x-requested-with': 'spechub' },
      payload: { email: `sec-${Date.now()}@example.test`, displayName: 'Sec' },
    });
    // REQ-1.35: __Host- prefix on https.
    expect(login.cookies.find((c) => c.name === '__Host-spechub_session')?.secure).toBe(true);
    await app.close();
  });

  it('dev login is 404 when DEV_LOGIN is off', async () => {
    const { app } = await makeApp({ DEV_LOGIN: 'false' });
    const res = await app.inject({
      method: 'POST',
      url: '/auth/dev-login',
      headers: { 'x-requested-with': 'spechub' },
      payload: { email: 'x@example.test', displayName: 'X' },
    });
    expectProblem(res, 404, 'NOT_FOUND');
    // Also without a valid body: the route does not reveal anything.
    expectProblem(
      await app.inject({
        method: 'POST',
        url: '/auth/dev-login',
        headers: { 'x-requested-with': 'spechub' },
        payload: {},
      }),
      404,
      'NOT_FOUND',
    );
    expect((await app.inject({ method: 'GET', url: '/auth/config' })).json()).toMatchObject({
      oidc: false,
      local: true,
      devLogin: false,
    });
    await app.close();
  });

  it('rejects invalid dev-login input with field details', async () => {
    const { app } = await makeApp();
    const res = await app.inject({
      method: 'POST',
      url: '/auth/dev-login',
      headers: { 'x-requested-with': 'spechub' },
      payload: { email: 'not-an-email', displayName: '' },
    });
    const p = expectProblem(res, 400, 'VALIDATION_FAILED') as unknown as {
      issues: { path: string }[];
    };
    expect(p.issues.map((i) => i.path)).toEqual(
      expect.arrayContaining(['body.email', 'body.displayName']),
    );
    await app.close();
  });

  it('state-changing requests with a session cookie require X-Requested-With: spechub', async () => {
    const { app } = await makeApp();
    const s = await devLogin(app, 'Csrf');
    const key = projectKey();
    const blocked = await call(app, s, 'POST', '/api/v1/projects', {
      body: { key, name: 'Csrf' },
      csrf: false,
    });
    const p = expectProblem(blocked, 403, 'CSRF_HEADER_MISSING');
    expect(p.hint).toMatch(/X-Requested-With/);
    expectProblem(
      await call(app, s, 'POST', '/api/v1/projects', {
        body: { key, name: 'Csrf' },
        headers: { 'x-requested-with': 'XMLHttpRequest' },
        csrf: false,
      }),
      403,
      'CSRF_HEADER_MISSING',
    );
    // Logout and login are state-changing too.
    expectProblem(
      await call(app, s, 'POST', '/auth/logout', { csrf: false }),
      403,
      'CSRF_HEADER_MISSING',
    );
    // Reads need no header; with the header the write succeeds.
    expect((await call(app, s, 'GET', '/api/v1/projects')).statusCode).toBe(200);
    expect(
      (await call(app, s, 'POST', '/api/v1/projects', { body: { key, name: 'Csrf' } })).statusCode,
    ).toBe(201);
    await app.close();
  });

  it('API calls without a session are 401 problems', async () => {
    const { app } = await makeApp();
    expectProblem(await call(app, null, 'GET', '/api/v1/projects'), 401, 'UNAUTHENTICATED');
    expectProblem(await call(app, null, 'GET', '/api/v1/users'), 401, 'UNAUTHENTICATED');
    const forged = {
      cookie: 'spechub_session=forged',
      token: 'forged',
      id: '',
      email: '',
      displayName: '',
    };
    expectProblem(await call(app, forged, 'GET', '/api/v1/projects'), 401, 'UNAUTHENTICATED');
    await app.close();
  });

  it('logs neither the session cookie nor request bodies', async () => {
    const { app, logs } = await makeApp();
    const s = await devLogin(app, 'Logger');
    const key = projectKey();
    const marker = `secret-content-${Date.now()}`;
    await call(app, s, 'POST', '/api/v1/projects', {
      body: { key, name: 'Logs', description: marker },
    });
    await call(app, s, 'GET', `/api/v1/projects/${key}`, {
      headers: { authorization: 'Bearer sh_abc_supersecret' },
    });
    await call(app, s, 'GET', '/auth/me');
    await call(app, s, 'POST', '/auth/logout');
    const text = logs.text;
    expect(logs.lines.length).toBeGreaterThan(4);
    for (const line of logs.lines) expect(() => JSON.parse(line)).not.toThrow();
    expect(text).not.toContain(s.token);
    expect(text).not.toContain('supersecret');
    expect(text).not.toContain(marker);
    expect(text).toContain('[redacted]');
    expect(text).toContain('"reqId"');
    await app.close();
  });
});
