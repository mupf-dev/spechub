import {
  assertRecentAuth,
  changeOwnPassword,
  createOwnApiKey,
  createTokenSchema,
  listOwnApiKeys,
  listUserApiKeys,
  revokeOwnApiKey,
  revokeUserApiKey,
  changePasswordSchema,
  createPasswordResetLink,
  DomainError,
  eraseUserSchema,
  eraseWorkspaceUser,
  getMe,
  inviteUser,
  inviteUserSchema,
  listWorkspaceUsers,
  logoutOtherSessions,
  updateOwnProfile,
  updateOwnProfileSchema,
  updateUserSchema,
  updateWorkspaceUser,
  type AccountLink,
  type Config,
  type Db,
  type ServiceContext,
} from '@spechub/core';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { requireActor } from './auth.ts';
import { meView } from './responses.ts';

/** Local accounts and user management (ADR-25, docs/contracts/accounts.md). */
export const adminUserView = z.object({
  id: z.string(),
  displayName: z.string(),
  email: z.string().nullable(),
  method: z.enum(['local', 'oidc', 'dev']),
  isWorkspaceAdmin: z.boolean(),
  disabled: z.boolean(),
  pending: z.boolean().describe('Invited, password not set yet'),
  erased: z.boolean().describe('Personal data erased (REQ-1.38); name and e-mail are placeholders'),
  lockedUntil: z.string().nullable(),
  lastLoginAt: z.string().nullable(),
  createdAt: z.string(),
  mfa: z.boolean().describe('Has a second factor (TOTP or passkey)'),
});

const apiKeyView = z.object({
  id: z.string(),
  userId: z.string(),
  name: z.string(),
  prefix: z.string().describe('Public part: shu_<prefix>_…'),
  createdAt: z.string(),
  expiresAt: z.string(),
  lastUsedAt: z.string().nullable(),
  revokedAt: z.string().nullable(),
  status: z.enum(['active', 'expired', 'revoked']),
});
const createdApiKey = apiKeyView.extend({
  key: z.string().describe('The API key; returned only once, never stored'),
});
const keyParams = z.object({ keyId: z.string().min(1).max(64) });
const userKeyParams = z.object({ id: z.string().min(1).max(64), keyId: z.string().min(1).max(64) });

const linkView = z.object({
  url: z.string().describe('One-time link; shown once, hand it over yourself (no e-mail is sent)'),
  expiresAt: z.string(),
});
const endedView = z.object({ endedSessions: z.number().int() });
const userParams = z.object({ id: z.string().min(1).max(64) });
const pageOf = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item), nextCursor: z.string().nullable() });

