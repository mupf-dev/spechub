import { sql, type Transaction } from 'kysely';
import type { z } from 'zod';
import { appendAudit } from '../audit.ts';
import {
  checkVersion,
  humanOnlyFor,
  inTransaction,
  membershipOf,
  projectFor,
  type ServiceContext,
} from '../context.ts';
import type { Db } from '../db/index.ts';
import type {
  ActorKind,
  Database,
  Priority,
  ProjectRow,
  RevisionRow,
  RevisionStatus,
  SpecRow,
} from '../db/types.ts';
import { diffSpec, type SpecDiff } from '../diff.ts';
import { DomainError, validation } from '../errors.ts';
import { normalizeBlock, parseSpec, renderSpec } from '../markdown/index.ts';
import { acKey, parseSpecKey, reqKey, specKey, type SpecContent } from '../model.ts';
import { assertCan, can, type Permission } from '../permissions.ts';
import {
  approvalOverrideSchema,
  createSpecSchema,
  reviewersSchema,
  specContentSchema,
  specEditsSchema,
  updateSpecMetaSchema,
} from '../schemas.ts';
import { iso, isUniqueViolation, parseInput } from './input.ts';
import { applySpecEdits } from './spec-edits.ts';
import { markStaleOnApproval } from './plans.ts';
import { markApplicabilityStaleOnApproval } from './compliance.ts';
import {
  approvalBlockedError,
  approvalBlockers,
  buildReviewView,
  closeOpenReview,
  countApprovals,
  effectiveAuthorMayApprove,
  effectiveRequiredApprovals,
  hasBlockers,
  listApprovals,
  defaultReviewersFor,
  setReviewers,
  type ApprovalView,
} from './review-store.ts';

export type SpecContentInput = z.input<typeof specContentSchema>;
export type RevisionSelector = number | 'approved' | 'latest';

export type CriterionView = { key: string; number: number; text: string };
export type RequirementView = {
  key: string;
  number: number;
  priority: Priority;
  text: string;
  criteria: CriterionView[];
};
export type SpecContentView = {
  context: string;
  goals: string;
  nonGoals: string;
  constraints: string;
  openQuestions: string;
  requirements: RequirementView[];
};
export type RevisionView = {
  number: number;
  status: RevisionStatus;
  basedOn: number | null;
  baseOutdated: boolean;
  approved: boolean;
  author: string;
  authorKind: ActorKind;
  createdAt: string;
  submittedAt: string | null;
  approvedAt: string | null;
  approvedBy: string[];
  version: number;
};
/** Revision of a spec view: with recorded approvals and solo-mode overrides (REQ-1.28). */
export type RevisionDetailView = RevisionView & {
  approvals: ApprovalView[];
  approvedWithOverride: boolean;
};
export type SpecView = {
  key: string;
  number: number;
  title: string;
  owner: string;
  tags: string[];
  archived: boolean;
  version: number;
  revision: RevisionDetailView;
  content: SpecContentView;
  latestApprovedRevision: number | null;
};
export type SpecSummary = {
  key: string;
  number: number;
  title: string;
  owner: string;
  tags: string[];
  archived: boolean;
  latestApprovedRevision: number | null;
  latestRevision: number;
  latestStatus: RevisionStatus;
  openDrafts: number;
};
export type RevisionSummary = {
  number: number;
  status: RevisionStatus;
  basedOn: number | null;
  author: string;
  createdAt: string;
  approvedAt: string | null;
  version: number;
};

type Trx = Transaction<Database>;
type Exec = Db | Trx;

// ---------------------------------------------------------------------------------------------
// Loading and views

export async function loadSpec(
  db: Exec,
  project: ProjectRow,
  key: string,
  lock = false,
): Promise<SpecRow> {
  const n = parseSpecKey(key);
  if (n === null) throw new DomainError('NOT_FOUND', `Spec ${key} not found`);
  const row = await db
    .selectFrom('specs')
    .selectAll()
    .where('project_id', '=', project.id)
    .where('number', '=', n)
    .$if(lock, (q) => q.forUpdate())
    .executeTakeFirst();
  if (!row) throw new DomainError('NOT_FOUND', `Spec ${key} not found`);
  return row;
}

export async function loadRevision(
  db: Exec,
  spec: SpecRow,
  n: number,
  lock = false,
): Promise<RevisionRow> {
  const row = await db
    .selectFrom('spec_revisions')
    .selectAll()
    .where('spec_id', '=', spec.id)
    .where('number', '=', n)
    .$if(lock, (q) => q.forUpdate())
    .executeTakeFirst();
  if (!row)
    throw new DomainError('NOT_FOUND', `Revision ${n} of ${specKey(spec.number)} not found`);
  return row;
}

export async function latestApprovedNo(db: Exec, specId: string): Promise<number | null> {
  const row = await db
    .selectFrom('spec_revisions')
    .select('number')
    .where('spec_id', '=', specId)
    .where('status', '=', 'approved')
    .executeTakeFirst();
  return row?.number ?? null;
}

async function selectRevision(
  db: Exec,
  spec: SpecRow,
  sel: RevisionSelector,
): Promise<RevisionRow> {
  if (typeof sel === 'number') {
    if (!Number.isInteger(sel) || sel < 1)
      throw validation('revision must be a positive integer, "approved" or "latest".');
    return loadRevision(db, spec, sel);
  }
  if (sel !== 'approved' && sel !== 'latest')
    throw validation('revision must be a positive integer, "approved" or "latest".');
  const q = db.selectFrom('spec_revisions').selectAll().where('spec_id', '=', spec.id);
  const approved =
    sel === 'approved' ? await q.where('status', '=', 'approved').executeTakeFirst() : undefined;
  if (approved) return approved;
  const latest = await q.orderBy('number', 'desc').limit(1).executeTakeFirst();
  if (!latest) throw new DomainError('NOT_FOUND', `${specKey(spec.number)} has no revisions`);
  return latest;
}

