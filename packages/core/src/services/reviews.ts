import { appendAudit } from '../audit.ts';
import { projectFor, type ServiceContext } from '../context.ts';
import { DomainError } from '../errors.ts';
import { specKey } from '../model.ts';
import { reviewersSchema } from '../schemas.ts';
import { parseInput } from './input.ts';
import {
  buildReviewView,
  defaultReviewersFor,
  setReviewers,
  type ReviewView,
} from './review-store.ts';
import { loadRevision, loadSpec, withRevision } from './specs.ts';

export type {
  Anchor,
  ApprovalView,
  ReviewView,
  ReviewerView,
  ApprovalBlockers,
} from './review-store.ts';

export type MyReviewItem = {
  project: string;
  spec: string;
  revision: number;
  title: string;
  requestedBy: string;
  requestedAt: string;
  approvals: number;
  requiredApprovals: number;
  approvedByMe: boolean;
};

/**
 * Requests a review of a revision in review (REQ-1.13). Re-requesting replaces the reviewers
 * of the open request. Reviewers are human members with role contributor or higher. Without
 * reviewers the project's default reviewers are requested (REQ-1.32).
 */
export async function requestReview(
  ctx: ServiceContext,
  projectKey: string,
  specKeyStr: string,
  revision: number,
  reviewers: string[],
): Promise<ReviewView> {
  const named = reviewers.length === 0 ? [] : parseInput(reviewersSchema, reviewers);
  return withRevision(ctx, projectKey, specKeyStr, revision, 'review.request', async (w) => {
    if (w.rev.status !== 'in_review') {
      throw new DomainError(
        'INVALID_TRANSITION',
        `Cannot request a review of ${specKey(w.spec.number)} revision ${w.rev.number}: status is ${w.rev.status}, expected in_review.`,
        {
          hint:
            w.rev.status === 'draft'
              ? 'Submit the revision for review first (reviewers can be named on submit).'
              : 'Only revisions in review can be reviewed; create a new draft instead.',
        },
      );
    }
    const defaults = named.length === 0;
    const ids = defaults ? await defaultReviewersFor(w.trx, w.project, w.rev) : named;
    if (ids.length === 0) {
      throw new DomainError('VALIDATION_FAILED', 'reviewers: name at least one reviewer.', {
        hint: 'The project has no default reviewers. Name human reviewers (user ids of members with role contributor or higher), or ask a project admin to set default reviewers.',
        details: { issues: [{ path: 'reviewers', message: 'required' }] },
      });
    }
    const before = await buildReviewView(w.trx, w.project, w.rev);
    await setReviewers(ctx, w.trx, w.project, w.rev, ids);
    const after = (await buildReviewView(w.trx, w.project, w.rev))!;
    await appendAudit(w.trx, ctx.actor, {
      projectId: w.project.id,
      action: 'review.requested',
      objectType: 'spec_revision',
      objectId: `${w.project.key}/${specKey(w.spec.number)}/${w.rev.number}`,
      before: before ?? undefined,
      after: defaults ? { ...after, defaultReviewers: true } : after,
      requestId: ctx.requestId,
    });
    return after;
  });
}

/** Latest review request of the revision (open or closed), null if none was requested. */
export async function getReview(
  ctx: ServiceContext,
  projectKey: string,
  specKeyStr: string,
  revision: number,
): Promise<ReviewView | null> {
  const project = await projectFor(ctx, projectKey, 'project.read');
  const spec = await loadSpec(ctx.db, project, specKeyStr);
  const rev = await loadRevision(ctx.db, spec, revision);
  return buildReviewView(ctx.db, project, rev);
}

/**
 * Open review requests naming the calling human as reviewer, in projects they are still a
 * member of, for revisions still in review. Agents are never reviewers (empty list).
 */
export async function listMyReviews(ctx: ServiceContext): Promise<MyReviewItem[]> {
  const a = ctx.actor;
  if (a.kind !== 'human') return [];
  const rows = await ctx.db
    .selectFrom('review_reviewers as rr')
    .innerJoin('review_requests as rq', 'rq.id', 'rr.review_id')
    .innerJoin('spec_revisions as r', 'r.id', 'rq.revision_id')
    .innerJoin('specs as s', 's.id', 'r.spec_id')
    .innerJoin('projects as p', 'p.id', 's.project_id')
    .innerJoin('project_members as m', (j) =>
      j.onRef('m.project_id', '=', 'p.id').on('m.user_id', '=', a.userId),
    )
    .leftJoin('revision_approvals as ap', (j) =>
      j.onRef('ap.revision_id', '=', 'r.id').on('ap.user_id', '=', a.userId),
    )
    .select((eb) => [
      'p.key as projectKey',
      'p.required_approvals',
      'p.approval_mode',
      's.number as specNumber',
      's.title as specTitle',
      'r.number as revision',
      'rq.requested_by_label',
      'rq.requested_at',
      'ap.approved_at',
      eb
        .selectFrom('revision_approvals as c')
        .select((e2) => e2.fn.countAll<string>().as('n'))
        .whereRef('c.revision_id', '=', 'r.id')
        .as('approvals'),
    ])
    .where('rr.user_id', '=', a.userId)
    .where('rq.closed_at', 'is', null)
    .where('r.status', '=', 'in_review')
    .where('s.archived_at', 'is', null)
    .orderBy('rq.requested_at', 'desc')
    .execute();
  return rows.map((r) => ({
    project: r.projectKey,
    spec: specKey(r.specNumber),
    revision: r.revision,
    title: r.specTitle,
    requestedBy: r.requested_by_label,
    requestedAt: r.requested_at.toISOString(),
    approvals: Number(r.approvals ?? 0),
    requiredApprovals: r.approval_mode === 'solo' ? 1 : r.required_approvals,
    approvedByMe: r.approved_at !== null,
  }));
}
