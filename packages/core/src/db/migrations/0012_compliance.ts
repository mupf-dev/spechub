import { type Kysely, sql } from 'kysely';

/**
 * Phase 7, milestone 2 (SPEC-2 REQ-2.3–2.6, 2.10–2.13, ADR-22, ADR-23): catalog subscriptions
 * of projects pinned to approved revisions, applicability per subscribed control (scope,
 * requirement mapping, deviations with owner, deadline, state and approvals, stale marking),
 * mapping proposals, project settings for deviations and the chat decision action
 * `deviation.approve`. Additive: phase 1–6 data stays valid. Never edit after release (ADR-4).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table projects
    add column deviation_approval text not null default 'maintainer'
      check (deviation_approval in ('maintainer','compliance_manager','both')),
    add column deviation_reminder_days int not null default 14
      check (deviation_reminder_days between 1 and 180)`.execute(db);

  // One subscription per project and catalog, pinned to an approved revision (REQ-2.3).
  await sql`
    create table catalog_subscriptions (
      id uuid primary key default gen_random_uuid(),
      project_id uuid not null references projects(id),
      catalog_id uuid not null references catalogs(id),
      revision_id uuid not null references catalog_revisions(id),
      selection jsonb not null default '{"all":true}'::jsonb,
      version int not null default 1,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      unique (project_id, catalog_id)
    )`.execute(db);
  await sql`create index catalog_subscriptions_catalog on catalog_subscriptions(catalog_id)`.execute(
    db,
  );

  // Applicability per project and control (REQ-2.4, REQ-2.12, REQ-2.13). Rows of removed
  // subscriptions stay archived for the audit and the SoA history.
  await sql`
    create table control_applicability (
      id uuid primary key default gen_random_uuid(),
      project_id uuid not null references projects(id),
      catalog_id uuid not null references catalogs(id),
      control_id text not null,
      status text not null check (status in ('applicable','not_applicable','deviation')),
      scope text check (scope in ('requirements','project')),
      requirements text[] not null default '{}',
      justification text not null default '',
      decision text,
      deviation_owner uuid references users(id),
      deviation_deadline date,
      follow_up_task text,
      deviation_state text check (deviation_state in ('proposed','approved','overdue','closed')),
      deviation_approvals jsonb not null default '[]'::jsonb,
      approved_by text[] not null default '{}',
      approved_at timestamptz,
      reminded_at timestamptz,
      stale boolean not null default false,
      stale_since timestamptz,
      stale_changes jsonb not null default '[]'::jsonb,
      archived_at timestamptz,
      updated_by_label text not null,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      version int not null default 1,
      check (status = 'applicable' or scope is null or status = 'deviation'),
      check (status <> 'not_applicable' or cardinality(requirements) = 0),
      check (status <> 'deviation' or (deviation_owner is not null and deviation_deadline is not null
        and deviation_state in ('proposed','approved','overdue'))),
      check (status = 'deviation' or deviation_state is null or deviation_state = 'closed')
    )`.execute(db);
  await sql`create unique index control_applicability_active
    on control_applicability(project_id, catalog_id, control_id) where archived_at is null`.execute(
    db,
  );
  await sql`create index control_applicability_requirements
    on control_applicability using gin (requirements) where archived_at is null`.execute(db);
  // The daily deviation job (ADR-23) scans open deviations by deadline.
  await sql`create index control_applicability_deviations
    on control_applicability(deviation_deadline, deviation_state)
    where status = 'deviation' and archived_at is null`.execute(db);

  // Proposed applicability decisions (propose_mapping, REQ-2.16).
  await sql`
    create table applicability_proposals (
      id uuid primary key default gen_random_uuid(),
      project_id uuid not null references projects(id),
      catalog_id uuid not null references catalogs(id),
      control_id text not null,
      proposed jsonb not null,
      note text not null default '',
      state text not null default 'open' check (state in ('open','accepted','rejected')),
      proposed_by_kind text not null check (proposed_by_kind in ('human','agent')),
      proposed_by_user_id uuid references users(id),
      proposed_by_agent_id uuid references agents(id),
      proposed_by_label text not null,
      created_at timestamptz not null default now(),
      decided_at timestamptz,
      decided_by_label text,
      reason text,
      version int not null default 1
    )`.execute(db);
  await sql`create index applicability_proposals_project
    on applicability_proposals(project_id, state, created_at)`.execute(db);

  // Chat decisions and mandates: deviation approvals in projects (REQ-2.15).
  await sql`alter table chat_decisions drop constraint if exists chat_decisions_action_check`.execute(
    db,
  );
  await sql`alter table chat_decisions add constraint chat_decisions_action_check check (
    (project_id is not null and action in ('approve_revision','accept_decision','reject_decision',
      'resolve_thread','answer_question','deviation.approve'))
    or (project_id is null and action in ('catalog.approve')))`.execute(db);
  await sql`alter table agent_mandates drop constraint if exists agent_mandates_actions_check`.execute(
    db,
  );
  await sql`alter table agent_mandates add constraint agent_mandates_actions_check check (
    cardinality(actions) >= 1 and (
      (project_id is not null and actions <@ array['approve_revision','accept_decision',
        'reject_decision','resolve_thread','answer_question','deviation.approve']::text[])
      or (project_id is null and actions <@ array['catalog.approve']::text[])))`.execute(db);
}

export async function down(): Promise<void> {
  throw new Error('down migrations are not supported');
}
