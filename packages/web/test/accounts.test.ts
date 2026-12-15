import { describe, expect, it } from 'vitest';
import type { AdminUserView } from '../src/api/types';
import {
  canEditEmail,
  canErase,
  eraseConfirmed,
  describeUserAgent,
  isLastAdmin,
  legalLinks,
  passwordIssue,
  readAccountLink,
  sortApiKeys,
  sortSessions,
  sortUsers,
  validApiKeyDays,
  validDisplayName,
} from '../src/lib/accounts';
import { localizePersons, personMarker } from '../src/lib/persons';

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
  mfa: false,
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

  it('sessions (REQ-1.37): current first, then by last activity', () => {
    const s = (id: string, current: boolean, lastSeenAt: string) => ({ id, current, lastSeenAt });
    const sorted = sortSessions([
      s('old', false, '2026-12-01T10:00:00Z'),
      s('cur', true, '2026-12-01T09:00:00Z'),
      s('new', false, '2026-12-02T10:00:00Z'),
    ]);
    expect(sorted.map((x) => x.id)).toEqual(['cur', 'new', 'old']);
  });

  it('describes user agents as browser and system', () => {
    expect(
      describeUserAgent('Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0'),
    ).toBe('Firefox · Linux');
    expect(
      describeUserAgent(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
      ),
    ).toBe('Safari · iOS');
    expect(
      describeUserAgent(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36 Edg/140.0',
      ),
    ).toBe('Edge · Windows');
    expect(
      describeUserAgent(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36',
      ),
    ).toBe('Chrome · macOS');
    expect(describeUserAgent('curl/8.5.0')).toBe('curl');
    expect(describeUserAgent('custom-tool')).toBe('custom-tool');
    expect(describeUserAgent('x'.repeat(80))).toHaveLength(60);
    expect(describeUserAgent(null)).toBeNull();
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

describe('erased person markers (REQ-1.38)', () => {
  it('recognises placeholder strings and marker objects only', () => {
    expect(personMarker('Erased person (#1a2b3c4d)')).toEqual({ kind: 'erased', id: '1a2b3c4d' });
    expect(personMarker({ unreadable: true, label: 'Unreadable (#00ff00aa)' })).toEqual({
      kind: 'unreadable',
      id: '00ff00aa',
    });
    expect(personMarker('Erased person')).toBeNull();
    expect(personMarker({ erased: true, label: 'x', extra: 1 })).toBeNull();
    expect(personMarker(null)).toBeNull();
  });

  it('translates markers anywhere in audit documents', () => {
    const doc = {
      displayName: { erased: true, label: 'Erased person (#1a2b3c4d)' },
      approvedBy: ['Ada', 'Erased person (#1a2b3c4d)'],
      method: 'local',
    };
    expect(localizePersons(doc, (m) => `X-${m.id}`)).toEqual({
      displayName: 'X-1a2b3c4d',
      approvedBy: ['Ada', 'X-1a2b3c4d'],
      method: 'local',
    });
  });
});
