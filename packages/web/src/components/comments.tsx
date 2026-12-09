import { createContext, useContext, useState, type ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import type {
  Anchor,
  CommentThreadView,
  CommentView,
  Me,
  ProjectRole,
  TextSection,
} from '../api/types';
import { formatDate, t } from '../i18n';
import {
  anchorDomId,
  anchorKey,
  commentDomId,
  openThreadCount,
  threadDomId,
  visibleThreads,
} from '../lib/anchors';
import { canEditComment, canResolveThread, isContributor } from '../lib/review';
import { actorKindLabel } from './audit';
import { ConflictOrError, ErrorBox, Markdown } from './common';

/** Everything the inline comment UI of one revision needs; provided by the spec page. */
export type CommentsState = {
  project: string;
  spec: string;
  revision: number;
  revisionAuthor: string;
  me: Me | undefined;
  role: ProjectRole | null | undefined;
  byAnchor: Map<string, CommentThreadView[]>;
  showResolved: boolean;
  /** Anchor key whose composer is open. */
  composing: string | null;
  setComposing: (k: string | null) => void;
};

const Ctx = createContext<CommentsState | null>(null);

export function CommentsProvider({
  value,
  children,
}: {
  value: CommentsState;
  children: ReactNode;
}) {
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

const useComments = () => useContext(Ctx);

/** Display label of an anchor: section title or the requirement/criterion key. */
export const anchorLabel = (a: Anchor) =>
  a.kind === 'section' ? t(`section.${a.key as TextSection}` as const) : a.key;

const commentsKey = (s: CommentsState) => ['comments', s.project, s.spec, s.revision];

/** Marker in an anchor heading: open thread count; opens the composer. */
export function CommentMarker({ anchor }: { anchor: Anchor }) {
  const s = useComments();
  if (!s) return null;
  const k = anchorKey(anchor);
  const n = openThreadCount(s.byAnchor.get(k));
  const label = anchorLabel(anchor);
  const writable = isContributor(s.role);
  if (!writable && n === 0) return null;
  return (
    <button
      type="button"
      className={`ghost comment-marker${n > 0 ? ' has-open' : ''}`}
      title={t('comments.markerTitle', { anchor: label, n })}
      aria-label={t('comments.markerTitle', { anchor: label, n })}
      aria-expanded={s.composing === k}
      disabled={!writable}
      onClick={() => s.setComposing(s.composing === k ? null : k)}
    >
      {n > 0 ? t('comments.count', { n }) : t('comments.add')}
    </button>
  );
}

/** Threads at one anchor plus the composer when open. */
export function AnchorThreads({ anchor }: { anchor: Anchor }) {
  const s = useComments();
  if (!s) return null;
  const k = anchorKey(anchor);
  const threads = visibleThreads(s.byAnchor.get(k) ?? [], s.showResolved);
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
          label={t('comments.addAt', { anchor: anchorLabel(anchor) })}
          onCancel={() => s.setComposing(null)}
          submit={(body) => api.addComment(s.project, s.spec, s.revision, { anchor, body })}
          onDone={() => {
            s.setComposing(null);
            document.getElementById(anchorDomId(anchor))?.focus();
          }}
        />
      )}
    </div>
  );
}

function Thread({ s, thread }: { s: CommentsState; thread: CommentThreadView }) {
  const qc = useQueryClient();
  const [replying, setReplying] = useState(false);
  const resolve = useMutation({
    mutationFn: (resolved: boolean) => api.resolveThread(s.project, thread.id, resolved),
    onSuccess: () => qc.invalidateQueries({ queryKey: commentsKey(s) }),
  });
  const root = thread.comments[0];
  const mayResolve = canResolveThread(thread, s.me, s.role, s.revisionAuthor);
  return (
    <section
      className={`thread${thread.resolved ? ' resolved' : ''}`}
      id={threadDomId(thread.id)}
      tabIndex={-1}
      aria-label={t('comments.thread', { anchor: anchorLabel(thread.anchor) })}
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
        {!thread.resolved && isContributor(s.role) && root && (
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
            api.addComment(s.project, s.spec, s.revision, {
              anchor: thread.anchor,
              body,
              parentId: root.id,
            })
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
  s: CommentsState;
  c: CommentView;
  thread: CommentThreadView;
}) {
  const [editing, setEditing] = useState(false);
  return (
    <article className="comment" id={commentDomId(c.id)} tabIndex={-1}>
      <header className="small">
        <strong>{c.author}</strong>
        {c.authorKind !== 'human' && <span className="badge">{actorKindLabel(c.authorKind)}</span>}
        <span className="muted"> · {formatDate(c.createdAt)}</span>
        {c.editedAt && (
          <span className="muted"> · {t('comments.edited', { date: formatDate(c.editedAt) })}</span>
        )}
        {!editing && canEditComment(c, thread, s.me) && (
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
          submit={(body) => api.editComment(s.project, c.id, body, c.version)}
          onDone={() => setEditing(false)}
          conflictMessage={t('comments.conflict')}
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
  conflictMessage,
}: {
  s: CommentsState;
  label: string;
  initial?: string;
  submit: (body: string) => Promise<unknown>;
  onCancel: () => void;
  onDone: () => void;
  conflictMessage?: string;
}) {
  const qc = useQueryClient();
  const [body, setBody] = useState(initial);
  const send = useMutation({
    mutationFn: () => submit(body.trim()),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: commentsKey(s) });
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
        message={conflictMessage ?? t('comments.conflict')}
        onReload={() => {
          send.reset();
          void qc.invalidateQueries({ queryKey: commentsKey(s) });
          onCancel();
        }}
      />
    </form>
  );
}
