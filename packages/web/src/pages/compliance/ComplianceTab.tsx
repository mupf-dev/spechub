import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { complianceApi } from '../../api/compliance';
import type { ControlCoverageStatus, SoaFormat } from '../../api/compliance-types';
import type { ProjectView } from '../../api/types';
import { ErrorBox, Loading } from '../../components/common';
import { t } from '../../i18n';
import {
  allControls,
  controlParam,
  COVERAGE_STATUSES,
  countByStatus,
  emptyControlFilter,
  filterControls,
  parseControlParam,
  type ControlFilter,
} from '../../lib/compliance';
import { ApplicabilityDialog } from './ApplicabilityDialog';
import { coverageQuery, openProposalsQuery, subscriptionsQuery, useComplianceCtx } from './context';
import { ControlsTable } from './ControlsTable';
import { DeviationsSection } from './DeviationsSection';
import { coverageStatusLabel } from './parts';
import { ProposalsSection } from './ProposalsSection';
import { SubscriptionsSection } from './SubscriptionsSection';
import '../../styles/compliance.css';

const SOA_FORMATS: SoaFormat[] = ['csv', 'json', 'markdown', 'oscal'];

/**
 * Project tab "Compliance" (`?tab=compliance`, `g c`; SPEC-2 REQ-2.3–2.6, 2.12, 2.13):
 * coverage summary with gaps and SoA export, subscriptions, proposals inbox, deviations and
 * the control table; `?control=<CATALOG>/<id>` opens the decision of one control,
 * `?proposals=<CATALOG>` filters the proposals inbox (link from „Zu erledigen“, REQ-2.18).
 */
export function ComplianceTab({ project }: { project: ProjectView }) {
  const ctx = useComplianceCtx(project);
  const key = project.key;
  const [params, setParams] = useSearchParams();
  const coverage = useQuery(coverageQuery(key));
  const subs = useQuery(subscriptionsQuery(key));
  const proposals = useQuery(openProposalsQuery(key));
  const [filter, setFilter] = useState<ControlFilter>(emptyControlFilter);
  const controls = useMemo(() => allControls(coverage.data), [coverage.data]);
  const counts = useMemo(() => countByStatus(controls), [controls]);
  const shown = useMemo(() => filterControls(controls, filter), [controls, filter]);
  const open = parseControlParam(params.get('control'));
  const proposalCatalog = params.get('proposals') ?? undefined;
  const titles = useMemo(
    () => new Map(controls.map((c) => [`${c.catalog}/${c.id}`, c.title])),
    [controls],
  );

  const openControl = (catalog: string, id: string) => {
    const next = new URLSearchParams(params);
    next.set('tab', 'compliance');
    next.set('control', controlParam(catalog, id));
    setParams(next);
  };
  const closeControl = () => {
    const next = new URLSearchParams(params);
    next.delete('control');
    setParams(next, { replace: true });
  };
  const toggleStatus = (s: ControlCoverageStatus) =>
    setFilter((f) => ({
      ...f,
      statuses: f.statuses.includes(s) ? f.statuses.filter((x) => x !== s) : [...f.statuses, s],
    }));

  if (coverage.isPending || subs.isPending) return <Loading />;
  const error = coverage.error ?? subs.error;
  if (error)
    return (
      <ErrorBox
        error={error}
        onRetry={() => {
          void coverage.refetch();
          void subs.refetch();
        }}
      />
    );
  const summary = coverage.data!.summary;
  const subscriptions = subs.data!;

  return (
    <div className="compliance-tab">
      {subscriptions.length > 0 && (
        <section className="card compliance-summary" aria-labelledby="cs-title">
          <div className="cs-head">
            <h2 id="cs-title">{t('compliance.coverage.title')}</h2>
            <p className="cs-gaps">
              <span className={`cs-gap-count${summary.gaps > 0 ? ' has-gaps' : ''}`}>
                {summary.gaps}
              </span>{' '}
              {t('compliance.coverage.gaps', { total: summary.total })}
            </p>
            <div className="soa-export" role="group" aria-label={t('compliance.soa.label')}>
              <span className="muted small">{t('compliance.soa.label')}</span>
              {SOA_FORMATS.map((f) => (
                <a
                  key={f}
                  className="button ghost small"
                  href={complianceApi.soaUrl(key, f)}
                  download
                >
                  {t(`compliance.soa.${f}` as const)}
                </a>
              ))}
            </div>
          </div>
          <p className="muted small">{t('compliance.coverage.help')}</p>
          <div className="cs-chips" role="group" aria-label={t('compliance.filter.status')}>
            {COVERAGE_STATUSES.map((s) => (
              <button
                key={s}
                type="button"
                className="cfilter"
                aria-pressed={filter.statuses.includes(s)}
                disabled={counts[s] === 0 && !filter.statuses.includes(s)}
                onClick={() => toggleStatus(s)}
              >
                {coverageStatusLabel(s)} <b>{counts[s]}</b>
              </button>
            ))}
            {summary.stale > 0 && (
              <button
                type="button"
                className="cfilter"
                aria-pressed={filter.staleOnly}
                onClick={() => setFilter((f) => ({ ...f, staleOnly: !f.staleOnly }))}
              >
                {t('compliance.stale')} <b>{summary.stale}</b>
              </button>
            )}
          </div>
        </section>
      )}

      <SubscriptionsSection ctx={ctx} subscriptions={subscriptions} coverage={coverage.data!} />

      <ErrorBox error={proposals.error} onRetry={() => void proposals.refetch()} />
      {proposals.data && proposals.data.length > 0 && (
        <ProposalsSection
          key={proposalCatalog ?? ''}
          ctx={ctx}
          proposals={proposals.data}
          titles={titles}
          {...(proposalCatalog && { initialCatalog: proposalCatalog })}
          onOpen={openControl}
        />
      )}

      <DeviationsSection ctx={ctx} controls={controls} onOpen={openControl} />

      {subscriptions.length > 0 && (
        <ControlsTable
          ctx={ctx}
          coverage={coverage.data!}
          controls={shown}
          total={controls.length}
          filter={filter}
          onFilter={setFilter}
          onOpen={openControl}
        />
      )}

      {open && (
        <ApplicabilityDialog
          key={`${open.catalog}/${open.control}`}
          ctx={ctx}
          catalog={open.catalog}
          control={open.control}
          onClose={closeControl}
        />
      )}
    </div>
  );
}
