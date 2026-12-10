import { Fragment, type ReactNode } from 'react';
import { Link } from 'react-router';
import { t } from '../i18n';

export type Crumb = { label: string; to?: string };

/** Breadcrumb trail; the last item is the current page (mono key). */
export function Crumbs({ items }: { items: Crumb[] }) {
  return (
    <nav className="crumbs" aria-label={t('nav.breadcrumb')}>
      {items.map((c, i) => {
        const last = i === items.length - 1;
        return (
          <Fragment key={`${i}-${c.label}`}>
            {i > 0 && (
              <span className="sep" aria-hidden="true">
                /
              </span>
            )}
            {last || !c.to ? (
              <span aria-current={last ? 'page' : undefined}>{c.label}</span>
            ) : (
              <Link to={c.to}>{c.label}</Link>
            )}
          </Fragment>
        );
      })}
    </nav>
  );
}

/** Page title with the object key as a soft pill (design C). */
export function PageTitle({ objKey, children }: { objKey: string; children: ReactNode }) {
  return (
    <h1 className="page-title">
      <span className="title-key">{objKey}</span> {children}
    </h1>
  );
}

/** Small progress bar with the count as text (the text is the accessible form). */
export function ProgressMeter({ done, total }: { done: number; total: number }) {
  const pct = total ? Math.round((done / total) * 100) : 0;
  return (
    <span className="progress-meter">
      <span className="progress-track" aria-hidden="true">
        <span className="progress-fill" style={{ width: `${pct}%` }} />
      </span>
      <span>{t('plans.taskCounts', { done, total })}</span>
    </span>
  );
}
