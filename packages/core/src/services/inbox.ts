import { sql } from 'kysely';
import type { HumanActor, ProjectRole } from '../actor.ts';
import { utcDay } from '../compliance-model.ts';
import type { ServiceContext } from '../context.ts';
import type { ProjectRow } from '../db/types.ts';
import { DomainError } from '../errors.ts';
import { specKey } from '../model.ts';
import { can, type Permission } from '../permissions.ts';
import { listChatDecisions } from './chat-decisions.ts';
import { qualifiesForDeviationApproval, type DeviationApproverRole } from './compliance.ts';
import { decisionKey } from './decisions.ts';
import { taskKey } from './plans.ts';
import { effectiveAuthorMayApprove, effectiveRequiredApprovals } from './review-store.ts';
import {
  effectiveCatalogRequiredApprovals,
  isComplianceManager,
  loadWorkspace,
  workspaceIdOf,
} from './workspace.ts';

/**
 * Personal inbox „Zu erledigen“ (REQ-1.31): everything that waits for the signed-in human and
 * that they are allowed to act on. Each kind mirrors the permission rules of the service that
 * performs the action (permissions.ts, solo mode ADR-20, deviation approval ADR-23).
 */
export const INBOX_KINDS = [
  'spec_review',
  'decision',
  'task_review',
  'chat_decision',
  'question',
  'catalog_review',
  'mapping_proposal',
  'deviation',
  'comment_thread',
] as const;
export type InboxKind = (typeof INBOX_KINDS)[number];

/** Why the item waits for the caller (machine-readable; `why` is the English sentence). */
export type InboxReason =
  | 'review_requested'
  | 'approval_needed'
  | 'decision_proposed'
  | 'task_in_review'
  | 'chat_decision_pending'
  | 'question_blocking'
  | 'question_open'
  | 'catalog_approval_needed'
  | 'mapping_proposed'
  | 'deviation_approval_needed'
  | 'deviation_overdue'
  | 'deviation_due'
  | 'threads_open';

/** Where the item is handled; unused fields are null. */
export type InboxTarget = {
  project: string | null;
  spec: string | null;
  revision: number | null;
  decision: string | null;
  task: string | null;
  question: string | null;
  catalog: string | null;
  control: string | null;
  chatDecision: string | null;
};

/** Structured details for the UI; unused fields are null. */
export type InboxFacts = {
  /** Who requested, proposed, asked or recorded it. */
  by: string | null;
  approvals: number | null;
  requiredApprovals: number | null;
  /** Deviation deadline (YYYY-MM-DD). */
  deadline: string | null;
  /** Number of open threads (comment_thread). */
  count: number | null;
};

export type InboxItem = {
  /** Stable id: kind plus object. */
  id: string;
  kind: InboxKind;
  reason: InboxReason;
  why: string;
  project: string | null;
  catalog: string | null;
  /** Object key, e.g. "SPEC-1 r2", "ADR-3", "TASK-4", "A.8.24". */
  key: string;
  title: string;
  since: string;
  facts: InboxFacts;
  target: InboxTarget;
};

export type InboxCounts = Record<InboxKind, number>;

export type InboxCount = {
  total: number;
  counts: InboxCounts;
  /** Items per project key (catalog items have no project). */
  byProject: Record<string, number>;
};

export type InboxView = InboxCount & {
  items: InboxItem[];
  /** Kinds with more items than returned (at most INBOX_KIND_LIMIT per kind). */
  truncated: InboxKind[];
};

/** Items returned per kind; counts always cover all. */
export const INBOX_KIND_LIMIT = 50;
/** Upper bound read per kind (protects the server; counts above it are capped). */
const SCAN_LIMIT = 1000;

const WHY: Record<InboxReason, string> = {
  review_requested: 'You were asked to review this revision.',
  approval_needed: 'This revision is in review and needs your approval.',
  decision_proposed: 'This decision is proposed and waits to be accepted or rejected.',
  task_in_review: 'This task is in review and can be marked done.',
  chat_decision_pending: 'An agent recorded a decision you took in a chat; confirm or discard it.',
  question_blocking: 'A blocking question waits for an answer.',
  question_open: 'An open question waits for an answer.',
  catalog_approval_needed: 'This catalog revision is in review and needs your approval.',
  mapping_proposed: 'An applicability proposal waits for a maintainer.',
  deviation_approval_needed: 'This deviation waits for your approval.',
  deviation_overdue: 'Your deviation is past its deadline.',
  deviation_due: 'Your deviation is due soon.',
  threads_open: 'Your revision in review has unresolved comment threads.',
};

