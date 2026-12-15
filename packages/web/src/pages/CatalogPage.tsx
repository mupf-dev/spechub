import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../api/client';
import type {
  CatalogEdit,
  CatalogExportFormat,
  CatalogRevisionSummary,
  CatalogRevisionView,
  CatalogView,
} from '../api/catalog-types';
import { ActorName } from '../components/audit';
import { ErrorBox, Loading, Markdown, StatusBadge } from '../components/common';
import { Dialog } from '../components/Dialog';
import { MenuButton } from '../components/MenuButton';
import { Crumbs, PageTitle } from '../components/page';
import { formatDate, t } from '../i18n';
import {
  controlsWithText,
  exportConflictControls,
  exportFilename,
  openUpdateDraft,
  saveBlob,
} from '../lib/catalog-io';
import {
  CATALOG_ANCHOR,
  catalogDiffPath,
  catalogHistoryPath,
  catalogPath,
  catalogAnchorDomId,
  groupCatalogThreads,
  newerOpenRevision,
  openRevision,
  safeHref,
  sourceNotice,
} from '../lib/catalogs';
import { useCatalogAccess } from './catalog/access';
import {
  CatalogAnchorThreads,
  CatalogCommentMarker,
  CatalogCommentsProvider,
  catalogCommentsKey,
  type CatalogCommentsState,
} from './catalog/CatalogComments';
import { CatalogReviewPanel } from './catalog/CatalogReviewPanel';
import { CatalogTree, type EditApi } from './catalog/CatalogTree';
import { CatalogUpdateSource } from './catalog/CatalogUpdateSource';
import { KindBadge } from './CatalogsPage';

type Transition = 'submit' | 'withdraw' | 'reject';

/**
 * Catalog page (SPEC-2): header with revision status, source and licence notice, the
 * group/control tree with control detail and comments, draft editing for compliance managers,
 * revision list with compare, approval with solo override.
 */