/** Content of one revision with stable numbers, in stored order. */
export async function loadContent(db: Exec, rev: RevisionRow): Promise<SpecContent> {
  const reqs = await db
    .selectFrom('requirements')
    .select(['id', 'number', 'priority', 'text'])
    .where('revision_id', '=', rev.id)
    .orderBy('position')
    .execute();
  const acs = reqs.length
    ? await db
        .selectFrom('acceptance_criteria')
        .select(['requirement_id', 'number', 'text'])
        .where(
          'requirement_id',
          'in',
          reqs.map((r) => r.id),
        )
        .orderBy('position')
        .execute()
    : [];
  return {
    context: rev.context,
    goals: rev.goals,
    nonGoals: rev.non_goals,
    constraints: rev.constraints,
    openQuestions: rev.open_questions,
    requirements: reqs.map((r) => ({
      number: r.number,
      priority: r.priority,
      text: r.text,
      criteria: acs
        .filter((a) => a.requirement_id === r.id)
        .map((a) => ({ number: a.number, text: a.text })),
    })),
  };
}

function revisionView(rev: RevisionRow, latestApproved: number | null): RevisionView {
  const open = rev.status === 'draft' || rev.status === 'in_review';
  return {
    number: rev.number,
    status: rev.status,
    basedOn: rev.based_on,
    baseOutdated: open && rev.based_on !== latestApproved,
    approved: rev.status === 'approved',
    author: rev.author_label,
    authorKind: rev.author_kind,
    createdAt: rev.created_at.toISOString(),
    submittedAt: iso(rev.submitted_at),
    approvedAt: iso(rev.approved_at),
    approvedBy: rev.approved_by,
    version: rev.version,
  };
}

function contentView(specNo: number, c: SpecContent): SpecContentView {
  return {
    context: c.context,
    goals: c.goals,
    nonGoals: c.nonGoals,
    constraints: c.constraints,
    openQuestions: c.openQuestions,
    requirements: c.requirements.map((r) => ({
      key: reqKey(specNo, r.number!),
      number: r.number!,
      priority: r.priority,
      text: r.text,
      criteria: r.criteria.map((a) => ({
        key: acKey(specNo, r.number!, a.number!),
        number: a.number!,
        text: a.text,
      })),
    })),
  };
}

export async function buildView(db: Exec, spec: SpecRow, rev: RevisionRow): Promise<SpecView> {
  const latestApproved = await latestApprovedNo(db, spec.id);
  const content = await loadContent(db, rev);
  const approvals = await listApprovals(db, rev.id);
  return {
    key: specKey(spec.number),
    number: spec.number,
    title: spec.title,
    owner: spec.owner_label,
    tags: spec.tags,
    archived: spec.archived_at !== null,
    version: spec.version,
    revision: {
      ...revisionView(rev, latestApproved),
      approvals,
      approvedWithOverride: approvals.some((a) => a.override),
    },
    content: contentView(spec.number, content),
    latestApprovedRevision: latestApproved,
  };
}

function metaSnapshot(s: SpecRow) {
  return {
    key: specKey(s.number),
    title: s.title,
    owner: s.owner_label,
    tags: s.tags,
    archived: s.archived_at !== null,
    version: s.version,
  };
}

// ---------------------------------------------------------------------------------------------
// Guards

export function assertNotArchived(spec: SpecRow): void {
  if (spec.archived_at) {
    throw new DomainError(
      'INVALID_TRANSITION',
      `${specKey(spec.number)} is archived and cannot be changed.`,
    );
  }
}

function isOwnRevision(ctx: ServiceContext, rev: RevisionRow): boolean {
  const a = ctx.actor;
  return a.kind === 'agent'
    ? rev.author_kind === 'agent' && rev.author_agent_id === a.agentId
    : rev.author_user_id === a.userId;
}

/** Agents may only touch their own proposals (ADR-7, ADR-8). */
function assertAgentOwnsRevision(ctx: ServiceContext, rev: RevisionRow, spec: SpecRow): void {
  if (ctx.actor.kind === 'agent' && !isOwnRevision(ctx, rev)) {
    throw new DomainError(
      'FORBIDDEN',
      `Revision ${rev.number} of ${specKey(spec.number)} was not created by this agent.`,
      {
        hint: 'Agents may only change their own drafts. Create a new draft (propose a change) instead.',
      },
    );
  }
}

function assertDraft(rev: RevisionRow, spec: SpecRow): void {
  if (rev.status === 'draft') return;
  const key = `${specKey(spec.number)} revision ${rev.number}`;
  if (rev.status === 'in_review') {
    throw new DomainError('REVISION_IMMUTABLE', `${key} is in review and cannot be edited.`, {
      hint: 'Withdraw the revision from review to edit it again, or create a new draft.',
    });
  }
  throw new DomainError('REVISION_IMMUTABLE', `${key} is ${rev.status} and can never be changed.`, {
    hint: 'Create a new draft revision based on the latest approved revision and change that instead.',
  });
}

function assertStatus(
  rev: RevisionRow,
  spec: SpecRow,
  expected: RevisionStatus,
  action: string,
  hint?: string,
): void {
  if (rev.status !== expected) {
    throw new DomainError(
      'INVALID_TRANSITION',
      `Cannot ${action} ${specKey(spec.number)} revision ${rev.number}: status is ${rev.status}, expected ${expected}.`,
      hint ? { hint } : {},
    );
  }
}

// ---------------------------------------------------------------------------------------------
// Content writing with stable, never reused numbers

type AllowedNumbers = Map<number, Set<number>>;

function allowedFrom(...contents: SpecContent[]): AllowedNumbers {
  const out: AllowedNumbers = new Map();
  for (const c of contents) {
    for (const r of c.requirements) {
      const set = out.get(r.number!) ?? new Set<number>();
      for (const a of r.criteria) set.add(a.number!);
      out.set(r.number!, set);
    }
  }
  return out;
}

export type ParsedContent = z.output<typeof specContentSchema>;

