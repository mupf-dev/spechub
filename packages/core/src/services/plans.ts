import { sql, type Transaction, type Updateable } from 'kysely';
import type { z } from 'zod';
import type { Actor, SystemActor } from '../actor.ts';
import { appendAudit } from '../audit.ts';
import { checkVersion, membershipOf, projectFor, type ServiceContext } from '../context.ts';
import type { Db } from '../db/index.ts';
import type {
  ActorKind,
  Database,
  EvidenceType,
  PlanRow,
  Priority,
  ProjectRow,
  SpecRow,
  StaleChangeJson,
  TaskEvidenceRow,
  TaskRow,
  TaskStatus,
} from '../db/types.ts';
import { diffSpec, type SpecDiff } from '../diff.ts';
import { DomainError, validation } from '../errors.ts';
import { normalizeBlock } from '../markdown/index.ts';
import { acKey, parseSpecKey, reqKey, specKey, type SpecContent } from '../model.ts';
import { assertCan, type Membership, type Permission } from '../permissions.ts';
import {
  type assigneeInputSchema,
  createPlanSchema,
  evidenceInputSchema,
  taskInputSchema,
  taskStatusSchema,
  updatePlanSchema,
  updateTaskSchema,
} from '../schemas.ts';
import { proposeAgentName } from './agents.ts';
import { actorColumns } from './anchors.ts';
import { toDecisionSummary, type DecisionSummary } from './decisions.ts';
import { iso, parseInput } from './input.ts';
import {
  assertNotArchived,
  latestApprovedNo,
  loadContent,
  loadRevision,
  loadSpec,
} from './specs.ts';

/**
 * Plans and tasks (REQ-1.9 – REQ-1.12, docs/contracts/phase4.md): plans bound to an approved
 * revision, tasks with links, dependencies, status rules, evidence, stale marking on approval
 * (ADR-15), rebase, coverage and task traceability. Permissions per ADR-8.
 */
export type StaleChange = StaleChangeJson;
export type Assignee = { kind: 'human' | 'agent'; id: string; label: string };
export type AssigneeInput = z.input<typeof assigneeInputSchema>;
export type TaskInput = z.input<typeof taskInputSchema>;
export type TaskUpdateInput = z.input<typeof updateTaskSchema>;
export type PlanInput = z.input<typeof createPlanSchema>;
export type PlanUpdateInput = z.input<typeof updatePlanSchema>;
export type EvidenceInput = z.input<typeof evidenceInputSchema>;

export type EvidenceView = {
  id: string;
  type: TaskEvidenceRow['type'];
  url: string;
  label: string | null;
  addedBy: string;
  addedByKind: ActorKind;
  addedAt: string;
};

export type TaskSummary = {
  key: string;
  plan: string;
  title: string;
  status: TaskStatus;
  assignee: Assignee | null;
  stale: boolean;
  requirements: string[];
  criteria: string[];
  evidenceCount: number;
};

export type TaskView = {
  key: string;
  plan: string;
  spec: string;
  revision: number;
  title: string;
  description: string;
  requirements: string[];
  criteria: string[];
  dependsOn: string[];
  dependents: string[];
  status: TaskStatus;
  assignee: Assignee | null;
  notes: string;
  evidence: EvidenceView[];
  stale: boolean;
  staleSince: string | null;
  staleChanges: StaleChange[];
  version: number;
  createdAt: string;
  updatedAt: string;
};

export type PlanSummary = {
  key: string;
  spec: string;
  revision: number;
  latestApprovedRevision: number | null;
  title: string;
  stale: boolean;
  staleSince: string | null;
  version: number;
  createdAt: string;
  taskCounts: Record<TaskStatus, number> & { total: number };
  staleTaskCount: number;
};

export type PlanView = {
  key: string;
  spec: string;
  revision: number;
  latestApprovedRevision: number | null;
  title: string;
  approach: string;
  stale: boolean;
  staleSince: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
  tasks: TaskSummary[];
};

export type CoverageStatus = 'uncovered' | 'covered' | 'done' | 'evidenced';
export type CoverageCounts = Record<CoverageStatus, number> & { total: number };
export type CoverageView = {
  spec: string;
  revision: number;
  summary: { requirements: CoverageCounts; criteria: CoverageCounts };
  requirements: {
    key: string;
    priority: Priority;
    text: string;
    status: CoverageStatus;
    tasks: string[];
    criteria: { key: string; text: string; status: CoverageStatus; tasks: string[] }[];
  }[];
};

export type TaskTraceView = {
  task: TaskView;
  /** Revision the texts come from: the latest approved one (removed keys: the task's). */
  revision: number;
  requirements: {
    key: string;
    priority: Priority;
    text: string;
    /** All acceptance criteria of the requirement in the same revision. */
    criteria: { key: string; text: string }[];
    revision: number;
    removed: boolean;
  }[];
  criteria: { key: string; text: string; revision: number; removed: boolean }[];
  decisions: DecisionSummary[];
};

/** Task entry of a requirement or decision trace (phase 4; `plan`/`evidenceItems`: UX B4). */
export type TraceTask = {
  key: string;
  title: string;
  status: TaskStatus;
  stale: boolean;
  /** Plan of the task. */
  plan: string;
  /** Number of evidence entries. */
  evidence: number;
  /** The evidence entries (oldest first). */
  evidenceItems: { type: EvidenceType; url: string; label: string | null }[];
};

type Trx = Transaction<Database>;
type Exec = Db | Trx;

export const planKey = (n: number) => `PLAN-${n}`;
export const taskKey = (n: number) => `TASK-${n}`;
const keyNumber = (prefix: string, key: string): number | null => {
  const m = new RegExp(`^${prefix}-([1-9]\\d*)$`).exec(key);
  return m ? Number(m[1]) : null;
};
export const parsePlanKey = (key: string) => keyNumber('PLAN', key);
export const parseTaskKey = (key: string) => keyNumber('TASK', key);

/** Natural order of REQ/AC/TASK keys by their numeric parts. */
function compareKeys(a: string, b: string): number {
  const na = a.match(/\d+/g)?.map(Number) ?? [];
  const nb = b.match(/\d+/g)?.map(Number) ?? [];
  for (let i = 0; i < Math.max(na.length, nb.length); i++) {
    const d = (na[i] ?? -1) - (nb[i] ?? -1);
    if (d !== 0) return d;
  }
  return a.localeCompare(b);
}
const sortedUnique = (keys: Iterable<string>) => [...new Set(keys)].sort(compareKeys);

// ---------------------------------------------------------------------------------------------
// Loading and views

type PlanLoaded = PlanRow & { spec_number: number };
export type TaskLoaded = TaskRow & {
  plan_number: number;
  plan_revision: number;
  spec_id: string;
  spec_number: number;
};

function selectPlans(db: Exec) {
  return db
    .selectFrom('plans as p')
    .innerJoin('specs as s', 's.id', 'p.spec_id')
    .selectAll('p')
    .select('s.number as spec_number');
}

function selectTasks(db: Exec) {
  return db
    .selectFrom('tasks as t')
    .innerJoin('plans as p', 'p.id', 't.plan_id')
    .innerJoin('specs as s', 's.id', 'p.spec_id')
    .selectAll('t')
    .select([
      'p.number as plan_number',
      'p.revision as plan_revision',
      's.id as spec_id',
      's.number as spec_number',
    ]);
}

