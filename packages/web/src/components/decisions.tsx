import { useState } from 'react';
import { Link } from 'react-router';
import { useQueries, useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import type { DecisionOrigin, DecisionSummary } from '../api/types';
import { formatDate, t } from '../i18n';
import {
  decisionPath,
  removeKey,
  sortKeys,
  specOfRequirement,
  toggleKey,
  type DecisionForm,
} from '../lib/decision';
import { firstLine, limitList, refKindOf } from '../lib/refs';
import { DecisionStatusBadge, ErrorBox, Loading, scopeLabel } from './common';
import { RefChip } from './refs';

/** "Agent claude · Aufgabe TASK-4" (AC-1.8.1); a task key becomes a task chip. */
export function OriginText({ origin, project }: { origin: DecisionOrigin; project?: string }) {
  return (
    <span>
      {origin.actor}
      {origin.kind !== 'human' && (
        <span className={`badge actor-${origin.kind}`}>{t(`origin.${origin.kind}` as const)}</span>
      )}
      {origin.task &&
        (project && refKindOf(origin.task) === 'task' ? (
          <span className="muted">
            {' '}
            · <RefChip project={project} refKey={origin.task} kind="task" />
          </span>
        ) : (
          <span className="muted"> · {t('decision.task', { task: origin.task })}</span>
        ))}
    </span>
  );
}

/**
 * Titles of specs and requirements (first text line, latest revision) for the specs that the
 * given keys refer to; shares the `['spec', project, key, 'latest']` cache with the picker.
 */
export function useRefTitles(
  project: string,
  keys: string[],
): { titles: Map<string, string>; removed: Map<string, number> } {
  const specs = sortKeys(
    keys
      .map((k) => (refKindOf(k) === 'spec' ? k : specOfRequirement(k)))
      .filter((k): k is string => !!k),
  );
  const results = useQueries({
    queries: specs.map((s) => ({
      // Same cache as the spec page (default = latest approved revision).
      queryKey: ['spec', project, s, 'default'],
      queryFn: () => api.spec(project, s),
      staleTime: 60_000,
    })),
  });
  const titles = new Map<string, string>();
  const removed = new Map<string, number>();
  const loaded = new Map<string, number>();
  for (const r of results) {
    if (!r.data) continue;
    titles.set(r.data.key, r.data.title);
    if (r.data.revision.approved) loaded.set(r.data.key, r.data.revision.number);
    for (const q of r.data.content.requirements) titles.set(q.key, firstLine(q.text));
  }
  // Linked requirements missing from the latest approved revision count as removed there.
  for (const k of keys) {
    const s = refKindOf(k) === 'req' ? specOfRequirement(k) : null;
    const n = s ? loaded.get(s) : undefined;
    if (n !== undefined && !titles.has(k)) removed.set(k, n);
  }
  return { titles, removed };
}

/**
 * Spec and requirement links of a decision as chips with titles, numerically sorted; at most
 * `limit` chips, then „+n“.
 */
export function LinkChips({
  project,
  specs,
  requirements,
  limit,
  titles,
  removed,
}: {
  project: string;
  specs: string[];
  requirements: string[];
  limit?: number;
  titles?: Map<string, string>;
  /** Requirement keys removed in the latest approved revision (key → that revision). */
  removed?: Map<string, number>;
}) {
  if (!specs.length && !requirements.length) return <span className="muted">–</span>;
  const all = [...sortKeys(specs), ...sortKeys(requirements)];
  const { shown, more } = limit ? limitList(all, limit) : { shown: all, more: 0 };
  return (
    <span className="chips">
      {shown.map((k) => (
        <RefChip
          key={k}
          project={project}
          refKey={k}
          title={titles?.get(k)}
          state={removed?.has(k) ? 'removed' : null}
          revision={removed?.get(k)}
        />
      ))}
      {more > 0 && <span className="muted small">{t('decision.more', { n: more })}</span>}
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
  const { titles, removed } = useRefTitles(
    project,
    showLinks ? items.flatMap((d) => [...d.specs, ...d.requirements]) : [],
  );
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
          <tr
            key={d.key}
            className={
              d.status === 'superseded' || d.status === 'rejected' ? 'archived' : undefined
            }
          >
            <td className="nowrap">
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
            <td className="nowrap">
              <span className={`scope-tag scope-${d.scope}`}>
                <span aria-hidden="true">{d.scope === 'project' ? '◆ ' : '▣ '}</span>
                {scopeLabel(d.scope)}
              </span>
            </td>
            {showLinks && (
              <td>
                <LinkChips
                  project={project}
                  specs={d.specs}
                  requirements={d.requirements}
                  limit={4}
                  titles={titles}
                  removed={removed}
                />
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
