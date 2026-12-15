import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isExpensiveRoute } from '../src/rate-limits.ts';
import {
  call,
  createTestAgent,
  devLogin,
  expectProblem,
  makeApp,
  projectKey,
  type Session,
} from './helpers.ts';

/** Secure deployment defaults (REQ-1.35) and per-actor rate limits (REQ-1.36). */

const login = (app: FastifyInstance, xff: string) =>
  app.inject({
    method: 'POST',
    url: '/auth/dev-login',
    remoteAddress: '10.9.9.9',
    headers: { 'x-requested-with': 'spechub', 'x-forwarded-for': xff },
    payload: { email: `tp-${xff}@example.test`, displayName: 'TP' },
  });

describe('AC-1.35.1: X-Forwarded-For is ignored unless TRUST_PROXY is set', () => {
  it('without TRUST_PROXY, rate limits and logs use the socket address', async () => {
    const { app, logs } = await makeApp({ RATE_LIMIT_AUTH_MAX: '2' });
    try {
      // Different forged client addresses share the budget of the socket address.
      expect((await login(app, '1.2.3.4')).statusCode).toBe(200);
      expect((await login(app, '1.2.3.5')).statusCode).toBe(200);
      const third = await login(app, '1.2.3.6');
      expectProblem(third, 429, 'RATE_LIMITED');
      expect(Number(third.headers['retry-after'])).toBeGreaterThan(0);
      expect(logs.text).toContain('"remoteAddress":"10.9.9.9"');
      expect(logs.text).not.toContain('"remoteAddress":"1.2.3.4"');
    } finally {
      await app.close();
    }
  });

  it('with TRUST_PROXY naming the proxy, the forwarded client address counts', async () => {
    const { app, logs } = await makeApp({
      RATE_LIMIT_AUTH_MAX: '2',
      TRUST_PROXY: '10.9.9.0/24',
    });
    try {
      for (const ip of ['1.2.3.4', '1.2.3.5', '1.2.3.6']) {
        expect((await login(app, ip)).statusCode).toBe(200);
      }
      expect(logs.text).toContain('"remoteAddress":"1.2.3.4"');
    } finally {
      await app.close();
    }
  });

  it('a proxy outside the trusted list is not believed', async () => {
    const { app, logs } = await makeApp({ TRUST_PROXY: '192.0.2.1' });
    try {
      expect((await login(app, '1.2.3.4')).statusCode).toBe(200);
      expect(logs.text).toContain('"remoteAddress":"10.9.9.9"');
    } finally {
      await app.close();
    }
  });
});

describe('REQ-1.35: no-store and __Host- session cookie', () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    ({ app } = await makeApp({ PUBLIC_URL: 'https://spechub.example.test' }));
  });
  afterAll(async () => {
    await app.close();
  });

  it('every /api and /auth response carries Cache-Control: no-store, errors included', async () => {
    for (const url of [
      '/auth/config',
      '/auth/me',
      '/api/v1/me',
      '/api/v1/nope',
      '/api/v1/projects',
    ]) {
      const r = await app.inject({ method: 'GET', url });
      expect(r.headers['cache-control'], url).toBe('no-store');
    }
    expect((await app.inject({ method: 'GET', url: '/health' })).headers['cache-control']).not.toBe(
      'no-store',
    );
  });

  it('sets __Host-spechub_session on https and still accepts the old cookie name', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/auth/dev-login',
      headers: { 'x-requested-with': 'spechub', cookie: 'spechub_session=stale' },
      payload: { email: `host-${Date.now()}@example.test`, displayName: 'Host' },
    });
    expect(res.statusCode).toBe(200);
    const c = res.cookies.find((x) => x.name === '__Host-spechub_session')!;
    expect(c).toBeTruthy();
    expect(c.secure).toBe(true);
    expect(c.path).toBe('/');
    expect(c.domain).toBeUndefined();
    expect(c.httpOnly).toBe(true);
    // The old cookie is cleared during the transition.
    expect(res.cookies.find((x) => x.name === 'spechub_session')?.value).toBe('');

    const me = (cookie: string) =>
      app.inject({ method: 'GET', url: '/auth/me', headers: { cookie } });
    expect((await me(`__Host-spechub_session=${c.value}`)).statusCode).toBe(200);
    // Transition: sessions issued under the old name keep working.
    expect((await me(`spechub_session=${c.value}`)).statusCode).toBe(200);

    const out = await app.inject({
      method: 'POST',
      url: '/auth/logout',
      headers: { 'x-requested-with': 'spechub', cookie: `__Host-spechub_session=${c.value}` },
    });
    expect(out.statusCode).toBe(204);
    expect(out.cookies.find((x) => x.name === '__Host-spechub_session')?.value).toBe('');
    expect((await me(`__Host-spechub_session=${c.value}`)).statusCode).toBe(401);
  });

  it('keeps the plain cookie name over http (no Secure flag possible)', async () => {
    const { app: plain } = await makeApp();
    try {
      const s = await devLogin(plain, 'Plain');
      expect(s.cookie.startsWith('spechub_session=')).toBe(true);
    } finally {
      await plain.close();
    }
  });
});

