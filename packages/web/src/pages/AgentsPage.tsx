import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import { AGENT_SCOPES, type AgentScope, type AgentView, type Me } from '../api/types';
import { ErrorBox, Loading } from '../components/common';
import { useShortcuts } from '../components/shortcuts';
import { copyText, useToast } from '../components/toast';
import { t } from '../i18n';
import { agentScopeHint, agentScopeLabel, connectInfo } from '../lib/agents';

export const agentPath = (id: string) => `/agents/${encodeURIComponent(id)}`;
export const agentsQuery = { queryKey: ['agents'], queryFn: api.agents };

/** Projects in which the signed-in user is admin (project admins may manage agents there). */
export function useAdminProjects() {
  const projects = useQuery({ queryKey: ['projects'], queryFn: api.projects });
  return {
    ...projects,
    adminKeys: (projects.data?.items ?? []).filter((p) => p.myRole === 'admin').map((p) => p.key),
  };
}

/** Workspace admins and project admins may open the agents administration. */
export const mayManageAgents = (me: Me | undefined, adminKeys: string[]) =>
  !!me?.isWorkspaceAdmin || adminKeys.length > 0;

export function AgentStatus({ agent }: { agent: Pick<AgentView, 'disabledAt'> }) {
  return agent.disabledAt ? (
    <span className="badge agent-disabled">{t('agents.disabled')}</span>
  ) : (
    <span className="badge agent-active">{t('agents.active')}</span>
  );
}

export function ScopeChips({ agent }: { agent: AgentView }) {
  if (agent.scopes.length === 0) return <span className="muted">{t('agents.noProjects')}</span>;
  return (
    <span className="chips">
      {agent.scopes.map((s) => (
        <Link
          key={s.project}
          className={`chip scope-${s.scope}`}
          to={`/projects/${encodeURIComponent(s.project)}?tab=agents`}
          title={agentScopeHint(s.scope)}
        >
          <code>{s.project}</code> {agentScopeLabel(s.scope)}
        </Link>
      ))}
    </span>
  );
}

