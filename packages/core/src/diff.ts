import { normalizeBlock } from './markdown/common.ts';
import { acKey, reqKey, type SpecContent } from './model.ts';
import type { Priority } from './db/types.ts';

export type ChangeKind = 'added' | 'removed' | 'changed' | 'unchanged';

export type SectionDiff = { section: string; change: ChangeKind; before: string; after: string };
export type CriterionDiff = {
  key: string;
  change: ChangeKind;
  before: string | null;
  after: string | null;
};
export type RequirementDiff = {
  key: string;
  change: ChangeKind;
  before: { priority: Priority; text: string } | null;
  after: { priority: Priority; text: string } | null;
  criteria: CriterionDiff[];
};
export type SpecDiff = { sections: SectionDiff[]; requirements: RequirementDiff[] };

const TEXT_SECTIONS = ['context', 'goals', 'nonGoals', 'constraints', 'openQuestions'] as const;

function kind(before: unknown, after: unknown, same: boolean): ChangeKind {
  if (before === null || before === undefined) return 'added';
  if (after === null || after === undefined) return 'removed';
  return same ? 'unchanged' : 'changed';
}

/**
 * Structural diff between two revisions of the same spec, by stable ID (ADR-7).
 * A requirement counts as changed if its own text/priority changed; criterion changes are
 * reported separately and also mark the requirement entry via `criteria`.
 */
export function diffSpec(specNo: number, a: SpecContent, b: SpecContent): SpecDiff {
  const sections = TEXT_SECTIONS.map((s) => {
    const before = normalizeBlock(a[s]);
    const after = normalizeBlock(b[s]);
    return {
      section: s,
      change: before === after ? 'unchanged' : 'changed',
      before,
      after,
    } as SectionDiff;
  });
  const byNo = (c: SpecContent) => new Map(c.requirements.map((r) => [r.number!, r]));
  const ra = byNo(a);
  const rb = byNo(b);
  const numbers = [...new Set([...ra.keys(), ...rb.keys()])].sort((x, y) => x - y);
  const requirements = numbers.map((n): RequirementDiff => {
    const x = ra.get(n);
    const y = rb.get(n);
    const before = x ? { priority: x.priority, text: normalizeBlock(x.text) } : null;
    const after = y ? { priority: y.priority, text: normalizeBlock(y.text) } : null;
    const same =
      !!before && !!after && before.priority === after.priority && before.text === after.text;
    const ca = new Map((x?.criteria ?? []).map((c) => [c.number!, normalizeBlock(c.text)]));
    const cb = new Map((y?.criteria ?? []).map((c) => [c.number!, normalizeBlock(c.text)]));
    const acNumbers = [...new Set([...ca.keys(), ...cb.keys()])].sort((p, q) => p - q);
    const criteria = acNumbers.map((m) => {
      const cbf = ca.get(m) ?? null;
      const caf = cb.get(m) ?? null;
      return {
        key: acKey(specNo, n, m),
        change: kind(cbf, caf, cbf === caf),
        before: cbf,
        after: caf,
      };
    });
    return { key: reqKey(specNo, n), change: kind(before, after, same), before, after, criteria };
  });
  return { sections, requirements };
}

/** IDs (REQ and AC keys) whose content changed or which were removed between a and b. */
export function changedKeys(d: SpecDiff): Set<string> {
  const out = new Set<string>();
  for (const r of d.requirements) {
    if (r.change === 'changed' || r.change === 'removed') out.add(r.key);
    for (const c of r.criteria)
      if (c.change === 'changed' || c.change === 'removed') out.add(c.key);
  }
  return out;
}
