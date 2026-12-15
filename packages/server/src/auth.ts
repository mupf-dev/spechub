import {
  accountTokenSchema,
  beginSecondFactor,
  completeSetup,
  createSession,
  deleteSession,
  DomainError,
  inspectAccountToken,
  isApiKey,
  loginFailureOf,
  resolveUserApiKey,
  localLoginSchema,
  loginLocal,
  oidcAuthStrengthIssue,
  setPasswordSchema,
  setPasswordWithToken,
  setupAdminSchema,
  setupRequired,
  userMethod,
  resolveAgentToken,
  resolveSession,
  upsertOidcUser,
  type Actor,
  type Config,
  type Db,
  type UserRow,
} from '@spechub/core';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import * as oidc from 'openid-client';
import { z } from 'zod';
import { problem, sendProblem } from './problem.ts';
import { clearMfaCookie, secondFactorStepView, sendSecondFactorStep } from './mfa-cookie.ts';
import { actorRef, pathOf, securityEvent } from './security-events.ts';

/** Session cookie over http; also still read on https during the transition to the prefix. */
export const SESSION_COOKIE = 'spechub_session';
/** Session cookie over https (REQ-1.35): `__Host-` binds it to this host, Secure, Path=/. */
export const SESSION_COOKIE_HOST = '__Host-spechub_session';
const OIDC_COOKIE = 'spechub_oidc';
const OIDC_COOKIE_MAX_AGE_S = 600;
export const DEV_LOGIN_ISSUER = 'dev-login';
export const CSRF_HEADER = 'x-requested-with';
export const CSRF_VALUE = 'spechub';

/** How the caller was authenticated: session cookie (humans) or bearer (agent token, API key). */
export type AuthInfo = { actor: Actor; via: 'session' | 'bearer'; sessionToken?: string };

declare module 'fastify' {
  interface FastifyRequest {
    auth: AuthInfo | null;
  }
}

/**
 * A resolver inspects the request and returns the authenticated caller, null when its
 * credential type is absent, or throws a DomainError (UNAUTHENTICATED) for a bad credential.
 * Phase 5 registers a bearer-token resolver in front of the session resolver.
 */
export type AuthResolver = (req: FastifyRequest) => Promise<AuthInfo | null>;

export type AuthOptions = {
  /** Extra resolvers tried before the session cookie (e.g. agent bearer tokens). */
  resolvers?: AuthResolver[];
  /** Called after every successful dev login (dev-only sample-data access). */
  onDevLogin?: (userId: string) => Promise<void>;
};

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function requireActor(req: FastifyRequest): Actor {
  if (!req.auth) {
    throw new DomainError('UNAUTHENTICATED', 'Sign-in required.', {
      hint: 'Sign in via /auth/login (browser) or send an agent token as Bearer.',
    });
  }
  return req.auth.actor;
}

const BEARER = /^Bearer\s+(.+)$/i;

/**
 * Agent bearer tokens (REQ-1.17, ADR-6). A present bearer header takes precedence over any
 * cookie; an invalid one is rejected (401) instead of falling back to the session.
 */
export function bearerResolver(db: Db): AuthResolver {
  return async (req) => {
    const header = req.headers.authorization;
    if (typeof header !== 'string') return null;
    const m = BEARER.exec(header.trim());
    if (!m) return null;
    const token = m[1]!.trim();
    // Personal API keys (`shu_…`, ADR-25) act as their human; agent tokens (`sh_…`) as the agent.
    const actor = isApiKey(token)
      ? await resolveUserApiKey(db, token)
      : await resolveAgentToken(db, token);
    if (!actor) {
      securityEvent(req, 'auth.failed', {
        method: isApiKey(token) ? 'api_key' : 'agent_token',
        accountId: null,
        reason: 'invalid_token',
      });
      throw new DomainError('UNAUTHENTICATED', 'Invalid bearer token.', {
        hint: isApiKey(token)
          ? 'API key unknown, expired or revoked – create a new one under Konto → API-Schlüssel'
          : 'Token unknown, expired or revoked – ask a project admin for a new token',
      });
    }
    return { actor, via: 'bearer' };
  };
}

const isSecure = (config: Config) => config.PUBLIC_URL.startsWith('https:');

/** Name of the session cookie the server sets: `__Host-spechub_session` on https. */
export const sessionCookieName = (config: Config) =>
  isSecure(config) ? SESSION_COOKIE_HOST : SESSION_COOKIE;

