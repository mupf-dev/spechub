import { Readable } from 'node:stream';
import {
  acceptDecision,
  addExternalRef,
  decisionInputSchema,
  decisionKeySchema,
  decisionLinksSchema,
  exportDecision,
  externalRefInputSchema,
  getDecision,
  getDecisionTrace,
  getRequirementTrace,
  getSpecTrace,
  importDecision,
  listDecisions,
  listExternalRefs,
  proposeDecision,
  rejectDecision,
  removeExternalRef,
  search,
  searchTypeSchema,
  setDecisionLinks,
  updateDecision,
  type DecisionStatus,
  archiveSpec,
  approveRevision,
  createDraft,
  createProject,
  createProjectSchema,
  createSpec,
  createSpecSchema,
  diffRevisions,
  DomainError,
  exportSpec,
  getProject,
  getSpec,
  importSpec,
  listMembers,
  listProjects,
  listRevisions,
  listSpecs,
  listUsers,
  rejectRevision,
  roleSchema,
  setMember,
  specContentSchema,
  specEditsSchema,
  submitRevision,
  updateDraft,
  updateProject,
  updateProjectSchema,
  updateSpecMeta,
  updateSpecMetaSchema,
  withdrawRevision,
  reviewersSchema,
  addComment,
  anchorSchema,
  answerInputSchema,
  answerQuestion,
  askQuestion,
  auditFilterSchema,
  commentEditSchema,
  commentInputSchema,
  createDecisionFromQuestion,
  createDraftFromQuestion,
  editComment,
  exportAudit,
  getObjectHistory,
  getReview,
  listAudit,
  listComments,
  listMyReviews,
  listMyInbox,
  countMyInbox,
  listQuestions,
  reopenQuestion,
  requestReview,
  resolveThread,
  specKeySchema,
  taskKeySchema,
  verifyAuditChain,
  addTaskEvidence,
  claimTask,
  createPlan,
  createPlanSchema,
  createTask,
  deleteTask,
  evidenceInputSchema,
  getCoverage,
  getPlan,
  getTask,
  getTaskTrace,
  listPlans,
  listTasks,
  rebasePlan,
  rebaseTask,
  removeTaskEvidence,
  taskInputSchema,
  taskStatusSchema,
  updatePlan,
  updatePlanSchema,
  updateTask,
  updateTaskSchema,
  createAgent,
  createAgentSchema,
  createAgentToken,
  createTokenSchema,
  disableAgent,
  getAgent,
  getContextBundle,
  getMe,
  listAgents,
  listAgentTokens,
  revokeAgentToken,
  setAgentScope,
  setAgentScopeSchema,
  updateAgent,
  updateAgentSchema,
  type AuditFilter,
  type Db,
  type RevisionSelector,
  type ServiceContext,
} from '@spechub/core';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { requireActor } from './auth.ts';
import { registerCatalogRoutes } from './routes-catalogs.ts';
import { registerComplianceRoutes } from './routes-compliance.ts';
import { registerChatDecisionRoutes } from './routes-chat.ts';
import { registerWebhookRoutes } from './routes-webhooks.ts';
import { registerWorkingAgreementRoutes } from './routes-working-agreement.ts';
import {
  agentScopeChange,
  agentTokenView,
  agentView,
  auditEntryView,
  auditPage,
  auditVerify,
  commentThreadView,
  commentView,
  contextBundle,
  coverageView,
  createdAgentToken,
  decisionSummary,
  decisionTrace,
  decisionView,
  externalRefView,
  markdownResponse,
  memberView,
  meView,
  myReviewItem,
  inboxView,
  inboxCount,
  noContent,
  pageOf,
  planSummary,
  planView,
  projectView,
  questionView,
  requirementTrace,
  reviewView,
  revisionSummary,
  searchHit,
  specDiff,
  specSummary,
  specTrace,
  specView,
  taskSummary,
  taskTraceView,
  taskView,
  userView,
} from './responses.ts';

/** Lists are wrapped for future cursor pagination (ADR-16); phase 1 returns everything. */
const page = <T>(items: T[]) => ({ items, nextCursor: null });

const etag = (reply: FastifyReply, version: number) => reply.header('ETag', `"${version}"`);

/** Parses `If-Match: "<n>"` (also W/"n" or a bare n). Absent -> undefined (core answers 428). */
export function ifMatch(req: FastifyRequest): number | undefined {
  const raw = req.headers['if-match'];
  if (raw === undefined || raw === '') return undefined;
  const m = /^\s*(?:W\/)?"?(\d{1,15})"?\s*$/.exec(Array.isArray(raw) ? raw[0]! : raw);
  if (!m) {
    throw new DomainError(
      'VALIDATION_FAILED',
      'If-Match must be the ETag of the object, e.g. "3".',
      {
        hint: 'Use the ETag header (or the version field) from the last read.',
      },
    );
  }
  return Number(m[1]);
}

const revisionRef = z
  .string()
  .regex(/^(approved|latest|[1-9]\d*)$/, 'approved, latest or a revision number')
  .describe('approved (default), latest or a revision number');
const toRef = (v: string | undefined): RevisionSelector | undefined =>
  v === undefined ? undefined : v === 'approved' || v === 'latest' ? v : Number(v);

const projectParams = z.object({ key: z.string().min(1).max(64) });
const specParams = projectParams.extend({ spec: z.string().min(1).max(64) });
const revisionParams = specParams.extend({ n: z.coerce.number().int().positive() });
const memberParams = projectParams.extend({ userId: z.uuid() });
/** Payload-less POSTs: the UI sends `{}`; an empty body is accepted too. */
const emptyBody = z.object({}).optional();
const ifMatchHeader = z.looseObject({
  'if-match': z.string().optional().describe('"<version>" from the ETag of the last read'),
});

