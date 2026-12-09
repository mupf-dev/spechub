import { createHmac, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { configureIntegrations, runOutboxOnce } from '@spechub/core';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  call,
  createTestAgent,
  db,
  devLogin,
  expectProblem,
  type LogCapture,
  makeApp,
  projectKey,
  type Session,
} from './helpers.ts';

/** Signed webhooks with retry (AC-1.24.1), SSRF protection, secret hygiene, hardening. */

const KEY_ENV = {
  WEBHOOK_SECRET_KEY: 'test-webhook-key-0123456789abcdef-0123456789',
  WEBHOOK_ALLOW_PRIVATE: 'true',
};

type Received = { headers: IncomingHttpHeaders; body: string };

/** Local receiver answering with the queued status codes (then 200). */
function receiver() {
  const received: Received[] = [];
  const statuses: number[] = [];
  const server: Server = createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString('utf8')));
    req.on('end', () => {
      received.push({ headers: req.headers, body });
      res.writeHead(statuses.shift() ?? 200, { 'Content-Type': 'text/plain' });
      res.end('ok');
    });
  });
  return {
    received,
    statuses,
    server,
    url: () => `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`,
  };
}

function verify(secret: string, r: Received): boolean {
  const ts = String(r.headers['x-spechub-timestamp']);
  const expected = `sha256=${createHmac('sha256', secret).update(`${ts}.${r.body}`).digest('hex')}`;
  const got = String(r.headers['x-spechub-signature']);
  return got.length === expected.length && timingSafeEqual(Buffer.from(got), Buffer.from(expected));
}

let app: FastifyInstance;
let logs: LogCapture;
let alice: Session; // project admin, author
let bob: Session; // maintainer
let key: string;
const rx = receiver();

beforeAll(async () => {
  await new Promise<void>((r) => rx.server.listen(0, '127.0.0.1', r));
  ({ app, logs } = await makeApp(KEY_ENV));
  alice = await devLogin(app, 'Alice');
  bob = await devLogin(app, 'Bob');
});
afterAll(async () => {
  await app.close();
  await new Promise((r) => rx.server.close(r));
});

const P = () => `/api/v1/projects/${key}`;
const W = () => `${P()}/webhooks`;
const outbox = () => runOutboxOnce(db, { retryBaseMs: 1 });

async function projectWithDraft() {
  key = projectKey();
  expect(
    (await call(app, alice, 'POST', '/api/v1/projects', { body: { key, name: 'Hooks' } }))
      .statusCode,
  ).toBe(201);
  await call(app, alice, 'PUT', `${P()}/members/${bob.id}`, { body: { role: 'maintainer' } });
  const spec = await call(app, alice, 'POST', `${P()}/specs`, {
    body: {
      title: 'Checkout',
      content: {
        context: 'CONFIDENTIAL-SPEC-TEXT',
        requirements: [{ priority: 'must', text: 'Pay by card' }],
      },
    },
  });
  expect(spec.statusCode).toBe(201);
}

