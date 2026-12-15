import type { Transaction } from 'kysely';
import type { ServiceContext } from '../context.ts';
import type { Db } from '../db/index.ts';
import type {
  AnchorKind,
  ApprovalMode,
  ChatOriginJson,
  Database,
  ProjectRow,
  ReviewRequestRow,
  RevisionRow,
} from '../db/types.ts';
import { DomainError, validation } from '../errors.ts';
import { iso } from './input.ts';

/**
 * Storage helpers for review requests, approvals and the approval gate (REQ-1.13, REQ-1.14).
 * Used by the revision transitions in specs.ts and by reviews.ts; no permission checks here.
 */
type Exec = Db | Transaction<Database>;

export type Anchor = { kind: AnchorKind; key: string };

export type ReviewerView = {
  userId: string;
  displayName: string;
  approvedAt: string | null;
  /** True if this reviewer approved with a solo-mode override (REQ-1.28). */
  override: boolean;
  overrideReason: string | null;
};

/** One recorded approval of a revision, including a solo-mode override (ADR-20). */
export type ApprovalView = {
  userId: string;
  displayName: string;
  approvedAt: string;
  override: boolean;
  overrideReason: string | null;
  /** Open points at the time of the override; null without override. */
  openPoints: ApprovalBlockers | null;
  /** Set when the approval was decided in a chat with an agent (REQ-1.29, ADR-21). */
  viaChat: ChatOriginJson | null;
};

export type ReviewView = {
  revision: number;
  reviewers: ReviewerView[];
  requiredApprovals: number;
  approvals: number;
  /** Recorded approvals with their override data (REQ-1.28). */
  approvalDetails: ApprovalView[];
  approvedWithOverride: boolean;
  approvalMode: ApprovalMode;
  open: boolean;
  requestedBy: string;
  requestedAt: string;
};

export type ApprovalBlockers = {
  openComments: { id: string; anchor: Anchor }[];
  blockingQuestions: { id: string }[];
};

/** Approvals needed to approve a revision: always 1 in solo mode (REQ-1.28, ADR-20). */
export function effectiveRequiredApprovals(project: ProjectRow): number {
  return project.approval_mode === 'solo' ? 1 : project.required_approvals;
}

/** Whether the author may approve their own revision: always in solo mode (ADR-20). */
export function effectiveAuthorMayApprove(project: ProjectRow): boolean {
  return project.approval_mode === 'solo' || project.author_may_approve;
}

/** Recorded approvals of a revision, oldest first. */
export async function listApprovals(db: Exec, revisionId: string): Promise<ApprovalView[]> {
  const rows = await db
    .selectFrom('revision_approvals as a')
    .innerJoin('users as u', 'u.id', 'a.user_id')
    .select([
      'a.user_id',
      'u.display_name',
      'a.approved_at',
      'a.override',
      'a.override_reason',
      'a.open_points',
      'a.via_chat',
    ])
    .where('a.revision_id', '=', revisionId)
    .orderBy('a.approved_at')
    .orderBy('a.user_id')
    .execute();
  return rows.map((r) => ({
    userId: r.user_id,
    displayName: r.display_name,
    approvedAt: r.approved_at.toISOString(),
    override: r.override,
    overrideReason: r.override_reason,
    openPoints: r.open_points,
    viaChat: r.via_chat ?? null,
  }));
}

/** The open review request of a revision, if any. */
export async function openReview(
  db: Exec,
  revisionId: string,
  lock = false,
): Promise<ReviewRequestRow | undefined> {
  return db
    .selectFrom('review_requests')
    .selectAll()
    .where('revision_id', '=', revisionId)
    .where('closed_at', 'is', null)
    .$if(lock, (q) => q.forUpdate())
    .executeTakeFirst();
}

