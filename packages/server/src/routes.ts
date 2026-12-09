import {
  acceptDecision,
  addExternalRef,
  decisionInputSchema,
  decisionKeySchema,
  decisionLinksSchema,
  exportDecision,
  externalRefInputSchema,
  getDecision,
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
  submitRevision,
  updateDraft,
  updateProject,
  updateProjectSchema,
  updateSpecMeta,
  updateSpecMetaSchema,
  withdrawRevision,
  type Db,
  type RevisionSelector,
  type ServiceContext,
} from '@spechub/core';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { requireActor } from './auth.ts';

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
    { schema: { tags: ['users'], summary: 'Users of the workspace' } },
    async (req) => page(await listUsers(ctx(req))),
  );

  // Projects
  r.get(
    '/api/v1/projects',
    { schema: { tags: ['projects'], summary: 'Visible projects' } },
    async (req) => page(await listProjects(ctx(req))),
  );
  r.post(
    '/api/v1/projects',
    { schema: { tags: ['projects'], summary: 'Create a project', body: createProjectSchema } },
    async (req, reply) => {
      const p = await createProject(ctx(req), req.body);
      etag(reply, p.version);
      return reply.code(201).send(p);
    },
  );
  r.get(
    P,
    { schema: { tags: ['projects'], summary: 'Get a project', params: projectParams } },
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
    { schema: { tags: ['projects'], summary: 'Project members', params: projectParams } },
    async (req) => page(await listMembers(ctx(req), req.params.key)),
  );
  r.put(
    `${P}/members/:userId`,
    {
      schema: {
        tags: ['projects'],
        summary: 'Add a member or change the role',
        params: memberParams,
        body: z.object({ role: roleSchema }),
      },
    },
    async (req, reply) => {
      await setMember(ctx(req), req.params.key, req.params.userId, req.body.role);
      return reply.code(204).send();
    },
  );
  r.delete(
    `${P}/members/:userId`,
    { schema: { tags: ['projects'], summary: 'Remove a member', params: memberParams } },
    async (req, reply) => {
      await setMember(ctx(req), req.params.key, req.params.userId, null);
      return reply.code(204).send();
    },
  );

  // Specs
  r.get(
    `${P}/specs`,
    {
      schema: {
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
    { schema: { tags: ['revisions'], summary: 'Revisions of a spec', params: specParams } },
    async (req) => page(await listRevisions(ctx(req), req.params.key, req.params.spec)),
  );
  r.post(
    `${S}/revisions`,
    {
      schema: {
        tags: ['revisions'],
        summary: 'Create a draft based on the latest approved revision',
        params: specParams,
        body: z.object({ content: specContentSchema.optional() }).optional(),
      },
    },
    async (req, reply) => {
      const content = req.body?.content;
      const s = await createDraft(
        ctx(req),
        req.params.key,
        req.params.spec,
        content ? { content } : {},
      );
      etag(reply, s.revision.version);
      return reply.code(201).send(s);
    },
  );
  r.get(
    `${S}/revisions/:n`,
    { schema: { tags: ['revisions'], summary: 'Get a revision', params: revisionParams } },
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
  const transitions = {
    submit: [submitRevision, 'Submit a draft for review'],
    withdraw: [withdrawRevision, 'Withdraw a revision from review'],
    approve: [approveRevision, 'Approve a revision (human maintainer)'],
    reject: [rejectRevision, 'Reject a revision (maintainer)'],
  } as const;
  for (const [action, [fn, summary]] of Object.entries(transitions)) {
    r.post(
      `${S}/revisions/:n/${action}`,
      {
        schema: {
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
    { schema: { tags: ['decisions'], summary: 'Get a decision', params: decisionParams } },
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
        tags: ['trace'],
        summary: 'A requirement with its criteria and linked decisions',
        params: requirementParams,
      },
    },
    async (req) => getRequirementTrace(ctx(req), req.params.key, req.params.req),
  );
  z2.get(
    `${S}/trace`,
    {
      schema: {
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
        tags: ['search'],
        summary: 'Full-text search over specs, requirements and decisions',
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
        tags: ['external-refs'],
        summary: 'Remove an external reference (maintainer or creator)',
        params: refParams,
      },
    },
    async (req, reply) => {
      await removeExternalRef(ctx(req), req.params.key, req.params.id);
      return reply.code(204).send();
    },
  );
}