const noTarget: InboxTarget = {
  project: null,
  spec: null,
  revision: null,
  decision: null,
  task: null,
  question: null,
  catalog: null,
  control: null,
  chatDecision: null,
};
const noFacts: InboxFacts = {
  by: null,
  approvals: null,
  requiredApprovals: null,
  deadline: null,
  count: null,
};

type Item = Omit<InboxItem, 'why' | 'facts' | 'target'> & {
  facts?: Partial<InboxFacts>;
  target: Partial<InboxTarget>;
};
const item = (i: Item): InboxItem => ({
  ...i,
  why: WHY[i.reason],
  facts: { ...noFacts, ...i.facts },
  target: { ...noTarget, project: i.project, catalog: i.catalog, ...i.target },
});

type Visible = ProjectRow & { role: ProjectRole | null };

function requireHuman(ctx: ServiceContext): HumanActor {
  if (ctx.actor.kind !== 'human') {
    throw new DomainError('FORBIDDEN', 'Agents have no inbox.', {
      hint: 'The inbox lists what waits for a human. Agents find their work with list_tasks (assignee=me) and open questions.',
    });
  }
  return ctx.actor;
}

/** Projects the human can see: memberships, plus every project for workspace admins. */
async function visibleProjects(ctx: ServiceContext, me: HumanActor): Promise<Visible[]> {
  const ws = await workspaceIdOf(ctx.db, me);
  const rows = await ctx.db
    .selectFrom('projects as p')
    .leftJoin('project_members as m', (j) =>
      j.onRef('m.project_id', '=', 'p.id').on('m.user_id', '=', me.userId),
    )
    .selectAll('p')
    .select('m.role')
    .where('p.workspace_id', '=', ws)
    .where('p.archived_at', 'is', null)
    .$if(!me.isWorkspaceAdmin, (q) => q.where('m.role', 'is not', null))
    .execute();
  return rows.map((r) => ({ ...r, role: (r.role ?? null) as ProjectRole | null }));
}

const allowed = (me: HumanActor, p: Visible, perm: Permission) =>
  can(me, perm, { role: p.role ?? undefined }, me.isWorkspaceAdmin);

const iso = (d: Date) => d.toISOString();
const byOldest = (a: InboxItem, b: InboxItem) => a.since.localeCompare(b.since);

// ---------------------------------------------------------------------------------------------
// The kinds

async function specReviews(ctx: ServiceContext, me: HumanActor, ps: Visible[]) {
  if (!ps.length) return [];
  const byId = new Map(ps.map((p) => [p.id, p]));
  const rows = await ctx.db
    .selectFrom('spec_revisions as r')
    .innerJoin('specs as s', 's.id', 'r.spec_id')
    .leftJoin('review_requests as rq', (j) =>
      j.onRef('rq.revision_id', '=', 'r.id').on('rq.closed_at', 'is', null),
    )
    .select((eb) => [
      'r.id',
      'r.number',
      'r.author_user_id',
      'r.author_label',
      'r.submitted_at',
      's.project_id',
      's.number as spec_number',
      's.title',
      'rq.requested_at',
      'rq.requested_by_label',
      eb
        .exists(
          eb
            .selectFrom('review_reviewers as rr')
            .select('rr.user_id')
            .whereRef('rr.review_id', '=', 'rq.id')
            .where('rr.user_id', '=', me.userId),
        )
        .as('requested_me'),
      eb
        .exists(
          eb
            .selectFrom('revision_approvals as mine')
            .select('mine.user_id')
            .whereRef('mine.revision_id', '=', 'r.id')
            .where('mine.user_id', '=', me.userId),
        )
        .as('approved_by_me'),
      eb
        .selectFrom('revision_approvals as c')
        .select(sql<number>`count(*)::int`.as('n'))
        .whereRef('c.revision_id', '=', 'r.id')
        .as('approvals'),
    ])
    .where('r.status', '=', 'in_review')
    .where('s.archived_at', 'is', null)
    .where(
      's.project_id',
      'in',
      ps.map((p) => p.id),
    )
    .limit(SCAN_LIMIT)
    .execute();
  const out: InboxItem[] = [];
  for (const r of rows) {
    if (r.approved_by_me) continue;
    const p = byId.get(r.project_id)!;
    let reason: InboxReason;
    if (r.requested_me) reason = 'review_requested';
    else if (
      allowed(me, p, 'spec.approve') &&
      (effectiveAuthorMayApprove(p) || r.author_user_id !== me.userId)
    )
      reason = 'approval_needed';
    else continue;
    const spec = specKey(r.spec_number);
    out.push(
      item({
        id: `spec_review:${r.id}`,
        kind: 'spec_review',
        reason,
        project: p.key,
        catalog: null,
        key: `${spec} r${r.number}`,
        title: r.title,
        since: iso(r.requested_at ?? r.submitted_at ?? new Date(0)),
        facts: {
          by: r.requested_by_label ?? r.author_label,
          approvals: Number(r.approvals ?? 0),
          requiredApprovals: effectiveRequiredApprovals(p),
        },
        target: { spec, revision: r.number },
      }),
    );
  }
  // Explicit review requests first, then the oldest.
  return out.sort(
    (a, b) =>
      Number(b.reason === 'review_requested') - Number(a.reason === 'review_requested') ||
      byOldest(a, b),
  );
}