describe('AC-1.36.1: per-actor rate limits with a lower budget for expensive operations', () => {
  let app: FastifyInstance;
  let alice: Session;
  let bob: Session;
  let key: string;
  beforeAll(async () => {
    ({ app } = await makeApp({
      RATE_LIMIT_EXPENSIVE_MAX: '3',
      RATE_LIMIT_READ_MAX: '20',
      RATE_LIMIT_WRITE_MAX: '20',
    }));
    alice = await devLogin(app, 'Alice');
    bob = await devLogin(app, 'Bob');
    key = projectKey();
    const p = await call(app, alice, 'POST', '/api/v1/projects', { body: { key, name: 'RL' } });
    expect(p.statusCode).toBe(201);
  });
  afterAll(async () => {
    await app.close();
  });

  it('the N+1st audit export of a session within the window gets 429 with Retry-After', async () => {
    const exp = (s: Session) => call(app, s, 'GET', `/api/v1/projects/${key}/audit/export`);
    for (let i = 0; i < 3; i++) expect((await exp(alice)).statusCode).toBe(200);
    const res = await exp(alice);
    const p = expectProblem(res, 429, 'RATE_LIMITED');
    expect(p.hint).toBeTruthy();
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    expect(res.headers['cache-control']).toBe('no-store');
    // Ordinary reads have their own budget; another actor has its own counters.
    expect((await call(app, alice, 'GET', `/api/v1/projects/${key}`)).statusCode).toBe(200);
    expect((await call(app, bob, 'GET', '/api/v1/search?q=x')).statusCode).not.toBe(429);
  });

  it('reads per session are limited; an agent token has its own budget', async () => {
    const carol = await devLogin(app, 'Carol');
    for (let i = 0; i < 20; i++) {
      expect((await call(app, carol, 'GET', '/api/v1/me')).statusCode).toBe(200);
    }
    expectProblem(await call(app, carol, 'GET', '/api/v1/me'), 429, 'RATE_LIMITED');
    const agent = await createTestAgent(app, alice, key, 'read');
    const r = await app.inject({ method: 'GET', url: '/api/v1/me', headers: agent.headers });
    expect(r.statusCode).toBe(200);
  });

  it('anonymous calls are limited per client IP', async () => {
    const anon = () =>
      app.inject({ method: 'GET', url: '/api/v1/me', remoteAddress: '198.51.100.7' });
    for (let i = 0; i < 20; i++) expect((await anon()).statusCode).toBe(401);
    expectProblem(await anon(), 429, 'RATE_LIMITED');
  });

  it('classifies the expensive routes', () => {
    for (const route of [
      '/api/v1/projects/:key/audit/export',
      '/api/v1/projects/:key/specs/:spec/export',
      '/api/v1/projects/:key/compliance/soa',
      '/api/v1/search',
      '/api/v1/projects/:key/tasks/:task/context',
      '/api/v1/projects/:key/specs/:spec/context',
      '/api/v1/projects/:key/compliance/proposals/accept',
      '/api/v1/chat-decisions/batch-confirm',
      '/api/v1/catalogs/import',
      '/api/v1/catalogs/:catalog/update-source/check',
      '/api/v1/audit/verify',
    ]) {
      expect(isExpensiveRoute(route), route).toBe(true);
    }
    expect(isExpensiveRoute('/api/v1/projects/:key/specs/:spec')).toBe(false);
    expect(isExpensiveRoute(undefined)).toBe(false);
  });
});