function normalizeContent(c: ParsedContent): ParsedContent {
  return {
    context: normalizeBlock(c.context),
    goals: normalizeBlock(c.goals),
    nonGoals: normalizeBlock(c.nonGoals),
    constraints: normalizeBlock(c.constraints),
    openQuestions: normalizeBlock(c.openQuestions),
    requirements: c.requirements.map((r) => ({
      ...r,
      text: normalizeBlock(r.text),
      criteria: r.criteria.map((a) => ({ ...a, text: normalizeBlock(a.text) })),
    })),
  };
}

/**
 * Validates referenced numbers against the draft and its base, allocates numbers for new
 * requirements and criteria from the per-spec counters and replaces the revision content.
 * The spec row must be locked by the caller.
 */
async function writeContent(
  trx: Trx,
  spec: SpecRow,
  rev: RevisionRow,
  input: ParsedContent,
  allowed: AllowedNumbers,
): Promise<void> {
  const s = spec.number;
  const seen = new Set<number>();
  for (const r of input.requirements) {
    if (r.number !== undefined) {
      if (seen.has(r.number)) throw validation(`REQ-${s}.${r.number} appears more than once.`);
      seen.add(r.number);
      if (!allowed.has(r.number)) {
        throw validation(
          `REQ-${s}.${r.number} does not exist in this draft or its base revision.`,
          {
            hint: 'Omit the number to add a new requirement; numbers are assigned by the server.',
          },
        );
      }
    }
    const seenAc = new Set<number>();
    for (const a of r.criteria) {
      if (a.number === undefined) continue;
      if (seenAc.has(a.number))
        throw validation(`AC-${s}.${r.number ?? '?'}.${a.number} appears more than once.`);
      seenAc.add(a.number);
      if (r.number === undefined || !allowed.get(r.number)!.has(a.number)) {
        throw validation(
          `AC-${s}.${r.number ?? '?'}.${a.number} does not exist in this draft or its base revision.`,
          {
            hint: 'Omit the number to add a new acceptance criterion; numbers are assigned by the server.',
          },
        );
      }
    }
  }

  await trx
    .updateTable('spec_revisions')
    .set({
      context: input.context,
      goals: input.goals,
      non_goals: input.nonGoals,
      constraints: input.constraints,
      open_questions: input.openQuestions,
    })
    .where('id', '=', rev.id)
    .execute();
  await trx.deleteFrom('requirements').where('revision_id', '=', rev.id).execute();

  let counter = spec.requirement_counter;
  for (const [i, r] of input.requirements.entries()) {
    let number = r.number;
    if (number === undefined) {
      number = ++counter;
      await trx
        .insertInto('requirement_counters')
        .values({ spec_id: spec.id, requirement_number: number, criterion_counter: 0 })
        .execute();
    }
    const req = await trx
      .insertInto('requirements')
      .values({ revision_id: rev.id, number, priority: r.priority, text: r.text, position: i })
      .returning('id')
      .executeTakeFirstOrThrow();
    for (const [j, a] of r.criteria.entries()) {
      let acNo = a.number;
      if (acNo === undefined) {
        const c = await trx
          .insertInto('requirement_counters')
          .values({ spec_id: spec.id, requirement_number: number, criterion_counter: 1 })
          .onConflict((oc) =>
            oc
              .columns(['spec_id', 'requirement_number'])
              .doUpdateSet({ criterion_counter: sql`requirement_counters.criterion_counter + 1` }),
          )
          .returning('criterion_counter')
          .executeTakeFirstOrThrow();
        acNo = c.criterion_counter;
      }
      await trx
        .insertInto('acceptance_criteria')
        .values({ requirement_id: req.id, number: acNo, text: a.text, position: j })
        .execute();
    }
  }
  if (counter !== spec.requirement_counter) {
    await trx
      .updateTable('specs')
      .set({ requirement_counter: counter })
      .where('id', '=', spec.id)
      .execute();
    spec.requirement_counter = counter;
  }
}

export function authorOf(ctx: ServiceContext) {
  const a = ctx.actor;
  return {
    author_kind: a.kind as ActorKind,
    author_user_id: a.kind === 'human' ? a.userId : null,
    author_agent_id: a.kind === 'agent' ? a.agentId : null,
    author_label: a.displayName,
  };
}

// ---------------------------------------------------------------------------------------------
// Specs

