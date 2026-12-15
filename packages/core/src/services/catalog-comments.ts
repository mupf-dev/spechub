import type { Transaction } from 'kysely';
import type { z } from 'zod';
import { appendAudit } from '../audit.ts';
import { catalogCommentInputSchema } from '../catalog-schemas.ts';
import { checkVersion, inTransaction, type ServiceContext } from '../context.ts';
import type { Db } from '../db/index.ts';
import type {
  ActorKind,
  CatalogAnchorKind,
  CatalogRevisionRow,
  CatalogRow,
  CommentRow,
  CommentThreadRow,
  Database,
} from '../db/types.ts';
import { DomainError, validation } from '../errors.ts';
import { canCatalog } from '../permissions.ts';
import { commentEditSchema } from '../schemas.ts';
import { actorColumns, isActor } from './anchors.ts';
import {
  assertCatalogPermission,
  catalogFor,
  catalogRevisionObjectId,
  loadCatalogRevision,
} from './catalogs.ts';
import { iso, parseInput } from './input.ts';

/**
 * Comment threads on catalog revisions (contract phase 7): the phase 3 comment tables with the
 * target `catalog_revision` and anchors catalog, group, control. Same rules as on spec
 * revisions; compliance managers act as maintainers. Unresolved threads block the approval.
 */
export type CatalogAnchor = { kind: CatalogAnchorKind; key: string };

export type CatalogCommentView = {
  id: string;
  threadId: string;
  parentId: string | null;
  anchor: CatalogAnchor;
  body: string;
  author: string;
  authorKind: ActorKind;
  authorId: string | null;
  createdAt: string;
  editedAt: string | null;
  version: number;
};

export type CatalogCommentThreadView = {
  id: string;
  catalog: string;
  revision: number;
  anchor: CatalogAnchor;
  resolved: boolean;
  resolvedBy: string | null;
  resolvedAt: string | null;
  comments: CatalogCommentView[];
};

export type CatalogCommentInput = z.input<typeof catalogCommentInputSchema>;

type Trx = Transaction<Database>;
type Exec = Db | Trx;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const anchorOf = (t: CommentThreadRow): CatalogAnchor => ({
  kind: t.anchor_kind as CatalogAnchorKind,
  key: t.anchor_key,
});

