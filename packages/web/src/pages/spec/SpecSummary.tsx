import type { ReactNode } from 'react';
import type { CoverageView, DecisionSummary, PlanSummary, QuestionView } from '../../api/types';
import { coverageLabel } from '../../components/common';
import { CoverageDot } from '../../components/LinksPanel';
import { RefChip } from '../../components/refs';
import { t } from '../../i18n';
import { coverageSummary, coveredPercent, coverageSegments } from '../../lib/coverage';
import { planTaskCounts } from '../../lib/tasks';

function Card({
  label,
  children,
  className,
}: {
  label: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`sum-card${className ? ` ${className}` : ''}`}>
      <h2 className="sum-label">{label}</h2>
      {children}
    </section>
  );
}

/**
 * Summary cards of the spec page (design C): coverage of the latest approved revision,
 * decisions, plan state and open questions answer „wo stehen wir?“ before the details.
 */
export function SpecSummary({
  project,
  latestApproved,
  coverage,
  decisions,
  plans,
  questions,
  onCoverage,
  onQuestions,
}: {
  project: string;
  latestApproved: number | null;
  coverage: CoverageView | undefined;
  decisions: DecisionSummary[] | undefined;
  plans: PlanSummary[] | undefined;
  questions: QuestionView[] | undefined;
  onCoverage: () => void;
  onQuestions: () => void;
}) {
  const sum = coverage ? coverageSummary(coverage).requirements : null;
  // Bar and legend from the best to the worst state.
  const segs = sum ? [...coverageSegments(sum)].reverse() : [];
  const accepted = decisions?.filter((d) => d.status === 'accepted').length ?? 0;
  const proposed = decisions?.filter((d) => d.status === 'proposed').length ?? 0;
  const plan = plans?.[0];
  const counts = plan ? planTaskCounts(plan) : null;
  const open = questions?.filter((q) => q.status === 'open') ?? [];
  const blocking = open.filter((q) => q.blocking).length;

  return (
    <div className="summary" role="region" aria-label={t('summary.title')}>
      <Card
        className="sum-cov"
        label={
          latestApproved !== null
            ? t('summary.coverage', { n: latestApproved })
            : t('coverage.title')
        }
      >
        {sum ? (
          <>
            <p className="sum-val">
              <button type="button" className="sum-link" onClick={onCoverage}>
                {coveredPercent(sum)} %
              </button>
              <span>{t('summary.ofRequirements', { n: sum.total })}</span>
            </p>
            <div
              className="cov-bar"
              role="img"
              aria-label={segs.map((s) => `${coverageLabel(s.status)} ${s.count}`).join(', ')}
            >
              {segs
                .filter((s) => s.count > 0)
                .map((s) => (
                  <span
                    key={s.status}
                    className={`cov-seg cov-${s.status}`}
                    style={{ flexGrow: s.count }}
                  />
                ))}
            </div>
            <p className="sum-legend" aria-hidden="true">
              {segs.map((s) => (
                <span key={s.status} className="sum-legend-item">
                  <CoverageDot status={s.status} withLabel />
                  <span className="sum-n">{s.count}</span>
                </span>
              ))}
            </p>
          </>
        ) : (
          <>
            <p className="sum-val">–</p>
            <p className="sum-sub">
              {latestApproved === null ? t('coverage.noApproved') : t('common.loading')}
            </p>
          </>
        )}
      </Card>
      <Card label={t('spec.decisions')}>
        <p className="sum-val">{decisions ? decisions.length : '–'}</p>
        <p className="sum-sub">{t('summary.decisions', { a: accepted, p: proposed })}</p>
      </Card>
      <Card label={t('summary.plan')}>
        {plan ? (
          <>
            <p className="sum-val sum-plan">
              <RefChip
                project={project}
                refKey={plan.key}
                kind="plan"
                state={plan.stale ? 'stale' : null}
              />
              {plans!.length > 1 && (
                <span className="sum-more">{t('summary.morePlans', { n: plans!.length - 1 })}</span>
              )}
            </p>
            <p className="sum-sub">
              {plan.stale && (
                <span className="badge st-stale">
                  <span className="badge-glyph" aria-hidden="true">
                    !
                  </span>
                  {t('summary.stale')}
                </span>
              )}
              {counts && t('plans.taskCounts', { done: counts.done, total: counts.total })}
            </p>
          </>
        ) : (
          <>
            <p className="sum-val">–</p>
            <p className="sum-sub">{plans ? t('summary.noPlan') : t('common.loading')}</p>
          </>
        )}
      </Card>
      <Card label={t('summary.questions')}>
        <p className="sum-val">
          {questions ? (
            <button type="button" className="sum-link" onClick={onQuestions}>
              {open.length}
            </button>
          ) : (
            '–'
          )}
        </p>
        <p className="sum-sub">
          {blocking > 0
            ? t('summary.blocking', { n: blocking })
            : open.length > 0
              ? t('summary.askedBy', { who: [...new Set(open.map((q) => q.askedBy))].join(', ') })
              : t('summary.noQuestions')}
        </p>
      </Card>
    </div>
  );
}
