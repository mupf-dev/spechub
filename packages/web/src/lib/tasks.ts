import type {
  Assignee,
  AssigneeInput,
  ChangeKind,
  PlanSummary,
  Priority,
  ProjectRole,
  Requirement,
  SpecDiff,
  StaleChange,
  TaskStatus,
  TaskSummary,
} from '../api/types';
import { TASK_STATUSES } from '../api/types';
import { compareKeys, sortKeys } from './decision';
import { requirementDisplayChange } from './textdiff';

const enc = encodeURIComponent;

// Paths and audit object ids (`KEY/PLAN-n`, `KEY/TASK-n`).

export const plansTabPath = (project: string) => `/projects/${enc(project)}?tab=plans`;
export const planPath = (project: string, plan: string) =>
  `/projects/${enc(project)}/plans/${enc(plan)}`;
export const taskPath = (project: string, task: string) =>
  `/projects/${enc(project)}/tasks/${enc(task)}`;
export const planObjectId = (project: string, plan: string) => `${project}/${plan}`;
export const taskObjectId = (project: string, task: string) => `${project}/${task}`;

const isWriter = (r: ProjectRole | null | undefined) =>
  r === 'admin' || r === 'maintainer' || r === 'contributor';
const isMaint = (r: ProjectRole | null | undefined) => r === 'admin' || r === 'maintainer';

// Status rules (phase-4 contract, "Status rules"; the server decides, the UI explains).

export type StatusBlock = 'current' | 'permission' | 'dependencies' | 'evidence';
export type StatusOption = {
  status: TaskStatus;
  /** The button may be pressed. */
  enabled: boolean;
  /** Pressing it sends `force: true` (maintainer+, `done` without evidence). */
  force: boolean;
  /** Why the option is disabled or needs force; null when freely allowed. */
  block: StatusBlock | null;
  /** Unfinished dependencies (for `dependencies`). */
  deps: string[];
};

/**
 * Status buttons for a task: `in_progress` needs all dependencies done; `done` needs at least
 * one evidence entry, which maintainers may override with `force`. Readers cannot change status.
 */
export function statusOptions(
  task: { status: TaskStatus; evidenceCount: number },
  openDeps: string[],
  role: ProjectRole | null | undefined,
): StatusOption[] {
  return TASK_STATUSES.map((status) => {
    const base = { status, enabled: false, force: false, deps: [] as string[] };
    if (status === task.status) return { ...base, block: 'current' };
    if (!isWriter(role)) return { ...base, block: 'permission' };
    if (status === 'in_progress' && openDeps.length > 0)
      return { ...base, block: 'dependencies', deps: openDeps };
    if (status === 'done' && task.evidenceCount === 0)
      return isMaint(role)
        ? { ...base, enabled: true, force: true, block: 'evidence' }
        : { ...base, block: 'evidence' };
    return { ...base, enabled: true, block: null };
  });
}

// Dependencies.

export type DependencyRow = {
  key: string;
  title: string | null;
  status: TaskStatus | null;
  done: boolean;
};

/** Dependency keys resolved against the plan's tasks; unknown keys keep `status: null`. */
export function dependencyRows(keys: string[], planTasks: TaskSummary[]): DependencyRow[] {
  const byKey = new Map(planTasks.map((x) => [x.key, x]));
  return sortKeys(keys).map((key) => {
    const x = byKey.get(key);
    return {
      key,
      title: x?.title ?? null,
      status: x?.status ?? null,
      done: x?.status === 'done',
    };
  });
}

/** Keys of dependencies that are not done (unknown ones count as not done). */
export const openDependencies = (rows: DependencyRow[]) =>
  rows.filter((r) => !r.done).map((r) => r.key);

/** Candidates for the dependency picker: other tasks of the plan, naturally sorted. */
export const dependencyCandidates = (planTasks: TaskSummary[], self?: string) =>
  planTasks.filter((x) => x.key !== self).sort((a, b) => compareKeys(a.key, b.key));

// Board / grouped list.

