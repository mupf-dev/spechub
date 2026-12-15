import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { useMutation } from '@tanstack/react-query';
import { api } from '../api/client';
import type { Me } from '../api/types';
import { OwnApiKeys } from '../components/ApiKeys';
import { ErrorBox } from '../components/common';
import { MfaSettings } from '../components/MfaSettings';
import { useToast } from '../components/toast';
import { t } from '../i18n';
import { passwordIssue, PASSWORD_MIN_LENGTH } from '../lib/accounts';

/** "Konto" (ADR-25): own password, second factor (REQ-1.33), other sessions, personal API keys. */
export function AccountPage({ me }: { me: Me }) {
  return (
    <section>
      <nav className="crumbs" aria-label={t('nav.breadcrumb')}>
        <Link to="/projects">{t('nav.projects')}</Link> / {t('account.title')}
      </nav>
      <h1>{t('account.title')}</h1>
      <dl className="meta facts">
        <dt>{t('auth.name')}</dt>
        <dd>{me.displayName}</dd>
        <dt>{t('auth.email')}</dt>
        <dd>{me.email ?? '–'}</dd>
        <dt>{t('users.method')}</dt>
        <dd>{t(`users.method.${me.method ?? 'oidc'}` as const)}</dd>
      </dl>
      {me.hasPassword && <ChangePassword />}
      <MfaSettings />
      <OtherSessions />
      <OwnApiKeys />
    </section>
  );
}

function ChangePassword() {
  const toast = useToast();
  const [current, setCurrent] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [touched, setTouched] = useState(false);
  const issue = passwordIssue(password, confirm);
  const change = useMutation({
    mutationFn: () => api.changePassword(current, password),
    onSuccess: (r) => {
      toast(t('account.passwordChanged', { n: r.endedSessions }));
      setCurrent('');
      setPassword('');
      setConfirm('');
      setTouched(false);
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (!issue) change.mutate();
  };
  return (
    <form className="form narrow" onSubmit={submit} aria-labelledby="pw-title">
      <h2 id="pw-title">{t('account.changePassword')}</h2>
      <label>
        {t('account.currentPassword')}
        <input
          type="password"
          autoComplete="current-password"
          required
          value={current}
          onChange={(e) => setCurrent(e.target.value)}
        />
      </label>
      <label>
        {t('account.newPassword')}
        <input
          type="password"
          autoComplete="new-password"
          required
          minLength={PASSWORD_MIN_LENGTH}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </label>
      <p className="muted small">{t('account.passwordRules', { n: PASSWORD_MIN_LENGTH })}</p>
      <label>
        {t('account.confirmPassword')}
        <input
          type="password"
          autoComplete="new-password"
          required
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
        />
      </label>
      {touched && issue === 'short' && (
        <p className="alert">{t('account.passwordShort', { n: PASSWORD_MIN_LENGTH })}</p>
      )}
      {touched && issue === 'mismatch' && <p className="alert">{t('account.passwordMismatch')}</p>}
      <ErrorBox error={change.error} />
      <div className="actions">
        <button type="submit" className="primary" disabled={change.isPending}>
          {t('account.changePasswordSubmit')}
        </button>
      </div>
    </form>
  );
}

function OtherSessions() {
  const toast = useToast();
  const end = useMutation({
    mutationFn: api.endOtherSessions,
    onSuccess: (r) => toast(t('account.sessionsEnded', { n: r.endedSessions })),
  });
  return (
    <section aria-labelledby="sessions-title">
      <h2 id="sessions-title">{t('account.sessions')}</h2>
      <p className="muted">{t('account.sessionsLead')}</p>
      <ErrorBox error={end.error} />
      <button type="button" disabled={end.isPending} onClick={() => end.mutate()}>
        {t('account.endOthers')}
      </button>
    </section>
  );
}
