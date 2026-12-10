import { type Kysely, sql } from 'kysely';

/**
 * Personal API keys of humans (ADR-25): like agent tokens (ADR-6) – 8-character lookup prefix,
 * only SHA-256 of the secret stored, expiry at most 365 days, revocable. A key acts as its user.
 * Never edit after release (ADR-4).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table user_api_keys (
      id uuid primary key default gen_random_uuid(),
      user_id uuid not null references users(id) on delete cascade,
      prefix text not null unique check (prefix ~ '^[a-z2-7]{8}$'),
      secret_hash text not null check (secret_hash ~ '^[0-9a-f]{64}$'),
      name text not null check (length(trim(name)) between 1 and 100),
      created_at timestamptz not null default now(),
      expires_at timestamptz not null,
      last_used_at timestamptz,
      revoked_at timestamptz,
      revoked_by uuid references users(id),
      check (expires_at > created_at),
      check (expires_at <= created_at + interval '366 days')
    )`.execute(db);
  await sql`create index user_api_keys_user on user_api_keys(user_id, created_at)`.execute(db);
}

export async function down(): Promise<void> {
  throw new Error('down migrations are not supported');
}
