import { createContext, useContext, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import type {
  CatalogAnchor,
  CatalogCommentThreadView,
  CatalogCommentView,
  CatalogRevisionSummary,
} from '../../api/catalog-types';
import { ActorBadge } from '../../components/audit';
import { ConflictOrError, ErrorBox, Markdown } from '../../components/common';
import { formatDate, t } from '../../i18n';
import { commentDomId, threadDomId } from '../../lib/anchors';
import {
  canEditCatalogComment,
  canResolveCatalogThread,
  catalogAnchorDomId,
  catalogAnchorKey,
} from '../../lib/catalogs';

/**
 * Comments on a catalog revision (REQ-2.2): threads anchored at the catalog, a group or a
 * control. Same look and rules as the spec comments; compliance managers act as maintainers.
 */
export type CatalogCommentsState = {
  catalog: string;
  revision: Pick<CatalogRevisionSummary, 'number' | 'authorKind' | 'authorId'>;
  meId: string | undefined;
  /** Compliance manager: may comment and resolve any thread. */
  cm: boolean;
  byAnchor: Map<string, CatalogCommentThreadView[]>;
  showResolved: boolean;
  composing: string | null;
  setComposing: (k: string | null) => void;
};

const Ctx = createContext<CatalogCommentsState | null>(null);
export const CatalogCommentsProvider = Ctx.Provider;
const useState_ = () => useContext(Ctx);

export const catalogCommentsKey = (catalog: string, n: number) => ['catalogComments', catalog, n];

/** Label of an anchor in texts: „Katalog“ or the group/control ID. */
export const catalogAnchorLabel = (a: CatalogAnchor) =>
  a.kind === 'catalog' ? t('catalog.anchor.catalog') : a.key;

const openCount = (threads: CatalogCommentThreadView[] | undefined) =>
  (threads ?? []).filter((th) => !th.resolved).length;

/** Open thread count of an anchor (for badges in the tree). */
export function useOpenThreads(anchor: CatalogAnchor): number {
  const s = useState_();
  return s ? openCount(s.byAnchor.get(catalogAnchorKey(anchor))) : 0;
}

/** Marker button: open thread count; opens the composer for compliance managers. */
export function CatalogCommentMarker({ anchor }: { anchor: CatalogAnchor }) {
  const s = useState_();
  if (!s) return null;
  const k = catalogAnchorKey(anchor);
  const n = openCount(s.byAnchor.get(k));
  if (!s.cm && n === 0) return null;
  const label = t('comments.markerTitle', { anchor: catalogAnchorLabel(anchor), n });
  return (
    <button
      type="button"
      className={`ghost comment-marker${n > 0 ? ' has-open' : ''}`}
      title={label}
      aria-label={label}
      aria-expanded={s.composing === k}
      disabled={!s.cm}
      onClick={() => s.setComposing(s.composing === k ? null : k)}
    >
      {n > 0 ? t('comments.count', { n }) : t('comments.add')}
    </button>
  );
}

/** Threads at one anchor plus the composer when open. */
export function CatalogAnchorThreads({ anchor }: { anchor: CatalogAnchor }) {
  const s = useState_();
  if (!s) return null;
  const k = catalogAnchorKey(anchor);
  const all = s.byAnchor.get(k) ?? [];
  const threads = s.showResolved ? all : all.filter((th) => !th.resolved);
  const composing = s.composing === k;
  if (!threads.length && !composing) return null;
  return (
    <div className="threads">
      {threads.map((th) => (
        <Thread key={th.id} s={s} thread={th} />
      ))}
      {composing && (
        <CommentForm
          s={s}
          label={t('comments.addAt', { anchor: catalogAnchorLabel(anchor) })}
          onCancel={() => s.setComposing(null)}
          submit={(body) =>
            api.addCatalogComment(s.catalog, s.revision.number, {
              anchor: anchor.kind === 'catalog' ? { kind: 'catalog', key: '' } : anchor,
              body,
            })
          }
          onDone={() => {
            s.setComposing(null);
            document.getElementById(catalogAnchorDomId(anchor))?.focus();
          }}
        />
      )}
    </div>
  );
}

function Thread({ s, thread }: { s: CatalogCommentsState; thread: CatalogCommentThreadView }) {
  const qc = useQueryClient();
  const [replying, setReplying] = useState(false);
  const resolve = useMutation({
    mutationFn: (resolved: boolean) => api.resolveCatalogThread(s.catalog, thread.id, resolved),
    onSuccess: () =>
      qc.invalidateQueries({ queryKey: catalogCommentsKey(s.catalog, s.revision.number) }),
  });
  const root = thread.comments.find((c) => c.parentId === null) ?? thread.comments[0];
  const mayResolve = canResolveCatalogThread(thread, s.meId, s.cm, s.revision);
  return (
    <section
      className={`thread${thread.resolved ? ' resolved' : ''}`}
      id={threadDomId(thread.id)}
      tabIndex={-1}
      aria-label={t('comments.thread', { anchor: catalogAnchorLabel(thread.anchor) })}
    >
      {thread.comments.map((c) => (
        <Comment key={c.id} s={s} c={c} thread={thread} />
      ))}
      {thread.resolved && (
        <p className="muted small">
          {t('comments.resolvedBy', {
            who: thread.resolvedBy ?? '–',
            date: formatDate(thread.resolvedAt),
          })}
        </p>
      )}
      <div className="actions small">
        {!thread.resolved && s.cm && root && (
          <button
            type="button"
            className="ghost"
            aria-expanded={replying}
            onClick={() => setReplying((r) => !r)}
          >
            {t('comments.reply')}
          </button>
        )}
        {mayResolve && (
          <button
            type="button"
            className="ghost"
            disabled={resolve.isPending}
            onClick={() => resolve.mutate(!thread.resolved)}
          >
            {thread.resolved ? t('comments.reopen') : t('comments.resolve')}
          </button>
        )}
      </div>
      <ErrorBox error={resolve.error} />
      {replying && root && (
        <CommentForm
          s={s}
          label={t('comments.replyTo', { who: root.author })}
          onCancel={() => setReplying(false)}
          submit={(body) =>
            api.addCatalogComment(s.catalog, s.revision.number, { body, parentId: root.id })
          }
          onDone={() => setReplying(false)}
        />
      )}
    </section>
  );
}

function Comment({
  s,
  c,
  thread,
}: {
  s: CatalogCommentsState;
  c: CatalogCommentView;
  thread: CatalogCommentThreadView;
}) {
  const [editing, setEditing] = useState(false);
  return (
    <article className="comment" id={commentDomId(c.id)} tabIndex={-1}>
      <header className="small">
        <strong>{c.author}</strong> <ActorBadge kind={c.authorKind} />
        <span className="muted"> · {formatDate(c.createdAt)}</span>
        {c.editedAt && (
          <span className="muted"> · {t('comments.edited', { date: formatDate(c.editedAt) })}</span>
        )}
        {!editing && canEditCatalogComment(c, thread, s.meId) && (
          <button type="button" className="ghost small" onClick={() => setEditing(true)}>
            {t('comments.edit')}
          </button>
        )}
      </header>
      {editing ? (
        <CommentForm
          s={s}
          label={t('comments.edit')}
          initial={c.body}
          onCancel={() => setEditing(false)}
          submit={(body) => api.editCatalogComment(s.catalog, c.id, body, c.version)}
          onDone={() => setEditing(false)}
        />
      ) : (
        <Markdown source={c.body} />
      )}
    </article>
  );
}

function CommentForm({
  s,
  label,
  initial = '',
  submit,
  onCancel,
  onDone,
}: {
  s: CatalogCommentsState;
  label: string;
  initial?: string;
  submit: (body: string) => Promise<unknown>;
  onCancel: () => void;
  onDone: () => void;
}) {
  const qc = useQueryClient();
  const [body, setBody] = useState(initial);
  const key = catalogCommentsKey(s.catalog, s.revision.number);
  const send = useMutation({
    mutationFn: () => submit(body.trim()),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: key });
      onDone();
    },
  });
  const go = () => body.trim() && !send.isPending && send.mutate();
  return (
    <form
      className="comment-form"
      onSubmit={(e) => {
        e.preventDefault();
        go();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          onCancel();
        }
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          go();
        }
      }}
    >
      <label className="small">
        {label}
        <textarea
          value={body}
          onChange={(e) => setBody(e.target.value)}
          rows={3}
          maxLength={20000}
          placeholder={t('comments.placeholder')}
          autoFocus
          required
        />
      </label>
      <div className="actions">
        <button type="submit" className="primary" disabled={!body.trim() || send.isPending}>
          {t(initial ? 'common.save' : 'comments.send')}
        </button>
        <button type="button" onClick={onCancel}>
          {t('common.cancel')}
        </button>
      </div>
      <ConflictOrError
        error={send.error}
        message={t('comments.conflict')}
        onReload={() => {
          send.reset();
          void qc.invalidateQueries({ queryKey: key });
          onCancel();
        }}
      />
    </form>
  );
}
