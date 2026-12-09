import type {
  CoverageStatus,
  CoverageView,
  DecisionSummary,
  RequirementTraceTask,
  SpecTrace,
  TaskStatus,
  TaskSummary,
  TraceEvidence,
} from '../api/types';
import { compareKeys, sortKeys } from './decision';
import { evidenceCount } from './tasks';

/**
 * Pure join helpers of the Verknüpfungen panel and the spec page (UX P1.2–P1.5,
 * docs/ux/traceability-ux.md). One rule for "which decisions apply here?" everywhere:
 * the same rule the context bundle for agents uses (REQ-1.21).
 */

const byKey = (a: { key: string }, b: { key: string }) => compareKeys(a.key, b.key);

export type DecisionGroups = {
  /** Linked and accepted. */
  linked: DecisionSummary[];
  /** Linked and proposed (not binding). */
  proposed: DecisionSummary[];
  /** Accepted, scope project, not already linked („Gilt projektweit“). */
  project: DecisionSummary[];
  /** Linked but superseded or rejected. */
  inactive: DecisionSummary[];
};

/**
 * Groups the decisions linked to a requirement or task plus the accepted project-wide ones
 * (`decisions?scope=project&status=accepted`). Project-wide decisions that are also linked
 * appear only once, under their link status.
 */
export function decisionGroups(
  linkedDecisions: DecisionSummary[],
  projectWide: DecisionSummary[] = [],
): DecisionGroups {
  const linked = [...linkedDecisions].sort(byKey);
  const keys = new Set(linked.map((d) => d.key));
  return {
    linked: linked.filter((d) => d.status === 'accepted'),
    proposed: linked.filter((d) => d.status === 'proposed'),
    project: projectWide
      .filter((d) => d.status === 'accepted' && d.scope === 'project' && !keys.has(d.key))
      .sort(byKey),
    inactive: linked.filter((d) => d.status === 'superseded' || d.status === 'rejected'),
  };
}

/**
 * Decision keys the context bundle of a task contains (core `context-bundle.ts`,
 * `decisionsFor`): accepted decisions linked via the task's requirements, then accepted
 * project-wide decisions not already listed. The task page shows exactly these as
 * „Verknüpft (angenommen)“ + „Gilt projektweit“.
 */
export function bundleDecisionKeys(
  linkedDecisions: DecisionSummary[],
  projectWide: DecisionSummary[],
): string[] {
  const linked = sortKeys(linkedDecisions.filter((d) => d.status === 'accepted').map((d) => d.key));
  const rest = projectWide
    .filter((d) => d.status === 'accepted' && d.scope === 'project' && !linked.includes(d.key))
    .map((d) => d.key);
  return [...linked, ...sortKeys(rest)];
}

/** Keys shown as applicable on the task page (linked accepted + project-wide). */
export const applicableKeys = (g: DecisionGroups) => [
  ...g.linked.map((d) => d.key),
  ...g.project.map((d) => d.key),
];

export type SidebarGroups = {
  spec: DecisionSummary[];
  project: DecisionSummary[];
  proposed: DecisionSummary[];
  inactive: DecisionSummary[];
};

/**
 * Spec sidebar „Entscheidungen“ (P1.5): accepted spec-scoped decisions of this spec,
 * accepted project-wide ones (from the project-wide list, so every spec shows them, plus
 * project-scoped ones linked here), proposed, superseded/rejected.
 */
export function sidebarGroups(
  specDecisions: DecisionSummary[],
  projectWide: DecisionSummary[] = [],
): SidebarGroups {
  const accepted = specDecisions.filter((d) => d.status === 'accepted');
  const project = new Map<string, DecisionSummary>();
  for (const d of [...accepted.filter((x) => x.scope === 'project'), ...projectWide])
    if (d.status === 'accepted' && d.scope === 'project') project.set(d.key, d);
  return {
    spec: accepted.filter((d) => d.scope !== 'project').sort(byKey),
    project: [...project.values()].sort(byKey),
    proposed: specDecisions.filter((d) => d.status === 'proposed').sort(byKey),
    inactive: specDecisions
      .filter((d) => d.status === 'superseded' || d.status === 'rejected')
      .sort(byKey),
  };
}

const TASK_ORDER: TaskStatus[] = ['in_review', 'in_progress', 'blocked', 'todo', 'done'];

