import {
  addCatalogComment,
  catalogUpdateSourceSchema,
  checkCatalogUpdate,
  exportCatalog,
  exportSoaOscal,
  DomainError,
  importCatalog,
  importCatalogSchema,
  installCatalogTemplate,
  installCatalogTemplateSchema,
  listCatalogTemplates,
  previewCatalogImport,
  previewCatalogImportSchema,
  removeCatalogUpdateSource,
  setCatalogUpdateSource,
  type CatalogImportPreview,
  type CatalogTemplateView,
  type CatalogUpdateCheck,
  type CatalogUpdateSourceView,
  agentCatalogScopeSchema,
  approveCatalogRevision,
  catalogCommentInputSchema,
  catalogEditsSchema,
  commentEditSchema,
  createCatalog,
  createCatalogRevision,
  createCatalogRevisionSchema,
  createCatalogSchema,
  diffCatalogRevisions,
  editCatalogComment,
  editCatalogRevision,
  getCatalog,
  getCatalogHistory,
  getCatalogRevision,
  getControl,
  getWorkspaceSettings,
  listCatalogComments,
  listCatalogRevisions,
  listCatalogs,
  listWorkspaceRoles,
  rejectCatalogRevision,
  resolveCatalogThread,
  setAgentCatalogScope,
  setWorkspaceRole,
  submitCatalogRevision,
  updateCatalog,
  updateCatalogSchema,
  updateWorkspaceSettings,
  withdrawCatalogRevision,
  workspaceSettingsSchema,
  type AgentCatalogScopeChange,
  type CatalogCommentThreadView,
  type CatalogCommentView,
  type CatalogDiff,
  type CatalogRevisionSelector,
  type CatalogRevisionSummary,
  type CatalogRevisionView,
  type CatalogSummary,
  type CatalogView,
  type ControlView,
  type ServiceContext,
  type WorkspaceRoleView,
  type WorkspaceSettingsView,
} from '@spechub/core';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { auditEntryView, noContent, pageOf } from './responses.ts';
import { ifMatch } from './routes.ts';

/** Compliance catalogs at workspace level (SPEC-2, docs/contracts/phase7.md, milestone 1). */
const o = z.looseObject;
const ts = z.string().describe('ISO 8601 timestamp');
const nts = ts.nullable();
const revisionStatus = z.enum(['draft', 'in_review', 'approved', 'superseded', 'rejected']);
const actorKind = z.enum(['human', 'agent', 'system']);
const agentScope = z.enum(['read', 'propose']);
const catalogKind = z.enum(['external', 'internal']);

const prop = o({ name: z.string(), value: z.string() });
const link = o({ href: z.string() });

export const catalogSource = o({
  publisher: z.string(),
  url: z.string().nullable(),
  edition: z.string(),
  publishedAt: z.string().nullable(),
  licence: z.string(),
  attribution: z.string(),
  textRestricted: z
    .boolean()
    .describe('Licensed text (ADR-19): templates and template exports carry no control text'),
});

const counts = o({
  groups: z.number().int(),
  controls: z.number().int(),
  withdrawn: z.number().int(),
});

export const catalogRevisionSummary = o({
  catalog: z.string(),
  number: z.number().int(),
  status: revisionStatus,
  basedOn: z.number().int().nullable(),
  author: z.string(),
  authorKind: actorKind,
  authorId: z.string().nullable(),
  note: z.string().nullable(),
  createdAt: ts,
  submittedAt: nts,
  decidedAt: nts,
  approvedAt: nts,
  approvedBy: z.array(z.string()),
  counts,
  version: z.number().int(),
});

const catalogAnchor = o({ kind: z.enum(['catalog', 'group', 'control']), key: z.string() });
const chatOrigin = o({
  chatDecisionId: z.string(),
  mode: z.enum(['confirm', 'delegation']),
  agentId: z.string(),
  agentLabel: z.string(),
  tokenId: z.string(),
  quote: z.string(),
  recordedAt: ts,
});
const catalogApproval = o({
  userId: z.string(),
  displayName: z.string(),
  approvedAt: ts,
  override: z.boolean(),
  overrideReason: z.string().nullable(),
  openPoints: o({ openComments: z.array(o({ id: z.string(), anchor: catalogAnchor })) })
    .nullable()
    .describe('Open comments at the time of an override approval (solo mode)'),
  viaChat: chatOrigin.nullable(),
});