export function CatalogPage() {
  const { catalog: key = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { me, cm } = useCatalogAccess();
  const revParam = params.get('revision');
  const rev = revParam && /^\d+$/.test(revParam) ? Number(revParam) : undefined;
  const selected = params.get('control');

  const catalog = useQuery({ queryKey: ['catalog', key], queryFn: () => api.catalog(key) });
  const hasRevisions = (catalog.data?.revisions.length ?? 0) > 0;
  const target: number | 'approved' | 'latest' =
    rev ?? (catalog.data?.latestApproved != null ? 'approved' : 'latest');
  const revision = useQuery({
    queryKey: ['catalogRevision', key, target],
    queryFn: () => api.catalogRevision(key, target),
    enabled: !!catalog.data && (rev !== undefined || hasRevisions),
  });
  const [showResolved, setShowResolved] = useState(false);
  const [composing, setComposing] = useState<string | null>(null);
  const shown = revision.data?.number;
  const comments = useQuery({
    queryKey: [...catalogCommentsKey(key, shown ?? 0), showResolved],
    queryFn: () => api.catalogComments(key, shown!, showResolved),
    enabled: shown !== undefined,
  });

  const refreshAll = async () => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ['catalog', key] }),
      qc.invalidateQueries({ queryKey: ['catalogRevision', key] }),
      qc.invalidateQueries({ queryKey: ['catalogs'] }),
    ]);
  };
  const goto = (n: number) => navigate(catalogPath(key, { revision: n }), { replace: true });

  const transition = useMutation({
    mutationFn: (a: { action: Transition; r: CatalogRevisionView }) =>
      api.catalogTransition(key, a.r.number, a.action, a.r.version),
    onSuccess: async (v) => {
      await refreshAll();
      goto(v.number);
    },
  });
  const newDraft = useMutation({
    mutationFn: () => api.createCatalogDraft(key),
    onSuccess: async (v) => {
      qc.setQueryData(['catalogRevision', key, v.number], v);
      await refreshAll();
      navigate(catalogPath(key, { revision: v.number }));
    },
  });
  const editDraft = useMutation({
    mutationFn: (a: { r: CatalogRevisionView; edits: CatalogEdit[] }) =>
      api.editCatalogDraft(key, a.r.number, a.edits, a.r.version),
    onSuccess: async (v) => {
      qc.setQueryData(['catalogRevision', key, v.number], v);
      if (target !== v.number) qc.setQueryData(['catalogRevision', key, target], v);
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['catalog', key] }),
        qc.invalidateQueries({ queryKey: ['catalogs'] }),
      ]);
    },
  });

  const exporter = useMutation({
    mutationFn: async (a: { n: number; format: CatalogExportFormat; asTemplate: boolean }) => {
      const out = await api.downloadCatalogExport(key, a.n, a.format, a.asTemplate);
      saveBlob(out.blob, exportFilename(out.filename, key, a.n, a.format));
    },
  });

  // Bring the selected control into view (search hit, link from a chat decision).
  const loaded = !!revision.data;
  useEffect(() => {
    if (!loaded || !selected) return;
    document
      .getElementById(catalogAnchorDomId({ kind: 'control', key: selected }))
      ?.scrollIntoView({ block: 'nearest' });
  }, [loaded, selected]);

  if (catalog.isPending) return <Loading />;
  if (catalog.error)
    return <ErrorBox error={catalog.error} onRetry={() => void catalog.refetch()} />;
  const c = catalog.data;

  const head = (
    <Crumbs items={[{ label: t('catalogs.title'), to: '/catalogs' }, { label: c.key }]} />
  );

  if (!hasRevisions && rev === undefined) {
    return (
      <section className="spec-page catalog-page">
        <header className="page-head-c">
          {head}
          <PageTitle objKey={c.key}>
            {c.title} <KindBadge kind={c.kind} />
          </PageTitle>
          <SourceNotice c={c} />
        </header>
        <div className="alert" role="note">
          <p>{t('catalog.noRevision')}</p>
          {cm ? (
            <button
              type="button"
              className="primary"
              disabled={newDraft.isPending}
              onClick={() => newDraft.mutate()}
            >
              {t('catalog.firstDraft')}
            </button>
          ) : (
            <p className="muted small">{t('catalog.noRevisionReader')}</p>
          )}
          <ErrorBox error={newDraft.error} />
        </div>
        {cm && <CatalogInfo c={c} cm={cm} />}
        {cm && <CatalogUpdateSource c={c} />}
      </section>
    );
  }

  if (revision.isPending) return <Loading />;
  if (revision.error)
    return <ErrorBox error={revision.error} onRetry={() => void revision.refetch()} />;
  const r = revision.data;
  const editable = cm && r.status === 'draft';
  const open = openRevision(c.revisions);
  const newer = newerOpenRevision(c.revisions, r.number);
  const actionError = transition.error ?? newDraft.error;
  const busy = transition.isPending || newDraft.isPending;
  const doExport = (format: CatalogExportFormat, asTemplate: boolean) =>
    exporter.mutate({ n: r.number, format, asTemplate });
  // Server details may be withheld; the loaded revision tells which controls carry text.
  const conflictIds = exporter.variables?.asTemplate
    ? exportConflictControls(exporter.error)
    : null;
  const exportConflict =
    conflictIds && conflictIds.length === 0 ? controlsWithText(r.controls) : conflictIds;
  const updateDraft = openUpdateDraft(c.revisions);
  const run = (action: Transition) => {
    if (action === 'reject' && !window.confirm(t('catalog.confirmReject', { n: r.number }))) return;
    transition.mutate({ action, r });
  };
  const select = (id: string | null) =>
    setParams(
      (p) => {
        const next = new URLSearchParams(p);
        if (id) next.set('control', id);
        else next.delete('control');
        return next;
      },
      { replace: true, preventScrollReset: true },
    );
  const edit: EditApi | null = editable
    ? {
        apply: (edits) => editDraft.mutateAsync({ r, edits }),
        pending: editDraft.isPending,
        reload: () => {
          editDraft.reset();
          void refreshAll();
        },
      }
    : null;
  const commentsState: CatalogCommentsState = {
    catalog: key,
    revision: r,
    meId: me?.id,
    cm,
    byAnchor: groupCatalogThreads(comments.data ?? []),
    showResolved,
    composing,
    setComposing,
  };

  return (
    <section className="spec-page catalog-page">
      <header className="page-head-c">
        {head}
        <PageTitle objKey={c.key}>
          {c.title} <KindBadge kind={c.kind} />
          {r.approvalMode === 'solo' && (
            <span className="badge solo" title={t('catalog.soloHelp')}>
              {t('spec.soloMode')}
            </span>
          )}
        </PageTitle>
        <div className="meta-row">
          <StatusBadge status={r.status} />
          <span className="rev-pill" title={t('spec.revision')}>
            r{r.number}
          </span>
          {r.approvedAt ? (
            <span className="meta">
              {t('spec.approvedOn', { date: formatDate(r.approvedAt) })}
              {r.approvedBy.length > 0 && (
                <>
                  {' '}
                  {t('spec.by')} <b>{r.approvedBy.join(', ')}</b>
                </>
              )}
            </span>
          ) : (
            <span className="meta">
              {t('spec.author')} <ActorName name={r.author} kind={r.authorKind} />
            </span>
          )}
          {r.basedOn !== null && (
            <>
              <span className="dot" aria-hidden="true">
                ·
              </span>
              <span className="meta">
                {t('spec.basedOn')}{' '}
                <Link to={catalogPath(key, { revision: r.basedOn })}>r{r.basedOn}</Link>
              </span>
            </>
          )}
          <span className="dot" aria-hidden="true">
            ·
          </span>
          <span className="meta">
            {t('catalog.counts', {
              groups: r.counts.groups,
              controls: r.counts.controls,
              withdrawn: r.counts.withdrawn,
            })}
          </span>
          {newer && (
            <>
              <span className="dot" aria-hidden="true">
                ·
              </span>
              <Link className="meta-link" to={catalogPath(key, { revision: newer.number })}>
                <StatusBadge status={newer.status} label={`r${newer.number}`} />{' '}
                {t('spec.inProgress')}
              </Link>
            </>
          )}
        </div>
        {r.note && (
          <p className="small">
            <span className="muted">{t('catalog.note')}:</span> {r.note}
          </p>
        )}
        <SourceNotice c={c} />
        {r.authorKind === 'system' && (r.status === 'draft' || r.status === 'in_review') ? (
          <div className="alert info update-draft" role="note">
            <strong>{t('catalogUpdate.draftBySystem')}</strong>{' '}
            {r.basedOn !== null
              ? t('catalogUpdate.draftBySystemBased', { n: r.basedOn })
              : t('catalogUpdate.draftBySystemFirst')}{' '}
            {t('catalogUpdate.neverAuto')}
          </div>
        ) : (
          updateDraft &&
          updateDraft.number !== r.number && (
            <div className="alert info update-draft" role="note">
              {t('catalogUpdate.available', { n: updateDraft.number })}{' '}
              <Link to={catalogPath(key, { revision: updateDraft.number })}>
                {t('catalogUpdate.openDraft', { n: updateDraft.number })}
              </Link>
            </div>
          )
        )}
        {r.status !== 'approved' && (
          <div className="alert warn" role="note">
            <strong>{t('catalog.notApproved')}</strong>{' '}
            {c.latestApproved !== null ? (
              <Link to={catalogPath(key, { revision: c.latestApproved })}>
                {t('spec.showApproved', { n: c.latestApproved })}
              </Link>
            ) : (
              <span>{t('spec.noApproved')}</span>
            )}
          </div>
        )}

        <div className="toolbar page-actions" role="toolbar" aria-label={t('common.actions')}>
          {editable && (
            <button type="button" className="primary" disabled={busy} onClick={() => run('submit')}>
              {t('catalog.submit')}
            </button>
          )}
          {cm && r.status === 'in_review' && (
            <>
              <button type="button" disabled={busy} onClick={() => run('withdraw')}>
                {t('spec.withdraw')}
              </button>
              <button
                type="button"
                className="danger"
                disabled={busy}
                onClick={() => run('reject')}
              >
                {t('spec.reject')}
              </button>
            </>
          )}
          {cm && r.status !== 'draft' && !open && (
            <button type="button" disabled={busy} onClick={() => newDraft.mutate()}>
              {t('spec.newDraft')}
            </button>
          )}
          {r.basedOn !== null && (
            <Link className="button ghost" to={catalogDiffPath(key, r.basedOn, r.number)}>
              {t('spec.compareWith', { from: r.basedOn, to: r.number })}
            </Link>
          )}
          <MenuButton
            className="ghost more-button"
            align="end"
            menuLabel={t('common.more')}
            label={
              <>
                {t('common.more')} <span aria-hidden="true">▾</span>
              </>
            }
            items={[
              {
                key: 'export-oscal',
                label: t('catalogExport.oscal', { n: r.number }),
                disabled: exporter.isPending,
                onSelect: () => doExport('oscal', false),
              },
              {
                key: 'export-md',
                label: t('catalogExport.markdown', { n: r.number }),
                disabled: exporter.isPending,
                onSelect: () => doExport('markdown', false),
              },
              ...(c.source.textRestricted
                ? [
                    {
                      key: 'export-template',
                      label: t('catalogExport.template'),
                      disabled: exporter.isPending,
                      onSelect: () => doExport('oscal', true),
                    },
                  ]
                : []),
              ...(cm
                ? [{ key: 'history', to: catalogHistoryPath(key), label: t('catalog.history') }]
                : []),
            ]}
          />
        </div>
        {editable && <p className="muted small">{t('catalog.editHint')}</p>}
        {exporter.isPending && (
          <p className="muted small" role="status">
            {t('catalogExport.busy')}
          </p>
        )}
        {exportConflict ? (
          <div className="alert warn" role="alert">
            <p>
              <strong>{t('catalogExport.restrictedTitle')}</strong>
            </p>
            <p>{t('catalogExport.restrictedBody', { n: exportConflict.length })}</p>
            {exportConflict.length > 0 && (
              <p className="small">
                {exportConflict.slice(0, 12).map((id, i) => (
                  <span key={id}>
                    {i > 0 && ', '}
                    <Link to={catalogPath(key, { revision: r.number, control: id })}>
                      <code>{id}</code>
                    </Link>
                  </span>
                ))}
                {exportConflict.length > 12 &&
                  ` ${t('catalogExport.more', { n: exportConflict.length - 12 })}`}
              </p>
            )}
            <div className="actions">
              <button type="button" onClick={() => doExport('oscal', false)}>
                {t('catalogExport.internal')}
              </button>
              <button type="button" className="ghost" onClick={() => exporter.reset()}>
                {t('common.close')}
              </button>
            </div>
          </div>
        ) : (
          <ErrorBox error={exporter.error} />
        )}
        {actionError instanceof ApiError && actionError.status === 412 ? (
          <div className="alert warn" role="alert">
            <p>{t('conflict.revision')}</p>
            <button
              type="button"
              onClick={() => {
                transition.reset();
                void refreshAll();
              }}
            >
              {t('conflict.reload')}
            </button>
          </div>
        ) : (
          <ErrorBox error={actionError} />
        )}
      </header>

      <div className="spec-layout">
        <div className="spec-main">
          <CatalogCommentsProvider value={commentsState}>
            <div className="toolbar small comments-bar">
              <label className="inline">
                <input
                  type="checkbox"
                  checked={showResolved}
                  onChange={(e) => setShowResolved(e.target.checked)}
                />
                {t('comments.showResolved')}
              </label>
              {comments.data && (
                <span className="muted">
                  {t('comments.openTotal', {
                    n: comments.data.filter((th) => !th.resolved).length,
                  })}
                </span>
              )}
              <span className="spacer" />
              <span id={catalogAnchorDomId(CATALOG_ANCHOR)} tabIndex={-1} className="small muted">
                {t('catalog.anchor.catalog')}
              </span>
              <CatalogCommentMarker anchor={CATALOG_ANCHOR} />
            </div>
            <ErrorBox error={comments.error} />
            <CatalogAnchorThreads anchor={CATALOG_ANCHOR} />
            <CatalogTree rev={r} selected={selected} onSelect={select} edit={edit} />
          </CatalogCommentsProvider>
        </div>
        <aside className="spec-side">
          <div className="side-card">
            <CatalogReviewPanel
              rev={r}
              meId={me?.id}
              cm={cm}
              onApproved={async (v) => {
                await refreshAll();
                goto(v.number);
              }}
              onReload={() => void refreshAll()}
              onReveal={(a) => a.kind === 'control' && select(a.key)}
            />
            {r.status === 'draft' && (
              <p className="muted small">
                {cm ? t('catalog.review.draftHint') : t('catalog.review.draftReader')}
              </p>
            )}
          </div>
          <div className="side-card">
            <CatalogRevisionList
              catalog={key}
              current={r.number}
              revisions={c.revisions}
              onCompare={(from, to) => navigate(catalogDiffPath(key, from, to))}
            />
          </div>
          <CatalogInfo c={c} cm={cm} />
          {cm && <CatalogUpdateSource c={c} />}
        </aside>
      </div>
    </section>
  );
}