async function decisions(ctx: ServiceContext, me: HumanActor, ps: Visible[]) {
  const deciders = ps.filter((p) => allowed(me, p, 'decision.decide'));
  if (!deciders.length) return [];
  const keyOf = new Map(deciders.map((p) => [p.id, p.key]));
  const rows = await ctx.db
    .selectFrom('decisions')
    .select(['id', 'project_id', 'number', 'title', 'origin_actor', 'created_at'])
    .where('status', '=', 'proposed')
    .where(
      'project_id',
      'in',
      deciders.map((p) => p.id),
    )
    .orderBy('created_at')
    .limit(SCAN_LIMIT)
    .execute();
  return rows.map((d) => {
    const key = decisionKey(d.number);
    return item({
      id: `decision:${d.id}`,
      kind: 'decision',
      reason: 'decision_proposed',
      project: keyOf.get(d.project_id)!,
      catalog: null,
      key,
      title: d.title,
      since: iso(d.created_at),
      facts: { by: d.origin_actor },
      target: { decision: key },
    });
  });
}

/**
 * Tasks in review: maintainers+ (who may also force `done`) see all of the project; other
 * members with `task.work` see those assigned to them or created by them.
 */
async function taskReviews(ctx: ServiceContext, me: HumanActor, ps: Visible[]) {
  const workers = ps.filter((p) => allowed(me, p, 'task.work'));
  if (!workers.length) return [];
  const byId = new Map(workers.map((p) => [p.id, p]));
  const rows = await ctx.db
    .selectFrom('tasks')
    .select([
      'id',
      'project_id',
      'number',
      'title',
      'assignee_kind',
      'assignee_id',
      'assignee_label',
      'created_by_user_id',
      'updated_at',
    ])
    .where('status', '=', 'in_review')
    .where(
      'project_id',
      'in',
      workers.map((p) => p.id),
    )
    .orderBy('updated_at')
    .limit(SCAN_LIMIT)
    .execute();
  return rows
    .filter((t) => {
      const p = byId.get(t.project_id)!;
      if (allowed(me, p, 'task.force')) return true;
      const mine = t.assignee_kind === 'human' && t.assignee_id === me.userId;
      return mine || t.created_by_user_id === me.userId;
    })
    .map((t) => {
      const key = taskKey(t.number);
      return item({
        id: `task_review:${t.id}`,
        kind: 'task_review',
        reason: 'task_in_review',
        project: byId.get(t.project_id)!.key,
        catalog: null,
        key,
        title: t.title,
        since: iso(t.updated_at),
        facts: { by: t.assignee_label },
        target: { task: key },
      });
    });
}

async function chatDecisions(ctx: ServiceContext, ps: Visible[]) {
  const visible = new Set(ps.map((p) => p.key));
  const list = await listChatDecisions(ctx, { status: 'pending' });
  return list
    .filter((d) => d.project === null || visible.has(d.project))
    .map((d) =>
      item({
        id: `chat_decision:${d.id}`,
        kind: 'chat_decision',
        reason: 'chat_decision_pending',
        project: d.project,
        catalog: d.target.catalog ?? null,
        key: d.targetLabel,
        title: d.quote,
        since: d.createdAt,
        facts: { by: d.agent.name },
        target: { chatDecision: d.id },
      }),
    )
    .sort(byOldest);
}

