import { type Kysely, sql } from 'kysely';

/**
 * Phase 5 schema: agents (workspace level), their scope per project and their bearer tokens
 * (ADR-6). Only SHA-256 of the token secret is stored; the 8-character prefix is the lookup
 * key. Agents are never deleted (audit entries reference them), only disabled.
 * Never edit after release (ADR-4).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table agents (
      id uuid primary key default gen_random_uuid(),
      workspace_id uuid not null references workspaces(id),
      name text not null check (length(trim(name)) between 1 and 100),
      description text not null default '',
      created_by uuid not null references users(id),
      created_at timestamptz not null default now(),
      disabled_at timestamptz
    )`.execute(db);
  await sql`create index agents_workspace on agents(workspace_id, name)`.execute(db);

  await sql`
    create table agent_project_scopes (
      agent_id uuid not null references agents(id),
      project_id uuid not null references projects(id) on delete cascade,
      scope text not null check (scope in ('read','propose')),
      primary key (agent_id, project_id)
    )`.execute(db);
  await sql`create index agent_project_scopes_project on agent_project_scopes(project_id)`.execute(
    db,
  );

  await sql`
    create table agent_tokens (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null references agents(id),
      prefix text not null unique check (prefix ~ '^[a-z2-7]{8}$'),
      secret_hash text not null check (secret_hash ~ '^[0-9a-f]{64}$'),
      name text not null check (length(trim(name)) between 1 and 100),
      created_by uuid not null references users(id),
      created_at timestamptz not null default now(),
      expires_at timestamptz not null,
      last_used_at timestamptz,
      revoked_at timestamptz,
      check (expires_at > created_at),
      check (expires_at <= created_at + interval '366 days')
    )`.execute(db);
  await sql`create index agent_tokens_agent on agent_tokens(agent_id, created_at)`.execute(db);
}

export async function down(): Promise<void> {
  throw new Error('down migrations are not supported');
}