/** Latest review request of a revision (open or closed). */
async function latestReview(db: Exec, revisionId: string): Promise<ReviewRequestRow | undefined> {
  return db
    .selectFrom('review_requests')
    .selectAll()
    .where('revision_id', '=', revisionId)
    .orderBy('requested_at', 'desc')
    .orderBy('id', 'desc')
    .limit(1)
    .executeTakeFirst();
}

export async function closeOpenReview(
  trx: Transaction<Database>,
  revisionId: string,
  reason: 'withdrawn' | 'approved' | 'rejected',
): Promise<void> {
  await trx
    .updateTable('review_requests')
    .set({ closed_at: new Date(), closed_reason: reason })
    .where('revision_id', '=', revisionId)
    .where('closed_at', 'is', null)
    .execute();
}

/**
 * Validates the reviewers (members with role contributor or higher; agents cannot be
 * reviewers because they are no users) and creates the open review request of the revision
 * or replaces the reviewers of the existing one.
 */
export async function setReviewers(
  ctx: ServiceContext,
  trx: Transaction<Database>,
  project: ProjectRow,
  rev: RevisionRow,
  reviewers: string[],
): Promise<void> {
  const ids = [...new Set(reviewers)];
  const members = await trx
    .selectFrom('project_members')
    .select(['user_id', 'role'])
    .where('project_id', '=', project.id)
    .where('user_id', 'in', ids)
    .execute();
  const ok = new Set(members.filter((m) => m.role !== 'reader').map((m) => m.user_id));
  const bad = ids.find((id) => !ok.has(id));
  if (bad) {
    throw validation(
      `Reviewer ${bad} is not a member of project ${project.key} with role contributor or higher.`,
      { issues: [{ path: 'reviewers', message: `${bad}: not a contributor+ member` }] },
    );
  }
  const a = ctx.actor;
  const requester = {
    requested_by_kind: a.kind,
    requested_by_user_id: a.kind === 'human' ? a.userId : null,
    requested_by_agent_id: a.kind === 'agent' ? a.agentId : null,
    requested_by_label: a.displayName,
    requested_at: new Date(),
  };
  const existing = await openReview(trx, rev.id, true);
  let reviewId: string;
  if (existing) {
    reviewId = existing.id;
    await trx.updateTable('review_requests').set(requester).where('id', '=', reviewId).execute();
    await trx.deleteFrom('review_reviewers').where('review_id', '=', reviewId).execute();
  } else {
    const row = await trx
      .insertInto('review_requests')
      .values({ revision_id: rev.id, ...requester })
      .returning('id')
      .executeTakeFirstOrThrow();
    reviewId = row.id;
  }
  await trx
    .insertInto('review_reviewers')
    .values(ids.map((user_id) => ({ review_id: reviewId, user_id })))
    .execute();
}

/**
 * Default reviewers of the project (REQ-1.32) for a revision: those still members with role
 * contributor or higher, without the revision's author when the author may not approve.
 */
export async function defaultReviewersFor(
  db: Exec,
  project: ProjectRow,
  rev: RevisionRow,
): Promise<string[]> {
  const ids = project.default_reviewers;
  if (ids.length === 0) return [];
  const rows = await db
    .selectFrom('project_members')
    .select(['user_id', 'role'])
    .where('project_id', '=', project.id)
    .where('user_id', 'in', ids)
    .execute();
  const ok = new Set(rows.filter((r) => r.role !== 'reader').map((r) => r.user_id));
  const author = effectiveAuthorMayApprove(project) ? null : rev.author_user_id;
  return ids.filter((id) => ok.has(id) && id !== author);
}

