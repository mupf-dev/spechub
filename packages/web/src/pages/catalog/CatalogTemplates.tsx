import { Link, useNavigate } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import type { CatalogTemplateView } from '../../api/catalog-types';
import { ErrorBox, Loading, Markdown } from '../../components/common';
import { t } from '../../i18n';
import { languageLabel, licenceShort, sortTemplates } from '../../lib/catalog-io';
import { catalogPath, safeHref } from '../../lib/catalogs';

export const catalogTemplatesQuery = {
  queryKey: ['catalogTemplates'],
  queryFn: api.catalogTemplates,
  staleTime: 60_000,
} as const;

/**
 * „Vorlage installieren“ (REQ-2.9, ADR-19): templates shipped with SpecHub with source,
 * edition, licence and NOTICE. Installing creates the catalog with draft revision 1 and opens it.
 */
export function CatalogTemplates({ onClose }: { onClose: () => void }) {
  const templates = useQuery(catalogTemplatesQuery);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const install = useMutation({
    mutationFn: (key: string) => api.installCatalogTemplate(key),
    onSuccess: async (v) => {
      qc.setQueryData(['catalogRevision', v.catalog, v.number], v);
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['catalogs'] }),
        qc.invalidateQueries({ queryKey: ['catalogTemplates'] }),
      ]);
      onClose();
      navigate(catalogPath(v.catalog, { revision: v.number }));
    },
  });

  return (
    <section className="card template-gallery" aria-labelledby="tpl-title">
      <div className="section-head">
        <h2 id="tpl-title">{t('catalogTemplates.title')}</h2>
        <button type="button" className="ghost small" onClick={onClose}>
          {t('common.close')}
        </button>
      </div>
      <p className="muted small">{t('catalogTemplates.intro')}</p>
      {templates.isPending && <Loading />}
      <ErrorBox error={templates.error} onRetry={() => void templates.refetch()} />
      <ErrorBox error={install.error} />
      {templates.data &&
        (templates.data.length === 0 ? (
          <p className="muted">{t('catalogTemplates.none')}</p>
        ) : (
          <ul className="template-cards plain">
            {sortTemplates(templates.data).map((tpl) => (
              <TemplateCard
                key={tpl.key}
                tpl={tpl}
                busy={install.isPending}
                installing={install.isPending && install.variables === tpl.key}
                onInstall={() => install.mutate(tpl.key)}
              />
            ))}
          </ul>
        ))}
    </section>
  );
}

function TemplateCard({
  tpl,
  busy,
  installing,
  onInstall,
}: {
  tpl: CatalogTemplateView;
  busy: boolean;
  installing: boolean;
  onInstall: () => void;
}) {
  const s = tpl.source;
  const href = safeHref(s.url);
  const origin = [s.publisher, s.edition && t('catalogTemplates.edition', { e: s.edition })]
    .filter(Boolean)
    .join(' · ');
  const titleId = `tpl-${tpl.key}`;
  return (
    <li className="template-card" aria-labelledby={titleId}>
      <div className="tpl-head">
        <h3 id={titleId}>{tpl.title}</h3>
        <span className="muted small">
          <code>{tpl.key}</code> · {languageLabel(tpl.language)}
        </span>
      </div>
      {tpl.description && <p className="small">{tpl.description}</p>}
      {origin && (
        <p className="small catalog-source">
          {href ? (
            <a href={href} target="_blank" rel="noopener noreferrer">
              {origin}
            </a>
          ) : (
            origin
          )}
        </p>
      )}
      <p className="pc-stats">
        {s.licence && (
          <span className="badge licence" title={s.licence}>
            {licenceShort(s.licence)}
          </span>
        )}
        {s.textRestricted && (
          <span className="badge st-stale" title={t('catalog.source.restrictedHelp')}>
            {t('catalog.source.restricted')}
          </span>
        )}
        {tpl.installed && (
          <span className="badge st-approved">{t('catalogTemplates.installed')}</span>
        )}
      </p>
      {s.attribution && <p className="small muted tpl-attribution">{s.attribution}</p>}
      {tpl.notice.trim() && (
        <details className="tpl-notice">
          <summary>{t('catalogTemplates.notice')}</summary>
          <Markdown source={tpl.notice} className="small" />
        </details>
      )}
      <div className="actions">
        {tpl.installed ? (
          <Link className="button" to={catalogPath(tpl.key)}>
            {t('catalogTemplates.open')}
          </Link>
        ) : (
          <button
            type="button"
            className="primary"
            disabled={busy}
            aria-busy={installing}
            onClick={onInstall}
          >
            {installing ? t('catalogTemplates.installing') : t('catalogTemplates.install')}
          </button>
        )}
      </div>
    </li>
  );
}