/** Session token from the request: the current cookie name first, then the legacy name. */
export function sessionToken(req: FastifyRequest, config: Config): string | undefined {
  return req.cookies[sessionCookieName(config)] || req.cookies[SESSION_COOKIE] || undefined;
}

export function sessionResolver(config: Config, db: Db): AuthResolver {
  return async (req) => {
    const token = sessionToken(req, config);
    if (!token) return null;
    const actor = await resolveSession(db, token, config.SESSION_IDLE_MINUTES);
    return actor ? { actor, via: 'session', sessionToken: token } : null;
  };
}

/**
 * Authentication + CSRF for /api and /auth. CSRF: every state-changing request that is not
 * authenticated by a bearer token (i.e. cookie or anonymous, incl. login/logout) must carry
 * `X-Requested-With: spechub`, which cross-site forms cannot set (ADR-6).
 */
export function registerAuthHook(
  app: FastifyInstance,
  config: Config,
  db: Db,
  opts: AuthOptions,
): void {
  const resolvers = [...(opts.resolvers ?? []), bearerResolver(db), sessionResolver(config, db)];
  app.decorateRequest('auth', null);
  app.addHook('onRequest', async (req, reply) => {
    const path = req.url;
    if (!path.startsWith('/api/') && !path.startsWith('/auth/')) return;
    let auth: AuthInfo | null = null;
    for (const resolve of resolvers) {
      auth = await resolve(req);
      if (auth) break;
    }
    req.auth = auth;
    if (
      !SAFE_METHODS.has(req.method) &&
      auth?.via !== 'bearer' &&
      req.headers[CSRF_HEADER] !== CSRF_VALUE
    ) {
      securityEvent(req, 'csrf.missing', {
        method: req.method,
        path: pathOf(req),
        actor: actorRef(auth?.actor),
      });
      return sendProblem(
        req,
        reply,
        problem(
          403,
          'CSRF_HEADER_MISSING',
          'State-changing requests must carry the header X-Requested-With: spechub.',
          {
            hint: 'Send X-Requested-With: spechub with every POST/PUT/PATCH/DELETE made with a session cookie.',
          },
        ),
      );
    }
  });
}

export function setSessionCookie(
  reply: FastifyReply,
  config: Config,
  token: string,
  expiresAt: Date,
): void {
  reply.setCookie(sessionCookieName(config), token, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: isSecure(config),
    expires: expiresAt,
  });
  // Transition to the __Host- prefix: drop a session cookie still set under the old name.
  if (isSecure(config) && reply.request.cookies[SESSION_COOKIE]) {
    reply.clearCookie(SESSION_COOKIE, { path: '/', httpOnly: true, sameSite: 'lax', secure: true });
  }
}

export async function userView(db: Db, userId: string) {
  const u = await db
    .selectFrom('users')
    .select(['id', 'display_name', 'email', 'is_workspace_admin', 'issuer', 'password_hash'])
    .where('id', '=', userId)
    .executeTakeFirst();
  if (!u) throw new DomainError('UNAUTHENTICATED', 'Unknown user.');
  return {
    id: u.id,
    displayName: u.display_name,
    email: u.email,
    isWorkspaceAdmin: u.is_workspace_admin,
    method: userMethod(u.issuer),
    hasPassword: u.password_hash !== null,
  };
}

export const meSchema = z.object({
  id: z.string(),
  displayName: z.string(),
  email: z.string().nullable(),
  isWorkspaceAdmin: z.boolean(),
  method: z.enum(['local', 'oidc', 'dev']).describe('How the user signs in (ADR-25)'),
  hasPassword: z.boolean().describe('Local account with a password (can change it)'),
});

/** Disabled users cannot sign in by any method (ADR-25). */
function assertEnabled(req: FastifyRequest, user: UserRow, method: 'oidc' | 'dev'): void {
  if (user.disabled_at) {
    securityEvent(req, 'auth.failed', { method, accountId: user.id, reason: 'disabled' });
    throw new DomainError('UNAUTHENTICATED', 'This account is disabled.', {
      hint: 'Ask a workspace admin to re-enable it.',
    });
  }
}

const emptyBody = z.object({}).optional();

/** The browser's User-Agent for the session list (REQ-1.37). */
export const userAgentOf = (req: FastifyRequest) => ({
  userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
});

