import { type Kysely, sql } from 'kysely';

/**
 * Working agreement (REQ-1.32): how agents work in SpecHub, per project with a workspace
 * default. Every save is a new version (author, time, note); the current text is the highest
 * version. `project_id` null = workspace default. Projects also get default reviewers that
 * are added when a review is requested without reviewers. Additive; never edit after release
 * (ADR-4).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table working_agreement_versions (
      id uuid primary key default gen_random_uuid(),
      workspace_id uuid not null references workspaces(id),
      project_id uuid references projects(id),
      version int not null check (version >= 1),
      text text not null,
      note text not null default '',
      author_kind text not null check (author_kind in ('human','system')),
      author_user_id uuid references users(id),
      author_label text not null,
      created_at timestamptz not null default now()
    )`.execute(db);
  await sql`create unique index working_agreement_project_version
    on working_agreement_versions(project_id, version) where project_id is not null`.execute(db);
  await sql`create unique index working_agreement_workspace_version
    on working_agreement_versions(workspace_id, version) where project_id is null`.execute(db);

  await sql`alter table projects
    add column default_reviewers uuid[] not null default '{}'`.execute(db);
}

export async function down(): Promise<void> {
  throw new Error('down migrations are not supported');
}