/** Source and licence notice (ADR-19): publisher, edition, licence, attribution. */
function SourceNotice({ c }: { c: CatalogView }) {
  const n = sourceNotice(c.source);
  if (!n) return null;
  const href = safeHref(n.url);
  const origin = [n.publisher, n.edition, n.publishedAt].filter(Boolean).join(' · ');
  return (
    <aside className="alert info source-notice" aria-label={t('catalog.source.title')}>
      {origin && (
        <p>
          <span className="muted">{t('catalog.source.from')}:</span>{' '}
          {href ? (
            <a href={href} target="_blank" rel="noopener noreferrer">
              {origin}
            </a>
          ) : (
            origin
          )}
        </p>
      )}
      {n.licence && (
        <p>
          <span className="muted">{t('catalog.source.licence')}:</span> {n.licence}
        </p>
      )}
      {n.attribution && <p className="small">{n.attribution}</p>}
      {n.textRestricted && (
        <p className="small">
          <span className="badge st-stale">{t('catalog.source.restricted')}</span>{' '}
          {t('catalog.source.restrictedHelp')}
        </p>
      )}
    </aside>
  );
}

function CatalogRevisionList({
  catalog,
  current,
  revisions,
  onCompare,
}: {
  catalog: string;
  current: number;
  revisions: CatalogRevisionSummary[];
  onCompare: (from: number, to: number) => void;
}) {
  const [from, setFrom] = useState<number | ''>('');
  const [to, setTo] = useState<number | ''>('');
  const sorted = [...revisions].sort((a, b) => b.number - a.number);
  const defFrom = from === '' ? (sorted.find((x) => x.number < current)?.number ?? '') : from;
  const defTo = to === '' ? current : to;
  return (
    <div>
      <h2>{t('revisions.title')}</h2>
      <ol className="revisions">
        {sorted.map((x) => (
          <li key={x.number} aria-current={x.number === current ? 'true' : undefined}>
            <Link to={catalogPath(catalog, { revision: x.number })}>r{x.number}</Link>{' '}
            <StatusBadge status={x.status} />
            <div className="muted small">
              {x.authorKind === 'system' ? t('catalogUpdate.systemAuthor') : x.author} ·{' '}
              {formatDate(x.createdAt)}
              {x.basedOn !== null && ` · ${t('revisions.basedOn', { n: x.basedOn })}`}
            </div>
            <div className="muted small">
              {t('catalog.countsShort', { controls: x.counts.controls, groups: x.counts.groups })}
            </div>
          </li>
        ))}
      </ol>
      {sorted.length > 1 && (
        <form
          className="compare"
          onSubmit={(e) => {
            e.preventDefault();
            if (defFrom !== '') onCompare(defFrom, defTo);
          }}
        >
          <h3>{t('diff.compare')}</h3>
          <label className="inline">
            {t('diff.from')}
            <select value={defFrom} onChange={(e) => setFrom(Number(e.target.value))} required>
              <option value="" disabled>
                –
              </option>
              {sorted.map((x) => (
                <option key={x.number} value={x.number}>
                  r{x.number}
                </option>
              ))}
            </select>
          </label>
          <label className="inline">
            {t('diff.to')}
            <select value={defTo} onChange={(e) => setTo(Number(e.target.value))}>
              {sorted.map((x) => (
                <option key={x.number} value={x.number}>
                  r{x.number}
                </option>
              ))}
            </select>
          </label>
          <button type="submit" disabled={defFrom === '' || defFrom === defTo}>
            {t('diff.show')}
          </button>
        </form>
      )}
    </div>
  );
}

