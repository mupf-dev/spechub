import {
  batchConfirmSchema,
  confirmChatDecision,
  confirmChatDecisions,
  discardChatDecision,
  grantMandateSchema,
  grantMandate,
  grantCatalogMandate,
  grantCatalogMandateSchema,
  listChatDecisions,
  listMandates,
  recordChatDecision,
  recordChatDecisionSchema,
  recordCatalogChatDecision,
  recordCatalogChatDecisionSchema,
  revokeCatalogMandate,
  revokeMandate,
  type BatchConfirmResult,
  type ChatDecisionView,
  type MandateView,
  type ServiceContext,
} from '@spechub/core';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { noContent, pageOf } from './responses.ts';

/** Chat decisions and mandates (REQ-1.29, ADR-21). */
const o = z.looseObject;
const ts = z.string().describe('ISO 8601 timestamp');
const action = z.enum([
  'approve_revision',
  'accept_decision',
  'reject_decision',
  'resolve_thread',
  'answer_question',
  'catalog.approve',
  'deviation.approve',
]);
const person = o({ userId: z.string(), displayName: z.string() });
const agentRef = o({ id: z.string(), name: z.string() });

export const chatDecisionView = o({
  id: z.string(),
  project: z.string().nullable().describe('Null for workspace-level decisions (catalogs)'),
  human: person.describe('The human who decided'),
  agent: agentRef.describe('The agent that recorded it'),
  tokenId: z.string().describe('Token the agent used'),
  mode: z.enum(['confirm', 'delegation']),
  action,
  target: o({
    spec: z.string().nullable(),
    revision: z.number().int().nullable(),
    decision: z.string().nullable(),
    thread: z.string().nullable(),
    question: z.string().nullable(),
    catalog: z.string().nullable().describe('catalog.approve / deviation.approve: catalog key'),
    control: z.string().nullable().describe('deviation.approve: control ID'),
  }),
  targetLabel: z.string(),
  payload: o({
    overrideReason: z.string().optional(),
    supersedes: z.string().optional(),
    reason: z.string().optional(),
    answer: z.string().optional(),
  }),
  quote: z.string().describe('The statement of the human, verbatim'),
  status: z.enum(['pending', 'confirmed', 'discarded', 'applied']),
  createdAt: ts,
  decidedAt: ts.nullable(),
});

export const batchConfirmResult = o({
  items: z.array(
    o({
      id: z.string(),
      ok: z.boolean(),
      status: z.enum(['pending', 'confirmed', 'discarded', 'applied']).nullable(),
      error: o({ code: z.string(), message: z.string(), hint: z.string().nullable() }).nullable(),
    }),
  ),
});

export const mandateView = o({
  id: z.string(),
  project: z.string().nullable().describe('Null for workspace-level mandates (catalogs)'),
  human: person.describe('The human who granted it'),
  agent: agentRef,
  actions: z.array(action),
  createdAt: ts,
  expiresAt: ts,
  revokedAt: ts.nullable(),
  status: z.enum(['active', 'expired', 'revoked']),
});

type Same<S extends z.ZodType, T> = [z.output<S>] extends [T]
  ? [T] extends [z.output<S>]
    ? true
    : 'schema claims fields the type lacks'
  : 'schema misses fields of the type';
const checks: true[] = [
  true as Same<typeof chatDecisionView, ChatDecisionView>,
  true as Same<typeof batchConfirmResult, BatchConfirmResult>,
  true as Same<typeof mandateView, MandateView>,
];
void checks;

const projectParams = z.object({ key: z.string().min(1).max(64) });
const idParams = z.object({ id: z.string().min(1).max(64) });
const mandateParams = projectParams.extend({ id: z.string().min(1).max(64) });
const emptyBody = z.object({}).optional();
const bool = z.enum(['true', 'false']).optional();
const page = <T>(items: T[]) => ({ items, nextCursor: null });
const bodyLimit = 64 * 1024;

