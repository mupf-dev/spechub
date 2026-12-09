import { useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import type { RequirementDiff, SectionDiff, TextSection } from '../api/types';
import { ChangeBadge, ErrorBox, Loading, priorityLabel } from '../components/common';
import { t } from '../i18n';
import { countChanges, lineDiff, onlyChanged, requirementDisplayChange } from '../lib/textdiff';

/** Order of text sections in the diff view; requirements are rendered after `nonGoals`. */
const ORDER = ['context', 'goals', 'nonGoals', 'constraints', 'openQuestions'];

export function DiffPage() {
  const { key = '', spec = '' } = useParams();
  const [params] = useSearchParams();
  const from = Number(params.get('from'));
  const to = Number(params.get('to'));
  const valid = Number.isInteger(from) && Number.isInteger(to) && from > 0 && to > 0;
  const [changesOnly, setChangesOnly] = useState(true);
  const diff = useQuery({
    queryKey: ['diff', key, spec, from, to],
    queryFn: () => api.diff(key, spec, from, to),
    enabled: valid,
  });
  const base = `/projects/${encodeURIComponent(key)}/specs/${encodeURIComponent(spec)}`;

  const head = (
    <>
      <nav className="crumbs" aria-label={t('nav.breadcrumb')}>
        <Link to="/projects">{t('nav.projects')}</Link> /{' '}
        <Link to={`/projects/${encodeURIComponent(key)}`}>{key}</Link> /{' '}
        <Link to={base}>{spec}</Link> / {t('diff.title')}
      </nav>
      <div className="page-head">
        <h1>{t('diff.heading', { spec, from, to })}</h1>
        <label className="inline">
          <input
            type="checkbox"
            checked={changesOnly}
            onChange={(e) => setChangesOnly(e.target.checked)}
          />
          {t('diff.changesOnly')}
        </label>
      </div>
      <p className="muted small">
        <Link to={`${base}?revision=${from}`}>r{from}</Link> →{' '}
        <Link to={`${base}?revision=${to}`}>r{to}</Link>
      </p>
    </>
  );

  if (!valid)
    return (
      <section>
        {head}
        <p className="alert error">{t('diff.invalid')}</p>
      </section>
    );
  if (diff.isPending)
    return (
      <section>
        {head}
        <Loading />
      </section>
    );
  if (diff.error)
    return (
      <section>
        {head}
        <ErrorBox error={diff.error} onRetry={() => void diff.refetch()} />
      </section>
    );

  const d = changesOnly ? onlyChanged(diff.data) : diff.data;
  const counts = countChanges(diff.data);
  const sections = new Map(d.sections.map((s) => [s.section, s]));
  const sectionView = (name: string) => {
    const s = sections.get(name);
    return s ? <SectionBlock key={name} s={s} /> : null;
  };

  return (
    <section className="diff">
      {head}
      <p className="summary">
        {t('diff.summary', {
          sections: counts.sections.changed,
          added: counts.requirements.added,
          removed: counts.requirements.removed,
          changed: counts.requirements.changed,
          acAdded: counts.criteria.added,
          acRemoved: counts.criteria.removed,
          acChanged: counts.criteria.changed,
        })}
      </p>
      {ORDER.slice(0, 3).map(sectionView)}
      <section className="spec-section">
        <h2>{t('section.requirements')}</h2>
        {d.requirements.length === 0 && <p className="muted">{t('diff.noChanges')}</p>}
        {d.requirements.map((r) => (
          <RequirementBlock key={r.key} r={r} />
        ))}
      </section>
      {ORDER.slice(3).map(sectionView)}
      {changesOnly && d.sections.length === 0 && d.requirements.length === 0 && (
        <p className="muted">{t('diff.identical')}</p>
      )}
    </section>
  );
}

function SectionBlock({ s }: { s: SectionDiff }) {
  return (
    <section className={`spec-section diff-block change-${s.change}`}>
      <h2>
        {sectionTitle(s.section)} <ChangeBadge change={s.change} />
      </h2>
      <TextDiff before={s.before} after={s.after} />
    </section>
  );
}

const sectionTitle = (name: string) =>
  ORDER.includes(name) ? t(`section.${name as TextSection}` as const) : name;

function RequirementBlock({ r }: { r: RequirementDiff }) {
  const change = requirementDisplayChange(r);
  const prioChanged = r.before && r.after && r.before.priority !== r.after.priority;
  return (
    <div className={`requirement diff-block change-${r.change}`} id={r.key}>
      <h3>
        <code>{r.key}</code> <ChangeBadge change={change} />{' '}
        {prioChanged ? (
          <span className="small">
            <del>{priorityLabel(r.before!.priority)}</del> →{' '}
            <ins>{priorityLabel(r.after!.priority)}</ins>
          </span>
        ) : (
          (r.after ?? r.before) && (
            <span className="badge">{priorityLabel((r.after ?? r.before)!.priority)}</span>
          )
        )}
      </h3>
      <TextDiff before={r.before?.text ?? null} after={r.after?.text ?? null} />
      {r.criteria.length > 0 && (
        <div className="criteria">
          <h4>{t('section.criteria')}</h4>
          {r.criteria.map((c) => (
            <div key={c.key} className={`criterion diff-block change-${c.change}`}>
              <code>{c.key}</code> <ChangeBadge change={c.change} />
              <TextDiff before={c.before} after={c.after} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Old and new text side by side plus a line-level diff for changed text. */
function TextDiff({ before, after }: { before: string | null; after: string | null }) {
  if (before === after) return <pre className="text">{after || t('common.empty')}</pre>;
  if (before === null || before === '') return <pre className="text added">{after}</pre>;
  if (after === null || after === '') return <pre className="text removed">{before}</pre>;
  const ops = lineDiff(before, after);
  return (
    <div className="textdiff">
      <div className="cols">
        <div>
          <div className="muted small">{t('diff.old')}</div>
          <pre className="text removed">{before}</pre>
        </div>
        <div>
          <div className="muted small">{t('diff.new')}</div>
          <pre className="text added">{after}</pre>
        </div>
      </div>
      <details>
        <summary>{t('diff.lines')}</summary>
        <pre className="lines">
          {ops.map((o, i) => (
            <span key={i} className={`line ${o.op}`}>
              {o.op === 'add' ? '+ ' : o.op === 'del' ? '- ' : '  '}
              {o.text}
              {'\n'}
            </span>
          ))}
        </pre>
      </details>
    </div>
  );
}
