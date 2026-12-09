import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { Db } from '../db/index.ts';
import type { DomainEventRow } from '../db/types.ts';
import type { AdapterRegistry } from './adapter.ts';
import type { DomainEvent, StoredEventPayload } from './events.ts';
import { postJson } from './http.ts';
import { decryptSecret, integrationSettings, signWebhook } from './secrets.ts';

/**
 * Outbox worker (ADR-12). Runs in the app process on an interval; several app instances may
 * run it concurrently (`FOR UPDATE SKIP LOCKED`).
 *
 * 1. Dispatch: undispatched events are fanned out into `webhook_deliveries` (active webhooks of
 *    the project subscribed to the type) and `adapter_deliveries` (registered adapters).
 * 2. Delivery: due deliveries are claimed with a lease (next_attempt_at moved forward), sent
 *    outside any transaction, and the outcome recorded. Failures are retried with exponential
 *    backoff until `retry_until` (24 h after creation or manual redelivery): at least once.
 */
export type OutboxOptions = {
  adapters?: AdapterRegistry | undefined;
  /** Base of the exponential backoff (default 10 s: 10 s, 20 s, 40 s, … capped at 6 h). */
  retryBaseMs?: number | undefined;
  /** Upper bound of one backoff step (default 6 h). */
  retryMaxMs?: number | undefined;
  /** Request timeout (default 10 s). */
  timeoutMs?: number | undefined;
  /** Deliveries claimed per round (default 20). */
  batchSize?: number | undefined;
  log?: OutboxLog | undefined;
};

export type OutboxLog = (
  level: 'info' | 'warn' | 'error',
  msg: string,
  extra?: Record<string, unknown>,
) => void;

const DEFAULTS = {
  retryBaseMs: 10_000,
  retryMaxMs: 6 * 60 * 60 * 1000,
  timeoutMs: 10_000,
  batchSize: 20,
};

/** Events fanned out per dispatch transaction. */
const DISPATCH_BATCH = 200;

/** Lease while a delivery is in flight; a crashed worker's claims become due again after it. */
const LEASE_MS = 60_000;

export function backoffMs(attempt: number, base: number, max: number): number {
  return Math.min(max, base * 2 ** Math.max(0, attempt - 1));
}

export function toDomainEvent(
  row: Pick<DomainEventRow, 'id' | 'type' | 'payload' | 'created_at'>,
): DomainEvent {
  const p = row.payload as StoredEventPayload;
  return {
    id: row.id,
    type: row.type as DomainEvent['type'],
    createdAt: row.created_at.toISOString(),
    project: p.project,
    actor: p.actor,
    data: p.data,
  };
}

/** Fans undispatched events out to webhooks and adapters. Returns the number of events. */
export async function dispatchEvents(db: Db, opts: OutboxOptions = {}): Promise<number> {
  const adapterIds = opts.adapters?.ids() ?? [];
  return db.transaction().execute(async (trx) => {
    const events = await trx
      .selectFrom('domain_events')
      .select(['id', 'project_id', 'type'])
      .where('dispatched_at', 'is', null)
      .orderBy('seq')
      .limit(DISPATCH_BATCH)
      .forUpdate()
      .skipLocked()
      .execute();
    if (events.length === 0) return 0;
    const ids = events.map((e) => e.id);
    await sql`
      insert into webhook_deliveries (webhook_id, event_id)
      select w.id, e.id
        from domain_events e
        join webhooks w on w.project_id = e.project_id and w.active and e.type = any(w.events)
       where e.id = any(${ids}::uuid[])
      on conflict (webhook_id, event_id) do nothing`.execute(trx);
    if (adapterIds.length > 0) {
      await sql`
        insert into adapter_deliveries (adapter_id, event_id)
        select a.id, e.id from unnest(${adapterIds}::text[]) as a(id) cross join unnest(${ids}::uuid[]) as e(id)
        on conflict (adapter_id, event_id) do nothing`.execute(trx);
    }
    await trx
      .updateTable('domain_events')
      .set({ dispatched_at: sql<Date>`now()` })
      .where('id', 'in', ids)
      .execute();
    return events.length;
  });
}

type ClaimedWebhookDelivery = {
  id: string;
  attempt: number;
  retry_until: Date;
  webhook_id: string;
  url: string;
  secret_encrypted: string;
  active: boolean;
  event_id: string;
  type: string;
  payload: unknown;
  event_created_at: Date;
};

