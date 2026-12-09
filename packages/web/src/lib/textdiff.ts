import type { ChangeKind, SpecDiff } from '../api/types';

export type LineOp = { op: 'same' | 'add' | 'del'; text: string };

/**
 * Line-based diff (LCS) between two texts, used to highlight what changed inside a section,
 * requirement or criterion. Inputs are small (spec sections), so O(n*m) is fine.
 */
export function lineDiff(before: string | null, after: string | null): LineOp[] {
  const a = before ? before.split('\n') : [];
  const b = after ? after.split('\n') : [];
  const n = a.length;
  const m = b.length;
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i]![j] =
        a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
    }
  }
  const out: LineOp[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ op: 'same', text: a[i]! });
      i++;
      j++;
    } else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) {
      out.push({ op: 'del', text: a[i++]! });
    } else {
      out.push({ op: 'add', text: b[j++]! });
    }
  }
  while (i < n) out.push({ op: 'del', text: a[i++]! });
  while (j < m) out.push({ op: 'add', text: b[j++]! });
  return out;
}

export type DiffCounts = Record<ChangeKind, number>;

/** Counts of changes over sections, requirements and criteria. */
export function countChanges(d: SpecDiff): {
  sections: DiffCounts;
  requirements: DiffCounts;
  criteria: DiffCounts;
} {
  const zero = (): DiffCounts => ({ added: 0, removed: 0, changed: 0, unchanged: 0 });
  const sections = zero();
  const requirements = zero();
  const criteria = zero();
  for (const s of d.sections) sections[s.change]++;
  for (const r of d.requirements) {
    requirements[r.change]++;
    for (const c of r.criteria) criteria[c.change]++;
  }
  return { sections, requirements, criteria };
}

/**
 * Effective change of a requirement row for display: a requirement whose own text is
 * unchanged but whose criteria changed is shown as "changed (criteria)".
 */
export function requirementDisplayChange(
  r: SpecDiff['requirements'][number],
): ChangeKind | 'criteria' {
  if (r.change !== 'unchanged') return r.change;
  return r.criteria.some((c) => c.change !== 'unchanged') ? 'criteria' : 'unchanged';
}

/** Filter for the "only changes" toggle. */
export function onlyChanged(d: SpecDiff): SpecDiff {
  return {
    sections: d.sections.filter((s) => s.change !== 'unchanged'),
    requirements: d.requirements
      .filter((r) => requirementDisplayChange(r) !== 'unchanged')
      .map((r) => ({ ...r, criteria: r.criteria.filter((c) => c.change !== 'unchanged') })),
  };
}
