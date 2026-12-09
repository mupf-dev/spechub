import type { Transaction } from 'kysely';
import { appendAudit } from '../audit.ts';
import { checkVersion, inTransaction, projectFor, type ServiceContext } from '../context.ts';
import type { Db } from '../db/index.ts';
import type { ActorKind, Database, FollowUpJson, ProjectRow, QuestionRow } from '../db/types.ts';
import { DomainError, validation } from '../errors.ts';
import { normalizeBlock } from '../markdown/index.ts';
import { parseSpecKey, specKey } from '../model.ts';
import { answerInputSchema, questionInputSchema, questionTargetSchema } from '../schemas.ts';
import { actorColumns, validateAnchor } from './anchors.ts';
import { insertProposedDecision, type DecisionView } from './decisions.ts';
import { taskIdOf } from './plans.ts';
import { iso, parseInput } from './input.ts';
import type { Anchor } from './review-store.ts';
import { insertDraft, loadSpec, type SpecView } from './specs.ts';

export type QuestionStatus = 'open' | 'answered';
export type FollowUp = FollowUpJson;

export type QuestionView = {
  id: string;
  spec: string | null;
  task: string | null;
  anchor: Anchor | null;
  text: string;
  blocking: boolean;
  status: QuestionStatus;
  askedBy: string;
  askedByKind: ActorKind;
  askedAt: string;
  answer: string | null;
  answeredBy: string | null;
  answeredAt: string | null;
  followUps: FollowUp[];
  version: number;
};

export type QuestionTarget = { spec: string; anchor?: Anchor | null } | { task: string };
export type QuestionFilter = {
  spec?: string;
  task?: string;
  status?: QuestionStatus;
  blocking?: boolean;
};

type Trx = Transaction<Database>;
type Exec = Db | Trx;
type Loaded = QuestionRow & { spec_number: number | null };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function view(q: Loaded): QuestionView {
  return {
    id: q.id,
    spec: q.spec_number === null ? null : specKey(q.spec_number),
    task: q.task_key,
    anchor: q.anchor_kind && q.anchor_key ? { kind: q.anchor_kind, key: q.anchor_key } : null,
    text: q.text,
    blocking: q.blocking,
    status: q.status,
    askedBy: q.asked_by_label,
    askedByKind: q.asked_by_kind,
    askedAt: q.asked_at.toISOString(),
    answer: q.answer,
    answeredBy: q.answered_by_label,
    answeredAt: iso(q.answered_at),
    followUps: q.follow_ups,
    version: q.version,
  };
}

/** Audit id: under the spec (or task), so the spec history includes its questions. */
const objectIdOf = (project: ProjectRow, q: Loaded) =>
  `${project.key}/${q.spec_number === null ? q.task_key : specKey(q.spec_number)}/questions/${q.id}`;

function selectQuestions(db: Exec) {
  return db
    .selectFrom('questions as q')
    .leftJoin('specs as s', 's.id', 'q.spec_id')
    .selectAll('q')
    .select('s.number as spec_number');
}

async function loadQuestion(
  db: Exec,
  project: ProjectRow,
  id: string,
  lock = false,
): Promise<Loaded> {
  const row = UUID.test(id)
    ? await selectQuestions(db)
        .where('q.id', '=', id)
        .where('q.project_id', '=', project.id)
        .$if(lock, (b) => b.forUpdate('q'))
        .executeTakeFirst()
    : undefined;
  if (!row) throw new DomainError('NOT_FOUND', `Question ${id} not found`);
  return row;
}

async function reload(db: Exec, project: ProjectRow, id: string): Promise<Loaded> {
  return loadQuestion(db, project, id);
}

async function audit(
  ctx: ServiceContext,
  trx: Trx,
  project: ProjectRow,
  action: string,
  q: Loaded,
  before: unknown,
  after: unknown,
): Promise<void> {
  await appendAudit(trx, ctx.actor, {
    projectId: project.id,
    action,
    objectType: 'question',
    objectId: objectIdOf(project, q),
    before,
    after,
    requestId: ctx.requestId,
  });
}

function assertAnswered(q: Loaded, what: string): void {
  if (q.status !== 'answered') {
    throw new DomainError('INVALID_TRANSITION', `Question ${q.id} is not answered yet.`, {
      hint: `Answer the question first, then ${what}.`,
    });
  }
}

// ---------------------------------------------------------------------------------------------

