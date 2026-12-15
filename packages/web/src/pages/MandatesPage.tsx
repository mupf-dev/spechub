import { useState } from 'react';
import { Link } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import type { ChatDecisionAction, MandateView } from '../api/types';
import { ErrorBox, Loading } from '../components/common';
import { useToast } from '../components/toast';
import { formatDate, t } from '../i18n';
import {
  delegableActions,
  delegationProjects,
  eligibleMandateAgents,
  MAX_MANDATE_DAYS,
  sortMandates,
  validMandateDays,
} from '../lib/chat';

/**
 * "Vollmachten" (REQ-1.29, ADR-21): the signed-in human grants an agent a time-limited,
 * revocable mandate per project (delegation mode, solo projects only), sees and revokes them.
 */
export function MandatesPage() {
  const list = useQuery({
    queryKey: ['mandates'],
    queryFn: () => api.mandates().then((p) => p.items),
  });
  return (
    <section className="detail-page list-page">
      <nav className="crumbs" aria-label={t('nav.breadcrumb')}>
        <Link to="/projects">{t('nav.projects')}</Link> / {t('mandates.title')}
      </nav>
      <h1 className="page-title">{t('mandates.title')}</h1>
      <p className="muted">{t('mandates.intro')}</p>
      <GrantForm />
      <h2>{t('mandates.mine')}</h2>
      {list.isPending && <Loading />}
      <ErrorBox error={list.error} onRetry={() => void list.refetch()} />
      {list.data && list.data.length === 0 && <p className="muted">{t('mandates.none')}</p>}
      {list.data && list.data.length > 0 && <MandateTable items={sortMandates(list.data)} />}
    </section>
  );
}

function GrantForm() {
  const qc = useQueryClient();
  const toast = useToast();
  const projects = useQuery({ queryKey: ['projects'], queryFn: api.projects });
  const agents = useQuery({ queryKey: ['agents'], queryFn: api.agents });
  const candidates = delegationProjects(projects.data?.items);
  const [project, setProject] = useState('');
  const [agent, setAgent] = useState('');
  const [actions, setActions] = useState<ChatDecisionAction[]>([]);
  const [days, setDays] = useState(7);
  const key = project || candidates[0]?.key || '';
  const current = candidates.find((p) => p.key === key);
  const allowed = delegableActions(current?.myRole);
  const eligible = eligibleMandateAgents(agents.data, key);
  const agentId = eligible.some((a) => a.id === agent) ? agent : (eligible[0]?.id ?? '');
  const chosen = actions.filter((a) => allowed.includes(a));
  const grant = useMutation({
    mutationFn: () => api.grantMandate(key, { agentId, actions: chosen, expiresInDays: days }),
    onSuccess: () => {
      toast(t('mandates.granted'));
      setActions([]);
      void qc.invalidateQueries({ queryKey: ['mandates'] });
    },
  });
  if (projects.isPending) return <Loading />;
  if (candidates.length === 0) return <p className="muted">{t('mandates.noProjects')}</p>;
  const toggle = (a: ChatDecisionAction) =>
    setActions((xs) => (xs.includes(a) ? xs.filter((x) => x !== a) : [...xs, a]));
  const ok = !!key && !!agentId && chosen.length > 0 && validMandateDays(days);

  return (
    <form
      className="form narrow"
      onSubmit={(e) => {
        e.preventDefault();
        if (ok) grant.mutate();
      }}
    >
      <h2>{t('mandates.grant')}</h2>
      <label>
        {t('mandates.project')}
        <select value={key} onChange={(e) => setProject(e.target.value)}>
          {candidates.map((p) => (
            <option key={p.key} value={p.key}>
              {p.key} – {p.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        {t('mandates.agent')}
        <select
          value={agentId}
          onChange={(e) => setAgent(e.target.value)}
          disabled={!eligible.length}
        >
          {eligible.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
      </label>
      {agents.data && eligible.length === 0 && (
        <p className="muted small">{t('mandates.noAgents')}</p>
      )}
      <fieldset>
        <legend>{t('mandates.actions')}</legend>
        {allowed.map((a) => (
          <label key={a} className="inline">
            <input type="checkbox" checked={chosen.includes(a)} onChange={() => toggle(a)} />
            {t(`chat.action.${a}` as const)}
          </label>
        ))}
      </fieldset>
      <label>
        {t('mandates.days', { max: MAX_MANDATE_DAYS })}
        <input
          type="number"
          min={1}
          max={MAX_MANDATE_DAYS}
          value={days}
          onChange={(e) => setDays(Number(e.target.value))}
          required
        />
      </label>
      <ErrorBox error={grant.error} />
      <div className="actions">
        <button type="submit" className="primary" disabled={!ok || grant.isPending}>
          {t('mandates.grantButton')}
        </button>
      </div>
    </form>
  );
}

function MandateTable({ items }: { items: MandateView[] }) {
  const qc = useQueryClient();
  const toast = useToast();
  const revoke = useMutation({
    mutationFn: (m: MandateView) => api.revokeMandate(m.project, m.id),
    onSuccess: () => {
      toast(t('mandates.revoked'));
      void qc.invalidateQueries({ queryKey: ['mandates'] });
    },
  });
  return (
    <>
      <ErrorBox error={revoke.error} />
      <table className="table">
        <thead>
          <tr>
            <th>{t('mandates.project')}</th>
            <th>{t('mandates.agent')}</th>
            <th>{t('mandates.actions')}</th>
            <th>{t('mandates.expires')}</th>
            <th>{t('mandates.status')}</th>
            <th>{t('common.actions')}</th>
          </tr>
        </thead>
        <tbody>
          {items.map((m) => (
            <tr key={m.id}>
              <td>{m.project ? <code>{m.project}</code> : t('chat.workspaceLevel')}</td>
              <td>{m.agent.name}</td>
              <td>{m.actions.map((a) => t(`chat.action.${a}` as const)).join(', ')}</td>
              <td className="nowrap">{formatDate(m.revokedAt ?? m.expiresAt)}</td>
              <td>
                <span className={`badge${m.status === 'active' ? ' status-approved' : ''}`}>
                  {t(`mandates.status.${m.status}` as const)}
                </span>
              </td>
              <td>
                {m.status === 'active' && (
                  <button
                    type="button"
                    className="small"
                    disabled={revoke.isPending}
                    onClick={() => revoke.mutate(m)}
                  >
                    {t('mandates.revoke')}
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