function selectTaskSummaries(db: Exec) {
  return selectTasks(db).select(
    sql<number>`(select count(*)::int from task_evidence e where e.task_id = t.id)`.as(
      'evidence_count',
    ),
  );
}

async function loadPlan(
  db: Exec,
  project: ProjectRow,
  key: string,
  lock = false,
): Promise<PlanLoaded> {
  const n = parsePlanKey(key);
  const row =
    n === null
      ? undefined
      : await selectPlans(db)
          .where('p.project_id', '=', project.id)
          .where('p.number', '=', n)
          .$if(lock, (q) => q.forUpdate('p'))
          .executeTakeFirst();
  if (!row) throw new DomainError('NOT_FOUND', `Plan ${key} not found`);
  return row;
}

export async function loadTask(
  db: Exec,
  project: ProjectRow,
  key: string,
  lock = false,
): Promise<TaskLoaded> {
  const n = parseTaskKey(key);
  const row =
    n === null
      ? undefined
      : await selectTasks(db)
          .where('t.project_id', '=', project.id)
          .where('t.number', '=', n)
          .$if(lock, (q) => q.forUpdate('t'))
          .executeTakeFirst();
  if (!row) throw new DomainError('NOT_FOUND', `Task ${key} not found`);
  return row;
}

const assigneeOf = (t: TaskRow): Assignee | null =>
  t.assignee_kind && t.assignee_id
    ? { kind: t.assignee_kind, id: t.assignee_id, label: t.assignee_label ?? '' }
    : null;

export function evidenceView(e: TaskEvidenceRow): EvidenceView {
  return {
    id: e.id,
    type: e.type,
    url: e.url,
    label: e.label,
    addedBy: e.added_by_label,
    addedByKind: e.added_by_kind,
    addedAt: e.added_at.toISOString(),
  };
}

function summaryView(t: TaskLoaded & { evidence_count: number }): TaskSummary {
  return {
    key: taskKey(t.number),
    plan: planKey(t.plan_number),
    title: t.title,
    status: t.status,
    assignee: assigneeOf(t),
    stale: t.stale,
    requirements: t.requirements,
    criteria: t.criteria,
    evidenceCount: t.evidence_count,
  };
}

export async function buildTaskView(db: Exec, t: TaskLoaded): Promise<TaskView> {
  const deps = await db
    .selectFrom('task_dependencies as d')
    .innerJoin('tasks as x', 'x.id', 'd.depends_on_id')
    .select('x.number')
    .where('d.task_id', '=', t.id)
    .orderBy('x.number')
    .execute();
  const dependents = await db
    .selectFrom('task_dependencies as d')
    .innerJoin('tasks as x', 'x.id', 'd.task_id')
    .select('x.number')
    .where('d.depends_on_id', '=', t.id)
    .orderBy('x.number')
    .execute();
  const evidence = await db
    .selectFrom('task_evidence')
    .selectAll()
    .where('task_id', '=', t.id)
    .orderBy('added_at')
    .orderBy('id')
    .execute();
  return {
    key: taskKey(t.number),
    plan: planKey(t.plan_number),
    spec: specKey(t.spec_number),
    revision: t.revision,
    title: t.title,
    description: t.description,
    requirements: t.requirements,
    criteria: t.criteria,
    dependsOn: deps.map((d) => taskKey(d.number)),
    dependents: dependents.map((d) => taskKey(d.number)),
    status: t.status,
    assignee: assigneeOf(t),
    notes: t.notes,
    evidence: evidence.map(evidenceView),
    stale: t.stale,
    staleSince: iso(t.stale_since),
    staleChanges: t.stale_changes,
    version: t.version,
    createdAt: t.created_at.toISOString(),
    updatedAt: t.updated_at.toISOString(),
  };
}

async function reloadTaskView(db: Exec, project: ProjectRow, number: number): Promise<TaskView> {
  return buildTaskView(db, await loadTask(db, project, taskKey(number)));
}

async function planTasks(db: Exec, planId: string): Promise<TaskSummary[]> {
  const rows = await selectTaskSummaries(db)
    .where('t.plan_id', '=', planId)
    .orderBy('t.number')
    .execute();
  return rows.map(summaryView);
}

async function buildPlanView(db: Exec, p: PlanLoaded): Promise<PlanView> {
  return {
    key: planKey(p.number),
    spec: specKey(p.spec_number),
    revision: p.revision,
    latestApprovedRevision: await latestApprovedNo(db, p.spec_id),
    title: p.title,
    approach: p.approach,
    stale: p.stale,
    staleSince: iso(p.stale_since),
    version: p.version,
    createdAt: p.created_at.toISOString(),
    updatedAt: p.updated_at.toISOString(),
    createdBy: p.created_by_label,
    tasks: await planTasks(db, p.id),
  };
}

/** Plan fields for audit snapshots (without the task list). */
function planSnapshot(v: PlanView) {
  const { tasks: _tasks, ...rest } = v;
  return rest;
}

// ---------------------------------------------------------------------------------------------
// Guards and helpers

const planObjectId = (project: ProjectRow, n: number) => `${project.key}/${planKey(n)}`;
const taskObjectId = (project: ProjectRow, n: number) => `${project.key}/${taskKey(n)}`;

async function audit(
  ctx: ServiceContext,
  trx: Trx,
  project: ProjectRow,
  action: string,
  objectType: 'plan' | 'task',
  number: number,
  before: unknown,
  after: unknown,
): Promise<void> {
  await appendAudit(trx, ctx.actor, {
    projectId: project.id,
    action,
    objectType,
    objectId: objectType === 'plan' ? planObjectId(project, number) : taskObjectId(project, number),
    before,
    after,
    requestId: ctx.requestId,
  });
}

function isWsAdmin(ctx: ServiceContext): boolean {
  return ctx.actor.kind === 'human' && ctx.actor.isWorkspaceAdmin;
}

function need(ctx: ServiceContext, m: Membership, perm: Permission): void {
  assertCan(ctx.actor, perm, m, isWsAdmin(ctx));
}

const isOwnTask = (actor: Actor, t: TaskRow): boolean =>
  actor.kind === 'agent'
    ? t.assignee_kind === 'agent' && t.assignee_id === actor.agentId
    : t.assignee_kind === 'human' && t.assignee_id === actor.userId;

/** Agents work only on tasks assigned to them (claim first). */
function assertAgentOwnsTask(ctx: ServiceContext, t: TaskRow): void {
  if (ctx.actor.kind === 'agent' && !isOwnTask(ctx.actor, t)) {
    throw new DomainError('FORBIDDEN', `${taskKey(t.number)} is not assigned to this agent.`, {
      hint: 'Claim the task first (only unassigned tasks or your own can be claimed).',
    });
  }
}

async function nextNumber(trx: Trx, project: ProjectRow, kind: 'plan' | 'task'): Promise<number> {
  const counter = await trx
    .insertInto('project_counters')
    .values({ project_id: project.id, kind, value: 1 })
    .onConflict((oc) =>
      oc.columns(['project_id', 'kind']).doUpdateSet({ value: sql`project_counters.value + 1` }),
    )
    .returning('value')
    .executeTakeFirstOrThrow();
  return counter.value;
}

async function specById(db: Exec, id: string): Promise<SpecRow> {
  return db.selectFrom('specs').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
}

