import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import type { CatalogApprovalMode, WorkspaceSettingsView } from '../api/catalog-types';
import type { ChatDecisionsMode } from '../api/types';
import { ConflictOrError, ErrorBox, Loading } from '../components/common';
import { useToast } from '../components/toast';
import { WorkingAgreementPanel } from '../components/WorkingAgreement';
import { formatDate, t } from '../i18n';
import { delegationAllowed, effectiveChatMode } from '../lib/chat';
import { mayOpenWorkspace } from '../lib/catalogs';
import { useCatalogAccess, whoamiQuery, workspaceSettingsQuery } from './catalog/access';
import { AgentCatalogScopes } from './catalog/AgentCatalogScopes';

/**
 * „Arbeitsbereich“ (ADR-17, REQ-2.14–2.16, REQ-1.32): default working agreement (workspace
 * admins), compliance managers (granted by workspace admins),
 * catalog approval settings (workspace admins) and agent catalog scopes (compliance managers).
 */
export function WorkspacePage() {
  const { me, cm, admin, loading } = useCatalogAccess();
  if (loading) return <Loading />;
  if (!mayOpenWorkspace(me, cm))
    return (
      <section className="detail-page">
        <h1 className="page-title">{t('workspace.title')}</h1>
        <p className="alert">{t('workspace.noAccess')}</p>
      </section>
    );
  return (
    <section className="detail-page list-page">
      <nav className="crumbs" aria-label={t('nav.breadcrumb')}>
        <Link to="/catalogs">{t('catalogs.title')}</Link> / {t('workspace.title')}
      </nav>
      <h1 className="page-title">{t('workspace.title')}</h1>
      <p className="muted">{t('workspace.intro')}</p>
      <section aria-labelledby="ws-agreement">
        <h2 id="ws-agreement">{t('agreement.workspaceTitle')}</h2>
        <WorkingAgreementPanel project={null} />
      </section>
      <ComplianceManagers admin={admin} />
      <CatalogSettings admin={admin} />
      <AgentScopes cm={cm} />
    </section>
  );
}

