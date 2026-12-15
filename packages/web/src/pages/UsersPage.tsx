import { Fragment, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import type { AccountLinkView, AdminUserView, Me } from '../api/types';
import { UserApiKeys } from '../components/ApiKeys';
import { ErrorBox, Loading } from '../components/common';
import { SecretOnceDialog } from '../components/SecretOnce';
import { useToast } from '../components/toast';
import { formatDate, t } from '../i18n';
import { isLastAdmin, sortUsers } from '../lib/accounts';

type ShownLink = { title: string; link: AccountLinkView };

/**
 * "Benutzer" (ADR-25, workspace admins): all users with sign-in method and state; invite with a
 * one-time link, disable/enable, password reset link, workspace admin rights.
 */
export function UsersPage({ me }: { me: Me }) {
  const users = useQuery({
    queryKey: ['adminUsers'],
    queryFn: api.adminUsers,
    enabled: !!me.isWorkspaceAdmin,
  });
  const [shown, setShown] = useState<ShownLink | null>(null);

  if (!me.isWorkspaceAdmin) {
    return (
      <section>
        <h1>{t('users.title')}</h1>
        <p className="alert">{t('users.adminOnly')}</p>
      </section>
    );
  }
  return (
    <section>
      <nav className="crumbs" aria-label={t('nav.breadcrumb')}>
        <Link to="/projects">{t('nav.projects')}</Link> / {t('users.title')}
      </nav>
      <h1>{t('users.title')}</h1>
      <p className="muted">{t('users.intro')}</p>
      <InviteForm
        onInvited={(name, link) => setShown({ title: t('users.inviteLinkTitle', { name }), link })}
      />
      {shown && (
        <SecretOnceDialog
          title={shown.title}
          label={t('users.link')}
          hint={t('users.linkHint', { date: formatDate(shown.link.expiresAt) })}
          value={shown.link.url}
          onClose={() => setShown(null)}
        />
      )}
      <h2>{t('users.all')}</h2>
      {users.isPending && <Loading />}
      <ErrorBox error={users.error} onRetry={() => void users.refetch()} />
      {users.data && (
        <UserTable
          me={me}
          users={users.data}
          onLink={(name, link) => setShown({ title: t('users.resetLinkTitle', { name }), link })}
        />
      )}
      <EndAllSessions />
    </section>
  );
}

/** Ends the sessions of all users, e.g. after an incident (REQ-1.37); the own one stays. */
function EndAllSessions() {
  const toast = useToast();
  const end = useMutation({
    mutationFn: api.endAllSessions,
    onSuccess: (r) => toast(t('users.allSessionsEnded', { n: r.endedSessions })),
  });
  return (
    <section aria-labelledby="end-all-title">
      <h2 id="end-all-title">{t('users.endAllTitle')}</h2>
      <p className="muted">{t('users.endAllLead')}</p>
      <ErrorBox error={end.error} />
      <button
        type="button"
        className="danger"
        disabled={end.isPending}
        onClick={() => window.confirm(t('users.confirmEndAll')) && end.mutate()}
      >
        {t('users.endAll')}
      </button>
    </section>
  );
}

function InviteForm({ onInvited }: { onInvited: (name: string, link: AccountLinkView) => void }) {
  const qc = useQueryClient();
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const invite = useMutation({
    mutationFn: () => api.inviteUser(email.trim(), name.trim()),
    onSuccess: (res) => {
      onInvited(res.user.displayName, res.link);
      setEmail('');
      setName('');
      void qc.invalidateQueries({ queryKey: ['adminUsers'] });
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    invite.mutate();
  };
  return (
    <form className="form narrow" onSubmit={submit} aria-labelledby="invite-title">
      <h2 id="invite-title">{t('users.invite')}</h2>
      <label>
        {t('auth.email')}
        <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
      </label>
      <label>
        {t('auth.name')}
        <input required value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <ErrorBox error={invite.error} />
      <div className="actions">
        <button type="submit" className="primary" disabled={invite.isPending}>
          {t('users.inviteSubmit')}
        </button>
      </div>
    </form>
  );
}

function UserTable({
  me,
  users,
  onLink,
}: {
  me: Me;
  users: AdminUserView[];
  onLink: (name: string, link: AccountLinkView) => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const refresh = () => qc.invalidateQueries({ queryKey: ['adminUsers'] });
  const update = useMutation({
    mutationFn: (v: {
      user: AdminUserView;
      input: { disabled?: boolean; isWorkspaceAdmin?: boolean };
    }) => api.updateUser(v.user.id, v.input),
    onSuccess: (u) => {
      toast(t('users.saved', { name: u.displayName }));
      void refresh();
      if (u.id === me.id) void qc.invalidateQueries({ queryKey: ['me'] });
    },
  });
  const [keysOf, setKeysOf] = useState<string | null>(null);
  const endSessions = useMutation({
    mutationFn: (u: AdminUserView) => api.endUserSessions(u.id),
    onSuccess: (r, u) =>
      toast(t('users.sessionsEnded', { name: u.displayName, n: r.endedSessions })),
  });
  const reset = useMutation({
    mutationFn: (u: AdminUserView) => api.passwordLink(u.id),
    onSuccess: (link, u) => {
      onLink(u.displayName, link);
      void refresh();
    },
  });
  return (
    <>
      <ErrorBox error={update.error ?? reset.error ?? endSessions.error} />
      <table className="table">
        <thead>
          <tr>
            <th>{t('auth.name')}</th>
            <th>{t('auth.email')}</th>
            <th>{t('users.method')}</th>
            <th>{t('users.state')}</th>
            <th>{t('users.lastLogin')}</th>
            <th>{t('common.actions')}</th>
          </tr>
        </thead>
        <tbody>
          {sortUsers(users).map((u) => {
            const last = isLastAdmin(users, u);
            const self = u.id === me.id;
            return (
              <Fragment key={u.id}>
                <tr className={u.disabled ? 'archived' : undefined}>
                  <td>
                    {u.displayName}
                    {u.isWorkspaceAdmin && (
                      <span className="badge status-approved"> {t('users.admin')}</span>
                    )}
                  </td>
                  <td>{u.email ?? '–'}</td>
                  <td>{t(`users.method.${u.method}` as const)}</td>
                  <td>
                    {u.disabled
                      ? t('users.disabled')
                      : u.pending
                        ? t('users.pending')
                        : u.lockedUntil
                          ? t('users.locked', { date: formatDate(u.lockedUntil) })
                          : t('users.active')}
                  </td>
                  <td className="nowrap">{formatDate(u.lastLoginAt)}</td>
                  <td className="actions-cell">
                    {u.method !== 'oidc' && !u.disabled && (
                      <button
                        type="button"
                        className="small"
                        disabled={reset.isPending}
                        onClick={() => reset.mutate(u)}
                      >
                        {u.pending || u.method === 'dev' ? t('users.newInvite') : t('users.reset')}
                      </button>
                    )}{' '}
                    <button
                      type="button"
                      className="small"
                      disabled={update.isPending || (u.isWorkspaceAdmin && last)}
                      title={u.isWorkspaceAdmin && last ? t('users.lastAdmin') : undefined}
                      onClick={() =>
                        update.mutate({ user: u, input: { isWorkspaceAdmin: !u.isWorkspaceAdmin } })
                      }
                    >
                      {u.isWorkspaceAdmin ? t('users.revokeAdmin') : t('users.makeAdmin')}
                    </button>{' '}
                    {!self && (
                      <button
                        type="button"
                        className={u.disabled ? 'small' : 'small danger'}
                        disabled={update.isPending || (!u.disabled && last)}
                        onClick={() =>
                          (u.disabled ||
                            window.confirm(t('users.confirmDisable', { name: u.displayName }))) &&
                          update.mutate({ user: u, input: { disabled: !u.disabled } })
                        }
                      >
                        {u.disabled ? t('users.enable') : t('users.disable')}
                      </button>
                    )}{' '}
                    {!u.disabled && (
                      <button
                        type="button"
                        className="small"
                        disabled={endSessions.isPending}
                        onClick={() =>
                          window.confirm(t('users.confirmEndSessions', { name: u.displayName })) &&
                          endSessions.mutate(u)
                        }
                      >
                        {t('users.endSessions')}
                      </button>
                    )}{' '}
                    <button
                      type="button"
                      className="small ghost"
                      aria-expanded={keysOf === u.id}
                      onClick={() => setKeysOf((v) => (v === u.id ? null : u.id))}
                    >
                      {t('users.apiKeys')}
                    </button>
                  </td>
                </tr>
                {keysOf === u.id && (
                  <tr>
                    <td colSpan={6}>
                      <UserApiKeys userId={u.id} />
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </>
  );
}
