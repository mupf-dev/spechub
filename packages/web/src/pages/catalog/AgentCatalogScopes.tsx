import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import { AGENT_SCOPES, type AgentScope, type AgentView } from '../../api/types';
import { ErrorBox } from '../../components/common';
import { t } from '../../i18n';
import { agentScopeLabel } from '../../lib/agents';
import { sortCatalogScopes } from '../../lib/catalogs';

/** Select value of the all-catalogs scope. */
const ALL = '*';

/**
 * Catalog scopes of one agent (REQ-2.16): `read` lists and reads catalogs, `propose` also
 * proposes catalog changes; never approvals. Compliance managers change them.
 */
export function AgentCatalogScopes({
  agent,
  cm,
  compact = false,
}: {
  agent: AgentView;
  cm: boolean;
  compact?: boolean;
}) {
  const qc = useQueryClient();
  const catalogs = useQuery({
    queryKey: ['catalogs'],
    queryFn: () => api.catalogs(),
    enabled: cm,
    staleTime: 30_000,
  });
  const [catalog, setCatalog] = useState(ALL);
  const [scope, setScope] = useState<AgentScope>('read');
  const refresh = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: ['agent', agent.id] }),
      qc.invalidateQueries({ queryKey: ['agents'] }),
    ]);
  const set = useMutation({
    mutationFn: () => api.setAgentCatalogScope(agent.id, catalog === ALL ? null : catalog, scope),
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: (c: string | null) => api.removeAgentCatalogScope(agent.id, c),
    onSuccess: refresh,
  });
  const scopes = sortCatalogScopes(agent.catalogScopes);
  const disabled = !!agent.disabledAt;
  const label = (c: string | null) => (c === null ? t('agentCatalog.all') : c);

  return (
    <div className="agent-catalog-scopes">
      {scopes.length === 0 ? (
        <p className="muted small">{t('agentCatalog.none')}</p>
      ) : (
        <ul className="plain chips">
          {scopes.map((s) => (
            <li
              key={s.catalog ?? ALL}
              className="chip"
              title={t(`agentCatalog.hint.${s.scope}` as const)}
            >
              {s.catalog === null ? <b>{label(null)}</b> : <code>{s.catalog}</code>}:{' '}
              {agentScopeLabel(s.scope)}
              {cm && (
                <button
                  type="button"
                  className="ghost small"
                  aria-label={t('agentCatalog.remove', { catalog: label(s.catalog) })}
                  title={t('agentCatalog.remove', { catalog: label(s.catalog) })}
                  disabled={remove.isPending}
                  onClick={() => remove.mutate(s.catalog)}
                >
                  ✕
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {cm && !disabled && (
        <form
          className={`toolbar small${compact ? '' : ' agent-catalog-form'}`}
          onSubmit={(e) => {
            e.preventDefault();
            set.mutate();
          }}
          aria-label={t('agentCatalog.setFor', { name: agent.name })}
        >
          <label className="inline">
            {t('agentCatalog.catalog')}
            <select value={catalog} onChange={(e) => setCatalog(e.target.value)}>
              <option value={ALL}>{t('agentCatalog.all')}</option>
              {(catalogs.data ?? []).map((c) => (
                <option key={c.key} value={c.key}>
                  {c.key} – {c.title}
                </option>
              ))}
            </select>
          </label>
          <label className="inline">
            {t('agentCatalog.scope')}
            <select value={scope} onChange={(e) => setScope(e.target.value as AgentScope)}>
              {AGENT_SCOPES.map((s) => (
                <option key={s} value={s}>
                  {agentScopeLabel(s)}
                </option>
              ))}
            </select>
          </label>
          <button type="submit" className="small" disabled={set.isPending}>
            {t('agentCatalog.set')}
          </button>
        </form>
      )}
      {cm && !compact && <p className="muted small">{t(`agentCatalog.hint.${scope}` as const)}</p>}
      <ErrorBox error={set.error ?? remove.error ?? catalogs.error} />
    </div>
  );
}