export function AgentsPage() {
  const me = useQuery({ queryKey: ['me'], queryFn: api.me, staleTime: 60_000 });
  const admin = useAdminProjects();
  const allowed = mayManageAgents(me.data, admin.adminKeys);
  const agents = useQuery({ ...agentsQuery, enabled: allowed });
  const [creating, setCreating] = useState(false);
  const [showDisabled, setShowDisabled] = useState(false);

  useShortcuts(
    allowed ? [{ keys: 'n', label: 'shortcuts.newAgent', run: () => setCreating(true) }] : [],
    [allowed],
  );

  if (me.isPending || admin.isPending) return <Loading />;
  const list = (agents.data ?? [])
    .filter((a) => showDisabled || !a.disabledAt)
    .sort((a, b) => a.name.localeCompare(b.name));

  return (
    <section className="detail-page list-page">
      <div className="page-head">
        <h1 className="page-title">{t('agents.title')}</h1>
        {allowed && (
          <button type="button" onClick={() => setCreating((c) => !c)} aria-expanded={creating}>
            {t('agents.new')} <kbd>n</kbd>
          </button>
        )}
      </div>
      <p className="lead">{t('agents.lead')}</p>
      {!allowed && <p className="alert warn">{t('agents.adminOnly')}</p>}
      {allowed && creating && (
        <CreateAgent
          workspaceAdmin={!!me.data?.isWorkspaceAdmin}
          adminKeys={admin.adminKeys}
          onDone={() => setCreating(false)}
        />
      )}
      {allowed && (
        <>
          <div className="toolbar">
            <label className="inline">
              <input
                type="checkbox"
                checked={showDisabled}
                onChange={(e) => setShowDisabled(e.target.checked)}
              />
              {t('agents.showDisabled')}
            </label>
          </div>
          {agents.isPending && <Loading />}
          <ErrorBox error={agents.error} onRetry={() => void agents.refetch()} />
          {agents.data &&
            (list.length === 0 ? (
              <p className="muted">{t('agents.none')}</p>
            ) : (
              <table className="table">
                <thead>
                  <tr>
                    <th>{t('agents.name')}</th>
                    <th>{t('agents.description')}</th>
                    <th>{t('agents.status')}</th>
                    <th>{t('agents.projects')}</th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((a) => (
                    <tr key={a.id} className={a.disabledAt ? 'archived' : undefined}>
                      <td>
                        <Link to={agentPath(a.id)}>{a.name}</Link>
                      </td>
                      <td>{a.description || '–'}</td>
                      <td>
                        <AgentStatus agent={a} />
                      </td>
                      <td>
                        <ScopeChips agent={a} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ))}
        </>
      )}
      <ConnectHelp />
    </section>
  );
}

function CreateAgent({
  workspaceAdmin,
  adminKeys,
  onDone,
}: {
  workspaceAdmin: boolean;
  adminKeys: string[];
  onDone: () => void;
}) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  // Project admins create agents for one of their projects (contract: scope only there).
  const [project, setProject] = useState(workspaceAdmin ? '' : (adminKeys[0] ?? ''));
  const [scope, setScope] = useState<AgentScope>('read');
  const create = useMutation({
    mutationFn: () =>
      api.createAgent({
        name: name.trim(),
        description: description.trim(),
        ...(project ? { project, scope } : {}),
      }),
    onSuccess: async (a) => {
      await qc.invalidateQueries({ queryKey: ['agents'] });
      onDone();
      navigate(agentPath(a.id));
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate();
  };
  return (
    <form className="card form" onSubmit={submit} onKeyDown={(e) => e.key === 'Escape' && onDone()}>
      <h2>{t('agents.new')}</h2>
      <label>
        {t('agents.name')}
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
          maxLength={100}
          autoFocus
        />
      </label>
      <label>
        {t('agents.description')}
        <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={2} />
      </label>
      <label>
        {t('agents.firstProject')}
        <select
          value={project}
          onChange={(e) => setProject(e.target.value)}
          required={!workspaceAdmin}
        >
          {workspaceAdmin && <option value="">{t('agents.noProject')}</option>}
          {adminKeys.map((k) => (
            <option key={k} value={k}>
              {k}
            </option>
          ))}
        </select>
      </label>
      {project && (
        <label>
          {t('agents.scope')}
          <select value={scope} onChange={(e) => setScope(e.target.value as AgentScope)}>
            {AGENT_SCOPES.map((s) => (
              <option key={s} value={s}>
                {agentScopeLabel(s)} – {agentScopeHint(s)}
              </option>
            ))}
          </select>
        </label>
      )}
      <ErrorBox error={create.error} />
      <div className="actions">
        <button type="submit" className="primary" disabled={create.isPending || !name.trim()}>
          {t('common.create')}
        </button>
        <button type="button" onClick={onDone}>
          {t('common.cancel')}
        </button>
      </div>
    </form>
  );
}

/** "Für Agenten verbinden": MCP URL, example Claude Code command, REST base URL. */
export function ConnectHelp() {
  const toast = useToast();
  const config = useQuery({ queryKey: ['authConfig'], queryFn: api.authConfig, retry: false });
  const info = connectInfo(config.data?.mcpUrl, window.location.origin);
  const copy = async (text: string) => {
    const ok = await copyText(text);
    toast(ok ? t('common.copied') : t('context.copyFailed'), ok ? 'ok' : 'error');
  };
  const row = (label: string, value: string) => (
    <>
      <dt>{label}</dt>
      <dd>
        <code className="copyable">{value}</code>{' '}
        <button type="button" className="ghost small" onClick={() => void copy(value)}>
          {t('common.copy')}
        </button>
      </dd>
    </>
  );
  return (
    <section className="card connect-help" aria-labelledby="connect-title">
      <h2 id="connect-title">{t('connect.title')}</h2>
      <p>{t('connect.intro')}</p>
      <dl className="meta">
        {row(t('connect.mcpUrl'), info.mcpUrl)}
        {row(t('connect.restBase'), info.restBase)}
      </dl>
      {info.relative && <p className="muted small">{t('connect.mcpRelative')}</p>}
      <h3>{t('connect.claudeCode')}</h3>
      <pre className="command">{info.command}</pre>
      <div className="actions">
        <button type="button" onClick={() => void copy(info.command)}>
          {t('connect.copyCommand')}
        </button>
      </div>
      <p className="muted small">{t('connect.tokenHint')}</p>
      <p className="muted small">{t('connect.restHint')}</p>
    </section>
  );
}