function ComplianceManagers({ admin }: { admin: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const roles = useQuery({ queryKey: ['workspaceRoles'], queryFn: api.workspaceRoles });
  const users = useQuery({ queryKey: ['adminUsers'], queryFn: api.adminUsers, enabled: admin });
  const [pick, setPick] = useState('');
  const change = useMutation({
    mutationFn: (v: { userId: string; granted: boolean }) =>
      api.setComplianceManager(v.userId, v.granted),
    onSuccess: async (_r, v) => {
      setPick('');
      toast(v.granted ? t('workspace.cm.granted') : t('workspace.cm.revoked'));
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['workspaceRoles'] }),
        qc.invalidateQueries({ queryKey: whoamiQuery.queryKey }),
      ]);
    },
  });
  const holders = new Set((roles.data ?? []).map((r) => r.userId));
  const candidates = (users.data ?? []).filter((u) => !u.disabled && !holders.has(u.id));
  return (
    <section aria-labelledby="ws-cm">
      <h2 id="ws-cm">{t('workspace.cm.title')}</h2>
      <p className="muted small">{t('workspace.cm.intro')}</p>
      {roles.isPending && <Loading />}
      <ErrorBox error={roles.error} onRetry={() => void roles.refetch()} />
      {roles.data &&
        (roles.data.length === 0 ? (
          <p className="muted">{t('workspace.cm.none')}</p>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>{t('auth.name')}</th>
                <th>{t('auth.email')}</th>
                <th>{t('workspace.cm.since')}</th>
                {admin && <th>{t('common.actions')}</th>}
              </tr>
            </thead>
            <tbody>
              {roles.data.map((r) => (
                <tr key={r.userId}>
                  <td>{r.displayName}</td>
                  <td>{r.email ?? '–'}</td>
                  <td className="nowrap">{formatDate(r.grantedAt)}</td>
                  {admin && (
                    <td>
                      <button
                        type="button"
                        className="small"
                        disabled={change.isPending}
                        onClick={() =>
                          window.confirm(
                            t('workspace.cm.confirmRevoke', { name: r.displayName }),
                          ) && change.mutate({ userId: r.userId, granted: false })
                        }
                      >
                        {t('workspace.cm.revoke')}
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        ))}
      {admin && (
        <form
          className="toolbar"
          onSubmit={(e) => {
            e.preventDefault();
            if (pick) change.mutate({ userId: pick, granted: true });
          }}
        >
          <label className="inline">
            {t('workspace.cm.user')}
            <select value={pick} onChange={(e) => setPick(e.target.value)}>
              <option value="">–</option>
              {candidates.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.displayName}
                  {u.email ? ` (${u.email})` : ''}
                  {u.isWorkspaceAdmin ? ` · ${t('workspace.cm.isAdmin')}` : ''}
                </option>
              ))}
            </select>
          </label>
          <button type="submit" className="primary" disabled={!pick || change.isPending}>
            {t('workspace.cm.grant')}
          </button>
        </form>
      )}
      {admin && <p className="muted small">{t('workspace.cm.adminNote')}</p>}
      <ErrorBox error={change.error ?? users.error} />
    </section>
  );
}

function CatalogSettings({ admin }: { admin: boolean }) {
  const settings = useQuery(workspaceSettingsQuery);
  return (
    <section aria-labelledby="ws-settings">
      <h2 id="ws-settings">{t('workspace.settings.title')}</h2>
      {settings.isPending && <Loading />}
      <ErrorBox error={settings.error} onRetry={() => void settings.refetch()} />
      {settings.data && (
        <SettingsForm key={settings.data.version} s={settings.data} admin={admin} />
      )}
    </section>
  );
}

function SettingsForm({ s, admin }: { s: WorkspaceSettingsView; admin: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [mode, setMode] = useState<CatalogApprovalMode>(s.catalogApprovalMode);
  const [required, setRequired] = useState(s.catalogRequiredApprovals);
  const [chat, setChat] = useState<ChatDecisionsMode>(s.catalogChatDecisions);
  const save = useMutation({
    mutationFn: () =>
      api.updateWorkspaceSettings(
        {
          catalogApprovalMode: mode,
          catalogRequiredApprovals: required,
          catalogChatDecisions: effectiveChatMode(chat, mode),
        },
        s.version,
      ),
    onSuccess: (v) => {
      qc.setQueryData(workspaceSettingsQuery.queryKey, v);
      void qc.invalidateQueries({ queryKey: ['catalogRevision'] });
      toast(t('common.saved'));
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };
  return (
    <form className="form narrow" onSubmit={submit}>
      <fieldset disabled={!admin}>
        {!admin && <p className="muted small">{t('workspace.settings.adminOnly')}</p>}
        <fieldset>
          <legend>{t('workspace.settings.mode')}</legend>
          {(['team', 'solo'] as const).map((m) => (
            <label key={m} className="inline">
              <input
                type="radio"
                name="catalogApprovalMode"
                checked={mode === m}
                onChange={() => setMode(m)}
              />
              <span>
                <b>{t(`workspace.settings.mode.${m}` as const)}</b>{' '}
                <span className="muted small">
                  {t(`workspace.settings.mode.${m}.help` as const)}
                </span>
              </span>
            </label>
          ))}
        </fieldset>
        <label>
          {t('workspace.settings.required')}
          <input
            type="number"
            min={1}
            max={10}
            value={required}
            disabled={mode === 'solo'}
            onChange={(e) => setRequired(Math.max(1, Math.min(10, Number(e.target.value) || 1)))}
          />
          {mode === 'solo' && (
            <small className="muted">{t('workspace.settings.requiredSolo')}</small>
          )}
        </label>
        <fieldset>
          <legend>{t('workspace.settings.chat')}</legend>
          {(['off', 'confirm', 'delegation'] as const).map((m) => {
            const blocked = m === 'delegation' && !delegationAllowed(mode);
            return (
              <label key={m} className="inline">
                <input
                  type="radio"
                  name="catalogChatDecisions"
                  checked={effectiveChatMode(chat, mode) === m}
                  disabled={blocked}
                  onChange={() => setChat(m)}
                />
                <span>
                  <b>{t(`settings.chatDecisions.${m}` as const)}</b>{' '}
                  <span className="muted small">
                    {blocked
                      ? t('settings.chatDecisions.delegationSoloOnly')
                      : t(`workspace.settings.chat.${m}` as const)}
                  </span>
                </span>
              </label>
            );
          })}
        </fieldset>
        <ConflictOrError
          error={save.error}
          message={t('workspace.settings.conflict')}
          onReload={() => {
            save.reset();
            void qc.invalidateQueries({ queryKey: workspaceSettingsQuery.queryKey });
          }}
        />
        {admin && (
          <div className="actions">
            <button type="submit" className="primary" disabled={save.isPending}>
              {t('common.save')}
            </button>
          </div>
        )}
      </fieldset>
    </form>
  );
}

function AgentScopes({ cm }: { cm: boolean }) {
  const agents = useQuery({ queryKey: ['agents'], queryFn: api.agents });
  const active = (agents.data ?? []).filter((a) => !a.disabledAt);
  return (
    <section aria-labelledby="ws-agents">
      <h2 id="ws-agents">{t('workspace.agents.title')}</h2>
      <p className="muted small">
        {cm ? t('workspace.agents.intro') : t('workspace.agents.introReader')}
      </p>
      {agents.isPending && <Loading />}
      <ErrorBox error={agents.error} onRetry={() => void agents.refetch()} />
      {agents.data && active.length === 0 && <p className="muted">{t('workspace.agents.none')}</p>}
      {active.length > 0 && (
        <table className="table">
          <thead>
            <tr>
              <th>{t('agents.name')}</th>
              <th>{t('workspace.agents.scopes')}</th>
            </tr>
          </thead>
          <tbody>
            {active.map((a) => (
              <tr key={a.id}>
                <td>
                  <Link to={`/agents/${encodeURIComponent(a.id)}`}>{a.name}</Link>
                </td>
                <td>
                  <AgentCatalogScopes agent={a} cm={cm} compact />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
