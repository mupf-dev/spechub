import {
  acceptMappingProposal,
  acceptProposals,
  acceptProposalsSchema,
  applicabilityInputSchema,
  approveDeviation,
  confirmApplicability,
  coverageStatusSchema,
  ERROR_CODES,
  exportSoaOscal,
  exportStatementOfApplicability,
  getComplianceCoverage,
  getSubscription,
  listControls,
  listMappingProposals,
  listSubscriptions,
  mappingProposalInputSchema,
  proposeMapping,
  rejectMappingProposal,
  rejectProposals,
  rejectProposalSchema,
  rejectProposalsSchema,
  setApplicability,
  subscribe,
  subscribeSchema,
  unsubscribe,
  updateSubscription,
  updateSubscriptionSchema,
  upgradeSubscription,
  upgradeSubscriptionSchema,
  type ApplicabilityProposalView,
  type ApplicabilityView,
  type BulkProposalResult,
  type ComplianceCoverageView,
  type ProjectControlInfo,
  type ProjectControlSummary,
  type ServiceContext,
  type SubscriptionView,
} from '@spechub/core';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { noContent, pageOf } from './responses.ts';
import { ifMatch } from './routes.ts';

/** Compliance in projects (SPEC-2, docs/contracts/phase7.md, milestone 2). */
const o = z.looseObject;
const ts = z.string().describe('ISO 8601 timestamp');
const nts = ts.nullable();
const applicabilityStatus = z.enum(['applicable', 'not_applicable', 'deviation']);
const applicabilityScope = z.enum(['requirements', 'project']);
const deviationState = z.enum(['proposed', 'approved', 'overdue', 'closed']);
const controlFields = o({
  label: z.string().nullable(),
  title: z.string(),
  statement: z.string(),
  guidance: z.string(),
  withdrawn: z.boolean(),
});

const selection = z.union([
  o({ all: z.literal(true) }),
  o({ groups: z.array(z.string()), controls: z.array(z.string()) }),
]);

export const subscriptionView = o({
  key: z.string().describe('SUB-<catalog key>'),
  project: z.string(),
  catalog: z.string(),
  catalogTitle: z.string(),
  revision: z.number().int().describe('Pinned approved revision (AC-2.3.1)'),
  latestApproved: z.number().int().nullable(),
  upgradeAvailable: z.boolean(),
  selection,
  controlCount: z.number().int().describe('Subscribed controls (without withdrawn ones)'),
  createdAt: ts,
  updatedAt: ts,
  version: z.number().int(),
});

const staleChange = z.union([
  o({
    kind: z.literal('control'),
    control: z.string(),
    change: z.enum(['changed', 'removed', 'renamed']),
    previousId: z.string().nullable(),
    fromRevision: z.number().int(),
    toRevision: z.number().int(),
    before: controlFields.nullable(),
    after: controlFields.nullable(),
  }),
  o({
    kind: z.literal('requirement'),
    requirement: z.string(),
    change: z.enum(['changed', 'removed']),
    fromRevision: z.number().int(),
    toRevision: z.number().int(),
    before: o({
      text: z.string(),
      priority: z.enum(['must', 'should', 'could']).optional(),
    }).nullable(),
    after: o({
      text: z.string(),
      priority: z.enum(['must', 'should', 'could']).optional(),
    }).nullable(),
  }),
]);

export const applicabilityView = o({
  project: z.string(),
  catalog: z.string(),
  control: z.string(),
  status: applicabilityStatus,
  scope: applicabilityScope.nullable(),
  requirements: z.array(z.string()),
  justification: z.string(),
  decision: z.string().nullable(),
  deviation: o({
    owner: o({ userId: z.string(), label: z.string() }),
    deadline: z.string().describe('YYYY-MM-DD'),
    followUpTask: z.string().nullable(),
    state: deviationState,
    approvals: z.array(
      o({
        userId: z.string(),
        label: z.string(),
        roles: z.array(z.enum(['maintainer', 'compliance_manager', 'owner'])),
        at: ts,
      }),
    ),
    approvedBy: z.array(z.string()),
    approvedAt: nts,
    remindedAt: nts,
  })
    .nullable()
    .describe('Deviations and closed former deviations (ADR-23)'),
  stale: z.boolean(),
  staleSince: nts,
  staleChanges: z.array(staleChange),
  updatedBy: z.string(),
  updatedAt: ts,
  version: z.number().int(),
});