/** Open questions the caller may answer (not their own), blocking first. */
async function questions(ctx: ServiceContext, me: HumanActor, ps: Visible[]) {
  const answerers = ps.filter((p) => allowed(me, p, 'question.answer'));
  if (!answerers.length) return [];
  const keyOf = new Map(answerers.map((p) => [p.id, p.key]));
  const rows = await ctx.db
    .selectFrom('questions as q')
    .leftJoin('specs as s', 's.id', 'q.spec_id')
    .select([
      'q.id',
      'q.project_id',
      'q.text',
      'q.blocking',
      'q.task_key',
      'q.asked_by_label',
      'q.asked_at',
      's.number as spec_number',
    ])
    .where('q.status', '=', 'open')
    .where(
      'q.project_id',
      'in',
      answerers.map((p) => p.id),
    )
    .where((eb) =>
      eb.or([eb('q.asked_by_user_id', 'is', null), eb('q.asked_by_user_id', '<>', me.userId)]),
    )
    .orderBy('q.blocking', 'desc')
    .orderBy('q.asked_at')
    .limit(SCAN_LIMIT)
    .execute();
  return rows.map((q) => {
    const spec = q.spec_number === null ? null : specKey(q.spec_number);
    return item({
      id: `question:${q.id}`,
      kind: 'question',
      reason: q.blocking ? 'question_blocking' : 'question_open',
      project: keyOf.get(q.project_id)!,
      catalog: null,
      key: spec ?? q.task_key ?? keyOf.get(q.project_id)!,
      title: q.text,
      since: iso(q.asked_at),
      facts: { by: q.asked_by_label },
      target: { question: q.id, spec, task: q.task_key },
    });
  });
}

/** Catalog revisions in review: compliance managers; in team mode not the author's own. */
async function catalogReviews(ctx: ServiceContext, me: HumanActor, cm: boolean) {
  if (!cm) return [];
  const ws = await loadWorkspace(ctx.db, await workspaceIdOf(ctx.db, me));
  const rows = await ctx.db
    .selectFrom('catalog_revisions as r')
    .innerJoin('catalogs as c', 'c.id', 'r.catalog_id')
    .select((eb) => [
      'r.id',
      'r.number',
      'r.author_kind',
      'r.author_user_id',
      'r.author_label',
      'r.submitted_at',
      'r.created_at',
      'c.key',
      'c.title',
      eb
        .exists(
          eb
            .selectFrom('catalog_revision_approvals as mine')
            .select('mine.user_id')
            .whereRef('mine.revision_id', '=', 'r.id')
            .where('mine.user_id', '=', me.userId),
        )
        .as('approved_by_me'),
      eb
        .selectFrom('catalog_revision_approvals as a')
        .select(sql<number>`count(*)::int`.as('n'))
        .whereRef('a.revision_id', '=', 'r.id')
        .as('approvals'),
    ])
    .where('c.workspace_id', '=', ws.id)
    .where('r.status', '=', 'in_review')
    .orderBy('r.submitted_at')
    .limit(SCAN_LIMIT)
    .execute();
  const team = ws.catalog_approval_mode === 'team';
  return rows
    .filter((r) => !r.approved_by_me)
    .filter((r) => !(team && r.author_kind === 'human' && r.author_user_id === me.userId))
    .map((r) =>
      item({
        id: `catalog_review:${r.id}`,
        kind: 'catalog_review',
        reason: 'catalog_approval_needed',
        project: null,
        catalog: r.key,
        key: `${r.key} r${r.number}`,
        title: r.title,
        since: iso(r.submitted_at ?? r.created_at),
        facts: {
          by: r.author_label,
          approvals: Number(r.approvals ?? 0),
          requiredApprovals: effectiveCatalogRequiredApprovals(ws),
        },
        target: { revision: r.number },
      }),
    );
}

/**
 * Open mapping proposals, one item per project and catalog (REQ-2.18): agents may propose
 * hundreds; they are reviewed in bulk in the Compliance tab filtered by the catalog.
 * `facts.count` is the number of proposals, `facts.by` the proposers.
 */
