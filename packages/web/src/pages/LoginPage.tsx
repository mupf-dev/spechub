import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import { ErrorBox, Loading } from '../components/common';
import { t } from '../i18n';

export function LoginPage() {
  const qc = useQueryClient();
  const config = useQuery({ queryKey: ['authConfig'], queryFn: api.authConfig, retry: false });
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const login = useMutation({
    mutationFn: () => api.devLogin(email.trim(), name.trim()),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['me'] }),
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    login.mutate();
  };

  // Without /auth/config we still offer OIDC, the default production path.
  const oidc = config.data?.oidc ?? true;
  const devLogin = config.data?.devLogin ?? false;

  return (
    <main id="main" className="login">
      <h1>SpecHub</h1>
      <p className="muted">{t('auth.intro')}</p>
      {config.isPending && <Loading />}
      {oidc && (
        <p>
          <a className="button primary" href="/auth/login">
            {t('auth.oidc')}
          </a>
        </p>
      )}
      {devLogin && (
        <form onSubmit={submit} className="card form">
          <h2>{t('auth.devTitle')}</h2>
          <p className="muted">{t('auth.devNote')}</p>
          <label>
            {t('auth.email')}
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoFocus
            />
          </label>
          <label>
            {t('auth.name')}
            <input required value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <ErrorBox error={login.error} />
          <div className="actions">
            <button type="submit" className="primary" disabled={login.isPending}>
              {t('auth.devSubmit')}
            </button>
          </div>
        </form>
      )}
      {config.isSuccess && !oidc && !devLogin && <p className="alert">{t('auth.noMethod')}</p>}
    </main>
  );
}
