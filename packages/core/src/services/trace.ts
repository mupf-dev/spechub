import { sql } from 'kysely';
import { projectFor, type ServiceContext } from '../context.ts';
import type { Priority, ProjectRow, SpecRow } from '../db/types.ts';
import { DomainError } from '../errors.ts';
import { acKey, parseSpecKey, reqKey, specKey } from '../model.ts';
import type { Db } from '../db/index.ts';
import { toDecisionSummary, type DecisionSummary } from './decisions.ts';
import { tasksLinking, type TraceTask } from './plans.ts';

export type RequirementTrace = {
  key: string;
  spec: string;
  priority: Priority;
  text: string;
  revision: number;
  criteria: { key: string; text: string }[];
  decisions: DecisionSummary[];
  /** Tasks linking the requirement, with status, stale flag and evidence (phase 4). */
  tasks: TraceTask[];
};

export type SpecTrace = {
  spec: string;
  decisions: DecisionSummary[];
  requirements: { key: string; decisions: string[] }[];
};

async function loadSpecByNumber(db: Db, project: ProjectRow, n: number | null, key: string) {
  const spec =
    n === null
      ? undefined
      : await db
          .selectFrom('specs')
          .selectAll()
          .where('project_id', '=', project.id)
          .where('number', '=', n)
          .executeTakeFirst();
  if (!spec) throw new DomainError('NOT_FOUND', `Spec ${key} not found`);
  return spec;
}

/** Decisions that link the spec itself or any of its requirements, ordered by number. */
async function decisionsOfSpec(db: Db, project: ProjectRow, spec: SpecRow) {
  return db
    .selectFrom('decisions')
    .selectAll()
    .where('project_id', '=', project.id)
    .where(
      sql<boolean>`(specs @> array[${specKey(spec.number)}]::text[] or exists (select 1 from unnest(requirements) as l(k) where l.k like ${`REQ-${spec.number}.%`}))`,
    )
    .orderBy('number')
    .execute();
}

/**
 * A requirement with its acceptance criteria (from the latest approved revision that
 * contains it, otherwise the latest revision that does) and all decisions linked to it
 * (AC-1.8.2), plus the tasks linking it with their evidence (phase 4).
 */
export async function getRequirementTrace(
  ctx: ServiceContext,
  projectKey: string,
  reqKeyStr: string,
): Promise<RequirementTrace> {
  const project = await projectFor(ctx, projectKey, 'project.read');
  const m = /^REQ-([1-9]\d*)\.([1-9]\d*)$/.exec(reqKeyStr);
  if (!m) throw new DomainError('NOT_FOUND', `Requirement ${reqKeyStr} not found`);
  const specNo = Number(m[1]);
  const reqNo = Number(m[2]);
  const spec = await loadSpecByNumber(ctx.db, project, specNo, `SPEC-${specNo}`);
  const req = await ctx.db
    .selectFrom('requirements as q')
    .innerJoin('spec_revisions as r', 'r.id', 'q.revision_id')
    .select(['q.id', 'q.priority', 'q.text', 'r.number as revision', 'r.status'])
    .where('r.spec_id', '=', spec.id)
    .where('q.number', '=', reqNo)
    .orderBy(sql`r.status = 'approved'`, 'desc')
    .orderBy('r.number', 'desc')
    .limit(1)
    .executeTakeFirst();
  if (!req) throw new DomainError('NOT_FOUND', `Requirement ${reqKeyStr} not found`);
  const criteria = await ctx.db
    .selectFrom('acceptance_criteria')
    .select(['number', 'text'])
    .where('requirement_id', '=', req.id)
    .orderBy('position')
    .execute();
  const key = reqKey(specNo, reqNo);
  const decisions = await ctx.db
    .selectFrom('decisions')
    .selectAll()
    .where('project_id', '=', project.id)
    .where(sql<boolean>`requirements @> array[${key}]::text[]`)
    .orderBy('number')
    .execute();
  return {
    key,
    spec: specKey(specNo),
    priority: req.priority,
    text: req.text,
    revision: req.revision,
    criteria: criteria.map((c) => ({ key: acKey(specNo, reqNo, c.number), text: c.text })),
    decisions: decisions.map(toDecisionSummary),
    tasks: await tasksLinking(ctx.db, project, key),
  };
}

/**
 * Decisions of a spec (linked to the spec or one of its requirements) and, per requirement
 * of the latest approved revision (otherwise the latest revision), the linked decision keys.
 * Requirement keys that decisions link but the shown revision no longer contains follow.
 */
export async function getSpecTrace(
  ctx: ServiceContext,
  projectKey: string,
  specKeyStr: string,
): Promise<SpecTrace> {
  const project = await projectFor(ctx, projectKey, 'project.read');
  const spec = await loadSpecByNumber(ctx.db, project, parseSpecKey(specKeyStr), specKeyStr);
  const rev = await ctx.db
    .selectFrom('spec_revisions')
    .select('id')
    .where('spec_id', '=', spec.id)
    .orderBy(sql`status = 'approved'`, 'desc')
    .orderBy('number', 'desc')
    .limit(1)
    .executeTakeFirst();
  const reqs = rev
    ? await ctx.db
        .selectFrom('requirements')
        .select('number')
        .where('revision_id', '=', rev.id)
        .orderBy('position')
        .execute()
    : [];
  const decisions = await decisionsOfSpec(ctx.db, project, spec);
  const keys = reqs.map((r) => reqKey(spec.number, r.number));
  const prefix = `REQ-${spec.number}.`;
  const extra = [
    ...new Set(decisions.flatMap((d) => d.requirements).filter((k) => k.startsWith(prefix))),
  ]
    .filter((k) => !keys.includes(k))
    .sort((a, b) => Number(a.slice(prefix.length)) - Number(b.slice(prefix.length)));
  return {
    spec: specKey(spec.number),
    decisions: decisions.map(toDecisionSummary),
    requirements: [...keys, ...extra].map((key) => ({
      key,
      decisions: decisions
        .filter((d) => d.requirements.includes(key))
        .map((d) => `ADR-${d.number}`),
    })),
  };
}
