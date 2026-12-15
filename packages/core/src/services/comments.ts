import type { Transaction } from 'kysely';
import { appendAudit } from '../audit.ts';
import {
  checkVersion,
  inTransaction,
  membershipOf,
  projectFor,
  type ServiceContext,
} from '../context.ts';
import type { Db } from '../db/index.ts';
import type { ActorKind, CommentRow, CommentThreadRow, Database, ProjectRow } from '../db/types.ts';
import { DomainError, validation } from '../errors.ts';
import { specKey } from '../model.ts';
import { can } from '../permissions.ts';
import { commentEditSchema, commentInputSchema } from '../schemas.ts';
import { actorColumns, isActor, validateAnchor } from './anchors.ts';
import { iso, parseInput } from './input.ts';
import type { Anchor } from './review-store.ts';
import { assertNotArchived, loadRevision, loadSpec } from './specs.ts';

export type CommentView = {
  id: string;
  threadId: string;
  parentId: string | null;
  anchor: Anchor;
  body: string;
  author: string;
  authorKind: ActorKind;
  /** User id (humans) or agent id (agents). */
  authorId: string | null;
  createdAt: string;
  editedAt: string | null;
  version: number;
};

export type CommentThreadView = {
  id: string;
  anchor: Anchor;
  resolved: boolean;
  resolvedBy: string | null;
  resolvedAt: string | null;
  comments: CommentView[];
};

export type CommentInput = { anchor?: Anchor; body: string; parentId?: string | null };

type Trx = Transaction<Database>;
type Exec = Db | Trx;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Threads reached through a project are spec threads (anchor kinds of specs). */
const anchorOf = (t: CommentThreadRow): Anchor => ({
  kind: t.anchor_kind as Anchor['kind'],
  key: t.anchor_key,
});

function commentView(c: CommentRow, t: CommentThreadRow): CommentView {
  return {
    id: c.id,
    threadId: c.thread_id,
    parentId: c.parent_id,
    anchor: anchorOf(t),
    body: c.body,
    author: c.author_label,
    authorKind: c.author_kind,
    authorId: c.author_user_id ?? c.author_agent_id,
    createdAt: c.created_at.toISOString(),
    editedAt: iso(c.edited_at),
    version: c.version,
  };
}

function threadView(t: CommentThreadRow, comments: CommentRow[]): CommentThreadView {
  return {
    id: t.id,
    anchor: anchorOf(t),
    resolved: t.resolved_at !== null,
    resolvedBy: t.resolved_by_label,
    resolvedAt: iso(t.resolved_at),
    comments: comments.map((c) => commentView(c, t)),
  };
}

async function threadComments(db: Exec, threadId: string): Promise<CommentRow[]> {
  return db
    .selectFrom('comments')
    .selectAll()
    .where('thread_id', '=', threadId)
    .orderBy('created_at')
    .orderBy('id')
    .execute();
}

/** Audit path of a thread: `<project>/SPEC-n/<revision>`, so spec and revision history include it. */
async function revisionPathOf(db: Exec, project: ProjectRow, revisionId: string): Promise<string> {
  const r = await db
    .selectFrom('spec_revisions as r')
    .innerJoin('specs as s', 's.id', 'r.spec_id')
    .select(['s.number as spec', 'r.number as rev'])
    .where('r.id', '=', revisionId)
    .executeTakeFirstOrThrow();
  return `${project.key}/${specKey(r.spec)}/${r.rev}`;
}

async function loadThread(
  db: Exec,
  project: ProjectRow,
  threadId: string,
  lock = false,
): Promise<CommentThreadRow> {
  const row = UUID.test(threadId)
    ? await db
        .selectFrom('comment_threads')
        .selectAll()
        .where('id', '=', threadId)
        .where('project_id', '=', project.id)
        .$if(lock, (q) => q.forUpdate())
        .executeTakeFirst()
    : undefined;
  if (!row) throw new DomainError('NOT_FOUND', `Comment thread ${threadId} not found`);
  return row;
}

// ---------------------------------------------------------------------------------------------

