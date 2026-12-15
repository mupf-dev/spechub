import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { complianceApi } from '../../api/compliance';
import type {
  ApplicabilityProposalView,
  ApplicabilityStatus,
  BulkProposalResult,
} from '../../api/compliance-types';
import { ErrorBox } from '../../components/common';
import { Dialog } from '../../components/Dialog';
import { useToast } from '../../components/toast';
import { formatDate, t } from '../../i18n';
import {
  allState,
  chunks,
  countByProposedStatus,
  emptyProposalFilter,
  failedItems,
  filterProposals,
  isFiltering,
  mergeResults,
  proposalCatalogs,
  proposalMappingText,
  toggleAll,
  toggleOne,
  visibleSelection,
  type ProposalFilter,
} from '../../lib/proposals';
import type { ComplianceCtx } from './context';
import { ApplicabilitySummary, applicabilityLabel } from './parts';

const STATUSES: ApplicabilityStatus[] = ['applicable', 'not_applicable', 'deviation'];

/**
 * Inbox of open mapping proposals (agents' `propose_mapping`, contributors; AC-2.16.2) with
 * bulk review (REQ-2.18): filters, selection, review table, accept/reject the selection and a
 * result summary listing the proposals that failed.
 */
export function ProposalsSection({
  ctx,
  proposals,
  titles,
  initialCatalog,
  onOpen,
}: {
  ctx: ComplianceCtx;
  proposals: ApplicabilityProposalView[];
  /** Control titles by `CATALOG/id` (from the coverage). */
  titles: Map<string, string>;
  /** Catalog filter from the URL (`?proposals=<catalog>`, inbox link). */
  initialCatalog?: string;
  onOpen: (catalog: string, id: string) => void;
}) {
  const toast = useToast();
  const [filter, setFilter] = useState<ProposalFilter>(() =>
    emptyProposalFilter(initialCatalog ?? ''),
  );
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [dialog, setDialog] = useState<'accept' | 'reject' | null>(null);
  const [result, setResult] = useState<BulkProposalResult | null>(null);
  const catalogs = useMemo(() => proposalCatalogs(proposals), [proposals]);
  const shown = useMemo(() => filterProposals(proposals, filter), [proposals, filter]);
  const ids = useMemo(() => visibleSelection(selected, shown), [selected, shown]);
  const state = allState(selected, shown);
  const manage = ctx.rights.manage;
  const sectionRef = useRef<HTMLElement>(null);

  // Opened from the inbox (`?proposals=<catalog>`): bring the list into view.
  useEffect(() => {
    if (initialCatalog) sectionRef.current?.scrollIntoView?.({ block: 'start' });
  }, [initialCatalog]);

  const decide = useMutation({
    mutationFn: async (v: { action: 'accept' | 'reject'; text: string }) => {
      const rs: BulkProposalResult[] = [];
      for (const part of chunks(ids))
        rs.push(
          v.action === 'accept'
            ? await complianceApi.acceptProposals(ctx.key, part, v.text || undefined)
            : await complianceApi.rejectProposals(ctx.key, part, v.text),
        );
      return mergeResults(rs)!;
    },
    onSuccess: async (r) => {
      setResult(r);
      setDialog(null);
      setSelected(new Set());
      toast(
        t(
          r.action === 'accept' ? 'compliance.bulk.acceptedToast' : 'compliance.bulk.rejectedToast',
          {
            n: r.succeeded,
          },
        ),
      );
      await ctx.refresh();
    },
  });

  return (
    <section className="compliance-proposals" aria-labelledby="cprop-title" ref={sectionRef}>
      <div className="section-head">
        <h2 id="cprop-title">{t('compliance.prop.title', { n: proposals.length })}</h2>
        <span className="muted small" role="status">
          {t('compliance.bulk.shown', { n: shown.length, total: proposals.length })}
        </span>
      </div>
      <p className="muted small">{t('compliance.prop.help')}</p>

      <div className="toolbar compliance-filter">
        {catalogs.length > 1 || filter.catalog ? (
          <select
            value={filter.catalog}
            onChange={(e) => setFilter({ ...filter, catalog: e.target.value })}
            aria-label={t('compliance.filter.catalog')}
          >
            <option value="">{t('compliance.filter.allCatalogs')}</option>
            {catalogs.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        ) : null}
        <select
          value={filter.status}
          onChange={(e) =>
            setFilter({ ...filter, status: e.target.value as ProposalFilter['status'] })
          }
          aria-label={t('compliance.bulk.filterStatus')}
        >
          <option value="">{t('compliance.bulk.allStatuses')}</option>
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {applicabilityLabel(s)}
            </option>
          ))}
        </select>
        <select
          value={filter.kind}
          onChange={(e) => setFilter({ ...filter, kind: e.target.value as ProposalFilter['kind'] })}
          aria-label={t('compliance.bulk.filterKind')}
        >
          <option value="">{t('compliance.bulk.allProposers')}</option>
          <option value="agent">{t('compliance.bulk.byAgents')}</option>
          <option value="human">{t('compliance.bulk.byHumans')}</option>
        </select>
        {isFiltering(filter) && (
          <button
            type="button"
            className="ghost small"
            onClick={() => setFilter(emptyProposalFilter())}
          >
            {t('compliance.filter.reset')}
          </button>
        )}
      </div>

      {manage && (
        <div className="toolbar bulk-bar" role="group" aria-label={t('compliance.bulk.actions')}>
          <span className="muted small">{t('compliance.bulk.selected', { n: ids.length })}</span>
          <button
            type="button"
            className="primary small"
            disabled={ids.length === 0 || decide.isPending}
            onClick={() => setDialog('accept')}
          >
            {t('compliance.bulk.accept')}
          </button>
          <button
            type="button"
            className="small"
            disabled={ids.length === 0 || decide.isPending}
            onClick={() => setDialog('reject')}
          >
            {t('compliance.bulk.reject')}
          </button>
        </div>
      )}

      {result && <BulkResult result={result} onClose={() => setResult(null)} />}

      {shown.length === 0 ? (
        <p className="muted">{t('compliance.bulk.none')}</p>
      ) : (
        <table className="table compliance-table proposal-table">
          <thead>
            <tr>
              {manage && (
                <th className="select-cell">
                  <input
                    type="checkbox"
                    aria-label={t('compliance.bulk.selectAll', { n: shown.length })}
                    title={t('compliance.bulk.selectAll', { n: shown.length })}
                    checked={state === 'all'}
                    ref={(el) => {
                      if (el) el.indeterminate = state === 'some';
                    }}
                    onChange={() => setSelected(toggleAll(selected, shown))}
                  />
                </th>
              )}
              <th>{t('compliance.controls.control')}</th>
              <th>{t('compliance.bulk.proposedStatus')}</th>
              <th>{t('compliance.bulk.mapping')}</th>
              <th>{t('compliance.bulk.proposer')}</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((p) => (
              <ProposalRow
                key={p.id}
                ctx={ctx}
                p={p}
                title={titles.get(`${p.catalog}/${p.control}`) ?? ''}
                selectable={manage}
                selected={selected.has(p.id)}
                onToggle={() => setSelected(toggleOne(selected, p.id))}
                onOpen={onOpen}
              />
            ))}
          </tbody>
        </table>
      )}
      {manage && shown.length > 0 && (
        <button
          type="button"
          className="ghost small"
          onClick={() => setSelected(toggleAll(selected, shown))}
        >
          {state === 'all'
            ? t('compliance.bulk.selectNone')
            : t('compliance.bulk.selectAll', { n: shown.length })}
        </button>
      )}

      {dialog && (
        <BulkDialog
          action={dialog}
          counts={countByProposedStatus(proposals, ids)}
          total={ids.length}
          pending={decide.isPending}
          error={decide.error}
          onConfirm={(text) => decide.mutate({ action: dialog, text })}
          onClose={() => {
            setDialog(null);
            decide.reset();
          }}
        />
      )}
    </section>
  );
}

