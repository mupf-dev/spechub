import { Link, useParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import { AuditTable } from '../components/audit';
import { ErrorBox, Loading } from '../components/common';
import { t } from '../i18n';
import { fullObjectId, objectPath } from '../lib/audit';

/**
 * History of one object (REQ-1.18): `/projects/:key/history/:objectType/<id without project>`,
 * e.g. `.../history/spec_revision/SPEC-1/3`. Newest first.
 */
export function HistoryPage() {
  const { key = '', objectType = '', '*': rest = '' } = useParams();
  const objectId = fullObjectId(key, rest);
  const history = useQuery({
    queryKey: ['history', key, objectType, objectId],
    queryFn: () => api.history(key, objectType, objectId),
  });
  const back = objectPath(key, objectType, objectId);
  const entries = [...(history.data ?? [])].sort((a, b) =>
    a.at < b.at ? 1 : a.at > b.at ? -1 : 0,
  );

  return (
    <section className="detail-page">
      <nav className="crumbs" aria-label={t('nav.breadcrumb')}>
        <Link to="/projects">{t('nav.projects')}</Link> /{' '}
        <Link to={`/projects/${encodeURIComponent(key)}`}>{key}</Link> /{' '}
        {back ? <Link to={back}>{rest}</Link> : <code>{rest}</code>} / {t('history.title')}
      </nav>
      <div className="page-head">
        <h1 className="page-title">
          {t('history.heading', { object: rest })} <span className="muted small">{objectType}</span>
        </h1>
        {back && (
          <Link className="button" to={back}>
            {t('history.open')}
          </Link>
        )}
      </div>
      {history.isPending && <Loading />}
      <ErrorBox error={history.error} onRetry={() => void history.refetch()} />
      {history.data && entries.length === 0 && <p className="muted">{t('history.none')}</p>}
      {entries.length > 0 && <AuditTable project={key} entries={entries} showObject={false} />}
    </section>
  );
}
