import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import type { PasskeyView } from '../api/types';
import { formatDate, t } from '../i18n';
import { ErrorBox, Loading } from './common';
import { PasskeySetup, RecoveryCodesDialog, TotpSetup, useReauth } from './SecondFactor';
import { useToast } from './toast';

/**
 * "Zweiter Faktor" in the account settings (REQ-1.33): authenticator app, passkeys and recovery
 * codes. Every change asks for a re-authentication if the last one is older than 5 minutes.
 */
export function MfaSettings() {
  const qc = useQueryClient();
  const toast = useToast();
  const status = useQuery({ queryKey: ['mfaStatus'], queryFn: api.mfaStatus });
  const { guard, dialog } = useReauth();
  const [adding, setAdding] = useState<'totp' | 'passkey' | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['mfaStatus'] });
  const added = (c: string[] | null) => {
    setAdding(null);
    toast(t('mfa.saved'));
    if (c) setCodes(c);
    void refresh();
  };
  const removeTotp = useMutation({
    mutationFn: () => guard(api.removeTotp),
    onSuccess: refresh,
  });
  const removePasskey = useMutation({
    mutationFn: (k: PasskeyView) => guard(() => api.removePasskey(k.id)),
    onSuccess: refresh,
  });
  const newCodes = useMutation({
    mutationFn: () => guard(api.newRecoveryCodes),
    onSuccess: (r) => {
      setCodes(r.recoveryCodes);
      void refresh();
    },
  });

  const s = status.data;
  return (
    <section aria-labelledby="mfa-title">
      <h2 id="mfa-title">{t('mfa.title')}</h2>
      {dialog}
      {codes && <RecoveryCodesDialog codes={codes} onClose={() => setCodes(null)} />}
      {status.isPending && <Loading />}
      <ErrorBox error={status.error} onRetry={() => void status.refetch()} />
      {s && !s.available && <p className="muted">{t('mfa.notLocal')}</p>}
      {s?.available && (
        <>
          <p className="muted">{s.required ? t('mfa.leadRequired') : t('mfa.lead')}</p>
          <ErrorBox error={removeTotp.error ?? removePasskey.error ?? newCodes.error} />

          <h3>{t('mfa.totp.title')}</h3>
          {s.totp.enabled ? (
            <p>
              {t('mfa.totp.enabledSince', { date: formatDate(s.totp.confirmedAt) })}{' '}
              <button
                type="button"
                className="small danger"
                disabled={removeTotp.isPending}
                onClick={() => window.confirm(t('mfa.totp.confirmRemove')) && removeTotp.mutate()}
              >
                {t('mfa.remove')}
              </button>
            </p>
          ) : adding === 'totp' ? (
            <TotpSetup
              start={() => guard(api.startTotp)}
              confirm={(code) => guard(() => api.confirmTotp(code))}
              onDone={added}
              onCancel={() => setAdding(null)}
            />
          ) : (
            <p>
              <span className="muted">{t('mfa.totp.none')}</span>{' '}
              <button type="button" className="small" onClick={() => setAdding('totp')}>
                {t('mfa.totp.setup')}
              </button>
            </p>
          )}

          <h3>{t('mfa.passkey.title')}</h3>
          {s.passkeys.length === 0 ? (
            <p className="muted">{t('mfa.passkey.none')}</p>
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>{t('mfa.passkey.name')}</th>
                  <th>{t('apiKeys.created')}</th>
                  <th>{t('apiKeys.lastUsed')}</th>
                  <th>{t('common.actions')}</th>
                </tr>
              </thead>
              <tbody>
                {s.passkeys.map((k) => (
                  <tr key={k.id}>
                    <td>
                      {k.name}
                      {k.backedUp && <span className="badge"> {t('mfa.passkey.synced')}</span>}
                    </td>
                    <td className="nowrap">{formatDate(k.createdAt)}</td>
                    <td className="nowrap">
                      {k.lastUsedAt ? formatDate(k.lastUsedAt) : t('apiKeys.neverUsed')}
                    </td>
                    <td>
                      <button
                        type="button"
                        className="small danger"
                        disabled={removePasskey.isPending}
                        onClick={() =>
                          window.confirm(t('mfa.passkey.confirmRemove', { name: k.name })) &&
                          removePasskey.mutate(k)
                        }
                      >
                        {t('mfa.remove')}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {adding === 'passkey' ? (
            <PasskeySetup
              options={() => guard(api.passkeyOptions)}
              register={(name, response) => api.addPasskey(name, response)}
              onDone={added}
              onCancel={() => setAdding(null)}
            />
          ) : (
            <p>
              <button type="button" className="small" onClick={() => setAdding('passkey')}>
                {t('mfa.passkey.add')}
              </button>
            </p>
          )}

          <h3>{t('mfa.recovery.title')}</h3>
          <p>
            <span className={s.recoveryCodes.remaining <= 3 ? 'alert-text' : 'muted'}>
              {t('mfa.recovery.remaining', { n: s.recoveryCodes.remaining })}
            </span>{' '}
            {(s.totp.enabled || s.passkeys.length > 0) && (
              <button
                type="button"
                className="small"
                disabled={newCodes.isPending}
                onClick={() => window.confirm(t('mfa.recovery.confirmNew')) && newCodes.mutate()}
              >
                {t('mfa.recovery.new')}
              </button>
            )}
          </p>
        </>
      )}
    </section>
  );
}