function ProposalRow({
  ctx,
  p,
  title,
  selectable,
  selected,
  onToggle,
  onOpen,
}: {
  ctx: ComplianceCtx;
  p: ApplicabilityProposalView;
  title: string;
  selectable: boolean;
  selected: boolean;
  onToggle: () => void;
  onOpen: (catalog: string, id: string) => void;
}) {
  const owner = ctx.members.find((m) => m.userId === p.proposed.deviation?.owner);
  const short = proposalMappingText(p);
  return (
    <tr data-status={p.proposed.status} aria-selected={selectable ? selected : undefined}>
      {selectable && (
        <td className="select-cell">
          <input
            type="checkbox"
            checked={selected}
            onChange={onToggle}
            aria-label={t('compliance.bulk.selectOne', { id: `${p.catalog} ${p.control}` })}
          />
        </td>
      )}
      <td>
        <button
          type="button"
          className="link-button control-open"
          onClick={() => onOpen(p.catalog, p.control)}
          aria-label={t('compliance.controls.open', { id: `${p.catalog} ${p.control}` })}
        >
          <code>
            {p.catalog} {p.control}
          </code>{' '}
          {title && <span>{title}</span>}
        </button>
      </td>
      <td>
        <span className="badge">{applicabilityLabel(p.proposed.status)}</span>
      </td>
      <td className="mapping-cell">
        <details>
          <summary>
            <span className="clip" title={short}>
              {short || '–'}
            </span>
          </summary>
          <div className="small proposal-detail">
            <p>
              <ApplicabilitySummary input={p.proposed} ownerLabel={owner?.displayName} />
            </p>
            {p.proposed.justification && (
              <p>
                <span className="muted">{t('compliance.field.justification')}:</span>{' '}
                {p.proposed.justification}
              </p>
            )}
            {p.note && (
              <blockquote className="quote" aria-label={t('compliance.prop.note')}>
                {p.note}
              </blockquote>
            )}
          </div>
        </details>
      </td>
      <td className="small">
        {p.proposedBy}{' '}
        <span className="muted">
          ({t(p.proposedByKind === 'agent' ? 'compliance.prop.agent' : 'compliance.prop.human')},{' '}
          {formatDate(p.createdAt)})
        </span>
      </td>
    </tr>
  );
}