export async function listQuestions(
  ctx: ServiceContext,
  projectKey: string,
  filter: QuestionFilter = {},
): Promise<QuestionView[]> {
  const project = await projectFor(ctx, projectKey, 'project.read');
  if (filter.status !== undefined && filter.status !== 'open' && filter.status !== 'answered') {
    throw validation(`Unknown question status "${String(filter.status)}".`);
  }
  let specNo: number | undefined;
  if (filter.spec !== undefined) {
    const n = parseSpecKey(filter.spec);
    if (n === null) throw validation(`Invalid spec key "${filter.spec}".`);
    specNo = n;
  }
  const rows = await selectQuestions(ctx.db)
    .where('q.project_id', '=', project.id)
    .$if(specNo !== undefined, (b) => b.where('s.number', '=', specNo!))
    .$if(filter.task !== undefined, (b) => b.where('q.task_key', '=', filter.task!))
    .$if(filter.status !== undefined, (b) => b.where('q.status', '=', filter.status!))
    .$if(filter.blocking !== undefined, (b) => b.where('q.blocking', '=', filter.blocking!))
    .orderBy('q.asked_at')
    .orderBy('q.id')
    .execute();
  return rows.map(view);
}

/** Humans (contributor+) and `propose` agents ask questions on a spec or a task. */
export async function askQuestion(
  ctx: ServiceContext,
  projectKey: string,
  target: QuestionTarget,
  input: { text: string; blocking?: boolean },
): Promise<QuestionView> {
  const t = parseInput(questionTargetSchema, target);
  const data = parseInput(questionInputSchema, input);
  return ctx.db.transaction().execute(async (trx) => {
    const project = await projectFor({ ...ctx, db: trx }, projectKey, 'question.ask');
    let specId: string | null = null;
    let anchor: Anchor | null = null;
    if ('spec' in t) {
      const spec = await loadSpec(trx, project, t.spec);
      if (spec.archived_at) {
        throw new DomainError('INVALID_TRANSITION', `${t.spec} is archived.`);
      }
      specId = spec.id;
      if (t.anchor) {
        await validateAnchor(trx, spec, t.anchor);
        anchor = t.anchor;
      }
    } else {
      // Phase 4: task questions must name an existing task of the project.
      await taskIdOf(trx, project, t.task);
    }
    const row = await trx
      .insertInto('questions')
      .values({
        project_id: project.id,
        spec_id: specId,
        task_key: 'task' in t ? t.task : null,
        anchor_kind: anchor?.kind ?? null,
        anchor_key: anchor?.key ?? null,
        text: normalizeBlock(data.text),
        blocking: data.blocking,
        status: 'open',
        ...actorColumns('asked_by', ctx.actor),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const q = await reload(trx, project, row.id);
    const v = view(q);
    await audit(ctx, trx, project, 'question.asked', q, undefined, v);
    return v;
  });
}

/** Human contributors+ answer an open question; agents may not (FORBIDDEN with hint). */
export async function answerQuestion(
  ctx: ServiceContext,
  projectKey: string,
  questionId: string,
  answer: string,
  expectedVersion: number | undefined,
): Promise<QuestionView> {
  const data = parseInput(answerInputSchema, { answer });
  const a = ctx.actor;
  return inTransaction(ctx.db, async (trx) => {
    const project = await projectFor({ ...ctx, db: trx }, projectKey, 'question.answer');
    if (a.kind !== 'human') throw new DomainError('FORBIDDEN', 'Only humans can answer questions.');
    const before = await loadQuestion(trx, project, questionId, true);
    if (before.status !== 'open') {
      throw new DomainError('INVALID_TRANSITION', `Question ${before.id} is already answered.`, {
        hint: 'A maintainer can reopen it if the answer has to change.',
      });
    }
    checkVersion(before.version, expectedVersion, `Question ${before.id}`);
    await trx
      .updateTable('questions')
      .set({
        status: 'answered',
        answer: normalizeBlock(data.answer),
        answered_by_label: a.displayName,
        answered_by_user_id: a.userId,
        answered_at: new Date(),
        version: before.version + 1,
      })
      .where('id', '=', before.id)
      .execute();
    const after = await reload(trx, project, before.id);
    const v = view(after);
    await audit(ctx, trx, project, 'question.answered', after, view(before), v);
    return v;
  });
}

/** Maintainers+ reopen an answered question; the previous answer stays in the audit log. */
export async function reopenQuestion(
  ctx: ServiceContext,
  projectKey: string,
  questionId: string,
  expectedVersion: number | undefined,
): Promise<QuestionView> {
  return ctx.db.transaction().execute(async (trx) => {
    const project = await projectFor({ ...ctx, db: trx }, projectKey, 'question.reopen');
    const before = await loadQuestion(trx, project, questionId, true);
    if (before.status !== 'answered') {
      throw new DomainError('INVALID_TRANSITION', `Question ${before.id} is already open.`);
    }
    checkVersion(before.version, expectedVersion, `Question ${before.id}`);
    await trx
      .updateTable('questions')
      .set({
        status: 'open',
        answer: null,
        answered_by_label: null,
        answered_by_user_id: null,
        answered_at: null,
        version: before.version + 1,
      })
      .where('id', '=', before.id)
      .execute();
    const after = await reload(trx, project, before.id);
    const v = view(after);
    await audit(ctx, trx, project, 'question.reopened', after, view(before), v);
    return v;
  });
}

const firstLine = (text: string, max: number) => {
  const line = text.split('\n').find((l) => l.trim() !== '') ?? '';
  const clean = line.replace(/^[#>*\-\s]+/, '').trim();
  return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean;
};

const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : '');

function questionAndAnswer(q: Loaded): string {
  return [
    `**Question** (${q.asked_by_label}, ${day(q.asked_at)}):`,
    '',
    q.text,
    '',
    `**Answer** (${q.answered_by_label ?? ''}, ${day(q.answered_at)}):`,
    '',
    q.answer ?? '',
  ].join('\n');
}

/** Records the follow-up on the question and writes the single audit entry of the operation. */
async function addFollowUp(
  ctx: ServiceContext,
  trx: Trx,
  project: ProjectRow,
  before: Loaded,
  followUp: FollowUp,
  target: { objectType: string; objectId: string; view: unknown },
): Promise<void> {
  await trx
    .updateTable('questions')
    .set({
      follow_ups: JSON.stringify([...before.follow_ups, followUp]),
      version: before.version + 1,
    })
    .where('id', '=', before.id)
    .execute();
  const after = await reload(trx, project, before.id);
  await audit(ctx, trx, project, 'question.followup_created', after, view(before), {
    ...view(after),
    followUp: { ...followUp, objectType: target.objectType, objectId: target.objectId },
    created: target.view,
  });
}

/**
 * AC-1.15.1: a proposed ADR from an answered question (context = question + answer), linked to
 * the spec and the anchored requirement; the question records the follow-up.
 */
export async function createDecisionFromQuestion(
  ctx: ServiceContext,
  projectKey: string,
  questionId: string,
): Promise<DecisionView> {
  return ctx.db.transaction().execute(async (trx) => {
    const project = await projectFor({ ...ctx, db: trx }, projectKey, 'decision.propose');
    const q = await loadQuestion(trx, project, questionId, true);
    assertAnswered(q, 'create the ADR draft');
    const spec = q.spec_number === null ? null : specKey(q.spec_number);
    let requirement: string | null = null;
    if (q.anchor_kind === 'requirement') requirement = q.anchor_key;
    if (q.anchor_kind === 'criterion') {
      const m = /^AC-(\d+)\.(\d+)\.\d+$/.exec(q.anchor_key!);
      if (m) requirement = `REQ-${m[1]}.${m[2]}`;
    }
    const decision = await insertProposedDecision(ctx, trx, project, {
      title: firstLine(q.text, 200) || 'Decision from question',
      scope: spec ? 'spec' : 'project',
      context: questionAndAnswer(q),
      options: [],
      decision: '',
      consequences: '',
      specs: spec ? [spec] : [],
      requirements: requirement ? [requirement] : [],
      originTask: q.task_key,
    });
    await addFollowUp(
      ctx,
      trx,
      project,
      q,
      { type: 'decision', key: decision.key },
      { objectType: 'decision', objectId: `${project.key}/${decision.key}`, view: decision },
    );
    return decision;
  });
}

/**
 * A new draft revision of the question's spec (based on the latest approved revision) with
 * question and answer appended to "Open questions"; the question records the follow-up
 * `{ type: 'revision', key: 'SPEC-n/<revision>' }`.
 */
export async function createDraftFromQuestion(
  ctx: ServiceContext,
  projectKey: string,
  questionId: string,
): Promise<SpecView> {
  return ctx.db.transaction().execute(async (trx) => {
    const project = await projectFor({ ...ctx, db: trx }, projectKey, 'spec.edit_draft');
    const q = await loadQuestion(trx, project, questionId, true);
    if (q.spec_number === null) {
      throw new DomainError(
        'VALIDATION_FAILED',
        `Question ${q.id} is about ${q.task_key}, not a spec.`,
        {
          hint: 'Change proposals can only be created from questions on a spec.',
        },
      );
    }
    assertAnswered(q, 'create the change proposal');
    const spec = await loadSpec(trx, project, specKey(q.spec_number), true);
    const draft = await insertDraft(ctx, trx, spec, (base) => ({
      ...base,
      openQuestions: normalizeBlock(
        [base.openQuestions, questionAndAnswer(q)].filter((x) => x.trim() !== '').join('\n\n'),
      ),
    }));
    const key = `${draft.key}/${draft.revision.number}`;
    await addFollowUp(
      ctx,
      trx,
      project,
      q,
      { type: 'revision', key },
      { objectType: 'spec_revision', objectId: `${project.key}/${key}`, view: draft },
    );
    return draft;
  });
}
