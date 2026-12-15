import {
  addOwnPasskey,
  assertRecentAuth,
  confirmOwnTotp,
  createSession,
  DomainError,
  enrolPasskey,
  enrolPasskeyOptions,
  enrolTotpConfirm,
  enrolTotpStart,
  getOwnMfaStatus,
  loginPasskeyOptions,
  mfaFailureOf,
  ownPasskeyOptions,
  passkeyAssertionSchema,
  passkeyRegistrationSchema,
  pendingSecondFactor,
  reauthenticate,
  reauthPasskeyOptions,
  reauthSchema,
  reauthWithPasskey,
  recoveryCodeSchema,
  regenerateRecoveryCodes,
  removeOwnPasskey,
  removeOwnTotp,
  resetUserMfa,
  startOwnTotp,
  totpCodeSchema,
  verifyLoginPasskey,
  verifyLoginRecoveryCode,
  verifyLoginTotp,
  type Config,
  type Db,
  type ServiceContext,
  type UserRow,
} from '@spechub/core';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { meSchema, requireActor, setSessionCookie, userAgentOf, userView } from './auth.ts';
import { clearMfaCookie, MFA_COOKIE, secondFactorStepView } from './mfa-cookie.ts';
import { noContent } from './responses.ts';
import { securityEvent } from './security-events.ts';

type SecurityMethod = 'totp' | 'webauthn' | 'recovery' | 'local';

/**
 * Second factor (REQ-1.33, ADR-34, docs/contracts/accounts.md): the second sign-in step and the
 * forced enrolment under /auth (cookie `spechub_mfa`, rate limited per IP like every /auth
 * route), re-authentication, and the own factors under /api/v1/me/mfa (browser session and an
 * authentication within the last 5 minutes for every change).
 */
const webauthnOptions = z
  .looseObject({ challenge: z.string() })
  .describe('WebAuthn options as JSON (for @simplewebauthn/browser)');
const recoveryCodes = z
  .array(z.string())
  .nullable()
  .describe('Recovery codes, shown only once (null: existing codes stay valid)');
const totpEnrolment = z.object({
  secret: z.string().describe('Base32 secret, shown once for manual entry'),
  uri: z.string().describe('otpauth:// URI for the QR code'),
});
const passkeyView = z.object({
  id: z.string(),
  name: z.string(),
  createdAt: z.string(),
  lastUsedAt: z.string().nullable(),
  deviceType: z.enum(['singleDevice', 'multiDevice']),
  backedUp: z.boolean(),
});
const reauthView = z.object({ authenticatedAt: z.string(), reauthUntil: z.string() });
const mfaStatusView = z.object({
  required: z.boolean().describe('The workspace requires a second factor for the caller'),
  workspaceSetting: z.enum(['off', 'admins', 'all']),
  available: z.boolean().describe('Local account (OIDC users use the identity provider)'),
  totp: z.object({ enabled: z.boolean(), confirmedAt: z.string().nullable() }),
  passkeys: z.array(passkeyView),
  recoveryCodes: z.object({ remaining: z.number().int(), createdAt: z.string().nullable() }),
  authenticatedAt: z.string().nullable(),
  reauthUntil: z.string().nullable(),
});
const emptyBody = z.object({}).optional();
/** WebAuthn option objects are plain JSON; the response schema passes them through. */
const asJson = (o: { challenge: string }) => o as { challenge: string; [k: string]: unknown };

