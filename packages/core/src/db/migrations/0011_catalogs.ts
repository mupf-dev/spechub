import { type Kysely, sql } from 'kysely';

/**
 * Phase 7, milestone 1 (SPEC-2, ADR-17, ADR-20, ADR-21, ADR-24): workspace roles and catalog
 * settings, compliance catalogs with immutable revisions (groups, controls), approvals with
 * solo-mode override and chat origin, agent catalog scopes, update sources, comment threads on
 * catalog revisions and workspace-level chat decisions and mandates. Additive: phase 1–6 data
 * stays valid. Never edit after release (ADR-4).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  // Workspace settings for catalog approval (REQ-2.14, REQ-2.15) and an ETag version.
  await sql`alter table workspaces
    add column catalog_approval_mode text not null default 'team'
      check (catalog_approval_mode in ('team','solo')),
    add column catalog_required_approvals int not null default 1
      check (catalog_required_approvals between 1 and 10),
    add column catalog_chat_decisions text not null default 'confirm'
      check (catalog_chat_decisions in ('off','confirm','delegation')),
    add column version int not null default 1`.execute(db);
  await sql`alter table workspaces add constraint workspaces_catalog_delegation_solo
    check (catalog_chat_decisions <> 'delegation' or catalog_approval_mode = 'solo')`.execute(db);

  // Workspace roles (ADR-17): granted by workspace admins; agents never hold one.
  await sql`
    create table workspace_roles (
      workspace_id uuid not null references workspaces(id),
      user_id uuid not null references users(id) on delete cascade,
      role text not null check (role in ('compliance_manager')),
      granted_by uuid references users(id),
      granted_at timestamptz not null default now(),
      primary key (user_id, role)
    )`.execute(db);
  await sql`create index workspace_roles_workspace on workspace_roles(workspace_id, role)`.execute(
    db,
  );

  await sql`
    create table catalogs (
      id uuid primary key default gen_random_uuid(),
      workspace_id uuid not null references workspaces(id),
      key text not null check (key ~ '^[A-Z][A-Z0-9]{1,11}$'),
      title text not null check (length(trim(title)) between 1 and 300),
      description text not null default '',
      kind text not null check (kind in ('external','internal')),
      source jsonb not null default '{}'::jsonb,
      revision_counter int not null default 0,
      version int not null default 1,
      created_by_label text not null,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      unique (workspace_id, key)
    )`.execute(db);

  await sql`
    create table catalog_revisions (
      id uuid primary key default gen_random_uuid(),
      catalog_id uuid not null references catalogs(id),
      number int not null,
      status text not null check (status in ('draft','in_review','approved','superseded','rejected')),
      based_on int,
      metadata jsonb not null default '{}'::jsonb,
      oscal_extra jsonb,
      note text,
      author_kind text not null check (author_kind in ('human','agent','system')),
      author_user_id uuid references users(id),
      author_agent_id uuid references agents(id),
      author_label text not null,
      created_at timestamptz not null default now(),
      submitted_at timestamptz,
      decided_at timestamptz,
      approved_at timestamptz,
      approved_by text[] not null default '{}',
      version int not null default 1,
      unique (catalog_id, number)
    )`.execute(db);
  await sql`create unique index one_approved_catalog_revision on catalog_revisions(catalog_id)
    where status = 'approved'`.execute(db);

  // Content of a revision; IDs unique per revision (AC-2.1.1). `position` orders siblings.
  await sql`
    create table catalog_groups (
      id uuid primary key default gen_random_uuid(),
      revision_id uuid not null references catalog_revisions(id) on delete cascade,
      group_id text not null,
      parent_id text,
      class text,
      title text not null,
      position int not null,
      extra jsonb,
      unique (revision_id, group_id)
    )`.execute(db);
  await sql`
    create table catalog_controls (
      id uuid primary key default gen_random_uuid(),
      revision_id uuid not null references catalog_revisions(id) on delete cascade,
      control_id text not null,
      group_id text,
      parent_control_id text,
      label text,
      class text,
      title text not null,
      statement text not null default '',
      guidance text not null default '',
      props jsonb not null default '[]'::jsonb,
      links jsonb not null default '[]'::jsonb,
      withdrawn boolean not null default false,
      alt_id text,
      position int not null,
      extra jsonb,
      search_tsv tsvector generated always as (
        setweight(to_tsvector('simple', coalesce(label, '') || ' ' || control_id), 'A') ||
        setweight(to_tsvector('simple', title), 'A') ||
        setweight(to_tsvector('simple', statement), 'B')
      ) stored,
      unique (revision_id, control_id)
    )`.execute(db);
  await sql`create index catalog_controls_search on catalog_controls using gin (search_tsv)`.execute(
    db,
  );

  await sql`
    create table catalog_revision_approvals (
      revision_id uuid not null references catalog_revisions(id),
      user_id uuid not null references users(id),
      approved_at timestamptz not null default now(),
      override boolean not null default false,
      override_reason text,
      open_points jsonb,
      via_chat jsonb,
      primary key (revision_id, user_id),
      check ((override and override_reason is not null) or (not override and override_reason is null))
    )`.execute(db);

  // Agent catalog scopes (REQ-2.16): catalog_id null = all catalogs of the workspace.
  await sql`
    create table agent_catalog_scopes (
      agent_id uuid not null references agents(id),
      catalog_id uuid references catalogs(id),
      scope text not null check (scope in ('read','propose')),
      unique nulls not distinct (agent_id, catalog_id)
    )`.execute(db);

  // Update sources (REQ-2.8), maintained by the OSCAL/update module.
  await sql`
    create table catalog_update_sources (
      catalog_id uuid primary key references catalogs(id),
      kind text not null check (kind in ('url')),
      url text not null,
      format text not null check (format in ('oscal-json')),
      check_interval text not null check (check_interval in ('daily','weekly')),
      last_checked_at timestamptz,
      last_sha256 text,
      last_status text,
      version int not null default 1,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    )`.execute(db);

  // Comment threads gain the target `catalog_revision` (anchors catalog, group, control).
  await sql`alter table comment_threads
    alter column project_id drop not null,
    alter column revision_id drop not null,
    add column catalog_revision_id uuid references catalog_revisions(id)`.execute(db);
  await sql`alter table comment_threads drop constraint if exists comment_threads_anchor_kind_check`.execute(
    db,
  );
  await sql`alter table comment_threads add constraint comment_threads_target check (
    (revision_id is not null and project_id is not null and catalog_revision_id is null
      and anchor_kind in ('section','requirement','criterion'))
    or (revision_id is null and project_id is null and catalog_revision_id is not null
      and anchor_kind in ('catalog','group','control')))`.execute(db);
  await sql`create index comment_threads_catalog_revision on comment_threads(catalog_revision_id)
    where catalog_revision_id is not null`.execute(db);

  // Chat decisions and mandates at workspace level (catalogs, REQ-2.15): project_id nullable,
  // workspace_id always set, action `catalog.approve` only without project.
  for (const table of ['chat_decisions', 'agent_mandates']) {
    await sql`alter table ${sql.table(table)}
      add column workspace_id uuid references workspaces(id),
      alter column project_id drop not null`.execute(db);
    await sql`update ${sql.table(table)} t set workspace_id = p.workspace_id
      from projects p where p.id = t.project_id`.execute(db);
    await sql`alter table ${sql.table(table)} alter column workspace_id set not null`.execute(db);
  }
  await sql`alter table chat_decisions drop constraint if exists chat_decisions_action_check`.execute(
    db,
  );
  await sql`alter table chat_decisions add constraint chat_decisions_action_check check (
    (project_id is not null and action in ('approve_revision','accept_decision','reject_decision',
      'resolve_thread','answer_question'))
    or (project_id is null and action in ('catalog.approve')))`.execute(db);
  await sql`alter table agent_mandates drop constraint if exists agent_mandates_actions_check`.execute(
    db,
  );
  await sql`alter table agent_mandates add constraint agent_mandates_actions_check check (
    cardinality(actions) >= 1 and (
      (project_id is not null and actions <@ array['approve_revision','accept_decision',
        'reject_decision','resolve_thread','answer_question']::text[])
      or (project_id is null and actions <@ array['catalog.approve']::text[])))`.execute(db);
  await sql`create index chat_decisions_workspace on chat_decisions(workspace_id, created_at)
    where project_id is null`.execute(db);
  await sql`create index agent_mandates_workspace on agent_mandates(workspace_id, user_id, agent_id)
    where project_id is null`.execute(db);
}

export async function down(): Promise<void> {
  throw new Error('down migrations are not supported');
}
