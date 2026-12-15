import { useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import type { AgentTokenView, AgentView } from '../api/types';
import { ErrorBox, Loading } from '../components/common';
import { Dialog } from '../components/Dialog';
import { copyText, useToast } from '../components/toast';
import { formatDate, t } from '../i18n';
import {
  checkTokenExpiry,
  plaintextToken,
  sortTokens,
  TOKEN_DEFAULT_DAYS,
  TOKEN_MAX_DAYS,
  tokenState,
} from '../lib/agents';
import { AgentStatus, ScopeChips } from './AgentsPage';
import { useCatalogAccess } from './catalog/access';
import { AgentCatalogScopes } from './catalog/AgentCatalogScopes';

export function AgentPage() {
  const { id = '' } = useParams();
  const agent = useQuery({ queryKey: ['agent', id], queryFn: () => api.agent(id) });
  const { cm } = useCatalogAccess();

  if (agent.isPending) return <Loading />;
  if (agent.error) return <ErrorBox error={agent.error} onRetry={() => void agent.refetch()} />;
  const a = agent.data;
  return (
    <section className="detail-page">
      <nav className="crumbs" aria-label={t('nav.breadcrumb')}>
        <Link to="/agents">{t('nav.agents')}</Link> / {a.name}
      </nav>
      <div className="page-head">
        <h1 className="page-title">
          <span className="title-key">{t('actor.agent')}</span> {a.name} <AgentStatus agent={a} />
        </h1>
      </div>
      <dl className="meta facts">
        <dt>{t('agents.id')}</dt>
        <dd>
          <code>{a.id}</code>
        </dd>
        <dt>{t('projects.created')}</dt>
        <dd>
          {formatDate(a.createdAt)}
          {a.createdBy && ` – ${a.createdBy}`}
        </dd>
        {a.disabledAt && a.disabledAt !== 'disabled' && (
          <>
            <dt>{t('agents.disabledAt')}</dt>
            <dd>{formatDate(a.disabledAt)}</dd>
          </>
        )}
        <dt>{t('agents.projects')}</dt>
        <dd>
          <ScopeChips agent={a} />
        </dd>
      </dl>
      <section aria-labelledby="agent-catalogs">
        <h2 id="agent-catalogs">{t('agentCatalog.title')}</h2>
        <p className="muted small">
          {cm ? t('agentCatalog.intro') : t('agentCatalog.introReader')}
        </p>
        <AgentCatalogScopes agent={a} cm={cm} />
      </section>
      <EditAgent key={`${a.id}:${a.name}:${a.description}`} agent={a} />
      <Tokens agent={a} />
    </section>
  );
}

function EditAgent({ agent }: { agent: AgentView }) {
  const qc = useQueryClient();
  const [name, setName] = useState(agent.name);
  const [description, setDescription] = useState(agent.description);
  const [saved, setSaved] = useState(false);
  const refresh = (a?: AgentView) => {
    if (a?.id) qc.setQueryData(['agent', agent.id], a);
    return Promise.all([
      qc.invalidateQueries({ queryKey: ['agent', agent.id] }),
      qc.invalidateQueries({ queryKey: ['agents'] }),
    ]);
  };
  const save = useMutation({
    mutationFn: () =>
      api.updateAgent(agent.id, { name: name.trim(), description: description.trim() }),
    onSuccess: async (a) => {
      setSaved(true);
      await refresh(a);
    },
  });
  const disable = useMutation({
    mutationFn: () => api.disableAgent(agent.id),
    onSuccess: () => refresh(),
  });
  const disabled = !!agent.disabledAt;
  return (
    <form
      className="form narrow"
      onSubmit={(e) => {
        e.preventDefault();
        setSaved(false);
        save.mutate();
      }}
    >
      <h2>{t('agents.edit')}</h2>
      <fieldset disabled={disabled}>
        {disabled && <p className="muted">{t('agents.disabledHint')}</p>}
        <label>
          {t('agents.name')}
          <input value={name} onChange={(e) => setName(e.target.value)} required maxLength={100} />
        </label>
        <label>
          {t('agents.description')}
          <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={2} />
        </label>
        <ErrorBox error={save.error ?? disable.error} />
        {saved && (
          <p className="ok" role="status">
            {t('common.saved')}
          </p>
        )}
        <div className="actions">
          <button type="submit" className="primary" disabled={save.isPending}>
            {t('common.save')}
          </button>
          <button
            type="button"
            className="danger"
            disabled={disable.isPending}
            onClick={() =>
              window.confirm(t('agents.confirmDisable', { name: agent.name })) && disable.mutate()
            }
          >
            {t('agents.disable')}
          </button>
        </div>
      </fieldset>
    </form>
  );
}

function TokenStateBadge({ token }: { token: AgentTokenView }) {
  const s = tokenState(token);
  return <span className={`badge token-${s}`}>{t(`tokens.state.${s}` as const)}</span>;
}

function Tokens({ agent }: { agent: AgentView }) {
  const qc = useQueryClient();
  const tokens = useQuery({
    queryKey: ['agentTokens', agent.id],
    queryFn: () => api.agentTokens(agent.id),
  });
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<{ name: string; token: string } | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['agentTokens', agent.id] });
  const revoke = useMutation({
    mutationFn: (tok: AgentTokenView) => api.revokeAgentToken(agent.id, tok.id),
    onSuccess: refresh,
  });
  const disabled = !!agent.disabledAt;

  return (
    <section className="spec-section" aria-labelledby="tokens-title">
      <div className="section-head">
        <h2 id="tokens-title">{t('tokens.title')}</h2>
        {!disabled && (
          <button type="button" onClick={() => setCreating((c) => !c)} aria-expanded={creating}>
            {t('tokens.new')}
          </button>
        )}
      </div>
      <p className="muted small">{t('tokens.lead')}</p>
      {creating && (
        <CreateToken
          agent={agent}
          onCancel={() => setCreating(false)}
          onCreated={(c) => {
            setCreating(false);
            setCreated(c);
            void refresh();
          }}
        />
      )}
      {created && (
        <TokenOnceDialog
          name={created.name}
          token={created.token}
          onClose={() => setCreated(null)}
        />
      )}
      <ErrorBox error={revoke.error} />
      {tokens.isPending && <Loading />}
      <ErrorBox error={tokens.error} onRetry={() => void tokens.refetch()} />
      {tokens.data &&
        (tokens.data.length === 0 ? (
          <p className="muted">{t('tokens.none')}</p>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>{t('tokens.prefix')}</th>
                <th>{t('tokens.name')}</th>
                <th>{t('tokens.created')}</th>
                <th>{t('tokens.expires')}</th>
                <th>{t('tokens.lastUsed')}</th>
                <th>{t('tokens.state')}</th>
                <th>{t('common.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {sortTokens(tokens.data).map((tok) => {
                const s = tokenState(tok);
                return (
                  <tr
                    key={tok.id}
                    className={s === 'revoked' || s === 'expired' ? 'archived' : undefined}
                  >
                    <td>
                      <code title={t('tokens.idTitle', { id: tok.id })}>sh_{tok.prefix}_…</code>
                    </td>
                    <td>{tok.name}</td>
                    <td className="nowrap">
                      {formatDate(tok.createdAt)}
                      {tok.createdBy && <span className="muted small"> · {tok.createdBy}</span>}
                    </td>
                    <td className="nowrap">{formatDate(tok.expiresAt)}</td>
                    <td className="nowrap">
                      {tok.lastUsedAt ? formatDate(tok.lastUsedAt) : t('tokens.neverUsed')}
                    </td>
                    <td>
                      <TokenStateBadge token={tok} />
                      {tok.revokedAt && (
                        <span className="muted small"> {formatDate(tok.revokedAt)}</span>
                      )}
                    </td>
                    <td>
                      {!tok.revokedAt && (
                        <button
                          type="button"
                          className="danger"
                          disabled={revoke.isPending}
                          onClick={() =>
                            window.confirm(
                              t('tokens.confirmRevoke', { name: tok.name, prefix: tok.prefix }),
                            ) && revoke.mutate(tok)
                          }
                        >
                          {t('tokens.revoke')}
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ))}
    </section>
  );
}

function CreateToken({
  agent,
  onCancel,
  onCreated,
}: {
  agent: AgentView;
  onCancel: () => void;
  onCreated: (c: { name: string; token: string }) => void;
}) {
  const [name, setName] = useState('');
  const [days, setDays] = useState(String(TOKEN_DEFAULT_DAYS));
  const check = checkTokenExpiry(days);
  const create = useMutation({
    mutationFn: async () => {
      if (!check.ok)
        throw new Error(t(`tokens.expiry.${check.error}` as const, { max: TOKEN_MAX_DAYS }));
      const res = await api.createAgentToken(agent.id, {
        name: name.trim(),
        expiresAt: check.expiresAt,
      });
      const token = plaintextToken(res);
      if (!token) throw new Error(t('tokens.noPlaintext'));
      return { name: name.trim(), token };
    },
    onSuccess: onCreated,
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate();
  };
  return (
    <form
      className="card form"
      onSubmit={submit}
      onKeyDown={(e) => e.key === 'Escape' && onCancel()}
    >
      <h3>{t('tokens.new')}</h3>
      <label>
        {t('tokens.name')}
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
          maxLength={100}
          placeholder={t('tokens.namePlaceholder')}
          autoFocus
        />
      </label>
      <label>
        {t('tokens.days', { max: TOKEN_MAX_DAYS })}
        <input
          className="short"
          type="number"
          min={1}
          max={TOKEN_MAX_DAYS}
          step={1}
          value={days}
          onChange={(e) => setDays(e.target.value)}
          required
          aria-invalid={!check.ok}
          aria-describedby="token-expiry-note"
        />
      </label>
      <p id="token-expiry-note" className={check.ok ? 'muted small' : 'alert error small'}>
        {check.ok
          ? t('tokens.expiresOn', { date: formatDate(check.expiresAt) })
          : t(`tokens.expiry.${check.error}` as const, { max: TOKEN_MAX_DAYS })}
      </p>
      <ErrorBox error={create.error} />
      <div className="actions">
        <button
          type="submit"
          className="primary"
          disabled={create.isPending || !check.ok || !name.trim()}
        >
          {t('tokens.create')}
        </button>
        <button type="button" onClick={onCancel}>
          {t('common.cancel')}
        </button>
      </div>
    </form>
  );
}

/** Shows the plaintext token exactly once; closing requires an explicit button. */
function TokenOnceDialog({
  name,
  token,
  onClose,
}: {
  name: string;
  token: string;
  onClose: () => void;
}) {
  const toast = useToast();
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    const ok = await copyText(token);
    setCopied(ok);
    toast(ok ? t('tokens.copied') : t('context.copyFailed'), ok ? 'ok' : 'error');
  };
  return (
    <Dialog title={t('tokens.onceTitle', { name })} onClose={onClose} dismissable={false}>
      <div className="alert warn" role="alert">
        <strong>{t('tokens.onceWarning')}</strong>
        <p>{t('tokens.onceHint')}</p>
      </div>
      <label className="token-field">
        {t('tokens.plaintext')}
        <input
          readOnly
          value={token}
          className="mono"
          onFocus={(e) => e.target.select()}
          autoFocus
          spellCheck={false}
        />
      </label>
      <div className="actions">
        <button type="button" className="primary" onClick={() => void copy()}>
          {t('common.copy')}
        </button>
        <button
          type="button"
          onClick={() => (copied || window.confirm(t('tokens.confirmCloseUncopied'))) && onClose()}
        >
          {t('tokens.done')}
        </button>
      </div>
    </Dialog>
  );
}