export function registerApiRoutes(app: FastifyInstance, db: Db): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const ctx = (req: FastifyRequest): ServiceContext => ({
    db,
    actor: requireActor(req),
    requestId: String(req.id),
  });
  const P = '/api/v1/projects/:key';
  const S = `${P}/specs/:spec`;

  r.get(
    '/api/v1/users',
    {
      schema: {
        response: { 200: pageOf(userView) },
        tags: ['users'],
        summary: 'Users of the workspace',
      },
    },
    async (req) => page(await listUsers(ctx(req))),
  );

  // Projects
  r.get(
    '/api/v1/projects',
    {
      schema: {
        response: { 200: pageOf(projectView) },
        tags: ['projects'],
        summary: 'Visible projects',
      },
    },
    async (req) => page(await listProjects(ctx(req))),
  );
  r.post(
    '/api/v1/projects',
    {
      schema: {
        response: { 201: projectView },
        tags: ['projects'],
        summary: 'Create a project',
        body: createProjectSchema,
      },
    },
    async (req, reply) => {
      const p = await createProject(ctx(req), req.body);
      etag(reply, p.version);
      return reply.code(201).send(p);
    },
  );
  r.get(
    P,
    {
      schema: {
        response: { 200: projectView },
        tags: ['projects'],
        summary: 'Get a project',
        params: projectParams,
      },
    },
    async (req, reply) => {
      const p = await getProject(ctx(req), req.params.key);
      etag(reply, p.version);
      return p;
    },
  );
  r.patch(
    P,
    {
      schema: {
        response: { 200: projectView },
        tags: ['projects'],
        summary: 'Update project settings (If-Match)',
        params: projectParams,
        headers: ifMatchHeader,
        body: updateProjectSchema,
      },
    },
    async (req, reply) => {
      const p = await updateProject(ctx(req), req.params.key, req.body, ifMatch(req));
      etag(reply, p.version);
      return p;
    },
  );
  r.get(
    `${P}/members`,
    {
      schema: {
        response: { 200: pageOf(memberView) },
        tags: ['projects'],
        summary: 'Project members',
        params: projectParams,
      },
    },
    async (req) => page(await listMembers(ctx(req), req.params.key)),
  );
  r.put(
    `${P}/members/:userId`,
    {
      schema: {
        response: { 204: noContent },
        tags: ['projects'],
        summary: 'Add a member or change the role',
        params: memberParams,
        body: z.object({ role: roleSchema }),
      },
    },
    async (req, reply) => {
      await setMember(ctx(req), req.params.key, req.params.userId, req.body.role);
      return reply.code(204).send(null);
    },
  );
  r.delete(
    `${P}/members/:userId`,
    {
      schema: {
        response: { 204: noContent },
        tags: ['projects'],
        summary: 'Remove a member',
        params: memberParams,
      },
    },
    async (req, reply) => {
      await setMember(ctx(req), req.params.key, req.params.userId, null);
      return reply.code(204).send(null);
    },
  );

  // Specs
  r.get(
    `${P}/specs`,
    {
      schema: {
        response: { 200: pageOf(specSummary) },
        tags: ['specs'],
        summary: 'Specs of a project',
        params: projectParams,
        querystring: z.object({ includeArchived: z.enum(['true', 'false']).optional() }),
      },
    },
    async (req) =>
      page(
        await listSpecs(ctx(req), req.params.key, {
          includeArchived: req.query.includeArchived === 'true',
        }),
      ),
  );
  r.post(
    `${P}/specs`,
    {
      schema: {
        response: { 201: specView },
        tags: ['specs'],
        summary: 'Create a spec (revision 1 = draft)',
        params: projectParams,
        body: createSpecSchema,
      },
    },
    async (req, reply) => {
      const s = await createSpec(ctx(req), req.params.key, req.body);
      etag(reply, s.version);
      return reply.code(201).send(s);
    },
  );
  r.post(
    `${P}/specs/import`,
    {
      schema: {
        response: { 201: specView },
        tags: ['specs'],
        summary: 'Import a spec from Markdown (text/markdown)',
        params: projectParams,
        body: z.string().min(1).describe('Spec Markdown file (ADR-1)'),
      },
    },
    async (req, reply) => {
      const s = await importSpec(ctx(req), req.params.key, req.body);
      etag(reply, s.version);
      return reply.code(201).send(s);
    },
  );
  r.get(
    S,
    {
      schema: {
        response: { 200: specView },
        tags: ['specs'],
        summary: 'Get a spec (default: latest approved revision)',
        params: specParams,
        querystring: z.object({ revision: revisionRef.optional() }),
      },
    },
    async (req, reply) => {
      const s = await getSpec(ctx(req), req.params.key, req.params.spec, {
        revision: toRef(req.query.revision) ?? 'approved',
      });
      etag(reply, s.version);
      return s;
    },
  );
  r.patch(
    S,
    {
      schema: {
        response: { 200: specView },
        tags: ['specs'],
        summary: 'Update spec metadata (If-Match = spec version)',
        params: specParams,
        headers: ifMatchHeader,
        body: updateSpecMetaSchema,
      },
    },
    async (req, reply) => {
      const s = await updateSpecMeta(
        ctx(req),
        req.params.key,
        req.params.spec,
        req.body,
        ifMatch(req),
      );
      etag(reply, s.version);
      return s;
    },
  );
  r.post(
    `${S}/archive`,
    {
      schema: {
        response: { 200: specView },
        tags: ['specs'],
        summary: 'Archive a spec (If-Match = spec version)',
        params: specParams,
        headers: ifMatchHeader,
        body: emptyBody,
      },
    },
    async (req, reply) => {
      const s = await archiveSpec(ctx(req), req.params.key, req.params.spec, ifMatch(req));
      etag(reply, s.version);
      return s;
    },
  );
  r.get(
    `${S}/revisions`,
    {
      schema: {
        response: { 200: pageOf(revisionSummary) },
        tags: ['revisions'],
        summary: 'Revisions of a spec',
        params: specParams,
      },
    },
    async (req) => page(await listRevisions(ctx(req), req.params.key, req.params.spec)),
  );
  r.post(
    `${S}/revisions`,
    {
      schema: {
        response: { 201: specView },
        tags: ['revisions'],
        summary: 'Create a draft based on the latest approved revision',
        params: specParams,
        body: z
          .object({
            content: specContentSchema.optional(),
            edits: specEditsSchema
              .optional()
              .describe('Targeted edits applied to the base content (instead of content)'),
          })
          .optional(),
      },
    },
    async (req, reply) => {
      const content = req.body?.content;
      const edits = req.body?.edits;
      const s = await createDraft(ctx(req), req.params.key, req.params.spec, {
        ...(content && { content }),
        ...(edits && { edits }),
      });
      etag(reply, s.revision.version);
      return reply.code(201).send(s);
    },
  );
  r.get(
    `${S}/revisions/:n`,
    {
      schema: {
        response: { 200: specView },
        tags: ['revisions'],
        summary: 'Get a revision',
        params: revisionParams,
      },
    },
    async (req, reply) => {
      const s = await getSpec(ctx(req), req.params.key, req.params.spec, {
        revision: req.params.n,
      });
      etag(reply, s.revision.version);
      return s;
    },
  );
  r.put(
    `${S}/revisions/:n`,
    {
      schema: {
        response: { 200: specView },
        tags: ['revisions'],
        summary: 'Replace the content of a draft (If-Match = revision version)',
        params: revisionParams,
        headers: ifMatchHeader,
        body: specContentSchema,
      },
    },
    async (req, reply) => {
      const s = await updateDraft(
        ctx(req),
        req.params.key,
        req.params.spec,
        req.params.n,
        req.body,
        ifMatch(req),
      );
      etag(reply, s.revision.version);
      return s;
    },
  );
  r.post(
    `${S}/revisions/:n/submit`,
    {
      schema: {
        response: { 200: specView },
        tags: ['revisions'],
        summary:
          'Submit a draft for review, optionally naming reviewers (If-Match = revision version)',
        params: revisionParams,
        headers: ifMatchHeader,
        body: z.object({ reviewers: reviewersSchema.optional() }).optional(),
      },
    },
    async (req, reply) => {
      const reviewers = req.body?.reviewers;
      const s = await submitRevision(
        ctx(req),
        req.params.key,
        req.params.spec,
        req.params.n,
        ifMatch(req),
        reviewers ? { reviewers } : {},
      );
      etag(reply, s.revision.version);
      return s;
    },
  );
  const transitions = {
    withdraw: [withdrawRevision, 'Withdraw a revision from review'],
    reject: [rejectRevision, 'Reject a revision (maintainer)'],
  } as const;
  r.post(
    `${S}/revisions/:n/approve`,
    {
      schema: {
        response: { 200: specView },
        tags: ['revisions'],
        summary:
          'Approve a revision (human maintainer; If-Match = revision version). In solo mode open points can be overridden with `override.reason` (REQ-1.28).',
        params: revisionParams,
        headers: ifMatchHeader,
        body: z
          .object({
            override: z
              .object({
                reason: z
                  .string()
                  .max(2000)
                  .describe('Why the open comments/blocking questions are overridden'),
              })
              .optional()
              .describe('Solo mode only: approve despite open points'),
          })
          .optional(),
      },
    },
    async (req, reply) => {
      const override = req.body?.override;
      const s = await approveRevision(
        ctx(req),
        req.params.key,
        req.params.spec,
        req.params.n,
        ifMatch(req),
        override ? { override } : {},
      );
      etag(reply, s.revision.version);
      return s;
    },
  );
  for (const [action, [fn, summary]] of Object.entries(transitions)) {
    r.post(
      `${S}/revisions/:n/${action}`,
      {
        schema: {
          response: { 200: specView },
          tags: ['revisions'],
          summary: `${summary} (If-Match = revision version)`,
          params: revisionParams,
          headers: ifMatchHeader,
          body: emptyBody,
        },
      },
      async (req, reply) => {
        const s = await fn(ctx(req), req.params.key, req.params.spec, req.params.n, ifMatch(req));
        etag(reply, s.revision.version);
        return s;
      },
    );
  }
  r.get(
    `${S}/diff`,
    {
      schema: {
        response: { 200: specDiff },
        tags: ['revisions'],
        summary: 'Structured diff between two revisions',
        params: specParams,
        querystring: z.object({
          from: z.coerce.number().int().positive(),
          to: z.coerce.number().int().positive(),
        }),
      },
    },
    async (req) =>
      diffRevisions(ctx(req), req.params.key, req.params.spec, req.query.from, req.query.to),
  );
  r.get(
    `${S}/export`,
    {
      schema: {
        response: { 200: markdownResponse('Spec Markdown file (ADR-1)') },
        tags: ['specs'],
        summary: 'Export a revision as Markdown',
        params: specParams,
        querystring: z.object({ revision: revisionRef.optional() }),
        produces: ['text/markdown'],
      },
    },
    async (req, reply) => {
      const out = await exportSpec(
        ctx(req),
        req.params.key,
        req.params.spec,
        toRef(req.query.revision),
      );
      const safe = out.filename.replace(/[^A-Za-z0-9._-]/g, '_');
      return reply
        .type('text/markdown; charset=utf-8')
        .header('Content-Disposition', `attachment; filename="${safe}"`)
        .send(out.markdown);
    },
  );

  registerPhase2Routes(app, ctx);
  registerPhase3Routes(app, ctx);
  registerPhase4Routes(app, ctx);
  registerPhase5Routes(app, ctx);
  registerWebhookRoutes(app, ctx);
  registerChatDecisionRoutes(app, ctx);
  registerCatalogRoutes(app, ctx);
  registerComplianceRoutes(app, ctx);
  registerWorkingAgreementRoutes(app, ctx);
}