/**
 * Validates requirement and criterion links against one revision of the spec. A criterion
 * implies its requirement, which is added automatically. Returns the normalised links.
 */
async function validateLinks(
  db: Exec,
  spec: SpecRow,
  revision: number,
  requirements: string[],
  criteria: string[],
): Promise<{ requirements: string[]; criteria: string[] }> {
  const content = await loadContent(db, await loadRevision(db, spec, revision));
  const reqs = new Set<string>();
  const acs = new Map<string, string>();
  for (const r of content.requirements) {
    const rk = reqKey(spec.number, r.number!);
    reqs.add(rk);
    for (const c of r.criteria) acs.set(acKey(spec.number, r.number!, c.number!), rk);
  }
  const missing = [
    ...sortedUnique(requirements.filter((k) => !reqs.has(k))),
    ...sortedUnique(criteria.filter((k) => !acs.has(k))),
  ];
  if (missing.length) {
    throw new DomainError(
      'VALIDATION_FAILED',
      `${missing.join(', ')} ${missing.length === 1 ? 'does' : 'do'} not exist in revision ${revision} of ${specKey(spec.number)}.`,
      {
        hint: `Link only requirements and acceptance criteria of ${specKey(spec.number)} revision ${revision}.`,
        details: { missing },
      },
    );
  }
  return {
    requirements: sortedUnique([...requirements, ...criteria.map((c) => acs.get(c)!)]),
    criteria: sortedUnique(criteria),
  };
}

/** Changes of linked keys between two revisions (ADR-15); removed keys count as changed. */
export function staleChangesOf(diff: SpecDiff, links: Set<string>): StaleChange[] {
  const out: StaleChange[] = [];
  for (const r of diff.requirements) {
    if (links.has(r.key) && (r.change === 'changed' || r.change === 'removed')) {
      out.push({ key: r.key, change: r.change, before: r.before, after: r.after });
    }
    for (const c of r.criteria) {
      if (links.has(c.key) && (c.change === 'changed' || c.change === 'removed')) {
        out.push({
          key: c.key,
          change: c.change,
          before: c.before === null ? null : { text: c.before },
          after: c.after === null ? null : { text: c.after },
        });
      }
    }
  }
  return out;
}

/** Loads revision contents once per number. */
function contentCache(db: Exec, spec: SpecRow) {
  const cache = new Map<number, Promise<SpecContent>>();
  return (n: number): Promise<SpecContent> => {
    let c = cache.get(n);
    if (!c) {
      c = loadRevision(db, spec, n).then((rev) => loadContent(db, rev));
      cache.set(n, c);
    }
    return c;
  };
}

/**
 * Stale state of a task aligned to `revision` with the given links, relative to the latest
 * approved revision (used when links change on a task whose revision is behind).
 */
async function staleStateFor(
  db: Exec,
  spec: SpecRow,
  revision: number,
  links: string[],
): Promise<StaleChange[]> {
  const latest = await latestApprovedNo(db, spec.id);
  if (latest === null || latest <= revision) return [];
  const content = contentCache(db, spec);
  const diff = diffSpec(spec.number, await content(revision), await content(latest));
  return staleChangesOf(diff, new Set(links));
}

/**
 * Resolves dependency keys (same plan only) and rejects cycles (AC-1.10.1). `self` is the
 * task being changed (null on create: a new task has no dependents, so no cycle is possible).
 */
async function resolveDependencies(
  db: Exec,
  project: ProjectRow,
  planId: string,
  self: { id: string; number: number } | null,
  keys: string[],
): Promise<{ id: string; number: number; status: TaskStatus }[]> {
  const unique = sortedUnique(keys);
  if (!unique.length) return [];
  const numbers = unique.map((k) => parseTaskKey(k)!);
  if (self && numbers.includes(self.number)) {
    throw new DomainError(
      'VALIDATION_FAILED',
      `Dependency cycle: ${taskKey(self.number)} → ${taskKey(self.number)}.`,
      {
        hint: 'A task cannot depend on itself.',
        details: { cycle: [taskKey(self.number), taskKey(self.number)] },
      },
    );
  }
  const rows = await db
    .selectFrom('tasks')
    .select(['id', 'number', 'plan_id', 'status'])
    .where('project_id', '=', project.id)
    .where('number', 'in', numbers)
    .execute();
  const unknown = numbers.filter((n) => !rows.some((r) => r.number === n)).map(taskKey);
  if (unknown.length) {
    throw new DomainError('VALIDATION_FAILED', `Unknown dependencies: ${unknown.join(', ')}.`, {
      details: { unknown },
    });
  }
  const foreign = rows.filter((r) => r.plan_id !== planId).map((r) => taskKey(r.number));
  if (foreign.length) {
    throw new DomainError(
      'VALIDATION_FAILED',
      `${foreign.join(', ')} ${foreign.length === 1 ? 'belongs' : 'belong'} to another plan.`,
      { hint: 'Dependencies are allowed only between tasks of the same plan.' },
    );
  }
  if (self) {
    const edges = await db
      .selectFrom('task_dependencies as d')
      .innerJoin('tasks as x', 'x.id', 'd.task_id')
      .innerJoin('tasks as y', 'y.id', 'd.depends_on_id')
      .select(['x.number as from', 'y.number as to'])
      .where('x.plan_id', '=', planId)
      .execute();
    const graph = new Map<number, number[]>();
    for (const e of edges) {
      if (e.from === self.number) continue;
      graph.set(e.from, [...(graph.get(e.from) ?? []), e.to]);
    }
    graph.set(self.number, numbers);
    const cycle = findCycle(graph, self.number);
    if (cycle) {
      const names = cycle.map(taskKey);
      throw new DomainError('VALIDATION_FAILED', `Dependency cycle: ${names.join(' → ')}.`, {
        hint: 'Remove one of the dependencies in the cycle.',
        details: { cycle: names },
      });
    }
  }
  return rows
    .map((r) => ({ id: r.id, number: r.number, status: r.status }))
    .sort((a, b) => a.number - b.number);
}

/** Path start → … → start in the dependency graph, or null. */
function findCycle(graph: Map<number, number[]>, start: number): number[] | null {
  const seen = new Set<number>();
  const path: number[] = [start];
  const visit = (n: number): boolean => {
    for (const next of graph.get(n) ?? []) {
      if (next === start) {
        path.push(start);
        return true;
      }
      if (seen.has(next)) continue;
      seen.add(next);
      path.push(next);
      if (visit(next)) return true;
      path.pop();
    }
    return false;
  };
  return visit(start) ? path : null;
}

async function setDependencies(trx: Trx, taskId: string, deps: { id: string }[]): Promise<void> {
  await trx.deleteFrom('task_dependencies').where('task_id', '=', taskId).execute();
  if (deps.length) {
    await trx
      .insertInto('task_dependencies')
      .values(deps.map((d) => ({ task_id: taskId, depends_on_id: d.id })))
      .execute();
  }
}

