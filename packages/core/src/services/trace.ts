import { sql } from 'kysely';
import { projectFor, type ServiceContext } from '../context.ts';
import type { Priority, ProjectRow, SpecRow } from '../db/types.ts';
import { DomainError } from '../errors.ts';
import { acKey, parseSpecKey, reqKey, specKey } from '../model.ts';
import type { Db } from '../db/index.ts';
import { loadDecision, toDecisionSummary, type DecisionSummary } from './decisions.ts';
import { controlsMappedTo, type ControlTrace } from './compliance.ts';
import { tasksLinking, type TraceTask } from './plans.ts';
import { latestApprovedNo } from './specs.ts';

/**
 * Where a requirement stands (UX B2/B3): `current` = in the latest approved revision;
 * `removed` = in an earlier approved revision but not the latest; `draft_only` = only in
 * revisions that were never approved (draft, in review, rejected).
 */
export type RequirementState = 'current' | 'removed' | 'draft_only';

export type RequirementTrace = {
  key: string;
  spec: string;
  priority: Priority;
  text: string;
  /** Revision the text and criteria come from. */
  revision: number;
  /** Latest approved revision of the spec (null: none yet). */
  latestApprovedRevision: number | null;
  state: RequirementState;
  criteria: { key: string; text: string }[];
  decisions: DecisionSummary[];
  /** Tasks linking the requirement, with status, stale flag and evidence (phase 4). */
  tasks: TraceTask[];
  /** Subscribed controls mapped to the requirement (phase 7, AC-2.4.2). */
  controls: ControlTrace[];
};

/** A decision with what it affects (UX B2): specs, requirements with state, tasks. */
export type DecisionTrace = {
  decision: DecisionSummary;
  specs: { key: string; title: string; latestApprovedRevision: number | null }[];
  requirements: {
    key: string;
    spec: string;
    priority: Priority;
    text: string;
    revision: number;
    state: RequirementState;
  }[];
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

type ReqVersion = {
  id: string;
  priority: Priority;
  text: string;
  revision: number;
  status: string;
};

/**
 * All revisions of a spec that contain requirement `reqNo`: ever-approved revisions first
 * (approved, superseded), then by number descending.
 */
async function requirementVersions(db: Db, specId: string, reqNo: number): Promise<ReqVersion[]> {
  return db
    .selectFrom('requirements as q')
    .innerJoin('spec_revisions as r', 'r.id', 'q.revision_id')
    .select(['q.id', 'q.priority', 'q.text', 'r.number as revision', 'r.status'])
    .where('r.spec_id', '=', specId)
    .where('q.number', '=', reqNo)
    .orderBy(sql`r.status in ('approved', 'superseded')`, 'desc')
    .orderBy('r.number', 'desc')
    .execute();
}

function stateOf(versions: ReqVersion[], latestApproved: number | null): RequirementState {
  if (latestApproved !== null && versions.some((v) => v.revision === latestApproved))
    return 'current';
  return versions.some((v) => v.status === 'approved' || v.status === 'superseded')
    ? 'removed'
    : 'draft_only';
}

const REQ_KEY = /^REQ-([1-9]\d*)\.([1-9]\d*)$/;

/**
 * A requirement with its acceptance criteria and all decisions linked to it (AC-1.8.2), plus
 * the tasks linking it with their evidence (phase 4). Texts come from `revision` when given
 * (404 if the requirement is not in it), else from the latest approved revision that contains
 * it, else the latest revision that does. `state` and `latestApprovedRevision` say where the
 * requirement stands (UX B3).
 */
export async function getRequirementTrace(
  ctx: ServiceContext,
  projectKey: string,
  reqKeyStr: string,
  opts: { revision?: number } = {},
): Promise<RequirementTrace> {
  const project = await projectFor(ctx, projectKey, 'project.read');
  const m = REQ_KEY.exec(reqKeyStr);
  if (!m) throw new DomainError('NOT_FOUND', `Requirement ${reqKeyStr} not found`);
  const specNo = Number(m[1]);
  const reqNo = Number(m[2]);
  const spec = await loadSpecByNumber(ctx.db, project, specNo, `SPEC-${specNo}`);
  const versions = await requirementVersions(ctx.db, spec.id, reqNo);
  const req =
    opts.revision === undefined ? versions[0] : versions.find((v) => v.revision === opts.revision);
  if (!req)
    throw new DomainError(
      'NOT_FOUND',
      opts.revision === undefined
        ? `Requirement ${reqKeyStr} not found`
        : `Requirement ${reqKeyStr} not found in revision ${opts.revision}`,
    );
  const latestApproved = await latestApprovedNo(ctx.db, spec.id);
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
    latestApprovedRevision: latestApproved,
    state: stateOf(versions, latestApproved),
    criteria: criteria.map((c) => ({ key: acKey(specNo, reqNo, c.number), text: c.text })),
    decisions: decisions.map(toDecisionSummary),
    tasks: await tasksLinking(ctx.db, project, key),
    controls: await controlsMappedTo(ctx.db, project, key),
  };
}

/**
 * What a decision affects (UX B2): its linked specs plus the specs of its linked requirements
 * (with title and latest approved revision), each linked requirement with text from the
 * latest revision containing it and its state, and all tasks linking any of them.
 */
export async function getDecisionTrace(
  ctx: ServiceContext,
  projectKey: string,
  adrKey: string,
): Promise<DecisionTrace> {
  const project = await projectFor(ctx, projectKey, 'project.read');
  const d = await loadDecision(ctx.db, project, adrKey);
  const specNos = new Set<number>();
  for (const k of d.specs) {
    const n = parseSpecKey(k);
    if (n !== null) specNos.add(n);
  }
  for (const k of d.requirements) {
    const m = REQ_KEY.exec(k);
    if (m) specNos.add(Number(m[1]));
  }
  const specRows = specNos.size
    ? await ctx.db
        .selectFrom('specs')
        .selectAll()
        .where('project_id', '=', project.id)
        .where('number', 'in', [...specNos])
        .orderBy('number')
        .execute()
    : [];
  const latest = new Map<number, number | null>();
  for (const s of specRows) latest.set(s.number, await latestApprovedNo(ctx.db, s.id));
  const byNumber = new Map(specRows.map((s) => [s.number, s] as const));

  const requirements: DecisionTrace['requirements'] = [];
  const reqKeys = [...d.requirements].sort((a, b) => {
    const [, a1, a2] = REQ_KEY.exec(a) ?? [];
    const [, b1, b2] = REQ_KEY.exec(b) ?? [];
    return Number(a1) - Number(b1) || Number(a2) - Number(b2);
  });
  for (const k of reqKeys) {
    const m = REQ_KEY.exec(k);
    const spec = m ? byNumber.get(Number(m[1])) : undefined;
    if (!m || !spec) continue;
    const versions = await requirementVersions(ctx.db, spec.id, Number(m[2]));
    const v = versions[0];
    if (!v) continue;
    requirements.push({
      key: k,
      spec: specKey(spec.number),
      priority: v.priority,
      text: v.text,
      revision: v.revision,
      state: stateOf(versions, latest.get(spec.number) ?? null),
    });
  }
  return {
    decision: toDecisionSummary(d),
    specs: specRows.map((s) => ({
      key: specKey(s.number),
      title: s.title,
      latestApprovedRevision: latest.get(s.number) ?? null,
    })),
    requirements,
    tasks: await tasksLinking(ctx.db, project, d.requirements),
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