const metadata = o({
  title: z.string().optional(),
  version: z.string().optional(),
  published: z.string().nullable().optional(),
  lastModified: z.string().nullable().optional(),
  oscalVersion: z.string().optional(),
  props: z.array(prop).optional(),
  links: z.array(link).optional(),
});

export const catalogGroup = o({
  id: z.string(),
  parentId: z.string().nullable(),
  class: z.string().nullable(),
  title: z.string(),
  order: z.number().int(),
  extra: z.unknown().describe('Opaque OSCAL fields (ADR-24)'),
});

export const catalogControl = o({
  id: z.string(),
  groupId: z.string().nullable(),
  parentControlId: z.string().nullable(),
  label: z.string().nullable(),
  class: z.string().nullable(),
  title: z.string(),
  statement: z.string().describe('Markdown; parameter insertions stay as {{ insert: param, id }}'),
  guidance: z.string(),
  props: z.array(prop),
  links: z.array(link),
  withdrawn: z.boolean(),
  altId: z.string().nullable(),
  order: z.number().int(),
  extra: z.unknown().describe('Opaque OSCAL fields (ADR-24)'),
});

export const catalogRevisionView = catalogRevisionSummary.extend({
  metadata,
  oscalExtra: z.unknown(),
  approvals: z.array(catalogApproval),
  requiredApprovals: z.number().int(),
  approvalMode: z.enum(['team', 'solo']),
  groups: z.array(catalogGroup).describe('Document order; empty with content=false'),
  controls: z.array(catalogControl).describe('Document order; empty with content=false'),
});

export const catalogSummary = o({
  key: z.string(),
  title: z.string(),
  description: z.string(),
  kind: catalogKind,
  source: catalogSource,
  latestApproved: z.number().int().nullable(),
  openDrafts: z.number().int(),
  version: z.number().int(),
  createdAt: ts,
  updatedAt: ts,
});

export const catalogUpdateSourceView = o({
  kind: z.literal('url'),
  url: z.string(),
  format: z.literal('oscal-json'),
  interval: z.enum(['daily', 'weekly']),
  lastCheckedAt: nts,
  lastStatus: z
    .string()
    .nullable()
    .describe('unchanged, unchanged content, draft revision N created, pending: …, error: …'),
});

export const catalogView = catalogSummary.extend({
  updateSource: catalogUpdateSourceView.nullable(),
  revisions: z.array(catalogRevisionSummary),
});

const diffSummary = o({
  added: z.number().int(),
  removed: z.number().int(),
  changed: z.number().int(),
  renamed: z.number().int(),
});

export const catalogUpdateCheck = o({
  catalog: z.string(),
  changed: z.boolean().describe('A new draft revision was created'),
  revision: z.number().int().optional().describe('The created draft revision'),
  status: z.string(),
  summary: diffSummary.optional().describe('Diff against the latest approved revision'),
});

export const catalogImportPreview = o({
  title: z.string(),
  version: z.string(),
  oscalVersion: z.string(),
  published: z.string().nullable(),
  counts,
  suggestedKey: z.string().describe('Free key derived from the title'),
  catalog: z.string().describe('Key the import would use'),
  exists: z.boolean().describe('true: the import adds a draft revision to this catalog'),
  sha256: z.string(),
});

export const catalogTemplateView = o({
  key: z.string(),
  title: z.string(),
  description: z.string(),
  language: z.string(),
  source: catalogSource,
  notice: z.string().describe('NOTICE.md of the template (source, licence, attribution)'),
  installed: z.boolean().describe('A catalog with the template key exists'),
});

