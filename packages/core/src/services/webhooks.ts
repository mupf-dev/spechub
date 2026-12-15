import { sql } from 'kysely';
import { z } from 'zod';
import { appendAudit } from '../audit.ts';
import { checkVersion, projectFor, type ServiceContext } from '../context.ts';
import type { ProjectRow, WebhookRow } from '../db/types.ts';
import { DomainError, notFound, validation } from '../errors.ts';
import {
  DOMAIN_EVENT_TYPES,
  eventActor,
  PING_EVENT,
  type DomainEventType,
  type StoredEventPayload,
} from '../integrations/events.ts';
import { webhookUrlProblem } from '../integrations/http.ts';
import { deliverWebhooks } from '../integrations/outbox.ts';
import {
  encryptSecret,
  integrationSettings,
  missingSecretKey,
  newWebhookSecret,
} from '../integrations/secrets.ts';
import { parseInput } from './input.ts';

/**
 * Webhook subscriptions per project and their delivery log (REQ-1.24, ADR-12). Project admins
 * only. The secret is returned exactly once (create, rotate); configuration changes are
 * audited without the secret.
 */
export const webhookEventSchema = z.enum(DOMAIN_EVENT_TYPES);

const urlSchema = z
  .string()
  .trim()
  .min(1)
  .max(2000)
  .describe('http(s) URL receiving POST requests');

export const createWebhookSchema = z.object({
  url: urlSchema,
  events: z
    .array(webhookEventSchema)
    .min(1, 'Select at least one event')
    .max(DOMAIN_EVENT_TYPES.length)
    .describe('Subscribed event types'),
  description: z.string().max(500).optional(),
  active: z.boolean().optional(),
});
export const updateWebhookSchema = createWebhookSchema.partial();

export type CreateWebhookInput = z.input<typeof createWebhookSchema>;
export type UpdateWebhookInput = z.input<typeof updateWebhookSchema>;

export type WebhookView = {
  id: string;
  project: string;
  url: string;
  description: string;
  events: DomainEventType[];
  active: boolean;
  version: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
};

/** Returned by create and rotate only: the secret is never retrievable again. */
export type WebhookWithSecret = WebhookView & { secret: string };

