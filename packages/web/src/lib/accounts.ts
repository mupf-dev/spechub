import type { AdminUserView } from '../api/types';

/** Local accounts in the UI (ADR-25). */
export const PASSWORD_MIN_LENGTH = 12;

export type AccountLinkPage = { page: 'setup' | 'password'; token: string };

/** The one-time link pages `/setup?token=…` and `/password?token=…` (shown without sign-in). */
export function readAccountLink(loc: { pathname: string; search: string }): AccountLinkPage | null {
  const path = loc.pathname.replace(/\/+$/, '');
  if (path !== '/setup' && path !== '/password') return null;
  const token = new URLSearchParams(loc.search).get('token')?.trim() ?? '';
  return { page: path === '/setup' ? 'setup' : 'password', token };
}

export type PasswordIssue = 'short' | 'mismatch' | null;

/** Client-side check before submit; the server enforces the full policy (deny list etc.). */
export function passwordIssue(password: string, confirm: string): PasswordIssue {
  if (password.length < PASSWORD_MIN_LENGTH) return 'short';
  if (password !== confirm) return 'mismatch';
  return null;
}

/** Admins first, then by name; disabled users last. */
export function sortUsers(users: AdminUserView[]): AdminUserView[] {
  return [...users].sort(
    (a, b) =>
      Number(a.disabled) - Number(b.disabled) ||
      Number(b.isWorkspaceAdmin) - Number(a.isWorkspaceAdmin) ||
      a.displayName.localeCompare(b.displayName),
  );
}

/** Enabled workspace admins; the last one cannot be demoted or disabled. */
export function isLastAdmin(users: AdminUserView[], user: AdminUserView): boolean {
  const admins = users.filter((u) => u.isWorkspaceAdmin && !u.disabled);
  return user.isWorkspaceAdmin && !user.disabled && admins.length <= 1;
}
