import { useEffect, useRef } from 'react';
import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../api/client';
import { ErrorBox, Loading, Markdown, priorityLabel } from '../../components/common';
import { DecisionMiniList } from '../../components/decisions';
import { StaleBadge, TaskStatusBadge } from '../../components/tasks';
import { evidenceCount, taskPath } from '../../lib/tasks';
import { t } from '../../i18n';

/** Link to the decisions tab with the propose form prefilled with spec (and requirement). */
export function proposePath(project: string, spec: string, req?: string): string {
  const q = new URLSearchParams({ tab: 'decisions', propose: '1', spec });
  if (req) q.set('req', req);
  return `/projects/${encodeURIComponent(project)}?${q.toString()}`;
}

/** Requirement trace: text, criteria, linked decisions and tasks (status, stale, evidence). */
export function TracePanel({
  project,
  req,
  canPropose,
  onClose,
}: {
  project: string;
  req: string;
  canPropose: boolean;
  onClose: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const trace = useQuery({
    queryKey: ['reqTrace', project, req],
    queryFn: () => api.requirementTrace(project, req),
  });
  useEffect(() => heading.current?.focus(), [req]);

  return (
    <section
      className="trace-panel card"
      aria-labelledby="trace-title"
      onKeyDown={(e) => e.key === 'Escape' && onClose()}
    >
      <div className="section-head">
        <h2 id="trace-title" ref={heading} tabIndex={-1}>
          {t('trace.title', { key: req })}
        </h2>
        <span className="spacer" />
        <button
          type="button"
          className="ghost icon"
          aria-label={t('common.close')}
          title={t('common.close')}
          onClick={onClose}
        >
          ×
        </button>
      </div>
      {trace.isPending && <Loading />}
      <ErrorBox error={trace.error} onRetry={() => void trace.refetch()} />
      {trace.data && (
        <>
          <p className="muted small">
            <span className={`badge prio-${trace.data.priority}`}>
              {priorityLabel(trace.data.priority)}
            </span>{' '}
            {t('trace.revision', { n: trace.data.revision })}
          </p>
          <Markdown source={trace.data.text} />
          <h3>{t('section.criteria')}</h3>
          {trace.data.criteria.length === 0 ? (
            <p className="muted empty">{t('trace.none')}</p>
          ) : (
            <ul className="plain">
              {trace.data.criteria.map((c) => (
                <li key={c.key}>
                  <code>{c.key}</code>
                  <Markdown source={c.text} className="small" />
                </li>
              ))}
            </ul>
          )}
          <h3>{t('trace.decisions')}</h3>
          <DecisionMiniList project={project} items={trace.data.decisions} />
          {canPropose && (
            <Link className="small" to={proposePath(project, trace.data.spec, req)}>
              {t('spec.proposeDecision')}
            </Link>
          )}
          <h3>{t('trace.tasks')}</h3>
          {(trace.data.tasks ?? []).length === 0 ? (
            <p className="muted empty">{t('trace.none')}</p>
          ) : (
            <ul className="plain">
              {trace.data.tasks!.map((x) => {
                const n = evidenceCount(x.evidence);
                return (
                  <li key={x.key}>
                    <Link to={taskPath(project, x.key)}>
                      <code>{x.key}</code>
                      {x.title ? ` ${x.title}` : ''}
                    </Link>{' '}
                    <TaskStatusBadge status={x.status} />
                    {x.stale && <StaleBadge />}
                    {n > 0 && (
                      <span className="badge ev-count" title={t('task.evidenceCount', { n })}>
                        ✓ {n}
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