export type WebhookDeliveryView = {
  id: string;
  webhookId: string;
  eventId: string;
  eventType: string;
  status: 'pending' | 'succeeded' | 'failed';
  attempt: number;
  responseCode: number | null;
  lastError: string | null;
  durationMs: number | null;
  createdAt: string;
  lastAttemptAt: string | null;
  nextAttemptAt: string | null;
  deliveredAt: string | null;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const iso = (d: Date | null) => (d ? d.toISOString() : null);

function toView(project: ProjectRow, r: WebhookRow): WebhookView {
  return {
    id: r.id,
    project: project.key,
    url: r.url,
    description: r.description,
    events: r.events.filter((e): e is DomainEventType =>
      (DOMAIN_EVENT_TYPES as readonly string[]).includes(e),
    ),
    active: r.active,
    version: r.version,
    createdBy: r.created_by,
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
  };
}

function checkUrl(url: string): void {
  const problem = webhookUrlProblem(url, integrationSettings().allowPrivate ?? false);
  if (problem) {
    throw new DomainError('VALIDATION_FAILED', `url: ${problem}.`, {
      hint:
        problem === 'host not in OUTBOUND_ALLOWED_HOSTS'
          ? 'The operator restricts outgoing requests to the hosts in OUTBOUND_ALLOWED_HOSTS; ask them to add this host.'
          : problem === 'private target not allowed'
            ? 'Use a public http(s) URL. Private, loopback and link-local targets are blocked (operators can allow them with WEBHOOK_ALLOW_PRIVATE=true for development).'
            : 'Use an absolute http:// or https:// URL without credentials.',
      details: { issues: [{ path: 'url', message: problem }] },
    });
  }
}

const requireKey = () => {
  if (!integrationSettings().secretKey) throw missingSecretKey();
};

async function load(
  ctx: ServiceContext,
  project: ProjectRow,
  id: string,
  lock = false,
): Promise<WebhookRow> {
  if (!UUID.test(id)) throw notFound(`Webhook ${id}`);
  let q = ctx.db
    .selectFrom('webhooks')
    .selectAll()
    .where('id', '=', id)
    .where('project_id', '=', project.id);
  if (lock) q = q.forUpdate();
  const row = await q.executeTakeFirst();
  if (!row) throw notFound(`Webhook ${id}`);
  return row;
}

const dedupe = <T>(xs: T[]) => [...new Set(xs)];

export async function listWebhooks(
  ctx: ServiceContext,
  projectKey: string,
): Promise<WebhookView[]> {
  const project = await projectFor(ctx, projectKey, 'project.admin');
  const rows = await ctx.db
    .selectFrom('webhooks')
    .selectAll()
    .where('project_id', '=', project.id)
    .orderBy('created_at')
    .execute();
  return rows.map((r) => toView(project, r));
}

export async function getWebhook(
  ctx: ServiceContext,
  projectKey: string,
  id: string,
): Promise<WebhookView> {
  const project = await projectFor(ctx, projectKey, 'project.admin');
  return toView(project, await load(ctx, project, id));
}

export async function createWebhook(
  ctx: ServiceContext,
  projectKey: string,
  input: CreateWebhookInput,
): Promise<WebhookWithSecret> {
  const data = parseInput(createWebhookSchema, input);
  checkUrl(data.url);
  requireKey();
  if (ctx.actor.kind !== 'human')
    throw new DomainError('FORBIDDEN', 'Only humans manage webhooks.');
  const userId = ctx.actor.userId;
  const secret = newWebhookSecret();
  return ctx.db.transaction().execute(async (trx) => {
    const project = await projectFor({ ...ctx, db: trx }, projectKey, 'project.admin');
    const row = await trx
      .insertInto('webhooks')
      .values({
        project_id: project.id,
        url: data.url,
        description: data.description?.trim() ?? '',
        events: dedupe(data.events),
        secret_encrypted: encryptSecret(secret),
        active: data.active ?? true,
        created_by: userId,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    const view = toView(project, row);
    await appendAudit(trx, ctx.actor, {
      projectId: project.id,
      action: 'webhook.created',
      objectType: 'webhook',
      objectId: `${project.key}/${row.id}`,
      after: view,
      requestId: ctx.requestId,
    });
    return { ...view, secret };
  });
}

export async function updateWebhook(
  ctx: ServiceContext,
  projectKey: string,
  id: string,
  input: UpdateWebhookInput,
  expectedVersion: number | undefined,
): Promise<WebhookView> {
  const data = parseInput(updateWebhookSchema, input);
  if (Object.values(data).every((v) => v === undefined)) throw validation('Nothing to change.');
  if (data.url !== undefined) checkUrl(data.url);
  return ctx.db.transaction().execute(async (trx) => {
    const tctx = { ...ctx, db: trx };
    const project = await projectFor(tctx, projectKey, 'project.admin');
    const row = await load(tctx, project, id, true);
    checkVersion(row.version, expectedVersion, `Webhook ${id}`);
    const updated = await trx
      .updateTable('webhooks')
      .set({
        ...(data.url !== undefined && { url: data.url }),
        ...(data.events !== undefined && { events: dedupe(data.events) }),
        ...(data.description !== undefined && { description: data.description.trim() }),
        ...(data.active !== undefined && { active: data.active }),
        version: row.version + 1,
        updated_at: new Date(),
      })
      .where('id', '=', row.id)
      .returningAll()
      .executeTakeFirstOrThrow();
    const view = toView(project, updated);
    await appendAudit(trx, ctx.actor, {
      projectId: project.id,
      action: 'webhook.updated',
      objectType: 'webhook',
      objectId: `${project.key}/${row.id}`,
      before: toView(project, row),
      after: view,
      requestId: ctx.requestId,
    });
    return view;
  });
}

export async function deleteWebhook(
  ctx: ServiceContext,
  projectKey: string,
  id: string,
  expectedVersion: number | undefined,
): Promise<void> {
  await ctx.db.transaction().execute(async (trx) => {
    const tctx = { ...ctx, db: trx };
    const project = await projectFor(tctx, projectKey, 'project.admin');
    const row = await load(tctx, project, id, true);
    checkVersion(row.version, expectedVersion, `Webhook ${id}`);
    await trx.deleteFrom('webhooks').where('id', '=', row.id).execute();
    await appendAudit(trx, ctx.actor, {
      projectId: project.id,
      action: 'webhook.deleted',
      objectType: 'webhook',
      objectId: `${project.key}/${row.id}`,
      before: toView(project, row),
      requestId: ctx.requestId,
    });
  });
}

/** Replaces the secret; the new one is returned once. Pending retries use the new secret. */
export async function rotateWebhookSecret(
  ctx: ServiceContext,
  projectKey: string,
  id: string,
  expectedVersion: number | undefined,
): Promise<WebhookWithSecret> {
  requireKey();
  const secret = newWebhookSecret();
  return ctx.db.transaction().execute(async (trx) => {
    const tctx = { ...ctx, db: trx };
    const project = await projectFor(tctx, projectKey, 'project.admin');
    const row = await load(tctx, project, id, true);
    if (expectedVersion !== undefined) checkVersion(row.version, expectedVersion, `Webhook ${id}`);
    const updated = await trx
      .updateTable('webhooks')
      .set({
        secret_encrypted: encryptSecret(secret),
        version: row.version + 1,
        updated_at: new Date(),
      })
      .where('id', '=', row.id)
      .returningAll()
      .executeTakeFirstOrThrow();
    const view = toView(project, updated);
    await appendAudit(trx, ctx.actor, {
      projectId: project.id,
      action: 'webhook.secret_rotated',
      objectType: 'webhook',
      objectId: `${project.key}/${row.id}`,
      before: { version: row.version },
      after: { version: updated.version },
      requestId: ctx.requestId,
    });
    return { ...view, secret };
  });
}

const deliveryColumns = [
  'd.id',
  'd.webhook_id',
  'd.event_id',
  'e.type',
  'd.status',
  'd.attempt',
  'd.response_code',
  'd.last_error',
  'd.duration_ms',
  'd.created_at',
  'd.last_attempt_at',
  'd.next_attempt_at',
  'd.delivered_at',
] as const;

type DeliveryRow = {
  id: string;
  webhook_id: string;
  event_id: string;
  type: string;
  status: 'pending' | 'succeeded' | 'failed';
  attempt: number;
  response_code: number | null;
  last_error: string | null;
  duration_ms: number | null;
  created_at: Date;
  last_attempt_at: Date | null;
  next_attempt_at: Date;
  delivered_at: Date | null;
};

function deliveryView(r: DeliveryRow): WebhookDeliveryView {
  return {
    id: r.id,
    webhookId: r.webhook_id,
    eventId: r.event_id,
    eventType: r.type,
    status: r.status,
    attempt: r.attempt,
    responseCode: r.response_code,
    lastError: r.last_error,
    durationMs: r.duration_ms,
    createdAt: r.created_at.toISOString(),
    lastAttemptAt: iso(r.last_attempt_at),
    nextAttemptAt: r.status === 'pending' ? r.next_attempt_at.toISOString() : null,
    deliveredAt: iso(r.delivered_at),
  };
}

async function loadDelivery(
  ctx: ServiceContext,
  webhookId: string,
  deliveryId: string,
): Promise<WebhookDeliveryView> {
  if (!UUID.test(deliveryId)) throw notFound(`Delivery ${deliveryId}`);
  const row = await ctx.db
    .selectFrom('webhook_deliveries as d')
    .innerJoin('domain_events as e', 'e.id', 'd.event_id')
    .select(deliveryColumns)
    .where('d.id', '=', deliveryId)
    .where('d.webhook_id', '=', webhookId)
    .executeTakeFirst();
  if (!row) throw notFound(`Delivery ${deliveryId}`);
  return deliveryView(row);
}

export async function listWebhookDeliveries(
  ctx: ServiceContext,
  projectKey: string,
  id: string,
  opts: { limit?: number | undefined } = {},
): Promise<WebhookDeliveryView[]> {
  const project = await projectFor(ctx, projectKey, 'project.admin');
  const hook = await load(ctx, project, id);
  const rows = await ctx.db
    .selectFrom('webhook_deliveries as d')
    .innerJoin('domain_events as e', 'e.id', 'd.event_id')
    .select(deliveryColumns)
    .where('d.webhook_id', '=', hook.id)
    .orderBy('d.created_at', 'desc')
    .orderBy('d.id')
    .limit(Math.min(Math.max(opts.limit ?? 50, 1), 200))
    .execute();
  return rows.map(deliveryView);
}

/**
 * Queues the delivery again (same delivery id, so receivers can deduplicate), with a fresh
 * 24-hour retry window, and attempts it immediately.
 */
export async function redeliverWebhookDelivery(
  ctx: ServiceContext,
  projectKey: string,
  id: string,
  deliveryId: string,
): Promise<WebhookDeliveryView> {
  const project = await projectFor(ctx, projectKey, 'project.admin');
  const hook = await load(ctx, project, id);
  await loadDelivery(ctx, hook.id, deliveryId);
  if (!hook.active) {
    throw new DomainError('CONFLICT', 'The webhook is disabled.', {
      hint: 'Enable the webhook first, then redeliver.',
    });
  }
  requireKey();
  await ctx.db
    .updateTable('webhook_deliveries')
    .set({
      status: 'pending',
      next_attempt_at: sql<Date>`now()`,
      retry_until: sql<Date>`now() + interval '24 hours'`,
    })
    .where('id', '=', deliveryId)
    .execute();
  await deliverWebhooks(ctx.db, {}, [deliveryId]);
  return loadDelivery(ctx, hook.id, deliveryId);
}

/** Sends a `webhook.ping` event to this webhook now (no retries) and returns the outcome. */
export async function pingWebhook(
  ctx: ServiceContext,
  projectKey: string,
  id: string,
): Promise<WebhookDeliveryView> {
  const project = await projectFor(ctx, projectKey, 'project.admin');
  const hook = await load(ctx, project, id);
  requireKey();
  const deliveryId = await ctx.db.transaction().execute(async (trx) => {
    const payload: StoredEventPayload = {
      project: { id: project.id, key: project.key },
      actor: eventActor(ctx.actor),
      data: { webhook: hook.id, events: hook.events },
    };
    const ev = await trx
      .insertInto('domain_events')
      .values({
        project_id: project.id,
        type: PING_EVENT,
        payload: JSON.stringify(payload),
        dispatched_at: new Date(),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const d = await trx
      .insertInto('webhook_deliveries')
      .values({ webhook_id: hook.id, event_id: ev.id, retry_until: sql<Date>`now()` })
      .returning('id')
      .executeTakeFirstOrThrow();
    return d.id;
  });
  await deliverWebhooks(ctx.db, {}, [deliveryId]);
  return loadDelivery(ctx, hook.id, deliveryId);
}
