import { type Kysely, sql } from 'kysely';

/**
 * Phase 3 schema: review requests with reviewers, approvals per user (replacing the
 * display-name list `spec_revisions.approved_by` as source of truth; the column stays as
 * derived display names for export compatibility), anchored comment threads, questions with
 * follow-ups, and indexes for audit filtering. Never edit after release (ADR-4).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table review_requests (
      id uuid primary key default gen_random_uuid(),
      revision_id uuid not null references spec_revisions(id),
      requested_by_kind text not null check (requested_by_kind in ('human','agent','system')),
      requested_by_user_id uuid references users(id),
      requested_by_agent_id uuid,
      requested_by_label text not null,
      requested_at timestamptz not null default now(),
      closed_at timestamptz,
      closed_reason text check (closed_reason in ('withdrawn','approved','rejected'))
    )`.execute(db);
  // At most one open review request per revision.
  await sql`create unique index review_requests_one_open on review_requests(revision_id) where closed_at is null`.execute(
    db,
  );

  await sql`
    create table review_reviewers (
      review_id uuid not null references review_requests(id) on delete cascade,
      user_id uuid not null references users(id),
      primary key (review_id, user_id)
    )`.execute(db);
  await sql`create index review_reviewers_user on review_reviewers(user_id)`.execute(db);

  await sql`
    create table revision_approvals (
      revision_id uuid not null references spec_revisions(id),
      user_id uuid not null references users(id),
      approved_at timestamptz not null default now(),
      primary key (revision_id, user_id)
    )`.execute(db);

  await sql`
    create table comment_threads (
      id uuid primary key default gen_random_uuid(),
      project_id uuid not null references projects(id),
      revision_id uuid not null references spec_revisions(id),
      anchor_kind text not null check (anchor_kind in ('section','requirement','criterion')),
      anchor_key text not null,
      resolved_at timestamptz,
      resolved_by_label text,
      resolved_by_user_id uuid references users(id),
      resolved_by_agent_id uuid,
      created_at timestamptz not null default now()
    )`.execute(db);
  await sql`create index comment_threads_revision on comment_threads(revision_id)`.execute(db);

  await sql`
    create table comments (
      id uuid primary key default gen_random_uuid(),
      thread_id uuid not null references comment_threads(id),
      parent_id uuid references comments(id),
      body text not null,
      author_kind text not null check (author_kind in ('human','agent','system')),
      author_user_id uuid references users(id),
      author_agent_id uuid,
      author_label text not null,
      created_at timestamptz not null default now(),
      edited_at timestamptz,
      version int not null default 1
    )`.execute(db);
  await sql`create index comments_thread on comments(thread_id, created_at)`.execute(db);

  await sql`
    create table questions (
      id uuid primary key default gen_random_uuid(),
      project_id uuid not null references projects(id),
      spec_id uuid references specs(id),
      task_key text,
      anchor_kind text check (anchor_kind in ('section','requirement','criterion')),
      anchor_key text,
      text text not null,
      blocking boolean not null default false,
      status text not null check (status in ('open','answered')),
      asked_by_kind text not null check (asked_by_kind in ('human','agent','system')),
      asked_by_user_id uuid references users(id),
      asked_by_agent_id uuid,
      asked_by_label text not null,
      asked_at timestamptz not null default now(),
      answer text,
      answered_by_label text,
      answered_by_user_id uuid references users(id),
      answered_at timestamptz,
      follow_ups jsonb not null default '[]',
      version int not null default 1,
      check ((spec_id is null) <> (task_key is null)),
      check ((anchor_kind is null) = (anchor_key is null)),
      check (anchor_kind is null or spec_id is not null)
    )`.execute(db);
  await sql`create index questions_spec on questions(spec_id, status)`.execute(db);
  await sql`create index questions_project on questions(project_id, status)`.execute(db);

  // Audit listing per project with id cursors, and filters by actor.
  await sql`create index audit_log_project_id on audit_log(project_id, id)`.execute(db);
  await sql`create index audit_log_actor_user on audit_log(actor_user_id) where actor_user_id is not null`.execute(
    db,
  );
  await sql`create index audit_log_actor_agent on audit_log(actor_agent_id) where actor_agent_id is not null`.execute(
    db,
  );
}

export async function down(): Promise<void> {
  throw new Error('down migrations are not supported');
}
