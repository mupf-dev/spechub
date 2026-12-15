import { createHash } from 'node:crypto';
import { sql, type Transaction } from 'kysely';
import type { Actor, SystemActor } from './actor.ts';
import { protectAuditEntry } from './audit-pii.ts';
import type { Database } from './db/types.ts';
import { emitEventForAudit } from './integrations/events.ts';

export type AuditEntry = {
  projectId: string | null;
  action: string;
  objectType: string;
  objectId: string;
  before?: unknown;
  after?: unknown;
  requestId?: string | undefined;
};

/** Current entry format: personal fields are encrypted per person (ADR-26, REQ-1.38). */
export const AUDIT_FORMAT = 2;

/**
 * Appends one audit entry inside the caller's transaction (ADR-9). Entries are hash-chained;
 * an advisory lock serialises the chain so concurrent writers cannot fork it. Actions that are
 * domain events (ADR-12) also write their outbox row here.
 *
 * Personal fields (names, e-mail addresses) are encrypted with the person's key before the
 * entry is hashed (format 2, ADR-26): the hash covers only ciphertext, so erasing a person
 * (deleting the key) never breaks the chain.
 */
export async function appendAudit(
  trx: Transaction<Database>,
  actor: Actor | SystemActor,
  e: AuditEntry,
): Promise<void> {
  const after = withChatOrigin(actor, e.after);
  const actorUserId = actor.kind === 'human' ? actor.userId : null;
  const sealed = await protectAuditEntry(trx, {
    actorKind: actor.kind,
    actorUserId,
    actorLabel: actor.displayName,
    objectType: e.objectType,
    objectId: e.objectId,
    before: e.before,
    after,
  });
  await sql`select pg_advisory_xact_lock(7461001)`.execute(trx);
  const prev = await trx
    .selectFrom('audit_log')
    .select('hash')
    .orderBy('id', 'desc')
    .limit(1)
    .executeTakeFirst();
  const at = new Date();
  const row = {
    at,
    project_id: e.projectId,
    actor_kind: actor.kind,
    actor_user_id: actorUserId,
    actor_agent_id: actor.kind === 'agent' ? actor.agentId : null,
    // Agent token, or the personal API key a human used (ADR-25).
    actor_token_id:
      actor.kind === 'agent'
        ? actor.tokenId
        : actor.kind === 'human'
          ? (actor.apiKeyId ?? null)
          : null,
    actor_label: sealed.actorLabel,
    action: e.action,
    object_type: e.objectType,
    object_id: e.objectId,
    before: sealed.before === undefined ? null : JSON.stringify(sealed.before),
    after: sealed.after === undefined ? null : JSON.stringify(sealed.after),
    request_id: e.requestId ?? null,
    prev_hash: prev?.hash ?? null,
    format: AUDIT_FORMAT,
    legacy_hash: null,
  };
  const hash = auditHash({
    ...row,
    before: sealed.before ?? null,
    after: sealed.after ?? null,
  });
  await trx
    .insertInto('audit_log')
    .values({ ...row, hash })
    .execute();
  // Domain events for webhooks and adapters go to the outbox in the same transaction (ADR-12).
  await emitEventForAudit(trx, actor, e);
}

/**
 * Chat decisions (REQ-1.29, ADR-21): the actor stays the deciding human; who recorded it (agent,
 * token), the quoted statement and `via: 'chat'` go into `after`. Being part of the stored
 * document they are covered by the hash chain like any other field.
 */
function withChatOrigin(actor: Actor | SystemActor, after: unknown): unknown {
  if (actor.kind !== 'human' || !actor.onBehalf) return after;
  const o = actor.onBehalf;
  const base =
    after !== null && typeof after === 'object' && !Array.isArray(after)
      ? (after as Record<string, unknown>)
      : after === undefined
        ? {}
        : { value: after };
  return {
    ...base,
    via: 'chat',
    decidedBy: { userId: actor.userId, label: actor.displayName },
    recordedBy: { agentId: o.agentId, label: o.agentLabel, tokenId: o.tokenId },
    quote: o.quote,
    chatDecisionId: o.chatDecisionId,
    chatMode: o.mode,
    recordedAt: o.recordedAt,
  };
}

/** Key-order independent JSON, so the hash can be recomputed from jsonb columns. */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v ?? null);
  if (v instanceof Date) return JSON.stringify(v.toISOString());
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
    .join(',')}}`;
}

/**
 * SHA-256 over the canonical JSON of the entry. Format 1 (before ADR-26) hashed exactly the
 * listed columns; format 2 also covers `format` and `legacy_hash` (the original hash of an
 * entry converted by migration 0016, null for entries written in format 2).
 */
export function auditHash(row: {
  at: Date;
  project_id: string | null;
  actor_kind: string;
  actor_user_id: string | null;
  actor_agent_id: string | null;
  actor_token_id: string | null;
  actor_label: string;
  action: string;
  object_type: string;
  object_id: string;
  before: unknown;
  after: unknown;
  request_id: string | null;
  prev_hash: string | null;
  format?: number | undefined;
  legacy_hash?: string | null | undefined;
}): string {
  const { format, legacy_hash, ...v1 } = row;
  const doc = (format ?? 1) >= 2 ? { ...v1, format, legacy_hash: legacy_hash ?? null } : v1;
  return createHash('sha256').update(canonicalJson(doc)).digest('hex');
}
