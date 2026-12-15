import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import type { CatalogKind, CatalogSummary } from '../api/catalog-types';
import { ErrorBox, Loading } from '../components/common';
import { useShortcuts } from '../components/shortcuts';
import { formatDate, t } from '../i18n';
import { licenceShort } from '../lib/catalog-io';
import { catalogPath, validCatalogKey } from '../lib/catalogs';
import { useCatalogAccess } from './catalog/access';
import { CatalogImport } from './catalog/CatalogImport';
import { CatalogTemplates } from './catalog/CatalogTemplates';

type Panel = 'create' | 'templates' | 'import';

export const catalogsQuery = {
  queryKey: ['catalogs'],
  queryFn: () => api.catalogs(),
  staleTime: 30_000,
} as const;

/**
 * „Kataloge“ (SPEC-2): compliance catalogs of the workspace with source, edition, licence,
 * latest approved revision and open drafts. Compliance managers create catalogs here.
 */
export function CatalogsPage() {
  const catalogs = useQuery(catalogsQuery);
  const { cm } = useCatalogAccess();
  const [panel, setPanel] = useState<Panel | null>(null);
  const toggle = (p: Panel) => setPanel((cur) => (cur === p ? null : p));
  const close = () => setPanel(null);
  useShortcuts(
    cm ? [{ keys: 'n', label: 'shortcuts.newCatalog', run: () => setPanel('create') }] : [],
    [cm],
  );

  return (
    <section className="detail-page list-page">
      <div className="page-head">
        <h1 className="page-title">{t('catalogs.title')}</h1>
        {cm && (
          <div className="toolbar">
            <button
              type="button"
              onClick={() => toggle('templates')}
              aria-expanded={panel === 'templates'}
            >
              {t('catalogTemplates.button')}
            </button>
            <button
              type="button"
              onClick={() => toggle('import')}
              aria-expanded={panel === 'import'}
            >
              {t('catalogImport.button')}
            </button>
            <button
              type="button"
              onClick={() => toggle('create')}
              aria-expanded={panel === 'create'}
            >
              {t('catalogs.new')}
            </button>
          </div>
        )}
      </div>
      <p className="muted">{cm ? t('catalogs.introCm') : t('catalogs.intro')}</p>
      {cm && panel === 'create' && <CreateCatalog onDone={close} />}
      {cm && panel === 'templates' && <CatalogTemplates onClose={close} />}
      {cm && panel === 'import' && <CatalogImport onClose={close} />}
      {catalogs.isPending && <Loading />}
      <ErrorBox error={catalogs.error} onRetry={() => void catalogs.refetch()} />
      {catalogs.data &&
        (catalogs.data.length === 0 ? (
          <p className="muted">{t('catalogs.none')}</p>
        ) : (
          <ul className="project-cards plain catalog-cards">
            {catalogs.data.map((c) => (
              <CatalogCard key={c.key} c={c} />
            ))}
          </ul>
        ))}
    </section>
  );
}

export function KindBadge({ kind }: { kind: CatalogKind }) {
  return (
    <span className={`badge catalog-kind kind-${kind}`}>{t(`catalog.kind.${kind}` as const)}</span>
  );
}

function CatalogCard({ c }: { c: CatalogSummary }) {
  const src = [c.source.publisher, c.source.edition].filter(Boolean).join(' · ');
  return (
    <li className="project-card catalog-card">
      <div className="pc-head">
        <span className="proj-avatar catalog-avatar" aria-hidden="true">
          {c.key.slice(0, 2)}
        </span>
        <span className="pc-title">
          <Link to={catalogPath(c.key)} className="pc-name">
            {c.title}
          </Link>
          <span className="muted small">
            <code>{c.key}</code> · <KindBadge kind={c.kind} />
          </span>
        </span>
      </div>
      {src && <p className="small catalog-source">{src}</p>}
      {c.description && <p className="pc-desc clamp2">{c.description}</p>}
      <p className="pc-stats">
        {c.latestApproved !== null ? (
          <span className="badge status-approved st-approved">
            <span className="badge-glyph" aria-hidden="true">
              ✓
            </span>
            {t('catalogs.approvedRev', { n: c.latestApproved })}
          </span>
        ) : (
          <span className="badge st-draft">{t('catalogs.noApproved')}</span>
        )}
        {c.openDrafts > 0 && (
          <span className="badge st-review">{t('catalogs.openDrafts', { n: c.openDrafts })}</span>
        )}
        {c.source.licence && (
          <span
            className="badge licence"
            title={`${t('catalog.source.licence')}: ${c.source.licence}`}
          >
            {licenceShort(c.source.licence)}
          </span>
        )}
        {c.source.textRestricted && (
          <span className="badge st-stale" title={t('catalog.source.restrictedHelp')}>
            {t('catalog.source.restricted')}
          </span>
        )}
      </p>
      <p className="muted small pc-foot">
        {t('catalogs.updated')} {formatDate(c.updatedAt)}
      </p>
    </li>
  );
}