export function registerMfaRoutes(app: FastifyInstance, config: Config, db: Db): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const ctx = (req: FastifyRequest): ServiceContext => ({
    db,
    actor: requireActor(req),
    requestId: String(req.id),
  });
  const localOnly = async () => {
    if (!config.localEnabled) throw new DomainError('NOT_FOUND', 'Local sign-in is disabled.');
  };
  const challenge = (req: FastifyRequest) => req.cookies[MFA_COOKIE];
  /** Logs failed second factors as security events (never the code), then rethrows. */
  /**
   * Security events (REQ-1.37) for failed second factors: `auth.failed` with the method
   * (`totp`, `webauthn`, `recovery`; `local` for a password re-authentication) and
   * `account.locked`; never the code.
   */
  const logged = async <T>(req: FastifyRequest, method: SecurityMethod, fn: () => Promise<T>) => {
    try {
      return await fn();
    } catch (e) {
      const failure = mfaFailureOf(e);
      if (failure) {
        securityEvent(req, 'auth.failed', {
          method,
          accountId: failure.userId,
          reason: failure.reason,
        });
        if (failure.lockedNow) securityEvent(req, 'account.locked', { accountId: failure.userId });
      } else if (e instanceof DomainError && e.code === 'UNAUTHENTICATED') {
        securityEvent(req, 'auth.failed', { method, accountId: null, reason: 'no_challenge' });
      }
      throw e;
    }
  };
  const signIn = async (
    req: FastifyRequest,
    reply: FastifyReply,
    user: UserRow,
    method: string,
  ) => {
    clearMfaCookie(reply, config);
    const s = await createSession(db, user.id, config.SESSION_TTL_HOURS, userAgentOf(req));
    setSessionCookie(reply, config, s.token, s.expiresAt);
    req.log.info(
      { userId: user.id, event: 'auth.mfa_verified', method },
      'local login (second factor)',
    );
    return userView(db, user.id);
  };
  /** Changes to factors need the browser session and a recent authentication. */
  const stepUp = async (req: FastifyRequest, what: string) => {
    if (req.auth?.via !== 'session') {
      throw new DomainError('FORBIDDEN', 'Only possible when signed in with the browser.', {
        hint: 'Sign in to the web UI; API keys cannot change second factors.',
      });
    }
    await assertRecentAuth(db, req.auth.sessionToken, what);
  };

  // --- Second sign-in step --------------------------------------------------------------------
  const tags = ['auth'];
  const pre = { preValidation: localOnly };

  r.get(
    '/auth/mfa',
    {
      schema: {
        tags,
        summary: 'The pending second sign-in step (after the password), if any',
        response: { 200: secondFactorStepView },
      },
      ...pre,
    },
    async (req) => {
      const step = await pendingSecondFactor(db, challenge(req));
      if (!step) throw new DomainError('NOT_FOUND', 'No sign-in is waiting for a second factor.');
      return step;
    },
  );
  r.post(
    '/auth/mfa/totp',
    {
      schema: {
        tags,
        summary: 'Second sign-in step with a TOTP code (each code once)',
        body: totpCodeSchema,
        response: { 200: meSchema },
      },
      ...pre,
    },
    async (req, reply) => {
      const user = await logged(req, 'totp', () =>
        verifyLoginTotp(db, challenge(req), req.body, String(req.id)),
      );
      return signIn(req, reply, user, 'totp');
    },
  );
  r.post(
    '/auth/mfa/recovery',
    {
      schema: {
        tags,
        summary: 'Second sign-in step with a recovery code (single use)',
        body: recoveryCodeSchema,
        response: { 200: meSchema },
      },
      ...pre,
    },
    async (req, reply) => {
      const user = await logged(req, 'recovery', () =>
        verifyLoginRecoveryCode(db, challenge(req), req.body, String(req.id)),
      );
      return signIn(req, reply, user, 'recovery');
    },
  );
  r.post(
    '/auth/mfa/passkey/options',
    {
      schema: {
        tags,
        summary: 'WebAuthn assertion options for the second sign-in step',
        body: emptyBody,
        response: { 200: webauthnOptions },
      },
      ...pre,
    },
    async (req) => asJson(await loginPasskeyOptions(db, challenge(req))),
  );
  r.post(
    '/auth/mfa/passkey',
    {
      schema: {
        tags,
        summary: 'Second sign-in step with a passkey',
        body: passkeyAssertionSchema,
        response: { 200: meSchema },
      },
      ...pre,
    },
    async (req, reply) => {
      const user = await logged(req, 'webauthn', () =>
        verifyLoginPasskey(db, challenge(req), req.body, String(req.id)),
      );
      return signIn(req, reply, user, 'passkey');
    },
  );

  // Forced enrolment (workspace requires a factor the user does not have yet)
  const enrolled = z.object({ user: meSchema, recoveryCodes });
  r.post(
    '/auth/mfa/enrol/totp',
    {
      schema: {
        tags,
        summary: 'Forced enrolment: start setting up an authenticator app',
        body: emptyBody,
        response: { 200: totpEnrolment },
      },
      ...pre,
    },
    async (req, reply) => {
      reply.header('Cache-Control', 'no-store');
      return enrolTotpStart(db, challenge(req));
    },
  );
  r.post(
    '/auth/mfa/enrol/totp/confirm',
    {
      schema: {
        tags,
        summary: 'Forced enrolment: confirm the authenticator app with a code and sign in',
        body: totpCodeSchema,
        response: { 200: enrolled },
      },
      ...pre,
    },
    async (req, reply) => {
      const out = await logged(req, 'totp', () =>
        enrolTotpConfirm(db, challenge(req), req.body, String(req.id)),
      );
      reply.header('Cache-Control', 'no-store');
      return {
        user: await signIn(req, reply, out.user, 'totp-enrol'),
        recoveryCodes: out.recoveryCodes,
      };
    },
  );
  r.post(
    '/auth/mfa/enrol/passkey/options',
    {
      schema: {
        tags,
        summary: 'Forced enrolment: WebAuthn registration options',
        body: emptyBody,
        response: { 200: webauthnOptions },
      },
      ...pre,
    },
    async (req) => asJson(await enrolPasskeyOptions(db, challenge(req))),
  );
  r.post(
    '/auth/mfa/enrol/passkey',
    {
      schema: {
        tags,
        summary: 'Forced enrolment: register a passkey and sign in',
        body: passkeyRegistrationSchema,
        response: { 200: enrolled },
      },
      ...pre,
    },
    async (req, reply) => {
      const out = await logged(req, 'webauthn', () =>
        enrolPasskey(db, challenge(req), req.body, String(req.id)),
      );
      reply.header('Cache-Control', 'no-store');
      return {
        user: await signIn(req, reply, out.user, 'passkey-enrol'),
        recoveryCodes: out.recoveryCodes,
      };
    },
  );

  // --- Re-authentication --------------------------------------------------------------------
  const sessionToken = (req: FastifyRequest) => {
    if (req.auth?.via !== 'session') {
      throw new DomainError('FORBIDDEN', 'Only possible when signed in with the browser.');
    }
    return req.auth.sessionToken;
  };
  r.post(
    '/auth/reauth',
    {
      schema: {
        tags,
        summary:
          'Re-authenticate the session (second factor, or password without one) for sensitive changes within 5 minutes',
        body: reauthSchema,
        response: { 200: reauthView },
      },
    },
    async (req) => {
      const token = sessionToken(req);
      const out = await logged(req, req.body.code !== undefined ? 'totp' : 'local', () =>
        reauthenticate(ctx(req), token, req.body, { devLogin: config.DEV_LOGIN }),
      );
      req.log.info({ event: 'auth.reauthenticated' }, 're-authenticated');
      return out;
    },
  );
  r.post(
    '/auth/reauth/passkey/options',
    {
      schema: {
        tags,
        summary: 'WebAuthn assertion options for re-authentication',
        body: emptyBody,
        response: { 200: webauthnOptions },
      },
    },
    async (req) => {
      sessionToken(req);
      return asJson(await reauthPasskeyOptions(ctx(req)));
    },
  );
  r.post(
    '/auth/reauth/passkey',
    {
      schema: {
        tags,
        summary: 'Re-authenticate the session with a passkey',
        body: passkeyAssertionSchema,
        response: { 200: reauthView },
      },
    },
    async (req) => {
      const token = sessionToken(req);
      const out = await logged(req, 'webauthn', () => reauthWithPasskey(ctx(req), token, req.body));
      req.log.info({ event: 'auth.reauthenticated' }, 're-authenticated');
      return out;
    },
  );

  // --- Own factors (/api/v1/me/mfa) -----------------------------------------------------------
  const utags = ['users'];
  const M = '/api/v1/me/mfa';
  r.get(
    M,
    {
      schema: {
        tags: utags,
        summary: 'Own second factors, the workspace requirement and the re-authentication window',
        response: { 200: mfaStatusView },
      },
    },
    async (req) => getOwnMfaStatus(ctx(req), req.auth?.sessionToken),
  );
  r.post(
    `${M}/totp`,
    {
      schema: {
        tags: utags,
        summary: 'Start setting up an authenticator app (re-authentication required)',
        body: emptyBody,
        response: { 200: totpEnrolment },
      },
    },
    async (req, reply) => {
      await stepUp(req, 'set up an authenticator app');
      reply.header('Cache-Control', 'no-store');
      return startOwnTotp(ctx(req));
    },
  );
  r.post(
    `${M}/totp/confirm`,
    {
      schema: {
        tags: utags,
        summary:
          'Confirm the authenticator app with a code; returns recovery codes for a first factor',
        body: totpCodeSchema,
        response: { 200: z.object({ recoveryCodes }) },
      },
    },
    async (req, reply) => {
      await stepUp(req, 'set up an authenticator app');
      reply.header('Cache-Control', 'no-store');
      return confirmOwnTotp(ctx(req), req.body);
    },
  );
  r.delete(
    `${M}/totp`,
    {
      schema: {
        tags: utags,
        summary: 'Remove the authenticator app (re-authentication required)',
        response: { 204: noContent },
      },
    },
    async (req, reply) => {
      await stepUp(req, 'remove the authenticator app');
      await removeOwnTotp(ctx(req));
      return reply.code(204).send(null);
    },
  );
  r.post(
    `${M}/passkeys/options`,
    {
      schema: {
        tags: utags,
        summary: 'WebAuthn registration options for a new passkey (re-authentication required)',
        body: emptyBody,
        response: { 200: webauthnOptions },
      },
    },
    async (req) => {
      await stepUp(req, 'add a passkey');
      return asJson(await ownPasskeyOptions(ctx(req)));
    },
  );
  r.post(
    `${M}/passkeys`,
    {
      schema: {
        tags: utags,
        summary: 'Register a passkey with a name; returns recovery codes for a first factor',
        body: passkeyRegistrationSchema,
        response: { 201: z.object({ passkey: passkeyView, recoveryCodes }) },
      },
    },
    async (req, reply) => {
      await stepUp(req, 'add a passkey');
      const out = await addOwnPasskey(ctx(req), req.body);
      reply.header('Cache-Control', 'no-store');
      return reply.code(201).send(out);
    },
  );
  r.delete(
    `${M}/passkeys/:passkeyId`,
    {
      schema: {
        tags: utags,
        summary: 'Remove a passkey (re-authentication required)',
        params: z.object({ passkeyId: z.string().min(1).max(64) }),
        response: { 204: noContent },
      },
    },
    async (req, reply) => {
      await stepUp(req, 'remove a passkey');
      await removeOwnPasskey(ctx(req), req.params.passkeyId);
      return reply.code(204).send(null);
    },
  );
  r.post(
    `${M}/recovery-codes`,
    {
      schema: {
        tags: utags,
        summary: 'Replace the recovery codes (shown once; re-authentication required)',
        body: emptyBody,
        response: { 200: z.object({ recoveryCodes: z.array(z.string()) }) },
      },
    },
    async (req, reply) => {
      await stepUp(req, 'create new recovery codes');
      reply.header('Cache-Control', 'no-store');
      return regenerateRecoveryCodes(ctx(req));
    },
  );
  r.post(
    '/api/v1/admin/users/:id/mfa/reset',
    {
      schema: {
        tags: utags,
        summary:
          "Reset a user's second factors and end their sessions (workspace admin; re-authentication required)",
        params: z.object({ id: z.string().min(1).max(64) }),
        body: emptyBody,
        response: { 204: noContent },
      },
    },
    async (req, reply) => {
      const actor = requireActor(req);
      if (actor.kind !== 'human' || !actor.isWorkspaceAdmin) {
        throw new DomainError('FORBIDDEN', 'Only workspace admins can reset second factors.');
      }
      await stepUp(req, "reset a user's second factor");
      await resetUserMfa(ctx(req), req.params.id);
      return reply.code(204).send(null);
    },
  );
}