/** Claims due webhook deliveries (all, or only the given ids). */
async function claimWebhookDeliveries(
  db: Db,
  limit: number,
  onlyIds?: string[],
): Promise<ClaimedWebhookDelivery[]> {
  const filter = onlyIds ? sql`and id = any(${onlyIds}::uuid[])` : sql``;
  const res = await sql<ClaimedWebhookDelivery>`
    with due as (
      select id from webhook_deliveries
       where status = 'pending' and next_attempt_at <= now() ${filter}
       order by next_attempt_at
       limit ${limit}
       for update skip locked
    ), claimed as (
      update webhook_deliveries d
         set attempt = d.attempt + 1,
             last_attempt_at = now(),
             next_attempt_at = now() + ${`${LEASE_MS} milliseconds`}::interval
        from due where d.id = due.id
      returning d.id, d.attempt, d.retry_until, d.webhook_id, d.event_id
    )
    select c.id, c.attempt, c.retry_until, c.webhook_id, w.url, w.secret_encrypted, w.active,
           c.event_id, e.type, e.payload, e.created_at as event_created_at
      from claimed c
      join webhooks w on w.id = c.webhook_id
      join domain_events e on e.id = c.event_id`.execute(db);
  return res.rows;
}

async function recordOutcome(
  db: Db,
  table: 'webhook_deliveries' | 'adapter_deliveries',
  d: { id: string; attempt: number; retry_until: Date },
  outcome: { ok: boolean; error: string | null; status?: number | null; durationMs?: number },
  o: typeof DEFAULTS,
): Promise<'succeeded' | 'pending' | 'failed'> {
  const now = Date.now();
  const next = new Date(now + backoffMs(d.attempt, o.retryBaseMs, o.retryMaxMs));
  const status = outcome.ok ? 'succeeded' : next <= d.retry_until ? 'pending' : 'failed';
  const common = {
    status,
    last_error: outcome.ok ? null : outcome.error,
    delivered_at: outcome.ok ? new Date(now) : null,
    next_attempt_at: status === 'pending' ? next : new Date(now),
  } as const;
  if (table === 'webhook_deliveries') {
    await db
      .updateTable('webhook_deliveries')
      .set({
        ...common,
        response_code: outcome.status ?? null,
        duration_ms: outcome.durationMs ?? null,
      })
      .where('id', '=', d.id)
      .execute();
  } else {
    await db.updateTable('adapter_deliveries').set(common).where('id', '=', d.id).execute();
  }
  return status;
}

async function sendWebhook(
  db: Db,
  d: ClaimedWebhookDelivery,
  o: typeof DEFAULTS,
  log: OutboxLog | undefined,
): Promise<'succeeded' | 'pending' | 'failed'> {
  const settings = integrationSettings();
  if (!d.active) {
    // Disabled after the delivery was queued: give up without sending.
    await db
      .updateTable('webhook_deliveries')
      .set({ status: 'failed', last_error: 'webhook disabled' })
      .where('id', '=', d.id)
      .execute();
    return 'failed';
  }
  let secret: string;
  try {
    secret = decryptSecret(d.secret_encrypted);
  } catch {
    log?.('error', 'webhook secret cannot be decrypted', {
      deliveryId: d.id,
      webhookId: d.webhook_id,
    });
    return recordOutcome(
      db,
      'webhook_deliveries',
      d,
      { ok: false, error: 'secret cannot be decrypted (WEBHOOK_SECRET_KEY missing or changed)' },
      o,
    );
  }
  const event = toDomainEvent({
    id: d.event_id,
    type: d.type,
    payload: d.payload,
    created_at: d.event_created_at,
  });
  const body = JSON.stringify(event);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const result = await postJson(
    d.url,
    body,
    {
      'X-SpecHub-Event': event.type,
      'X-SpecHub-Delivery': d.id,
      'X-SpecHub-Timestamp': timestamp,
      'X-SpecHub-Signature': signWebhook(secret, timestamp, body),
    },
    { timeoutMs: o.timeoutMs, allowPrivate: settings.allowPrivate ?? false },
  );
  const ok = result.status !== null && result.status >= 200 && result.status < 300;
  const status = await recordOutcome(
    db,
    'webhook_deliveries',
    d,
    {
      ok,
      status: result.status,
      durationMs: result.durationMs,
      error: ok ? null : (result.error ?? `HTTP ${result.status}`),
    },
    o,
  );
  log?.(ok ? 'info' : 'warn', 'webhook delivery', {
    deliveryId: d.id,
    webhookId: d.webhook_id,
    event: event.type,
    attempt: d.attempt,
    responseCode: result.status,
    error: ok ? undefined : (result.error ?? undefined),
    status,
  });
  return status;
}