const decisionStatusSchema = z.enum(['proposed', 'accepted', 'rejected', 'superseded']);
/** Comma-separated list query parameter (`?status=proposed,accepted`). */
const csv = <T extends z.ZodType>(item: T, what: string) =>
  z
    .string()
    .max(200)
    .transform((v, c) => {
      const out: z.output<T>[] = [];
      for (const part of v
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean)) {
        const r = item.safeParse(part);
        if (!r.success) {
          c.addIssue({ code: 'custom', message: `Unknown ${what} "${part}"` });
          return z.NEVER;
        }
        out.push(r.data);
      }
      return out;
    })
    .describe(`Comma-separated ${what} values`);

const decisionParams = z.object({
  key: z.string().min(1).max(64),
  adr: z.string().min(1).max(64),
});
const requirementParams = z.object({
  key: z.string().min(1).max(64),
  req: z.string().min(1).max(64),
});
const refParams = z.object({ key: z.string().min(1).max(64), id: z.string().min(1).max(64) });

function sendMarkdown(reply: FastifyReply, out: { filename: string; markdown: string }) {
  const safe = out.filename.replace(/[^A-Za-z0-9._-]/g, '_');
  return reply
    .type('text/markdown; charset=utf-8')
    .header('Content-Disposition', `attachment; filename="${safe}"`)
    .send(out.markdown);
}