describe('AC-1.24.1: signed webhook on approval, retried on failure', () => {
  it('delivers a signed POST; a 500 is retried with the same delivery id until it succeeds', async () => {
    await projectWithDraft();
    const created = await call(app, alice, 'POST', W(), {
      body: { url: rx.url(), events: ['spec.revision.approved'], description: 'CI' },
    });
    expect(created.statusCode).toBe(201);
    expect(created.headers['cache-control']).toBe('no-store');
    const hook = created.json();
    expect(hook).toMatchObject({
      url: rx.url(),
      events: ['spec.revision.approved'],
      active: true,
      version: 1,
      secret: expect.stringMatching(/^whsec_[A-Za-z0-9_-]{43}$/),
    });
    const secret = hook.secret as string;
    // The secret is shown once: never in reads.
    const read = await call(app, alice, 'GET', `${W()}/${hook.id}`);
    expect(read.json()).not.toHaveProperty('secret');
    expect(read.body).not.toContain(secret);
    expect(read.headers.etag).toBe('"1"');

    // Submitting is not subscribed; approving is.
    expect(
      (await call(app, alice, 'POST', `${P()}/specs/SPEC-1/revisions/1/submit`, { ifMatch: 1 }))
        .statusCode,
    ).toBe(200);
    rx.statuses.push(500);
    expect(
      (await call(app, bob, 'POST', `${P()}/specs/SPEC-1/revisions/1/approve`, { ifMatch: 2 }))
        .statusCode,
    ).toBe(200);

    await outbox();
    expect(rx.received).toHaveLength(1);
    let deliveries = (await call(app, alice, 'GET', `${W()}/${hook.id}/deliveries`)).json().items;
    expect(deliveries).toEqual([
      expect.objectContaining({
        eventType: 'spec.revision.approved',
        status: 'pending',
        attempt: 1,
        responseCode: 500,
        lastError: 'HTTP 500',
        nextAttemptAt: expect.any(String),
      }),
    ]);

    await new Promise((r) => setTimeout(r, 20));
    await outbox();
    expect(rx.received).toHaveLength(2);
    deliveries = (await call(app, alice, 'GET', `${W()}/${hook.id}/deliveries`)).json().items;
    expect(deliveries[0]).toMatchObject({
      status: 'succeeded',
      attempt: 2,
      responseCode: 200,
      lastError: null,
      deliveredAt: expect.any(String),
      nextAttemptAt: null,
    });

    const [first, second] = rx.received as [Received, Received];
    for (const r of [first, second]) {
      expect(r.headers['content-type']).toBe('application/json');
      expect(r.headers['x-spechub-event']).toBe('spec.revision.approved');
      expect(r.headers['x-spechub-delivery']).toBe(deliveries[0].id);
      expect(Number(r.headers['x-spechub-timestamp'])).toBeGreaterThan(Date.now() / 1000 - 60);
      expect(verify(secret, r)).toBe(true);
      expect(verify('whsec_wrong', r)).toBe(false);
    }
    expect(first.body).toBe(second.body);
    const body = JSON.parse(second.body);
    expect(body).toEqual({
      id: deliveries[0].eventId,
      type: 'spec.revision.approved',
      createdAt: expect.any(String),
      project: { id: expect.any(String), key },
      actor: { kind: 'human', label: 'Bob', id: bob.id },
      data: {
        spec: 'SPEC-1',
        revision: 1,
        status: 'approved',
        approvedAt: expect.any(String),
        approvedBy: ['Bob'],
        supersededRevision: null,
      },
    });
    expect(second.body).not.toContain('CONFIDENTIAL-SPEC-TEXT');

    // Nothing more to send.
    await outbox();
    expect(rx.received).toHaveLength(2);

    // Redeliver: same delivery id, sent immediately.
    const again = await call(
      app,
      alice,
      'POST',
      `${W()}/${hook.id}/deliveries/${deliveries[0].id}/redeliver`,
    );
    expect(again.statusCode).toBe(200);
    expect(again.json()).toMatchObject({ id: deliveries[0].id, status: 'succeeded', attempt: 3 });
    expect(rx.received).toHaveLength(3);
    expect(rx.received[2]!.headers['x-spechub-delivery']).toBe(deliveries[0].id);
    expect(verify(secret, rx.received[2]!)).toBe(true);
  });

  it('gives up after the retry window, test ping, rotation, disable and delete', async () => {
    await projectWithDraft();
    const hook = (
      await call(app, alice, 'POST', W(), {
        body: { url: rx.url(), events: ['spec.revision.submitted', 'decision.accepted'] },
      })
    ).json();
    // Ping: delivered now, recorded in the log, no retries.
    rx.received.length = 0;
    const ping = await call(app, alice, 'POST', `${W()}/${hook.id}/ping`);
    expect(ping.statusCode).toBe(200);
    expect(ping.json()).toMatchObject({ eventType: 'webhook.ping', status: 'succeeded' });
    expect(rx.received[0]!.headers['x-spechub-event']).toBe('webhook.ping');
    expect(verify(hook.secret, rx.received[0]!)).toBe(true);
    rx.statuses.push(503);
    const failedPing = (await call(app, alice, 'POST', `${W()}/${hook.id}/ping`)).json();
    expect(failedPing).toMatchObject({ status: 'failed', responseCode: 503, attempt: 1 });

    // Rotation: new secret once, old one no longer used.
    const rotated = await call(app, alice, 'POST', `${W()}/${hook.id}/rotate-secret`);
    expect(rotated.statusCode).toBe(200);
    const newSecret = rotated.json().secret as string;
    expect(newSecret).not.toBe(hook.secret);
    await call(app, alice, 'POST', `${W()}/${hook.id}/ping`);
    const last = rx.received.at(-1)!;
    expect(verify(newSecret, last)).toBe(true);
    expect(verify(hook.secret, last)).toBe(false);

    // A delivery whose retry window has passed fails for good.
    await call(app, alice, 'POST', `${P()}/specs/SPEC-1/revisions/1/submit`, { ifMatch: 1 });
    await db
      .updateTable('webhooks')
      .set({ url: 'http://127.0.0.1:1/closed' })
      .where('id', '=', hook.id)
      .execute();
    await runOutboxOnce(db, { retryBaseMs: 1 });
    const del = (await call(app, alice, 'GET', `${W()}/${hook.id}/deliveries`)).json().items;
    const submitted = del.find(
      (d: { eventType: string }) => d.eventType === 'spec.revision.submitted',
    );
    expect(submitted).toMatchObject({ status: 'pending', attempt: 1, responseCode: null });
    expect(submitted.lastError).toMatch(/ECONNREFUSED/);
    await db
      .updateTable('webhook_deliveries')
      .set({ retry_until: new Date(Date.now() - 1000), next_attempt_at: new Date() })
      .where('id', '=', submitted.id)
      .execute();
    await runOutboxOnce(db, { retryBaseMs: 1 });
    const gaveUp = (await call(app, alice, 'GET', `${W()}/${hook.id}/deliveries`)).json().items;
    expect(gaveUp.find((d: { id: string }) => d.id === submitted.id)).toMatchObject({
      status: 'failed',
      attempt: 2,
    });

    // Update needs If-Match; disabled webhooks get no new deliveries.
    const v = (await call(app, alice, 'GET', `${W()}/${hook.id}`)).json().version;
    expectProblem(
      await call(app, alice, 'PATCH', `${W()}/${hook.id}`, { body: { active: false } }),
      428,
      'PRECONDITION_REQUIRED',
    );
    const off = await call(app, alice, 'PATCH', `${W()}/${hook.id}`, {
      body: { active: false, url: rx.url() },
      ifMatch: v,
    });
    expect(off.statusCode).toBe(200);
    expect(off.json()).toMatchObject({ active: false, version: v + 1 });
    const before = rx.received.length;
    await call(app, alice, 'POST', `${P()}/specs/SPEC-1/revisions/1/withdraw`, { ifMatch: 2 });
    await call(app, alice, 'POST', `${P()}/specs/SPEC-1/revisions/1/submit`, { ifMatch: 3 });
    await runOutboxOnce(db, { retryBaseMs: 1 });
    expect(rx.received.length).toBe(before);

    expectProblem(
      await call(app, alice, 'DELETE', `${W()}/${hook.id}`, { ifMatch: v }),
      412,
      'VERSION_MISMATCH',
    );
    expect(
      (await call(app, alice, 'DELETE', `${W()}/${hook.id}`, { ifMatch: v + 1 })).statusCode,
    ).toBe(204);
    expectProblem(await call(app, alice, 'GET', `${W()}/${hook.id}`), 404, 'NOT_FOUND');

    // Audit: config changes recorded, without secrets.
    const audit = await db
      .selectFrom('audit_log')
      .select(['action', 'before', 'after'])
      .where('object_type', '=', 'webhook')
      .where('object_id', '=', `${key}/${hook.id}`)
      .orderBy('id')
      .execute();
    expect(audit.map((a) => a.action)).toEqual([
      'webhook.created',
      'webhook.secret_rotated',
      'webhook.updated',
      'webhook.deleted',
    ]);
    const text = JSON.stringify(audit);
    expect(text).not.toContain(hook.secret);
    expect(text).not.toContain(newSecret);
    expect(text).not.toMatch(/secret_encrypted|v1\.[A-Za-z0-9_-]{16}\./);
  });

  it('only project admins manage webhooks; agents and maintainers are refused', async () => {
    await projectWithDraft();
    expectProblem(await call(app, bob, 'GET', W()), 403, 'FORBIDDEN');
    expectProblem(
      await call(app, bob, 'POST', W(), { body: { url: rx.url(), events: ['decision.accepted'] } }),
      403,
      'FORBIDDEN',
    );
    const agent = await createTestAgent(app, alice, key, 'propose');
    const res = await app.inject({
      method: 'POST',
      url: W(),
      headers: { ...agent.headers, 'content-type': 'application/json' },
      payload: JSON.stringify({ url: rx.url(), events: ['decision.accepted'] }),
    });
    expect(res.statusCode).toBe(403);
    expectProblem(
      await call(app, alice, 'POST', W(), { body: { url: rx.url(), events: [] } }),
      400,
      'VALIDATION_FAILED',
    );
    expectProblem(
      await call(app, alice, 'POST', W(), { body: { url: rx.url(), events: ['spec.deleted'] } }),
      400,
      'VALIDATION_FAILED',
    );
  });
});