/** OIDC client configuration, discovered lazily on first use and cached. */
function oidcClient(config: Config) {
  let pending: Promise<oidc.Configuration> | null = null;
  return () => {
    if (!pending) {
      const issuer = new URL(config.OIDC_ISSUER!);
      const options: oidc.DiscoveryRequestOptions =
        issuer.protocol === 'http:' ? { execute: [oidc.allowInsecureRequests] } : {};
      pending = oidc.discovery(
        issuer,
        config.OIDC_CLIENT_ID!,
        config.OIDC_CLIENT_SECRET,
        undefined,
        options,
      );
      pending.catch(() => {
        pending = null;
      });
    }
    return pending;
  };
}

export function registerAuthRoutes(
  app: FastifyInstance,
  config: Config,
  db: Db,
  opts: AuthOptions,
): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const tags = ['auth'];
  const redirectUri = new URL('/auth/callback', config.PUBLIC_URL).toString();
  const getOidc = config.oidcEnabled ? oidcClient(config) : null;

  r.get(
    '/auth/config',
    {
      schema: {
        tags,
        summary: 'Sign-in methods offered by the login page (and the MCP URL, if configured)',
        response: {
          200: z.object({
            methods: z.array(z.enum(['oidc', 'local'])).describe('AUTH_METHODS (ADR-25)'),
            oidc: z.boolean(),
            local: z.boolean(),
            devLogin: z.boolean(),
            setupRequired: z
              .boolean()
              .describe('Local login without an admin yet: use the setup link from the log'),
            mcpUrl: z.string().optional().describe('Public MCP endpoint for agents'),
            privacyUrl: z
              .string()
              .optional()
              .describe("Operator's privacy notice (PRIVACY_URL), linked on login and footer"),
            imprintUrl: z
              .string()
              .optional()
              .describe("Operator's imprint (IMPRINT_URL), linked on login and footer"),
          }),
        },
      },
    },
    async () => ({
      methods: config.AUTH_METHODS,
      oidc: config.oidcEnabled,
      local: config.localEnabled,
      devLogin: config.DEV_LOGIN,
      setupRequired: config.localEnabled && (await setupRequired(db)),
      ...(config.MCP_PUBLIC_URL && { mcpUrl: config.MCP_PUBLIC_URL }),
      ...(config.PRIVACY_URL && { privacyUrl: config.PRIVACY_URL }),
      ...(config.IMPRINT_URL && { imprintUrl: config.IMPRINT_URL }),
    }),
  );

  // Local accounts (ADR-25)
  const localOnly = async () => {
    if (!config.localEnabled) throw new DomainError('NOT_FOUND', 'Local sign-in is disabled.');
  };
  // A local sign-in continues with the second factor or its forced enrolment (REQ-1.33).
  const startSession = async (req: FastifyRequest, reply: FastifyReply, user: UserRow) => {
    const step = await beginSecondFactor(db, user);
    if (step) return sendSecondFactorStep(reply, config, step);
    clearMfaCookie(reply, config);
    const s = await createSession(db, user.id, config.SESSION_TTL_HOURS, userAgentOf(req));
    setSessionCookie(reply, config, s.token, s.expiresAt);
    return userView(db, user.id);
  };

  r.post(
    '/auth/local/login',
    {
      schema: {
        tags,
        summary: 'Sign in with e-mail and password (AUTH_METHODS contains local)',
        body: localLoginSchema,
        response: { 200: meSchema, 202: secondFactorStepView },
      },
      preValidation: localOnly,
    },
    async (req, reply) => {
      let user: UserRow;
      try {
        user = await loginLocal(db, req.body);
      } catch (err) {
        // Security events (REQ-1.37): never the password, only the account if known.
        const failure = loginFailureOf(err);
        if (failure) {
          securityEvent(req, 'auth.failed', {
            method: 'local',
            accountId: failure.userId ?? null,
            reason: failure.reason,
          });
          if (failure.lockedNow)
            securityEvent(req, 'account.locked', { accountId: failure.userId ?? null });
        }
        throw err;
      }
      req.log.info({ userId: user.id }, 'local login');
      return startSession(req, reply, user);
    },
  );

  r.post(
    '/auth/setup',
    {
      schema: {
        tags,
        summary: 'Create the first workspace admin with the one-time setup token from the log',
        body: setupAdminSchema,
        response: { 200: meSchema, 202: secondFactorStepView },
      },
      preValidation: localOnly,
    },
    async (req, reply) => {
      const user = await completeSetup(db, req.body, String(req.id));
      req.log.info({ userId: user.id }, 'first admin set up');
      return startSession(req, reply, user);
    },
  );

  r.post(
    '/auth/link-info',
    {
      schema: {
        tags,
        summary: 'What a one-time link (setup, invitation, password reset) is for',
        body: accountTokenSchema,
        response: {
          200: z.object({
            kind: z.enum(['setup', 'invite', 'reset']),
            email: z.string().nullable(),
            displayName: z.string().nullable(),
          }),
        },
      },
      preValidation: localOnly,
    },
    async (req) => {
      const info = await inspectAccountToken(db, req.body.token);
      if (!info) {
        throw new DomainError(
          'NOT_FOUND',
          'This link is invalid, expired or has already been used.',
          {
            hint: 'Ask a workspace admin for a new link.',
          },
        );
      }
      return info;
    },
  );

  r.post(
    '/auth/password/set',
    {
      schema: {
        tags,
        summary: 'Set the password with an invitation or reset link (single use) and sign in',
        body: setPasswordSchema,
        response: { 200: meSchema, 202: secondFactorStepView },
      },
      preValidation: localOnly,
    },
    async (req, reply) => {
      const user = await setPasswordWithToken(db, req.body, String(req.id));
      req.log.info({ userId: user.id }, 'password set via link');
      return startSession(req, reply, user);
    },
  );

  r.get(
    '/auth/me',
    { schema: { tags, summary: 'Current user', response: { 200: meSchema } } },
    async (req) => {
      const actor = requireActor(req);
      if (actor.kind !== 'human')
        throw new DomainError('FORBIDDEN', 'Only humans have a user profile.');
      return userView(db, actor.userId);
    },
  );

  r.post(
    '/auth/dev-login',
    {
      schema: {
        tags,
        summary: 'Development login (only when DEV_LOGIN=true)',
        body: z.object({
          email: z.string().trim().email().max(320),
          displayName: z.string().trim().min(1).max(200),
        }),
        response: { 200: meSchema },
      },
      preValidation: async () => {
        if (!config.DEV_LOGIN) throw new DomainError('NOT_FOUND', 'Dev login is disabled.');
      },
    },
    async (req, reply) => {
      const email = req.body.email.toLowerCase();
      const user = await upsertOidcUser(db, {
        issuer: DEV_LOGIN_ISSUER,
        subject: email,
        email,
        displayName: req.body.displayName,
        bootstrapAdminEmail: config.BOOTSTRAP_ADMIN_EMAIL,
      });
      assertEnabled(req, user, 'dev');
      if (opts.onDevLogin) await opts.onDevLogin(user.id);
      const s = await createSession(db, user.id, config.SESSION_TTL_HOURS, userAgentOf(req));
      setSessionCookie(reply, config, s.token, s.expiresAt);
      req.log.info({ userId: user.id }, 'dev login');
      return userView(db, user.id);
    },
  );

  r.post(
    '/auth/logout',
    { schema: { tags, summary: 'End the session', body: emptyBody } },
    async (req, reply) => {
      const token = sessionToken(req, config);
      if (token) await deleteSession(db, token);
      for (const name of new Set([sessionCookieName(config), SESSION_COOKIE])) {
        reply.clearCookie(name, {
          path: '/',
          httpOnly: true,
          sameSite: 'lax',
          secure: isSecure(config),
        });
      }
      return reply.code(204).send();
    },
  );

  r.get(
    '/auth/login',
    {
      schema: {
        tags,
        summary: 'Start the OIDC sign-in (redirect)',
        querystring: z.object({
          reauth: z
            .enum(['1'])
            .optional()
            .describe('Force a new authentication at the provider (re-authentication, REQ-1.33)'),
          returnTo: z
            .string()
            .regex(/^\/(?!\/)[A-Za-z0-9/_-]{0,200}$/)
            .optional()
            .describe('Relative path to return to after the sign-in'),
        }),
      },
    },
    async (req, reply) => {
      if (!getOidc) throw new DomainError('NOT_FOUND', 'OIDC sign-in is not configured.');
      const client = await getOidc();
      const verifier = oidc.randomPKCECodeVerifier();
      const state = oidc.randomState();
      const nonce = oidc.randomNonce();
      const url = oidc.buildAuthorizationUrl(client, {
        redirect_uri: redirectUri,
        scope: config.OIDC_SCOPES,
        code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
        code_challenge_method: 'S256',
        state,
        nonce,
        ...(req.query.reauth && { prompt: 'login' }),
        ...(config.OIDC_REQUIRED_ACR.length > 0 && {
          acr_values: config.OIDC_REQUIRED_ACR.join(' '),
        }),
      });
      const returnTo = req.query.returnTo;
      reply.setCookie(OIDC_COOKIE, JSON.stringify({ verifier, state, nonce, returnTo }), {
        path: '/auth/callback',
        httpOnly: true,
        sameSite: 'lax',
        secure: isSecure(config),
        maxAge: OIDC_COOKIE_MAX_AGE_S,
        signed: true,
      });
      return reply.redirect(url.href, 302);
    },
  );

  r.get(
    '/auth/callback',
    {
      schema: {
        tags,
        summary: 'OIDC redirect target',
        querystring: z
          .object({ code: z.string().optional(), state: z.string().optional() })
          .passthrough(),
      },
    },
    async (req, reply) => {
      if (!getOidc) throw new DomainError('NOT_FOUND', 'OIDC sign-in is not configured.');
      const raw = req.cookies[OIDC_COOKIE];
      const unsigned = raw ? req.unsignCookie(raw) : null;
      reply.clearCookie(OIDC_COOKIE, { path: '/auth/callback' });
      if (!unsigned?.valid || !unsigned.value) {
        securityEvent(req, 'auth.failed', { method: 'oidc', accountId: null, reason: 'state' });
        throw new DomainError(
          'UNAUTHENTICATED',
          'The sign-in attempt expired or was started in another browser.',
          {
            hint: 'Start the sign-in again via /auth/login.',
          },
        );
      }
      const pending = JSON.parse(unsigned.value) as {
        verifier: string;
        state: string;
        nonce: string;
        returnTo?: string;
      };
      const client = await getOidc();
      let claims: oidc.IDToken | undefined;
      try {
        const tokens = await oidc.authorizationCodeGrant(
          client,
          new URL(req.url, config.PUBLIC_URL),
          {
            pkceCodeVerifier: pending.verifier,
            expectedState: pending.state,
            expectedNonce: pending.nonce,
            idTokenExpected: true,
          },
        );
        claims = tokens.claims();
      } catch (err) {
        req.log.warn(
          { errName: (err as Error).name, errCode: (err as { code?: string }).code },
          'oidc callback failed',
        );
        securityEvent(req, 'auth.failed', {
          method: 'oidc',
          accountId: null,
          reason: 'provider_error',
        });
        throw new DomainError('UNAUTHENTICATED', 'Sign-in failed at the identity provider.', {
          hint: 'Start the sign-in again via /auth/login.',
        });
      }
      if (!claims)
        throw new DomainError('UNAUTHENTICATED', 'The identity provider returned no ID token.');
      // Required authentication strength (OIDC_REQUIRED_AMR / OIDC_REQUIRED_ACR, REQ-1.33).
      const weak = oidcAuthStrengthIssue(claims as { amr?: unknown; acr?: unknown }, {
        amr: config.OIDC_REQUIRED_AMR,
        acr: config.OIDC_REQUIRED_ACR,
      });
      if (weak) {
        req.log.warn(
          { event: 'auth.oidc_strength_rejected', claim: weak, amr: claims.amr, acr: claims.acr },
          'oidc login rejected: authentication strength',
        );
        throw new DomainError(
          'UNAUTHENTICATED',
          'The identity provider did not confirm the required authentication strength.',
          {
            hint: 'Sign in again with multi-factor authentication at your identity provider, or ask the operator which methods are required.',
          },
        );
      }
      const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
      const upn = str(claims.preferred_username);
      const email = str(claims.email) ?? (upn?.includes('@') ? upn : null);
      const displayName = str(claims.name) ?? str(claims.preferred_username) ?? email ?? claims.sub;
      const user = await upsertOidcUser(db, {
        issuer: claims.iss,
        subject: claims.sub,
        email,
        displayName,
        bootstrapAdminEmail: config.BOOTSTRAP_ADMIN_EMAIL,
      });
      assertEnabled(req, user, 'oidc');
      // A new sign-in replaces the previous session of this browser (re-authentication).
      const previous = req.cookies[SESSION_COOKIE];
      if (previous) await deleteSession(db, previous);
      const s = await createSession(db, user.id, config.SESSION_TTL_HOURS, userAgentOf(req));
      setSessionCookie(reply, config, s.token, s.expiresAt);
      req.log.info({ userId: user.id }, 'oidc login');
      const back =
        typeof pending.returnTo === 'string' &&
        /^\/(?!\/)[A-Za-z0-9/_-]{0,200}$/.test(pending.returnTo)
          ? pending.returnTo
          : '/';
      return reply.redirect(back, 302);
    },
  );
}