const controlFields = o({
  label: z.string().nullable(),
  title: z.string(),
  statement: z.string(),
  guidance: z.string(),
  withdrawn: z.boolean(),
});
const groupFields = o({
  title: z.string(),
  class: z.string().nullable(),
  parentId: z.string().nullable(),
});
export const catalogDiff = o({
  catalog: z.string(),
  from: z.number().int(),
  to: z.number().int(),
  groups: z.array(
    o({
      id: z.string(),
      change: z.enum(['added', 'removed', 'changed']),
      before: groupFields.nullable(),
      after: groupFields.nullable(),
    }),
  ),
  controls: z.array(
    o({
      id: z.string(),
      previousId: z.string().nullable().describe('renamed: ID in the older revision'),
      change: z.enum(['added', 'removed', 'changed', 'renamed']),
      fields: z.array(z.enum(['label', 'title', 'statement', 'guidance', 'withdrawn'])),
      before: controlFields.nullable(),
      after: controlFields.nullable(),
    }),
  ),
  summary: o({
    added: z.number().int(),
    removed: z.number().int(),
    changed: z.number().int(),
    renamed: z.number().int(),
  }),
});

export const controlView = o({
  catalog: z.string(),
  revision: z.number().int(),
  revisionStatus,
  source: catalogSource,
  control: catalogControl,
  groups: z.array(o({ id: z.string(), title: z.string() })),
  parents: z.array(o({ id: z.string(), label: z.string().nullable(), title: z.string() })),
  children: z.array(z.string()),
});

export const catalogCommentView = o({
  id: z.string(),
  threadId: z.string(),
  parentId: z.string().nullable(),
  anchor: catalogAnchor,
  body: z.string(),
  author: z.string(),
  authorKind: actorKind,
  authorId: z.string().nullable(),
  createdAt: ts,
  editedAt: nts,
  version: z.number().int(),
});

export const catalogCommentThreadView = o({
  id: z.string(),
  catalog: z.string(),
  revision: z.number().int(),
  anchor: catalogAnchor,
  resolved: z.boolean(),
  resolvedBy: z.string().nullable(),
  resolvedAt: nts,
  comments: z.array(catalogCommentView),
});

export const workspaceSettingsView = o({
  name: z.string(),
  catalogApprovalMode: z.enum(['team', 'solo']),
  catalogRequiredApprovals: z.number().int(),
  catalogChatDecisions: z.enum(['off', 'confirm', 'delegation']),
  version: z.number().int(),
});

export const workspaceRoleView = o({
  userId: z.string(),
  displayName: z.string(),
  email: z.string().nullable(),
  role: z.enum(['compliance_manager']),
  grantedAt: ts,
});

export const agentCatalogScopeChange = o({
  agent: z.string(),
  catalog: z.string().nullable(),
  scope: agentScope.nullable(),
});

const roleChange = o({
  userId: z.string(),
  role: z.enum(['compliance_manager']),
  granted: z.boolean(),
});

type Same<S extends z.ZodType, T> = [z.output<S>] extends [T]
  ? [T] extends [z.output<S>]
    ? true
    : 'schema claims fields the type lacks'
  : 'schema misses fields of the type';
const checks: true[] = [
  true as Same<typeof catalogRevisionSummary, CatalogRevisionSummary>,
  true as Same<typeof catalogRevisionView, CatalogRevisionView>,
  true as Same<typeof catalogSummary, CatalogSummary>,
  true as Same<typeof catalogView, CatalogView>,
  true as Same<typeof catalogDiff, CatalogDiff>,
  true as Same<typeof controlView, ControlView>,
  true as Same<typeof catalogCommentView, CatalogCommentView>,
  true as Same<typeof catalogCommentThreadView, CatalogCommentThreadView>,
  true as Same<typeof workspaceSettingsView, WorkspaceSettingsView>,
  true as Same<typeof workspaceRoleView, WorkspaceRoleView>,
  true as Same<typeof agentCatalogScopeChange, AgentCatalogScopeChange>,
  true as Same<typeof catalogUpdateSourceView, CatalogUpdateSourceView>,
  true as Same<typeof catalogUpdateCheck, CatalogUpdateCheck>,
  true as Same<typeof catalogImportPreview, CatalogImportPreview>,
  true as Same<typeof catalogTemplateView, CatalogTemplateView>,
];
void checks;