describe('SSRF protection and configuration', () => {
  it('refuses private targets unless WEBHOOK_ALLOW_PRIVATE, also at delivery time', async () => {
    await projectWithDraft();
    const strict = await makeApp({ WEBHOOK_SECRET_KEY: KEY_ENV.WEBHOOK_SECRET_KEY });
    try {
      for (const url of [
        rx.url(),
        'http://localhost:8080/x',
        'http://169.254.169.254/latest/meta-data/',
        'http://[::1]/x',
        'http://10.0.0.5/x',
        'file:///etc/passwd',
        'gopher://example.com/',
      ]) {
        const p = expectProblem(
          await call(strict.app, alice, 'POST', W(), {
            body: { url, events: ['decision.accepted'] },
          }),
          400,
          'VALIDATION_FAILED',
        );
        expect(p.hint, url).toBeTruthy();
      }
      // A webhook stored while private targets were allowed is still not delivered.
      configureIntegrations({ secretKey: KEY_ENV.WEBHOOK_SECRET_KEY, allowPrivate: true });
      const created = (
        await call(app, alice, 'POST', W(), {
          body: { url: rx.url(), events: ['spec.revision.submitted'] },
        })
      ).json();
      configureIntegrations({ secretKey: KEY_ENV.WEBHOOK_SECRET_KEY, allowPrivate: false });
      const n = rx.received.length;
      const ping = (await call(strict.app, alice, 'POST', `${W()}/${created.id}/ping`)).json();
      expect(ping).toMatchObject({ status: 'failed', responseCode: null });
      expect(ping.lastError).toMatch(/^blocked/);
      expect(rx.received.length).toBe(n);
    } finally {
      await strict.app.close();
      configureIntegrations({ secretKey: KEY_ENV.WEBHOOK_SECRET_KEY, allowPrivate: true });
    }
  });

  it('without WEBHOOK_SECRET_KEY webhooks cannot be created (503 with hint)', async () => {
    await projectWithDraft();
    const bare = await makeApp({ WEBHOOK_ALLOW_PRIVATE: 'true' });
    try {
      const p = expectProblem(
        await call(bare.app, alice, 'POST', W(), {
          body: { url: rx.url(), events: ['decision.accepted'] },
        }),
        503,
        'NOT_CONFIGURED',
      );
      expect(p.hint).toMatch(/WEBHOOK_SECRET_KEY/);
    } finally {
      await bare.app.close();
      configureIntegrations({ secretKey: KEY_ENV.WEBHOOK_SECRET_KEY, allowPrivate: true });
    }
  });
});

