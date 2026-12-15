import {
  DomainError,
  endAllSessions,
  endOwnSession,
  endUserSessions,
  listOwnSessions,
  type Db,
  type ServiceContext,
} from '@spechub/core';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { requireActor } from './auth.ts';

/** Session list and ending sessions (REQ-1.37, docs/contracts/accounts.md). */
const sessionView = z.object({
  id: z.string().describe('Public session id (never the cookie token)'),
  createdAt: z.string(),
  lastSeenAt: z.string(),
  expiresAt: z.string(),
  userAgent: z.string().nullable().describe('Browser at sign-in'),
  current: z.boolean().describe('The session of this request'),
});
const endedView = z.object({ endedSessions: z.number().int() });
const emptyBody = z.object({}).optional();

export function registerSessionRoutes(app: FastifyInstance, db: Db): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const tags = ['users'];
  const ctx = (req: FastifyRequest): ServiceContext => ({
    db,
    actor: requireActor(req),
    requestId: String(req.id),
  });
  /** Ending sessions needs the browser session, not a bearer key (like password changes). */
  const sessionOnly = (req: FastifyRequest) => {
    requireActor(req);
    if (req.auth?.via !== 'session') {
      throw new DomainError('FORBIDDEN', 'Only possible when signed in with the browser.', {
        hint: 'Sign in to the web UI; API keys cannot change passwords or sessions.',
      });
    }
    return req.auth.sessionToken;
  };

  r.get(
    '/api/v1/me/sessions',
    {
      schema: {
        tags,
        summary: "The caller's active sessions (created, last seen, user agent, current marker)",
        response: { 200: z.object({ items: z.array(sessionView), nextCursor: z.null() }) },
      },
    },
    async (req) => ({
      items: await listOwnSessions(ctx(req), req.auth?.sessionToken),
      nextCursor: null,
    }),
  );
  r.post(
    '/api/v1/me/sessions/:sessionId/end',
    {
      schema: {
        tags,
        summary: 'End one of the own sessions (browser session only)',
        params: z.object({ sessionId: z.string().min(1).max(64) }),
        body: emptyBody,
        response: { 200: endedView },
      },
    },
    async (req) => {
      sessionOnly(req);
      return endOwnSession(ctx(req), req.params.sessionId);
    },
  );
  r.post(
    '/api/v1/admin/users/:id/sessions/end',
    {
      schema: {
        tags,
        summary:
          'End all sessions of a user (workspace admin, audited); your own current session stays',
        params: z.object({ id: z.string().min(1).max(64) }),
        body: emptyBody,
        response: { 200: endedView },
      },
    },
    async (req) => {
      const keep = sessionOnly(req);
      return endUserSessions(ctx(req), req.params.id, keep);
    },
  );
  r.post(
    '/api/v1/admin/sessions/end-all',
    {
      schema: {
        tags,
        summary:
          'End the sessions of all users (workspace admin, audited); your own current session stays',
        body: emptyBody,
        response: { 200: endedView },
      },
    },
    async (req) => {
      const keep = sessionOnly(req);
      return endAllSessions(ctx(req), keep);
    },
  );
}
