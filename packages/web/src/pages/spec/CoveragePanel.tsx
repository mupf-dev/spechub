import { useState } from 'react';
import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../api/client';
import type {
  CoverageCounts,
  CoverageStatus,
  ProjectRole,
  RevisionSummary,
  SpecContent,
} from '../../api/types';
import { coverageLabel, ErrorBox, Loading, Markdown, priorityLabel } from '../../components/common';
import { t } from '../../i18n';
import { coverageSegments, coverageSummary, filterCoverage } from '../../lib/coverage';
import { isContributor } from '../../lib/review';
import { RefChip, TaskChips } from '../../components/refs';

export { coverageLabel };

function CoverageBadge({ status }: { status: CoverageStatus }) {
  return <span className={`badge cov-${status}`}>{coverageLabel(status)}</span>;
}

/** Stacked bar plus counts in text (the text is the accessible form of the bar). */
function SummaryBar({ title, counts }: { title: string; counts: CoverageCounts }) {
  const segs = coverageSegments(counts);
  return (
    <div className="cov-summary">
      <div className="small">
        <strong>{title}</strong> <span className="muted">({counts.total})</span>{' '}
        {segs.map((s) => (
          <span key={s.status} className="cov-legend">
            <span className={`cov-dot cov-${s.status}`} aria-hidden="true" />
            {coverageLabel(s.status)} {s.count}
          </span>
        ))}
      </div>
      <div className="cov-bar" aria-hidden="true">
        {segs
          .filter((s) => s.count > 0)
          .map((s) => (
            <span
              key={s.status}
              className={`cov-seg cov-${s.status}`}
              style={{ width: `${s.percent}%` }}
              title={`${coverageLabel(s.status)}: ${s.count} (${s.percent} %)`}
            />
          ))}
      </div>
    </div>
  );
}

/**
 * Coverage of a spec revision (REQ-1.12): summary bars, requirement rows with nested criteria
 * coloured uncovered/covered/done/evidenced, filter "only uncovered", links to tasks.
 * Texts come from the revision content.
 */
export function CoveragePanel({
  project,
  spec,
  latestApproved,
  revisions,
  role,
}: {
  project: string;
  spec: string;
  latestApproved: number | null;
  revisions: RevisionSummary[] | undefined;
  role: ProjectRole | null | undefined;
}) {
  const [rev, setRev] = useState<number | undefined>(undefined);
  const [onlyUncovered, setOnlyUncovered] = useState(false);
  const shown = rev ?? latestApproved ?? undefined;
  const coverage = useQuery({
    queryKey: ['coverage', project, spec, shown ?? 'default'],
    queryFn: () => api.coverage(project, spec, shown),
    enabled: latestApproved !== null,
  });
  const revNo = coverage.data?.revision ?? shown;
  const tasks = useQuery({
    queryKey: ['tasks', project, { spec }],
    queryFn: () => api.tasks(project, { spec }),
  });
  const taskMap = new Map((tasks.data ?? []).map((x) => [x.key, x] as const));
  const content = useQuery({
    queryKey: ['spec', project, spec, revNo],
    queryFn: () => api.revision(project, spec, revNo!),
    enabled: revNo !== undefined,
  });
  const approved = (revisions ?? [])
    .filter((r) => r.status === 'approved' || r.status === 'superseded')
    .sort((a, b) => b.number - a.number);

  if (latestApproved === null)
    return (
      <section className="spec-section" aria-labelledby="coverage-title">
        <h2 id="coverage-title">{t('coverage.title')}</h2>
        <p className="muted">{t('coverage.noApproved')}</p>
      </section>
    );

  const texts = textsOf(content.data?.content);
  const rows = coverage.data ? filterCoverage(coverage.data.requirements, onlyUncovered) : [];
  const summary = coverage.data ? coverageSummary(coverage.data) : null;

  return (
    <section className="spec-section coverage" aria-labelledby="coverage-title">
      <div className="section-head">
        <h2 id="coverage-title" tabIndex={-1}>
          {t('coverage.title')}
        </h2>
        <label className="inline small">
          {t('plan.revision')}
          <select value={shown ?? ''} onChange={(e) => setRev(Number(e.target.value))}>
            {approved.map((r) => (
              <option key={r.number} value={r.number}>
                r{r.number}
                {r.status === 'superseded' ? ` (${t('status.superseded')})` : ''}
              </option>
            ))}
          </select>
        </label>
        <label className="inline small">
          <input
            type="checkbox"
            checked={onlyUncovered}
            onChange={(e) => setOnlyUncovered(e.target.checked)}
          />
          {t('coverage.onlyUncovered')}
        </label>
        {isContributor(role) && (
          <Link
            className="small"
            to={`/projects/${encodeURIComponent(project)}?tab=plans&create=1&spec=${encodeURIComponent(spec)}`}
          >
            {t('plans.new')}
          </Link>
        )}
      </div>
      {coverage.isPending && <Loading />}
      <ErrorBox error={coverage.error} onRetry={() => void coverage.refetch()} />
      <ErrorBox error={content.error} />
      {summary && (
        <>
          <SummaryBar title={t('section.requirements')} counts={summary.requirements} />
          <SummaryBar title={t('section.criteria')} counts={summary.criteria} />
        </>
      )}
      {coverage.data && rows.length === 0 && (
        <p className="muted">{onlyUncovered ? t('coverage.allCovered') : t('common.empty')}</p>
      )}
      {rows.length > 0 && (
        <ul className="plain cov-rows">
          {rows.map((r) => (
            <li key={r.key} className={`cov-row cov-row-${r.status}`}>
              <div className="cov-head">
                <RefChip project={project} refKey={r.key} kind="req" spec={spec} />{' '}
                <span className={`badge prio-${r.priority}`}>{priorityLabel(r.priority)}</span>
                <CoverageBadge status={r.status} />
                <TaskChips project={project} keys={r.tasks} tasks={taskMap} />
              </div>
              {texts.get(r.key) && <Markdown source={texts.get(r.key)!} className="small" />}
              {r.criteria.length > 0 && (
                <ul className="plain cov-criteria">
                  {r.criteria.map((c) => (
                    <li key={c.key} className={`cov-row cov-row-${c.status}`}>
                      <div className="cov-head">
                        <RefChip project={project} refKey={c.key} kind="ac" spec={spec} />{' '}
                        <CoverageBadge status={c.status} />
                        <TaskChips project={project} keys={c.tasks} tasks={taskMap} />
                      </div>
                      {texts.get(c.key) && (
                        <Markdown source={texts.get(c.key)!} className="small" />
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function textsOf(c: SpecContent | undefined): Map<string, string> {
  const m = new Map<string, string>();
  for (const r of c?.requirements ?? []) {
    m.set(r.key, r.text);
    for (const ac of r.criteria) m.set(ac.key, ac.text);
  }
  return m;
}