describe('log redaction (AC-1.25.2)', () => {
  it('no log line contains tokens, cookies, signatures or webhook secrets', async () => {
    await projectWithDraft();
    const agent = await createTestAgent(app, alice, key, 'propose');
    const hook = (
      await call(app, alice, 'POST', W(), {
        body: { url: rx.url(), events: ['spec.revision.submitted'] },
      })
    ).json();
    const rotated = (await call(app, alice, 'POST', `${W()}/${hook.id}/rotate-secret`)).json();
    await call(app, alice, 'POST', `${P()}/specs/SPEC-1/revisions/1/submit`, { ifMatch: 1 });
    const workerLog: string[] = [];
    rx.statuses.push(500);
    await runOutboxOnce(db, {
      retryBaseMs: 1,
      log: (level, msg, extra) => workerLog.push(JSON.stringify({ level, msg, ...extra })),
    });
    await app.inject({
      method: 'GET',
      url: '/api/v1/me',
      headers: { ...agent.headers, 'x-spechub-signature': 'sha256=deadbeef' },
    });
    const all = logs.text + workerLog.join('\n');
    expect(workerLog.join('\n')).toContain('webhook delivery');
    for (const secret of [
      agent.token,
      alice.token,
      bob.token,
      hook.secret,
      rotated.secret,
      'sha256=deadbeef',
    ]) {
      expect(all).not.toContain(secret);
    }
    const signature = String(rx.received.at(-1)!.headers['x-spechub-signature']);
    expect(all).not.toContain(signature.slice('sha256='.length));
    expect(all).not.toContain('CONFIDENTIAL-SPEC-TEXT');
  });
});