/** Description and source facts; compliance managers edit them (If-Match on the catalog). */
function CatalogInfo({ c, cm }: { c: CatalogView; cm: boolean }) {
  const [editing, setEditing] = useState(false);
  return (
    <section className="side-card" aria-labelledby="catalog-info">
      <div className="section-head">
        <h2 id="catalog-info">{t('catalog.info')}</h2>
        {cm && (
          <button type="button" className="ghost small" onClick={() => setEditing(true)}>
            {t('catalog.editInfo')}
          </button>
        )}
      </div>
      {c.description.trim() ? (
        <Markdown source={c.description} />
      ) : (
        <p className="muted small">{t('catalog.noDescription')}</p>
      )}
      <dl className="meta facts small">
        <dt>{t('catalogs.kind')}</dt>
        <dd>{t(`catalog.kind.${c.kind}` as const)}</dd>
        {c.source.publisher && (
          <>
            <dt>{t('catalog.source.publisher')}</dt>
            <dd>{c.source.publisher}</dd>
          </>
        )}
        {c.source.edition && (
          <>
            <dt>{t('catalog.source.edition')}</dt>
            <dd>{c.source.edition}</dd>
          </>
        )}
        {c.updateSource && !cm && (
          <>
            <dt>{t('catalog.updateSource')}</dt>
            <dd>
              <code>{c.updateSource.url}</code> ·{' '}
              {t(`catalog.interval.${c.updateSource.interval}` as const)}
              {c.updateSource.lastCheckedAt &&
                ` · ${t('catalog.lastChecked', { date: formatDate(c.updateSource.lastCheckedAt) })}`}
            </dd>
          </>
        )}
        <dt>{t('catalogs.updated')}</dt>
        <dd>{formatDate(c.updatedAt)}</dd>
      </dl>
      {editing && <EditCatalogDialog c={c} onClose={() => setEditing(false)} />}
    </section>
  );
}

