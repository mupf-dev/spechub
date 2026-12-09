import {
  createWebhook,
  createWebhookSchema,
  deleteWebhook,
  DOMAIN_EVENT_TYPES,
  getWebhook,
  listWebhookDeliveries,
  listWebhooks,
  pingWebhook,
  redeliverWebhookDelivery,
  rotateWebhookSecret,
  updateWebhook,
  updateWebhookSchema,
  type ServiceContext,
  type WebhookDeliveryView,
  type WebhookView,
  type WebhookWithSecret,
} from '@spechub/core';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { noContent, pageOf } from './responses.ts';
import { ifMatch } from './routes.ts';

/** Phase 6: webhooks per project and their delivery log (REQ-1.24, ADR-12), project admins. */
const o = z.looseObject;
const ts = z.string().describe('ISO 8601 timestamp');
const nts = ts.nullable();

export const webhookView = o({
  id: z.string(),
  project: z.string(),
  url: z.string(),
  description: z.string(),
  events: z.array(z.enum(DOMAIN_EVENT_TYPES)),
  active: z.boolean(),
  version: z.number().int(),
  createdBy: z.string().describe('User id of the creator'),
  createdAt: ts,
  updatedAt: ts,
});

export const webhookWithSecret = webhookView
  .extend({
    secret: z
      .string()
      .describe(
        'Signing secret (whsec_…). Shown exactly once – store it in the receiver now. HMAC-SHA256 key for X-SpecHub-Signature.',
      ),
  })
  .describe('Webhook with its new secret; the secret is never retrievable again');

export const webhookDeliveryView = o({
  id: z.string().describe('Delivery id = X-SpecHub-Delivery; stable across retries'),
  webhookId: z.string(),
  eventId: z.string(),
  eventType: z.string(),
  status: z.enum(['pending', 'succeeded', 'failed']),
  attempt: z.number().int().describe('Attempts so far'),
  responseCode: z.number().int().nullable(),
  lastError: z.string().nullable(),
  durationMs: z.number().int().nullable(),
  createdAt: ts,
  lastAttemptAt: nts,
  nextAttemptAt: nts.describe('Next retry (pending deliveries only)'),
  deliveredAt: nts,
});

type Same<S extends z.ZodType, T> = [z.output<S>] extends [T]
  ? [T] extends [z.output<S>]
    ? true
    : 'schema claims fields the type lacks'
  : 'schema misses fields of the type';
const checks: true[] = [
  true as Same<typeof webhookView, WebhookView>,
  true as Same<typeof webhookWithSecret, WebhookWithSecret>,
  true as Same<typeof webhookDeliveryView, WebhookDeliveryView>,
];
void checks;

const hookParams = z.object({ key: z.string().min(1).max(64), id: z.string().min(1).max(64) });
const deliveryParams = hookParams.extend({ deliveryId: z.string().min(1).max(64) });
const ifMatchHeader = z.looseObject({
  'if-match': z.string().optional().describe('"<version>" from the ETag of the last read'),
});
const emptyBody = z.object({}).optional();
const page = <T>(items: T[]) => ({ items, nextCursor: null });
const etag = (reply: FastifyReply, version: number) => reply.header('ETag', `"${version}"`);
/** Webhook configuration is small; refuse large bodies early. */
const bodyLimit = 16 * 1024;

export function registerWebhookRoutes(
  app: FastifyInstance,
  ctx: (req: FastifyRequest) => ServiceContext,
): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const W = '/api/v1/projects/:key/webhooks';
  const tags = ['webhooks'];

  r.get(
    W,
    {
      schema: {
        tags,
        summary: 'Webhooks of the project (project admin; never the secret)',
        params: hookParams.pick({ key: true }),
        response: { 200: pageOf(webhookView) },
      },
    },
    async (req) => page(await listWebhooks(ctx(req), req.params.key)),
  );
  r.post(
    W,
    {
      bodyLimit,
      schema: {
        tags,
        summary: 'Create a webhook; the signing secret is returned once',
        params: hookParams.pick({ key: true }),
        body: createWebhookSchema,
        response: { 201: webhookWithSecret },
      },
    },
    async (req, reply) => {
      const w = await createWebhook(ctx(req), req.params.key, req.body);
      etag(reply, w.version);
      reply.header('Cache-Control', 'no-store');
      return reply.code(201).send(w);
    },
  );
  r.get(
    `${W}/:id`,
    {
      schema: {
        tags,
        summary: 'A webhook',
        params: hookParams,
        response: { 200: webhookView },
      },
    },
    async (req, reply) => {
      const w = await getWebhook(ctx(req), req.params.key, req.params.id);
      etag(reply, w.version);
      return w;
    },
  );
  r.patch(
    `${W}/:id`,
    {
      bodyLimit,
      schema: {
        tags,
        summary: 'Change URL, events, description or active flag (If-Match)',
        params: hookParams,
        headers: ifMatchHeader,
        body: updateWebhookSchema,
        response: { 200: webhookView },
      },
    },
    async (req, reply) => {
      const w = await updateWebhook(
        ctx(req),
        req.params.key,
        req.params.id,
        req.body,
        ifMatch(req),
      );
      etag(reply, w.version);
      return w;
    },
  );
  r.delete(
    `${W}/:id`,
    {
      schema: {
        tags,
        summary: 'Delete a webhook and its delivery log (If-Match)',
        params: hookParams,
        headers: ifMatchHeader,
        response: { 204: noContent },
      },
    },
    async (req, reply) => {
      await deleteWebhook(ctx(req), req.params.key, req.params.id, ifMatch(req));
      return reply.code(204).send(null);
    },
  );
  r.post(
    `${W}/:id/rotate-secret`,
    {
      bodyLimit,
      schema: {
        tags,
        summary: 'Replace the signing secret; the new secret is returned once (If-Match optional)',
        params: hookParams,
        headers: ifMatchHeader,
        body: emptyBody,
        response: { 200: webhookWithSecret },
      },
    },
    async (req, reply) => {
      const w = await rotateWebhookSecret(ctx(req), req.params.key, req.params.id, ifMatch(req));
      etag(reply, w.version);
      reply.header('Cache-Control', 'no-store');
      return w;
    },
  );
  r.post(
    `${W}/:id/ping`,
    {
      bodyLimit,
      schema: {
        tags,
        summary: 'Send a webhook.ping event now (no retries) and return the delivery',
        params: hookParams,
        body: emptyBody,
        response: { 200: webhookDeliveryView },
      },
    },
    async (req) => pingWebhook(ctx(req), req.params.key, req.params.id),
  );
  r.get(
    `${W}/:id/deliveries`,
    {
      schema: {
        tags,
        summary: 'Delivery log of a webhook, newest first',
        params: hookParams,
        querystring: z.object({ limit: z.coerce.number().int().min(1).max(200).optional() }),
        response: { 200: pageOf(webhookDeliveryView) },
      },
    },
    async (req) =>
      page(
        await listWebhookDeliveries(ctx(req), req.params.key, req.params.id, {
          limit: req.query.limit,
        }),
      ),
  );
  r.post(
    `${W}/:id/deliveries/:deliveryId/redeliver`,
    {
      bodyLimit,
      schema: {
        tags,
        summary: 'Deliver again now (same delivery id) and retry for another 24 h if it fails',
        params: deliveryParams,
        body: emptyBody,
        response: { 200: webhookDeliveryView },
      },
    },
    async (req) =>
      redeliverWebhookDelivery(ctx(req), req.params.key, req.params.id, req.params.deliveryId),
  );
}
