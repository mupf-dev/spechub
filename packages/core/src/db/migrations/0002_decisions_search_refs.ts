import { type Kysely, sql } from 'kysely';

/**
 * Phase 2 schema: decisions (ADRs) with options and links by key, external references
 * (ADR-12) and full-text search (ADR-4).
 *
 * Search: generated `tsvector` columns (`simple` configuration) with GIN indexes on
 * requirements, acceptance criteria and decisions; for whole spec revisions a search
 * document table `spec_search` (one row per revision: title, sections, requirement and
 * criterion text) kept current by triggers, because a generated column cannot read other
 * tables. Never edit after release – add a new migration instead (ADR-4).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table decisions (
      id uuid primary key default gen_random_uuid(),
      project_id uuid not null references projects(id),
      number int not null,
      title text not null,
      status text not null check (status in ('proposed','accepted','rejected','superseded')),
      scope text not null check (scope in ('project','spec')),
      context text not null default '',
      options jsonb not null default '[]',
      decision text not null default '',
      consequences text not null default '',
      specs text[] not null default '{}',
      requirements text[] not null default '{}',
      decider_label text,
      decider_user_id uuid references users(id),
      decided_at timestamptz,
      decision_date text not null check (decision_date ~ '^\\d{4}-\\d{2}-\\d{2}$'),
      origin_kind text not null check (origin_kind in ('human','agent','system')),
      origin_actor text not null,
      origin_task text,
      origin_user_id uuid references users(id),
      origin_agent_id uuid,
      supersedes int,
      superseded_by int,
      rejection_reason text,
      version int not null default 1,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      search_tsv tsvector generated always as (
        setweight(to_tsvector('simple', title), 'A') ||
        setweight(to_tsvector('simple', decision), 'B') ||
        setweight(to_tsvector('simple', context || ' ' || consequences), 'C') ||
        setweight(jsonb_to_tsvector('simple', options, '["string"]'), 'D')
      ) stored,
      unique (project_id, number)
    )`.execute(db);
  await sql`create index decisions_search on decisions using gin (search_tsv)`.execute(db);
  await sql`create index decisions_specs on decisions using gin (specs)`.execute(db);
  await sql`create index decisions_requirements on decisions using gin (requirements)`.execute(db);

  await sql`
    create table external_refs (
      id uuid primary key default gen_random_uuid(),
      project_id uuid not null references projects(id),
      spec_id uuid references specs(id),
      system text not null,
      type text not null,
      url text not null check (url ~* '^https?://'),
      external_id text,
      created_by_kind text not null check (created_by_kind in ('human','agent','system')),
      created_by_user_id uuid references users(id),
      created_by_agent_id uuid,
      created_by_label text not null,
      created_at timestamptz not null default now()
    )`.execute(db);
  await sql`create index external_refs_spec on external_refs(spec_id)`.execute(db);

  // Per-row search vectors for requirement hits (a word only in a criterion finds both the
  // requirement and its spec).
  await sql`
    alter table requirements add column search_tsv tsvector
      generated always as (to_tsvector('simple', text)) stored`.execute(db);
  await sql`create index requirements_search on requirements using gin (search_tsv)`.execute(db);
  await sql`
    alter table acceptance_criteria add column search_tsv tsvector
      generated always as (to_tsvector('simple', text)) stored`.execute(db);
  await sql`create index acceptance_criteria_search on acceptance_criteria using gin (search_tsv)`.execute(
    db,
  );

  // Search document per spec revision.
  await sql`
    create table spec_search (
      revision_id uuid primary key references spec_revisions(id) on delete cascade,
      spec_id uuid not null references specs(id),
      tsv tsvector not null
    )`.execute(db);
  await sql`create index spec_search_tsv on spec_search using gin (tsv)`.execute(db);
  await sql`
    create function refresh_spec_search(rev uuid) returns void language sql as $$
      insert into spec_search (revision_id, spec_id, tsv)
      select r.id, r.spec_id,
        setweight(to_tsvector('simple', s.title), 'A') ||
        setweight(to_tsvector('simple', coalesce(
          (select string_agg(q.text, ' ') from requirements q where q.revision_id = r.id), '')), 'B') ||
        setweight(to_tsvector('simple', coalesce(
          (select string_agg(a.text, ' ') from acceptance_criteria a
             join requirements q on q.id = a.requirement_id where q.revision_id = r.id), '')), 'B') ||
        setweight(to_tsvector('simple', concat_ws(' ', r.context, r.goals, r.non_goals,
          r.constraints, r.open_questions)), 'C')
      from spec_revisions r join specs s on s.id = r.spec_id
      where r.id = rev
      on conflict (revision_id) do update set tsv = excluded.tsv
    $$`.execute(db);

  await sql`
    create function spec_search_on_revision() returns trigger language plpgsql as $$
    begin
      perform refresh_spec_search(new.id);
      return null;
    end $$`.execute(db);
  await sql`
    create trigger spec_revisions_search after insert or update of context, goals, non_goals,
      constraints, open_questions on spec_revisions
    for each row execute function spec_search_on_revision()`.execute(db);

  await sql`
    create function spec_search_on_requirement() returns trigger language plpgsql as $$
    begin
      perform refresh_spec_search(coalesce(new.revision_id, old.revision_id));
      return null;
    end $$`.execute(db);
  await sql`
    create trigger requirements_search_doc after insert or update or delete on requirements
    for each row execute function spec_search_on_requirement()`.execute(db);

  await sql`
    create function spec_search_on_criterion() returns trigger language plpgsql as $$
    declare rev uuid;
    begin
      select revision_id into rev from requirements
        where id = coalesce(new.requirement_id, old.requirement_id);
      if rev is not null then
        perform refresh_spec_search(rev);
      end if;
      return null;
    end $$`.execute(db);
  await sql`
    create trigger acceptance_criteria_search_doc after insert or update or delete on acceptance_criteria
    for each row execute function spec_search_on_criterion()`.execute(db);

  await sql`
    create function spec_search_on_spec() returns trigger language plpgsql as $$
    begin
      perform refresh_spec_search(r.id) from spec_revisions r where r.spec_id = new.id;
      return null;
    end $$`.execute(db);
  await sql`
    create trigger specs_search_doc after update of title on specs
    for each row execute function spec_search_on_spec()`.execute(db);

  await sql`select refresh_spec_search(id) from spec_revisions`.execute(db);
}

export async function down(): Promise<void> {
  throw new Error('down migrations are not supported');
}
