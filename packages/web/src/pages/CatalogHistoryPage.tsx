import { Link, useParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import { AuditTable } from '../components/audit';
import { ErrorBox, Loading } from '../components/common';
import { Crumbs } from '../components/page';
import { t } from '../i18n';
import { catalogPath } from '../lib/catalogs';

/**
 * History of a catalog, its revisions and comments (REQ-2.11; compliance managers). Newest
 * first; workspace-level entries carry no project.
 */
export function CatalogHistoryPage() {
  const { catalog: key = '' } = useParams();
  const history = useQuery({
    queryKey: ['catalogHistory', key],
    queryFn: () => api.catalogHistory(key),
  });
  const entries = [...(history.data ?? [])].sort((a, b) =>
    a.at < b.at ? 1 : a.at > b.at ? -1 : 0,
  );
  return (
    <section className="detail-page">
      <Crumbs
        items={[
          { label: t('catalogs.title'), to: '/catalogs' },
          { label: key, to: catalogPath(key) },
          { label: t('history.title') },
        ]}
      />
      <div className="page-head">
        <h1 className="page-title">
          <span className="title-key">{key}</span> {t('catalog.history')}
        </h1>
        <Link className="button" to={catalogPath(key)}>
          {t('history.open')}
        </Link>
      </div>
      {history.isPending && <Loading />}
      <ErrorBox error={history.error} onRetry={() => void history.refetch()} />
      {history.data && entries.length === 0 && <p className="muted">{t('history.none')}</p>}
      {entries.length > 0 && <AuditTable project="" entries={entries} showObject />}
    </section>
  );
}
