import { type Kysely, sql } from 'kysely';

/**
 * Phase 6 schema (ADR-12): transactional outbox of domain events, per-project webhook
 * subscriptions with their delivery log, and the delivery state of integration adapters.
 * Webhook secrets are stored AES-256-GCM encrypted (key from WEBHOOK_SECRET_KEY), never in
 * plain text. Never edit after release (ADR-4).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table domain_events (
      id uuid primary key default gen_random_uuid(),
      seq bigint generated always as identity unique,
      project_id uuid not null references projects(id) on delete cascade,
      type text not null check (type ~ '^[a-z_]+(\.[a-z_]+)+$'),
      payload jsonb not null,
      created_at timestamptz not null default now(),
      dispatched_at timestamptz
    )`.execute(db);
  await sql`create index domain_events_pending on domain_events(seq) where dispatched_at is null`.execute(
    db,
  );
  await sql`create index domain_events_project on domain_events(project_id, created_at)`.execute(
    db,
  );

  await sql`
    create table webhooks (
      id uuid primary key default gen_random_uuid(),
      project_id uuid not null references projects(id) on delete cascade,
      url text not null check (url ~ '^https?://' and length(url) <= 2000),
      description text not null default '' check (length(description) <= 500),
      events text[] not null check (cardinality(events) >= 1),
      secret_encrypted text not null,
      active boolean not null default true,
      version integer not null default 1,
      created_by uuid not null references users(id),
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    )`.execute(db);
  await sql`create index webhooks_project on webhooks(project_id, created_at)`.execute(db);

  await sql`
    create table webhook_deliveries (
      id uuid primary key default gen_random_uuid(),
      webhook_id uuid not null references webhooks(id) on delete cascade,
      event_id uuid not null references domain_events(id) on delete cascade,
      status text not null default 'pending' check (status in ('pending','succeeded','failed')),
      attempt integer not null default 0,
      response_code integer,
      last_error text,
      duration_ms integer,
      created_at timestamptz not null default now(),
      next_attempt_at timestamptz not null default now(),
      retry_until timestamptz not null default now() + interval '24 hours',
      last_attempt_at timestamptz,
      delivered_at timestamptz,
      unique (webhook_id, event_id)
    )`.execute(db);
  await sql`create index webhook_deliveries_due on webhook_deliveries(next_attempt_at) where status = 'pending'`.execute(
    db,
  );
  await sql`create index webhook_deliveries_webhook on webhook_deliveries(webhook_id, created_at desc)`.execute(
    db,
  );

  await sql`
    create table adapter_deliveries (
      id uuid primary key default gen_random_uuid(),
      adapter_id text not null,
      event_id uuid not null references domain_events(id) on delete cascade,
      status text not null default 'pending' check (status in ('pending','succeeded','failed')),
      attempt integer not null default 0,
      last_error text,
      created_at timestamptz not null default now(),
      next_attempt_at timestamptz not null default now(),
      retry_until timestamptz not null default now() + interval '24 hours',
      delivered_at timestamptz,
      unique (adapter_id, event_id)
    )`.execute(db);
  await sql`create index adapter_deliveries_due on adapter_deliveries(next_attempt_at) where status = 'pending'`.execute(
    db,
  );
}

export async function down(): Promise<void> {
  throw new Error('down migrations are not supported');
}