const controlCoverageStatus = coverageStatusSchema;

export const projectControlSummary = o({
  catalog: z.string(),
  revision: z.number().int(),
  id: z.string(),
  label: z.string().nullable(),
  title: z.string(),
  groupId: z.string().nullable(),
  inRevision: z
    .boolean()
    .describe('False for a decision whose control was removed by an upgrade (confirm it)'),
  status: controlCoverageStatus,
  stale: z.boolean(),
  applicability: applicabilityView.nullable(),
  tasks: z.array(z.string()),
  openProposals: z.number().int(),
});

const applicabilityInput = o({
  status: applicabilityStatus,
  scope: applicabilityScope.nullable().optional(),
  requirements: z.array(z.string()).optional(),
  justification: z.string().optional(),
  decision: z.string().nullable().optional(),
  deviation: o({
    owner: z.string(),
    deadline: z.string(),
    followUpTask: z.string().nullable().optional(),
  })
    .nullable()
    .optional(),
});

export const proposalView = o({
  id: z.string(),
  project: z.string(),
  catalog: z.string(),
  control: z.string(),
  proposed: applicabilityInput,
  note: z.string(),
  state: z.enum(['open', 'accepted', 'rejected']),
  proposedBy: z.string(),
  proposedByKind: z.enum(['human', 'agent']),
  proposedById: z.string().nullable(),
  createdAt: ts,
  decidedAt: nts,
  decidedBy: z.string().nullable(),
  reason: z.string().nullable(),
  version: z.number().int(),
});

const errorCode = z.enum(ERROR_CODES).describe('Stable error code, e.g. INVALID_TRANSITION');
export const bulkProposalResult = o({
  batch: z.string().describe('Batch ID, also in each per-item audit entry (after.batch.id)'),
  action: z.enum(['accept', 'reject']),
  requested: z.number().int(),
  succeeded: z.number().int(),
  failed: z.number().int(),
  remaining: z
    .number()
    .int()
    .describe('Open proposals matching the filter beyond the limit of 1000 (left open)'),
  byStatus: o({
    applicable: z.number().int(),
    not_applicable: z.number().int(),
    deviation: z.number().int(),
  }).describe('Decided proposals per proposed status'),
  deviationsPendingApproval: z.number().int(),
  notice: z
    .string()
    .nullable()
    .describe('Accepted deviations still need their deviation approval (ADR-23)'),
  items: z.array(
    o({
      id: z.string(),
      catalog: z.string().nullable(),
      control: z.string().nullable(),
      status: applicabilityStatus.nullable().describe('Proposed status (null: not found)'),
      outcome: z.enum(['accepted', 'rejected', 'failed']),
      deviationApprovalPending: z.boolean(),
      error: o({ code: errorCode, message: z.string(), hint: z.string().nullable() }).nullable(),
    }),
  ),
});

const counts = o({
  total: z.number().int(),
  unmapped: z.number().int(),
  not_applicable: z.number().int(),
  project_wide: z.number().int(),
  mapped_uncovered: z.number().int(),
  covered: z.number().int(),
  done: z.number().int(),
  evidenced: z.number().int(),
  deviation: z.number().int(),
  deviation_overdue: z.number().int(),
  proposed_deviation: z.number().int(),
  stale: z.number().int(),
  gaps: z
    .number()
    .int()
    .describe('unmapped + mapped_uncovered + deviation_overdue + stale (each control once)'),
});

export const complianceCoverageView = o({
  project: z.string(),
  summary: counts,
  catalogs: z.array(
    o({
      catalog: z.string(),
      title: z.string(),
      revision: z.number().int(),
      latestApproved: z.number().int().nullable(),
      summary: counts,
      controls: z.array(projectControlSummary),
    }),
  ),
});

export const projectControlInfo = o({
  key: z.string(),
  subscribedRevision: z.number().int(),
  subscribed: z.boolean().describe('Whether the control is in the subscription selection'),
  applicability: applicabilityView.nullable(),
  status: controlCoverageStatus,
  stale: z.boolean(),
  tasks: z.array(z.string()),
  proposals: z.array(proposalView).describe('Open mapping proposals'),
});

type Same<S extends z.ZodType, T> = [z.output<S>] extends [T]
  ? [T] extends [z.output<S>]
    ? true
    : 'schema claims fields the type lacks'
  : 'schema misses fields of the type';