/** Phase 2: decisions, traceability, search, external references (docs/contracts/phase2.md). */
function registerPhase2Routes(
  app: FastifyInstance,
  ctx: (req: FastifyRequest) => ServiceContext,
): void {
  const z2 = app.withTypeProvider<ZodTypeProvider>();
  const P = '/api/v1/projects/:key';
  const D = `${P}/decisions/:adr`;
  const S = `${P}/specs/:spec`;

  z2.get(
    `${P}/decisions`,
    {
      schema: {
        response: { 200: pageOf(decisionSummary) },
        tags: ['decisions'],
        summary: 'Decisions of a project (filter by status, spec, requirement, scope)',
        params: projectParams,
        querystring: z.object({
          status: csv(decisionStatusSchema, 'status').optional(),
          spec: z.string().min(1).max(64).optional(),
          requirement: z.string().min(1).max(64).optional(),
          scope: z.enum(['project', 'spec']).optional(),
        }),
      },
    },
    async (req) => {
      const q = req.query;
      return page(
        await listDecisions(ctx(req), req.params.key, {
          ...(q.status?.length && { status: q.status as DecisionStatus[] }),
          ...(q.spec !== undefined && { spec: q.spec }),
          ...(q.requirement !== undefined && { requirement: q.requirement }),
          ...(q.scope !== undefined && { scope: q.scope }),
        }),
      );
    },
  );
  z2.post(
    `${P}/decisions`,
    {
      schema: {
        response: { 201: decisionView },
        tags: ['decisions'],
        summary: 'Propose a decision',
        params: projectParams,
        body: decisionInputSchema,
      },
    },
    async (req, reply) => {
      const d = await proposeDecision(ctx(req), req.params.key, req.body);
      etag(reply, d.version);
      return reply.code(201).send(d);
    },
  );
  z2.post(
    `${P}/decisions/import`,
    {
      schema: {
        response: { 201: decisionView },
        tags: ['decisions'],
        summary: 'Import a decision from Markdown (text/markdown)',
        params: projectParams,
        body: z.string().min(1).describe('ADR Markdown file (ADR-1)'),
      },
    },
    async (req, reply) => {
      const d = await importDecision(ctx(req), req.params.key, req.body);
      etag(reply, d.version);
      return reply.code(201).send(d);
    },
  );
  z2.get(
    D,
    {
      schema: {
        response: { 200: decisionView },
        tags: ['decisions'],
        summary: 'Get a decision',
        params: decisionParams,
      },
    },
    async (req, reply) => {
      const d = await getDecision(ctx(req), req.params.key, req.params.adr);
      etag(reply, d.version);
      return d;
    },
  );
  z2.put(
    D,
    {
      schema: {
        response: { 200: decisionView },
        tags: ['decisions'],
        summary: 'Replace a proposed decision (If-Match)',
        params: decisionParams,
        headers: ifMatchHeader,
        body: decisionInputSchema,
      },
    },
    async (req, reply) => {
      const d = await updateDecision(
        ctx(req),
        req.params.key,
        req.params.adr,
        req.body,
        ifMatch(req),
      );
      etag(reply, d.version);
      return d;
    },
  );
  z2.post(
    `${D}/accept`,
    {
      schema: {
        response: { 200: decisionView },
        tags: ['decisions'],
        summary:
          'Accept a proposed decision, optionally superseding an accepted one (human maintainer, If-Match)',
        params: decisionParams,
        headers: ifMatchHeader,
        body: z.object({ supersedes: decisionKeySchema.nullable().optional() }).optional(),
      },
    },
    async (req, reply) => {
      const supersedes = req.body?.supersedes ?? undefined;
      const d = await acceptDecision(
        ctx(req),
        req.params.key,
        req.params.adr,
        ifMatch(req),
        supersedes === undefined ? {} : { supersedes },
      );
      etag(reply, d.version);
      return d;
    },
  );
  z2.post(
    `${D}/reject`,
    {
      schema: {
        response: { 200: decisionView },
        tags: ['decisions'],
        summary: 'Reject a proposed decision (human maintainer, If-Match)',
        params: decisionParams,
        headers: ifMatchHeader,
        body: z.object({ reason: z.string().max(5000).nullable().optional() }).optional(),
      },
    },
    async (req, reply) => {
      const d = await rejectDecision(
        ctx(req),
        req.params.key,
        req.params.adr,
        ifMatch(req),
        req.body?.reason ?? null,
      );
      etag(reply, d.version);
      return d;
    },
  );
  z2.put(
    `${D}/links`,
    {
      schema: {
        response: { 200: decisionView },
        tags: ['decisions'],
        summary: 'Replace the spec and requirement links of a decision (If-Match)',
        params: decisionParams,
        headers: ifMatchHeader,
        body: decisionLinksSchema,
      },
    },
    async (req, reply) => {
      const d = await setDecisionLinks(
        ctx(req),
        req.params.key,
        req.params.adr,
        req.body,
        ifMatch(req),
      );
      etag(reply, d.version);
      return d;
    },
  );
  z2.get(
    `${D}/export`,
    {
      schema: {
        response: { 200: markdownResponse('ADR Markdown file (ADR-1)') },
        tags: ['decisions'],
        summary: 'Export a decision as Markdown',
        params: decisionParams,
        produces: ['text/markdown'],
      },
    },
    async (req, reply) =>
      sendMarkdown(reply, await exportDecision(ctx(req), req.params.key, req.params.adr)),
  );

  // Traceability
  z2.get(
    `${P}/requirements/:req/trace`,
    {
      schema: {
        response: { 200: requirementTrace },
        tags: ['trace'],
        summary: 'A requirement with its criteria, linked decisions, tasks and evidence',
        params: requirementParams,
        querystring: z.object({
          revision: z.coerce
            .number()
            .int()
            .min(1)
            .optional()
            .describe(
              'Texts and criteria from this revision (404 if the requirement is not in it)',
            ),
        }),
      },
    },
    async (req) =>
      getRequirementTrace(
        ctx(req),
        req.params.key,
        req.params.req,
        req.query.revision !== undefined ? { revision: req.query.revision } : {},
      ),
  );
  z2.get(
    `${D}/trace`,
    {
      schema: {
        response: { 200: decisionTrace },
        tags: ['trace'],
        summary: 'What a decision affects: specs, requirements with state, tasks and evidence',
        params: decisionParams,
      },
    },
    async (req) => getDecisionTrace(ctx(req), req.params.key, req.params.adr),
  );
  z2.get(
    `${S}/trace`,
    {
      schema: {
        response: { 200: specTrace },
        tags: ['trace'],
        summary: 'Decisions of a spec and per requirement',
        params: specParams,
      },
    },
    async (req) => getSpecTrace(ctx(req), req.params.key, req.params.spec),
  );

  // Search
  z2.get(
    '/api/v1/search',
    {
      schema: {
        response: { 200: pageOf(searchHit) },
        tags: ['search'],
        summary:
          'Full-text search over specs, requirements, decisions and tasks; an exact key (REQ-1.8, AC-1.8.2, ADR-3, TASK-2, PLAN-1, SPEC-1) comes first',
        querystring: z.object({
          q: z.string().max(500),
          project: z.string().min(1).max(64).optional(),
          types: csv(searchTypeSchema, 'type').optional(),
          limit: z.coerce.number().int().min(1).max(100).optional(),
        }),
      },
    },
    async (req) => {
      const q = req.query;
      return page(
        await search(ctx(req), q.project ?? null, q.q, {
          ...(q.types?.length && { types: q.types }),
          ...(q.limit !== undefined && { limit: q.limit }),
        }),
      );
    },
  );

  // External references
  z2.get(
    `${S}/external-refs`,
    {
      schema: {
        response: { 200: pageOf(externalRefView) },
        tags: ['external-refs'],
        summary: 'External references of a spec',
        params: specParams,
      },
    },
    async (req) =>
      page(await listExternalRefs(ctx(req), req.params.key, { spec: req.params.spec })),
  );
  z2.post(
    `${S}/external-refs`,
    {
      schema: {
        response: { 201: externalRefView },
        tags: ['external-refs'],
        summary: 'Add an external reference to a spec',
        params: specParams,
        body: externalRefInputSchema,
      },
    },
    async (req, reply) => {
      const ref = await addExternalRef(
        ctx(req),
        req.params.key,
        { spec: req.params.spec },
        req.body,
      );
      return reply.code(201).send(ref);
    },
  );
  z2.delete(
    `${P}/external-refs/:id`,
    {
      schema: {
        response: { 204: noContent },
        tags: ['external-refs'],
        summary: 'Remove an external reference (maintainer or creator)',
        params: refParams,
      },
    },
    async (req, reply) => {
      await removeExternalRef(ctx(req), req.params.key, req.params.id);
      return reply.code(204).send(null);
    },
  );
}

