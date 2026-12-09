import {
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
}
