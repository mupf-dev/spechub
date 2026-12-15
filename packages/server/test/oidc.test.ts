import { createHash, createSign, generateKeyPairSync, randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectProblem, makeApp } from './helpers.ts';

/** Minimal OIDC provider: discovery, JWKS and a token endpoint that checks PKCE. */
class FakeIdp {
  server!: Server;
  issuer = '';
  readonly clientId = 'spechub-test';
  private readonly keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  private readonly codes = new Map<
    string,
    {
      challenge: string;
      nonce: string;
      sub: string;
      email: string;
      name: string;
      amr?: string[];
      acr?: string;
    }
  >();
  tokenRequests = 0;

  async start() {
    this.server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', this.issuer);
      const send = (status: number, body: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      if (url.pathname === '/.well-known/openid-configuration') {
        return send(200, {
          issuer: this.issuer,
          authorization_endpoint: `${this.issuer}/authorize`,
          token_endpoint: `${this.issuer}/token`,
          jwks_uri: `${this.issuer}/jwks`,
          response_types_supported: ['code'],
          subject_types_supported: ['public'],
          id_token_signing_alg_values_supported: ['RS256'],
          code_challenge_methods_supported: ['S256'],
        });
      }
      if (url.pathname === '/jwks') {
        return send(200, {
          keys: [
            {
              ...this.keys.publicKey.export({ format: 'jwk' }),
              kid: 'k1',
              alg: 'RS256',
              use: 'sig',
            },
          ],
        });
      }
      if (url.pathname === '/token' && req.method === 'POST') {
        let raw = '';
        req.on('data', (c) => (raw += c));
        req.on('end', () => {
          this.tokenRequests++;
          const form = new URLSearchParams(raw);
          const entry = this.codes.get(form.get('code') ?? '');
          const verifier = form.get('code_verifier') ?? '';
          const challenge = createHash('sha256').update(verifier).digest('base64url');
          if (!entry || entry.challenge !== challenge) return send(400, { error: 'invalid_grant' });
          this.codes.delete(form.get('code')!);
          const now = Math.floor(Date.now() / 1000);
          const idToken = this.sign({
            iss: this.issuer,
            sub: entry.sub,
            aud: this.clientId,
            iat: now,
            exp: now + 300,
            nonce: entry.nonce,
            email: entry.email,
            name: entry.name,
            ...(entry.amr && { amr: entry.amr }),
            ...(entry.acr && { acr: entry.acr }),
          });
          send(200, {
            access_token: 'at',
            token_type: 'Bearer',
            expires_in: 300,
            id_token: idToken,
          });
        });
        return;
      }
      send(404, { error: 'not_found' });
    });
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r));
    this.issuer = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  /** What the IdP does after the user authenticated: remember the request, hand out a code. */
  authorize(
    authUrl: URL,
    user: { sub: string; email: string; name: string; amr?: string[]; acr?: string },
  ): string {
    const code = randomBytes(12).toString('hex');
    this.codes.set(code, {
      challenge: authUrl.searchParams.get('code_challenge')!,
      nonce: authUrl.searchParams.get('nonce')!,
      ...user,
    });
    return code;
  }

  private sign(claims: Record<string, unknown>): string {
    const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const input = `${b64({ alg: 'RS256', typ: 'JWT', kid: 'k1' })}.${b64(claims)}`;
    const sig = createSign('RSA-SHA256')
      .update(input)
      .sign(this.keys.privateKey)
      .toString('base64url');
    return `${input}.${sig}`;
  }
}