async function resolveAssignee(
  db: Exec,
  project: ProjectRow,
  input: z.output<typeof assigneeInputSchema>,
): Promise<{ assignee_kind: 'human' | 'agent'; assignee_id: string; assignee_label: string }> {
  if (input.kind === 'agent') {
    // Phase 5: only agents with a `propose` scope in the project can work on tasks.
    const name = await proposeAgentName(db, project.id, input.agentId);
    if (name === undefined) {
      throw new DomainError(
        'VALIDATION_FAILED',
        `Agent ${input.agentId} has no propose scope in project ${project.key}.`,
        { hint: 'Give the agent the scope "propose" in this project first (project admin).' },
      );
    }
    return { assignee_kind: 'agent', assignee_id: input.agentId, assignee_label: name };
  }
  const member = await db
    .selectFrom('project_members as m')
    .innerJoin('users as u', 'u.id', 'm.user_id')
    .select(['u.display_name', 'm.role'])
    .where('m.project_id', '=', project.id)
    .where('m.user_id', '=', input.userId)
    .executeTakeFirst();
  if (!member || member.role === 'reader') {
    throw new DomainError(
      'VALIDATION_FAILED',
      'The assignee must be a project member with role contributor or higher.',
      { hint: 'Pick a contributor, maintainer or admin of the project.' },
    );
  }
  return {
    assignee_kind: 'human',
    assignee_id: input.userId,
    assignee_label: member.display_name,
  };
}

async function openDependencies(db: Exec, taskId: string): Promise<string[]> {
  const rows = await db
    .selectFrom('task_dependencies as d')
    .innerJoin('tasks as x', 'x.id', 'd.depends_on_id')
    .select('x.number')
    .where('d.task_id', '=', taskId)
    .where('x.status', '<>', 'done')
    .orderBy('x.number')
    .execute();
  return rows.map((r) => taskKey(r.number));
}

async function evidenceCount(db: Exec, taskId: string): Promise<number> {
  const row = await db
    .selectFrom('task_evidence')
    .select(sql<number>`count(*)::int`.as('n'))
    .where('task_id', '=', taskId)
    .executeTakeFirstOrThrow();
  return row.n;
}

/**
 * Checks a status change (REQ-1.10, contract status rules). Returns true when `done` was
 * forced without evidence by a maintainer.
 */
async function checkStatusChange(
  ctx: ServiceContext,
  db: Exec,
  m: Membership,
  t: TaskRow,
  to: TaskStatus,
  force: boolean,
): Promise<boolean> {
  const key = taskKey(t.number);
  if (ctx.actor.kind === 'agent') {
    if (to === 'done') {
      throw new DomainError('FORBIDDEN', `Agents cannot mark ${key} done.`, {
        hint: 'Set the task to in_review; a human marks it done.',
      });
    }
    if (t.status === 'done') {
      throw new DomainError('FORBIDDEN', `${key} is done; agents cannot reopen it.`, {
        hint: 'Ask a human contributor to reopen the task.',
      });
    }
  }
  if (to === 'in_progress') {
    const open = await openDependencies(db, t.id);
    if (open.length) {
      throw new DomainError(
        'INVALID_TRANSITION',
        `${key} cannot start: ${open.join(', ')} ${open.length === 1 ? 'is' : 'are'} not done.`,
        {
          hint: `Finish ${open.join(', ')} first, or set ${key} to blocked.`,
          details: { openDependencies: open },
        },
      );
    }
  }
  if (to === 'done' && (await evidenceCount(db, t.id)) === 0) {
    if (!force) {
      throw new DomainError('INVALID_TRANSITION', `${key} has no evidence and cannot be done.`, {
        hint: 'Add evidence (PR, commit, test run) first; a maintainer can force it.',
      });
    }
    need(ctx, m, 'task.force');
    return true;
  }
  return false;
}

// ---------------------------------------------------------------------------------------------
// Plans

export async function createPlan(
  ctx: ServiceContext,
  projectKey: string,
  input: PlanInput,
): Promise<PlanView> {
  const data = parseInput(createPlanSchema, input);
  return ctx.db.transaction().execute(async (trx) => {
    const project = await projectFor({ ...ctx, db: trx }, projectKey, 'plan.edit');
    const spec = await loadSpec(trx, project, data.spec);
    assertNotArchived(spec);
    const latest = await latestApprovedNo(trx, spec.id);
    const revision = data.revision ?? latest;
    if (revision === null) {
      throw new DomainError(
        'INVALID_TRANSITION',
        `${data.spec} has no approved revision to plan against.`,
        { hint: 'Submit the draft for review; plans can be created once it is approved.' },
      );
    }
    const rev = await loadRevision(trx, spec, revision);
    if (rev.status !== 'approved') {
      throw new DomainError(
        'INVALID_TRANSITION',
        `Revision ${revision} of ${data.spec} is ${rev.status}; plans need an approved revision.`,
        {
          hint:
            latest === null
              ? 'Submit the revision for review; plans can be created once it is approved.'
              : `Plan against the latest approved revision ${latest}.`,
        },
      );
    }
    const number = await nextNumber(trx, project, 'plan');
    const now = new Date();
    await trx
      .insertInto('plans')
      .values({
        project_id: project.id,
        spec_id: spec.id,
        number,
        title: data.title,
        approach: normalizeBlock(data.approach),
        revision,
        ...actorColumns('created_by', ctx.actor),
        created_at: now,
        updated_at: now,
      })
      .execute();
    const view = await buildPlanView(trx, await loadPlan(trx, project, planKey(number)));
    await audit(ctx, trx, project, 'plan.created', 'plan', number, undefined, planSnapshot(view));
    return view;
  });
}

function taskCountsOf(c: Record<string, number>): PlanSummary['taskCounts'] {
  const counts = { total: 0, todo: 0, in_progress: 0, blocked: 0, in_review: 0, done: 0 };
  for (const st of ['todo', 'in_progress', 'blocked', 'in_review', 'done'] as const) {
    counts[st] = c[st] ?? 0;
    counts.total += counts[st];
  }
  return counts;
}

export async function listPlans(
  ctx: ServiceContext,
  projectKey: string,
  filter: { spec?: string | undefined; stale?: boolean | undefined } = {},
): Promise<PlanSummary[]> {
  const project = await projectFor(ctx, projectKey, 'project.read');
  let specNo: number | undefined;
  if (filter.spec !== undefined) {
    const n = parseSpecKey(filter.spec);
    if (n === null) throw validation(`Invalid spec key "${filter.spec}".`);
    specNo = n;
  }
  const rows = await selectPlans(ctx.db)
    .select([
      sql<
        Record<string, number>
      >`(select coalesce(jsonb_object_agg(c.status, c.n), '{}'::jsonb) from (select x.status, count(*)::int as n from tasks x where x.plan_id = p.id group by x.status) c)`.as(
        'status_counts',
      ),
      sql<number>`(select count(*)::int from tasks x where x.plan_id = p.id and x.stale)`.as(
        'stale_task_count',
      ),
      sql<
        number | null
      >`(select r.number from spec_revisions r where r.spec_id = p.spec_id and r.status = 'approved')`.as(
        'latest_approved',
      ),
    ])
    .where('p.project_id', '=', project.id)
    .$if(specNo !== undefined, (q) => q.where('s.number', '=', specNo!))
    .$if(filter.stale !== undefined, (q) => q.where('p.stale', '=', filter.stale!))
    .orderBy('p.number')
    .execute();
  return rows.map((p) => ({
    key: planKey(p.number),
    spec: specKey(p.spec_number),
    revision: p.revision,
    latestApprovedRevision: p.latest_approved,
    title: p.title,
    stale: p.stale,
    staleSince: iso(p.stale_since),
    version: p.version,
    createdAt: p.created_at.toISOString(),
    taskCounts: taskCountsOf(p.status_counts),
    staleTaskCount: p.stale_task_count,
  }));
}