/** Sends due webhook deliveries; with `onlyIds` only those (e.g. a test ping). */
export async function deliverWebhooks(
  db: Db,
  opts: OutboxOptions = {},
  onlyIds?: string[],
): Promise<number> {
  const o = resolved(opts);
  const claimed = await claimWebhookDeliveries(db, o.batchSize, onlyIds);
  await Promise.all(claimed.map((d) => sendWebhook(db, d, o, opts.log)));
  return claimed.length;
}

/** Hands due adapter deliveries to their adapters. Unknown (unregistered) adapters wait. */
export async function deliverToAdapters(db: Db, opts: OutboxOptions = {}): Promise<number> {
  const registry = opts.adapters;
  const ids = registry?.ids() ?? [];
  if (!registry || ids.length === 0) return 0;
  const o = resolved(opts);
  const res = await sql<{
    id: string;
    adapter_id: string;
    attempt: number;
    retry_until: Date;
    event_id: string;
    type: string;
    payload: unknown;
    event_created_at: Date;
  }>`
    with due as (
      select id from adapter_deliveries
       where status = 'pending' and next_attempt_at <= now() and adapter_id = any(${ids}::text[])
       order by next_attempt_at
       limit ${o.batchSize}
       for update skip locked
    ), claimed as (
      update adapter_deliveries d
         set attempt = d.attempt + 1,
             next_attempt_at = now() + ${`${LEASE_MS} milliseconds`}::interval
        from due where d.id = due.id
      returning d.id, d.adapter_id, d.attempt, d.retry_until, d.event_id
    )
    select c.*, e.type, e.payload, e.created_at as event_created_at
      from claimed c join domain_events e on e.id = c.event_id`.execute(db);
  await Promise.all(
    res.rows.map(async (d) => {
      const adapter = registry.get(d.adapter_id);
      let error: string | null = null;
      try {
        if (!adapter) throw new Error('adapter not registered');
        await adapter.onEvent(
          toDomainEvent({
            id: d.event_id,
            type: d.type,
            payload: d.payload,
            created_at: d.event_created_at,
          }),
        );
      } catch (err) {
        error = (err instanceof Error ? err.message : String(err)).slice(0, 500);
        opts.log?.('warn', 'adapter delivery failed', {
          adapter: d.adapter_id,
          eventId: d.event_id,
          attempt: d.attempt,
        });
      }
      await recordOutcome(db, 'adapter_deliveries', d, { ok: error === null, error }, o);
    }),
  );
  return res.rows.length;
}

/** One full round: dispatch, then deliver to webhooks and adapters. */
export async function runOutboxOnce(db: Db, opts: OutboxOptions = {}): Promise<void> {
  // Drain the outbox in batches (bounded, so one round cannot run forever).
  for (let i = 0; i < 50; i++) {
    if ((await dispatchEvents(db, opts)) < DISPATCH_BATCH) break;
  }
  await Promise.all([deliverWebhooks(db, opts), deliverToAdapters(db, opts)]);
}

export type OutboxWorker = { stop(): Promise<void> };

/** Starts the interval worker (default every 2 s); `stop` waits for the running round. */
export function startOutboxWorker(
  db: Db,
  opts: OutboxOptions & { intervalMs?: number } = {},
): OutboxWorker {
  const interval = opts.intervalMs ?? 2000;
  let running: Promise<void> | null = null;
  let stopped = false;
  const id = randomUUID().slice(0, 8);
  const tick = () => {
    if (running || stopped) return;
    running = runOutboxOnce(db, opts)
      .catch((err: unknown) =>
        opts.log?.('error', 'outbox round failed', {
          worker: id,
          error: err instanceof Error ? err.message : String(err),
        }),
      )
      .finally(() => {
        running = null;
      });
  };
  const timer = setInterval(tick, interval);
  timer.unref();
  return {
    async stop() {
      stopped = true;
      clearInterval(timer);
      await running;
    },
  };
}

function resolved(opts: OutboxOptions): typeof DEFAULTS {
  return {
    retryBaseMs: opts.retryBaseMs ?? DEFAULTS.retryBaseMs,
    retryMaxMs: opts.retryMaxMs ?? DEFAULTS.retryMaxMs,
    timeoutMs: opts.timeoutMs ?? DEFAULTS.timeoutMs,
    batchSize: opts.batchSize ?? DEFAULTS.batchSize,
  };
}