/** Comment threads of a revision; resolved threads only on request. */
export async function listComments(
  ctx: ServiceContext,
  projectKey: string,
  specKeyStr: string,
  revision: number,
  opts: { includeResolved?: boolean } = {},
): Promise<CommentThreadView[]> {
  const project = await projectFor(ctx, projectKey, 'project.read');
  const spec = await loadSpec(ctx.db, project, specKeyStr);
  const rev = await loadRevision(ctx.db, spec, revision);
  const threads = await ctx.db
    .selectFrom('comment_threads')
    .selectAll()
    .where('revision_id', '=', rev.id)
    .$if(!opts.includeResolved, (q) => q.where('resolved_at', 'is', null))
    .orderBy('created_at')
    .orderBy('id')
    .execute();
  if (!threads.length) return [];
  const comments = await ctx.db
    .selectFrom('comments')
    .selectAll()
    .where(
      'thread_id',
      'in',
      threads.map((t) => t.id),
    )
    .orderBy('created_at')
    .orderBy('id')
    .execute();
  return threads.map((t) =>
    threadView(
      t,
      comments.filter((c) => c.thread_id === t.id),
    ),
  );
}

/**
 * Adds a comment: without `parentId` it opens a new thread at `anchor`; with `parentId` it
 * replies in the parent's thread (the anchor, if given, must match the thread).
 */