export async function getPlan(
  ctx: ServiceContext,
  projectKey: string,
  planKeyStr: string,
): Promise<PlanView> {
  const project = await projectFor(ctx, projectKey, 'project.read');
  return buildPlanView(ctx.db, await loadPlan(ctx.db, project, planKeyStr));
}

export async function updatePlan(
  ctx: ServiceContext,
  projectKey: string,
  planKeyStr: string,
  input: PlanUpdateInput,
  expectedVersion: number | undefined,
): Promise<PlanView> {
  const data = parseInput(updatePlanSchema, input);
  return ctx.db.transaction().execute(async (trx) => {
    const project = await projectFor({ ...ctx, db: trx }, projectKey, 'plan.edit');
    const plan = await loadPlan(trx, project, planKeyStr, true);
    checkVersion(plan.version, expectedVersion, planKey(plan.number));
    const before = await buildPlanView(trx, plan);
    await trx
      .updateTable('plans')
      .set({
        ...(data.title !== undefined && { title: data.title }),
        ...(data.approach !== undefined && { approach: normalizeBlock(data.approach) }),
        version: plan.version + 1,
        updated_at: new Date(),
      })
      .where('id', '=', plan.id)
      .execute();
    const after = await buildPlanView(trx, await loadPlan(trx, project, planKeyStr));
    await audit(
      ctx,
      trx,
      project,
      'plan.updated',
      'plan',
      plan.number,
      planSnapshot(before),
      planSnapshot(after),
    );
    return after;
  });
}

/**
 * Moves the plan to the latest approved revision and clears its stale flag. Refused while a
 * task of the plan is stale unless a maintainer forces it. Tasks that are not stale but
 * aligned to an older revision move along (their links did not change).
 */
export async function rebasePlan(
  ctx: ServiceContext,
  projectKey: string,
  planKeyStr: string,
  expectedVersion: number | undefined,
  opts: { force?: boolean | undefined } = {},
): Promise<PlanView> {
  return ctx.db.transaction().execute(async (trx) => {
    const project = await projectFor({ ...ctx, db: trx }, projectKey, 'plan.edit');
    const m = await membershipOf(trx, ctx.actor, project.id);
    const plan = await loadPlan(trx, project, planKeyStr, true);
    checkVersion(plan.version, expectedVersion, planKey(plan.number));
    const latest = (await latestApprovedNo(trx, plan.spec_id))!;
    const tasks = await trx
      .selectFrom('tasks')
      .selectAll()
      .where('plan_id', '=', plan.id)
      .orderBy('number')
      .forUpdate()
      .execute();
    const stale = tasks.filter((t) => t.stale).map((t) => taskKey(t.number));
    let forced = false;
    if (stale.length) {
      if (!opts.force) {
        throw new DomainError(
          'INVALID_TRANSITION',
          `${planKey(plan.number)} still has stale tasks: ${stale.join(', ')}.`,
          {
            hint: `Rebase ${stale.join(', ')} first; a maintainer can force the plan rebase.`,
            details: { staleTasks: stale },
          },
        );
      }
      need(ctx, m, 'task.force');
      forced = true;
    }
    const before = await buildPlanView(trx, plan);
    const now = new Date();
    const aligned = tasks.filter((t) => !t.stale && t.revision < latest);
    for (const t of aligned) {
      await trx
        .updateTable('tasks')
        .set({ revision: latest, version: t.version + 1, updated_at: now })
        .where('id', '=', t.id)
        .execute();
    }
    await trx
      .updateTable('plans')
      .set({
        revision: latest,
        stale: false,
        stale_since: null,
        version: plan.version + 1,
        updated_at: now,
      })
      .where('id', '=', plan.id)
      .execute();
    const after = await buildPlanView(trx, await loadPlan(trx, project, planKeyStr));
    await audit(ctx, trx, project, 'plan.rebased', 'plan', plan.number, planSnapshot(before), {
      ...planSnapshot(after),
      alignedTasks: aligned.map((t) => taskKey(t.number)),
      ...(forced && { forced: true, staleTasks: stale }),
    });
    return after;
  });
}

// ---------------------------------------------------------------------------------------------
// Tasks

