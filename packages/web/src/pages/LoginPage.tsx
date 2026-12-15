import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import { ErrorBox, Loading } from '../components/common';
import { Icon } from '../components/icons';
import { LegalLinks } from '../components/LegalLinks';
import { t } from '../i18n';

export function LoginPage() {
  const config = useQuery({ queryKey: ['authConfig'], queryFn: api.authConfig, retry: false });

  // Without /auth/config we still offer OIDC, the default production path.
  const oidc = config.data?.oidc ?? true;
  const local = config.data?.local ?? false;
  const devLogin = config.data?.devLogin ?? false;

  return (
    <main id="main" className="login">
      <h1 className="login-brand">
        <Icon name="logo" size={30} />
        SpecHub
      </h1>
      <p className="muted">{t('auth.intro')}</p>
      {config.isPending && <Loading />}
      {local && <LocalLoginForm setupRequired={config.data?.setupRequired ?? false} />}
      {oidc && (
        <p>
          <a className={`button${local ? '' : ' primary'}`} href="/auth/login">
            {t('auth.oidc')}
          </a>
        </p>
      )}
      {devLogin && <DevLoginForm />}
      {config.isSuccess && !oidc && !local && !devLogin && (
        <p className="alert">{t('auth.noMethod')}</p>
      )}
      <LegalLinks />
    </main>
  );
}

/** E-mail + password (ADR-25). */
function LocalLoginForm({ setupRequired }: { setupRequired: boolean }) {
  const qc = useQueryClient();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const login = useMutation({
    mutationFn: () => api.localLogin(email.trim(), password),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['me'] }),
    onError: () => setPassword(''),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    login.mutate();
  };
  return (
    <form onSubmit={submit} className="card form" aria-labelledby="local-login-title">
      <h2 id="local-login-title">{t('auth.localTitle')}</h2>
      {setupRequired && <p className="alert">{t('auth.setupRequired')}</p>}
      <label>
        {t('auth.email')}
        <input
          type="email"
          name="email"
          autoComplete="username"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          autoFocus
        />
      </label>
      <label>
        {t('auth.password')}
        <input
          type="password"
          name="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </label>
      <ErrorBox error={login.error} />
      <div className="actions">
        <button type="submit" className="primary" disabled={login.isPending}>
          {t('auth.localSubmit')}
        </button>
      </div>
      <p className="muted small">{t('auth.forgotPassword')}</p>
    </form>
  );
}

function DevLoginForm() {
  const qc = useQueryClient();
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
  return (
    <form onSubmit={submit} className="card form">
      <h2>{t('auth.devTitle')}</h2>
      <p className="muted">{t('auth.devNote')}</p>
      <label>
        {t('auth.email')}
        <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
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
  );
}
