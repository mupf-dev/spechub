import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import { ErrorBox, Loading } from '../components/common';
import { formatDate, t } from '../i18n';

export const myReviewsQuery = {
  queryKey: ['myReviews'],
  queryFn: api.myReviews,
  staleTime: 30_000,
} as const;

/** Review requests addressed to the signed-in user (REQ-1.13). */
export function MyReviewsPage() {
  const reviews = useQuery(myReviewsQuery);
  return (
    <section className="detail-page list-page">
      <nav className="crumbs" aria-label={t('nav.breadcrumb')}>
        <Link to="/projects">{t('nav.projects')}</Link> / {t('myReviews.title')}
      </nav>
      <h1 className="page-title">{t('myReviews.title')}</h1>
      {reviews.isPending && <Loading />}
      <ErrorBox error={reviews.error} onRetry={() => void reviews.refetch()} />
      {reviews.data && reviews.data.length === 0 && <p className="muted">{t('myReviews.none')}</p>}
      {reviews.data && reviews.data.length > 0 && (
        <table className="table">
          <thead>
            <tr>
              <th>{t('myReviews.project')}</th>
              <th>{t('myReviews.spec')}</th>
              <th>{t('myReviews.revision')}</th>
              <th>{t('myReviews.requested')}</th>
              <th>{t('myReviews.approvals')}</th>
            </tr>
          </thead>
          <tbody>
            {reviews.data.map((r) => {
              const to = `/projects/${encodeURIComponent(r.project)}/specs/${encodeURIComponent(
                r.spec,
              )}?revision=${r.revision}`;
              return (
                <tr key={`${r.project}/${r.spec}/${r.revision}`}>
                  <td>
                    <code>{r.project}</code>
                  </td>
                  <td>
                    <Link to={to}>
                      <code>{r.spec}</code> {r.title ?? ''}
                    </Link>
                  </td>
                  <td>r{r.revision}</td>
                  <td>
                    {r.requestedBy ?? '–'}
                    {r.requestedAt && (
                      <span className="muted small"> · {formatDate(r.requestedAt)}</span>
                    )}
                  </td>
                  <td>
                    {r.approvals !== undefined && r.requiredApprovals !== undefined
                      ? `${r.approvals}/${r.requiredApprovals}`
                      : '–'}
                    {r.approvedByMe && (
                      <span className="badge status-approved">{t('myReviews.approvedByMe')}</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </section>
  );
}
