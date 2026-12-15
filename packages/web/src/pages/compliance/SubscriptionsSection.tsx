import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { useMutation, useQuery } from '@tanstack/react-query';
import { api, ApiError } from '../../api/client';
import { complianceApi } from '../../api/compliance';
import type { CatalogRevisionView } from '../../api/catalog-types';
import type {
  ComplianceCoverageView,
  SubscriptionSelection,
  SubscriptionView,
} from '../../api/compliance-types';
import { ErrorBox, Loading } from '../../components/common';
import { Dialog } from '../../components/Dialog';
import { TextDiff } from '../../components/diff';
import { useToast } from '../../components/toast';
import { formatDate, t } from '../../i18n';
import {
  buildCatalogTree,
  catalogDiffPath,
  catalogPath,
  filterTree,
  type TreeNode,
} from '../../lib/catalogs';
import {
  emptySelection,
  selectedControlIds,
  selectionIsAll,
  toggleInSelection,
  upgradePreview,
} from '../../lib/compliance';
import type { ComplianceCtx } from './context';

type Picked = { groups: string[]; controls: string[] };

/** Subscriptions of the project (REQ-2.3, REQ-2.6): subscribe, selection, upgrade, remove. */
export function SubscriptionsSection({
  ctx,
  subscriptions,
  coverage,
}: {
  ctx: ComplianceCtx;
  subscriptions: SubscriptionView[];
  coverage: ComplianceCoverageView;
}) {
  const toast = useToast();
  const [dialog, setDialog] = useState<
    | { kind: 'subscribe' }
    | { kind: 'selection'; sub: SubscriptionView }
    | { kind: 'upgrade'; sub: SubscriptionView }
    | null
  >(null);
  const remove = useMutation({
    mutationFn: (s: SubscriptionView) => complianceApi.unsubscribe(ctx.key, s),
    onSuccess: async () => {
      toast(t('compliance.sub.removed'));
      await ctx.refresh();
    },
  });

  return (
    <section className="compliance-subs" aria-labelledby="csub-title">
      <div className="section-head">
        <h2 id="csub-title">{t('compliance.sub.title')}</h2>
        {ctx.rights.manage && (
          <button
            type="button"
            className="primary"
            onClick={() => setDialog({ kind: 'subscribe' })}
          >
            {t('compliance.sub.add')}
          </button>
        )}
      </div>
      {subscriptions.length === 0 ? (
        <div className="empty-state">
          <p>{t('compliance.sub.none')}</p>
          <p className="muted small">
            {ctx.rights.manage ? t('compliance.sub.noneManage') : t('compliance.sub.noneReader')}{' '}
            <Link to="/catalogs">{t('compliance.sub.toCatalogs')}</Link>
          </p>
        </div>
      ) : (
        <table className="table compliance-subs-table">
          <thead>
            <tr>
              <th>{t('compliance.sub.catalog')}</th>
              <th>{t('compliance.sub.revision')}</th>
              <th>{t('compliance.sub.selection')}</th>
              <th>{t('compliance.sub.gaps')}</th>
              {ctx.rights.manage && <th>{t('common.actions')}</th>}
            </tr>
          </thead>
          <tbody>
            {subscriptions.map((s) => {
              const cov = coverage.catalogs.find((c) => c.catalog === s.catalog);
              return (
                <tr key={s.key}>
                  <td>
                    <Link to={catalogPath(s.catalog, { revision: s.revision })}>
                      <code>{s.catalog}</code> {s.catalogTitle}
                    </Link>
                  </td>
                  <td>
                    r{s.revision}
                    {s.upgradeAvailable && s.latestApproved !== null && (
                      <span className="badge upgrade-available">
                        {t('compliance.sub.upgradeAvailable', { n: s.latestApproved })}
                      </span>
                    )}
                  </td>
                  <td>
                    {selectionIsAll(s.selection)
                      ? t('compliance.sub.all', { n: s.controlCount })
                      : t('compliance.sub.partial', {
                          n: s.controlCount,
                          groups: s.selection.groups.length,
                          controls: s.selection.controls.length,
                        })}
                  </td>
                  <td>{cov ? `${cov.summary.gaps} / ${cov.summary.total}` : '–'}</td>
                  {ctx.rights.manage && (
                    <td className="actions-cell">
                      {s.upgradeAvailable && (
                        <button
                          type="button"
                          className="small"
                          onClick={() => setDialog({ kind: 'upgrade', sub: s })}
                        >
                          {t('compliance.sub.upgrade')}
                        </button>
                      )}
                      <button
                        type="button"
                        className="small ghost"
                        onClick={() => setDialog({ kind: 'selection', sub: s })}
                      >
                        {t('compliance.sub.changeSelection')}
                      </button>
                      <button
                        type="button"
                        className="small danger"
                        disabled={remove.isPending}
                        onClick={() => {
                          if (
                            window.confirm(
                              t('compliance.sub.confirmRemove', { catalog: s.catalog }),
                            )
                          )
                            remove.mutate(s);
                        }}
                      >
                        {t('compliance.sub.remove')}
                      </button>
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <ErrorBox error={remove.error} />
      {dialog?.kind === 'subscribe' && (
        <SubscribeDialog ctx={ctx} subscriptions={subscriptions} onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === 'selection' && (
        <SelectionDialog ctx={ctx} sub={dialog.sub} onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === 'upgrade' && (
        <UpgradeDialog
          ctx={ctx}
          sub={dialog.sub}
          coverage={coverage}
          onClose={() => setDialog(null)}
        />
      )}
    </section>
  );
}

function SubscribeDialog({
  ctx,
  subscriptions,
  onClose,
}: {
  ctx: ComplianceCtx;
  subscriptions: SubscriptionView[];
  onClose: () => void;
}) {
  const toast = useToast();
  const catalogs = useQuery({ queryKey: ['catalogs'], queryFn: () => api.catalogs() });
  const taken = new Set(subscriptions.map((s) => s.catalog));
  const available = (catalogs.data ?? []).filter(
    (c) => c.latestApproved !== null && !taken.has(c.key),
  );
  const [catalog, setCatalog] = useState('');
  const revisions = useQuery({
    queryKey: ['catalogRevisions', catalog],
    queryFn: () => api.catalogRevisions(catalog),
    enabled: !!catalog,
  });
  const approved = (revisions.data ?? []).filter((r) => r.status === 'approved');
  const [revision, setRevision] = useState<number | null>(null);
  const rev = revision ?? approved[0]?.number ?? null;
  const [all, setAll] = useState(true);
  const [picked, setPicked] = useState<Picked>(emptySelection);
  const content = useQuery({
    queryKey: ['catalogRevision', catalog, rev],
    queryFn: () => api.catalogRevision(catalog, rev!),
    enabled: !!catalog && rev !== null && !all,
  });
  const selection: SubscriptionSelection = all ? { all: true } : picked;
  const save = useMutation({
    mutationFn: () => complianceApi.subscribe(ctx.key, { catalog, revision: rev!, selection }),
    onSuccess: async (s) => {
      toast(t('compliance.sub.added', { catalog: s.catalog, n: s.controlCount }));
      await ctx.refresh();
      onClose();
    },
  });
  const nothingPicked = !all && picked.groups.length === 0 && picked.controls.length === 0;

  return (
    <Dialog title={t('compliance.sub.add')} onClose={onClose} className="wide-dialog">
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          if (catalog && rev !== null && !nothingPicked) save.mutate();
        }}
      >
        {catalogs.isPending && <Loading />}
        <ErrorBox error={catalogs.error} onRetry={() => void catalogs.refetch()} />
        {catalogs.data && available.length === 0 && (
          <p className="muted">{t('compliance.sub.noneAvailable')}</p>
        )}
        {available.length > 0 && (
          <label>
            {t('compliance.sub.catalog')}
            <select
              value={catalog}
              required
              autoFocus
              onChange={(e) => {
                setCatalog(e.target.value);
                setRevision(null);
                setPicked(emptySelection());
              }}
            >
              <option value="">{t('compliance.sub.pickCatalog')}</option>
              {available.map((c) => (
                <option key={c.key} value={c.key}>
                  {c.key} – {c.title} (r{c.latestApproved})
                </option>
              ))}
            </select>
          </label>
        )}
        {catalog && (
          <>
            <ErrorBox error={revisions.error} />
            <label>
              {t('compliance.sub.revision')}
              <select
                value={rev ?? ''}
                onChange={(e) => setRevision(Number(e.target.value))}
                disabled={approved.length === 0}
              >
                {approved.map((r) => (
                  <option key={r.number} value={r.number}>
                    r{r.number} ·{' '}
                    {t('compliance.sub.approvedOn', { date: formatDate(r.approvedAt) })}
                  </option>
                ))}
              </select>
            </label>
            <fieldset>
              <legend>{t('compliance.sub.selection')}</legend>
              <label className="inline">
                <input type="radio" name="sel" checked={all} onChange={() => setAll(true)} />
                {t('compliance.sub.selectAll')}
              </label>
              <label className="inline">
                <input type="radio" name="sel" checked={!all} onChange={() => setAll(false)} />
                {t('compliance.sub.selectSome')}
              </label>
            </fieldset>
            {!all && (
              <>
                {content.isPending && <Loading />}
                <ErrorBox error={content.error} />
                {content.data && (
                  <SelectionPicker rev={content.data} value={picked} onChange={setPicked} />
                )}
              </>
            )}
          </>
        )}
        <ErrorBox error={save.error} />
        <div className="actions">
          <button
            type="submit"
            className="primary"
            disabled={!catalog || rev === null || nothingPicked || save.isPending}
          >
            {t('compliance.sub.subscribe')}
          </button>
          <button type="button" onClick={onClose}>
            {t('common.cancel')}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function SelectionDialog({
  ctx,
  sub,
  onClose,
}: {
  ctx: ComplianceCtx;
  sub: SubscriptionView;
  onClose: () => void;
}) {
  const toast = useToast();
  const content = useQuery({
    queryKey: ['catalogRevision', sub.catalog, sub.revision],
    queryFn: () => api.catalogRevision(sub.catalog, sub.revision),
  });
  const [all, setAll] = useState(selectionIsAll(sub.selection));
  const [picked, setPicked] = useState<Picked>(
    selectionIsAll(sub.selection) ? emptySelection() : sub.selection,
  );
  const selection: SubscriptionSelection = all ? { all: true } : picked;
  const before = content.data ? selectedControlIds(content.data, sub.selection) : [];
  const after = content.data
    ? new Set(selectedControlIds(content.data, selection))
    : new Set<string>();
  const dropped = before.filter((id) => !after.has(id)).length;
  const save = useMutation({
    mutationFn: () => complianceApi.updateSubscription(ctx.key, sub, selection),
    onSuccess: async () => {
      toast(t('compliance.sub.selectionSaved'));
      await ctx.refresh();
      onClose();
    },
  });
  const stale = save.error instanceof ApiError && save.error.status === 412;
  const nothingPicked = !all && picked.groups.length === 0 && picked.controls.length === 0;
  return (
    <Dialog
      title={t('compliance.sub.selectionTitle', { catalog: sub.catalog, n: sub.revision })}
      onClose={onClose}
      className="wide-dialog"
    >
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!nothingPicked) save.mutate();
        }}
      >
        <fieldset>
          <legend>{t('compliance.sub.selection')}</legend>
          <label className="inline">
            <input type="radio" name="sel2" checked={all} onChange={() => setAll(true)} />
            {t('compliance.sub.selectAll')}
          </label>
          <label className="inline">
            <input type="radio" name="sel2" checked={!all} onChange={() => setAll(false)} />
            {t('compliance.sub.selectSome')}
          </label>
        </fieldset>
        {content.isPending && <Loading />}
        <ErrorBox error={content.error} />
        {content.data && !all && (
          <SelectionPicker rev={content.data} value={picked} onChange={setPicked} />
        )}
        {dropped > 0 && (
          <p className="alert warn small" role="note">
            {t('compliance.sub.dropWarning', { n: dropped })}
          </p>
        )}
        {stale ? (
          <p className="alert warn" role="alert">
            {t('compliance.conflict')}
          </p>
        ) : (
          <ErrorBox error={save.error} />
        )}
        <div className="actions">
          <button type="submit" className="primary" disabled={nothingPicked || save.isPending}>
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

/** Group/control tree with checkboxes (groups include sub-groups and their controls). */
function SelectionPicker({
  rev,
  value,
  onChange,
}: {
  rev: CatalogRevisionView;
  value: Picked;
  onChange: (v: Picked) => void;
}) {
  const [query, setQuery] = useState('');
  const tree = useMemo(() => buildCatalogTree(rev.groups, rev.controls), [rev]);
  const shown = useMemo(() => filterTree(tree, { query }), [tree, query]);
  const count = useMemo(() => selectedControlIds(rev, value).length, [rev, value]);
  return (
    <div className="selection-picker">
      <div className="toolbar">
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t('compliance.sub.filter')}
          aria-label={t('compliance.sub.filter')}
        />
        <span className="muted small" role="status">
          {t('compliance.sub.pickedCount', { n: count })}
        </span>
      </div>
      <ul className="plain sel-tree">
        {shown.map((n) => (
          <SelectionNode key={n.id} node={n} value={value} onChange={onChange} open={!!query} />
        ))}
      </ul>
    </div>
  );
}

function SelectionNode({
  node,
  value,
  onChange,
  open,
}: {
  node: TreeNode;
  value: Picked;
  onChange: (v: Picked) => void;
  open: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const isGroup = node.kind === 'group';
  const list = isGroup ? 'groups' : 'controls';
  const checked = value[list].includes(node.id);
  const title = isGroup ? node.group.title : node.control.title;
  const label = isGroup ? node.id : (node.control.label ?? node.id);
  const showChildren = node.children.length > 0 && (expanded || open);
  return (
    <li className={`sel-node sel-${node.kind}`}>
      <div className="sel-row">
        {node.children.length > 0 ? (
          <button
            type="button"
            className="ghost small sel-toggle"
            aria-expanded={showChildren}
            aria-label={t(showChildren ? 'compliance.sub.collapse' : 'compliance.sub.expand', {
              id: node.id,
            })}
            onClick={() => setExpanded((x) => !x)}
          >
            {showChildren ? '▾' : '▸'}
          </button>
        ) : (
          <span className="sel-toggle" aria-hidden="true" />
        )}
        <label className="inline">
          <input
            type="checkbox"
            checked={checked}
            onChange={() => onChange(toggleInSelection(value, list, node.id))}
          />
          <code>{label}</code> <span>{title}</span>
          {isGroup && <span className="muted small"> · {t('compliance.sub.groupHint')}</span>}
        </label>
      </div>
      {showChildren && (
        <ul className="plain">
          {node.children.map((c) => (
            <SelectionNode key={c.id} node={c} value={value} onChange={onChange} open={open} />
          ))}
        </ul>
      )}
    </li>
  );
}

function UpgradeDialog({
  ctx,
  sub,
  coverage,
  onClose,
}: {
  ctx: ComplianceCtx;
  sub: SubscriptionView;
  coverage: ComplianceCoverageView;
  onClose: () => void;
}) {
  const toast = useToast();
  const to = sub.latestApproved ?? sub.revision;
  const diff = useQuery({
    queryKey: ['catalogDiff', sub.catalog, sub.revision, to],
    queryFn: () => api.catalogDiff(sub.catalog, sub.revision, to),
  });
  const controls = coverage.catalogs.find((c) => c.catalog === sub.catalog)?.controls ?? [];
  const preview = diff.data
    ? upgradePreview(
        diff.data,
        controls.filter((c) => c.inRevision).map((c) => c.id),
        controls.filter((c) => c.applicability).map((c) => c.id),
      )
    : null;
  const stale = new Set(preview?.staleIds ?? []);
  const upgrade = useMutation({
    mutationFn: () => complianceApi.upgradeSubscription(ctx.key, sub, to),
    onSuccess: async () => {
      toast(t('compliance.sub.upgraded', { catalog: sub.catalog, n: to }));
      await ctx.refresh();
      onClose();
    },
  });
  const conflict = upgrade.error instanceof ApiError && upgrade.error.status === 412;
  return (
    <Dialog
      title={t('compliance.sub.upgradeTitle', { catalog: sub.catalog, from: sub.revision, to })}
      onClose={onClose}
      className="wide-dialog"
    >
      <p className="muted">{t('compliance.sub.upgradeHelp')}</p>
      {diff.isPending && <Loading />}
      <ErrorBox error={diff.error} onRetry={() => void diff.refetch()} />
      {preview && (
        <>
          <p role="status">
            {t('compliance.sub.upgradeSummary', {
              affected: preview.affected.length,
              stale: preview.staleIds.length,
              added: preview.added.length,
            })}{' '}
            <Link to={catalogDiffPath(sub.catalog, sub.revision, to)}>
              {t('compliance.sub.fullDiff')}
            </Link>
          </p>
          {preview.affected.length > 0 && (
            <ul className="plain upgrade-list">
              {preview.affected.map((c) => {
                const oldId = c.change === 'renamed' ? (c.previousId ?? c.id) : c.id;
                return (
                  <li key={`${c.change}:${c.id}`} className={`diff-block change-${c.change}`}>
                    <h4>
                      <code>{c.change === 'renamed' ? `${oldId} → ${c.id}` : c.id}</code>{' '}
                      <span className={`badge change-${c.change}`}>
                        {t(`compliance.change.${c.change}` as const)}
                      </span>
                      {stale.has(oldId) && (
                        <span className="badge stale">{t('compliance.sub.willBeStale')}</span>
                      )}
                    </h4>
                    {c.before?.title !== c.after?.title && (
                      <p className="small">
                        <del>{c.before?.title}</del> {c.after && <ins>{c.after.title}</ins>}
                      </p>
                    )}
                    {c.before?.statement !== c.after?.statement && (
                      <TextDiff
                        before={c.before?.statement ?? null}
                        after={c.after?.statement ?? null}
                      />
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {preview.added.length > 0 && (
            <details>
              <summary>{t('compliance.sub.addedControls', { n: preview.added.length })}</summary>
              <ul className="plain small">
                {preview.added.map((c) => (
                  <li key={c.id}>
                    <code>{c.after?.label ?? c.id}</code> {c.after?.title}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
      {conflict ? (
        <p className="alert warn" role="alert">
          {t('compliance.conflict')}
        </p>
      ) : (
        <ErrorBox error={upgrade.error} />
      )}
      <div className="actions">
        <button
          type="button"
          className="primary"
          disabled={!preview || upgrade.isPending}
          onClick={() => upgrade.mutate()}
        >
          {t('compliance.sub.upgradeTo', { n: to })}
        </button>
        <button type="button" onClick={onClose}>
          {t('common.cancel')}
        </button>
      </div>
    </Dialog>
  );
}