const catalogParams = z.object({ catalog: z.string().min(1).max(64) });
const revisionParams = catalogParams.extend({ n: z.coerce.number().int().positive() });
const revisionRefParams = catalogParams.extend({
  n: z
    .string()
    .regex(/^(approved|latest|[1-9]\d*)$/, 'approved, latest or a revision number')
    .describe('Revision number, approved or latest'),
});
const idParams = catalogParams.extend({ id: z.string().min(1).max(64) });
const emptyBody = z.object({}).optional();
const boolQuery = z.enum(['true', 'false']).transform((v) => v === 'true');
const ifMatchHeader = z.looseObject({
  'if-match': z.string().optional().describe('"<version>" from the ETag of the last read'),
});
const page = <T>(items: T[]) => ({ items, nextCursor: null });
const etag = (reply: FastifyReply, version: number) => reply.header('ETag', `"${version}"`);
const toRef = (v: string): CatalogRevisionSelector =>
  v === 'approved' || v === 'latest' ? v : Number(v);
const bodyLimit = 32 * 1024 * 1024;
// OSCAL documents up to 64 MiB (contract phase 7) plus JSON envelope.
const importBodyLimit = 65 * 1024 * 1024;

export function registerCatalogRoutes(
  app: FastifyInstance,
  ctx: (req: FastifyRequest) => ServiceContext,
): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const tags = ['catalogs'];
  const C = '/api/v1/catalogs/:catalog';
  const R = `${C}/revisions/:n`;

  // Workspace settings and roles
  r.get(
    '/api/v1/workspace/settings',
    {
      schema: {
        tags: ['workspace'],
        summary: 'Workspace settings for catalog approval (ETag = version)',
        response: { 200: workspaceSettingsView },
      },
    },
    async (req, reply) => {
      const s = await getWorkspaceSettings(ctx(req));
      etag(reply, s.version);
      return s;
    },
  );
  r.patch(
    '/api/v1/workspace/settings',
    {
      schema: {
        tags: ['workspace'],
        summary:
          'Change catalog approval settings (workspace admin; If-Match). Delegation only with solo mode.',
        headers: ifMatchHeader,
        body: workspaceSettingsSchema,
        response: { 200: workspaceSettingsView },
      },
    },
    async (req, reply) => {
      const s = await updateWorkspaceSettings(ctx(req), req.body, ifMatch(req));
      etag(reply, s.version);
      return s;
    },
  );
  r.get(
    '/api/v1/workspace/roles',
    {
      schema: {
        tags: ['workspace'],
        summary: 'Holders of workspace roles (compliance managers)',
        response: { 200: pageOf(workspaceRoleView) },
      },
    },
    async (req) => page(await listWorkspaceRoles(ctx(req))),
  );
  const roleParams = z.object({ userId: z.string().min(1).max(64) });
  r.put(
    '/api/v1/workspace/roles/:userId/compliance_manager',
    {
      schema: {
        tags: ['workspace'],
        summary: 'Grant the workspace role compliance_manager (workspace admin)',
        params: roleParams,
        body: emptyBody,
        response: { 200: roleChange },
      },
    },
    async (req) => setWorkspaceRole(ctx(req), req.params.userId, 'compliance_manager', true),
  );
  r.delete(
    '/api/v1/workspace/roles/:userId/compliance_manager',
    {
      schema: {
        tags: ['workspace'],
        summary: 'Revoke the workspace role compliance_manager (workspace admin)',
        params: roleParams,
        response: { 200: roleChange },
      },
    },
    async (req) => setWorkspaceRole(ctx(req), req.params.userId, 'compliance_manager', false),
  );

  // Catalogs
  r.get(
    '/api/v1/catalogs',
    {
      schema: {
        tags,
        summary: 'Catalogs of the workspace (agents: those in their catalog scope)',
        querystring: z.object({ kind: catalogKind.optional() }),
        response: { 200: pageOf(catalogSummary) },
      },
    },
    async (req) => page(await listCatalogs(ctx(req), { kind: req.query.kind })),
  );
  r.post(
    '/api/v1/catalogs',
    {
      schema: {
        tags,
        summary: 'Create a catalog (compliance manager); content follows as a revision or import',
        body: createCatalogSchema,
        response: { 201: catalogView },
      },
    },
    async (req, reply) => {
      const c = await createCatalog(ctx(req), req.body);
      etag(reply, c.version);
      return reply.code(201).send(c);
    },
  );
  r.get(
    C,
    {
      schema: {
        tags,
        summary: 'A catalog with its revisions (ETag = version)',
        params: catalogParams,
        response: { 200: catalogView },
      },
    },
    async (req, reply) => {
      const c = await getCatalog(ctx(req), req.params.catalog);
      etag(reply, c.version);
      return c;
    },
  );
  r.patch(
    C,
    {
      schema: {
        tags,
        summary: 'Change title, description, kind or source of a catalog (If-Match)',
        params: catalogParams,
        headers: ifMatchHeader,
        body: updateCatalogSchema,
        response: { 200: catalogView },
      },
    },
    async (req, reply) => {
      const c = await updateCatalog(ctx(req), req.params.catalog, req.body, ifMatch(req));
      etag(reply, c.version);
      return c;
    },
  );
  r.get(
    `${C}/history`,
    {
      schema: {
        tags,
        summary: 'Audit history of a catalog, its revisions and comments (compliance manager)',
        params: catalogParams,
        response: { 200: pageOf(auditEntryView) },
      },
    },
    async (req) => page(await getCatalogHistory(ctx(req), req.params.catalog)),
  );

  // OSCAL import, templates (REQ-2.7, REQ-2.9)
  r.post(
    '/api/v1/catalogs/import',
    {
      bodyLimit: importBodyLimit,
      schema: {
        tags,
        summary:
          'Import an OSCAL catalog (JSON, oscal-version 1.0–1.2.x, compliance manager): into an existing catalog as a new draft, or a new catalog (source edition/date from the OSCAL metadata). Returns the draft without content.',
        body: importCatalogSchema,
        response: { 201: catalogRevisionView },
      },
    },
    async (req, reply) => {
      const v = await importCatalog(ctx(req), req.body);
      etag(reply, v.version);
      return reply.code(201).send(v);
    },
  );
  r.post(
    '/api/v1/catalogs/import/preview',
    {
      bodyLimit: importBodyLimit,
      schema: {
        tags,
        summary:
          'Check an OSCAL catalog without importing it: title, version, counts, suggested key (compliance manager)',
        body: previewCatalogImportSchema,
        response: { 200: catalogImportPreview },
      },
    },
    async (req) => previewCatalogImport(ctx(req), req.body),
  );
  r.get(
    '/api/v1/catalogs/templates',
    {
      schema: {
        tags,
        summary:
          'Catalog templates shipped with SpecHub (EU AI Act, BSI Grundschutz++, NIST SP 800-53) with source and licence notice',
        response: { 200: pageOf(catalogTemplateView) },
      },
    },
    async (req) => page(await listCatalogTemplates(ctx(req))),
  );
  r.post(
    '/api/v1/catalogs/templates/:template/install',
    {
      schema: {
        tags,
        summary:
          'Install a template (compliance manager): creates the catalog with source and licence and a draft revision 1 to review and approve',
        params: z.object({ template: z.string().min(1).max(64) }),
        body: installCatalogTemplateSchema.optional(),
        response: { 201: catalogRevisionView },
      },
    },
    async (req, reply) => {
      const v = await installCatalogTemplate(ctx(req), req.params.template, req.body ?? {});
      etag(reply, v.version);
      return reply.code(201).send(v);
    },
  );

  // Update source (REQ-2.8)
  r.put(
    `${C}/update-source`,
    {
      schema: {
        tags,
        summary:
          'Link the catalog to an OSCAL update source (compliance manager); checked daily or weekly, changes arrive as a draft revision, never approved automatically',
        params: catalogParams,
        body: catalogUpdateSourceSchema,
        response: { 200: catalogUpdateSourceView },
      },
    },
    async (req) => setCatalogUpdateSource(ctx(req), req.params.catalog, req.body),
  );
  r.delete(
    `${C}/update-source`,
    {
      schema: {
        tags,
        summary: 'Remove the update source of the catalog (compliance manager)',
        params: catalogParams,
        response: { 204: noContent },
      },
    },
    async (req, reply) => {
      await removeCatalogUpdateSource(ctx(req), req.params.catalog);
      return reply.code(204).send(null);
    },
  );
  r.post(
    `${C}/update-source/check`,
    {
      schema: {
        tags,
        summary:
          'Check the update source now (compliance manager): a changed edition creates one draft revision with the diff (GET …/diff), at most one open update draft',
        params: catalogParams,
        body: emptyBody,
        response: { 200: catalogUpdateCheck },
      },
    },
    async (req) => checkCatalogUpdate(ctx(req), req.params.catalog),
  );

  // Revisions
  r.get(
    `${C}/revisions`,
    {
      schema: {
        tags,
        summary: 'Revisions of a catalog',
        params: catalogParams,
        response: { 200: pageOf(catalogRevisionSummary) },
      },
    },
    async (req) => page(await listCatalogRevisions(ctx(req), req.params.catalog)),
  );
  r.post(
    `${C}/revisions`,
    {
      bodyLimit,
      schema: {
        tags,
        summary:
          'Create a draft based on the latest approved revision: a copy, with edits (agents: a change proposal, scope propose) or a full document',
        params: catalogParams,
        body: createCatalogRevisionSchema,
        response: { 201: catalogRevisionView },
      },
    },
    async (req, reply) => {
      const v = await createCatalogRevision(ctx(req), req.params.catalog, req.body);
      etag(reply, v.version);
      return reply.code(201).send(v);
    },
  );
  r.get(
    R,
    {
      schema: {
        tags,
        summary: 'A revision with groups and controls (content=false: without them)',
        params: revisionRefParams,
        querystring: z.object({ content: boolQuery.optional() }),
        response: { 200: catalogRevisionView },
      },
    },
    async (req, reply) => {
      const v = await getCatalogRevision(ctx(req), req.params.catalog, toRef(req.params.n), {
        content: req.query.content ?? true,
      });
      etag(reply, v.version);
      return v;
    },
  );
  r.patch(
    R,
    {
      bodyLimit,
      schema: {
        tags,
        summary: 'Apply edits to a draft (If-Match = revision version)',
        params: revisionParams,
        headers: ifMatchHeader,
        body: z.object({ edits: catalogEditsSchema }),
        response: { 200: catalogRevisionView },
      },
    },
    async (req, reply) => {
      const v = await editCatalogRevision(
        ctx(req),
        req.params.catalog,
        req.params.n,
        req.body.edits,
        ifMatch(req),
      );
      etag(reply, v.version);
      return v;
    },
  );
  const transitions = {
    submit: [submitCatalogRevision, 'Submit a draft for review (request a review)'],
    withdraw: [withdrawCatalogRevision, 'Withdraw a revision from review'],
    reject: [rejectCatalogRevision, 'Reject a revision (compliance manager)'],
  } as const;
  for (const [action, [fn, summary]] of Object.entries(transitions)) {
    r.post(
      `${R}/${action}`,
      {
        schema: {
          tags,
          summary: `${summary} (If-Match = revision version); returns the revision without content`,
          params: revisionParams,
          headers: ifMatchHeader,
          body: emptyBody,
          response: { 200: catalogRevisionView },
        },
      },
      async (req, reply) => {
        const v = await fn(ctx(req), req.params.catalog, req.params.n, ifMatch(req));
        etag(reply, v.version);
        return v;
      },
    );
  }
  r.post(
    `${R}/approve`,
    {
      schema: {
        tags,
        summary:
          'Approve a revision (human compliance manager; If-Match). Catalog solo mode: open comments can be overridden with override.reason (REQ-2.14).',
        params: revisionParams,
        headers: ifMatchHeader,
        body: z
          .object({
            override: z
              .object({
                reason: z.string().max(2000).describe('Why the open comments are overridden'),
              })
              .optional()
              .describe('Catalog solo mode only: approve despite open comments'),
          })
          .optional(),
        response: { 200: catalogRevisionView },
      },
    },
    async (req, reply) => {
      const override = req.body?.override;
      const v = await approveCatalogRevision(
        ctx(req),
        req.params.catalog,
        req.params.n,
        ifMatch(req),
        override ? { override } : {},
      );
      etag(reply, v.version);
      return v;
    },
  );
  r.get(
    `${C}/diff`,
    {
      schema: {
        tags,
        summary: 'Diff between two revisions (controls by ID, then alt-identifier = renamed)',
        params: catalogParams,
        querystring: z.object({
          from: z.coerce.number().int().positive(),
          to: z.coerce.number().int().positive(),
        }),
        response: { 200: catalogDiff },
      },
    },
    async (req) => diffCatalogRevisions(ctx(req), req.params.catalog, req.query.from, req.query.to),
  );
  r.get(
    `${R}/export`,
    {
      schema: {
        tags,
        summary:
          'Export a revision (approved, latest or a number) as OSCAL catalog JSON (oscal-version 1.2.3) or Markdown, with source and licence attribution. asTemplate=true refuses licensed text of text-restricted catalogs.',
        params: revisionRefParams,
        querystring: z.object({
          format: z.enum(['oscal', 'markdown']).optional().describe('oscal (default) or markdown'),
          asTemplate: boolQuery.optional(),
        }),
        produces: ['application/json', 'text/markdown'],
        response: {
          200: {
            description: 'OSCAL catalog (application/json) or Markdown (text/markdown) as a file',
            content: {
              'application/json': {
                schema: o({ catalog: o({}) }).describe('OSCAL 1.2.3 catalog'),
              },
              'text/markdown': { schema: z.string() },
            },
          },
        },
      },
    },
    async (req, reply) => {
      const out = await exportCatalog(
        ctx(req),
        req.params.catalog,
        toRef(req.params.n),
        req.query.format ?? 'oscal',
        { asTemplate: req.query.asTemplate ?? false },
      );
      const safe = out.filename.replace(/[^A-Za-z0-9._-]/g, '_');
      return reply
        .type(out.contentType)
        .header('Content-Disposition', `attachment; filename="${safe}"`)
        .serializer((body: unknown) => body as string)
        .send(out.body);
    },
  );
  r.get(
    `${C}/controls/:control`,
    {
      schema: {
        tags,
        summary: 'One control (URL-encoded ID) of the latest approved or the given revision',
        params: catalogParams.extend({ control: z.string().min(1).max(100) }),
        querystring: z.object({
          revision: z
            .string()
            .regex(/^(approved|latest|[1-9]\d*)$/)
            .optional()
            .describe('approved (default), latest or a number'),
        }),
        response: { 200: controlView },
      },
    },
    async (req) =>
      getControl(ctx(req), req.params.catalog, req.params.control, {
        revision: req.query.revision ? toRef(req.query.revision) : undefined,
      }),
  );

  // Comments on catalog revisions
  r.get(
    `${R}/comments`,
    {
      schema: {
        tags,
        summary: 'Comment threads of a catalog revision (resolved ones with includeResolved=true)',
        params: revisionParams,
        querystring: z.object({ includeResolved: boolQuery.optional() }),
        response: { 200: pageOf(catalogCommentThreadView) },
      },
    },
    async (req) =>
      page(
        await listCatalogComments(ctx(req), req.params.catalog, req.params.n, {
          includeResolved: req.query.includeResolved ?? false,
        }),
      ),
  );
  r.post(
    `${R}/comments`,
    {
      schema: {
        tags,
        summary: 'Comment (new thread at catalog/group/control anchor, or reply with parentId)',
        params: revisionParams,
        body: catalogCommentInputSchema,
        response: { 201: catalogCommentView },
      },
    },
    async (req, reply) => {
      const c = await addCatalogComment(ctx(req), req.params.catalog, req.params.n, req.body);
      etag(reply, c.version);
      return reply.code(201).send(c);
    },
  );
  r.patch(
    `${C}/comments/:id`,
    {
      schema: {
        tags,
        summary: 'Edit an own comment while the thread is open (If-Match)',
        params: idParams,
        headers: ifMatchHeader,
        body: commentEditSchema,
        response: { 200: catalogCommentView },
      },
    },
    async (req, reply) => {
      const c = await editCatalogComment(
        ctx(req),
        req.params.catalog,
        req.params.id,
        req.body.body,
        ifMatch(req),
      );
      etag(reply, c.version);
      return c;
    },
  );
  r.post(
    `${C}/comment-threads/:id/resolve`,
    {
      schema: {
        tags,
        summary: 'Resolve or reopen a comment thread of a catalog revision',
        params: idParams,
        body: z.object({ resolved: z.boolean() }),
        response: { 200: catalogCommentThreadView },
      },
    },
    async (req) =>
      resolveCatalogThread(ctx(req), req.params.catalog, req.params.id, req.body.resolved),
  );

  // Statement of applicability (REQ-2.17). TODO(M2): milestone 2 owns this route for all
  // formats (exportStatementOfApplicability); merge it there and keep `format=oscal` →
  // exportSoaOscal with the milestone-2 SoA loader.
  r.get(
    '/api/v1/projects/:key/compliance/soa',
    {
      schema: {
        tags: ['compliance'],
        summary:
          'Statement of applicability export; format=oscal: OSCAL 1.2.3 component definition (one implemented requirement per subscribed control)',
        params: z.object({ key: z.string().min(1).max(64) }),
        querystring: z.object({ format: z.enum(['csv', 'json', 'markdown', 'oscal']) }),
        produces: ['application/json'],
        response: {
          200: {
            description: 'OSCAL component definition as a file',
            content: {
              'application/json': {
                schema: o({ 'component-definition': o({}) }).describe('OSCAL 1.2.3'),
              },
            },
          },
        },
      },
    },
    async (req, reply) => {
      if (req.query.format !== 'oscal') {
        throw new DomainError(
          'NOT_CONFIGURED',
          `SoA export as ${req.query.format} is not available on this server yet.`,
          { hint: 'Use format=oscal, or wait for phase 7 milestone 2.' },
        );
      }
      const out = await exportSoaOscal(ctx(req), req.params.key);
      return reply
        .type(out.contentType)
        .header('Content-Disposition', `attachment; filename="${out.filename}"`)
        .serializer((body: unknown) => body as string)
        .send(out.body as never); // pre-serialised JSON (serializer above)
    },
  );

  // Agent catalog scopes
  const agentParams = z.object({ id: z.string().min(1).max(64) });
  r.put(
    '/api/v1/agents/:id/catalog-scope',
    {
      schema: {
        tags: ['agents'],
        summary:
          'Set the catalog scope of an agent for one catalog or (catalog null/absent) all catalogs (compliance manager)',
        params: agentParams,
        body: agentCatalogScopeSchema,
        response: { 200: agentCatalogScopeChange },
      },
    },
    async (req) =>
      setAgentCatalogScope(ctx(req), req.params.id, req.body.catalog ?? null, req.body.scope),
  );
  r.delete(
    '/api/v1/agents/:id/catalog-scope',
    {
      schema: {
        tags: ['agents'],
        summary:
          'Remove the catalog scope of an agent (?catalog=KEY; absent = the all-catalogs scope)',
        params: agentParams,
        querystring: z.object({ catalog: z.string().min(1).max(64).optional() }),
        response: { 200: agentCatalogScopeChange },
      },
    },
    async (req) => setAgentCatalogScope(ctx(req), req.params.id, req.query.catalog ?? null, null),
  );
}