async function mappingProposals(ctx: ServiceContext, me: HumanActor, ps: Visible[]) {
  const managers = ps.filter((p) => allowed(me, p, 'compliance.manage'));
  if (!managers.length) return [];
  const keyOf = new Map(managers.map((p) => [p.id, p.key]));
  const rows = await ctx.db
    .selectFrom('applicability_proposals as a')
    .innerJoin('catalogs as c', 'c.id', 'a.catalog_id')
    .select((eb) => [
      'a.project_id',
      'c.key as catalog_key',
      'c.title as catalog_title',
      eb.fn.countAll<string>().as('n'),
      eb.fn.min('a.created_at').as('since'),
      sql<string[]>`array_agg(distinct a.proposed_by_label)`.as('proposers'),
    ])
    .where('a.state', '=', 'open')
    .where(
      'a.project_id',
      'in',
      managers.map((p) => p.id),
    )
    .groupBy(['a.project_id', 'c.key', 'c.title'])
    .orderBy('since')
    .limit(SCAN_LIMIT)
    .execute();
  return rows.map((r) => {
    const project = keyOf.get(r.project_id)!;
    return item({
      id: `mapping_proposal:${project}/${r.catalog_key}`,
      kind: 'mapping_proposal',
      reason: 'mapping_proposed',
      project,
      catalog: r.catalog_key,
      key: r.catalog_key,
      title: r.catalog_title,
      since: iso(r.since),
      facts: { by: [...r.proposers].sort().join(', '), count: Number(r.n) },
      target: {},
    });
  });
}

/**
 * Deviations: proposed ones the caller may approve (project setting `deviationApproval`,
 * ADR-23; team mode: never the owner's own) and the caller's own deviations that are overdue
 * or reach the reminder window (`deadline - deviationReminderDays`).
 */
async function deviations(ctx: ServiceContext, me: HumanActor, ps: Visible[], cm: boolean) {
  if (!ps.length) return [];
  const byId = new Map(ps.map((p) => [p.id, p]));
  const today = utcDay(new Date());
  const rows = await ctx.db
    .selectFrom('control_applicability as a')
    .innerJoin('catalogs as c', 'c.id', 'a.catalog_id')
    .innerJoin('projects as p', 'p.id', 'a.project_id')
    .select([
      'a.id',
      'a.project_id',
      'a.control_id',
      'a.justification',
      'a.deviation_owner',
      'a.deviation_deadline',
      'a.deviation_state',
      'a.deviation_approvals',
      'a.updated_by_label',
      'a.updated_at',
      'c.key as catalog_key',
      sql<boolean>`a.deviation_deadline - p.deviation_reminder_days <= ${today}::date`.as(
        'reminder_due',
      ),
    ])
    .where('a.status', '=', 'deviation')
    .where('a.archived_at', 'is', null)
    .where(
      'a.project_id',
      'in',
      ps.map((p) => p.id),
    )
    .where((eb) =>
      eb.or([
        eb('a.deviation_state', '=', 'proposed'),
        eb.and([
          eb('a.deviation_owner', '=', me.userId),
          eb('a.deviation_state', 'in', ['approved', 'overdue']),
        ]),
      ]),
    )
    .orderBy('a.deviation_deadline')
    .limit(SCAN_LIMIT)
    .execute();
  const out: InboxItem[] = [];
  for (const r of rows) {
    const p = byId.get(r.project_id)!;
    const deadline = r.deviation_deadline;
    let reason: InboxReason | null = null;
    if (r.deviation_state === 'proposed') {
      const solo = p.approval_mode === 'solo';
      const owner = r.deviation_owner === me.userId;
      const roles: DeviationApproverRole[] = [];
      if (p.role === 'maintainer' || p.role === 'admin') roles.push('maintainer');
      if (cm) roles.push('compliance_manager');
      if (solo && owner) roles.push('owner');
      const approved = r.deviation_approvals.some((x) => x.userId === me.userId);
      if (!approved && (solo || !owner) && qualifiesForDeviationApproval(p, roles))
        reason = 'deviation_approval_needed';
    } else if (r.deviation_state === 'overdue' || (deadline !== null && deadline < today)) {
      reason = 'deviation_overdue';
    } else if (r.reminder_due) {
      reason = 'deviation_due';
    }
    if (reason === null) continue;
    out.push(
      item({
        id: `deviation:${r.id}`,
        kind: 'deviation',
        reason,
        project: p.key,
        catalog: r.catalog_key,
        key: r.control_id,
        title: r.justification,
        since:
          reason === 'deviation_approval_needed' ? iso(r.updated_at) : `${deadline}T00:00:00.000Z`,
        facts: { by: r.updated_by_label, deadline },
        target: { control: r.control_id },
      }),
    );
  }
  const rank = (i: InboxItem) =>
    i.reason === 'deviation_overdue' ? 0 : i.reason === 'deviation_approval_needed' ? 1 : 2;
  return out.sort((a, b) => rank(a) - rank(b) || byOldest(a, b));
}

