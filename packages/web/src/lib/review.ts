import { ApiError } from '../api/client';
import type {
  Anchor,
  AnchorKind,
  ApprovalView,
  CommentThreadView,
  CommentView,
  Me,
  MemberView,
  ProjectRole,
  ProjectView,
} from '../api/types';

export type GateReasons = {
  openComments: { id: string; anchor: Anchor | null }[];
  blockingQuestions: { id: string }[];
};

const KINDS: AnchorKind[] = ['section', 'requirement', 'criterion'];

function asAnchor(v: unknown): Anchor | null {
  if (!v || typeof v !== 'object') return null;
  const { kind, key } = v as { kind?: unknown; key?: unknown };
  return typeof key === 'string' && KINDS.includes(kind as AnchorKind)
    ? { kind: kind as AnchorKind, key }
    : null;
}

function ids<T>(v: unknown, map: (o: Record<string, unknown>, id: string) => T): T[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((x: unknown) => {
    if (typeof x === 'string') return [map({}, x)];
    if (x && typeof x === 'object') {
      const id = (x as { id?: unknown }).id;
      if (typeof id === 'string' || typeof id === 'number')
        return [map(x as Record<string, unknown>, String(id))];
    }
    return [];
  });
}

/**
 * Gate reasons from an `APPROVAL_BLOCKED` problem (REQ-1.14); `null` for any other error.
 * Tolerates missing or partial `details`.
 */
export function gateReasons(err: unknown): GateReasons | null {
  if (!(err instanceof ApiError) || err.problem.code !== 'APPROVAL_BLOCKED') return null;
  const d = (err.problem.details ?? {}) as { openComments?: unknown; blockingQuestions?: unknown };
  return {
    openComments: ids(d.openComments, (o, id) => ({ id, anchor: asAnchor(o.anchor) })),
    blockingQuestions: ids(d.blockingQuestions, (_o, id) => ({ id })),
  };
}

/** Solo mode of a project (REQ-1.28); projects from older servers count as team mode. */
export const isSolo = (p: Pick<ProjectView, 'approvalMode'> | null | undefined) =>
  p?.approvalMode === 'solo';

/**
 * Whether an `APPROVAL_BLOCKED` may be overridden with a reason: solo mode (REQ-1.28). Uses
 * `details.overrideAllowed` from the server, falling back to the project's mode.
 */
export function canOverride(err: unknown, project?: Pick<ProjectView, 'approvalMode'>): boolean {
  if (!(err instanceof ApiError) || err.problem.code !== 'APPROVAL_BLOCKED') return false;
  const d = (err.problem.details ?? {}) as { overrideAllowed?: unknown; solo?: unknown };
  return d.overrideAllowed === true || d.solo === true || isSolo(project);
}

export const MAX_OVERRIDE_REASON = 2000;

/** Override reason as sent to the server, or null if it is empty or too long. */
export function overrideReason(text: string): string | null {
  const r = text.trim();
  return r && r.length <= MAX_OVERRIDE_REASON ? r : null;
}

/** Approvals of a revision that overrode open points in solo mode (ADR-20). */
export const overrides = (approvals: ApprovalView[] | undefined) =>
  (approvals ?? []).filter((a) => a.override);

/** Reviewers must be humans with role ≥ contributor (members are human users). */
export const eligibleReviewers = (members: MemberView[]) =>
  members.filter((m) => m.role !== 'reader');

export const isContributor = (r: ProjectRole | null | undefined) =>
  r === 'admin' || r === 'maintainer' || r === 'contributor';
export const isMaintainerRole = (r: ProjectRole | null | undefined) =>
  r === 'admin' || r === 'maintainer';

/** Whether `who` (an id or display name as delivered by the server) is the signed-in user. */
export const isMe = (me: Me | undefined, who: string | null | undefined, id?: string | null) =>
  !!me && (id ? id === me.id : !!who && (who === me.id || who === me.displayName));

export const isOwnComment = (c: CommentView, me: Me | undefined) => isMe(me, c.author, c.authorId);

/** Comment edit: own comment while the thread is unresolved. */
export const canEditComment = (c: CommentView, th: CommentThreadView, me: Me | undefined) =>
  !th.resolved && isOwnComment(c, me);

/** Resolve/reopen: author of the root comment, revision author or maintainer+. */
export function canResolveThread(
  th: CommentThreadView,
  me: Me | undefined,
  role: ProjectRole | null | undefined,
  revisionAuthor: string,
): boolean {
  if (isMaintainerRole(role)) return true;
  if (!isContributor(role)) return false;
  const root = th.comments[0];
  return (!!root && isOwnComment(root, me)) || isMe(me, revisionAuthor);
}
