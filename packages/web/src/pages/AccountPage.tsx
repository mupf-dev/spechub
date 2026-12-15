import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import type { Me } from '../api/types';
import { OwnApiKeys } from '../components/ApiKeys';
import { ErrorBox, Loading } from '../components/common';
import { MfaSettings } from '../components/MfaSettings';
import { useToast } from '../components/toast';
import { formatDate, t } from '../i18n';
import {
  describeUserAgent,
  passwordIssue,
  PASSWORD_MIN_LENGTH,
  sortSessions,
  validDisplayName,
} from '../lib/accounts';

/**
 * "Konto" (ADR-25, REQ-1.33, REQ-1.37, REQ-1.38): display name, password, second factor,
 * sessions, personal API keys.
 */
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
      <DisplayNameForm me={me} />
      {me.hasPassword && <ChangePassword />}
      <MfaSettings />
      <Sessions />
      <OwnApiKeys />
    </section>
  );
}

/** Correction of the own display name (REQ-1.38, DSGVO Art. 16). */
function DisplayNameForm({ me }: { me: Me }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState(me.displayName);
  const valid = validDisplayName(name);
  const save = useMutation({
    mutationFn: () => api.updateMe(name.trim()),
    onSuccess: (u) => {
      toast(t('account.nameSaved', { name: u.displayName }));
      void qc.invalidateQueries({ queryKey: ['me'] });
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (valid) save.mutate();
  };
  return (
    <form className="form narrow" onSubmit={submit} aria-labelledby="name-title">
      <h2 id="name-title">{t('account.displayName')}</h2>
      <p className="muted small">{t('account.displayNameLead')}</p>
      <label>
        {t('auth.name')}
        <input
          required
          maxLength={200}
          autoComplete="name"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <ErrorBox error={save.error} />
      <div className="actions">
        <button
          type="submit"
          className="primary"
          disabled={save.isPending || !valid || name.trim() === me.displayName}
        >
          {t('account.saveName')}
        </button>
      </div>
    </form>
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

/** "Sitzungen" (REQ-1.37): active sessions with device and times; end one or all others. */
function Sessions() {
  const toast = useToast();
  const qc = useQueryClient();
  const sessions = useQuery({ queryKey: ['mySessions'], queryFn: api.mySessions });
  const refresh = () => qc.invalidateQueries({ queryKey: ['mySessions'] });
  const endOthers = useMutation({
    mutationFn: api.endOtherSessions,
    onSuccess: (r) => {
      toast(t('account.sessionsEnded', { n: r.endedSessions }));
      void refresh();
    },
  });
  const endOne = useMutation({
    mutationFn: (id: string) => api.endSession(id),
    onSuccess: () => {
      toast(t('account.sessionEnded'));
      void refresh();
    },
  });
  const list = sortSessions(sessions.data ?? []);
  const others = list.filter((s) => !s.current).length;
  return (
    <section aria-labelledby="sessions-title">
      <h2 id="sessions-title">{t('account.sessions')}</h2>
      <p className="muted">{t('account.sessionsLead')}</p>
      {sessions.isPending && <Loading />}
      <ErrorBox error={sessions.error ?? endOne.error ?? endOthers.error} />
      {sessions.data && (
        <table className="table">
          <thead>
            <tr>
              <th>{t('account.sessionDevice')}</th>
              <th>{t('account.sessionCreated')}</th>
              <th>{t('account.sessionLastSeen')}</th>
              <th>{t('common.actions')}</th>
            </tr>
          </thead>
          <tbody>
            {list.map((s) => (
              <tr key={s.id}>
                <td title={s.userAgent ?? undefined}>
                  {describeUserAgent(s.userAgent) ?? t('account.sessionUnknownDevice')}
                  {s.current && (
                    <span className="badge status-approved"> {t('account.sessionCurrent')}</span>
                  )}
                </td>
                <td className="nowrap">{formatDate(s.createdAt)}</td>
                <td className="nowrap">{formatDate(s.lastSeenAt)}</td>
                <td className="actions-cell">
                  {!s.current && (
                    <button
                      type="button"
                      className="small danger"
                      disabled={endOne.isPending}
                      onClick={() => endOne.mutate(s.id)}
                    >
                      {t('account.endSession')}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="actions">
        <button
          type="button"
          disabled={endOthers.isPending || (sessions.data !== undefined && others === 0)}
          onClick={() => endOthers.mutate()}
        >
          {t('account.endOthers')}
        </button>
      </div>
    </section>
  );
}