/** Confirm dialog: counts per proposed status (accept) or the required reason (reject). */
function BulkDialog({
  action,
  counts,
  total,
  pending,
  error,
  onConfirm,
  onClose,
}: {
  action: 'accept' | 'reject';
  counts: Record<ApplicabilityStatus, number>;
  total: number;
  pending: boolean;
  error: unknown;
  onConfirm: (text: string) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState('');
  const accept = action === 'accept';
  const blocked = !accept && !text.trim();
  return (
    <Dialog
      title={t(accept ? 'compliance.bulk.acceptTitle' : 'compliance.bulk.rejectTitle', {
        n: total,
      })}
      onClose={onClose}
    >
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!blocked) onConfirm(text.trim());
        }}
      >
        <ul className="plain bulk-counts">
          {STATUSES.filter((s) => counts[s] > 0).map((s) => (
            <li key={s}>
              <b>{counts[s]}</b> {applicabilityLabel(s)}
            </li>
          ))}
        </ul>
        {accept && counts.deviation > 0 && (
          <p className="alert warn small" role="note">
            {t('compliance.bulk.deviationNote', { n: counts.deviation })}
          </p>
        )}
        <label>
          {t(accept ? 'compliance.bulk.note' : 'compliance.prop.reason')}
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={2}
            maxLength={5000}
            required={!accept}
            autoFocus
          />
        </label>
        <ErrorBox error={error} />
        <div className="actions">
          <button
            type="submit"
            className={accept ? 'primary' : 'danger'}
            disabled={blocked || pending}
          >
            {t(accept ? 'compliance.bulk.acceptConfirm' : 'compliance.bulk.rejectConfirm', {
              n: total,
            })}
          </button>
          <button type="button" onClick={onClose}>
            {t('common.cancel')}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

/** Summary after a bulk decision; failed proposals with code and hint. */
function BulkResult({ result, onClose }: { result: BulkProposalResult; onClose: () => void }) {
  const failed = failedItems(result);
  const accept = result.action === 'accept';
  return (
    <div
      className={`alert${failed.length ? ' warn' : ''} bulk-result`}
      role="status"
      aria-live="polite"
    >
      <p>
        {t(accept ? 'compliance.bulk.resultAccepted' : 'compliance.bulk.resultRejected', {
          n: result.succeeded,
          total: result.requested,
        })}
        {failed.length > 0 && ` ${t('compliance.bulk.resultFailed', { n: failed.length })}`}
      </p>
      {accept && result.deviationsPendingApproval > 0 && (
        <p className="small">
          {t('compliance.bulk.resultDeviations', { n: result.deviationsPendingApproval })}
        </p>
      )}
      {failed.length > 0 && (
        <ul className="small bulk-failures">
          {failed.map((i) => (
            <li key={i.id}>
              <code>{i.catalog && i.control ? `${i.catalog} ${i.control}` : i.id}</code>:{' '}
              {i.error?.message}
              {i.error?.hint && <span className="muted"> – {i.error.hint}</span>}{' '}
              <span className="muted">({i.error?.code})</span>
            </li>
          ))}
        </ul>
      )}
      <button type="button" className="ghost small" onClick={onClose}>
        {t('compliance.bulk.dismiss')}
      </button>
    </div>
  );
}