/** Tasks in panel order: in review, in progress, blocked, open, done; then by key. */
export function sortPanelTasks<T extends { key: string; status: TaskStatus }>(tasks: T[]): T[] {
  return [...tasks].sort(
    (a, b) =>
      TASK_ORDER.indexOf(a.status) - TASK_ORDER.indexOf(b.status) || compareKeys(a.key, b.key),
  );
}

export type EvidenceRow = TraceEvidence & { task: string };

/** Evidence of the given tasks as one list (task order kept). */
export function flattenEvidence(tasks: RequirementTraceTask[]): EvidenceRow[] {
  return tasks.flatMap((x) => (x.evidenceItems ?? []).map((e) => ({ ...e, task: x.key })));
}

export type StripModel = {
  /** Accepted and proposed decisions linked to the requirement (rejected/superseded hidden). */
  decisions: DecisionSummary[];
  /** null: coverage is not shown for this revision. */
  coverage: { status: CoverageStatus; tasks: string[]; evidence: number } | null;
};

/**
 * Link strip under a requirement (P1.3). Decisions come from the spec trace joined with its
 * decision summaries; coverage only when the shown revision is the latest approved one.
 */
export function stripModel(
  req: string,
  trace: SpecTrace | undefined,
  coverage: CoverageView | undefined,
  tasks: TaskSummary[] | undefined,
): StripModel {
  const keys = trace?.requirements.find((r) => r.key === req)?.decisions ?? [];
  const summaries = new Map((trace?.decisions ?? []).map((d) => [d.key, d] as const));
  const decisions = sortKeys(keys)
    .map((k) => summaries.get(k))
    .filter(
      (d): d is DecisionSummary => !!d && (d.status === 'accepted' || d.status === 'proposed'),
    );
  const row = coverage?.requirements.find((r) => r.key === req);
  const byTask = new Map((tasks ?? []).map((x) => [x.key, x] as const));
  return {
    decisions,
    coverage: row
      ? {
          status: row.status,
          tasks: row.tasks,
          evidence: row.tasks.reduce((n, k) => n + (byTask.get(k)?.evidenceCount ?? 0), 0),
        }
      : null,
  };
}

export type OrphanLink = { key: string; decisions: string[]; tasks: string[] };

/**
 * Requirement keys linked by decisions or tasks that the shown content no longer contains
 * (P1.3 „Verknüpfungen zu entfernten Anforderungen“).
 */
export function orphanLinks(
  contentKeys: string[],
  trace: SpecTrace | undefined,
  tasks: TaskSummary[] | undefined,
  spec: string,
): OrphanLink[] {
  const shown = new Set(contentKeys);
  const prefix = `REQ-${spec.replace(/^SPEC-/, '')}.`;
  const out = new Map<string, OrphanLink>();
  const get = (key: string) => {
    let o = out.get(key);
    if (!o) out.set(key, (o = { key, decisions: [], tasks: [] }));
    return o;
  };
  for (const r of trace?.requirements ?? [])
    if (!shown.has(r.key) && r.decisions.length) get(r.key).decisions.push(...r.decisions);
  for (const x of tasks ?? [])
    for (const k of x.requirements)
      if (k.startsWith(prefix) && !shown.has(k)) get(k).tasks.push(x.key);
  return [...out.values()]
    .map((o) => ({ ...o, decisions: sortKeys(o.decisions), tasks: sortKeys(o.tasks) }))
    .sort(byKey);
}

/** Task counts of a decision's impact (P1.4 „Auswirkung“). */
export function impactSummary(tasks: { status: TaskStatus; stale: boolean }[]) {
  return {
    total: tasks.length,
    done: tasks.filter((x) => x.status === 'done').length,
    stale: tasks.filter((x) => x.stale).length,
  };
}

/** Evidence count of a trace task (count, boolean or list accepted). */
export const traceEvidenceCount = (x: RequirementTraceTask) =>
  x.evidenceItems?.length ?? evidenceCount(x.evidence);

/**
 * Keyboard navigation between requirements (`j` next, `J` previous): the key after/before
 * `current` in `keys`; without a current one the first (next) or last (previous). Stops at
 * the ends (null).
 */
export function nextRequirement(
  keys: string[],
  current: string | null,
  dir: 1 | -1,
): string | null {
  if (!keys.length) return null;
  const i = current ? keys.indexOf(current) : -1;
  if (i < 0) return dir === 1 ? keys[0]! : keys[keys.length - 1]!;
  return keys[i + dir] ?? null;
}