export function registerAccountRoutes(app: FastifyInstance, config: Config, db: Db): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const ctx = (req: FastifyRequest): ServiceContext => ({
    db,
    actor: requireActor(req),
    requestId: String(req.id),
  });
  const linkUrl = (link: AccountLink) => ({
    url: new URL(`/password?token=${encodeURIComponent(link.token)}`, config.PUBLIC_URL).href,
    expiresAt: link.expiresAt,
  });
  /** Password and session changes need the browser session, not a bearer key. */
  const sessionOnly = (req: FastifyRequest) => {
    if (req.auth?.via !== 'session') {
      throw new DomainError('FORBIDDEN', 'Only possible when signed in with the browser.', {
        hint: 'Sign in to the web UI; API keys cannot change passwords or sessions.',
      });
    }
    return req.auth.sessionToken;
  };
  const tags = ['users'];
  const U = '/api/v1/admin/users';

  r.get(
    U,
    {
      schema: {
        tags,
        summary: 'All users with sign-in method and state (workspace admin)',
        response: { 200: pageOf(adminUserView) },
      },
    },
    async (req) => ({ items: await listWorkspaceUsers(ctx(req)), nextCursor: null }),
  );
  r.post(
    U,
    {
      schema: {
        tags,
        summary: 'Invite a user: returns a one-time invitation link (72 h) to hand over',
        body: inviteUserSchema,
        response: { 201: z.object({ user: adminUserView, link: linkView }) },
      },
    },
    async (req, reply) => {
      const out = await inviteUser(ctx(req), req.body);
      reply.header('Cache-Control', 'no-store');
      return reply.code(201).send({ user: out.user, link: linkUrl(out.link) });
    },
  );
  r.patch(
    `${U}/:id`,
    {
      schema: {
        tags,
        summary:
          'Disable or re-enable a user, grant or revoke workspace admin (the last admin stays), correct the e-mail of a local account (browser session, recent re-authentication)',
        params: userParams,
        body: updateUserSchema,
        response: { 200: adminUserView },
      },
    },
    async (req) => {
      // E-mail correction (REQ-1.38): browser session and a recent re-authentication (REQ-1.33).
      if (req.body.email !== undefined) {
        await assertRecentAuth(db, sessionOnly(req), 'correct an e-mail address');
      }
      return updateWorkspaceUser(ctx(req), req.params.id, req.body);
    },
  );
  r.post(
    `${U}/:id/erase`,
    {
      schema: {
        tags,
        summary:
          'Erase the personal data of a disabled user (crypto-shredding, irreversible; browser session, recent re-authentication; confirm with the exact display name)',
        params: userParams,
        body: eraseUserSchema,
        response: { 200: adminUserView },
      },
    },
    async (req) => {
      await assertRecentAuth(db, sessionOnly(req), 'erase personal data');
      return eraseWorkspaceUser(ctx(req), req.params.id, req.body);
    },
  );
  r.patch(
    '/api/v1/me',
    {
      schema: {
        tags,
        summary: 'Correct the own display name (REQ-1.38)',
        body: updateOwnProfileSchema,
        response: { 200: meView },
      },
    },
    async (req) => {
      const c = ctx(req);
      await updateOwnProfile(c, req.body);
      return getMe(c);
    },
  );
  r.post(
    `${U}/:id/password-link`,
    {
      schema: {
        tags,
        summary: 'Create a one-time link to (re)set the password of a local or dev-login user',
        params: userParams,
        body: z.object({}).optional(),
        response: { 201: linkView },
      },
    },
    async (req, reply) => {
      const link = await createPasswordResetLink(ctx(req), req.params.id);
      reply.header('Cache-Control', 'no-store');
      return reply.code(201).send(linkUrl(link));
    },
  );

  r.post(
    '/api/v1/me/password',
    {
      schema: {
        tags,
        summary: 'Change the own password (local accounts); ends the other sessions',
        body: changePasswordSchema,
        response: { 200: endedView },
      },
    },
    async (req) => {
      const keep = sessionOnly(req);
      return changeOwnPassword(ctx(req), req.body, keep);
    },
  );
  r.post(
    '/api/v1/me/sessions/end-others',
    {
      schema: {
        tags,
        summary: 'Sign out all other sessions of the caller',
        body: z.object({}).optional(),
        response: { 200: endedView },
      },
    },
    async (req) => {
      const keep = sessionOnly(req);
      return logoutOtherSessions(ctx(req), keep);
    },
  );

  // Personal API keys (ADR-25)
  const K = '/api/v1/me/api-keys';
  r.get(
    K,
    {
      schema: {
        tags,
        summary: "The caller's personal API keys (never the secret)",
        response: { 200: pageOf(apiKeyView) },
      },
    },
    async (req) => ({ items: await listOwnApiKeys(ctx(req)), nextCursor: null }),
  );
  r.post(
    K,
    {
      schema: {
        tags,
        summary:
          'Create a personal API key (expiry max 365 days, browser session only, re-authentication within 5 minutes); the key is returned once',
        body: createTokenSchema,
        response: { 201: createdApiKey },
      },
    },
    async (req, reply) => {
      // AC-1.33.2: creating a key needs an authentication within the last 5 minutes.
      await assertRecentAuth(db, sessionOnly(req), 'create an API key');
      reply.header('Cache-Control', 'no-store');
      return reply.code(201).send(await createOwnApiKey(ctx(req), req.body));
    },
  );
  r.post(
    `${K}/:keyId/revoke`,
    {
      schema: {
        tags,
        summary: "Revoke one of the caller's API keys immediately",
        params: keyParams,
        body: z.object({}).optional(),
        response: { 200: apiKeyView },
      },
    },
    async (req) => revokeOwnApiKey(ctx(req), req.params.keyId),
  );
  r.get(
    `${U}/:id/api-keys`,
    {
      schema: {
        tags,
        summary: 'API keys of a user (workspace admin)',
        params: userParams,
        response: { 200: pageOf(apiKeyView) },
      },
    },
    async (req) => ({ items: await listUserApiKeys(ctx(req), req.params.id), nextCursor: null }),
  );
  r.post(
    `${U}/:id/api-keys/:keyId/revoke`,
    {
      schema: {
        tags,
        summary: 'Revoke any API key of a user (workspace admin)',
        params: userKeyParams,
        body: z.object({}).optional(),
        response: { 200: apiKeyView },
      },
    },
    async (req) => revokeUserApiKey(ctx(req), req.params.id, req.params.keyId),
  );
}
