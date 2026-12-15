import type { ComplianceCoverageView, ProjectControlSummary } from '../../api/compliance-types';
import { RefChip } from '../../components/refs';
import { t } from '../../i18n';
import { emptyControlFilter, isGap, type ControlFilter } from '../../lib/compliance';
import type { ComplianceCtx } from './context';
import { CoverageBadge, DeadlineBadge, StaleMark } from './parts';

/** Subscribed controls with status filter (REQ-2.5); a row opens the decision dialog. */
export function ControlsTable({
  ctx,
  coverage,
  controls,
  total,
  filter,
  onFilter,
  onOpen,
}: {
  ctx: ComplianceCtx;
  coverage: ComplianceCoverageView;
  controls: ProjectControlSummary[];
  total: number;
  filter: ControlFilter;
  onFilter: (f: ControlFilter) => void;
  onOpen: (catalog: string, id: string) => void;
}) {
  const filtering =
    filter.statuses.length > 0 ||
    !!filter.catalog ||
    !!filter.query.trim() ||
    filter.gapsOnly ||
    filter.staleOnly ||
    filter.proposalsOnly;
  return (
    <section className="compliance-controls" aria-labelledby="cctl-title">
      <div className="section-head">
        <h2 id="cctl-title">{t('compliance.controls.title')}</h2>
        <span className="muted small" role="status">
          {t('compliance.controls.count', { n: controls.length, total })}
        </span>
      </div>
      <div className="toolbar compliance-filter">
        <input
          type="search"
          value={filter.query}
          onChange={(e) => onFilter({ ...filter, query: e.target.value })}
          placeholder={t('compliance.filter.query')}
          aria-label={t('compliance.filter.query')}
        />
        {coverage.catalogs.length > 1 && (
          <select
            value={filter.catalog}
            onChange={(e) => onFilter({ ...filter, catalog: e.target.value })}
            aria-label={t('compliance.filter.catalog')}
          >
            <option value="">{t('compliance.filter.allCatalogs')}</option>
            {coverage.catalogs.map((c) => (
              <option key={c.catalog} value={c.catalog}>
                {c.catalog} – {c.title}
              </option>
            ))}
          </select>
        )}
        <label className="inline">
          <input
            type="checkbox"
            checked={filter.gapsOnly}
            onChange={(e) => onFilter({ ...filter, gapsOnly: e.target.checked })}
          />
          {t('compliance.filter.gaps')}
        </label>
        <label className="inline">
          <input
            type="checkbox"
            checked={filter.proposalsOnly}
            onChange={(e) => onFilter({ ...filter, proposalsOnly: e.target.checked })}
          />
          {t('compliance.filter.proposals')}
        </label>
        {filtering && (
          <button
            type="button"
            className="ghost small"
            onClick={() => onFilter(emptyControlFilter())}
          >
            {t('compliance.filter.reset')}
          </button>
        )}
      </div>
      {controls.length === 0 ? (
        <p className="muted">{t('compliance.controls.none')}</p>
      ) : (
        <table className="table compliance-table">
          <thead>
            <tr>
              <th>{t('compliance.controls.control')}</th>
              <th>{t('compliance.controls.status')}</th>
              <th>{t('compliance.controls.mapping')}</th>
              <th>{t('compliance.controls.tasks')}</th>
            </tr>
          </thead>
          <tbody>
            {controls.map((c) => {
              const a = c.applicability;
              return (
                <tr
                  key={`${c.catalog}/${c.id}`}
                  className={isGap(c) ? 'gap-row' : undefined}
                  data-status={c.status}
                >
                  <td>
                    <button
                      type="button"
                      className="link-button control-open"
                      onClick={() => onOpen(c.catalog, c.id)}
                      aria-label={t('compliance.controls.open', { id: `${c.catalog} ${c.id}` })}
                    >
                      <code>
                        {c.catalog} {c.label ?? c.id}
                      </code>{' '}
                      <span>{c.title}</span>
                    </button>
                    {!c.inRevision && (
                      <span className="badge st-removed">{t('compliance.controls.removed')}</span>
                    )}
                  </td>
                  <td>
                    <CoverageBadge status={c.status} />
                    {c.stale && <StaleMark />}
                    {c.openProposals > 0 && (
                      <span className="badge proposals">
                        {t('compliance.controls.proposals', { n: c.openProposals })}
                      </span>
                    )}
                  </td>
                  <td className="mapping-cell">
                    {a?.scope === 'project' && a.status !== 'not_applicable' && (
                      <span className="badge scope-project">{t('compliance.scope.project')}</span>
                    )}
                    {a?.requirements.map((r) => (
                      <RefChip key={r} project={ctx.key} refKey={r} kind="req" />
                    ))}
                    {a?.status === 'not_applicable' && (
                      <span className="muted small clip" title={a.justification}>
                        {a.justification}
                      </span>
                    )}
                    {a?.deviation && a.status === 'deviation' && (
                      <DeadlineBadge
                        deviation={a.deviation}
                        today={ctx.today}
                        reminderDays={ctx.reminderDays}
                      />
                    )}
                  </td>
                  <td>
                    {c.tasks.map((k) => (
                      <RefChip key={k} project={ctx.key} refKey={k} kind="task" />
                    ))}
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