export async function addComment(
  ctx: ServiceContext,
  projectKey: string,
  specKeyStr: string,
  revision: number,
  input: CommentInput,
): Promise<CommentView> {
  const data = parseInput(commentInputSchema, input);
  return ctx.db.transaction().execute(async (trx) => {
    const project = await projectFor({ ...ctx, db: trx }, projectKey, 'comment.create');
    const spec = await loadSpec(trx, project, specKeyStr);
    assertNotArchived(spec);
    const rev = await loadRevision(trx, spec, revision);
    let thread: CommentThreadRow;
    let parentId: string | null = null;
    if (data.parentId) {
      const parent = await trx
        .selectFrom('comments as c')
        .innerJoin('comment_threads as t', 't.id', 'c.thread_id')
        .select(['c.id', 'c.thread_id', 'c.parent_id'])
        .where('c.id', '=', data.parentId)
        .where('t.revision_id', '=', rev.id)
        .executeTakeFirst();
      if (!parent) {
        throw new DomainError(
          'NOT_FOUND',
          `Comment ${data.parentId} not found on ${specKey(spec.number)} revision ${rev.number}`,
        );
      }
      thread = await loadThread(trx, project, parent.thread_id, true);
      if (
        data.anchor &&
        (data.anchor.kind !== thread.anchor_kind || data.anchor.key !== thread.anchor_key)
      ) {
        throw validation(`A reply belongs to the thread at ${thread.anchor_key}.`, {
          issues: [{ path: 'anchor', message: 'Must match the anchor of the thread' }],
        });
      }
      if (thread.resolved_at) {
        throw new DomainError('INVALID_TRANSITION', `Comment thread ${thread.id} is resolved.`, {
          hint: 'Reopen the thread before replying, or start a new thread.',
        });
      }
      // Replies form a flat thread: the parent is always the root comment.
      parentId = parent.parent_id ?? parent.id;
    } else {
      if (!data.anchor) {
        throw validation('anchor is required for a new comment thread.', {
          issues: [{ path: 'anchor', message: 'Required' }],
        });
      }
      await validateAnchor(trx, spec, data.anchor, rev.id);
      thread = await trx
        .insertInto('comment_threads')
        .values({
          project_id: project.id,
          revision_id: rev.id,
          anchor_kind: data.anchor.kind,
          anchor_key: data.anchor.key,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
    }
    const row = await trx
      .insertInto('comments')
      .values({
        thread_id: thread.id,
        parent_id: parentId,
        body: data.body,
        ...actorColumns('author', ctx.actor),
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    const view = commentView(row, thread);
    await appendAudit(trx, ctx.actor, {
      projectId: project.id,
      action: 'comment.created',
      objectType: 'comment',
      objectId: `${project.key}/${specKey(spec.number)}/${rev.number}/comments/${row.id}`,
      after: view,
      requestId: ctx.requestId,
    });
    return view;
  });
}

/** The author edits their comment while the thread is unresolved. */
export async function editComment(
  ctx: ServiceContext,
  projectKey: string,
  commentId: string,
  body: string,
  expectedVersion: number | undefined,
): Promise<CommentView> {
  const data = parseInput(commentEditSchema, { body });
  return ctx.db.transaction().execute(async (trx) => {
    const project = await projectFor({ ...ctx, db: trx }, projectKey, 'comment.create');
    const before = UUID.test(commentId)
      ? await trx
          .selectFrom('comments as c')
          .innerJoin('comment_threads as t', 't.id', 'c.thread_id')
          .selectAll('c')
          .where('c.id', '=', commentId)
          .where('t.project_id', '=', project.id)
          .forUpdate()
          .executeTakeFirst()
      : undefined;
    if (!before) throw new DomainError('NOT_FOUND', `Comment ${commentId} not found`);
    const thread = await loadThread(trx, project, before.thread_id, true);
    if (!isActor(ctx.actor, before.author_kind, before.author_user_id, before.author_agent_id)) {
      throw new DomainError('FORBIDDEN', 'Only the author can edit a comment.', {
        hint: 'Reply to the comment instead.',
      });
    }
    if (thread.resolved_at) {
      throw new DomainError('INVALID_TRANSITION', `Comment thread ${thread.id} is resolved.`, {
        hint: 'Comments of a resolved thread can no longer be edited; reopen the thread first.',
      });
    }
    checkVersion(before.version, expectedVersion, `Comment ${before.id}`);
    const after = await trx
      .updateTable('comments')
      .set({ body: data.body, edited_at: new Date(), version: before.version + 1 })
      .where('id', '=', before.id)
      .returningAll()
      .executeTakeFirstOrThrow();
    const view = commentView(after, thread);
    await appendAudit(trx, ctx.actor, {
      projectId: project.id,
      action: 'comment.edited',
      objectType: 'comment',
      objectId: `${await revisionPathOf(trx, project, thread.revision_id!)}/comments/${after.id}`,
      before: commentView(before, thread),
      after: view,
      requestId: ctx.requestId,
    });
    return view;
  });
}

/**
 * Resolves or reopens a thread: the author of its first comment, the revision author or a
 * maintainer+. Agents only for threads they opened themselves.
 */
export async function resolveThread(
  ctx: ServiceContext,
  projectKey: string,
  threadId: string,
  resolved: boolean,
): Promise<CommentThreadView> {
  if (typeof resolved !== 'boolean') throw validation('resolved must be true or false.');
  return inTransaction(ctx.db, async (trx) => {
    const project = await projectFor({ ...ctx, db: trx }, projectKey, 'comment.create');
    const thread = await loadThread(trx, project, threadId, true);
    const comments = await threadComments(trx, thread.id);
    const root = comments.find((c) => c.parent_id === null) ?? comments[0]!;
    const a = ctx.actor;
    let allowed = isActor(a, root.author_kind, root.author_user_id, root.author_agent_id);
    if (!allowed && a.kind === 'human') {
      const rev = await trx
        .selectFrom('spec_revisions')
        .select('author_user_id')
        .where('id', '=', thread.revision_id!)
        .executeTakeFirstOrThrow();
      const m = await membershipOf(trx, a, project.id);
      allowed = rev.author_user_id === a.userId || can(a, 'comment.moderate', m);
    }
    if (!allowed) {
      throw new DomainError(
        'FORBIDDEN',
        `You may not ${resolved ? 'resolve' : 'reopen'} comment thread ${thread.id}.`,
        {
          hint:
            a.kind === 'agent'
              ? 'Agents may only resolve threads they opened. Reply to the thread instead.'
              : 'Only the author of the first comment, the revision author or a maintainer can do this.',
        },
      );
    }
    if ((thread.resolved_at !== null) === resolved) {
      throw new DomainError(
        'INVALID_TRANSITION',
        `Comment thread ${thread.id} is already ${resolved ? 'resolved' : 'open'}.`,
      );
    }
    const after = await trx
      .updateTable('comment_threads')
      .set(
        resolved
          ? {
              resolved_at: new Date(),
              resolved_by_label: a.displayName,
              resolved_by_user_id: a.kind === 'human' ? a.userId : null,
              resolved_by_agent_id: a.kind === 'agent' ? a.agentId : null,
            }
          : {
              resolved_at: null,
              resolved_by_label: null,
              resolved_by_user_id: null,
              resolved_by_agent_id: null,
            },
      )
      .where('id', '=', thread.id)
      .returningAll()
      .executeTakeFirstOrThrow();
    const view = threadView(after, comments);
    await appendAudit(trx, ctx.actor, {
      projectId: project.id,
      action: resolved ? 'comment.thread_resolved' : 'comment.thread_reopened',
      objectType: 'comment_thread',
      objectId: `${await revisionPathOf(trx, project, thread.revision_id!)}/threads/${thread.id}`,
      before: threadView(thread, comments),
      after: view,
      requestId: ctx.requestId,
    });
    return view;
  });
}
