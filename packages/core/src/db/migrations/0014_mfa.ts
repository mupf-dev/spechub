import { type Kysely, sql } from 'kysely';

/**
 * Second factor for local accounts (REQ-1.33, ADR-34): TOTP secrets (encrypted at rest),
 * WebAuthn passkeys, hashed recovery codes, short-lived challenges for the second sign-in step,
 * the forced enrolment and passkey ceremonies, the workspace setting `mfa_required` and the time
 * of the last authentication per session (re-authentication within 5 minutes).
 * Never edit after release (ADR-4).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    alter table workspaces add column mfa_required text not null default 'off'
      check (mfa_required in ('off','admins','all'))`.execute(db);
  await sql`
    alter table sessions add column authenticated_at timestamptz not null default now()`.execute(
    db,
  );

  await sql`
    create table user_totp (
      user_id uuid primary key references users(id) on delete cascade,
      secret_encrypted text not null,
      confirmed_at timestamptz,
      last_used_step bigint not null default 0,
      created_at timestamptz not null default now()
    )`.execute(db);

  await sql`
    create table user_passkeys (
      id uuid primary key default gen_random_uuid(),
      user_id uuid not null references users(id) on delete cascade,
      credential_id text not null unique
        check (credential_id ~ '^[A-Za-z0-9_-]+$' and length(credential_id) <= 1400),
      public_key bytea not null,
      counter bigint not null default 0,
      transports text[] not null default '{}',
      name text not null check (length(trim(name)) between 1 and 100),
      device_type text not null check (device_type in ('singleDevice','multiDevice')),
      backed_up boolean not null default false,
      aaguid text,
      created_at timestamptz not null default now(),
      last_used_at timestamptz
    )`.execute(db);
  await sql`create index user_passkeys_user on user_passkeys(user_id, created_at)`.execute(db);

  await sql`
    create table user_recovery_codes (
      id uuid primary key default gen_random_uuid(),
      user_id uuid not null references users(id) on delete cascade,
      code_hash text not null check (code_hash ~ '^[0-9a-f]{64}$'),
      created_at timestamptz not null default now(),
      used_at timestamptz,
      unique (user_id, code_hash)
    )`.execute(db);

  await sql`
    create table mfa_challenges (
      id uuid primary key default gen_random_uuid(),
      user_id uuid not null references users(id) on delete cascade,
      purpose text not null check (purpose in ('login','enrol','passkey_register','reauth')),
      token_hash text unique check (token_hash ~ '^[0-9a-f]{64}$'),
      webauthn_challenge text,
      attempts int not null default 0,
      created_at timestamptz not null default now(),
      expires_at timestamptz not null,
      check (expires_at > created_at),
      check ((purpose in ('login','enrol')) = (token_hash is not null))
    )`.execute(db);
  await sql`create index mfa_challenges_user on mfa_challenges(user_id, purpose)`.execute(db);
}

export async function down(): Promise<void> {
  throw new Error('down migrations are not supported');
}
