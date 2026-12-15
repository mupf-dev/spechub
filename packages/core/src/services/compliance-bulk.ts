import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { z } from 'zod';
import { appendAudit } from '../audit.ts';
import {
  acceptProposalsSchema,
  BULK_PROPOSAL_LIMIT,
  rejectProposalsSchema,
} from '../compliance-schemas.ts';
import { inTransaction, projectFor, type ServiceContext } from '../context.ts';
import type { ApplicabilityStatus, ProjectRow } from '../db/types.ts';
import { DomainError, type ErrorCode } from '../errors.ts';
import {
  acceptMappingProposal,
  rejectMappingProposal,
  type ProposalBatchRef,
} from './compliance.ts';
import { parseInput } from './input.ts';

/**
 * Bulk review of mapping proposals (SPEC-2 REQ-2.18, ADR-33). Every proposal is decided in
 * its own transaction by the single accept/reject (same permission, validation, audit entry
 * and events), so one bad proposal does not block the rest; the result lists each outcome
 * with error code and hint. One extra `applicability.proposals_bulk_*` entry records the batch.
 */

export type AcceptProposalsInput = z.input<typeof acceptProposalsSchema>;
export type RejectProposalsInput = z.input<typeof rejectProposalsSchema>;

export type BulkProposalItem = {
  id: string;
  /** Null when the proposal was not found in the project. */
  catalog: string | null;
  control: string | null;
  /** Proposed applicability status (null when not found). */
  status: ApplicabilityStatus | null;
  outcome: 'accepted' | 'rejected' | 'failed';
  /** Accepted deviation that still needs its human approval (ADR-23). */
  deviationApprovalPending: boolean;
  error: { code: ErrorCode; message: string; hint: string | null } | null;
};

export type BulkProposalResult = {
  /** Batch ID, also in each per-item audit entry (`after.batch.id`). */
  batch: string;
  action: 'accept' | 'reject';
  requested: number;
  succeeded: number;
  failed: number;
  /** Open proposals matching the filter beyond BULK_PROPOSAL_LIMIT (left open). */
  remaining: number;
  /** Decided proposals per proposed status. */
  byStatus: Record<ApplicabilityStatus, number>;
  deviationsPendingApproval: number;
  /** What still has to happen (deviation approvals), or null. */
  notice: string | null;
  items: BulkProposalItem[];
};

type Meta = { id: string; catalog: string; control: string; status: ApplicabilityStatus };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const proposalsQuery = (ctx: ServiceContext, project: ProjectRow) =>
  ctx.db
    .selectFrom('applicability_proposals as p')
    .innerJoin('catalogs as c', 'c.id', 'p.catalog_id')
    .select([
      'p.id',
      'c.key as catalog',
      'p.control_id as control',
      sql<ApplicabilityStatus>`p.proposed->>'status'`.as('status'),
    ])
    .where('p.project_id', '=', project.id);

/** Proposals named by ID (any state; the single accept/reject reports wrong states). */
async function metaByIds(
  ctx: ServiceContext,
  project: ProjectRow,
  ids: string[],
): Promise<Map<string, Meta>> {
  const valid = ids.filter((id) => UUID.test(id));
  if (!valid.length) return new Map();
  const rows = await proposalsQuery(ctx, project).where('p.id', 'in', valid).execute();
  return new Map(rows.map((r) => [r.id, r]));
}

/** Open proposals matching the filter, oldest first, plus how many exceed the limit. */
async function metaByFilter(
  ctx: ServiceContext,
  project: ProjectRow,
  filter: NonNullable<z.output<typeof acceptProposalsSchema>['filter']>,
): Promise<{ rows: Meta[]; remaining: number }> {
  const by = filter.proposedBy;
  const matching = proposalsQuery(ctx, project)
    .where('p.state', '=', 'open')
    .$if(filter.catalog !== undefined, (q) => q.where('c.key', '=', filter.catalog!))
    .$if(filter.status !== undefined, (q) =>
      q.where(sql<string>`p.proposed->>'status'`, '=', filter.status!),
    )
    .$if(by !== undefined, (q) =>
      q.where((eb) =>
        eb.or([
          eb('p.proposed_by_label', '=', by!),
          ...(UUID.test(by!)
            ? [eb('p.proposed_by_user_id', '=', by!), eb('p.proposed_by_agent_id', '=', by!)]
            : []),
        ]),
      ),
    );
  const rows = await matching
    .orderBy('p.created_at')
    .orderBy('p.id')
    .limit(BULK_PROPOSAL_LIMIT)
    .execute();
  if (rows.length < BULK_PROPOSAL_LIMIT) return { rows, remaining: 0 };
  const total = await ctx.db
    .selectFrom(matching.as('m'))
    .select((eb) => eb.fn.countAll<string>().as('n'))
    .executeTakeFirstOrThrow();
  return { rows, remaining: Number(total.n) - rows.length };
}

const emptyByStatus = (): Record<ApplicabilityStatus, number> => ({
  applicable: 0,
  not_applicable: 0,
  deviation: 0,
});

