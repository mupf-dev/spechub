import { type Kysely, sql } from 'kysely';

/**
 * Phase 1 schema: workspaces, users, sessions, projects, members, counters, specs with
 * immutable revisions, requirements, acceptance criteria and the append-only audit log.
 * Never edit after release – add a new migration instead (ADR-4).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`create extension if not exists pgcrypto`.execute(db);

  await sql`
    create table workspaces (
      id uuid primary key default gen_random_uuid(),
      name text not null,
      created_at timestamptz not null default now()
    )`.execute(db);

  await sql`
    create table users (
      id uuid primary key default gen_random_uuid(),
      workspace_id uuid not null references workspaces(id),
      issuer text not null,
      subject text not null,
      email text,
      display_name text not null,
      is_workspace_admin boolean not null default false,
      created_at timestamptz not null default now(),
      last_login_at timestamptz,
      unique (issuer, subject)
    )`.execute(db);

  await sql`
    create table sessions (
      id_hash text primary key,
      user_id uuid not null references users(id) on delete cascade,
      created_at timestamptz not null default now(),
      last_seen_at timestamptz not null default now(),
      expires_at timestamptz not null
    )`.execute(db);

  await sql`
    create table projects (
      id uuid primary key default gen_random_uuid(),
      workspace_id uuid not null references workspaces(id),
      key text not null check (key ~ '^[A-Z][A-Z0-9]{1,15}$'),
      name text not null,
      description text not null default '',
      required_approvals int not null default 1 check (required_approvals between 1 and 10),
      author_may_approve boolean not null default false,
      version int not null default 1,
      created_at timestamptz not null default now(),
      archived_at timestamptz,
      unique (workspace_id, key)
    )`.execute(db);

  await sql`
    create table project_members (
      project_id uuid not null references projects(id) on delete cascade,
      user_id uuid not null references users(id) on delete cascade,
      role text not null check (role in ('admin','maintainer','contributor','reader')),
      primary key (project_id, user_id)
    )`.execute(db);

  await sql`
    create table project_counters (
      project_id uuid not null references projects(id) on delete cascade,
      kind text not null,
      value int not null default 0,
      primary key (project_id, kind)
    )`.execute(db);

  await sql`
    create table specs (
      id uuid primary key default gen_random_uuid(),
      project_id uuid not null references projects(id),
      number int not null,
      title text not null,
      owner_label text not null default '',
      owner_user_id uuid references users(id),
      tags text[] not null default '{}',
      requirement_counter int not null default 0,
      revision_counter int not null default 0,
      archived_at timestamptz,
      version int not null default 1,
      created_at timestamptz not null default now(),
      unique (project_id, number)
    )`.execute(db);

  await sql`
    create table spec_revisions (
      id uuid primary key default gen_random_uuid(),
      spec_id uuid not null references specs(id),
      number int not null,
      status text not null check (status in ('draft','in_review','approved','superseded','rejected')),
      based_on int,
      context text not null default '',
      goals text not null default '',
      non_goals text not null default '',
      constraints text not null default '',
      open_questions text not null default '',
      author_kind text not null check (author_kind in ('human','agent','system')),
      author_user_id uuid references users(id),
      author_agent_id uuid,
      author_label text not null,
      created_at timestamptz not null default now(),
      submitted_at timestamptz,
      decided_at timestamptz,
      approved_at timestamptz,
      approved_by text[] not null default '{}',
      version int not null default 1,
      unique (spec_id, number)
    )`.execute(db);
  await sql`create unique index one_approved_revision on spec_revisions(spec_id) where status = 'approved'`.execute(
    db,
  );

  await sql`
    create table requirement_counters (
      spec_id uuid not null references specs(id),
      requirement_number int not null,
      criterion_counter int not null default 0,
      primary key (spec_id, requirement_number)
    )`.execute(db);

  await sql`
    create table requirements (
      id uuid primary key default gen_random_uuid(),
      revision_id uuid not null references spec_revisions(id) on delete cascade,
      number int not null,
      priority text not null check (priority in ('must','should','could')),
      text text not null,
      position int not null,
      unique (revision_id, number)
    )`.execute(db);

  await sql`
    create table acceptance_criteria (
      id uuid primary key default gen_random_uuid(),
      requirement_id uuid not null references requirements(id) on delete cascade,
      number int not null,
      text text not null,
      position int not null,
      unique (requirement_id, number)
    )`.execute(db);

  // Approved, superseded and rejected revisions are frozen at database level as well.
  await sql`
    create function forbid_frozen_revision_change() returns trigger language plpgsql as $$
    begin
      if old.status in ('approved','superseded','rejected') then
        if tg_op = 'DELETE' then
          raise exception 'revision % is frozen', old.id using errcode = 'P0001';
        end if;
        if (new.context, new.goals, new.non_goals, new.constraints, new.open_questions)
           is distinct from (old.context, old.goals, old.non_goals, old.constraints, old.open_questions)
           or (old.status = 'superseded')
           or (old.status = 'rejected')
           or (old.status = 'approved' and new.status <> 'superseded') then
          raise exception 'revision % is frozen', old.id using errcode = 'P0001';
        end if;
      end if;
      return coalesce(new, old);
    end $$`.execute(db);
  await sql`
    create trigger spec_revisions_frozen before update or delete on spec_revisions
    for each row execute function forbid_frozen_revision_change()`.execute(db);

  await sql`
    create function forbid_frozen_content_change() returns trigger language plpgsql as $$
    declare st text;
    begin
      if tg_table_name = 'requirements' then
        select status into st from spec_revisions where id = coalesce(old.revision_id, new.revision_id);
      else
        select r.status into st from spec_revisions r join requirements q on q.revision_id = r.id
          where q.id = coalesce(old.requirement_id, new.requirement_id);
      end if;
      if st is not null and st not in ('draft') then
        raise exception 'content of a non-draft revision is frozen' using errcode = 'P0001';
      end if;
      return coalesce(new, old);
    end $$`.execute(db);
  for (const t of ['requirements', 'acceptance_criteria']) {
    await sql`
      create trigger ${sql.raw(t + '_frozen')} before insert or update or delete on ${sql.table(t)}
      for each row execute function forbid_frozen_content_change()`.execute(db);
  }

  await sql`
    create table audit_log (
      id bigserial primary key,
      at timestamptz not null default now(),
      project_id uuid,
      actor_kind text not null check (actor_kind in ('human','agent','system')),
      actor_user_id uuid,
      actor_agent_id uuid,
      actor_token_id uuid,
      actor_label text not null,
      action text not null,
      object_type text not null,
      object_id text not null,
      before jsonb,
      after jsonb,
      request_id text,
      prev_hash text,
      hash text not null
    )`.execute(db);
  await sql`create index audit_log_project on audit_log(project_id, at)`.execute(db);
  await sql`create index audit_log_object on audit_log(object_type, object_id)`.execute(db);
  await sql`
    create function forbid_audit_change() returns trigger language plpgsql as $$
    begin
      raise exception 'audit_log is append-only' using errcode = 'P0001';
    end $$`.execute(db);
  await sql`
    create trigger audit_log_append_only before update or delete on audit_log
    for each row execute function forbid_audit_change()`.execute(db);
  await sql`
    create trigger audit_log_no_truncate before truncate on audit_log
    for each statement execute function forbid_audit_change()`.execute(db);
}

export async function down(): Promise<void> {
  throw new Error('down migrations are not supported');
}