function EditCatalogDialog({ c, onClose }: { c: CatalogView; onClose: () => void }) {
  const qc = useQueryClient();
  const [title, setTitle] = useState(c.title);
  const [description, setDescription] = useState(c.description);
  const [publisher, setPublisher] = useState(c.source.publisher);
  const [edition, setEdition] = useState(c.source.edition);
  const [url, setUrl] = useState(c.source.url ?? '');
  const [licence, setLicence] = useState(c.source.licence);
  const [attribution, setAttribution] = useState(c.source.attribution);
  const [textRestricted, setTextRestricted] = useState(c.source.textRestricted);
  const save = useMutation({
    mutationFn: () =>
      api.updateCatalog(
        c.key,
        {
          title: title.trim(),
          description,
          source: {
            publisher: publisher.trim(),
            edition: edition.trim(),
            url: url.trim() || null,
            licence: licence.trim(),
            attribution: attribution.trim(),
            textRestricted,
          },
        },
        c.version,
      ),
    onSuccess: async (v) => {
      qc.setQueryData(['catalog', c.key], v);
      await qc.invalidateQueries({ queryKey: ['catalogs'] });
      onClose();
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };
  return (
    <Dialog title={t('catalog.editInfoTitle', { key: c.key })} onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <label>
          {t('catalogs.titleField')}
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            required
            maxLength={300}
          />
        </label>
        <label>
          {t('catalogs.description')}
          <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={3} />
        </label>
        <label>
          {t('catalog.source.publisher')}
          <input value={publisher} onChange={(e) => setPublisher(e.target.value)} />
        </label>
        <label>
          {t('catalog.source.edition')}
          <input value={edition} onChange={(e) => setEdition(e.target.value)} />
        </label>
        <label>
          {t('catalog.source.url')}
          <input type="url" value={url} onChange={(e) => setUrl(e.target.value)} />
        </label>
        <label>
          {t('catalog.source.licence')}
          <input value={licence} onChange={(e) => setLicence(e.target.value)} />
        </label>
        <label>
          {t('catalog.source.attribution')}
          <textarea value={attribution} onChange={(e) => setAttribution(e.target.value)} rows={2} />
        </label>
        <label className="inline">
          <input
            type="checkbox"
            checked={textRestricted}
            onChange={(e) => setTextRestricted(e.target.checked)}
          />
          {t('catalog.source.restrictedField')}
        </label>
        <ErrorBox error={save.error} />
        <div className="actions">
          <button type="submit" className="primary" disabled={save.isPending}>
            {t('common.save')}
          </button>
          <button type="button" onClick={onClose}>
            {t('common.cancel')}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