export async function createTask(
  ctx: ServiceContext,
  projectKey: string,
  planKeyStr: string,
  input: TaskInput,
): Promise<TaskView> {
  const data = parseInput(taskInputSchema, input);
  return ctx.db.transaction().execute(async (trx) => {
    const project = await projectFor({ ...ctx, db: trx }, projectKey, 'task.edit');
    const plan = await loadPlan(trx, project, planKeyStr, true);
    const spec = await specById(trx, plan.spec_id);
    const links = await validateLinks(trx, spec, plan.revision, data.requirements, data.criteria);
    const deps = await resolveDependencies(trx, project, plan.id, null, data.dependsOn);
    const changes = await staleStateFor(trx, spec, plan.revision, [
      ...links.requirements,
      ...links.criteria,
    ]);
    const number = await nextNumber(trx, project, 'task');
    const now = new Date();
    const row = await trx
      .insertInto('tasks')
      .values({
        project_id: project.id,
        plan_id: plan.id,
        number,
        title: data.title,
        description: normalizeBlock(data.description),
        requirements: links.requirements,
        criteria: links.criteria,
        status: 'todo',
        revision: plan.revision,
        stale: changes.length > 0,
        stale_since: changes.length ? now : null,
        stale_changes: JSON.stringify(changes),
        ...actorColumns('created_by', ctx.actor),
        created_at: now,
        updated_at: now,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await setDependencies(trx, row.id, deps);
    const view = await reloadTaskView(trx, project, number);
    await audit(ctx, trx, project, 'task.created', 'task', number, undefined, view);
    return view;
  });
}

export async function getTask(
  ctx: ServiceContext,
  projectKey: string,
  taskKeyStr: string,
): Promise<TaskView> {
  const project = await projectFor(ctx, projectKey, 'project.read');
  return buildTaskView(ctx.db, await loadTask(ctx.db, project, taskKeyStr));
}

export type TaskFilter = {
  plan?: string | undefined;
  spec?: string | undefined;
  status?: TaskStatus[] | undefined;
  assignee?: 'me' | string | undefined;
  stale?: boolean | undefined;
  requirement?: string | undefined;
};

export async function listTasks(
  ctx: ServiceContext,
  projectKey: string,
  filter: TaskFilter = {},
): Promise<TaskSummary[]> {
  const project = await projectFor(ctx, projectKey, 'project.read');
  const planNo = filter.plan === undefined ? undefined : parsePlanKey(filter.plan);
  if (planNo === null) throw validation(`Invalid plan key "${filter.plan}".`);
  const specNo = filter.spec === undefined ? undefined : parseSpecKey(filter.spec);
  if (specNo === null) throw validation(`Invalid spec key "${filter.spec}".`);
  for (const s of filter.status ?? []) {
    if (!taskStatusSchema.safeParse(s).success) throw validation(`Unknown task status "${s}".`);
  }
  const a = ctx.actor;
  const assignee =
    filter.assignee === 'me' ? (a.kind === 'human' ? a.userId : a.agentId) : filter.assignee;
  if (assignee !== undefined && !/^[0-9a-f-]{36}$/i.test(assignee)) {
    throw validation('assignee must be "me" or a user/agent id.');
  }
  const rows = await selectTaskSummaries(ctx.db)
    .where('t.project_id', '=', project.id)
    .$if(planNo !== undefined, (q) => q.where('p.number', '=', planNo!))
    .$if(specNo !== undefined, (q) => q.where('s.number', '=', specNo!))
    .$if(!!filter.status?.length, (q) => q.where('t.status', 'in', filter.status!))
    .$if(assignee !== undefined, (q) => q.where('t.assignee_id', '=', assignee!))
    .$if(filter.stale !== undefined, (q) => q.where('t.stale', '=', filter.stale!))
    .$if(filter.requirement !== undefined, (q) =>
      q.where(sql<boolean>`t.requirements @> array[${filter.requirement!}]::text[]`),
    )
    .orderBy('t.number')
    .execute();
  return rows.map(summaryView);
}

/**
 * Changes a task. Content, links, dependencies and assignee need `task.edit` (humans
 * contributor+); status and notes need `task.work` (also `propose` agents on their own
 * tasks, never `done`). Status changes are audited as `task.status_changed`.
 */
export async function updateTask(
  ctx: ServiceContext,
  projectKey: string,
  taskKeyStr: string,
  input: TaskUpdateInput,
  expectedVersion: number | undefined,
): Promise<TaskView> {
  const data = parseInput(updateTaskSchema, input);
  const edits =
    data.title !== undefined ||
    data.description !== undefined ||
    data.requirements !== undefined ||
    data.criteria !== undefined ||
    data.dependsOn !== undefined ||
    data.assignee !== undefined;
  const work = data.status !== undefined || data.notes !== undefined;
  if (!edits && !work) throw validation('Nothing to change.');
  return ctx.db.transaction().execute(async (trx) => {
    const project = await projectFor({ ...ctx, db: trx }, projectKey, 'project.read');
    const m = await membershipOf(trx, ctx.actor, project.id);
    if (edits) need(ctx, m, 'task.edit');
    if (work) need(ctx, m, 'task.work');
    const t = await loadTask(trx, project, taskKeyStr, true);
    assertAgentOwnsTask(ctx, t);
    checkVersion(t.version, expectedVersion, taskKey(t.number));
    const before = await buildTaskView(trx, t);
    const set: Updateable<Database['tasks']> = {};
    if (data.title !== undefined) set.title = data.title;
    if (data.description !== undefined) set.description = normalizeBlock(data.description);
    if (data.notes !== undefined) set.notes = normalizeBlock(data.notes);
    if (data.requirements !== undefined || data.criteria !== undefined) {
      const spec = await specById(trx, t.spec_id);
      const links = await validateLinks(
        trx,
        spec,
        t.revision,
        data.requirements ?? t.requirements,
        data.criteria ?? t.criteria,
      );
      set.requirements = links.requirements;
      set.criteria = links.criteria;
      const changes = await staleStateFor(trx, spec, t.revision, [
        ...links.requirements,
        ...links.criteria,
      ]);
      set.stale = changes.length > 0;
      set.stale_since = changes.length ? (t.stale_since ?? new Date()) : null;
      set.stale_changes = JSON.stringify(changes);
    }
    if (data.dependsOn !== undefined) {
      const deps = await resolveDependencies(
        trx,
        project,
        t.plan_id,
        { id: t.id, number: t.number },
        data.dependsOn,
      );
      await setDependencies(trx, t.id, deps);
    }
    if (data.assignee !== undefined) {
      Object.assign(
        set,
        data.assignee === null
          ? { assignee_kind: null, assignee_id: null, assignee_label: null }
          : await resolveAssignee(trx, project, data.assignee),
      );
    }
    let forced = false;
    const statusChange = data.status !== undefined && data.status !== t.status;
    if (statusChange) {
      forced = await checkStatusChange(ctx, trx, m, t, data.status!, data.force ?? false);
      set.status = data.status!;
    }
    await trx
      .updateTable('tasks')
      .set({ ...set, version: t.version + 1, updated_at: new Date() })
      .where('id', '=', t.id)
      .execute();
    const after = await reloadTaskView(trx, project, t.number);
    await audit(
      ctx,
      trx,
      project,
      statusChange ? 'task.status_changed' : 'task.updated',
      'task',
      t.number,
      before,
      forced ? { ...after, forced: true } : after,
    );
    return after;
  });
}

/** Assigns the caller and starts the task (unassigned or own tasks only). */
export async function claimTask(
  ctx: ServiceContext,
  projectKey: string,
  taskKeyStr: string,
  expectedVersion?: number,
): Promise<TaskView> {
  return ctx.db.transaction().execute(async (trx) => {
    const project = await projectFor({ ...ctx, db: trx }, projectKey, 'task.work');
    const m = await membershipOf(trx, ctx.actor, project.id);
    const t = await loadTask(trx, project, taskKeyStr, true);
    if (expectedVersion !== undefined) checkVersion(t.version, expectedVersion, taskKey(t.number));
    const key = taskKey(t.number);
    if (t.assignee_id !== null && !isOwnTask(ctx.actor, t)) {
      throw new DomainError('CONFLICT', `${key} is assigned to ${t.assignee_label}.`, {
        hint: 'Only unassigned tasks or your own can be claimed; ask for it to be reassigned.',
      });
    }
    if (t.status === 'done') {
      throw new DomainError('INVALID_TRANSITION', `${key} is already done.`);
    }
    if (t.status !== 'in_progress') await checkStatusChange(ctx, trx, m, t, 'in_progress', false);
    const before = await buildTaskView(trx, t);
    const a = ctx.actor;
    await trx
      .updateTable('tasks')
      .set({
        assignee_kind: a.kind,
        assignee_id: a.kind === 'human' ? a.userId : a.agentId,
        assignee_label: a.displayName,
        status: 'in_progress',
        version: t.version + 1,
        updated_at: new Date(),
      })
      .where('id', '=', t.id)
      .execute();
    const after = await reloadTaskView(trx, project, t.number);
    await audit(ctx, trx, project, 'task.claimed', 'task', t.number, before, after);
    return after;
  });
}

export async function addTaskEvidence(
  ctx: ServiceContext,
  projectKey: string,
  taskKeyStr: string,
  input: EvidenceInput,
): Promise<TaskView> {
  const data = parseInput(evidenceInputSchema, input);
  return ctx.db.transaction().execute(async (trx) => {
    const project = await projectFor({ ...ctx, db: trx }, projectKey, 'task.work');
    const t = await loadTask(trx, project, taskKeyStr, true);
    assertAgentOwnsTask(ctx, t);
    const before = await buildTaskView(trx, t);
    const ev = await trx
      .insertInto('task_evidence')
      .values({
        task_id: t.id,
        type: data.type,
        url: data.url,
        label: data.label ?? null,
        ...actorColumns('added_by', ctx.actor),
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    await trx
      .updateTable('tasks')
      .set({ version: t.version + 1, updated_at: new Date() })
      .where('id', '=', t.id)
      .execute();
    const after = await reloadTaskView(trx, project, t.number);
    await audit(ctx, trx, project, 'task.evidence_added', 'task', t.number, before, {
      ...after,
      addedEvidence: evidenceView(ev),
    });
    return after;
  });
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function removeTaskEvidence(
  ctx: ServiceContext,
  projectKey: string,
  taskKeyStr: string,
  evidenceId: string,
): Promise<TaskView> {
  return ctx.db.transaction().execute(async (trx) => {
    const project = await projectFor({ ...ctx, db: trx }, projectKey, 'task.edit');
    const t = await loadTask(trx, project, taskKeyStr, true);
    const ev = UUID.test(evidenceId)
      ? await trx
          .selectFrom('task_evidence')
          .selectAll()
          .where('id', '=', evidenceId)
          .where('task_id', '=', t.id)
          .executeTakeFirst()
      : undefined;
    if (!ev) throw new DomainError('NOT_FOUND', `Evidence ${evidenceId} not found`);
    const before = await buildTaskView(trx, t);
    await trx.deleteFrom('task_evidence').where('id', '=', ev.id).execute();
    await trx
      .updateTable('tasks')
      .set({ version: t.version + 1, updated_at: new Date() })
      .where('id', '=', t.id)
      .execute();
    const after = await reloadTaskView(trx, project, t.number);
    await audit(ctx, trx, project, 'task.evidence_removed', 'task', t.number, before, {
      ...after,
      removedEvidence: evidenceView(ev),
    });
    return after;
  });
}

/**
 * Aligns the task to the latest approved revision and clears its stale state (ADR-15). All
 * links must exist there; removed ones have to be unlinked first.
 */
export async function rebaseTask(
  ctx: ServiceContext,
  projectKey: string,
  taskKeyStr: string,
  expectedVersion: number | undefined,
): Promise<TaskView> {
  return ctx.db.transaction().execute(async (trx) => {
    const project = await projectFor({ ...ctx, db: trx }, projectKey, 'task.work');
    const t = await loadTask(trx, project, taskKeyStr, true);
    assertAgentOwnsTask(ctx, t);
    checkVersion(t.version, expectedVersion, taskKey(t.number));
    const spec = await specById(trx, t.spec_id);
    const latest = (await latestApprovedNo(trx, spec.id))!;
    try {
      await validateLinks(trx, spec, latest, t.requirements, t.criteria);
    } catch (e) {
      if (!(e instanceof DomainError) || e.code !== 'VALIDATION_FAILED') throw e;
      const missing = (e.details as { missing: string[] }).missing;
      throw new DomainError(
        'VALIDATION_FAILED',
        `${taskKey(t.number)} links ${missing.join(', ')}, which ${missing.length === 1 ? 'does' : 'do'} not exist in revision ${latest} of ${specKey(spec.number)}.`,
        {
          hint: `Unlink ${missing.join(', ')} from ${taskKey(t.number)} (update its requirements/criteria), then rebase.`,
          details: { missing },
        },
      );
    }
    const before = await buildTaskView(trx, t);
    await trx
      .updateTable('tasks')
      .set({
        revision: latest,
        stale: false,
        stale_since: null,
        stale_changes: '[]',
        version: t.version + 1,
        updated_at: new Date(),
      })
      .where('id', '=', t.id)
      .execute();
    const after = await reloadTaskView(trx, project, t.number);
    await audit(ctx, trx, project, 'task.rebased', 'task', t.number, before, after);
    return after;
  });
}

/** Deletes a `todo` task without evidence and dependents (maintainer+). */
export async function deleteTask(
  ctx: ServiceContext,
  projectKey: string,
  taskKeyStr: string,
  expectedVersion: number | undefined,
): Promise<void> {
  await ctx.db.transaction().execute(async (trx) => {
    const project = await projectFor({ ...ctx, db: trx }, projectKey, 'task.delete');
    const t = await loadTask(trx, project, taskKeyStr, true);
    checkVersion(t.version, expectedVersion, taskKey(t.number));
    const view = await buildTaskView(trx, t);
    if (t.status !== 'todo' || view.evidence.length) {
      throw new DomainError(
        'INVALID_TRANSITION',
        `${view.key} cannot be deleted: only todo tasks without evidence can be deleted.`,
        { hint: 'Keep the task for the record; set it to blocked or leave a note instead.' },
      );
    }
    if (view.dependents.length) {
      throw new DomainError(
        'CONFLICT',
        `${view.key} cannot be deleted: ${view.dependents.join(', ')} depend on it.`,
        { hint: `Remove the dependency from ${view.dependents.join(', ')} first.` },
      );
    }
    await trx.deleteFrom('tasks').where('id', '=', t.id).execute();
    await audit(ctx, trx, project, 'task.deleted', 'task', t.number, view, undefined);
  });
}

// ---------------------------------------------------------------------------------------------
// Stale marking (ADR-15), called from approveRevision inside the approval transaction

/**
 * Marks every plan of the spec bound to a revision older than `approved` as stale, and each of
 * its tasks whose linked requirements/criteria changed or were removed between the task's
 * revision and `approved` (stored change set). Writes one `plan.marked_stale` entry per plan.
 */
export async function markStaleOnApproval(
  trx: Trx,
  actor: Actor | SystemActor,
  requestId: string | undefined,
  project: ProjectRow,
  spec: SpecRow,
  approved: number,
): Promise<void> {
  const plans = await trx
    .selectFrom('plans')
    .selectAll()
    .where('spec_id', '=', spec.id)
    .where('revision', '<', approved)
    .orderBy('number')
    .forUpdate()
    .execute();
  if (!plans.length) return;
  const content = contentCache(trx, spec);
  const target = await content(approved);
  const now = new Date();
  for (const plan of plans) {
    const tasks = await trx
      .selectFrom('tasks')
      .selectAll()
      .where('plan_id', '=', plan.id)
      .orderBy('number')
      .forUpdate()
      .execute();
    const affected: { key: string; wasStale: boolean; staleChanges: StaleChange[] }[] = [];
    for (const t of tasks) {
      if (t.revision >= approved) continue;
      const diff = diffSpec(spec.number, await content(t.revision), target);
      const changes = staleChangesOf(diff, new Set([...t.requirements, ...t.criteria]));
      if (!changes.length) continue;
      affected.push({ key: taskKey(t.number), wasStale: t.stale, staleChanges: changes });
      await trx
        .updateTable('tasks')
        .set({
          stale: true,
          stale_since: t.stale_since ?? now,
          stale_changes: JSON.stringify(changes),
          version: t.version + 1,
          updated_at: now,
        })
        .where('id', '=', t.id)
        .execute();
    }
    await trx
      .updateTable('plans')
      .set({
        stale: true,
        stale_since: plan.stale_since ?? now,
        version: plan.version + 1,
        updated_at: now,
      })
      .where('id', '=', plan.id)
      .execute();
    const snap = (stale: boolean, since: Date | null, version: number) => ({
      key: planKey(plan.number),
      spec: specKey(spec.number),
      revision: plan.revision,
      stale,
      staleSince: iso(since),
      version,
    });
    await appendAudit(trx, actor, {
      projectId: project.id,
      action: 'plan.marked_stale',
      objectType: 'plan',
      objectId: planObjectId(project, plan.number),
      before: {
        ...snap(plan.stale, plan.stale_since, plan.version),
        affectedTasks: affected.map((a) => ({ key: a.key, stale: a.wasStale })),
      },
      after: {
        ...snap(true, plan.stale_since ?? now, plan.version + 1),
        approvedRevision: approved,
        affectedTasks: affected.map((a) => ({
          key: a.key,
          stale: true,
          staleChanges: a.staleChanges,
        })),
      },
      requestId,
    });
  }
}

// ---------------------------------------------------------------------------------------------
// Coverage (REQ-1.12) and traceability

function coverageStatus(tasks: { status: TaskStatus; evidence_count: number }[]): CoverageStatus {
  if (!tasks.length) return 'uncovered';
  if (tasks.some((t) => t.status !== 'done')) return 'covered';
  return tasks.every((t) => t.evidence_count > 0) ? 'evidenced' : 'done';
}

const emptyCounts = (): CoverageCounts => ({
  total: 0,
  uncovered: 0,
  covered: 0,
  done: 0,
  evidenced: 0,
});

export async function getCoverage(
  ctx: ServiceContext,
  projectKey: string,
  specKeyStr: string,
  revision?: number,
): Promise<CoverageView> {
  const project = await projectFor(ctx, projectKey, 'project.read');
  const spec = await loadSpec(ctx.db, project, specKeyStr);
  const n = revision ?? (await latestApprovedNo(ctx.db, spec.id));
  if (n === null) {
    throw new DomainError('NOT_FOUND', `${specKey(spec.number)} has no approved revision`, {
      hint: 'Coverage is shown for approved revisions; approve a revision first.',
    });
  }
  const rev = await loadRevision(ctx.db, spec, n);
  if (rev.status !== 'approved' && rev.status !== 'superseded') {
    throw new DomainError(
      'VALIDATION_FAILED',
      `Revision ${n} of ${specKey(spec.number)} is ${rev.status}; coverage is shown for approved revisions.`,
      { hint: 'Ask for the latest approved revision (omit revision) or an earlier approved one.' },
    );
  }
  const content = await loadContent(ctx.db, rev);
  const tasks = await selectTaskSummaries(ctx.db)
    .where('p.spec_id', '=', spec.id)
    .orderBy('t.number')
    .execute();
  const summary = { requirements: emptyCounts(), criteria: emptyCounts() };
  const requirements = content.requirements.map((r) => {
    const key = reqKey(spec.number, r.number!);
    const criteria = r.criteria.map((c) => {
      const ckey = acKey(spec.number, r.number!, c.number!);
      const linking = tasks.filter((t) => t.criteria.includes(ckey));
      const status = coverageStatus(linking);
      summary.criteria.total++;
      summary.criteria[status]++;
      return { key: ckey, text: c.text, status, tasks: linking.map((t) => taskKey(t.number)) };
    });
    const linking = tasks.filter(
      (t) =>
        t.requirements.includes(key) || t.criteria.some((c) => c.startsWith(`AC-${key.slice(4)}.`)),
    );
    const status = coverageStatus(linking);
    summary.requirements.total++;
    summary.requirements[status]++;
    return {
      key,
      priority: r.priority,
      text: r.text,
      status,
      tasks: linking.map((t) => taskKey(t.number)),
      criteria,
    };
  });
  return { spec: specKey(spec.number), revision: n, summary, requirements };
}

/**
 * Tasks linking a requirement, or any of several (getRequirementTrace, getDecisionTrace),
 * with plan and evidence, ordered by number.
 */
export async function tasksLinking(
  db: Db,
  project: ProjectRow,
  requirementKeys: string | string[],
): Promise<TraceTask[]> {
  const keys = typeof requirementKeys === 'string' ? [requirementKeys] : requirementKeys;
  if (!keys.length) return [];
  const rows = await db
    .selectFrom('tasks as t')
    .innerJoin('plans as p', 'p.id', 't.plan_id')
    .select(['t.id', 't.number', 't.title', 't.status', 't.stale', 'p.number as plan_number'])
    .where('t.project_id', '=', project.id)
    .where(sql<boolean>`t.requirements && ${sql.val(keys)}::text[]`)
    .orderBy('t.number')
    .execute();
  const evidence = rows.length
    ? await db
        .selectFrom('task_evidence')
        .select(['task_id', 'type', 'url', 'label'])
        .where(
          'task_id',
          'in',
          rows.map((r) => r.id),
        )
        .orderBy('added_at')
        .orderBy('id')
        .execute()
    : [];
  return rows.map((r) => {
    const items = evidence
      .filter((e) => e.task_id === r.id)
      .map((e) => ({ type: e.type, url: e.url, label: e.label }));
    return {
      key: taskKey(r.number),
      title: r.title,
      status: r.status,
      stale: r.stale,
      plan: planKey(r.plan_number),
      evidence: items.length,
      evidenceItems: items,
    };
  });
}

/**
 * A task with the texts of its linked requirements and criteria (latest approved revision;
 * keys removed there come from the task's revision, flagged `removed`) and the decisions
 * linked to those requirements.
 */
export async function getTaskTrace(
  ctx: ServiceContext,
  projectKey: string,
  taskKeyStr: string,
): Promise<TaskTraceView> {
  const project = await projectFor(ctx, projectKey, 'project.read');
  const t = await loadTask(ctx.db, project, taskKeyStr);
  const task = await buildTaskView(ctx.db, t);
  const spec = await specById(ctx.db, t.spec_id);
  const latest = (await latestApprovedNo(ctx.db, spec.id)) ?? t.revision;
  const content = contentCache(ctx.db, spec);
  const index = (c: SpecContent) => {
    const reqs = new Map<
      string,
      { priority: Priority; text: string; criteria: { key: string; text: string }[] }
    >();
    const acs = new Map<string, string>();
    for (const r of c.requirements) {
      reqs.set(reqKey(spec.number, r.number!), {
        priority: r.priority,
        text: r.text,
        criteria: r.criteria.map((a) => ({
          key: acKey(spec.number, r.number!, a.number!),
          text: a.text,
        })),
      });
      for (const a of r.criteria) acs.set(acKey(spec.number, r.number!, a.number!), a.text);
    }
    return { reqs, acs };
  };
  const now = index(await content(latest));
  const then = index(await content(t.revision));
  const requirements = t.requirements.map((key) => {
    const cur = now.reqs.get(key);
    const old = then.reqs.get(key);
    const r = cur ?? old ?? { priority: 'must' as Priority, text: '', criteria: [] };
    return {
      key,
      priority: r.priority,
      text: r.text,
      criteria: r.criteria,
      revision: cur ? latest : t.revision,
      removed: !cur,
    };
  });
  const criteria = t.criteria.map((key) => {
    const cur = now.acs.get(key);
    return {
      key,
      text: cur ?? then.acs.get(key) ?? '',
      revision: cur !== undefined ? latest : t.revision,
      removed: cur === undefined,
    };
  });
  const decisions = t.requirements.length
    ? await ctx.db
        .selectFrom('decisions')
        .selectAll()
        .where('project_id', '=', project.id)
        .where(sql<boolean>`requirements && ${sql.val(t.requirements)}::text[]`)
        .orderBy('number')
        .execute()
    : [];
  return {
    task,
    revision: latest,
    requirements,
    criteria,
    decisions: decisions.map(toDecisionSummary),
  };
}

/** Whether a task exists in the project (questions on tasks, external references). */
export async function taskIdOf(db: Exec, project: ProjectRow, key: string): Promise<string> {
  const n = parseTaskKey(key);
  const row =
    n === null
      ? undefined
      : await db
          .selectFrom('tasks')
          .select('id')
          .where('project_id', '=', project.id)
          .where('number', '=', n)
          .executeTakeFirst();
  if (!row) throw new DomainError('NOT_FOUND', `Task ${key} not found`);
  return row.id;
}