function commentView(c: CommentRow, t: CommentThreadRow): CatalogCommentView {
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

function threadView(
  catalog: CatalogRow,
  rev: CatalogRevisionRow,
  t: CommentThreadRow,
  comments: CommentRow[],
): CatalogCommentThreadView {
  return {
    id: t.id,
    catalog: catalog.key,
    revision: rev.number,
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

/** A thread on any revision of the catalog, with its revision. */
async function loadThread(
  db: Exec,
  catalog: CatalogRow,
  threadId: string,
  lock = false,
): Promise<{ thread: CommentThreadRow; rev: CatalogRevisionRow }> {
  const row = UUID.test(threadId)
    ? await db
        .selectFrom('comment_threads as t')
        .innerJoin('catalog_revisions as r', 'r.id', 't.catalog_revision_id')
        .selectAll('t')
        .select('r.number as rev_number')
        .where('t.id', '=', threadId)
        .where('r.catalog_id', '=', catalog.id)
        .$if(lock, (q) => q.forUpdate('t'))
        .executeTakeFirst()
    : undefined;
  if (!row) throw new DomainError('NOT_FOUND', `Comment thread ${threadId} not found`);
  const { rev_number, ...thread } = row;
  return { thread, rev: await loadCatalogRevision(db, catalog, rev_number) };
}

async function validateCatalogAnchor(
  db: Exec,
  catalog: CatalogRow,
  rev: CatalogRevisionRow,
  anchor: { kind: CatalogAnchorKind; key?: string | undefined },
): Promise<CatalogAnchor> {
  if (anchor.kind === 'catalog') return { kind: 'catalog', key: catalog.key };
  const key = anchor.key!;
  const found =
    anchor.kind === 'group'
      ? await db
          .selectFrom('catalog_groups')
          .select('id')
          .where('revision_id', '=', rev.id)
          .where('group_id', '=', key)
          .executeTakeFirst()
      : await db
          .selectFrom('catalog_controls')
          .select('id')
          .where('revision_id', '=', rev.id)
          .where('control_id', '=', key)
          .executeTakeFirst();
  if (!found) {
    throw validation(`${key} does not exist in ${catalog.key} revision ${rev.number}.`, {
      issues: [{ path: 'anchor.key', message: `Unknown ${anchor.kind}` }],
    });
  }
  return { kind: anchor.kind, key };
}

/** Comment threads of a catalog revision; resolved ones only on request. */
export async function listCatalogComments(
  ctx: ServiceContext,
  key: string,
  revision: number,
  opts: { includeResolved?: boolean } = {},
): Promise<CatalogCommentThreadView[]> {
  const { catalog } = await catalogFor(ctx, key, 'catalog.read');
  const rev = await loadCatalogRevision(ctx.db, catalog, revision);
  const threads = await ctx.db
    .selectFrom('comment_threads')
    .selectAll()
    .where('catalog_revision_id', '=', rev.id)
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
      catalog,
      rev,
      t,
      comments.filter((c) => c.thread_id === t.id),
    ),
  );
}

/** New thread at `anchor`, or a reply with `parentId`. Compliance managers and `propose` agents. */
export async function addCatalogComment(
  ctx: ServiceContext,
  key: string,
  revision: number,
  input: CatalogCommentInput,
): Promise<CatalogCommentView> {
  const data = parseInput(catalogCommentInputSchema, input);
  return inTransaction(ctx.db, async (trx) => {
    const { catalog } = await catalogFor({ ...ctx, db: trx }, key, 'catalog.comment');
    const rev = await loadCatalogRevision(trx, catalog, revision);
    let thread: CommentThreadRow;
    let parentId: string | null = null;
    if (data.parentId) {
      const parent = await trx
        .selectFrom('comments as c')
        .innerJoin('comment_threads as t', 't.id', 'c.thread_id')
        .select(['c.id', 'c.thread_id', 'c.parent_id'])
        .where('c.id', '=', data.parentId)
        .where('t.catalog_revision_id', '=', rev.id)
        .executeTakeFirst();
      if (!parent) {
        throw new DomainError(
          'NOT_FOUND',
          `Comment ${data.parentId} not found on ${key} revision ${rev.number}`,
        );
      }
      thread = (await loadThread(trx, catalog, parent.thread_id, true)).thread;
      if (thread.resolved_at) {
        throw new DomainError('INVALID_TRANSITION', `Comment thread ${thread.id} is resolved.`, {
          hint: 'Reopen the thread before replying, or start a new thread.',
        });
      }
      parentId = parent.parent_id ?? parent.id;
    } else {
      if (!data.anchor) {
        throw validation('anchor is required for a new comment thread.', {
          issues: [{ path: 'anchor', message: 'Required' }],
        });
      }
      const anchor = await validateCatalogAnchor(trx, catalog, rev, data.anchor);
      thread = await trx
        .insertInto('comment_threads')
        .values({
          project_id: null,
          revision_id: null,
          catalog_revision_id: rev.id,
          anchor_kind: anchor.kind,
          anchor_key: anchor.key,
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
      projectId: null,
      action: 'comment.created',
      objectType: 'comment',
      objectId: `${catalogRevisionObjectId(key, rev.number)}/comments/${row.id}`,
      after: view,
      requestId: ctx.requestId,
    });
    return view;
  });
}

/** The author edits their comment while the thread is open. */
export async function editCatalogComment(
  ctx: ServiceContext,
  key: string,
  commentId: string,
  body: string,
  expectedVersion: number | undefined,
): Promise<CatalogCommentView> {
  const data = parseInput(commentEditSchema, { body });
  return inTransaction(ctx.db, async (trx) => {
    const { catalog } = await catalogFor({ ...ctx, db: trx }, key, 'catalog.comment');
    const before = UUID.test(commentId)
      ? await trx
          .selectFrom('comments as c')
          .innerJoin('comment_threads as t', 't.id', 'c.thread_id')
          .innerJoin('catalog_revisions as r', 'r.id', 't.catalog_revision_id')
          .selectAll('c')
          .where('c.id', '=', commentId)
          .where('r.catalog_id', '=', catalog.id)
          .forUpdate('c')
          .executeTakeFirst()
      : undefined;
    if (!before) throw new DomainError('NOT_FOUND', `Comment ${commentId} not found`);
    const { thread, rev } = await loadThread(trx, catalog, before.thread_id, true);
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
      projectId: null,
      action: 'comment.edited',
      objectType: 'comment',
      objectId: `${catalogRevisionObjectId(key, rev.number)}/comments/${after.id}`,
      before: commentView(before, thread),
      after: view,
      requestId: ctx.requestId,
    });
    return view;
  });
}

/**
 * Resolves or reopens a thread: the author of its first comment, the revision author or a
 * compliance manager. Agents only threads they opened.
 */
export async function resolveCatalogThread(
  ctx: ServiceContext,
  key: string,
  threadId: string,
  resolved: boolean,
): Promise<CatalogCommentThreadView> {
  if (typeof resolved !== 'boolean') throw validation('resolved must be true or false.');
  return inTransaction(ctx.db, async (trx) => {
    const tctx = { ...ctx, db: trx };
    const { catalog, standing } = await catalogFor(tctx, key, 'catalog.read');
    const { thread, rev } = await loadThread(trx, catalog, threadId, true);
    const comments = await threadComments(trx, thread.id);
    const root = comments.find((c) => c.parent_id === null) ?? comments[0]!;
    const a = ctx.actor;
    let allowed = isActor(a, root.author_kind, root.author_user_id, root.author_agent_id);
    if (!allowed && a.kind === 'human') {
      allowed =
        (rev.author_kind === 'human' && rev.author_user_id === a.userId) ||
        canCatalog(a, 'catalog.moderate', standing);
    }
    if (!allowed) {
      if (a.kind === 'agent' && !standing.agentScope) {
        await assertCatalogPermission(tctx, 'catalog.comment', catalog);
      }
      throw new DomainError(
        'FORBIDDEN',
        `You may not ${resolved ? 'resolve' : 'reopen'} comment thread ${thread.id}.`,
        {
          hint:
            a.kind === 'agent'
              ? 'Agents may only resolve threads they opened. Reply to the thread instead.'
              : 'Only the author of the first comment, the revision author or a compliance manager can do this.',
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
    const view = threadView(catalog, rev, after, comments);
    await appendAudit(trx, ctx.actor, {
      projectId: null,
      action: resolved ? 'comment.thread_resolved' : 'comment.thread_reopened',
      objectType: 'comment_thread',
      objectId: `${catalogRevisionObjectId(key, rev.number)}/threads/${thread.id}`,
      before: threadView(catalog, rev, thread, comments),
      after: view,
      requestId: ctx.requestId,
    });
    return view;
  });
}