export type StatusGroup = { status: TaskStatus; tasks: TaskSummary[] };

/** Tasks grouped by status in workflow order (all statuses, also empty ones). */
export function groupByStatus(tasks: TaskSummary[]): StatusGroup[] {
  return TASK_STATUSES.map((status) => ({
    status,
    tasks: tasks.filter((x) => x.status === status).sort((a, b) => compareKeys(a.key, b.key)),
  }));
}

export type BoardPos = { col: number; row: number };
export type BoardLayout = 'columns' | 'list';

/**
 * Keyboard movement on the task board. `sizes` are the task counts per status group.
 * Columns: ←/→ jump to the nearest non-empty column (row clamped), ↑/↓ move within a column.
 * List: ↑/↓ move through all groups in order, ←/→ do nothing. Home/End: first/last task.
 * Returns null when the key is not handled or there is nowhere to go.
 */
export function boardMove(
  sizes: number[],
  pos: BoardPos,
  key: string,
  layout: BoardLayout,
): BoardPos | null {
  const flat: BoardPos[] = sizes.flatMap((n, col) =>
    Array.from({ length: n }, (_, row) => ({ col, row })),
  );
  if (flat.length === 0) return null;
  const idx = flat.findIndex((p) => p.col === pos.col && p.row === pos.row);
  const same = (p: BoardPos) => (p.col === pos.col && p.row === pos.row ? null : p);
  if (key === 'Home') return same(flat[0]!);
  if (key === 'End') return same(flat[flat.length - 1]!);
  if (layout === 'list' || key === 'ArrowUp' || key === 'ArrowDown') {
    if (key === 'ArrowDown') {
      if (layout === 'list') return idx < flat.length - 1 ? flat[idx + 1]! : null;
      return pos.row < (sizes[pos.col] ?? 0) - 1 ? { col: pos.col, row: pos.row + 1 } : null;
    }
    if (key === 'ArrowUp') {
      if (layout === 'list') return idx > 0 ? flat[idx - 1]! : null;
      return pos.row > 0 ? { col: pos.col, row: pos.row - 1 } : null;
    }
    return null;
  }
  const dir = key === 'ArrowRight' ? 1 : key === 'ArrowLeft' ? -1 : 0;
  if (!dir) return null;
  for (let c = pos.col + dir; c >= 0 && c < sizes.length; c += dir) {
    const n = sizes[c] ?? 0;
    if (n > 0) return { col: c, row: Math.min(pos.row, n - 1) };
  }
  return null;
}

// Plan list.

export type TaskCounts = { total: number; done: number; byStatus: Record<TaskStatus, number> };

/**
 * Task counts of a plan summary from `taskCounts`, else `tasks`, else `taskCount` (total only);
 * null when the server sends none of them.
 */
export function planTaskCounts(p: PlanSummary): TaskCounts | null {
  const byStatus = Object.fromEntries(TASK_STATUSES.map((s) => [s, 0])) as Record<
    TaskStatus,
    number
  >;
  if (p.taskCounts) {
    for (const s of TASK_STATUSES) byStatus[s] = p.taskCounts[s] ?? 0;
  } else if (p.tasks) {
    for (const x of p.tasks) if (x.status in byStatus) byStatus[x.status]++;
  } else if (typeof p.taskCount === 'number') {
    return { total: p.taskCount, done: 0, byStatus };
  } else {
    return null;
  }
  const total = TASK_STATUSES.reduce((n, s) => n + byStatus[s], 0);
  return { total, done: byStatus.done, byStatus };
}

// Stale marking.

export type StaleRow = {
  key: string;
  kind: 'requirement' | 'criterion';
  change: ChangeKind;
  before: string | null;
  after: string | null;
  priorityBefore: Priority | null;
  priorityAfter: Priority | null;
};

const CHANGES: ChangeKind[] = ['added', 'removed', 'changed', 'unchanged'];

function sideText(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'string') return v;
  if (typeof v === 'object' && 'text' in v) {
    const text = (v as { text: unknown }).text;
    return typeof text === 'string' ? text : null;
  }
  return JSON.stringify(v);
}