const commentParams = z.object({ key: z.string().min(1).max(64), id: z.string().min(1).max(64) });
const historyParams = z.object({
  key: z.string().min(1).max(64),
  objectType: z.string().min(1).max(50),
  objectId: z
    .string()
    .min(1)
    .max(300)
    .describe('Audit object id, URL-encoded (e.g. KEY%2FSPEC-1%2F2)'),
});
const auditQuery = auditFilterSchema.extend({
  limit: z.coerce.number().int().min(1).max(200).optional(),
  cursor: z
    .string()
    .regex(/^[1-9]\d{0,18}$/)
    .optional(),
});
const boolQuery = z.enum(['true', 'false']).transform((v) => v === 'true');
const AUDIT_FILTER_KEYS = [
  'actorKind',
  'actorId',
  'action',
  'objectType',
  'objectId',
  'from',
  'to',
] as const;

function auditFilterOf(
  q: Partial<Record<(typeof AUDIT_FILTER_KEYS)[number], string>>,
): AuditFilter {
  const f: Record<string, string> = {};
  for (const k of AUDIT_FILTER_KEYS) if (q[k] !== undefined) f[k] = q[k];
  return f as AuditFilter;
}

/** Phase 3: reviews, comments, questions, audit (docs/contracts/phase3.md). */
function registerPhase3Routes(
  app: FastifyInstance,
  ctx: (req: FastifyRequest) => ServiceContext,
): void {
  const z3 = app.withTypeProvider<ZodTypeProvider>();
  const P = '/api/v1/projects/:key';
  const R = `${P}/specs/:spec/revisions/:n`;

  // Reviews
  z3.post(
    `${R}/review`,
    {
      schema: {
        response: { 200: reviewView },
        tags: ['reviews'],
        summary: 'Request a review (replaces the reviewers of the open request)',
        params: revisionParams,
        body: z.object({ reviewers: reviewersSchema }),
      },
    },
    async (req) =>
      requestReview(ctx(req), req.params.key, req.params.spec, req.params.n, req.body.reviewers),
  );
  z3.get(
    `${R}/review`,
    {
      schema: {
        response: { 200: reviewView.nullable() },
        tags: ['reviews'],
        summary: 'Review state of a revision (null if no review was requested)',
        params: revisionParams,
      },
    },
    async (req, reply) => {
      const review = await getReview(ctx(req), req.params.key, req.params.spec, req.params.n);
      if (review === null) return reply.send(null);
      return review;
    },
  );
  z3.get(
    '/api/v1/me/reviews',
    {
      schema: {
        response: { 200: pageOf(myReviewItem) },
        tags: ['reviews'],
        summary: 'Open review requests naming me as reviewer',
      },
    },
    async (req) => page(await listMyReviews(ctx(req))),
  );
  z3.get(
    '/api/v1/me/inbox',
    {
      schema: {
        response: { 200: inboxView },
        tags: ['reviews'],
        summary:
          'My inbox (REQ-1.31): everything waiting for me that I may act on, grouped by kind (humans only)',
      },
    },
    async (req) => listMyInbox(ctx(req)),
  );
  z3.get(
    '/api/v1/me/inbox/count',
    {
      schema: {
        response: { 200: inboxCount },
        tags: ['reviews'],
        summary: 'Counts of my inbox: total, per kind and per project (humans only)',
      },
    },
    async (req) => countMyInbox(ctx(req)),
  );

  // Comments
  z3.get(
    `${R}/comments`,
    {
      schema: {
        response: { 200: pageOf(commentThreadView) },
        tags: ['comments'],
        summary: 'Comment threads of a revision (resolved ones with includeResolved=true)',
        params: revisionParams,
        querystring: z.object({ includeResolved: boolQuery.optional() }),
      },
    },
    async (req) =>
      page(
        await listComments(ctx(req), req.params.key, req.params.spec, req.params.n, {
          includeResolved: req.query.includeResolved ?? false,
        }),
      ),
  );
  z3.post(
    `${R}/comments`,
    {
      schema: {
        response: { 201: commentView },
        tags: ['comments'],
        summary: 'Add a comment (new thread at anchor, or reply with parentId)',
        params: revisionParams,
        body: commentInputSchema,
      },
    },
    async (req, reply) => {
      const b = req.body;
      const c = await addComment(ctx(req), req.params.key, req.params.spec, req.params.n, {
        body: b.body,
        ...(b.anchor && { anchor: b.anchor }),
        ...(b.parentId && { parentId: b.parentId }),
      });
      etag(reply, c.version);
      return reply.code(201).send(c);
    },
  );
  z3.patch(
    `${P}/comments/:id`,
    {
      schema: {
        response: { 200: commentView },
        tags: ['comments'],
        summary: 'Edit an own comment while the thread is open (If-Match)',
        params: commentParams,
        headers: ifMatchHeader,
        body: commentEditSchema,
      },
    },
    async (req, reply) => {
      const c = await editComment(
        ctx(req),
        req.params.key,
        req.params.id,
        req.body.body,
        ifMatch(req),
      );
      etag(reply, c.version);
      return c;
    },
  );
  z3.post(
    `${P}/comment-threads/:id/resolve`,
    {
      schema: {
        response: { 200: commentThreadView },
        tags: ['comments'],
        summary: 'Resolve or reopen a comment thread',
        params: commentParams,
        body: z.object({ resolved: z.boolean() }),
      },
    },
    async (req) => resolveThread(ctx(req), req.params.key, req.params.id, req.body.resolved),
  );

  // Questions
  z3.get(
    `${P}/questions`,
    {
      schema: {
        response: { 200: pageOf(questionView) },
        tags: ['questions'],
        summary: 'Questions of a project (filter by spec, task, status, blocking)',
        params: projectParams,
        querystring: z.object({
          spec: z.string().min(1).max(64).optional(),
          task: z.string().min(1).max(64).optional(),
          status: z.enum(['open', 'answered']).optional(),
          blocking: boolQuery.optional(),
        }),
      },
    },
    async (req) => {
      const q = req.query;
      return page(
        await listQuestions(ctx(req), req.params.key, {
          ...(q.spec !== undefined && { spec: q.spec }),
          ...(q.task !== undefined && { task: q.task }),
          ...(q.status !== undefined && { status: q.status }),
          ...(q.blocking !== undefined && { blocking: q.blocking }),
        }),
      );
    },
  );
  z3.post(
    `${P}/questions`,
    {
      schema: {
        response: { 201: questionView },
        tags: ['questions'],
        summary: 'Ask a question on a spec (optionally anchored) or a task',
        params: projectParams,
        body: z.object({
          spec: specKeySchema.optional(),
          task: taskKeySchema.optional(),
          anchor: anchorSchema.nullable().optional(),
          text: z.string().max(20000),
          blocking: z.boolean().optional(),
        }),
      },
    },
    async (req, reply) => {
      const b = req.body;
      if ((b.spec === undefined) === (b.task === undefined)) {
        throw new DomainError('VALIDATION_FAILED', 'Give exactly one of spec or task.', {
          hint: 'Ask on a spec (spec, optional anchor) or on a task (task).',
        });
      }
      const target =
        b.spec !== undefined ? { spec: b.spec, anchor: b.anchor ?? null } : { task: b.task! };
      const q = await askQuestion(ctx(req), req.params.key, target, {
        text: b.text,
        ...(b.blocking !== undefined && { blocking: b.blocking }),
      });
      etag(reply, q.version);
      return reply.code(201).send(q);
    },
  );
  z3.post(
    `${P}/questions/:id/answer`,
    {
      schema: {
        response: { 200: questionView },
        tags: ['questions'],
        summary: 'Answer an open question (human contributor+, If-Match)',
        params: commentParams,
        headers: ifMatchHeader,
        body: answerInputSchema,
      },
    },
    async (req, reply) => {
      const q = await answerQuestion(
        ctx(req),
        req.params.key,
        req.params.id,
        req.body.answer,
        ifMatch(req),
      );
      etag(reply, q.version);
      return q;
    },
  );
  z3.post(
    `${P}/questions/:id/reopen`,
    {
      schema: {
        response: { 200: questionView },
        tags: ['questions'],
        summary: 'Reopen an answered question (maintainer+, If-Match)',
        params: commentParams,
        headers: ifMatchHeader,
        body: emptyBody,
      },
    },
    async (req, reply) => {
      const q = await reopenQuestion(ctx(req), req.params.key, req.params.id, ifMatch(req));
      etag(reply, q.version);
      return q;
    },
  );
  z3.post(
    `${P}/questions/:id/decision`,
    {
      schema: {
        response: { 201: decisionView },
        tags: ['questions'],
        summary: 'Create a proposed ADR from an answered question',
        params: commentParams,
        body: emptyBody,
      },
    },
    async (req, reply) => {
      const d = await createDecisionFromQuestion(ctx(req), req.params.key, req.params.id);
      etag(reply, d.version);
      return reply.code(201).send(d);
    },
  );
  z3.post(
    `${P}/questions/:id/draft`,
    {
      schema: {
        response: { 201: specView },
        tags: ['questions'],
        summary: 'Create a draft revision from an answered question',
        params: commentParams,
        body: emptyBody,
      },
    },
    async (req, reply) => {
      const s = await createDraftFromQuestion(ctx(req), req.params.key, req.params.id);
      etag(reply, s.revision.version);
      return reply.code(201).send(s);
    },
  );

  // Audit
  z3.get(
    `${P}/audit`,
    {
      schema: {
        response: { 200: auditPage },
        tags: ['audit'],
        summary: 'Audit log of a project, newest first (maintainer+)',
        params: projectParams,
        querystring: auditQuery,
      },
    },
    async (req) => {
      const q = req.query;
      return listAudit(ctx(req), req.params.key, auditFilterOf(q), {
        ...(q.limit !== undefined && { limit: q.limit }),
        ...(q.cursor !== undefined && { cursor: q.cursor }),
      });
    },
  );
  z3.get(
    `${P}/audit/export`,
    {
      schema: {
        response: {
          200: {
            description: 'Audit entries as CSV (default) or a JSON array',
            content: {
              'text/csv': { schema: z.string() },
              'application/json': { schema: z.array(auditEntryView) },
            },
          },
        },
        tags: ['audit'],
        summary: 'Export the (filtered) audit log of a project as CSV or JSON (streamed)',
        params: projectParams,
        querystring: auditFilterSchema.extend({ format: z.enum(['csv', 'json']).default('csv') }),
        produces: ['text/csv', 'application/json'],
      },
    },
    async (req, reply) => {
      const format = req.query.format;
      const it = exportAudit(ctx(req), req.params.key, auditFilterOf(req.query), format)[
        Symbol.asyncIterator
      ]();
      // The first chunk is pulled before replying, so permission errors become problems.
      const first = await it.next();
      async function* rest() {
        if (!first.done) yield first.value;
        for (;;) {
          const n = await it.next();
          if (n.done) return;
          yield n.value;
        }
      }
      const day = new Date().toISOString().slice(0, 10);
      const filename = `audit-${req.params.key}-${day}.${format}`.replace(/[^A-Za-z0-9._-]/g, '_');
      return reply
        .type(format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8')
        .header('Content-Disposition', `attachment; filename="${filename}"`)
        .send(Readable.from(rest()) as never);
    },
  );
  z3.get(
    `${P}/history/:objectType/:objectId`,
    {
      schema: {
        response: { 200: pageOf(auditEntryView) },
        tags: ['audit'],
        summary: 'History of one object (spec, spec_revision, decision, comment, question …)',
        params: historyParams,
      },
    },
    async (req) =>
      page(
        await getObjectHistory(
          ctx(req),
          req.params.key,
          req.params.objectType,
          req.params.objectId,
        ),
      ),
  );
  z3.get(
    '/api/v1/audit/verify',
    {
      schema: {
        response: { 200: auditVerify },
        tags: ['audit'],
        summary: 'Verify the audit hash chain (workspace admin)',
      },
    },
    async (req) => verifyAuditChain(ctx(req)),
  );
}

const planParams = z.object({ key: z.string().min(1).max(64), plan: z.string().min(1).max(64) });
const taskParams = z.object({ key: z.string().min(1).max(64), task: z.string().min(1).max(64) });
const evidenceParams = taskParams.extend({ id: z.string().min(1).max(64) });

/** Phase 4: plans, tasks, evidence, coverage (docs/contracts/phase4.md). */
function registerPhase4Routes(
  app: FastifyInstance,
  ctx: (req: FastifyRequest) => ServiceContext,
): void {
  const z4 = app.withTypeProvider<ZodTypeProvider>();
  const P = '/api/v1/projects/:key';
  const PL = `${P}/plans/:plan`;
  const T = `${P}/tasks/:task`;

  // Plans
  z4.get(
    `${P}/plans`,
    {
      schema: {
        response: { 200: pageOf(planSummary) },
        tags: ['plans'],
        summary: 'Plans of a project (filter by spec, stale)',
        params: projectParams,
        querystring: z.object({
          spec: z.string().min(1).max(64).optional(),
          stale: boolQuery.optional(),
        }),
      },
    },
    async (req) => {
      const q = req.query;
      return page(
        await listPlans(ctx(req), req.params.key, {
          ...(q.spec !== undefined && { spec: q.spec }),
          ...(q.stale !== undefined && { stale: q.stale }),
        }),
      );
    },
  );
  z4.post(
    `${P}/plans`,
    {
      schema: {
        response: { 201: planView },
        tags: ['plans'],
        summary: 'Create a plan for an approved spec revision (contributor+)',
        params: projectParams,
        body: createPlanSchema,
      },
    },
    async (req, reply) => {
      const p = await createPlan(ctx(req), req.params.key, req.body);
      etag(reply, p.version);
      return reply.code(201).send(p);
    },
  );
  z4.get(
    PL,
    {
      schema: {
        response: { 200: planView },
        tags: ['plans'],
        summary: 'A plan with its tasks',
        params: planParams,
      },
    },
    async (req, reply) => {
      const p = await getPlan(ctx(req), req.params.key, req.params.plan);
      etag(reply, p.version);
      return p;
    },
  );
  z4.patch(
    PL,
    {
      schema: {
        response: { 200: planView },
        tags: ['plans'],
        summary: 'Update title or approach of a plan (If-Match)',
        params: planParams,
        headers: ifMatchHeader,
        body: updatePlanSchema,
      },
    },
    async (req, reply) => {
      const p = await updatePlan(ctx(req), req.params.key, req.params.plan, req.body, ifMatch(req));
      etag(reply, p.version);
      return p;
    },
  );
  z4.post(
    `${PL}/rebase`,
    {
      schema: {
        response: { 200: planView },
        tags: ['plans'],
        summary: 'Move a plan to the latest approved revision (If-Match; force: maintainer+)',
        params: planParams,
        headers: ifMatchHeader,
        body: z.object({ force: z.boolean().optional() }).optional(),
      },
    },
    async (req, reply) => {
      const p = await rebasePlan(ctx(req), req.params.key, req.params.plan, ifMatch(req), {
        force: req.body?.force ?? false,
      });
      etag(reply, p.version);
      return p;
    },
  );
  z4.post(
    `${PL}/tasks`,
    {
      schema: {
        response: { 201: taskView },
        tags: ['tasks'],
        summary: 'Create a task in a plan (contributor+)',
        params: planParams,
        body: taskInputSchema,
      },
    },
    async (req, reply) => {
      const t = await createTask(ctx(req), req.params.key, req.params.plan, req.body);
      etag(reply, t.version);
      return reply.code(201).send(t);
    },
  );

  // Tasks
  z4.get(
    `${P}/tasks`,
    {
      schema: {
        response: { 200: pageOf(taskSummary) },
        tags: ['tasks'],
        summary: 'Tasks of a project (filter by plan, spec, status, assignee, stale, requirement)',
        params: projectParams,
        querystring: z.object({
          plan: z.string().min(1).max(64).optional(),
          spec: z.string().min(1).max(64).optional(),
          status: csv(taskStatusSchema, 'status').optional(),
          assignee: z.string().min(1).max(64).optional().describe('"me" or a user/agent id'),
          stale: boolQuery.optional(),
          requirement: z.string().min(1).max(64).optional(),
        }),
      },
    },
    async (req) => {
      const q = req.query;
      return page(
        await listTasks(ctx(req), req.params.key, {
          ...(q.plan !== undefined && { plan: q.plan }),
          ...(q.spec !== undefined && { spec: q.spec }),
          ...(q.status?.length && { status: q.status }),
          ...(q.assignee !== undefined && { assignee: q.assignee }),
          ...(q.stale !== undefined && { stale: q.stale }),
          ...(q.requirement !== undefined && { requirement: q.requirement }),
        }),
      );
    },
  );
  z4.get(
    T,
    {
      schema: {
        response: { 200: taskView },
        tags: ['tasks'],
        summary: 'A task',
        params: taskParams,
      },
    },
    async (req, reply) => {
      const t = await getTask(ctx(req), req.params.key, req.params.task);
      etag(reply, t.version);
      return t;
    },
  );
  z4.patch(
    T,
    {
      schema: {
        response: { 200: taskView },
        tags: ['tasks'],
        summary: 'Update a task: content, links, assignee (contributor+), status, notes (If-Match)',
        params: taskParams,
        headers: ifMatchHeader,
        body: updateTaskSchema,
      },
    },
    async (req, reply) => {
      const t = await updateTask(ctx(req), req.params.key, req.params.task, req.body, ifMatch(req));
      etag(reply, t.version);
      return t;
    },
  );
  z4.delete(
    T,
    {
      schema: {
        response: { 204: noContent },
        tags: ['tasks'],
        summary: 'Delete a todo task without evidence (maintainer+, If-Match)',
        params: taskParams,
        headers: ifMatchHeader,
      },
    },
    async (req, reply) => {
      await deleteTask(ctx(req), req.params.key, req.params.task, ifMatch(req));
      return reply.code(204).send(null);
    },
  );
  z4.post(
    `${T}/claim`,
    {
      schema: {
        response: { 200: taskView },
        tags: ['tasks'],
        summary: 'Assign yourself and start the task (If-Match optional)',
        params: taskParams,
        headers: ifMatchHeader,
        body: emptyBody,
      },
    },
    async (req, reply) => {
      const t = await claimTask(ctx(req), req.params.key, req.params.task, ifMatch(req));
      etag(reply, t.version);
      return t;
    },
  );
  z4.post(
    `${T}/evidence`,
    {
      schema: {
        response: { 201: taskView },
        tags: ['tasks'],
        summary: 'Add evidence (PR, commit, test run, other) to a task',
        params: taskParams,
        body: evidenceInputSchema,
      },
    },
    async (req, reply) => {
      const t = await addTaskEvidence(ctx(req), req.params.key, req.params.task, req.body);
      etag(reply, t.version);
      return reply.code(201).send(t);
    },
  );
  z4.delete(
    `${T}/evidence/:id`,
    {
      schema: {
        response: { 200: taskView },
        tags: ['tasks'],
        summary: 'Remove evidence from a task (contributor+)',
        params: evidenceParams,
      },
    },
    async (req, reply) => {
      const t = await removeTaskEvidence(ctx(req), req.params.key, req.params.task, req.params.id);
      etag(reply, t.version);
      return t;
    },
  );
  z4.post(
    `${T}/rebase`,
    {
      schema: {
        response: { 200: taskView },
        tags: ['tasks'],
        summary: 'Align a task to the latest approved revision and clear stale (If-Match)',
        params: taskParams,
        headers: ifMatchHeader,
        body: emptyBody,
      },
    },
    async (req, reply) => {
      const t = await rebaseTask(ctx(req), req.params.key, req.params.task, ifMatch(req));
      etag(reply, t.version);
      return t;
    },
  );
  z4.get(
    `${T}/trace`,
    {
      schema: {
        response: { 200: taskTraceView },
        tags: ['trace'],
        summary: 'A task with its requirement/criterion texts and linked decisions',
        params: taskParams,
      },
    },
    async (req) => getTaskTrace(ctx(req), req.params.key, req.params.task),
  );
  z4.get(
    `${P}/specs/:spec/coverage`,
    {
      schema: {
        response: { 200: coverageView },
        tags: ['plans'],
        summary: 'Coverage of requirements and criteria by tasks (default: latest approved)',
        params: specParams,
        querystring: z.object({ revision: z.coerce.number().int().positive().optional() }),
      },
    },
    async (req) => getCoverage(ctx(req), req.params.key, req.params.spec, req.query.revision),
  );

  // External references on tasks
  z4.get(
    `${T}/external-refs`,
    {
      schema: {
        response: { 200: pageOf(externalRefView) },
        tags: ['external-refs'],
        summary: 'External references of a task',
        params: taskParams,
      },
    },
    async (req) =>
      page(await listExternalRefs(ctx(req), req.params.key, { task: req.params.task })),
  );
  z4.post(
    `${T}/external-refs`,
    {
      schema: {
        response: { 201: externalRefView },
        tags: ['external-refs'],
        summary: 'Add an external reference to a task',
        params: taskParams,
        body: externalRefInputSchema,
      },
    },
    async (req, reply) => {
      const ref = await addExternalRef(
        ctx(req),
        req.params.key,
        { task: req.params.task },
        req.body,
      );
      return reply.code(201).send(ref);
    },
  );
}

const agentParams = z.object({ id: z.string().min(1).max(64) });
const tokenParams = agentParams.extend({ tokenId: z.string().min(1).max(64) });
const agentScopeParams = z.object({
  key: z.string().min(1).max(64),
  id: z.string().min(1).max(64),
});
const contextQuery = z.object({
  format: z
    .enum(['markdown', 'json'])
    .optional()
    .describe(
      'markdown (default) or json ({ markdown, meta }); Accept: application/json also selects JSON',
    ),
});
const contextResponse = {
  200: {
    description: 'Context bundle as Markdown (default) or JSON { markdown, meta }',
    content: {
      'text/markdown': { schema: z.string() },
      'application/json': { schema: contextBundle },
    },
  },
};

/** JSON when asked for explicitly (`?format=json`) or preferred by Accept over Markdown. */
function wantsJson(req: FastifyRequest, format: 'markdown' | 'json' | undefined): boolean {
  if (format !== undefined) return format === 'json';
  const accept = String(req.headers.accept ?? '');
  return accept.includes('application/json') && !accept.includes('text/markdown');
}

/** Phase 5: agents, scopes, tokens, identity, context bundle (docs/contracts/phase5.md). */
function registerPhase5Routes(
  app: FastifyInstance,
  ctx: (req: FastifyRequest) => ServiceContext,
): void {
  const z5 = app.withTypeProvider<ZodTypeProvider>();
  const A = '/api/v1/agents/:id';
  const tags = ['agents'];

  z5.get(
    '/api/v1/me',
    {
      schema: {
        tags: ['users'],
        summary: 'The caller: a human with project roles or an agent with its scopes',
        response: { 200: meView },
      },
    },
    async (req) => getMe(ctx(req)),
  );

  // Agents
  z5.get(
    '/api/v1/agents',
    {
      schema: {
        tags,
        summary: 'Agents visible to the caller (filter by project with a scope there)',
        querystring: z.object({ project: z.string().min(1).max(64).optional() }),
        response: { 200: pageOf(agentView) },
      },
    },
    async (req) =>
      page(
        await listAgents(ctx(req), {
          ...(req.query.project !== undefined && { project: req.query.project }),
        }),
      ),
  );
  z5.post(
    '/api/v1/agents',
    {
      schema: {
        tags,
        summary: 'Create an agent (workspace admin; project admins must give project and scope)',
        body: createAgentSchema,
        response: { 201: agentView },
      },
    },
    async (req, reply) => reply.code(201).send(await createAgent(ctx(req), req.body)),
  );
  z5.get(
    A,
    { schema: { tags, summary: 'An agent', params: agentParams, response: { 200: agentView } } },
    async (req) => getAgent(ctx(req), req.params.id),
  );
  z5.patch(
    A,
    {
      schema: {
        tags,
        summary: 'Rename, describe, disable or re-enable an agent',
        params: agentParams,
        body: updateAgentSchema,
        response: { 200: agentView },
      },
    },
    async (req) => updateAgent(ctx(req), req.params.id, req.body),
  );
  z5.delete(
    A,
    {
      schema: {
        tags,
        summary: 'Disable an agent (its tokens stop working immediately)',
        params: agentParams,
        response: { 200: agentView },
      },
    },
    async (req) => disableAgent(ctx(req), req.params.id),
  );

  // Scopes
  z5.put(
    '/api/v1/projects/:key/agents/:id/scope',
    {
      schema: {
        tags,
        summary: 'Set the scope of an agent in a project (project admin)',
        params: agentScopeParams,
        body: setAgentScopeSchema,
        response: { 200: agentScopeChange },
      },
    },
    async (req) => setAgentScope(ctx(req), req.params.key, req.params.id, req.body.scope),
  );
  z5.delete(
    '/api/v1/projects/:key/agents/:id/scope',
    {
      schema: {
        tags,
        summary: 'Remove the scope of an agent in a project (project admin)',
        params: agentScopeParams,
        response: { 200: agentScopeChange },
      },
    },
    async (req) => setAgentScope(ctx(req), req.params.key, req.params.id, null),
  );

  // Tokens
  z5.get(
    `${A}/tokens`,
    {
      schema: {
        tags,
        summary: 'Tokens of an agent (never the secret)',
        params: agentParams,
        response: { 200: pageOf(agentTokenView) },
      },
    },
    async (req) => page(await listAgentTokens(ctx(req), req.params.id)),
  );
  z5.post(
    `${A}/tokens`,
    {
      schema: {
        tags,
        summary: 'Create a token (expiry mandatory, max 365 days); the plaintext is returned once',
        params: agentParams,
        body: createTokenSchema,
        response: { 201: createdAgentToken },
      },
    },
    async (req, reply) => {
      reply.header('Cache-Control', 'no-store');
      return reply.code(201).send(await createAgentToken(ctx(req), req.params.id, req.body));
    },
  );
  z5.post(
    `${A}/tokens/:tokenId/revoke`,
    {
      schema: {
        tags,
        summary: 'Revoke a token immediately',
        params: tokenParams,
        body: emptyBody,
        response: { 200: agentTokenView },
      },
    },
    async (req) => revokeAgentToken(ctx(req), req.params.id, req.params.tokenId),
  );

  // Context bundle
  z5.get(
    '/api/v1/projects/:key/tasks/:task/context',
    {
      schema: {
        tags: ['context'],
        summary: 'Context bundle of a task for agents (Markdown; JSON with ?format=json)',
        params: taskParams,
        querystring: contextQuery,
        produces: ['text/markdown', 'application/json'],
        response: contextResponse,
      },
    },
    async (req, reply) => {
      const b = await getContextBundle(ctx(req), req.params.key, { task: req.params.task });
      if (wantsJson(req, req.query.format)) return reply.type('application/json').send(b);
      return reply.type('text/markdown; charset=utf-8').send(b.markdown);
    },
  );
  z5.get(
    '/api/v1/projects/:key/specs/:spec/context',
    {
      schema: {
        tags: ['context'],
        summary:
          'Context bundle of a spec (default: latest approved revision; Markdown, JSON with ?format=json)',
        params: specParams,
        querystring: contextQuery.extend({
          revision: z.coerce.number().int().positive().optional(),
        }),
        produces: ['text/markdown', 'application/json'],
        response: contextResponse,
      },
    },
    async (req, reply) => {
      const b = await getContextBundle(ctx(req), req.params.key, {
        spec: req.params.spec,
        ...(req.query.revision !== undefined && { revision: req.query.revision }),
      });
      if (wantsJson(req, req.query.format)) return reply.type('application/json').send(b);
      return reply.type('text/markdown; charset=utf-8').send(b.markdown);
    },
  );
}
