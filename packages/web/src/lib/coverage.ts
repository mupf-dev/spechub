import {
  COVERAGE_STATUSES,
  type CoverageCounts,
  type CoverageRequirement,
  type CoverageStatus,
  type CoverageView,
} from '../api/types';

export type CoverageSegment = { status: CoverageStatus; count: number; percent: number };

/** Segments of the summary bar in status order; percentages of `total` with one decimal. */
export function coverageSegments(c: CoverageCounts): CoverageSegment[] {
  const total = c.total || COVERAGE_STATUSES.reduce((n, s) => n + (c[s] ?? 0), 0);
  return COVERAGE_STATUSES.map((status) => {
    const count = c[status] ?? 0;
    return { status, count, percent: total ? Math.round((count / total) * 1000) / 10 : 0 };
  });
}

const zero = (): CoverageCounts => ({ total: 0, uncovered: 0, covered: 0, done: 0, evidenced: 0 });

/** Summary counts computed from the rows (used when the server summary is missing). */
export function summarizeCoverage(rows: CoverageRequirement[]): CoverageView['summary'] {
  const requirements = zero();
  const criteria = zero();
  for (const r of rows) {
    requirements.total++;
    requirements[r.status]++;
    for (const c of r.criteria) {
      criteria.total++;
      criteria[c.status]++;
    }
  }
  return { requirements, criteria };
}

/** The server summary if present, else one computed from the rows. */
export const coverageSummary = (v: CoverageView) => v.summary ?? summarizeCoverage(v.requirements);

/**
 * Filter "only uncovered": keeps requirements that are uncovered themselves or have an uncovered
 * criterion; their criteria are reduced to the uncovered ones. Without the filter rows pass as is.
 */
export function filterCoverage(
  rows: CoverageRequirement[],
  onlyUncovered: boolean,
): CoverageRequirement[] {
  if (!onlyUncovered) return rows;
  return rows
    .filter((r) => r.status === 'uncovered' || r.criteria.some((c) => c.status === 'uncovered'))
    .map((r) => ({ ...r, criteria: r.criteria.filter((c) => c.status === 'uncovered') }));
}

/** Share of requirements that are at least covered, in percent (rounded). */
export function coveredPercent(c: CoverageCounts): number {
  if (!c.total) return 0;
  return Math.round(((c.total - c.uncovered) / c.total) * 100);
}
