import { type Kysely, sql } from 'kysely';
import { convertLegacyAudit } from '../../audit-legacy.ts';
import type { Database } from '../types.ts';

/**
 * Crypto-shredding of personal data (REQ-1.38, ADR-26).
 *
 * - `person_keys`: one random key per person (user id), wrapped with the KEK derived from
 *   PERSONAL_DATA_KEY. Erasure deletes the key material and keeps a tombstone.
 * - `audit_log.format` (1 = clear text, 2 = personal fields encrypted) and `legacy_hash`.
 * - `users.display_name_set_by_user` (correction survives OIDC sign-ins) and `erased_at`.
 *
 * Existing audit entries are converted to format 2 in the same transaction (see
 * audit-legacy.ts): the old chain is verified, every entry keeps its old hash in
 * `legacy_hash`, and an anchor entry records the old and the new head hash. This needs
 * PERSONAL_DATA_KEY and the table owner role (it disables the append-only trigger for the
 * duration of the transaction). Additive otherwise; never edit after release (ADR-4).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table person_keys (
      person_id uuid primary key,
      wrapped_key text,
      kek_id text,
      created_at timestamptz not null default now(),
      erased_at timestamptz,
      check ((erased_at is null) = (wrapped_key is not null and kek_id is not null))
    )`.execute(db);
  await sql`alter table audit_log
    add column format smallint not null default 1 check (format in (1, 2)),
    add column legacy_hash text`.execute(db);
  await sql`alter table users
    add column display_name_set_by_user boolean not null default false,
    add column erased_at timestamptz`.execute(db);

  await convertLegacyAudit(db as unknown as Kysely<Database>);
  await sql`alter table audit_log alter column format set default 2`.execute(db);

  // Frozen revisions: erasure may replace the author label and approver names (labels only);
  // every other change stays forbidden as before (0001).
  await sql`
    create or replace function forbid_frozen_revision_change() returns trigger language plpgsql as $$
    begin
      if old.status in ('approved','superseded','rejected') then
        if tg_op = 'DELETE' then
          raise exception 'revision % is frozen', old.id using errcode = 'P0001';
        end if;
        if (to_jsonb(new) - 'author_label' - 'approved_by')
           = (to_jsonb(old) - 'author_label' - 'approved_by') then
          return new;
        end if;
        if (new.context, new.goals, new.non_goals, new.constraints, new.open_questions)
           is distinct from (old.context, old.goals, old.non_goals, old.constraints, old.open_questions)
           or (old.status = 'superseded')
           or (old.status = 'rejected')
           or (old.status = 'approved' and new.status <> 'superseded') then
          raise exception 'revision % is frozen', old.id using errcode = 'P0001';
        end if;
      end if;
      return coalesce(new, old);
    end $$`.execute(db);

  // Retention job (REQ-1.38): expired sessions and dispatched events by age.
  await sql`create index if not exists sessions_expires on sessions(expires_at)`.execute(db);
  await sql`create index if not exists domain_events_dispatched
    on domain_events(dispatched_at) where dispatched_at is not null`.execute(db);
}

export async function down(): Promise<void> {
  throw new Error('down migrations are not supported');
}
