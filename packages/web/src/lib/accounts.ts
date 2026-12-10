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

export const API_KEY_MAX_DAYS = 365;

/** Active keys first, newest first. */
export function sortApiKeys<T extends { status: string; createdAt: string }>(keys: T[]): T[] {
  return [...keys].sort(
    (a, b) =>
      Number(b.status === 'active') - Number(a.status === 'active') ||
      b.createdAt.localeCompare(a.createdAt),
  );
}

export const validApiKeyDays = (days: number) =>
  Number.isInteger(days) && days >= 1 && days <= API_KEY_MAX_DAYS;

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