const checks: true[] = [
  true as Same<typeof subscriptionView, SubscriptionView>,
  true as Same<typeof applicabilityView, ApplicabilityView>,
  true as Same<typeof projectControlSummary, ProjectControlSummary>,
  true as Same<typeof proposalView, ApplicabilityProposalView>,
  true as Same<typeof complianceCoverageView, ComplianceCoverageView>,
  true as Same<typeof projectControlInfo, ProjectControlInfo>,
  true as Same<typeof bulkProposalResult, BulkProposalResult>,
];
void checks;

const projectParams = z.object({ key: z.string().min(1).max(64) });
const subParams = projectParams.extend({ catalog: z.string().min(1).max(64) });
const controlParams = subParams.extend({
  control: z.string().min(1).max(100).describe('Control ID (URL-encoded)'),
});
const proposalParams = projectParams.extend({ id: z.string().min(1).max(64) });
const ifMatchHeader = z.looseObject({
  'if-match': z.string().optional().describe('"<version>" from the ETag of the last read'),
});
const emptyBody = z.object({}).optional();
const boolQuery = z.enum(['true', 'false']).transform((v) => v === 'true');
const statusList = z
  .string()
  .max(300)
  .transform((v, c) => {
    const out: z.output<typeof coverageStatusSchema>[] = [];
    for (const part of v
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean)) {
      const r = coverageStatusSchema.safeParse(part);
      if (!r.success) {
        c.addIssue({ code: 'custom', message: `Unknown status "${part}"` });
        return z.NEVER;
      }
      out.push(r.data);
    }
    return out;
  })
  .describe('Comma-separated coverage statuses');
const page = <T>(items: T[]) => ({ items, nextCursor: null });
const etag = (reply: FastifyReply, version: number) => reply.header('ETag', `"${version}"`);

const SOA_TYPES = {
  csv: 'text/csv; charset=utf-8',
  json: 'application/json; charset=utf-8',
  markdown: 'text/markdown; charset=utf-8',
  oscal: 'application/json; charset=utf-8',
} as const;
const SOA_EXT = { csv: 'csv', json: 'json', markdown: 'md', oscal: 'oscal.json' } as const;

