import { z } from 'zod';
import { catalogItemIdSchema, catalogKeySchema } from './catalog-schemas.ts';
import { decisionKeySchema, requirementKeySchema, taskKeySchema } from './schemas.ts';

/**
 * Input schemas for subscriptions and applicability (SPEC-2 REQ-2.3, 2.4, 2.12, 2.13,
 * docs/contracts/phase7.md), shared by REST and MCP. Conditional rules (justification,
 * requirements, deviation fields, deadline window) are checked by `checkApplicability`.
 */

export const subscriptionSelectionSchema = z
  .union([
    z.strictObject({ all: z.literal(true) }),
    z.strictObject({
      groups: z.array(catalogItemIdSchema).max(2000).default([]),
      controls: z.array(catalogItemIdSchema).max(5000).default([]),
    }),
  ])
  .describe(
    '{ all: true } or selected groups (with their subgroups) and controls (with their sub-controls)',
  );

export const subscribeSchema = z.strictObject({
  catalog: catalogKeySchema,
  revision: z.number().int().positive().describe('An approved revision of the catalog'),
  selection: subscriptionSelectionSchema.optional(),
});

export const updateSubscriptionSchema = z.strictObject({
  selection: subscriptionSelectionSchema,
});

export const upgradeSubscriptionSchema = z.strictObject({
  revision: z.number().int().positive().describe('A newer approved revision of the catalog'),
});

export const deviationInputSchema = z.strictObject({
  owner: z.uuid().optional().describe('User id of the owner (a human project member)'),
  deadline: z.iso.date().optional().describe('YYYY-MM-DD, after today and at most 365 days ahead'),
  followUpTask: taskKeySchema.nullable().optional().describe('Follow-up task, e.g. TASK-12'),
});

export const applicabilityInputSchema = z.strictObject({
  status: z.enum(['applicable', 'not_applicable', 'deviation']),
  scope: z
    .enum(['requirements', 'project'])
    .nullable()
    .optional()
    .describe(
      'applicable (default requirements) and deviation: project = applies project-wide (ADR-22)',
    ),
  requirements: z
    .array(requirementKeySchema)
    .max(200)
    .optional()
    .describe('Requirements of approved spec revisions (applicable, deviation)'),
  justification: z
    .string()
    .trim()
    .max(20000)
    .optional()
    .describe('Mandatory for not_applicable and deviation'),
  decision: decisionKeySchema.nullable().optional().describe('Linked ADR, e.g. ADR-3'),
  deviation: deviationInputSchema
    .nullable()
    .optional()
    .describe('Mandatory for status deviation (ADR-23)'),
});

export const mappingProposalInputSchema = applicabilityInputSchema.extend({
  note: z.string().trim().max(5000).optional().describe('Why the agent proposes this'),
});

export const rejectProposalSchema = z.strictObject({
  reason: z.string().trim().min(1, 'A reason is required').max(5000),
});

/** Most proposals decided by one bulk call (REQ-2.18); the rest stays open (`remaining`). */
export const BULK_PROPOSAL_LIMIT = 1000;

const proposalIdsSchema = z
  .array(z.string().min(1).max(64))
  .min(1)
  .max(BULK_PROPOSAL_LIMIT)
  .describe('Proposal IDs (from GET mapping-proposals)');

export const proposalFilterSchema = z.strictObject({
  catalog: catalogKeySchema.optional(),
  status: z
    .enum(['applicable', 'not_applicable', 'deviation'])
    .optional()
    .describe('Proposed applicability status'),
  proposedBy: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .optional()
    .describe('Proposer: display name, user ID or agent ID'),
});

/**
 * Bulk acceptance of open mapping proposals (REQ-2.18): either the given IDs or every open
 * proposal matching the filter (oldest first, at most BULK_PROPOSAL_LIMIT).
 */
export const acceptProposalsSchema = z
  .strictObject({
    ids: proposalIdsSchema.optional(),
    filter: proposalFilterSchema.optional(),
    note: z.string().trim().max(5000).optional().describe('Review note for the audit log'),
  })
  .refine((v) => (v.ids === undefined) !== (v.filter === undefined), {
    message: 'Give either ids or filter (filter {} selects every open proposal)',
  });

export const rejectProposalsSchema = z.strictObject({
  ids: proposalIdsSchema,
  reason: z.string().trim().min(1, 'A reason is required').max(5000),
});

export const coverageStatusSchema = z.enum([
  'unmapped',
  'not_applicable',
  'project_wide',
  'mapped_uncovered',
  'covered',
  'done',
  'evidenced',
  'deviation',
  'deviation_overdue',
  'proposed_deviation',
]);

export const controlFilterSchema = z.strictObject({
  catalog: catalogKeySchema.optional(),
  status: z.array(coverageStatusSchema).max(10).optional(),
  requirement: requirementKeySchema.optional(),
  stale: z.boolean().optional(),
  scope: z.enum(['requirements', 'project']).optional(),
});