function sidePriority(v: unknown): Priority | null {
  if (v && typeof v === 'object' && 'priority' in v) {
    const p = (v as { priority: unknown }).priority;
    if (p === 'must' || p === 'should' || p === 'could') return p;
  }
  return null;
}

/**
 * Display model of a task's `staleChanges`: one row per linked key with before/after text,
 * sorted by key. Sides may be plain text, `{ text, priority? }` or null; an unknown `change`
 * is derived from which sides exist (removed keys count as changed for staleness).
 */
export function staleRows(changes: StaleChange[] | null | undefined): StaleRow[] {
  return (changes ?? [])
    .map((c) => {
      const before = sideText(c.before);
      const after = sideText(c.after);
      const change: ChangeKind = CHANGES.includes(c.change as ChangeKind)
        ? (c.change as ChangeKind)
        : before === null
          ? 'added'
          : after === null
            ? 'removed'
            : 'changed';
      return {
        key: c.key,
        kind: c.key.startsWith('AC-') ? ('criterion' as const) : ('requirement' as const),
        change,
        before,
        after,
        priorityBefore: sidePriority(c.before),
        priorityAfter: sidePriority(c.after),
      };
    })
    .sort((a, b) => compareKeys(a.key, b.key));
}

/** Requirement keys whose text, priority or criteria changed (or that were added/removed). */
export function changedRequirementKeys(diff: SpecDiff): string[] {
  return sortKeys(
    diff.requirements.filter((r) => requirementDisplayChange(r) !== 'unchanged').map((r) => r.key),
  );
}

// Links (requirements/criteria picker).

export type TaskLinks = { requirements: string[]; criteria: string[] };

/** Toggles a requirement; removing it also removes its criteria. */
export function toggleRequirementLink(sel: TaskLinks, req: Requirement): TaskLinks {
  if (sel.requirements.includes(req.key)) {
    const own = new Set(req.criteria.map((c) => c.key));
    return {
      requirements: sel.requirements.filter((k) => k !== req.key),
      criteria: sel.criteria.filter((k) => !own.has(k)),
    };
  }
  return { ...sel, requirements: sortKeys([...sel.requirements, req.key]) };
}

/** Toggles a criterion; selecting it also selects its requirement (contract: implied). */
export function toggleCriterionLink(sel: TaskLinks, reqKey: string, acKey: string): TaskLinks {
  if (sel.criteria.includes(acKey))
    return { ...sel, criteria: sel.criteria.filter((k) => k !== acKey) };
  return {
    requirements: sortKeys([...sel.requirements, reqKey]),
    criteria: sortKeys([...sel.criteria, acKey]),
  };
}

/** Linked keys that do not exist in the given requirements (e.g. removed in a newer revision). */
export function missingLinks(sel: TaskLinks, reqs: Requirement[]): string[] {
  const known = new Set(reqs.flatMap((r) => [r.key, ...r.criteria.map((c) => c.key)]));
  return sortKeys([...sel.requirements, ...sel.criteria].filter((k) => !known.has(k)));
}

// Assignee.

/** `<select>` value of an assignee: `human:<id>`, `agent:<id>` or '' for nobody. */
export const assigneeValue = (a: Assignee | null | undefined) => (a ? `${a.kind}:${a.id}` : '');

/** Parses a `<select>` value back into the update input; '' unassigns (null). */
export function parseAssigneeValue(v: string): AssigneeInput | null {
  const i = v.indexOf(':');
  if (i < 0) return null;
  const kind = v.slice(0, i);
  const id = v.slice(i + 1);
  if (!id) return null;
  if (kind === 'human') return { kind: 'human', userId: id };
  if (kind === 'agent') return { kind: 'agent', agentId: id };
  return null;
}

/** Evidence of a requirement-trace task as a count (number, boolean or list accepted). */
export function evidenceCount(v: unknown): number {
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (Array.isArray(v)) return v.length;
  return 0;
}
