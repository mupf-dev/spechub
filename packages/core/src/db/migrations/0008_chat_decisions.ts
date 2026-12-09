import { type Kysely, sql } from 'kysely';

/**
 * Chat decisions (REQ-1.29, ADR-21): per-project setting `chat_decisions`, mandates humans
 * grant to agents (delegation, solo mode only) and the recorded decisions themselves. Approvals
 * and decided decisions keep the chat origin (agent, token, quote) for display; the audit entry
 * carries it as well. Never edit after release (ADR-4).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table projects add column chat_decisions text not null default 'confirm'
    check (chat_decisions in ('off','confirm','delegation'))`.execute(db);
  // Delegation is only allowed in solo mode (ADR-21); enforced by the service with a hint and
  // by the database as a safety net.
  await sql`alter table projects add constraint projects_chat_delegation_solo
    check (chat_decisions <> 'delegation' or approval_mode = 'solo')`.execute(db);

  await sql`
    create table agent_mandates (
      id uuid primary key default gen_random_uuid(),
      project_id uuid not null references projects(id) on delete cascade,
      user_id uuid not null references users(id),
      agent_id uuid not null references agents(id),
      actions text[] not null check (
        cardinality(actions) >= 1 and actions <@ array['approve_revision','accept_decision',
          'reject_decision','resolve_thread','answer_question']::text[]),
      created_at timestamptz not null default now(),
      expires_at timestamptz not null,
      revoked_at timestamptz,
      revoked_by uuid references users(id),
      check (expires_at > created_at),
      check (expires_at <= created_at + interval '30 days 1 minute')
    )`.execute(db);
  await sql`create index agent_mandates_lookup on agent_mandates(project_id, user_id, agent_id)`.execute(
    db,
  );
  await sql`create index agent_mandates_user on agent_mandates(user_id, created_at)`.execute(db);

  await sql`
    create table chat_decisions (
      id uuid primary key default gen_random_uuid(),
      project_id uuid not null references projects(id) on delete cascade,
      user_id uuid not null references users(id),
      agent_id uuid not null references agents(id),
      token_id uuid not null,
      mandate_id uuid references agent_mandates(id),
      mode text not null check (mode in ('confirm','delegation')),
      action text not null check (action in ('approve_revision','accept_decision',
        'reject_decision','resolve_thread','answer_question')),
      target jsonb not null,
      payload jsonb not null default '{}'::jsonb,
      quote text not null check (length(trim(quote)) between 1 and 4000),
      status text not null default 'pending'
        check (status in ('pending','confirmed','discarded','applied')),
      created_at timestamptz not null default now(),
      decided_at timestamptz,
      check ((status = 'pending') = (decided_at is null))
    )`.execute(db);
  await sql`create index chat_decisions_user on chat_decisions(user_id, status, created_at)`.execute(
    db,
  );
  await sql`create index chat_decisions_project on chat_decisions(project_id, created_at)`.execute(
    db,
  );

  // Chat origin of an approval / of a decided decision ({chatDecisionId, mode, agentId,
  // agentLabel, tokenId, quote, recordedAt}); null when decided directly in SpecHub.
  await sql`alter table revision_approvals add column via_chat jsonb`.execute(db);
  await sql`alter table decisions add column decided_via_chat jsonb`.execute(db);
}

export async function down(): Promise<void> {
  throw new Error('down migrations are not supported');
}