export function registerComplianceRoutes(
  app: FastifyInstance,
  ctx: (req: FastifyRequest) => ServiceContext,
): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const tags = ['compliance'];
  const P = '/api/v1/projects/:key';
  const S = `${P}/subscriptions/:catalog`;
  const C = `${P}/controls/:catalog/:control`;

  r.get(
    `${P}/subscriptions`,
    {
      schema: {
        tags,
        summary: 'Catalog subscriptions of the project',
        params: projectParams,
        response: { 200: pageOf(subscriptionView) },
      },
    },
    async (req) => page(await listSubscriptions(ctx(req), req.params.key)),
  );
  r.post(
    `${P}/subscriptions`,
    {
      schema: {
        tags,
        summary:
          'Subscribe to an approved catalog revision, completely or selected groups/controls (maintainer+)',
        params: projectParams,
        body: subscribeSchema,
        response: { 201: subscriptionView },
      },
    },
    async (req, reply) => {
      const v = await subscribe(ctx(req), req.params.key, req.body);
      etag(reply, v.version);
      return reply.code(201).send(v);
    },
  );
  r.get(
    S,
    {
      schema: {
        tags,
        summary: 'One subscription (ETag = version)',
        params: subParams,
        response: { 200: subscriptionView },
      },
    },
    async (req, reply) => {
      const v = await getSubscription(ctx(req), req.params.key, req.params.catalog);
      etag(reply, v.version);
      return v;
    },
  );
  r.patch(
    S,
    {
      schema: {
        tags,
        summary: 'Change the selection (If-Match); decisions of deselected controls are archived',
        params: subParams,
        headers: ifMatchHeader,
        body: updateSubscriptionSchema,
        response: { 200: subscriptionView },
      },
    },
    async (req, reply) => {
      const v = await updateSubscription(
        ctx(req),
        req.params.key,
        req.params.catalog,
        req.body,
        ifMatch(req),
      );
      etag(reply, v.version);
      return v;
    },
  );
  r.delete(
    S,
    {
      schema: {
        tags,
        summary: 'Unsubscribe (If-Match); decisions stay archived for the audit and SoA history',
        params: subParams,
        headers: ifMatchHeader,
        response: { 204: noContent },
      },
    },
    async (req, reply) => {
      await unsubscribe(ctx(req), req.params.key, req.params.catalog, ifMatch(req));
      return reply.code(204).send(null);
    },
  );
  r.post(
    `${S}/upgrade`,
    {
      schema: {
        tags,
        summary:
          'Upgrade to a newer approved revision (If-Match); changed or removed controls become stale (REQ-2.6)',
        params: subParams,
        headers: ifMatchHeader,
        body: upgradeSubscriptionSchema,
        response: { 200: subscriptionView },
      },
    },
    async (req, reply) => {
      const v = await upgradeSubscription(
        ctx(req),
        req.params.key,
        req.params.catalog,
        req.body,
        ifMatch(req),
      );
      etag(reply, v.version);
      return v;
    },
  );

  r.get(
    `${P}/controls`,
    {
      schema: {
        tags,
        summary:
          'Subscribed controls with applicability and coverage status (catalog and document order)',
        params: projectParams,
        querystring: z.object({
          catalog: z.string().min(1).max(64).optional(),
          status: statusList.optional(),
          requirement: z.string().max(40).optional(),
          stale: boolQuery.optional(),
          scope: applicabilityScope.optional(),
        }),
        response: { 200: pageOf(projectControlSummary) },
      },
    },
    async (req) => {
      const q = req.query;
      return page(
        await listControls(ctx(req), req.params.key, {
          ...(q.catalog !== undefined && { catalog: q.catalog }),
          ...(q.status !== undefined && { status: q.status }),
          ...(q.requirement !== undefined && { requirement: q.requirement }),
          ...(q.stale !== undefined && { stale: q.stale }),
          ...(q.scope !== undefined && { scope: q.scope }),
        }),
      );
    },
  );
  r.put(
    `${C}/applicability`,
    {
      schema: {
        tags,
        summary:
          'Record the applicability decision of a control (maintainer+; If-Match when one exists). Deviations start as proposed.',
        params: controlParams,
        headers: ifMatchHeader,
        body: applicabilityInputSchema,
        response: { 200: applicabilityView },
      },
    },
    async (req, reply) => {
      const v = await setApplicability(
        ctx(req),
        req.params.key,
        req.params.catalog,
        req.params.control,
        req.body,
        ifMatch(req),
      );
      etag(reply, v.version);
      return v;
    },
  );
  r.post(
    `${C}/confirm`,
    {
      schema: {
        tags,
        summary: 'Confirm a stale decision after review (If-Match)',
        params: controlParams,
        headers: ifMatchHeader,
        body: emptyBody,
        response: { 200: applicabilityView },
      },
    },
    async (req, reply) => {
      const v = await confirmApplicability(
        ctx(req),
        req.params.key,
        req.params.catalog,
        req.params.control,
        ifMatch(req),
      );
      etag(reply, v.version);
      return v;
    },
  );
  r.post(
    `${C}/approve-deviation`,
    {
      schema: {
        tags,
        summary:
          'Approve a proposed deviation (humans; who approves follows the project setting deviationApproval; If-Match)',
        params: controlParams,
        headers: ifMatchHeader,
        body: emptyBody,
        response: { 200: applicabilityView },
      },
    },
    async (req, reply) => {
      const v = await approveDeviation(
        ctx(req),
        req.params.key,
        req.params.catalog,
        req.params.control,
        ifMatch(req),
      );
      etag(reply, v.version);
      return v;
    },
  );

  r.get(
    `${P}/mapping-proposals`,
    {
      schema: {
        tags,
        summary: 'Mapping proposals (default: all; filter by state, catalog, control)',
        params: projectParams,
        querystring: z.object({
          state: z.enum(['open', 'accepted', 'rejected']).optional(),
          catalog: z.string().min(1).max(64).optional(),
          control: z.string().min(1).max(100).optional(),
        }),
        response: { 200: pageOf(proposalView) },
      },
    },
    async (req) => page(await listMappingProposals(ctx(req), req.params.key, req.query)),
  );
  r.post(
    `${P}/mapping-proposals`,
    {
      schema: {
        tags,
        summary:
          'Propose an applicability decision (contributor+ or agents with scope propose); changes nothing until accepted',
        params: projectParams,
        body: mappingProposalInputSchema.extend({
          catalog: z.string().min(1).max(64),
          control: z.string().min(1).max(100),
        }),
        response: { 201: proposalView },
      },
    },
    async (req, reply) => {
      const { catalog, control, ...input } = req.body;
      const v = await proposeMapping(ctx(req), req.params.key, catalog, control, input);
      return reply.code(201).send(v);
    },
  );
  r.post(
    `${P}/mapping-proposals/:id/accept`,
    {
      schema: {
        tags,
        summary: 'Accept a proposal: applies it as the decision (maintainer+)',
        params: proposalParams,
        body: emptyBody,
        response: { 200: applicabilityView },
      },
    },
    async (req, reply) => {
      const v = await acceptMappingProposal(ctx(req), req.params.key, req.params.id);
      etag(reply, v.version);
      return v;
    },
  );
  r.post(
    `${P}/mapping-proposals/:id/reject`,
    {
      schema: {
        tags,
        summary: 'Reject a proposal with a reason (maintainer+)',
        params: proposalParams,
        body: rejectProposalSchema,
        response: { 200: proposalView },
      },
    },
    async (req) => rejectMappingProposal(ctx(req), req.params.key, req.params.id, req.body),
  );

  r.post(
    `${P}/compliance/proposals/accept`,
    {
      schema: {
        tags,
        summary:
          'Accept many open mapping proposals (maintainer+, humans; REQ-2.18): ids, or filter {catalog, status, proposedBy}; each is applied and audited like a single accept, failures are listed per item',
        params: projectParams,
        body: acceptProposalsSchema,
        response: { 200: bulkProposalResult },
      },
    },
    async (req) => acceptProposals(ctx(req), req.params.key, req.body),
  );
  r.post(
    `${P}/compliance/proposals/reject`,
    {
      schema: {
        tags,
        summary:
          'Reject many open mapping proposals with one reason (maintainer+, humans; REQ-2.18); failures are listed per item',
        params: projectParams,
        body: rejectProposalsSchema,
        response: { 200: bulkProposalResult },
      },
    },
    async (req) => rejectProposals(ctx(req), req.params.key, req.body),
  );

  r.get(
    `${P}/compliance/coverage`,
    {
      schema: {
        tags,
        summary: 'Compliance coverage per subscribed control with summary and gap count (REQ-2.5)',
        params: projectParams,
        querystring: z.object({ catalog: z.string().min(1).max(64).optional() }),
        response: { 200: complianceCoverageView },
      },
    },
    async (req) =>
      getComplianceCoverage(ctx(req), req.params.key, {
        ...(req.query.catalog !== undefined && { catalog: req.query.catalog }),
      }),
  );
  r.get(
    `${P}/compliance/soa`,
    {
      schema: {
        tags,
        summary:
          'Statement of applicability as CSV (default), JSON, Markdown or OSCAL 1.2.3 component definition (one implemented requirement per subscribed control)',
        params: projectParams,
        querystring: z.object({
          format: z.enum(['csv', 'json', 'markdown', 'oscal']).default('csv'),
        }),
        produces: ['text/csv', 'application/json', 'text/markdown'],
        response: {
          200: {
            description: 'The statement of applicability in the requested format',
            content: {
              'text/csv': { schema: z.string() },
              'application/json': { schema: z.unknown() },
              'text/markdown': { schema: z.string() },
            },
          },
        },
      },
    },
    async (req, reply) => {
      const format = req.query.format;
      if (format === 'oscal') {
        // OSCAL component definition (REQ-2.17, B2's exportSoaOscal with the milestone-2 data).
        const out = await exportSoaOscal(ctx(req), req.params.key);
        return reply
          .type(out.contentType)
          .header('Content-Disposition', `attachment; filename="${out.filename}"`)
          .serializer((body: unknown) => body as string)
          .send(out.body as never);
      }
      const body = await exportStatementOfApplicability(ctx(req), req.params.key, format);
      const day = new Date().toISOString().slice(0, 10);
      const filename = `soa-${req.params.key}-${day}.${SOA_EXT[format]}`.replace(
        /[^A-Za-z0-9._-]/g,
        '_',
      );
      return reply
        .type(SOA_TYPES[format])
        .header('Content-Disposition', `attachment; filename="${filename}"`)
        .serializer((b: unknown) => b as string)
        .send(body as never); // pre-serialised (serializer above)
    },
  );
}
