import { sql, type Kysely, type Transaction } from 'kysely';
import type { SystemActor } from './actor.ts';
import { appendAudit, auditHash, AUDIT_FORMAT } from './audit.ts';
import { protectAuditEntry } from './audit-pii.ts';
import type { AuditLogRow, Database } from './db/types.ts';

/**
 * One-time conversion of format-1 audit entries (clear-text names and e-mail addresses) into
 * format 2 (personal fields encrypted per person), run by migration 0016 (ADR-26).
 *
 * The conversion is explicit, never silent:
 * 1. The whole format-1 chain is verified first; a broken chain aborts the migration (and
 *    with it the server start), so a tampered log is never re-hashed.
 * 2. Every converted entry keeps its original hash in `legacy_hash`; its new hash (format 2)
 *    covers the encrypted fields and `legacy_hash`, and links to the new hash of its
 *    predecessor. The original `prev_hash` equals the predecessor's `legacy_hash`.
 * 3. An anchor entry `audit.chain_migrated` (system actor) records the old head hash and the
 *    new head hash; it is itself part of the chain.
 *
 * The append-only trigger is disabled only inside the migration transaction (table owner
 * required) and re-enabled before the anchor entry is written.
 */
export type LegacyConversion = {
  converted: number;
  legacyHeadHash: string | null;
  convertedHeadHash: string | null;
};

export const CHAIN_MIGRATED_ACTION = 'audit.chain_migrated';
const SYSTEM: SystemActor = { kind: 'system', displayName: 'system' };
const BATCH = 500;

export function legacyHash(r: AuditLogRow, prevLegacy: string | null): string {
  return auditHash({
    at: r.at,
    project_id: r.project_id,
    actor_kind: r.actor_kind,
    actor_user_id: r.actor_user_id,
    actor_agent_id: r.actor_agent_id,
    actor_token_id: r.actor_token_id,
    actor_label: r.actor_label,
    action: r.action,
    object_type: r.object_type,
    object_id: r.object_id,
    before: r.before,
    after: r.after,
    request_id: r.request_id,
    prev_hash: prevLegacy,
  });
}

export async function convertLegacyAudit(db: Kysely<Database>): Promise<LegacyConversion> {
  const first = await db
    .selectFrom('audit_log')
    .select('id')
    .where('format', '=', 1)
    .limit(1)
    .executeTakeFirst();
  if (!first) return { converted: 0, legacyHeadHash: null, convertedHeadHash: null };
  const trx = db as unknown as Transaction<Database>;
  await sql`select pg_advisory_xact_lock(7461001)`.execute(trx);
  await sql`lock table audit_log in exclusive mode`.execute(trx);
  const newer = await trx
    .selectFrom('audit_log')
    .select('id')
    .where('format', '!=', 1)
    .limit(1)
    .executeTakeFirst();
  if (newer) {
    throw new Error(
      'audit_log mixes format 1 and format 2 entries; refusing to convert (ADR-26). Restore the backup taken before the upgrade.',
    );
  }
  await sql`alter table audit_log disable trigger audit_log_append_only`.execute(trx);
  let legacyPrev: string | null = null;
  let newPrev: string | null = null;
  let converted = 0;
  let last: string | null = null;
  for (;;) {
    const rows: AuditLogRow[] = await trx
      .selectFrom('audit_log')
      .selectAll()
      .$if(last !== null, (q) => q.where('id', '>', last!))
      .orderBy('id')
      .limit(BATCH)
      .execute();
    for (const r of rows) {
      if (r.prev_hash !== legacyPrev || legacyHash(r, legacyPrev) !== r.hash) {
        throw new Error(
          `audit chain is broken at entry ${r.id}; migration 0016 refuses to convert a broken chain (ADR-26). Investigate with GET /api/v1/audit/verify on the previous version and restore the backup.`,
        );
      }
      const sealed = await protectAuditEntry(trx, {
        actorKind: r.actor_kind,
        actorUserId: r.actor_user_id,
        actorLabel: r.actor_label,
        objectType: r.object_type,
        objectId: r.object_id,
        before: r.before,
        after: r.after,
      });
      const hash = auditHash({
        at: r.at,
        project_id: r.project_id,
        actor_kind: r.actor_kind,
        actor_user_id: r.actor_user_id,
        actor_agent_id: r.actor_agent_id,
        actor_token_id: r.actor_token_id,
        actor_label: sealed.actorLabel,
        action: r.action,
        object_type: r.object_type,
        object_id: r.object_id,
        before: sealed.before ?? null,
        after: sealed.after ?? null,
        request_id: r.request_id,
        prev_hash: newPrev,
        format: AUDIT_FORMAT,
        legacy_hash: r.hash,
      });
      await trx
        .updateTable('audit_log')
        .set({
          actor_label: sealed.actorLabel,
          before: sealed.before == null ? null : JSON.stringify(sealed.before),
          after: sealed.after == null ? null : JSON.stringify(sealed.after),
          prev_hash: newPrev,
          hash,
          format: AUDIT_FORMAT,
          legacy_hash: r.hash,
        })
        .where('id', '=', r.id)
        .execute();
      legacyPrev = r.hash;
      newPrev = hash;
      converted++;
    }
    if (rows.length < BATCH) break;
    last = rows[rows.length - 1]!.id;
  }
  await sql`alter table audit_log enable trigger audit_log_append_only`.execute(trx);
  await appendAudit(trx, SYSTEM, {
    projectId: null,
    action: CHAIN_MIGRATED_ACTION,
    objectType: 'audit_log',
    objectId: 'chain',
    after: {
      migration: '0016_person_keys',
      decision: 'ADR-26',
      fromFormat: 1,
      toFormat: AUDIT_FORMAT,
      convertedEntries: converted,
      legacyHeadHash: legacyPrev,
      convertedHeadHash: newPrev,
    },
  });
  return { converted, legacyHeadHash: legacyPrev, convertedHeadHash: newPrev };
}
