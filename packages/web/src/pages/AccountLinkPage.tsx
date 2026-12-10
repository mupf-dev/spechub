import { useState, type FormEvent } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import { ErrorBox, Loading } from '../components/common';
import { Icon } from '../components/icons';
import { t } from '../i18n';
import { passwordIssue, PASSWORD_MIN_LENGTH, type AccountLinkPage } from '../lib/accounts';

/**
 * One-time link pages (ADR-25), shown without sign-in: `/setup?token=…` creates the first
 * workspace admin, `/password?token=…` accepts an invitation or resets a password. On success
 * the server sets the session cookie and the app starts signed in.
 */
export function AccountLinkPage({ link }: { link: AccountLinkPage }) {
  const info = useQuery({
    queryKey: ['linkInfo', link.token],
    queryFn: () => api.linkInfo(link.token),
    enabled: link.token !== '',
    retry: false,
  });
  const kind = info.data?.kind;
  const title =
    link.page === 'setup'
      ? t('account.setupTitle')
      : kind === 'reset'
        ? t('account.resetTitle')
        : t('account.inviteTitle');

  return (
    <main id="main" className="login">
      <h1 className="login-brand">
        <Icon name="logo" size={30} />
        SpecHub
      </h1>
      <h2>{title}</h2>
      {link.token === '' && <p className="alert">{t('account.linkMissing')}</p>}
      {info.isPending && link.token !== '' && <Loading />}
      {info.isError && (
        <>
          <ErrorBox error={info.error} />
          <p>
            <a href="/">{t('account.toLogin')}</a>
          </p>
        </>
      )}
      {info.data &&
        (link.page === 'setup' ? (
          kind === 'setup' ? (
            <SetupForm token={link.token} />
          ) : (
            <p className="alert">{t('account.linkMissing')}</p>
          )
        ) : kind === 'setup' ? (
          <p className="alert">{t('account.linkMissing')}</p>
        ) : (
          <PasswordForm
            token={link.token}
            email={info.data.email}
            name={info.data.displayName}
            kind={kind ?? 'invite'}
          />
        ))}
    </main>
  );
}

const done = () => window.location.replace('/');

function NewPasswordFields({
  password,
  confirm,
  setPassword,
  setConfirm,
}: {
  password: string;
  confirm: string;
  setPassword: (v: string) => void;
  setConfirm: (v: string) => void;
}) {
  return (
    <>
      <label>
        {t('account.newPassword')}
        <input
          type="password"
          autoComplete="new-password"
          required
          minLength={PASSWORD_MIN_LENGTH}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          aria-describedby="password-rules"
        />
      </label>
      <p id="password-rules" className="muted small">
        {t('account.passwordRules', { n: PASSWORD_MIN_LENGTH })}
      </p>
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
    </>
  );
}

function issueText(issue: ReturnType<typeof passwordIssue>): string | null {
  if (issue === 'short') return t('account.passwordShort', { n: PASSWORD_MIN_LENGTH });
  if (issue === 'mismatch') return t('account.passwordMismatch');
  return null;
}

function SetupForm({ token }: { token: string }) {
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [touched, setTouched] = useState(false);
  const issue = passwordIssue(password, confirm);
  const setup = useMutation({
    mutationFn: () =>
      api.setupAdmin({ token, email: email.trim(), displayName: name.trim(), password }),
    onSuccess: done,
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (!issue) setup.mutate();
  };
  return (
    <form onSubmit={submit} className="card form">
      <p className="muted">{t('account.setupLead')}</p>
      <label>
        {t('auth.email')}
        <input
          type="email"
          autoComplete="username"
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
      <NewPasswordFields {...{ password, confirm, setPassword, setConfirm }} />
      {touched && issue && <p className="alert">{issueText(issue)}</p>}
      <ErrorBox error={setup.error} />
      <div className="actions">
        <button type="submit" className="primary" disabled={setup.isPending}>
          {t('account.setupSubmit')}
        </button>
      </div>
    </form>
  );
}

function PasswordForm({
  token,
  email,
  name,
  kind,
}: {
  token: string;
  email: string | null;
  name: string | null;
  kind: 'invite' | 'reset';
}) {
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [touched, setTouched] = useState(false);
  const issue = passwordIssue(password, confirm);
  const set = useMutation({ mutationFn: () => api.setPassword(token, password), onSuccess: done });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (!issue) set.mutate();
  };
  return (
    <form onSubmit={submit} className="card form">
      <p className="muted">
        {kind === 'reset'
          ? t('account.resetLead', { email: email ?? '' })
          : t('account.inviteLead', { name: name ?? '', email: email ?? '' })}
      </p>
      {/* Lets password managers store the new password under the right account. */}
      <input type="hidden" autoComplete="username" value={email ?? ''} readOnly />
      <NewPasswordFields {...{ password, confirm, setPassword, setConfirm }} />
      {touched && issue && <p className="alert">{issueText(issue)}</p>}
      <ErrorBox error={set.error} />
      <div className="actions">
        <button type="submit" className="primary" disabled={set.isPending}>
          {t('account.passwordSubmit')}
        </button>
      </div>
    </form>
  );
}
