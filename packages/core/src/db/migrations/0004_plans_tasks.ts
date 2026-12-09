import { type Kysely, sql } from 'kysely';

/**
 * Phase 4 schema: plans bound to an approved spec revision, tasks with requirement and
 * criterion links (text arrays of stable keys, ADR-7), dependencies (link table, same plan),
 * assignee, notes, stale state with the stored change set (ADR-15), evidence, external
 * references on tasks (ADR-12) and a task search vector (ADR-4). Plan and task numbers come
 * from the project counters `plan` and `task`. Never edit after release (ADR-4).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table plans (
      id uuid primary key default gen_random_uuid(),
      project_id uuid not null references projects(id),
      spec_id uuid not null references specs(id),
      number int not null,
      title text not null,
      approach text not null default '',
      revision int not null,
      stale boolean not null default false,
      stale_since timestamptz,
      created_by_kind text not null check (created_by_kind in ('human','agent','system')),
      created_by_user_id uuid references users(id),
      created_by_agent_id uuid,
      created_by_label text not null,
      version int not null default 1,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      unique (project_id, number),
      check (stale = (stale_since is not null))
    )`.execute(db);
  await sql`create index plans_spec on plans(spec_id, revision)`.execute(db);

  await sql`
    create table tasks (
      id uuid primary key default gen_random_uuid(),
      project_id uuid not null references projects(id),
      plan_id uuid not null references plans(id),
      number int not null,
      title text not null,
      description text not null default '',
      requirements text[] not null default '{}',
      criteria text[] not null default '{}',
      status text not null default 'todo'
        check (status in ('todo','in_progress','blocked','in_review','done')),
      assignee_kind text check (assignee_kind in ('human','agent')),
      assignee_id uuid,
      assignee_label text,
      notes text not null default '',
      revision int not null,
      stale boolean not null default false,
      stale_since timestamptz,
      stale_changes jsonb not null default '[]',
      created_by_kind text not null check (created_by_kind in ('human','agent','system')),
      created_by_user_id uuid references users(id),
      created_by_agent_id uuid,
      created_by_label text not null,
      version int not null default 1,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      search_tsv tsvector generated always as (
        setweight(to_tsvector('simple', title), 'A') ||
        setweight(to_tsvector('simple', description), 'B') ||
        setweight(to_tsvector('simple', notes), 'C')
      ) stored,
      unique (project_id, number),
      check ((assignee_kind is null) = (assignee_id is null)),
      check ((assignee_kind is null) = (assignee_label is null)),
      check (stale = (stale_since is not null))
    )`.execute(db);
  await sql`create index tasks_plan on tasks(plan_id, number)`.execute(db);
  await sql`create index tasks_requirements on tasks using gin (requirements)`.execute(db);
  await sql`create index tasks_criteria on tasks using gin (criteria)`.execute(db);
  await sql`create index tasks_assignee on tasks(assignee_id) where assignee_id is not null`.execute(
    db,
  );
  await sql`create index tasks_search on tasks using gin (search_tsv)`.execute(db);

  await sql`
    create table task_dependencies (
      task_id uuid not null references tasks(id) on delete cascade,
      depends_on_id uuid not null references tasks(id) on delete cascade,
      primary key (task_id, depends_on_id),
      check (task_id <> depends_on_id)
    )`.execute(db);
  await sql`create index task_dependencies_reverse on task_dependencies(depends_on_id)`.execute(db);

  await sql`
    create table task_evidence (
      id uuid primary key default gen_random_uuid(),
      task_id uuid not null references tasks(id) on delete cascade,
      type text not null check (type in ('pr','commit','test_run','other')),
      url text not null check (url ~* '^https?://'),
      label text,
      added_by_kind text not null check (added_by_kind in ('human','agent','system')),
      added_by_user_id uuid references users(id),
      added_by_agent_id uuid,
      added_by_label text not null,
      added_at timestamptz not null default now()
    )`.execute(db);
  await sql`create index task_evidence_task on task_evidence(task_id, added_at)`.execute(db);

  // External references may now target a task instead of a spec (exactly one of both).
  await sql`alter table external_refs add column task_id uuid references tasks(id) on delete cascade`.execute(
    db,
  );
  await sql`alter table external_refs add constraint external_refs_one_target
    check (num_nonnulls(spec_id, task_id) = 1)`.execute(db);
  await sql`create index external_refs_task on external_refs(task_id)`.execute(db);
}

export async function down(): Promise<void> {
  throw new Error('down migrations are not supported');
}
