import { Link, useParams, useSearchParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import type { CatalogControlDiff, CatalogDiffField, CatalogGroupDiff } from '../api/catalog-types';
import { ChangeBadge, ErrorBox, Loading } from '../components/common';
import { TextDiff } from '../components/diff';
import { Crumbs } from '../components/page';
import { t } from '../i18n';
import { catalogPath } from '../lib/catalogs';

const TEXT_FIELDS: CatalogDiffField[] = ['label', 'title', 'statement', 'guidance'];

/**
 * Diff of two catalog revisions: groups and controls added/removed/changed, controls matched
 * by ID and then by alt-identifier (`renamed`), text fields with the spec diff components.
 */
export function CatalogDiffPage() {
  const { catalog: key = '' } = useParams();
  const [params] = useSearchParams();
  const from = Number(params.get('from'));
  const to = Number(params.get('to'));
  const valid = Number.isInteger(from) && Number.isInteger(to) && from > 0 && to > 0;
  const diff = useQuery({
    queryKey: ['catalogDiff', key, from, to],
    queryFn: () => api.catalogDiff(key, from, to),
    enabled: valid,
  });

  const head = (
    <>
      <Crumbs
        items={[
          { label: t('catalogs.title'), to: '/catalogs' },
          { label: key, to: catalogPath(key) },
          { label: t('diff.title') },
        ]}
      />
      <div className="page-head">
        <h1 className="page-title">
          <span className="title-key">{key}</span> {t('diff.title')}
          <span className="sr-only"> – {t('catalog.diff.heading', { key, from, to })}</span>
        </h1>
      </div>
      <p className="meta-row">
        <Link className="rev-pill" to={catalogPath(key, { revision: from })}>
          r{from}
        </Link>
        <span aria-hidden="true">→</span>
        <Link className="rev-pill" to={catalogPath(key, { revision: to })}>
          r{to}
        </Link>
      </p>
    </>
  );

  if (!valid)
    return (
      <section className="detail-page diff">
        {head}
        <p className="alert error">{t('diff.invalid')}</p>
      </section>
    );
  if (diff.isPending)
    return (
      <section className="detail-page diff">
        {head}
        <Loading />
      </section>
    );
  if (diff.error)
    return (
      <section className="detail-page diff">
        {head}
        <ErrorBox error={diff.error} onRetry={() => void diff.refetch()} />
      </section>
    );
  const d = diff.data;
  return (
    <section className="detail-page diff catalog-diff">
      {head}
      <p className="summary">
        {t('catalog.diff.summary', {
          added: d.summary.added,
          removed: d.summary.removed,
          changed: d.summary.changed,
          renamed: d.summary.renamed,
          groups: d.groups.length,
        })}
      </p>
      {d.groups.length === 0 && d.controls.length === 0 && (
        <p className="muted">{t('diff.identical')}</p>
      )}
      {d.groups.length > 0 && (
        <section className="spec-section">
          <h2>{t('catalog.diff.groups')}</h2>
          {d.groups.map((g) => (
            <GroupBlock key={g.id} g={g} />
          ))}
        </section>
      )}
      {d.controls.length > 0 && (
        <section className="spec-section">
          <h2>{t('catalog.diff.controls')}</h2>
          {d.controls.map((c) => (
            <ControlBlock key={`${c.change}:${c.id}`} c={c} catalog={key} to={to} />
          ))}
        </section>
      )}
    </section>
  );
}

function GroupBlock({ g }: { g: CatalogGroupDiff }) {
  const b = g.before;
  const a = g.after;
  return (
    <div className={`requirement diff-block change-${g.change}`}>
      <h3>
        <code>{g.id}</code> <ChangeBadge change={g.change} />
      </h3>
      <TextDiff before={b?.title ?? null} after={a?.title ?? null} />
      {b && a && (b.class !== a.class || b.parentId !== a.parentId) && (
        <p className="small">
          {b.class !== a.class && (
            <>
              {t('catalog.control.class')}: <del>{b.class ?? '–'}</del> →{' '}
              <ins>{a.class ?? '–'}</ins>{' '}
            </>
          )}
          {b.parentId !== a.parentId && (
            <>
              {t('catalog.diff.parent')}: <del>{b.parentId ?? '–'}</del> →{' '}
              <ins>{a.parentId ?? '–'}</ins>
            </>
          )}
        </p>
      )}
    </div>
  );
}

function ControlBlock({ c, catalog, to }: { c: CatalogControlDiff; catalog: string; to: number }) {
  const b = c.before;
  const a = c.after;
  // Added/removed: the whole control; changed/renamed: only the changed fields.
  const fields =
    c.change === 'added' || c.change === 'removed'
      ? TEXT_FIELDS.filter((f) => (a ?? b)?.[f])
      : TEXT_FIELDS.filter((f) => c.fields.includes(f));
  const withdrawnChanged = c.fields.includes('withdrawn') && b && a;
  return (
    <div
      className={`requirement diff-block change-${c.change === 'renamed' ? 'changed' : c.change}`}
    >
      <h3>
        {c.change !== 'removed' ? (
          <Link to={catalogPath(catalog, { revision: to, control: c.id })}>
            <code>{c.id}</code>
          </Link>
        ) : (
          <code>{c.id}</code>
        )}{' '}
        {c.change === 'renamed' ? (
          <span className="badge change-changed">{t('catalog.diff.renamed')}</span>
        ) : (
          <ChangeBadge change={c.change} />
        )}{' '}
        {c.previousId && (
          <span className="small">
            {t('catalog.diff.previousId')} <code>{c.previousId}</code>
          </span>
        )}{' '}
        <span className="small">{(a ?? b)?.title}</span>
      </h3>
      {withdrawnChanged && (
        <p className="small">
          {a.withdrawn ? t('catalog.diff.nowWithdrawn') : t('catalog.diff.noLongerWithdrawn')}
        </p>
      )}
      {fields.map((f) => (
        <div key={f} className="criterion">
          <h4 className="muted small">{t(`catalog.diff.field.${f}` as const)}</h4>
          <TextDiff before={b ? String(b[f] ?? '') : null} after={a ? String(a[f] ?? '') : null} />
        </div>
      ))}
    </div>
  );
}