describe('OIDC sign-in (authorization code + PKCE)', () => {
  const idp = new FakeIdp();
  let app: FastifyInstance;

  beforeAll(async () => {
    await idp.start();
    ({ app } = await makeApp({
      DEV_LOGIN: 'false',
      PUBLIC_URL: 'http://spechub.test',
      OIDC_ISSUER: idp.issuer,
      OIDC_CLIENT_ID: idp.clientId,
      OIDC_CLIENT_SECRET: 'secret',
    }));
  });
  afterAll(async () => {
    await app.close();
    idp.server.close();
  });

  async function startLogin() {
    const res = await app.inject({ method: 'GET', url: '/auth/login' });
    expect(res.statusCode).toBe(302);
    const location = new URL(res.headers.location as string);
    const pending = res.cookies.find((c) => c.name === 'spechub_oidc')!;
    expect(pending.httpOnly).toBe(true);
    expect(pending.path).toBe('/auth/callback');
    // Send the cookie back exactly as set (still URL-encoded), like a browser does.
    const raw = ([] as string[])
      .concat(res.headers['set-cookie'] ?? [])
      .find((h) => h.startsWith('spechub_oidc='))!;
    return { location, cookie: raw.split(';')[0]! };
  }

  it('redirects to the IdP with PKCE, state and nonce, and signs in on callback', async () => {
    expect((await app.inject({ method: 'GET', url: '/auth/config' })).json()).toEqual({
      methods: ['oidc'],
      oidc: true,
      local: false,
      devLogin: false,
      setupRequired: false,
    });
    // Local sign-in is off unless AUTH_METHODS contains local (ADR-25).
    expectProblem(
      await app.inject({
        method: 'POST',
        url: '/auth/local/login',
        headers: { 'x-requested-with': 'spechub', 'content-type': 'application/json' },
        payload: JSON.stringify({ email: 'a@example.test', password: 'x'.repeat(12) }),
      }),
      404,
      'NOT_FOUND',
    );
    const { location, cookie } = await startLogin();
    expect(location.origin + location.pathname).toBe(`${idp.issuer}/authorize`);
    expect(location.searchParams.get('client_id')).toBe(idp.clientId);
    expect(location.searchParams.get('redirect_uri')).toBe('http://spechub.test/auth/callback');
    expect(location.searchParams.get('code_challenge_method')).toBe('S256');
    expect(location.searchParams.get('state')).toBeTruthy();
    expect(location.searchParams.get('nonce')).toBeTruthy();

    const sub = `oidc-${randomBytes(4).toString('hex')}`;
    const email = `${sub}@example.test`;
    const code = idp.authorize(location, { sub, email, name: 'Olga OIDC' });
    const cb = await app.inject({
      method: 'GET',
      url: `/auth/callback?code=${code}&state=${location.searchParams.get('state')}`,
      headers: { cookie },
    });
    expect(cb.statusCode).toBe(302);
    expect(cb.headers.location).toBe('/');
    const session = cb.cookies.find((c) => c.name === 'spechub_session')!;
    expect(session.httpOnly).toBe(true);
    expect(session.sameSite).toBe('Lax');

    const me = await app.inject({
      method: 'GET',
      url: '/auth/me',
      headers: { cookie: `spechub_session=${session.value}` },
    });
    expect(me.json()).toMatchObject({ displayName: 'Olga OIDC', email });
  });

  it('rejects a callback with a wrong state or without the pending-login cookie', async () => {
    const { location, cookie } = await startLogin();
    const code = idp.authorize(location, { sub: 'x', email: 'x@example.test', name: 'X' });
    expectProblem(
      await app.inject({
        method: 'GET',
        url: `/auth/callback?code=${code}&state=forged`,
        headers: { cookie },
      }),
      401,
      'UNAUTHENTICATED',
    );
    expectProblem(
      await app.inject({
        method: 'GET',
        url: `/auth/callback?code=${code}&state=${location.searchParams.get('state')}`,
      }),
      401,
      'UNAUTHENTICATED',
    );
    // A tampered pending-login cookie is rejected (signed cookie).
    expectProblem(
      await app.inject({
        method: 'GET',
        url: `/auth/callback?code=${code}&state=${location.searchParams.get('state')}`,
        headers: { cookie: cookie.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A')) },
      }),
      401,
      'UNAUTHENTICATED',
    );
  });
});

describe('OIDC authentication strength and re-authentication (REQ-1.33)', () => {
  const idp = new FakeIdp();
  let app: FastifyInstance;

  beforeAll(async () => {
    await idp.start();
    ({ app } = await makeApp({
      DEV_LOGIN: 'false',
      PUBLIC_URL: 'http://spechub.test',
      OIDC_ISSUER: idp.issuer,
      OIDC_CLIENT_ID: idp.clientId,
      OIDC_CLIENT_SECRET: 'secret',
      OIDC_REQUIRED_AMR: 'mfa, hwk',
      OIDC_REQUIRED_ACR: 'urn:example:loa:2',
    }));
  });
  afterAll(async () => {
    await app.close();
    idp.server.close();
  });

  async function signIn(url: string, claims: { amr?: string[]; acr?: string }) {
    const res = await app.inject({ method: 'GET', url });
    const location = new URL(res.headers.location as string);
    const cookie = ([] as string[])
      .concat(res.headers['set-cookie'] ?? [])
      .find((h) => h.startsWith('spechub_oidc='))!
      .split(';')[0]!;
    const sub = `strong-${randomBytes(4).toString('hex')}`;
    const code = idp.authorize(location, {
      sub,
      email: `${sub}@example.test`,
      name: 'Strong',
      ...claims,
    });
    const cb = await app.inject({
      method: 'GET',
      url: `/auth/callback?code=${code}&state=${location.searchParams.get('state')}`,
      headers: { cookie },
    });
    return { location, cb };
  }

  it('requests the acr values and rejects ID tokens without the required amr/acr', async () => {
    const weak = await signIn('/auth/login', { amr: ['pwd'], acr: 'urn:example:loa:2' });
    expect(weak.location.searchParams.get('acr_values')).toBe('urn:example:loa:2');
    expect(weak.location.searchParams.get('prompt')).toBeNull();
    expectProblem(weak.cb, 401, 'UNAUTHENTICATED');
    expect(weak.cb.cookies.find((c) => c.name === 'spechub_session')).toBeUndefined();
    const noAcr = await signIn('/auth/login', { amr: ['pwd', 'mfa'] });
    expectProblem(noAcr.cb, 401, 'UNAUTHENTICATED');
    const ok = await signIn('/auth/login', { amr: ['pwd', 'mfa'], acr: 'urn:example:loa:2' });
    expect(ok.cb.statusCode).toBe(302);
    expect(ok.cb.headers.location).toBe('/');
  });

  it('re-authentication forces a new sign-in at the provider and returns to the page', async () => {
    const { location, cb } = await signIn('/auth/login?reauth=1&returnTo=/account', {
      amr: ['hwk'],
      acr: 'urn:example:loa:2',
    });
    expect(location.searchParams.get('prompt')).toBe('login');
    expect(cb.statusCode).toBe(302);
    expect(cb.headers.location).toBe('/account');
    // Only relative paths of this app are accepted as return target.
    expectProblem(
      await app.inject({ method: 'GET', url: '/auth/login?returnTo=//evil.test/x' }),
      400,
      'VALIDATION_FAILED',
    );
  });
});
