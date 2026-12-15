import type { Actor } from '@spechub/core';
import type { FastifyRequest } from 'fastify';

/**
 * Security events (REQ-1.37, ASVS V16.3): one JSON log line per event at level warn with a
 * stable `event` name, the client IP and the request id. Fields never contain passwords,
 * tokens, cookies or hashes.
 *
 * - `auth.failed`: method (`local`, `oidc`, `dev`, `api_key`, `agent_token`), accountId if
 *   known, reason
 * - `authz.denied`: actor, permission (if known), object (method and path), code
 * - `csrf.missing`: method and path of the refused request
 * - `rate_limit.exceeded`: which limit
 * - `account.locked`: accountId
 */
export type SecurityEventName =
  'auth.failed' | 'authz.denied' | 'csrf.missing' | 'rate_limit.exceeded' | 'account.locked';

export type ActorRef = { kind: string; id: string; tokenId?: string | undefined };

export function actorRef(actor: Actor | null | undefined): ActorRef | null {
  if (!actor) return null;
  if (actor.kind === 'agent') return { kind: 'agent', id: actor.agentId, tokenId: actor.tokenId };
  return {
    kind: 'human',
    id: actor.userId,
    ...(actor.apiKeyId && { tokenId: actor.apiKeyId }),
  };
}

/** The request path without query string (one-time links carry secrets in the query). */
export const pathOf = (req: FastifyRequest) => req.url.split('?')[0] ?? '/';

export function securityEvent(
  req: FastifyRequest,
  event: SecurityEventName,
  fields: Record<string, unknown> = {},
): void {
  req.log.warn({ event, ...fields, clientIp: req.ip }, event);
}
