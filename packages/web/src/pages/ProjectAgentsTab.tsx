import { useState } from 'react';
import { Link } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../api/client';
import { AGENT_SCOPES, type AgentScope, type ProjectView } from '../api/types';
import { ErrorBox, Loading } from '../components/common';
import { t } from '../i18n';
import { useProjectAdmin } from '../lib/project-admin';
import { agentScopeHint, agentScopeLabel, agentsInProject, assignableAgents } from '../lib/agents';
import { agentPath, agentsQuery, AgentStatus } from './AgentsPage';

/** Project tab "Agenten": assign agents with scope read/propose, change, remove (admins). */
export function ProjectAgentsTab({ project }: { project: ProjectView }) {
  const key = project.key;
  const qc = useQueryClient();
  const admin = useProjectAdmin(project);
  const agents = useQuery(agentsQuery);
  const [newAgent, setNewAgent] = useState('');
  const [newScope, setNewScope] = useState<AgentScope>('read');
  const setScope = useMutation({
    mutationFn: (v: { id: string; scope: AgentScope | null }) =>
      v.scope ? api.setAgentScope(key, v.id, v.scope) : api.removeAgentScope(key, v.id),
    onSuccess: (_r, v) =>
      Promise.all([
        qc.invalidateQueries({ queryKey: ['agents'] }),
        qc.invalidateQueries({ queryKey: ['agent', v.id] }),
      ]),
  });

  if (agents.isPending) return <Loading />;
  if (agents.error) {
    if (agents.error instanceof ApiError && agents.error.status === 403)
      return <p className="muted">{t('projectAgents.forbidden')}</p>;
    return <ErrorBox error={agents.error} onRetry={() => void agents.refetch()} />;
  }
  const assigned = agentsInProject(agents.data, key);
  const candidates = assignableAgents(agents.data, key);

  return (
    <div>
      <p className="muted">{t('projectAgents.lead')}</p>
      <ul className="plain small">
        {AGENT_SCOPES.map((s) => (
          <li key={s}>
            <strong>{agentScopeLabel(s)}</strong>: {agentScopeHint(s)}
          </li>
        ))}
      </ul>
      <ErrorBox error={setScope.error} />
      {assigned.length === 0 ? (
        <p className="muted">{t('projectAgents.none')}</p>
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th>{t('agents.name')}</th>
              <th>{t('agents.description')}</th>
              <th>{t('agents.status')}</th>
              <th>{t('agents.scope')}</th>
              {admin && <th>{t('common.actions')}</th>}
            </tr>
          </thead>
          <tbody>
            {assigned.map((a) => (
              <tr key={a.id} className={a.disabledAt ? 'archived' : undefined}>
                <td>
                  <span className="badge actor-agent">{t('actor.agent')}</span>{' '}
                  <Link to={agentPath(a.id)}>{a.name}</Link>
                </td>
                <td>{a.description || '–'}</td>
                <td>
                  <AgentStatus agent={a} />
                </td>
                <td>
                  {admin ? (
                    <select
                      value={a.scope}
                      aria-label={t('projectAgents.scopeFor', { name: a.name })}
                      disabled={setScope.isPending}
                      onChange={(e) =>
                        setScope.mutate({ id: a.id, scope: e.target.value as AgentScope })
                      }
                    >
                      {AGENT_SCOPES.map((s) => (
                        <option key={s} value={s}>
                          {agentScopeLabel(s)}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <span title={agentScopeHint(a.scope)}>{agentScopeLabel(a.scope)}</span>
                  )}
                </td>
                {admin && (
                  <td>
                    <button
                      type="button"
                      className="danger"
                      disabled={setScope.isPending}
                      onClick={() =>
                        window.confirm(t('projectAgents.confirmRemove', { name: a.name, key })) &&
                        setScope.mutate({ id: a.id, scope: null })
                      }
                    >
                      {t('members.remove')}
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {admin && (
        <form
          className="toolbar"
          onSubmit={(e) => {
            e.preventDefault();
            if (newAgent)
              setScope.mutate(
                { id: newAgent, scope: newScope },
                { onSuccess: () => setNewAgent('') },
              );
          }}
        >
          <label className="inline">
            {t('projectAgents.add')}
            <select value={newAgent} onChange={(e) => setNewAgent(e.target.value)} required>
              <option value="">{t('projectAgents.pick')}</option>
              {candidates.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </label>
          <select
            value={newScope}
            onChange={(e) => setNewScope(e.target.value as AgentScope)}
            aria-label={t('agents.scope')}
          >
            {AGENT_SCOPES.map((s) => (
              <option key={s} value={s}>
                {agentScopeLabel(s)}
              </option>
            ))}
          </select>
          <button type="submit" disabled={!newAgent || setScope.isPending}>
            {t('members.addButton')}
          </button>
          <Link to="/agents">{t('projectAgents.manage')}</Link>
        </form>
      )}
    </div>
  );
}