/** The caller's own revisions in review with unresolved comment threads, one item each. */
async function commentThreads(ctx: ServiceContext, me: HumanActor, ps: Visible[]) {
  if (!ps.length) return [];
  const keyOf = new Map(ps.map((p) => [p.id, p.key]));
  const rows = await ctx.db
    .selectFrom('comment_threads as t')
    .innerJoin('spec_revisions as r', 'r.id', 't.revision_id')
    .innerJoin('specs as s', 's.id', 'r.spec_id')
    .innerJoin('comments as c', 'c.thread_id', 't.id')
    .select([
      'r.id',
      'r.number',
      's.project_id',
      's.number as spec_number',
      's.title',
      sql<number>`count(distinct t.id)::int`.as('threads'),
      sql<Date>`max(c.created_at)`.as('last_at'),
    ])
    .where('t.resolved_at', 'is', null)
    .where('r.status', '=', 'in_review')
    .where('r.author_user_id', '=', me.userId)
    .where('s.archived_at', 'is', null)
    .where(
      's.project_id',
      'in',
      ps.map((p) => p.id),
    )
    .groupBy(['r.id', 'r.number', 's.project_id', 's.number', 's.title'])
    .limit(SCAN_LIMIT)
    .execute();
  return rows
    .map((r) => {
      const spec = specKey(r.spec_number);
      return item({
        id: `comment_thread:${r.id}`,
        kind: 'comment_thread',
        reason: 'threads_open',
        project: keyOf.get(r.project_id)!,
        catalog: null,
        key: `${spec} r${r.number}`,
        title: r.title,
        since: iso(new Date(r.last_at)),
        facts: { count: r.threads },
        target: { spec, revision: r.number },
      });
    })
    .sort(byOldest);
}

// ---------------------------------------------------------------------------------------------

async function collect(ctx: ServiceContext): Promise<Record<InboxKind, InboxItem[]>> {
  const me = requireHuman(ctx);
  const [ps, cm] = await Promise.all([
    visibleProjects(ctx, me),
    isComplianceManager(ctx.db, me.userId),
  ]);
  const [s, d, t, c, q, cr, mp, dv, ct] = await Promise.all([
    specReviews(ctx, me, ps),
    decisions(ctx, me, ps),
    taskReviews(ctx, me, ps),
    chatDecisions(ctx, ps),
    questions(ctx, me, ps),
    catalogReviews(ctx, me, cm),
    mappingProposals(ctx, me, ps),
    deviations(ctx, me, ps, cm),
    commentThreads(ctx, me, ps),
  ]);
  return {
    spec_review: s,
    decision: d,
    task_review: t,
    chat_decision: c,
    question: q,
    catalog_review: cr,
    mapping_proposal: mp,
    deviation: dv,
    comment_thread: ct,
  };
}

function countOf(all: Record<InboxKind, InboxItem[]>): InboxCount {
  const counts = Object.fromEntries(INBOX_KINDS.map((k) => [k, all[k].length])) as InboxCounts;
  const byProject: Record<string, number> = {};
  for (const k of INBOX_KINDS)
    for (const i of all[k]) if (i.project) byProject[i.project] = (byProject[i.project] ?? 0) + 1;
  const total = INBOX_KINDS.reduce((n, k) => n + counts[k], 0);
  return { total, counts, byProject };
}

/**
 * The caller's inbox (REQ-1.31): items grouped by kind in INBOX_KINDS order, at most
 * INBOX_KIND_LIMIT per kind. Humans only; agents get FORBIDDEN.
 */
export async function listMyInbox(ctx: ServiceContext): Promise<InboxView> {
  const all = await collect(ctx);
  return {
    ...countOf(all),
    items: INBOX_KINDS.flatMap((k) => all[k].slice(0, INBOX_KIND_LIMIT)),
    truncated: INBOX_KINDS.filter((k) => all[k].length > INBOX_KIND_LIMIT),
  };
}

/** Counts of the caller's inbox (sidebar badge, project cards). */
export async function countMyInbox(ctx: ServiceContext): Promise<InboxCount> {
  return countOf(await collect(ctx));
}
