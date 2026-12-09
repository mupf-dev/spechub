import { type Kysely, sql } from 'kysely';

/**
 * Local accounts and user management (ADR-25): password hash (scrypt, encoded with its
 * parameters), disabled state and lockout counters on users; one-time account tokens for the
 * first-admin setup, invitations and password resets. Only SHA-256 of a token is stored.
 * Never edit after release (ADR-4).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    alter table users
      add column password_hash text,
      add column password_changed_at timestamptz,
      add column disabled_at timestamptz,
      add column failed_logins int not null default 0,
      add column locked_until timestamptz`.execute(db);
  await sql`
    alter table users add constraint users_password_only_local
      check (password_hash is null or issuer = 'local')`.execute(db);

  await sql`
    create table account_tokens (
      id uuid primary key default gen_random_uuid(),
      kind text not null check (kind in ('setup','invite','reset')),
      token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
      user_id uuid references users(id) on delete cascade,
      created_by uuid references users(id),
      created_at timestamptz not null default now(),
      expires_at timestamptz not null,
      used_at timestamptz,
      check (expires_at > created_at),
      check ((kind = 'setup') = (user_id is null))
    )`.execute(db);
  await sql`create index account_tokens_user on account_tokens(user_id) where user_id is not null`.execute(
    db,
  );
}

export async function down(): Promise<void> {
  throw new Error('down migrations are not supported');
}
