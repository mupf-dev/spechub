import { type Kysely, sql } from 'kysely';

/**
 * Solo mode (REQ-1.28, ADR-20): per-project approval mode and the override record on an
 * approval (reason and the open points at that time). Never edit after release (ADR-4).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table projects add column approval_mode text not null default 'team'
    check (approval_mode in ('team','solo'))`.execute(db);
  await sql`alter table revision_approvals add column override boolean not null default false`.execute(
    db,
  );
  await sql`alter table revision_approvals add column override_reason text`.execute(db);
  await sql`alter table revision_approvals add column open_points jsonb`.execute(db);
  await sql`alter table revision_approvals add constraint revision_approvals_override_reason
    check ((override and override_reason is not null) or (not override and override_reason is null))`.execute(
    db,
  );
}

export async function down(): Promise<void> {
  throw new Error('down migrations are not supported');
}