async function runBatch(
  ctx: ServiceContext,
  project: ProjectRow,
  action: 'accept' | 'reject',
  ids: string[],
  meta: Map<string, Meta>,
  remaining: number,
  decide: (id: string, batch: ProposalBatchRef) => Promise<{ pendingDeviation: boolean }>,
  audit: { note?: string | undefined; reason?: string; filter?: unknown },
): Promise<BulkProposalResult> {
  const batch: ProposalBatchRef = {
    id: randomUUID(),
    ...(audit.note !== undefined && audit.note !== '' && { note: audit.note }),
  };
  const items: BulkProposalItem[] = [];
  const byStatus = emptyByStatus();
  for (const id of ids) {
    const m = meta.get(id);
    const base = {
      id,
      catalog: m?.catalog ?? null,
      control: m?.control ?? null,
      status: m?.status ?? null,
    };
    try {
      const { pendingDeviation } = await decide(id, batch);
      if (m) byStatus[m.status] += 1;
      items.push({
        ...base,
        outcome: action === 'accept' ? 'accepted' : 'rejected',
        deviationApprovalPending: pendingDeviation,
        error: null,
      });
    } catch (e) {
      if (!(e instanceof DomainError)) throw e;
      items.push({
        ...base,
        outcome: 'failed',
        deviationApprovalPending: false,
        error: { code: e.code, message: e.message, hint: e.hint ?? null },
      });
    }
  }
  const succeeded = items.filter((i) => i.outcome !== 'failed').length;
  const pending = items.filter((i) => i.deviationApprovalPending).length;
  const result: BulkProposalResult = {
    batch: batch.id,
    action,
    requested: ids.length,
    succeeded,
    failed: ids.length - succeeded,
    remaining,
    byStatus,
    deviationsPendingApproval: pending,
    notice:
      pending > 0
        ? `${pending} accepted deviation(s) are proposed, not approved: each still needs its deviation approval (project setting deviationApproval, ADR-23).`
        : null,
    items,
  };
  if (ids.length > 0) {
    await inTransaction(ctx.db, (trx) =>
      appendAudit(trx, ctx.actor, {
        projectId: project.id,
        action:
          action === 'accept'
            ? 'applicability.proposals_bulk_accepted'
            : 'applicability.proposals_bulk_rejected',
        objectType: 'proposal_batch',
        objectId: `${project.key}/proposals/${batch.id}`,
        after: {
          batch: batch.id,
          ...(batch.note !== undefined && { note: batch.note }),
          ...(audit.reason !== undefined && { reason: audit.reason }),
          ...(audit.filter !== undefined && { filter: audit.filter }),
          requested: result.requested,
          succeeded,
          failed: result.failed,
          byStatus,
          deviationsPendingApproval: pending,
          decided: items.filter((i) => i.outcome !== 'failed').map((i) => i.id),
          failures: items
            .filter((i) => i.error)
            .map((i) => ({ id: i.id, code: i.error!.code })),
        },
        requestId: ctx.requestId,
      }),
    );
  }
  return result;
}

/**
 * Accepts many open mapping proposals (maintainer+, humans; REQ-2.18): the given IDs or all
 * open proposals matching the filter. Each is applied like `acceptMappingProposal`; failures
 * (already decided, control no longer subscribed, requirement not approved, …) are reported
 * per item. Accepted deviations start as `proposed` and still need their approval.
 */
export async function acceptProposals(
  ctx: ServiceContext,
  projectKey: string,
  input: AcceptProposalsInput,
  opts: { now?: Date } = {},
): Promise<BulkProposalResult> {
  const parsed = parseInput(acceptProposalsSchema, input);
  const project = await projectFor(ctx, projectKey, 'compliance.manage');
  let ids: string[];
  let meta: Map<string, Meta>;
  let remaining = 0;
  if (parsed.ids) {
    ids = [...new Set(parsed.ids)];
    meta = await metaByIds(ctx, project, ids);
  } else {
    const found = await metaByFilter(ctx, project, parsed.filter!);
    ids = found.rows.map((r) => r.id);
    meta = new Map(found.rows.map((r) => [r.id, r]));
    remaining = found.remaining;
  }
  return runBatch(
    ctx,
    project,
    'accept',
    ids,
    meta,
    remaining,
    async (id, batch) => {
      const v = await acceptMappingProposal(ctx, project.key, id, { ...opts, batch });
      return { pendingDeviation: v.status === 'deviation' && v.deviation?.state === 'proposed' };
    },
    { note: parsed.note, ...(parsed.filter && { filter: parsed.filter }) },
  );
}

/** Rejects many open mapping proposals with one reason (maintainer+, humans; REQ-2.18). */
export async function rejectProposals(
  ctx: ServiceContext,
  projectKey: string,
  input: RejectProposalsInput,
): Promise<BulkProposalResult> {
  const { ids: given, reason } = parseInput(rejectProposalsSchema, input);
  const project = await projectFor(ctx, projectKey, 'compliance.manage');
  const ids = [...new Set(given)];
  const meta = await metaByIds(ctx, project, ids);
  return runBatch(
    ctx,
    project,
    'reject',
    ids,
    meta,
    0,
    async (id, batch) => {
      await rejectMappingProposal(ctx, project.key, id, { reason }, { batch });
      return { pendingDeviation: false };
    },
    { reason },
  );
}
