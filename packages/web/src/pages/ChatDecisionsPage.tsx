import { useState } from 'react';
import { Link } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../api/client';
import type { ChatDecisionView } from '../api/types';
import { ErrorBox, Loading } from '../components/common';
import { useToast } from '../components/toast';
import { formatDate, t } from '../i18n';
import { chatDecisionLink, pendingChatDecisions } from '../lib/chat';

/** Pending chat decisions of the signed-in human (REQ-1.29, ADR-21); also the top-bar count. */
export const pendingChatQuery = {
  queryKey: ['chatDecisions', 'pending'],
  queryFn: () => api.chatDecisions({ status: 'pending' }).then((p) => p.items),
  staleTime: 30_000,
} as const;

function Payload({ d }: { d: ChatDecisionView }) {
  const entries = (['overrideReason', 'supersedes', 'reason', 'answer'] as const).filter(
    (k) => d.payload[k],
  );
  if (entries.length === 0) return null;
  return (
    <ul className="plain small">
      {entries.map((k) => (
        <li key={k}>{t(`chat.payload.${k}` as const, { text: d.payload[k] ?? '' })}</li>
      ))}
    </ul>
  );
}

/** "Im Chat entschieden": confirm or discard decisions taken in a chat with an agent. */
export function ChatDecisionsPage() {
  const qc = useQueryClient();
  const toast = useToast();
  const list = useQuery(pendingChatQuery);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['chatDecisions'] });
    // Confirmations change specs, decisions, questions, reviews, catalog revisions, deviations.
    void qc.invalidateQueries({ queryKey: ['myReviews'] });
    void qc.invalidateQueries({ queryKey: ['catalog'] });
    void qc.invalidateQueries({ queryKey: ['catalogs'] });
    // Deviation approvals (ADR-23) change the compliance tab.
    void qc.invalidateQueries({ queryKey: ['compliance'] });
  };
  const errorText = (e: unknown) =>
    e instanceof ApiError
      ? [e.problem.detail, e.problem.hint].filter(Boolean).join(' ')
      : String(e);
  const confirm = useMutation({
    mutationFn: (id: string) => api.confirmChatDecision(id),
    onSuccess: (d) => {
      toast(t('chat.confirmed'));
      setErrors(({ [d.id]: _gone, ...rest }) => rest);
      refresh();
    },
    onError: (e, id) => setErrors((x) => ({ ...x, [id]: errorText(e) })),
  });
  const discard = useMutation({
    mutationFn: (id: string) => api.discardChatDecision(id),
    onSuccess: (d) => {
      toast(t('chat.discarded'));
      setErrors(({ [d.id]: _gone, ...rest }) => rest);
      refresh();
    },
    onError: (e, id) => setErrors((x) => ({ ...x, [id]: errorText(e) })),
  });
  const all = useMutation({
    mutationFn: (ids: string[]) => api.confirmChatDecisions(ids),
    onSuccess: (r) => {
      const failed = r.items.filter((i) => !i.ok);
      setErrors(
        Object.fromEntries(
          failed.map((i) => [i.id, [i.error?.message, i.error?.hint].filter(Boolean).join(' ')]),
        ),
      );
      toast(
        t('chat.batchDone', { ok: r.items.length - failed.length, failed: failed.length }),
        failed.length ? 'error' : 'ok',
      );
      refresh();
    },
  });
  const pending = pendingChatDecisions(list.data);
  const busy = confirm.isPending || discard.isPending || all.isPending;

  return (
    <section className="detail-page list-page">
      <nav className="crumbs" aria-label={t('nav.breadcrumb')}>
        <Link to="/projects">{t('nav.projects')}</Link> / {t('chat.title')}
      </nav>
      <h1 className="page-title">{t('chat.title')}</h1>
      <p className="muted">
        {t('chat.intro')} <Link to="/mandates">{t('mandates.link')}</Link>
      </p>
      {list.isPending && <Loading />}
      <ErrorBox error={list.error ?? all.error} onRetry={() => void list.refetch()} />
      {list.data && pending.length === 0 && <p className="muted">{t('chat.none')}</p>}
      {pending.length > 1 && (
        <div className="actions">
          <button
            type="button"
            className="primary"
            disabled={busy}
            onClick={() => all.mutate(pending.map((d) => d.id))}
          >
            {t('chat.confirmAll', { n: pending.length })}
          </button>
        </div>
      )}
      {pending.length > 0 && (
        <ul className="chat-decisions plain">
          {pending.map((d) => (
            <li key={d.id} className="card">
              <div>
                <strong>{t(`chat.action.${d.action}` as const)}</strong>{' '}
                {d.project === null && <span className="badge">{t('chat.workspaceLevel')}</span>}{' '}
                <Link to={chatDecisionLink(d)}>
                  <code>{d.project ?? d.target.catalog}</code> {d.targetLabel}
                </Link>
              </div>
              <blockquote className="quote" aria-label={t('chat.quote')}>
                {d.quote}
              </blockquote>
              <Payload d={d} />
              <p className="muted small">
                {t('chat.agent')}: {d.agent.name} · {t('chat.recordedAt')}:{' '}
                {formatDate(d.createdAt)}
              </p>
              {errors[d.id] && (
                <p className="alert error" role="alert">
                  {errors[d.id]}
                </p>
              )}
              <div className="actions">
                <button
                  type="button"
                  className="primary"
                  disabled={busy}
                  onClick={() => confirm.mutate(d.id)}
                >
                  {t('chat.confirm')}
                </button>
                <button type="button" disabled={busy} onClick={() => discard.mutate(d.id)}>
                  {t('chat.discard')}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