/** Review state of a revision; null if no review was ever requested. */
export async function buildReviewView(
  db: Exec,
  project: ProjectRow,
  rev: RevisionRow,
): Promise<ReviewView | null> {
  const review = await latestReview(db, rev.id);
  if (!review) return null;
  const reviewers = await db
    .selectFrom('review_reviewers as rr')
    .innerJoin('users as u', 'u.id', 'rr.user_id')
    .leftJoin('revision_approvals as a', (j) =>
      j.onRef('a.user_id', '=', 'rr.user_id').on('a.revision_id', '=', rev.id),
    )
    .select(['rr.user_id', 'u.display_name', 'a.approved_at', 'a.override', 'a.override_reason'])
    .where('rr.review_id', '=', review.id)
    .orderBy('u.display_name')
    .orderBy('rr.user_id')
    .execute();
  const approvalDetails = await listApprovals(db, rev.id);
  return {
    revision: rev.number,
    reviewers: reviewers.map((r) => ({
      userId: r.user_id,
      displayName: r.display_name,
      approvedAt: iso(r.approved_at),
      override: r.override ?? false,
      overrideReason: r.override_reason ?? null,
    })),
    requiredApprovals: effectiveRequiredApprovals(project),
    approvals: approvalDetails.length,
    approvalDetails,
    approvedWithOverride: approvalDetails.some((a) => a.override),
    approvalMode: project.approval_mode,
    open: review.closed_at === null,
    requestedBy: review.requested_by_label,
    requestedAt: review.requested_at.toISOString(),
  };
}

export async function countApprovals(db: Exec, revisionId: string): Promise<number> {
  const row = await db
    .selectFrom('revision_approvals')
    .select((eb) => eb.fn.countAll<string>().as('n'))
    .where('revision_id', '=', revisionId)
    .executeTakeFirstOrThrow();
  return Number(row.n);
}

/** Unresolved comment threads on the revision and open blocking questions on the spec. */
export async function approvalBlockers(db: Exec, rev: RevisionRow): Promise<ApprovalBlockers> {
  const threads = await db
    .selectFrom('comment_threads')
    .select(['id', 'anchor_kind', 'anchor_key'])
    .where('revision_id', '=', rev.id)
    .where('resolved_at', 'is', null)
    .orderBy('created_at')
    .orderBy('id')
    .execute();
  const questions = await db
    .selectFrom('questions')
    .select('id')
    .where('spec_id', '=', rev.spec_id)
    .where('status', '=', 'open')
    .where('blocking', '=', true)
    .orderBy('asked_at')
    .orderBy('id')
    .execute();
  return {
    openComments: threads.map((t) => ({
      id: t.id,
      anchor: { kind: t.anchor_kind as AnchorKind, key: t.anchor_key },
    })),
    blockingQuestions: questions.map((q) => ({ id: q.id })),
  };
}

export function hasBlockers(b: ApprovalBlockers): boolean {
  return b.openComments.length > 0 || b.blockingQuestions.length > 0;
}

/**
 * APPROVAL_BLOCKED (REQ-1.14) naming every open comment thread and blocking question. In solo
 * mode the hint points to the override with a reason (REQ-1.28); details carry `solo: true`.
 */
export function approvalBlockedError(
  what: string,
  b: ApprovalBlockers,
  mode: ApprovalMode = 'team',
): DomainError {
  const parts: string[] = [];
  if (b.openComments.length) {
    parts.push(
      `unresolved comment${b.openComments.length > 1 ? 's' : ''} ${b.openComments
        .map((c) => `${c.id} (at ${c.anchor.key})`)
        .join(', ')}`,
    );
  }
  if (b.blockingQuestions.length) {
    parts.push(
      `open blocking question${b.blockingQuestions.length > 1 ? 's' : ''} ${b.blockingQuestions
        .map((q) => q.id)
        .join(', ')}`,
    );
  }
  if (mode === 'solo') {
    return new DomainError(
      'APPROVAL_BLOCKED',
      `${what} cannot be approved without override: ${parts.join('; ')}.`,
      {
        hint: 'Solo mode: override with a reason (override.reason) or resolve the open points, then approve again.',
        details: { ...b, solo: true, overrideAllowed: true },
      },
    );
  }
  return new DomainError('APPROVAL_BLOCKED', `${what} cannot be approved: ${parts.join('; ')}.`, {
    hint: 'Resolve the open comment threads and answer the blocking questions, then approve again.',
    details: b,
  });
}
