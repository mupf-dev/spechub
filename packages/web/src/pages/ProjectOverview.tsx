import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import { t } from '../i18n';
import { planTaskCounts } from '../lib/tasks';

function Card({ label, to, children }: { label: string; to?: string; children: ReactNode }) {
  return (
    <section className="sum-card">
      <h2 className="sum-label">{to ? <Link to={to}>{label}</Link> : label}</h2>
      {children}
    </section>
  );
}

/**
 * Overview cards of a project (design C): specs, decisions, plans and open questions answer
 * „wo stehen wir?“ above the tabs. Same cache keys as the sidebar counters and the tabs.
 */
export function ProjectOverview({ project }: { project: string }) {
  const base = `/projects/${encodeURIComponent(project)}`;
  const specs = useQuery({
    queryKey: ['specs', project, false],
    queryFn: () => api.specs(project, false),
  });
  const decisions = useQuery({
    queryKey: ['decisions', project, {}],
    queryFn: () => api.decisions(project, {}),
  });
  const plans = useQuery({
    queryKey: ['plans', project, '', false],
    queryFn: () => api.plans(project, {}),
  });
  const questions = useQuery({
    queryKey: ['questions', project, 'open'],
    queryFn: () => api.questions(project, { status: 'open' }),
  });

  const sp = specs.data?.items ?? [];
  const approved = sp.filter((s) => s.latestApprovedRevision !== null).length;
  const drafts = sp.reduce((n, s) => n + s.openDrafts, 0);
  const ds = decisions.data?.items ?? [];
  const accepted = ds.filter((d) => d.status === 'accepted').length;
  const proposed = ds.filter((d) => d.status === 'proposed').length;
  const pl = plans.data ?? [];
  const stale = pl.filter((x) => x.stale).length;
  const counts = pl.map(planTaskCounts).filter((c) => c !== null);
  const done = counts.reduce((n, c) => n + c.done, 0);
  const total = counts.reduce((n, c) => n + c.total, 0);
  const qs = questions.data ?? [];
  const blocking = qs.filter((q) => q.blocking).length;
  const val = (ready: boolean, n: number) => (ready ? n : '–');

  return (
    <div className="summary summary-even" role="region" aria-label={t('summary.title')}>
      <Card label={t('project.tab.specs')} to={base}>
        <p className="sum-val">{val(specs.isSuccess, sp.length)}</p>
        <p className="sum-sub">{t('overview.specs', { a: approved, d: drafts })}</p>
      </Card>
      <Card label={t('project.tab.decisions')} to={`${base}?tab=decisions`}>
        <p className="sum-val">{val(decisions.isSuccess, ds.length)}</p>
        <p className="sum-sub">{t('summary.decisions', { a: accepted, p: proposed })}</p>
      </Card>
      <Card label={t('project.tab.plans')} to={`${base}?tab=plans`}>
        <p className="sum-val">{val(plans.isSuccess, pl.length)}</p>
        <p className="sum-sub">
          {stale > 0 && (
            <span className="badge st-stale">
              <span className="badge-glyph" aria-hidden="true">
                !
              </span>
              {t('overview.stale', { n: stale })}
            </span>
          )}
          {total > 0 && t('plans.taskCounts', { done, total })}
        </p>
      </Card>
      <Card label={t('summary.questions')}>
        <p className="sum-val">{val(questions.isSuccess, qs.length)}</p>
        <p className="sum-sub">
          {blocking > 0
            ? t('summary.blocking', { n: blocking })
            : qs.length === 0 && questions.isSuccess
              ? t('summary.noQuestions')
              : ''}
        </p>
      </Card>
    </div>
  );
}
