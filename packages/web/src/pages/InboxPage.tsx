import { useEffect } from 'react';
import { Link } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import type { InboxCount, InboxItem } from '../api/types';
import { ErrorBox, Loading } from '../components/common';
import { formatDate, t } from '../i18n';
import {
  actionLabel,
  factsText,
  groupInbox,
  inboxPath,
  inboxScope,
  isUrgent,
  kindLabel,
  reasonLabel,
} from '../lib/inbox';

/** Sidebar badge and project cards: refreshed every minute and on window focus. */
export const inboxCountQuery = {
  queryKey: ['inbox', 'count'],
  queryFn: api.inboxCount,
  staleTime: 30_000,
  refetchInterval: 60_000,
  refetchOnWindowFocus: true,
} as const;

export const inboxQuery = {
  queryKey: ['inbox', 'list'],
  queryFn: api.inbox,
  staleTime: 15_000,
  refetchInterval: 60_000,
  refetchOnWindowFocus: true,
  // Items are handled on other pages: reload whenever the inbox is opened again.
  refetchOnMount: 'always',
} as const;

function Item({ i }: { i: InboxItem }) {
  const to = inboxPath(i);
  const facts = factsText(i);
  return (
    <li className={`card inbox-item${isUrgent(i) ? ' is-urgent' : ''}`}>
      <div className="inbox-main">
        <p className="inbox-why">
          <span className={`badge ${isUrgent(i) ? 'st-blocked' : 'status-in_review'}`}>
            {reasonLabel(i)}
          </span>{' '}
          <span className="muted small">
            <code>{inboxScope(i)}</code> · {formatDate(i.since)}
          </span>
        </p>
        <p className="inbox-title">
          <Link to={to}>
            <code>{i.key}</code> {i.title}
          </Link>
        </p>
        {facts && <p className="muted small inbox-facts">{facts}</p>}
      </div>
      <Link to={to} className="button primary small inbox-action">
        {actionLabel(i)}
      </Link>
    </li>
  );
}

/** Personal inbox „Zu erledigen“ (REQ-1.31): everything waiting for me, grouped by kind. */
export function InboxPage() {
  const inbox = useQuery(inboxQuery);
  const qc = useQueryClient();
  // The list carries the counts too: keep the sidebar badge in step without a second request.
  useEffect(() => {
    if (!inbox.data) return;
    const { total, counts, byProject } = inbox.data;
    qc.setQueryData<InboxCount>(inboxCountQuery.queryKey, { total, counts, byProject });
  }, [inbox.data, qc]);
  const groups = inbox.data ? groupInbox(inbox.data.items, inbox.data.counts) : [];
  return (
    <section className="detail-page list-page inbox-page">
      <nav className="crumbs" aria-label={t('nav.breadcrumb')}>
        <Link to="/projects">{t('nav.projects')}</Link> / {t('inbox.title')}
      </nav>
      <h1 className="page-title">
        {t('inbox.title')}
        {inbox.data && inbox.data.total > 0 && (
          <span className="snav-count is-hot inbox-total">{inbox.data.total}</span>
        )}
      </h1>
      <p className="muted">{t('inbox.intro')}</p>
      {inbox.isPending && <Loading />}
      <ErrorBox error={inbox.error} onRetry={() => void inbox.refetch()} />
      {inbox.data && groups.length === 0 && (
        <div className="empty-state inbox-empty">
          <p>
            <strong>{t('inbox.none')}</strong>
          </p>
          <p className="muted small">{t('inbox.noneHint')}</p>
        </div>
      )}
      {groups.map((g) => (
        <section key={g.kind} className="inbox-group" aria-labelledby={`inbox-${g.kind}`}>
          <h2 id={`inbox-${g.kind}`} className="inbox-group-title">
            {kindLabel(g.kind)} <span className="snav-count">{g.total}</span>
          </h2>
          <ul className="plain inbox-list">
            {g.items.map((i) => (
              <Item key={i.id} i={i} />
            ))}
          </ul>
          {g.total > g.items.length && (
            <p className="muted small">{t('inbox.more', { n: g.items.length, total: g.total })}</p>
          )}
        </section>
      ))}
    </section>
  );
}