/** Creates a spec with revision 1 as draft (based_on null). */
export async function createSpec(
  ctx: ServiceContext,
  projectKey: string,
  input: z.input<typeof createSpecSchema>,
): Promise<SpecView> {
  const data = parseInput(createSpecSchema, input);
  return ctx.db.transaction().execute(async (trx) => {
    const project = await projectFor({ ...ctx, db: trx }, projectKey, 'spec.create');
    const counter = await trx
      .insertInto('project_counters')
      .values({ project_id: project.id, kind: 'spec', value: 1 })
      .onConflict((oc) =>
        oc.columns(['project_id', 'kind']).doUpdateSet({ value: sql`project_counters.value + 1` }),
      )
      .returning('value')
      .executeTakeFirstOrThrow();
    const spec = await trx
      .insertInto('specs')
      .values({
        project_id: project.id,
        number: counter.value,
        title: data.title,
        owner_label: data.owner ?? ctx.actor.displayName,
        owner_user_id:
          data.owner === undefined && ctx.actor.kind === 'human' ? ctx.actor.userId : null,
        tags: data.tags,
        revision_counter: 1,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    const rev = await trx
      .insertInto('spec_revisions')
      .values({ spec_id: spec.id, number: 1, status: 'draft', based_on: null, ...authorOf(ctx) })
      .returningAll()
      .executeTakeFirstOrThrow();
    await writeContent(trx, spec, rev, normalizeContent(data.content), new Map());
    const view = await buildView(trx, spec, await loadRevision(trx, spec, 1));
    await appendAudit(trx, ctx.actor, {
      projectId: project.id,
      action: 'spec.created',
      objectType: 'spec',
      objectId: `${project.key}/${view.key}`,
      after: view,
      requestId: ctx.requestId,
    });
    return view;
  });
}

export async function listSpecs(
  ctx: ServiceContext,
  projectKey: string,
  opts: { includeArchived?: boolean } = {},
): Promise<SpecSummary[]> {
  const project = await projectFor(ctx, projectKey, 'project.read');
  const specs = await ctx.db
    .selectFrom('specs')
    .selectAll()
    .where('project_id', '=', project.id)
    .$if(!opts.includeArchived, (q) => q.where('archived_at', 'is', null))
    .orderBy('number')
    .execute();
  if (!specs.length) return [];
  const revs = await ctx.db
    .selectFrom('spec_revisions')
    .select(['spec_id', 'number', 'status'])
    .where(
      'spec_id',
      'in',
      specs.map((s) => s.id),
    )
    .orderBy('number')
    .execute();
  return specs.map((s) => {
    const mine = revs.filter((r) => r.spec_id === s.id);
    const latest = mine[mine.length - 1]!;
    return {
      key: specKey(s.number),
      number: s.number,
      title: s.title,
      owner: s.owner_label,
      tags: s.tags,
      archived: s.archived_at !== null,
      latestApprovedRevision: mine.find((r) => r.status === 'approved')?.number ?? null,
      latestRevision: latest.number,
      latestStatus: latest.status,
      openDrafts: mine.filter((r) => r.status === 'draft').length,
    };
  });
}

/** Default: the latest approved revision; without one the latest revision (approved=false). */
export async function getSpec(
  ctx: ServiceContext,
  projectKey: string,
  specKeyStr: string,
  opts: { revision?: RevisionSelector } = {},
): Promise<SpecView> {
  const project = await projectFor(ctx, projectKey, 'project.read');
  const spec = await loadSpec(ctx.db, project, specKeyStr);
  const rev = await selectRevision(ctx.db, spec, opts.revision ?? 'approved');
  return buildView(ctx.db, spec, rev);
}

export async function listRevisions(
  ctx: ServiceContext,
  projectKey: string,
  specKeyStr: string,
): Promise<RevisionSummary[]> {
  const project = await projectFor(ctx, projectKey, 'project.read');
  const spec = await loadSpec(ctx.db, project, specKeyStr);
  const rows = await ctx.db
    .selectFrom('spec_revisions')
    .selectAll()
    .where('spec_id', '=', spec.id)
    .orderBy('number')
    .execute();
  return rows.map((r) => ({
    number: r.number,
    status: r.status,
    basedOn: r.based_on,
    author: r.author_label,
    createdAt: r.created_at.toISOString(),
    approvedAt: iso(r.approved_at),
    version: r.version,
  }));
}

export async function updateSpecMeta(
  ctx: ServiceContext,
  projectKey: string,
  specKeyStr: string,
  input: z.input<typeof updateSpecMetaSchema>,
  expectedVersion: number | undefined,
): Promise<SpecView> {
  if (ctx.actor.kind !== 'human') {
    throw new DomainError('FORBIDDEN', 'Agents cannot change spec metadata.', {
      hint: 'Propose a change as a new draft instead.',
    });
  }
  const data = parseInput(updateSpecMetaSchema, input);
  return ctx.db.transaction().execute(async (trx) => {
    const project = await projectFor({ ...ctx, db: trx }, projectKey, 'spec.edit_draft');
    const before = await loadSpec(trx, project, specKeyStr, true);
    assertNotArchived(before);
    checkVersion(before.version, expectedVersion, specKey(before.number));
    const after = await trx
      .updateTable('specs')
      .set({
        ...(data.title !== undefined && { title: data.title }),
        ...(data.owner !== undefined && { owner_label: data.owner, owner_user_id: null }),
        ...(data.tags !== undefined && { tags: data.tags }),
        version: before.version + 1,
      })
      .where('id', '=', before.id)
      .returningAll()
      .executeTakeFirstOrThrow();
    await appendAudit(trx, ctx.actor, {
      projectId: project.id,
      action: 'spec.meta_updated',
      objectType: 'spec',
      objectId: `${project.key}/${specKey(after.number)}`,
      before: metaSnapshot(before),
      after: metaSnapshot(after),
      requestId: ctx.requestId,
    });
    return buildView(trx, after, await selectRevision(trx, after, 'approved'));
  });
}

export async function archiveSpec(
  ctx: ServiceContext,
  projectKey: string,
  specKeyStr: string,
  expectedVersion: number | undefined,
): Promise<SpecView> {
  return ctx.db.transaction().execute(async (trx) => {
    const project = await projectFor({ ...ctx, db: trx }, projectKey, 'spec.archive');
    const before = await loadSpec(trx, project, specKeyStr, true);
    assertNotArchived(before);
    checkVersion(before.version, expectedVersion, specKey(before.number));
    const after = await trx
      .updateTable('specs')
      .set({ archived_at: new Date(), version: before.version + 1 })
      .where('id', '=', before.id)
      .returningAll()
      .executeTakeFirstOrThrow();
    await appendAudit(trx, ctx.actor, {
      projectId: project.id,
      action: 'spec.archived',
      objectType: 'spec',
      objectId: `${project.key}/${specKey(after.number)}`,
      before: metaSnapshot(before),
      after: metaSnapshot(after),
      requestId: ctx.requestId,
    });
    return buildView(trx, after, await selectRevision(trx, after, 'approved'));
  });
}

// ---------------------------------------------------------------------------------------------
// Revisions

/**
 * Creates a draft based on the latest approved revision; copies its content unless given.
 * `edits` (alternative to `content`) are applied in order to the base content.
 */
export async function createDraft(
  ctx: ServiceContext,
  projectKey: string,
  specKeyStr: string,
  opts: { content?: SpecContentInput; edits?: z.input<typeof specEditsSchema> } = {},
): Promise<SpecView> {
  if (opts.content !== undefined && opts.edits !== undefined) {
    throw new DomainError('VALIDATION_FAILED', 'Give either content or edits, not both.', {
      hint: 'Send the full content to replace everything, or edits for targeted changes.',
    });
  }
  const given =
    opts.content === undefined
      ? undefined
      : normalizeContent(parseInput(specContentSchema, opts.content));
  const edits = opts.edits === undefined ? undefined : parseInput(specEditsSchema, opts.edits);
  return ctx.db.transaction().execute(async (trx) => {
    const project = await projectFor({ ...ctx, db: trx }, projectKey, 'spec.edit_draft');
    const spec = await loadSpec(trx, project, specKeyStr, true);
    const content = given
      ? () => given
      : edits
        ? (base: ParsedContent) =>
            normalizeContent(
              parseInput(specContentSchema, applySpecEdits(base, spec.number, edits)),
            )
        : undefined;
    const view = await insertDraft(ctx, trx, spec, content);
    await appendAudit(trx, ctx.actor, {
      projectId: project.id,
      action: 'spec.draft_created',
      objectType: 'spec_revision',
      objectId: `${project.key}/${view.key}/${view.revision.number}`,
      after: view,
      requestId: ctx.requestId,
    });
    return view;
  });
}

/**
 * Inserts a new draft based on the latest approved revision (without audit entry; the
 * caller writes it). `content` maps the base content (or empty content) to the draft
 * content; the default copies it. The spec row must be locked by the caller.
 */
export async function insertDraft(
  ctx: ServiceContext,
  trx: Trx,
  spec: SpecRow,
  content?: (base: ParsedContent) => ParsedContent,
): Promise<SpecView> {
  assertNotArchived(spec);
  const baseNo = await latestApprovedNo(trx, spec.id);
  const baseContent =
    baseNo === null ? undefined : await loadContent(trx, await loadRevision(trx, spec, baseNo));
  const number = spec.revision_counter + 1;
  await trx
    .updateTable('specs')
    .set({ revision_counter: number })
    .where('id', '=', spec.id)
    .execute();
  const rev = await trx
    .insertInto('spec_revisions')
    .values({ spec_id: spec.id, number, status: 'draft', based_on: baseNo, ...authorOf(ctx) })
    .returningAll()
    .executeTakeFirstOrThrow();
  const base: ParsedContent = (baseContent as ParsedContent | undefined) ?? {
    context: '',
    goals: '',
    nonGoals: '',
    constraints: '',
    openQuestions: '',
    requirements: [],
  };
  await writeContent(
    trx,
    spec,
    rev,
    content ? content(base) : base,
    baseContent ? allowedFrom(baseContent) : new Map(),
  );
  return buildView(trx, spec, await loadRevision(trx, spec, number));
}

export type RevisionWrite = { trx: Trx; project: ProjectRow; spec: SpecRow; rev: RevisionRow };

/** Opens a transaction, checks the permission and locks spec and revision. */
export async function withRevision<T>(
  ctx: ServiceContext,
  projectKey: string,
  specKeyStr: string,
  revision: number,
  perm: Permission,
  fn: (w: RevisionWrite) => Promise<T>,
): Promise<T> {
  return inTransaction(ctx.db, async (trx) => {
    const project = await projectFor({ ...ctx, db: trx }, projectKey, perm);
    const spec = await loadSpec(trx, project, specKeyStr, true);
    const rev = await loadRevision(trx, spec, revision, true);
    assertNotArchived(spec);
    return fn({ trx, project, spec, rev });
  });
}

async function auditRevision(
  ctx: ServiceContext,
  w: RevisionWrite,
  action: string,
  before: unknown,
  after: unknown,
): Promise<void> {
  await appendAudit(w.trx, ctx.actor, {
    projectId: w.project.id,
    action,
    objectType: 'spec_revision',
    objectId: `${w.project.key}/${specKey(w.spec.number)}/${w.rev.number}`,
    before,
    after,
    requestId: ctx.requestId,
  });
}

export async function updateDraft(
  ctx: ServiceContext,
  projectKey: string,
  specKeyStr: string,
  revision: number,
  content: SpecContentInput,
  expectedVersion: number | undefined,
): Promise<SpecView> {
  const data = normalizeContent(parseInput(specContentSchema, content));
  return withRevision(ctx, projectKey, specKeyStr, revision, 'spec.edit_draft', async (w) => {
    assertDraft(w.rev, w.spec);
    assertAgentOwnsRevision(ctx, w.rev, w.spec);
    checkVersion(
      w.rev.version,
      expectedVersion,
      `${specKey(w.spec.number)} revision ${w.rev.number}`,
    );
    const before = await buildView(w.trx, w.spec, w.rev);
    const current = await loadContent(w.trx, w.rev);
    const base =
      w.rev.based_on === null
        ? undefined
        : await loadContent(w.trx, await loadRevision(w.trx, w.spec, w.rev.based_on));
    await writeContent(w.trx, w.spec, w.rev, data, allowedFrom(current, ...(base ? [base] : [])));
    await w.trx
      .updateTable('spec_revisions')
      .set({ version: w.rev.version + 1 })
      .where('id', '=', w.rev.id)
      .execute();
    const after = await buildView(w.trx, w.spec, await loadRevision(w.trx, w.spec, w.rev.number));
    await auditRevision(ctx, w, 'spec.draft_updated', before, after);
    return after;
  });
}

export async function submitRevision(
  ctx: ServiceContext,
  projectKey: string,
  specKeyStr: string,
  revision: number,
  expectedVersion: number | undefined,
  opts: { reviewers?: string[] } = {},
): Promise<SpecView> {
  const reviewers =
    opts.reviewers === undefined || opts.reviewers.length === 0
      ? undefined
      : parseInput(reviewersSchema, opts.reviewers);
  return withRevision(ctx, projectKey, specKeyStr, revision, 'spec.submit', async (w) => {
    assertStatus(w.rev, w.spec, 'draft', 'submit');
    checkVersion(
      w.rev.version,
      expectedVersion,
      `${specKey(w.spec.number)} revision ${w.rev.number}`,
    );
    const latest = await latestApprovedNo(w.trx, w.spec.id);
    const updated = await w.trx
      .updateTable('spec_revisions')
      .set({
        status: 'in_review',
        submitted_at: new Date(),
        approved_by: [],
        version: w.rev.version + 1,
      })
      .where('id', '=', w.rev.id)
      .returningAll()
      .executeTakeFirstOrThrow();
    await w.trx.deleteFrom('revision_approvals').where('revision_id', '=', w.rev.id).execute();
    let review = null;
    if (reviewers) {
      await assertCanRequestReview(ctx, w);
      await setReviewers(ctx, w.trx, w.project, updated, reviewers);
      review = await buildReviewView(w.trx, w.project, updated);
    } else if (await mayRequestReview(ctx, w)) {
      // Without named reviewers the project's default reviewers are requested (REQ-1.32).
      const defaults = await defaultReviewersFor(w.trx, w.project, updated);
      if (defaults.length > 0) {
        await setReviewers(ctx, w.trx, w.project, updated, defaults);
        review = { ...(await buildReviewView(w.trx, w.project, updated))!, defaultReviewers: true };
      }
    }
    await auditRevision(ctx, w, 'spec.revision_submitted', revisionView(w.rev, latest), {
      ...revisionView(updated, latest),
      ...(review && { review }),
    });
    return buildView(w.trx, w.spec, updated);
  });
}

/** In review -> draft; recorded approvals are invalidated. */
export async function withdrawRevision(
  ctx: ServiceContext,
  projectKey: string,
  specKeyStr: string,
  revision: number,
  expectedVersion: number | undefined,
): Promise<SpecView> {
  return withRevision(ctx, projectKey, specKeyStr, revision, 'spec.submit', async (w) => {
    assertStatus(w.rev, w.spec, 'in_review', 'withdraw');
    assertAgentOwnsRevision(ctx, w.rev, w.spec);
    checkVersion(
      w.rev.version,
      expectedVersion,
      `${specKey(w.spec.number)} revision ${w.rev.number}`,
    );
    const latest = await latestApprovedNo(w.trx, w.spec.id);
    const updated = await w.trx
      .updateTable('spec_revisions')
      .set({ status: 'draft', submitted_at: null, approved_by: [], version: w.rev.version + 1 })
      .where('id', '=', w.rev.id)
      .returningAll()
      .executeTakeFirstOrThrow();
    // Approvals are invalidated and the review request is closed (ADR-7).
    await w.trx.deleteFrom('revision_approvals').where('revision_id', '=', w.rev.id).execute();
    await closeOpenReview(w.trx, w.rev.id, 'withdrawn');
    await auditRevision(
      ctx,
      w,
      'spec.revision_withdrawn',
      revisionView(w.rev, latest),
      revisionView(updated, latest),
    );
    return buildView(w.trx, w.spec, updated);
  });
}

/** Submitting with reviewers needs the review permission as well (ADR-8). */
async function assertCanRequestReview(ctx: ServiceContext, w: RevisionWrite): Promise<void> {
  const m = await membershipOf(w.trx, ctx.actor, w.project.id);
  assertCan(
    ctx.actor,
    'review.request',
    m,
    ctx.actor.kind === 'human' && ctx.actor.isWorkspaceAdmin,
  );
}

async function mayRequestReview(ctx: ServiceContext, w: RevisionWrite): Promise<boolean> {
  const m = await membershipOf(w.trx, ctx.actor, w.project.id);
  return can(
    ctx.actor,
    'review.request',
    m,
    ctx.actor.kind === 'human' && ctx.actor.isWorkspaceAdmin,
  );
}

function humanApprovalRequired(): DomainError {
  return new DomainError('HUMAN_APPROVAL_REQUIRED', 'Approval decisions require a human.', {
    hint: 'Submit the revision for review (request a review) instead; a human maintainer approves it.',
  });
}

export type ApproveOptions = {
  /** Solo mode only: approve despite open points, with a reason (REQ-1.28, ADR-20). */
  override?: { reason: string } | undefined;
};

/**
 * Records the caller's approval. When the project's required number of approvals is reached
 * the revision becomes approved and the previously approved one superseded, in this transaction.
 * In solo mode one approval suffices, the author may approve, and open points need an override
 * with a reason that is stored with the approval and written to the audit entry (ADR-20).
 */
export async function approveRevision(
  ctx: ServiceContext,
  projectKey: string,
  specKeyStr: string,
  revision: number,
  expectedVersion: number | undefined,
  opts: ApproveOptions = {},
): Promise<SpecView> {
  const actor = ctx.actor;
  if (actor.kind !== 'human') throw await humanOnlyFor(ctx, projectKey, humanApprovalRequired());
  const overrideReason =
    opts.override === undefined
      ? undefined
      : parseInput(approvalOverrideSchema, opts.override).reason;
  if (overrideReason !== undefined && overrideReason === '') {
    throw new DomainError(
      'VALIDATION_FAILED',
      'override.reason: a reason is required for an override.',
      {
        hint: 'Give a reason for the override, or resolve the open comments and blocking questions.',
        details: { issues: [{ path: 'override.reason', message: 'Required' }] },
      },
    );
  }
  return withRevision(ctx, projectKey, specKeyStr, revision, 'spec.approve', async (w) => {
    const solo = w.project.approval_mode === 'solo';
    if (overrideReason !== undefined && !solo) {
      throw new DomainError('VALIDATION_FAILED', 'override is only allowed in solo mode.', {
        hint: 'Resolve the open comments and blocking questions, or let a project admin switch the project to solo mode.',
        details: { issues: [{ path: 'override', message: 'override only in solo mode' }] },
      });
    }
    const what = `${specKey(w.spec.number)} revision ${w.rev.number}`;
    assertStatus(
      w.rev,
      w.spec,
      'in_review',
      'approve',
      w.rev.status === 'draft' ? 'Submit the revision for review first.' : undefined,
    );
    checkVersion(w.rev.version, expectedVersion, what);
    if (!effectiveAuthorMayApprove(w.project) && w.rev.author_user_id === actor.userId) {
      throw new DomainError('FORBIDDEN', `The author of ${what} may not approve it.`, {
        hint: 'Ask another maintainer to approve, or let a project admin allow author approval.',
      });
    }
    const latest = await latestApprovedNo(w.trx, w.spec.id);
    if (w.rev.based_on !== latest) {
      throw new DomainError(
        'BASE_OUTDATED',
        `${what} is based on ${w.rev.based_on === null ? 'no revision' : `revision ${w.rev.based_on}`}, but the latest approved revision is ${latest ?? 'none'}.`,
        {
          hint: `Create a new draft from the latest approved revision${latest === null ? '' : ` (${latest})`} and carry your changes over.`,
        },
      );
    }
    const mine = await w.trx
      .selectFrom('revision_approvals')
      .select('user_id')
      .where('revision_id', '=', w.rev.id)
      .where('user_id', '=', actor.userId)
      .executeTakeFirst();
    if (mine) {
      throw new DomainError('CONFLICT', `${actor.displayName} has already approved ${what}.`, {
        hint: 'Each person approves once; another maintainer has to add the next approval.',
      });
    }
    // Approval gate (REQ-1.14): no unresolved comment, no open blocking question. In solo mode
    // open points can be overridden with a reason (REQ-1.28); the override is recorded only
    // when there was something to override.
    const blockers = await approvalBlockers(w.trx, w.rev);
    const blocked = hasBlockers(blockers);
    if (blocked && overrideReason === undefined) {
      throw approvalBlockedError(what, blockers, w.project.approval_mode);
    }
    const override = blocked ? { reason: overrideReason!, openPoints: blockers } : null;
    const now = new Date();
    await w.trx
      .insertInto('revision_approvals')
      .values({
        revision_id: w.rev.id,
        user_id: actor.userId,
        approved_at: now,
        override: override !== null,
        override_reason: override?.reason ?? null,
        open_points: override ? JSON.stringify(override.openPoints) : null,
        via_chat: actor.onBehalf ? JSON.stringify(actor.onBehalf) : null,
      })
      .execute();
    // approved_by stays as derived display names (export format, ADR-1).
    const approvedBy = [...w.rev.approved_by, actor.displayName];
    const approvals = await countApprovals(w.trx, w.rev.id);
    const requiredApprovals = effectiveRequiredApprovals(w.project);
    const complete = approvals >= requiredApprovals;
    let superseded: number | null = null;
    if (complete && latest !== null) {
      // Supersede first: the partial unique index allows only one approved revision per spec.
      const prev = await loadRevision(w.trx, w.spec, latest, true);
      await w.trx
        .updateTable('spec_revisions')
        .set({ status: 'superseded', version: prev.version + 1 })
        .where('id', '=', prev.id)
        .execute();
      superseded = latest;
    }
    const updated = await w.trx
      .updateTable('spec_revisions')
      .set({
        approved_by: approvedBy,
        version: w.rev.version + 1,
        ...(complete && { status: 'approved' as const, approved_at: now, decided_at: now }),
      })
      .where('id', '=', w.rev.id)
      .returningAll()
      .executeTakeFirstOrThrow();
    if (complete) await closeOpenReview(w.trx, w.rev.id, 'approved');
    const latestAfter = complete ? updated.number : latest;
    // A partial approval is `review.approval_added`; the completing one `spec.revision_approved`.
    await auditRevision(
      ctx,
      w,
      complete ? 'spec.revision_approved' : 'review.approval_added',
      revisionView(w.rev, latest),
      {
        ...revisionView(updated, latestAfter),
        approvals,
        requiredApprovals,
        approvalMode: w.project.approval_mode,
        supersededRevision: superseded,
        ...(override && { override }),
      },
    );
    // Stale marking of plans and tasks belongs to the approval (ADR-15): same transaction,
    // one `plan.marked_stale` entry per affected plan after the approval entry.
    if (complete) {
      await markStaleOnApproval(w.trx, actor, ctx.requestId, w.project, w.spec, updated.number);
      await markApplicabilityStaleOnApproval(
        w.trx,
        actor,
        ctx.requestId,
        w.project,
        w.spec,
        superseded,
        updated.number,
      );
    }
    return buildView(w.trx, w.spec, updated);
  });
}

export async function rejectRevision(
  ctx: ServiceContext,
  projectKey: string,
  specKeyStr: string,
  revision: number,
  expectedVersion: number | undefined,
): Promise<SpecView> {
  if (ctx.actor.kind !== 'human')
    throw await humanOnlyFor(ctx, projectKey, humanApprovalRequired());
  return withRevision(ctx, projectKey, specKeyStr, revision, 'spec.approve', async (w) => {
    assertStatus(w.rev, w.spec, 'in_review', 'reject');
    checkVersion(
      w.rev.version,
      expectedVersion,
      `${specKey(w.spec.number)} revision ${w.rev.number}`,
    );
    const latest = await latestApprovedNo(w.trx, w.spec.id);
    const updated = await w.trx
      .updateTable('spec_revisions')
      .set({ status: 'rejected', decided_at: new Date(), version: w.rev.version + 1 })
      .where('id', '=', w.rev.id)
      .returningAll()
      .executeTakeFirstOrThrow();
    await closeOpenReview(w.trx, w.rev.id, 'rejected');
    await auditRevision(
      ctx,
      w,
      'spec.revision_rejected',
      revisionView(w.rev, latest),
      revisionView(updated, latest),
    );
    return buildView(w.trx, w.spec, updated);
  });
}

export async function diffRevisions(
  ctx: ServiceContext,
  projectKey: string,
  specKeyStr: string,
  from: number,
  to: number,
): Promise<SpecDiff> {
  const project = await projectFor(ctx, projectKey, 'project.read');
  const spec = await loadSpec(ctx.db, project, specKeyStr);
  const a = await loadContent(ctx.db, await selectRevision(ctx.db, spec, from));
  const b = await loadContent(ctx.db, await selectRevision(ctx.db, spec, to));
  return diffSpec(spec.number, a, b);
}

// ---------------------------------------------------------------------------------------------
// Markdown export / import (ADR-1)

export function slugify(title: string): string {
  const slug = title
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
  return slug || 'spec';
}

function toDocument(v: SpecView) {
  return {
    meta: {
      id: v.key,
      title: v.title,
      revision: v.revision.number,
      status: v.revision.status,
      owner: v.owner,
      tags: v.tags,
      basedOn: v.revision.basedOn,
      approvedAt: v.revision.approvedAt,
      approvedBy: v.revision.approvedBy,
    },
    content: {
      context: v.content.context,
      goals: v.content.goals,
      nonGoals: v.content.nonGoals,
      constraints: v.content.constraints,
      openQuestions: v.content.openQuestions,
      requirements: v.content.requirements.map((r) => ({
        number: r.number,
        priority: r.priority,
        text: r.text,
        criteria: r.criteria.map((a) => ({ number: a.number, text: a.text })),
      })),
    },
  };
}

export async function exportSpec(
  ctx: ServiceContext,
  projectKey: string,
  specKeyStr: string,
  revision?: RevisionSelector,
): Promise<{ filename: string; markdown: string }> {
  const view = await getSpec(
    ctx,
    projectKey,
    specKeyStr,
    revision === undefined ? {} : { revision },
  );
  return {
    filename: `${view.key}-${slugify(view.title)}.md`,
    markdown: renderSpec(toDocument(view)),
  };
}

/**
 * Imports one spec file as a new spec: keeps the SPEC number (CONFLICT if taken), the
 * revision number, status, based_on and approval data. Human maintainers and admins only.
 */
export async function importSpec(
  ctx: ServiceContext,
  projectKey: string,
  markdown: string,
): Promise<SpecView> {
  if (ctx.actor.kind !== 'human') {
    throw new DomainError('FORBIDDEN', 'Only humans can import specs.', {
      hint: 'Propose the content as a new draft instead.',
    });
  }
  const doc = parseSpec(markdown);
  const meta = doc.meta;
  parseInput(createSpecSchema, {
    title: meta.title,
    owner: meta.owner,
    tags: meta.tags,
    content: doc.content,
  });
  const specNo = parseSpecKey(meta.id)!;
  if (specNo < 1) throw validation(`Invalid spec id ${meta.id}.`);
  let approvedAt: Date | null = null;
  if (meta.approvedAt !== null) {
    approvedAt = new Date(meta.approvedAt);
    if (Number.isNaN(approvedAt.getTime()))
      throw validation(`approved_at "${meta.approvedAt}" is not a valid timestamp.`);
  }
  try {
    return await ctx.db.transaction().execute(async (trx) => {
      const project = await projectFor({ ...ctx, db: trx }, projectKey, 'spec.import');
      const taken = await trx
        .selectFrom('specs')
        .select('id')
        .where('project_id', '=', project.id)
        .where('number', '=', specNo)
        .executeTakeFirst();
      if (taken) throw conflictTaken(meta.id, project.key);
      await trx
        .insertInto('project_counters')
        .values({ project_id: project.id, kind: 'spec', value: specNo })
        .onConflict((oc) =>
          oc
            .columns(['project_id', 'kind'])
            .doUpdateSet({ value: sql`greatest(project_counters.value, excluded.value)` }),
        )
        .execute();
      const maxReq = Math.max(0, ...doc.content.requirements.map((r) => r.number!));
      const spec = await trx
        .insertInto('specs')
        .values({
          project_id: project.id,
          number: specNo,
          title: meta.title,
          owner_label: meta.owner,
          tags: meta.tags,
          requirement_counter: maxReq,
          revision_counter: meta.revision,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      const c = doc.content;
      const rev = await trx
        .insertInto('spec_revisions')
        .values({
          spec_id: spec.id,
          number: meta.revision,
          status: 'draft', // content can only be inserted while draft (DB trigger); final status below
          based_on: meta.basedOn,
          context: c.context,
          goals: c.goals,
          non_goals: c.nonGoals,
          constraints: c.constraints,
          open_questions: c.openQuestions,
          ...authorOf(ctx),
          approved_at: approvedAt,
          approved_by: meta.approvedBy,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      for (const [i, r] of c.requirements.entries()) {
        await trx
          .insertInto('requirement_counters')
          .values({
            spec_id: spec.id,
            requirement_number: r.number!,
            criterion_counter: Math.max(0, ...r.criteria.map((a) => a.number!)),
          })
          .execute();
        const req = await trx
          .insertInto('requirements')
          .values({
            revision_id: rev.id,
            number: r.number!,
            priority: r.priority,
            text: r.text,
            position: i,
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        for (const [j, a] of r.criteria.entries()) {
          await trx
            .insertInto('acceptance_criteria')
            .values({ requirement_id: req.id, number: a.number!, text: a.text, position: j })
            .execute();
        }
      }
      if (meta.status !== 'draft') {
        const decided =
          meta.status === 'approved' || meta.status === 'superseded' || meta.status === 'rejected';
        await trx
          .updateTable('spec_revisions')
          .set({
            status: meta.status,
            submitted_at: new Date(),
            ...(decided && { decided_at: approvedAt ?? new Date() }),
          })
          .where('id', '=', rev.id)
          .execute();
      }
      const view = await buildView(trx, spec, await loadRevision(trx, spec, meta.revision));
      await appendAudit(trx, ctx.actor, {
        projectId: project.id,
        action: 'spec.imported',
        objectType: 'spec',
        objectId: `${project.key}/${view.key}`,
        after: view,
        requestId: ctx.requestId,
      });
      return view;
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw conflictTaken(meta.id, projectKey);
    throw e;
  }
}

function conflictTaken(id: string, projectKey: string): DomainError {
  return new DomainError('CONFLICT', `${id} already exists in project ${projectKey}.`, {
    hint: 'Import into a project without this spec number; numbers are kept on import.',
  });
}