function CreateCatalog({ onDone }: { onDone: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [key, setKey] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [kind, setKind] = useState<CatalogKind>('internal');
  const [publisher, setPublisher] = useState('');
  const [edition, setEdition] = useState('');
  const [url, setUrl] = useState('');
  const [licence, setLicence] = useState('');
  const [attribution, setAttribution] = useState('');
  const [textRestricted, setTextRestricted] = useState(false);
  const create = useMutation({
    mutationFn: () =>
      api.createCatalog({
        key: key.trim(),
        title: title.trim(),
        description,
        kind,
        source: {
          publisher: publisher.trim(),
          edition: edition.trim(),
          url: url.trim() || null,
          licence: licence.trim(),
          attribution: attribution.trim(),
          textRestricted,
        },
      }),
    onSuccess: async (c) => {
      await qc.invalidateQueries({ queryKey: ['catalogs'] });
      onDone();
      navigate(catalogPath(c.key));
    },
  });
  const keyOk = validCatalogKey(key.trim());
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (keyOk) create.mutate();
  };
  return (
    <form className="card form" onSubmit={submit} onKeyDown={(e) => e.key === 'Escape' && onDone()}>
      <h2>{t('catalogs.new')}</h2>
      <label>
        {t('catalogs.key')}
        <input
          value={key}
          onChange={(e) => setKey(e.target.value.toUpperCase())}
          required
          pattern="[A-Z][A-Z0-9]{1,11}"
          maxLength={12}
          title={t('catalogs.keyRule')}
          aria-invalid={key !== '' && !keyOk}
          autoFocus
        />
        <small className="muted">{t('catalogs.keyRule')}</small>
      </label>
      <label>
        {t('catalogs.titleField')}
        <input value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={300} />
      </label>
      <label>
        {t('catalogs.description')}
        <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={2} />
      </label>
      <fieldset>
        <legend>{t('catalogs.kind')}</legend>
        {(['internal', 'external'] as const).map((k) => (
          <label key={k} className="inline">
            <input type="radio" name="kind" checked={kind === k} onChange={() => setKind(k)} />
            {t(`catalog.kind.${k}` as const)}
          </label>
        ))}
      </fieldset>
      <fieldset>
        <legend>{t('catalog.source.title')}</legend>
        <label>
          {t('catalog.source.publisher')}
          <input
            value={publisher}
            onChange={(e) => setPublisher(e.target.value)}
            maxLength={2000}
          />
        </label>
        <label>
          {t('catalog.source.edition')}
          <input value={edition} onChange={(e) => setEdition(e.target.value)} maxLength={200} />
        </label>
        <label>
          {t('catalog.source.url')}
          <input type="url" value={url} onChange={(e) => setUrl(e.target.value)} maxLength={2000} />
        </label>
        <label>
          {t('catalog.source.licence')}
          <input value={licence} onChange={(e) => setLicence(e.target.value)} maxLength={500} />
        </label>
        <label>
          {t('catalog.source.attribution')}
          <textarea
            value={attribution}
            onChange={(e) => setAttribution(e.target.value)}
            rows={2}
            maxLength={5000}
          />
        </label>
        <label className="inline">
          <input
            type="checkbox"
            checked={textRestricted}
            onChange={(e) => setTextRestricted(e.target.checked)}
          />
          {t('catalog.source.restrictedField')}
        </label>
        <small className="muted">{t('catalog.source.restrictedHelp')}</small>
      </fieldset>
      <ErrorBox error={create.error} />
      <div className="actions">
        <button type="submit" className="primary" disabled={create.isPending || !keyOk}>
          {t('common.create')}
        </button>
        <button type="button" onClick={onDone}>
          {t('common.cancel')}
        </button>
      </div>
    </form>
  );
}
