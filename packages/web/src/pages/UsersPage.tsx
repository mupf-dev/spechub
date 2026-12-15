import { Fragment, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import type { AccountLinkView, AdminUserView, Me, MfaRequired } from '../api/types';
import { UserApiKeys } from '../components/ApiKeys';
import { ErrorBox, Loading } from '../components/common';
import { personName } from '../components/audit';
import { Dialog } from '../components/Dialog';
import { useReauth } from '../components/SecondFactor';
import { SecretOnceDialog } from '../components/SecretOnce';
import { useToast } from '../components/toast';
import { formatDate, t } from '../i18n';
import { canEditEmail, canErase, eraseConfirmed, isLastAdmin, sortUsers } from '../lib/accounts';

type ShownLink = { title: string; link: AccountLinkView };

/**
 * "Benutzer" (ADR-25, workspace admins): all users with sign-in method and state; invite with a
 * one-time link, disable/enable, password reset link, workspace admin rights; the second-factor
 * requirement and resetting a user's second factor (REQ-1.33); correct the e-mail of local
 * accounts and erase the personal data of disabled users (REQ-1.38).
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
      <MfaRequirement />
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

const MFA_MODES: MfaRequired[] = ['off', 'admins', 'all'];

/** Workspace setting: who must use a second factor (REQ-1.33, audited). */
function MfaRequirement() {
  const qc = useQueryClient();
  const toast = useToast();
  const settings = useQuery({ queryKey: ['workspaceSettings'], queryFn: api.workspaceSettings });
  const save = useMutation({
    mutationFn: (mode: MfaRequired) =>
      api.updateWorkspaceSettings({ mfaRequired: mode }, settings.data!.version),
    onSuccess: (s) => {
      qc.setQueryData(['workspaceSettings'], s);
      toast(t('mfa.setting.saved'));
    },
  });
  return (
    <section aria-labelledby="mfa-setting-title">
      <h2 id="mfa-setting-title">{t('mfa.setting.title')}</h2>
      <p className="muted">{t('mfa.setting.lead')}</p>
      <ErrorBox error={settings.error ?? save.error} />
      {settings.data && (
        <label className="inline">
          {t('mfa.setting.label')}{' '}
          <select
            value={settings.data.mfaRequired}
            disabled={save.isPending}
            onChange={(e) => save.mutate(e.target.value as MfaRequired)}
          >
            {MFA_MODES.map((m) => (
              <option key={m} value={m}>
                {t(`mfa.setting.${m}` as const)}
              </option>
            ))}
          </select>
        </label>
      )}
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
  const [eraseOf, setEraseOf] = useState<AdminUserView | null>(null);
  const [emailOf, setEmailOf] = useState<AdminUserView | null>(null);
  const { guard, dialog } = useReauth();
  const resetMfa = useMutation({
    mutationFn: (u: AdminUserView) => guard(() => api.resetUserMfa(u.id)),
    onSuccess: (_r, u) => {
      toast(t('mfa.admin.resetDone', { name: u.displayName }));
      void refresh();
    },
  });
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
      {dialog}
      <ErrorBox error={update.error ?? reset.error ?? resetMfa.error ?? endSessions.error} />
      {eraseOf && (
        <EraseDialog
          user={eraseOf}
          onClose={() => setEraseOf(null)}
          onDone={(u) => {
            setEraseOf(null);
            toast(t('users.erased.done', { name: u.displayName }));
            void refresh();
          }}
        />
      )}
      {emailOf && (
        <EmailDialog
          user={emailOf}
          onClose={() => setEmailOf(null)}
          onDone={(u) => {
            setEmailOf(null);
            toast(t('users.saved', { name: u.displayName }));
            void refresh();
          }}
        />
      )}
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
                    {personName(u.displayName)}
                    {u.isWorkspaceAdmin && (
                      <span className="badge status-approved"> {t('users.admin')}</span>
                    )}
                    {u.mfa && (
                      <span className="badge" title={t('mfa.admin.hasFactor')}>
                        {' '}
                        {t('mfa.admin.badge')}
                      </span>
                    )}
                  </td>
                  <td>{u.email ?? '–'}</td>
                  <td>{t(`users.method.${u.method}` as const)}</td>
                  <td>
                    {u.erased
                      ? t('users.erased')
                      : u.disabled
                        ? t('users.disabled')
                        : u.pending
                          ? t('users.pending')
                          : u.lockedUntil
                            ? t('users.locked', { date: formatDate(u.lockedUntil) })
                            : t('users.active')}
                  </td>
                  <td className="nowrap">{formatDate(u.lastLoginAt)}</td>
                  <td className="actions-cell">
                    {canEditEmail(u) && (
                      <button type="button" className="small" onClick={() => setEmailOf(u)}>
                        {t('users.editEmail')}
                      </button>
                    )}{' '}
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
                    {!u.erased && (
                      <button
                        type="button"
                        className="small"
                        disabled={update.isPending || (u.isWorkspaceAdmin && last)}
                        title={u.isWorkspaceAdmin && last ? t('users.lastAdmin') : undefined}
                        onClick={() =>
                          update.mutate({
                            user: u,
                            input: { isWorkspaceAdmin: !u.isWorkspaceAdmin },
                          })
                        }
                      >
                        {u.isWorkspaceAdmin ? t('users.revokeAdmin') : t('users.makeAdmin')}
                      </button>
                    )}{' '}
                    {u.mfa && !self && !u.erased && (
                      <button
                        type="button"
                        className="small"
                        disabled={resetMfa.isPending}
                        onClick={() =>
                          window.confirm(t('mfa.admin.confirmReset', { name: u.displayName })) &&
                          resetMfa.mutate(u)
                        }
                      >
                        {t('mfa.admin.reset')}
                      </button>
                    )}{' '}
                    {!self && !u.erased && (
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
                    {canErase(u, me.id) && (
                      <button type="button" className="small danger" onClick={() => setEraseOf(u)}>
                        {t('users.erase')}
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

/**
 * Erasure with strong confirmation (REQ-1.38): the admin types the exact display name; the
 * button stays disabled until it matches. Irreversible.
 */
function EraseDialog({
  user,
  onClose,
  onDone,
}: {
  user: AdminUserView;
  onClose: () => void;
  onDone: (u: AdminUserView) => void;
}) {
  const [typed, setTyped] = useState('');
  // Erasure needs a recent re-authentication (REQ-1.33); the guard asks for it and retries.
  const { guard, dialog } = useReauth();
  const erase = useMutation({
    mutationFn: () => guard(() => api.eraseUser(user.id, typed.trim())),
    onSuccess: onDone,
  });
  const ok = eraseConfirmed(user, typed);
  return (
    <Dialog title={t('users.eraseTitle', { name: user.displayName })} onClose={onClose}>
      <p className="alert">{t('users.eraseWarning')}</p>
      <p className="muted">{t('users.eraseEffects')}</p>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          if (ok) erase.mutate();
        }}
      >
        <label>
          {t('users.eraseConfirmLabel', { name: user.displayName })}
          <input
            autoComplete="off"
            spellCheck={false}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            autoFocus
          />
        </label>
        <ErrorBox error={erase.error} />
        <div className="actions">
          <button type="button" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button type="submit" className="danger" disabled={!ok || erase.isPending}>
            {t('users.eraseSubmit')}
          </button>
        </div>
      </form>
      {dialog}
    </Dialog>
  );
}

/** Correction of the e-mail of a local account (REQ-1.38) after a recent re-authentication. */
function EmailDialog({
  user,
  onClose,
  onDone,
}: {
  user: AdminUserView;
  onClose: () => void;
  onDone: (u: AdminUserView) => void;
}) {
  const [email, setEmail] = useState(user.email ?? '');
  const { guard, dialog } = useReauth();
  const save = useMutation({
    mutationFn: () => guard(() => api.updateUser(user.id, { email: email.trim() })),
    onSuccess: onDone,
  });
  return (
    <Dialog title={t('users.editEmailTitle', { name: user.displayName })} onClose={onClose}>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <label>
          {t('auth.email')}
          <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <ErrorBox error={save.error} />
        <div className="actions">
          <button type="button" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button
            type="submit"
            className="primary"
            disabled={save.isPending || email.trim() === '' || email.trim() === user.email}
          >
            {t('common.save')}
          </button>
        </div>
      </form>
      {dialog}
    </Dialog>
  );
}
