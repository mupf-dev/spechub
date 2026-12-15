import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import type { ApiKeyView } from '../api/types';
import { formatDate, t } from '../i18n';
import { API_KEY_MAX_DAYS, sortApiKeys, validApiKeyDays } from '../lib/accounts';
import { ErrorBox, Loading } from './common';
import { useReauth } from './SecondFactor';
import { SecretOnceDialog } from './SecretOnce';

/** Table of personal API keys with a revoke button (own keys or, for admins, a user's keys). */
export function ApiKeyTable({
  keys,
  onRevoke,
  pending,
}: {
  keys: ApiKeyView[];
  onRevoke: (k: ApiKeyView) => void;
  pending: boolean;
}) {
  if (keys.length === 0) return <p className="muted">{t('apiKeys.none')}</p>;
  return (
    <table className="table">
      <thead>
        <tr>
          <th>{t('apiKeys.prefix')}</th>
          <th>{t('apiKeys.name')}</th>
          <th>{t('apiKeys.created')}</th>
          <th>{t('apiKeys.expires')}</th>
          <th>{t('apiKeys.lastUsed')}</th>
          <th>{t('apiKeys.state')}</th>
          <th>{t('common.actions')}</th>
        </tr>
      </thead>
      <tbody>
        {sortApiKeys(keys).map((k) => (
          <tr key={k.id} className={k.status === 'active' ? undefined : 'archived'}>
            <td>
              <code>shu_{k.prefix}_…</code>
            </td>
            <td>{k.name}</td>
            <td className="nowrap">{formatDate(k.createdAt)}</td>
            <td className="nowrap">{formatDate(k.expiresAt)}</td>
            <td className="nowrap">
              {k.lastUsedAt ? formatDate(k.lastUsedAt) : t('apiKeys.neverUsed')}
            </td>
            <td>
              <span className={`badge${k.status === 'active' ? ' status-approved' : ''}`}>
                {t(`apiKeys.state.${k.status}` as const)}
              </span>
            </td>
            <td>
              {k.status === 'active' && (
                <button
                  type="button"
                  className="small danger"
                  disabled={pending}
                  onClick={() =>
                    window.confirm(t('apiKeys.confirmRevoke', { name: k.name })) && onRevoke(k)
                  }
                >
                  {t('apiKeys.revoke')}
                </button>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** "API-Schlüssel" in the account settings: own keys, create (shown once), revoke. */
export function OwnApiKeys() {
  const qc = useQueryClient();
  const keys = useQuery({ queryKey: ['apiKeys'], queryFn: api.apiKeys });
  const [name, setName] = useState('');
  const [days, setDays] = useState(90);
  const [created, setCreated] = useState<{ name: string; key: string } | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['apiKeys'] });
  // AC-1.33.2: creating a key asks for a re-authentication if the last one is older than 5 min.
  const { guard, dialog } = useReauth();
  const create = useMutation({
    mutationFn: () => guard(() => api.createApiKey(name.trim(), days)),
    onSuccess: (k) => {
      setCreated({ name: k.name, key: k.key });
      setName('');
      void refresh();
    },
  });
  const revoke = useMutation({
    mutationFn: (k: ApiKeyView) => api.revokeApiKey(k.id),
    onSuccess: refresh,
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (validApiKeyDays(days)) create.mutate();
  };
  return (
    <section aria-labelledby="apikeys-title">
      <h2 id="apikeys-title">{t('apiKeys.title')}</h2>
      <p className="muted">{t('apiKeys.lead')}</p>
      {dialog}
      <form className="form narrow" onSubmit={submit}>
        <label>
          {t('apiKeys.name')}
          <input required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          {t('apiKeys.days', { max: API_KEY_MAX_DAYS })}
          <input
            type="number"
            min={1}
            max={API_KEY_MAX_DAYS}
            required
            value={days}
            onChange={(e) => setDays(Number(e.target.value))}
          />
        </label>
        <ErrorBox error={create.error} />
        <div className="actions">
          <button
            type="submit"
            className="primary"
            disabled={create.isPending || !validApiKeyDays(days)}
          >
            {t('apiKeys.create')}
          </button>
        </div>
      </form>
      {created && (
        <SecretOnceDialog
          title={t('apiKeys.onceTitle', { name: created.name })}
          label={t('apiKeys.title')}
          hint={t('apiKeys.onceHint')}
          value={created.key}
          onClose={() => setCreated(null)}
        />
      )}
      <ErrorBox error={revoke.error} />
      {keys.isPending && <Loading />}
      <ErrorBox error={keys.error} onRetry={() => void keys.refetch()} />
      {keys.data && (
        <ApiKeyTable
          keys={keys.data}
          pending={revoke.isPending}
          onRevoke={(k) => revoke.mutate(k)}
        />
      )}
    </section>
  );
}

/** A user's keys for workspace admins (Benutzer page). */
export function UserApiKeys({ userId }: { userId: string }) {
  const qc = useQueryClient();
  const keys = useQuery({
    queryKey: ['userApiKeys', userId],
    queryFn: () => api.userApiKeys(userId),
  });
  const revoke = useMutation({
    mutationFn: (k: ApiKeyView) => api.revokeUserApiKey(userId, k.id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['userApiKeys', userId] }),
  });
  return (
    <>
      <ErrorBox error={revoke.error} />
      {keys.isPending && <Loading />}
      <ErrorBox error={keys.error} onRetry={() => void keys.refetch()} />
      {keys.data && (
        <ApiKeyTable
          keys={keys.data}
          pending={revoke.isPending}
          onRevoke={(k) => revoke.mutate(k)}
        />
      )}
    </>
  );
}
