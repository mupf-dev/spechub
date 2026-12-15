import { describe, expect, it } from 'vitest';
import type { AdminUserView } from '../src/api/types';
import {
  canEditEmail,
  canErase,
  eraseConfirmed,
  isLastAdmin,
  legalLinks,
  passwordIssue,
  readAccountLink,
  sortApiKeys,
  sortUsers,
  validApiKeyDays,
  validDisplayName,
} from '../src/lib/accounts';

const user = (o: Partial<AdminUserView>): AdminUserView => ({
  id: o.id ?? 'u',
  displayName: o.displayName ?? 'U',
  email: null,
  method: 'local',
  isWorkspaceAdmin: false,
  disabled: false,
  pending: false,
  lockedUntil: null,
  lastLoginAt: null,
  createdAt: '2026-12-01T00:00:00Z',
  ...o,
});

describe('local accounts (ADR-25)', () => {
  it('recognises the one-time link pages', () => {
    expect(readAccountLink({ pathname: '/setup', search: '?token=abc' })).toEqual({
      page: 'setup',
      token: 'abc',
    });
    expect(readAccountLink({ pathname: '/password/', search: '?token=x%2By' })).toEqual({
      page: 'password',
      token: 'x+y',
    });
    expect(readAccountLink({ pathname: '/password', search: '' })).toEqual({
      page: 'password',
      token: '',
    });
    expect(readAccountLink({ pathname: '/projects', search: '?token=abc' })).toBeNull();
  });

  it('checks length and confirmation before submit', () => {
    expect(passwordIssue('short', 'short')).toBe('short');
    expect(passwordIssue('long-enough-pw', 'long-enough-pX')).toBe('mismatch');
    expect(passwordIssue('long-enough-pw', 'long-enough-pw')).toBeNull();
  });

  it('sorts admins first and disabled users last; knows the last admin', () => {
    const a = user({ id: 'a', displayName: 'Zoe', isWorkspaceAdmin: true });
    const b = user({ id: 'b', displayName: 'Anna' });
    const c = user({ id: 'c', displayName: 'Bert', disabled: true, isWorkspaceAdmin: true });
    expect(sortUsers([b, c, a]).map((u) => u.id)).toEqual(['a', 'b', 'c']);
    expect(isLastAdmin([a, b, c], a)).toBe(true);
    expect(isLastAdmin([a, b, c], b)).toBe(false);
    const d = user({ id: 'd', isWorkspaceAdmin: true });
    expect(isLastAdmin([a, b, c, d], a)).toBe(false);
  });

  it('API keys: expiry 1–365 days, active keys first and newest first', () => {
    expect([0, 1, 365, 366, 1.5].map(validApiKeyDays)).toEqual([false, true, true, false, false]);
    const k = (id: string, status: string, createdAt: string) => ({ id, status, createdAt });
    const sorted = sortApiKeys([
      k('old', 'active', '2026-01-01'),
      k('rev', 'revoked', '2026-06-01'),
      k('new', 'active', '2026-05-01'),
    ]);
    expect(sorted.map((x) => x.id)).toEqual(['new', 'old', 'rev']);
  });
});

describe('personal data (REQ-1.38)', () => {
  it('display names: 1–200 characters after trimming', () => {
    expect(
      ['', '   ', 'A', ' Ada ', 'x'.repeat(200), 'x'.repeat(201)].map(validDisplayName),
    ).toEqual([false, false, true, true, true, false]);
  });

  it('erasure is offered for disabled, not yet erased users other than oneself', () => {
    const u = user({ id: 'u', displayName: 'Dora Doe', disabled: true });
    expect(canErase(u, 'me')).toBe(true);
    expect(canErase(u, 'u')).toBe(false);
    expect(canErase({ ...u, disabled: false }, 'me')).toBe(false);
    expect(canErase({ ...u, erased: true }, 'me')).toBe(false);
  });

  it('strong confirmation needs the exact display name', () => {
    const u = user({ displayName: 'Dora Doe' });
    expect(eraseConfirmed(u, 'Dora Doe')).toBe(true);
    expect(eraseConfirmed(u, '  Dora Doe ')).toBe(true);
    expect(eraseConfirmed(u, 'dora doe')).toBe(false);
    expect(eraseConfirmed(u, 'Dora')).toBe(false);
    expect(eraseConfirmed(user({ displayName: ' ' }), ' ')).toBe(false);
  });

  it('only local accounts get the e-mail correction', () => {
    expect(canEditEmail(user({ method: 'local' }))).toBe(true);
    expect(canEditEmail(user({ method: 'oidc' }))).toBe(false);
    expect(canEditEmail(user({ method: 'dev' }))).toBe(false);
    expect(canEditEmail(user({ method: 'local', erased: true }))).toBe(false);
  });

  it('privacy and imprint links: only configured http(s) URLs, privacy first', () => {
    expect(legalLinks(undefined)).toEqual([]);
    expect(legalLinks({})).toEqual([]);
    expect(
      legalLinks({ imprintUrl: 'https://x.test/imprint', privacyUrl: 'https://x.test/privacy' }),
    ).toEqual([
      { kind: 'privacy', url: 'https://x.test/privacy' },
      { kind: 'imprint', url: 'https://x.test/imprint' },
    ]);
    expect(legalLinks({ privacyUrl: 'javascript:alert(1)' })).toEqual([]);
  });
});