export function registerChatDecisionRoutes(
  app: FastifyInstance,
  ctx: (req: FastifyRequest) => ServiceContext,
): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const tags = ['chat-decisions'];

  r.post(
    '/api/v1/projects/:key/chat-decisions',
    {
      bodyLimit,
      schema: {
        tags,
        summary:
          'Agents: record a decision the human explicitly took in the conversation, with the verbatim quote (pending in confirm mode, applied under a mandate in delegation mode)',
        params: projectParams,
        body: recordChatDecisionSchema,
        response: { 201: chatDecisionView },
      },
    },
    async (req, reply) =>
      reply.code(201).send(await recordChatDecision(ctx(req), req.params.key, req.body)),
  );
  r.post(
    '/api/v1/chat-decisions',
    {
      bodyLimit,
      schema: {
        tags,
        summary:
          'Agents: record a catalog approval (action catalog.approve, target {catalog, revision}) a compliance manager explicitly took in the conversation (workspace setting catalogChatDecisions)',
        body: recordCatalogChatDecisionSchema,
        response: { 201: chatDecisionView },
      },
    },
    async (req, reply) => reply.code(201).send(await recordCatalogChatDecision(ctx(req), req.body)),
  );
  r.get(
    '/api/v1/chat-decisions',
    {
      schema: {
        tags,
        summary:
          'Chat decisions naming the caller (default) or, with all=true, of projects the caller administers',
        querystring: z.object({
          status: z.enum(['pending', 'confirmed', 'discarded', 'applied']).optional(),
          project: z.string().min(1).max(64).optional(),
          all: bool,
        }),
        response: { 200: pageOf(chatDecisionView) },
      },
    },
    async (req) =>
      page(
        await listChatDecisions(ctx(req), {
          ...(req.query.status && { status: req.query.status }),
          ...(req.query.project && { project: req.query.project }),
          all: req.query.all === 'true',
        }),
      ),
  );
  r.post(
    '/api/v1/chat-decisions/batch-confirm',
    {
      bodyLimit,
      schema: {
        tags,
        summary: 'Confirm several pending chat decisions; results per item',
        body: batchConfirmSchema,
        response: { 200: batchConfirmResult },
      },
    },
    async (req) => confirmChatDecisions(ctx(req), req.body),
  );
  r.post(
    '/api/v1/chat-decisions/:id/confirm',
    {
      schema: {
        tags,
        summary: 'Confirm a pending chat decision (only the named human); the action runs as you',
        params: idParams,
        body: emptyBody,
        response: { 200: chatDecisionView },
      },
    },
    async (req) => confirmChatDecision(ctx(req), req.params.id),
  );
  r.post(
    '/api/v1/chat-decisions/:id/discard',
    {
      schema: {
        tags,
        summary: 'Discard a pending chat decision (the named human or a project admin)',
        params: idParams,
        body: emptyBody,
        response: { 200: chatDecisionView },
      },
    },
    async (req) => discardChatDecision(ctx(req), req.params.id),
  );

  // Mandates (delegation, solo mode only)
  r.get(
    '/api/v1/mandates',
    {
      schema: {
        tags,
        summary:
          'Mandates the caller granted (default) or, with all=true, of administered projects',
        querystring: z.object({ project: z.string().min(1).max(64).optional(), all: bool }),
        response: { 200: pageOf(mandateView) },
      },
    },
    async (req) =>
      page(
        await listMandates(ctx(req), {
          project: req.query.project,
          all: req.query.all === 'true',
        }),
      ),
  );
  r.post(
    '/api/v1/mandates',
    {
      bodyLimit,
      schema: {
        tags,
        summary:
          'Compliance managers: grant an agent a workspace mandate for catalog approvals (catalog delegation mode, at most 30 days)',
        body: grantCatalogMandateSchema,
        response: { 201: mandateView },
      },
    },
    async (req, reply) => reply.code(201).send(await grantCatalogMandate(ctx(req), req.body)),
  );
  r.delete(
    '/api/v1/mandates/:id',
    {
      schema: {
        tags,
        summary: 'Revoke a workspace mandate (the granting human or a workspace admin)',
        params: idParams,
        response: { 204: noContent },
      },
    },
    async (req, reply) => {
      await revokeCatalogMandate(ctx(req), req.params.id);
      return reply.code(204).send(null);
    },
  );
  r.post(
    '/api/v1/projects/:key/mandates',
    {
      bodyLimit,
      schema: {
        tags,
        summary: 'Grant an agent a mandate for chat decisions (delegation mode, at most 30 days)',
        params: projectParams,
        body: grantMandateSchema,
        response: { 201: mandateView },
      },
    },
    async (req, reply) =>
      reply.code(201).send(await grantMandate(ctx(req), req.params.key, req.body)),
  );
  r.delete(
    '/api/v1/projects/:key/mandates/:id',
    {
      schema: {
        tags,
        summary: 'Revoke a mandate (the granting human or a project admin)',
        params: mandateParams,
        response: { 204: noContent },
      },
    },
    async (req, reply) => {
      await revokeMandate(ctx(req), req.params.key, req.params.id);
      return reply.code(204).send(null);
    },
  );
}
