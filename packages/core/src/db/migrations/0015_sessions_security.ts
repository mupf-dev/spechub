import { type Kysely, sql } from 'kysely';

/**
 * Session management (REQ-1.37): sessions get a public id (the primary key stays the SHA-256
 * of the cookie token, which is never shown) and the user agent of the sign-in, so users see
 * and end their sessions. Additive; never edit after release (ADR-4).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table sessions
    add column id uuid not null default gen_random_uuid(),
    add column user_agent text`.execute(db);
  await sql`create unique index sessions_id on sessions(id)`.execute(db);
  await sql`create index sessions_user on sessions(user_id)`.execute(db);
}

export async function down(): Promise<void> {
  throw new Error('down migrations are not supported');
}
