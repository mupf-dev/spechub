import { useState } from 'react';
import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import type { DecisionOrigin, DecisionSummary } from '../api/types';
import { formatDate, t } from '../i18n';
import {
  decisionPath,
  removeKey,
  requirementPath,
  specPath,
  toggleKey,
  type DecisionForm,
} from '../lib/decision';
import { DecisionStatusBadge, ErrorBox, Loading, scopeLabel } from './common';

/** "Agent claude · Aufgabe T-4.2" (AC-1.8.1). */
export function OriginText({ origin }: { origin: DecisionOrigin }) {
  return (
    <span>
      {origin.actor}
      {origin.kind !== 'human' && (
        <span className={`badge actor-${origin.kind}`}>{t(`origin.${origin.kind}` as const)}</span>
      )}
      {origin.task && <span className="muted"> · {t('decision.task', { task: origin.task })}</span>}
    </span>
  );
}

/** Read-only spec and requirement links of a decision. */
export function LinkChips({
  project,
  specs,
  requirements,
}: {
  project: string;
  specs: string[];
  requirements: string[];
}) {
  if (!specs.length && !requirements.length) return <span className="muted">–</span>;
  return (
    <span className="chips">
      {specs.map((s) => (
        <Link key={s} className="chip" to={specPath(project, s)}>
          {s}
        </Link>
      ))}
      {requirements.map((r) => (
        <Link key={r} className="chip" to={requirementPath(project, r)}>
          {r}
        </Link>
      ))}
    </span>
  );
}

export function DecisionTable({
  project,
  items,
  showLinks = true,
}: {
  project: string;
  items: DecisionSummary[];
  showLinks?: boolean;
}) {
  return (
    <table className="table">
      <thead>
        <tr>
          <th>{t('decision.key')}</th>
          <th>{t('decision.title')}</th>
          <th>{t('decision.status')}</th>
          <th>{t('decision.scope')}</th>
          {showLinks && <th>{t('decision.links')}</th>}
          <th>{t('decision.origin')}</th>
          <th>{t('decision.date')}</th>
        </tr>
      </thead>
      <tbody>
        {items.map((d) => (
          <tr key={d.key} className={d.status === 'superseded' ? 'archived' : undefined}>
            <td>
              <Link to={decisionPath(project, d.key)}>
                <code>{d.key}</code>
              </Link>
            </td>
            <td>
              <Link to={decisionPath(project, d.key)}>{d.title}</Link>
            </td>
            <td>
              <DecisionStatusBadge status={d.status} />
            </td>
            <td>{scopeLabel(d.scope)}</td>
            {showLinks && (
              <td>
                <LinkChips project={project} specs={d.specs} requirements={d.requirements} />
              </td>
            )}
            <td>
              <OriginText origin={d.origin} />
            </td>
            <td className="nowrap">{formatDate(d.date)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Compact list for side panels (spec page, trace panel). */
export function DecisionMiniList({
  project,
  items,
}: {
  project: string;
  items: DecisionSummary[];
}) {
  if (!items.length) return <p className="muted empty">{t('trace.none')}</p>;
  return (
    <ul className="plain">
      {items.map((d) => (
        <li key={d.key}>
          <Link to={decisionPath(project, d.key)}>
            <code>{d.key}</code> {d.title}
          </Link>{' '}
          <DecisionStatusBadge status={d.status} />
        </li>
      ))}
    </ul>
  );
}

type Links = Pick<DecisionForm, 'specs' | 'requirements'>;

/**
 * Spec/requirement link picker: selected links as removable chips; choosing a spec lists the
 * spec itself and its requirements (latest revision) as checkboxes.
 */
export function LinkPicker({
  project,
  value,
  onChange,
  idPrefix,
}: {
  project: string;
  value: Links;
  onChange: (next: Links) => void;
  idPrefix: string;
}) {
  const [browse, setBrowse] = useState(value.specs[0] ?? '');
  const specs = useQuery({
    queryKey: ['specs', project, false],
    queryFn: () => api.specs(project, false),
  });
  const detail = useQuery({
    queryKey: ['spec', project, browse, 'latest'],
    queryFn: () => api.spec(project, browse, 'latest'),
    enabled: !!browse,
  });
  const all = [...value.specs, ...value.requirements];

  return (
    <div className="link-picker">
      <div className="chips" aria-live="polite">
        {all.length === 0 && <span className="muted">{t('links.none')}</span>}
        {all.map((k) => (
          <span key={k} className="chip">
            {k}
            <button
              type="button"
              className="ghost icon"
              aria-label={t('links.remove', { key: k })}
              title={t('links.remove', { key: k })}
              onClick={() =>
                onChange({
                  specs: removeKey(value.specs, k),
                  requirements: removeKey(value.requirements, k),
                })
              }
            >
              ×
            </button>
          </span>
        ))}
      </div>
      <label className="inline">
        {t('links.browse')}
        <select value={browse} onChange={(e) => setBrowse(e.target.value)}>
          <option value="">{t('links.pickSpec')}</option>
          {(specs.data?.items ?? []).map((s) => (
            <option key={s.key} value={s.key}>
              {s.key} – {s.title}
            </option>
          ))}
        </select>
      </label>
      <ErrorBox error={specs.error ?? detail.error} />
      {browse && detail.isPending && <Loading />}
      {browse && detail.data && (
        <fieldset className="link-options">
          <legend>{t('links.requirementsOf', { spec: browse })}</legend>
          <label className="inline">
            <input
              type="checkbox"
              id={`${idPrefix}-${browse}`}
              checked={value.specs.includes(browse)}
              onChange={() => onChange({ ...value, specs: toggleKey(value.specs, browse) })}
            />
            <code>{browse}</code> {detail.data.title}
          </label>
          {detail.data.content.requirements.length === 0 && (
            <p className="muted empty">{t('links.noRequirements')}</p>
          )}
          {detail.data.content.requirements.map((r) => (
            <label key={r.key} className="inline req-option">
              <input
                type="checkbox"
                checked={value.requirements.includes(r.key)}
                onChange={() =>
                  onChange({ ...value, requirements: toggleKey(value.requirements, r.key) })
                }
              />
              <code>{r.key}</code> <span className="clip">{r.text}</span>
            </label>
          ))}
        </fieldset>
      )}
    </div>
  );
}
