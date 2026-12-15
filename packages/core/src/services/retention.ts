import { sql } from 'kysely';
import type { Db } from '../db/index.ts';

/**
 * Retention of app-side technical data (REQ-1.38, DSGVO Art. 5(1)(e), ADR-26). A daily job
 * deletes, older than the configured number of days:
 * - ended sessions (expired, or idle past SESSION_IDLE_MINUTES),
 * - finished webhook and adapter deliveries and dispatched outbox events without pending
 *   deliveries,
 * - used or expired one-time links (setup, invitation, password reset).
 * Business data and the audit log are never touched. One instance runs at a time.
 */
export type RetentionPeriods = {
  sessionsDays: number;
  outboxDays: number;
  linksDays: number;
  /** SESSION_IDLE_MINUTES: a session unused that long has ended. */
  sessionIdleMinutes: number;
};

export type RetentionResult = {
  sessions: number;
  webhookDeliveries: number;
  adapterDeliveries: number;
  events: number;
  links: number;
};

const DAY_MS = 86_400_000;

export async function runRetention(
  db: Db,
  now: Date,
  p: RetentionPeriods,
): Promise<RetentionResult | null> {
  return db.transaction().execute(async (trx) => {
    const { rows } = await sql<{
      locked: boolean;
    }>`select pg_try_advisory_xact_lock(7461016) as locked`.execute(trx);
    if (!rows[0]?.locked) return null;
    const before = (days: number) => new Date(now.getTime() - days * DAY_MS);
    const sessionCut = before(p.sessionsDays);
    const sessions = await trx
      .deleteFrom('sessions')
      .where((eb) =>
        eb.or([
          eb('expires_at', '<', sessionCut),
          eb('last_seen_at', '<', new Date(sessionCut.getTime() - p.sessionIdleMinutes * 60_000)),
        ]),
      )
      .executeTakeFirst();
    const outboxCut = before(p.outboxDays);
    const webhookDeliveries = await trx
      .deleteFrom('webhook_deliveries')
      .where('status', 'in', ['succeeded', 'failed'])
      .where(sql<Date>`coalesce(delivered_at, last_attempt_at, created_at)`, '<', outboxCut)
      .executeTakeFirst();
    const adapterDeliveries = await trx
      .deleteFrom('adapter_deliveries')
      .where('status', 'in', ['succeeded', 'failed'])
      .where(sql<Date>`coalesce(delivered_at, created_at)`, '<', outboxCut)
      .executeTakeFirst();
    const events = await trx
      .deleteFrom('domain_events as e')
      .where('e.dispatched_at', '<', outboxCut)
      .where((eb) =>
        eb.and([
          eb.not(
            eb.exists(
              eb
                .selectFrom('webhook_deliveries as w')
                .select('w.id')
                .whereRef('w.event_id', '=', 'e.id'),
            ),
          ),
          eb.not(
            eb.exists(
              eb
                .selectFrom('adapter_deliveries as a')
                .select('a.id')
                .whereRef('a.event_id', '=', 'e.id'),
            ),
          ),
        ]),
      )
      .executeTakeFirst();
    const linkCut = before(p.linksDays);
    const links = await trx
      .deleteFrom('account_tokens')
      .where((eb) => eb.or([eb('used_at', '<', linkCut), eb('expires_at', '<', linkCut)]))
      .executeTakeFirst();
    return {
      sessions: Number(sessions.numDeletedRows),
      webhookDeliveries: Number(webhookDeliveries.numDeletedRows),
      adapterDeliveries: Number(adapterDeliveries.numDeletedRows),
      events: Number(events.numDeletedRows),
      links: Number(links.numDeletedRows),
    };
  });
}

export type RetentionJob = { stop(): Promise<void> };

/** Runs `runRetention` now and then every `intervalMs` (default daily) in the app process. */
export function startRetentionJob(
  db: Db,
  opts: {
    periods: RetentionPeriods;
    intervalMs?: number;
    /** Injected clock (tests). */
    now?: () => Date;
    log?: (level: 'info' | 'error', msg: string, extra?: Record<string, unknown>) => void;
  },
): RetentionJob {
  let running: Promise<void> | null = null;
  let stopped = false;
  const tick = () => {
    if (running || stopped) return;
    running = runRetention(db, opts.now?.() ?? new Date(), opts.periods)
      .then((r) => {
        if (r && Object.values(r).some((n) => n > 0)) opts.log?.('info', 'retention', r);
      })
      .catch((err: unknown) =>
        opts.log?.('error', 'retention failed', {
          error: err instanceof Error ? err.message : String(err),
        }),
      )
      .finally(() => {
        running = null;
      });
  };
  const timer = setInterval(tick, opts.intervalMs ?? DAY_MS);
  timer.unref();
  tick();
  return {
    async stop() {
      stopped = true;
      clearInterval(timer);
      await running;
    },
  };
}

/** Retention periods from the configuration. */
export function retentionPeriods(c: {
  RETENTION_SESSIONS_DAYS: number;
  RETENTION_OUTBOX_DAYS: number;
  RETENTION_LINKS_DAYS: number;
  SESSION_IDLE_MINUTES: number;
}): RetentionPeriods {
  return {
    sessionsDays: c.RETENTION_SESSIONS_DAYS,
    outboxDays: c.RETENTION_OUTBOX_DAYS,
    linksDays: c.RETENTION_LINKS_DAYS,
    sessionIdleMinutes: c.SESSION_IDLE_MINUTES,
  };
}
