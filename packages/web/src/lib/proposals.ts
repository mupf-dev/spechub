import type {
  ApplicabilityProposalView,
  ApplicabilityStatus,
  BulkProposalResult,
} from '../api/compliance-types';

/**
 * Bulk review of mapping proposals in the Compliance tab (SPEC-2 REQ-2.18): filters,
 * selection ("Alle auswählen" respects the filters), counts for the confirm dialog and
 * merging the results of chunked requests (the API takes at most 1000 IDs per call).
 */

export const BULK_CHUNK = 1000;

export type ProposalFilter = {
  catalog: string;
  status: ApplicabilityStatus | '';
  /** Who proposed: agents or humans (contributors). */
  kind: 'agent' | 'human' | '';
};

export const emptyProposalFilter = (catalog = ''): ProposalFilter => ({
  catalog,
  status: '',
  kind: '',
});

export const filterProposals = (
  ps: ApplicabilityProposalView[],
  f: ProposalFilter,
): ApplicabilityProposalView[] =>
  ps.filter(
    (p) =>
      (!f.catalog || p.catalog === f.catalog) &&
      (!f.status || p.proposed.status === f.status) &&
      (!f.kind || p.proposedByKind === f.kind),
  );

export const isFiltering = (f: ProposalFilter) => !!(f.catalog || f.status || f.kind);

/** Catalogs that have open proposals, sorted. */
export const proposalCatalogs = (ps: ApplicabilityProposalView[]): string[] =>
  [...new Set(ps.map((p) => p.catalog))].sort();

/** Selected IDs that are still shown (a filter change narrows the selection). */
export const visibleSelection = (
  selected: ReadonlySet<string>,
  shown: ApplicabilityProposalView[],
): string[] => shown.filter((p) => selected.has(p.id)).map((p) => p.id);

/** "Alle auswählen": all shown are selected → clear them, else select all shown. */
export function toggleAll(
  selected: ReadonlySet<string>,
  shown: ApplicabilityProposalView[],
): Set<string> {
  const next = new Set(selected);
  const all = shown.length > 0 && shown.every((p) => next.has(p.id));
  for (const p of shown) {
    if (all) next.delete(p.id);
    else next.add(p.id);
  }
  return next;
}

export function toggleOne(selected: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(selected);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

/** Header checkbox state for the shown rows. */
export function allState(
  selected: ReadonlySet<string>,
  shown: ApplicabilityProposalView[],
): 'all' | 'some' | 'none' {
  const n = shown.filter((p) => selected.has(p.id)).length;
  if (n === 0) return 'none';
  return n === shown.length ? 'all' : 'some';
}

/** Selected proposals per proposed status (confirm dialog). */
export function countByProposedStatus(
  ps: ApplicabilityProposalView[],
  ids: readonly string[],
): Record<ApplicabilityStatus, number> {
  const set = new Set(ids);
  const counts: Record<ApplicabilityStatus, number> = {
    applicable: 0,
    not_applicable: 0,
    deviation: 0,
  };
  for (const p of ps) if (set.has(p.id)) counts[p.proposed.status] += 1;
  return counts;
}

export function chunks<T>(xs: readonly T[], size = BULK_CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += size) out.push(xs.slice(i, i + size));
  return out;
}

/** One result for several chunked calls of the same action. */
export function mergeResults(rs: BulkProposalResult[]): BulkProposalResult | null {
  const [first, ...rest] = rs;
  if (!first) return null;
  return rest.reduce<BulkProposalResult>(
    (a, r) => ({
      batch: a.batch,
      action: a.action,
      requested: a.requested + r.requested,
      succeeded: a.succeeded + r.succeeded,
      failed: a.failed + r.failed,
      remaining: a.remaining + r.remaining,
      byStatus: {
        applicable: a.byStatus.applicable + r.byStatus.applicable,
        not_applicable: a.byStatus.not_applicable + r.byStatus.not_applicable,
        deviation: a.byStatus.deviation + r.byStatus.deviation,
      },
      deviationsPendingApproval: a.deviationsPendingApproval + r.deviationsPendingApproval,
      notice: a.notice ?? r.notice,
      items: [...a.items, ...r.items],
    }),
    first,
  );
}

export const failedItems = (r: BulkProposalResult) => r.items.filter((i) => i.outcome === 'failed');

/** Short text for the "mapped REQs or justification" column. */
export function proposalMappingText(p: ApplicabilityProposalView): string {
  const i = p.proposed;
  if (i.status === 'not_applicable') return i.justification ?? '';
  if (i.requirements?.length) return i.requirements.join(', ');
  return i.justification ?? '';
}