describe('hardening', () => {
  it('sets security headers; the CSP allows the SPA (own scripts and styles) and no framing', async () => {
    const res = await app.inject({ method: 'GET', url: '/health' });
    const csp = String(res.headers['content-security-policy']);
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).not.toMatch(/script-src[^;]*unsafe/);
    expect(csp).toContain("style-src 'self' 'unsafe-inline'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).not.toContain('upgrade-insecure-requests');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(res.headers['referrer-policy']).toBe('same-origin');
    expect(res.headers['strict-transport-security']).toBeUndefined();
    // API problem documents carry them too.
    const p = await app.inject({ method: 'GET', url: '/api/v1/nope' });
    expect(p.headers['x-content-type-options']).toBe('nosniff');

    const tls = await makeApp({ PUBLIC_URL: 'https://spechub.example.test' });
    try {
      const r = await tls.app.inject({ method: 'GET', url: '/health' });
      expect(r.headers['strict-transport-security']).toMatch(/max-age=31536000/);
      expect(String(r.headers['content-security-policy'])).toContain('upgrade-insecure-requests');
    } finally {
      await tls.app.close();
    }
  });

  it('rate limits sign-in per IP and token writes per token with 429 problem documents', async () => {
    const limited = await makeApp({ RATE_LIMIT_AUTH_MAX: '3', RATE_LIMIT_WRITE_MAX: '2' });
    try {
      const login = () =>
        limited.app.inject({
          method: 'POST',
          url: '/auth/dev-login',
          headers: { 'x-requested-with': 'spechub', 'content-type': 'application/json' },
          payload: JSON.stringify({ email: 'rl@example.test', displayName: 'RL' }),
        });
      for (let i = 0; i < 3; i++) expect((await login()).statusCode).toBe(200);
      const res = await login();
      const p = expectProblem(res, 429, 'RATE_LIMITED');
      expect(p.hint).toBeTruthy();
      expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
      // Session config/me are not limited.
      expect((await limited.app.inject({ method: 'GET', url: '/auth/config' })).statusCode).toBe(
        200,
      );

      // Token writes: per token, reads stay unlimited.
      await projectWithDraft();
      const agent = await createTestAgent(app, alice, key, 'propose');
      const write = () =>
        limited.app.inject({
          method: 'POST',
          url: `${P()}/questions`,
          headers: { ...agent.headers, 'content-type': 'application/json' },
          payload: JSON.stringify({ spec: 'SPEC-1', text: 'Why?' }),
        });
      expect((await write()).statusCode).toBe(201);
      expect((await write()).statusCode).toBe(201);
      expectProblem(await write(), 429, 'RATE_LIMITED');
      for (let i = 0; i < 5; i++) {
        const r = await limited.app.inject({ method: 'GET', url: P(), headers: agent.headers });
        expect(r.statusCode).toBe(200);
      }
      // Another token has its own budget.
      const other = await createTestAgent(app, alice, key, 'propose', 'other');
      const r = await limited.app.inject({
        method: 'POST',
        url: `${P()}/questions`,
        headers: { ...other.headers, 'content-type': 'application/json' },
        payload: JSON.stringify({ spec: 'SPEC-1', text: 'And?' }),
      });
      expect(r.statusCode).toBe(201);
    } finally {
      await limited.app.close();
    }
  });

  it('rejects oversized bodies with 413', async () => {
    await projectWithDraft();
    const res = await call(app, alice, 'POST', W(), {
      body: { url: rx.url(), events: ['decision.accepted'], description: 'x'.repeat(20_000) },
    });
    expectProblem(res, 413, 'PAYLOAD_TOO_LARGE');
  });
});
