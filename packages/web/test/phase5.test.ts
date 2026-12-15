import { describe, expect, it } from 'vitest';
import { AGENT_SCOPES, type AgentTokenView, type AgentView } from '../src/api/types';
import { de } from '../src/i18n/de';
import { en } from '../src/i18n/en';
import {
  agentScopeHint,
  agentScopeLabel,
  agentsInProject,
  assignableAgents,
  bundleMarkdown,
  checkTokenExpiry,
  connectInfo,
  initialPreview,
  normalizeAgent,
  plaintextToken,
  previewReducer,
  scopeIn,
  sortTokens,
  TOKEN_DEFAULT_DAYS,
  TOKEN_MAX_DAYS,
  tokenState,
} from '../src/lib/agents';

const now = new Date('2026-12-09T12:00:00Z');
const day = 86_400_000;
const iso = (offsetDays: number) => new Date(now.getTime() + offsetDays * day).toISOString();

describe('token expiry validation', () => {
  it('defaults to 90 days, allows at most 365', () => {
    expect(TOKEN_DEFAULT_DAYS).toBe(90);
    expect(TOKEN_MAX_DAYS).toBe(365);
    const ok = checkTokenExpiry(String(TOKEN_DEFAULT_DAYS), now);
    expect(ok).toEqual({ ok: true, days: 90, expiresAt: iso(90) });
    expect(checkTokenExpiry(365, now)).toEqual({ ok: true, days: 365, expiresAt: iso(365) });
    expect(checkTokenExpiry(' 1 ', now)).toMatchObject({ ok: true, days: 1 });
  });

  it('rejects empty, fractional, negative, zero and too long values', () => {
    expect(checkTokenExpiry('', now)).toEqual({ ok: false, error: 'invalid' });
    expect(checkTokenExpiry('1.5', now)).toEqual({ ok: false, error: 'invalid' });
    expect(checkTokenExpiry('-3', now)).toEqual({ ok: false, error: 'invalid' });
    expect(checkTokenExpiry('abc', now)).toEqual({ ok: false, error: 'invalid' });
    expect(checkTokenExpiry('0', now)).toEqual({ ok: false, error: 'tooShort' });
    expect(checkTokenExpiry('366', now)).toEqual({ ok: false, error: 'tooLong' });
  });

  it('derives the token state; revoked wins over expired', () => {
    expect(tokenState({ expiresAt: iso(30), revokedAt: null }, now)).toBe('active');
    expect(tokenState({ expiresAt: iso(10), revokedAt: null }, now)).toBe('expiring');
    expect(tokenState({ expiresAt: iso(-1), revokedAt: null }, now)).toBe('expired');
    expect(tokenState({ expiresAt: iso(-1), revokedAt: iso(-2) }, now)).toBe('revoked');
    expect(tokenState({ expiresAt: iso(30), revokedAt: iso(-2) }, now)).toBe('revoked');
  });

  it('sorts live tokens first, newest first', () => {
    const tok = (id: string, created: number, expires: number, revoked = false) =>
      ({
        id,
        prefix: id,
        name: id,
        createdAt: iso(created),
        expiresAt: iso(expires),
        lastUsedAt: null,
        revokedAt: revoked ? iso(-1) : null,
      }) satisfies AgentTokenView;
    const list = [
      tok('old', -40, 50),
      tok('rev', -1, 80, true),
      tok('new', -2, 88),
      tok('exp', 0, -1),
    ];
    expect(sortTokens(list, now).map((x) => x.id)).toEqual(['new', 'old', 'exp', 'rev']);
  });

  it('reads the plaintext token from the create response', () => {
    expect(plaintextToken({ id: '1', token: 'sh_ABCDEFGH_xyz' })).toBe('sh_ABCDEFGH_xyz');
    expect(plaintextToken({ plaintext: 'sh_A_b', token: { id: '1' } })).toBe('sh_A_b');
    expect(plaintextToken({ token: { plaintext: 'sh_C_d' } })).toBe('sh_C_d');
    expect(plaintextToken('sh_E_f')).toBe('sh_E_f');
    expect(plaintextToken({ id: '1', prefix: 'ABCDEFGH' })).toBeNull();
    expect(plaintextToken(undefined)).toBeNull();
  });
});

describe('agent scopes', () => {
  const agent = (id: string, name: string, scopes: AgentView['scopes'], disabled = false) =>
    ({ id, name, description: '', disabledAt: disabled ? iso(-1) : null, scopes }) as AgentView;
  const agents = [
    agent('a', 'zeta', [{ project: 'SH', scope: 'propose' }]),
    agent('b', 'alpha', [
      { project: 'SH', scope: 'read' },
      { project: 'X', scope: 'propose' },
    ]),
    agent('c', 'mid', []),
    agent('d', 'off', [{ project: 'SH', scope: 'read' }], true),
    agent('e', 'beta', [], true),
  ];

  it('labels every scope in both catalogues and never mentions approval rights as granted', () => {
    for (const s of AGENT_SCOPES) {
      expect(de).toHaveProperty([`agentScope.${s}`]);
      expect(en).toHaveProperty([`agentScope.${s}.hint`]);
      expect(agentScopeLabel(s)).toBe(de[`agentScope.${s}`]);
      expect(agentScopeHint(s)).not.toBe('');
    }
    expect(agentScopeLabel('read')).toBe('Lesen');
    expect(agentScopeLabel('propose')).toBe('Vorschlagen');
    expect(agentScopeLabel('admin')).toBe('admin');
    expect(agentScopeHint('admin')).toBe('');
  });

  it('finds scopes per project and lists assigned/assignable agents', () => {
    expect(scopeIn(agents[1]!, 'X')).toBe('propose');
    expect(scopeIn(agents[2]!, 'SH')).toBeNull();
    expect(agentsInProject(agents, 'SH').map((a) => [a.name, a.scope])).toEqual([
      ['alpha', 'read'],
      ['off', 'read'],
      ['zeta', 'propose'],
    ]);
    expect(agentsInProject(agents, 'SH', true).map((a) => a.id)).toEqual(['b', 'a']);
    expect(assignableAgents(agents, 'SH').map((a) => a.id)).toEqual(['c']);
    expect(assignableAgents(agents, 'X').map((a) => a.id)).toEqual(['c', 'a']);
  });

  it('normalizes agents with scopes under `scopes` or `projects`', () => {
    expect(
      normalizeAgent({
        id: 'a1',
        name: 'claude',
        description: 'coder',
        createdAt: '2026-12-01T00:00:00Z',
        disabledAt: null,
        projects: [
          { projectKey: 'SH', scope: 'propose' },
          { project: 'X', scope: 'bogus' },
        ],
      }),
    ).toEqual({
      id: 'a1',
      name: 'claude',
      description: 'coder',
      createdBy: null,
      createdAt: '2026-12-01T00:00:00Z',
      disabledAt: null,
      scopes: [{ project: 'SH', scope: 'propose' }],
      catalogScopes: [],
    });
    const n = normalizeAgent({
      id: 'b',
      name: 'n',
      disabled: true,
      scopes: [{ key: 'Y', scope: 'read' }],
    });
    expect(n.disabledAt).not.toBeNull();
    expect(n.scopes).toEqual([{ project: 'Y', scope: 'read' }]);
    expect(n.description).toBe('');
  });
});

describe('context bundle preview', () => {
  it('starts closed and rendered; toggles between rendered and raw; keeps mode when closed', () => {
    let s = initialPreview;
    expect(s).toEqual({ open: false, mode: 'rendered' });
    s = previewReducer(s, { type: 'open' });
    expect(s).toEqual({ open: true, mode: 'rendered' });
    s = previewReducer(s, { type: 'toggle' });
    expect(s.mode).toBe('raw');
    s = previewReducer(s, { type: 'toggle' });
    expect(s.mode).toBe('rendered');
    s = previewReducer(s, { type: 'mode', mode: 'raw' });
    expect(previewReducer(s, { type: 'mode', mode: 'raw' })).toBe(s);
    s = previewReducer(s, { type: 'close' });
    expect(s).toEqual({ open: false, mode: 'raw' });
    expect(previewReducer(s, { type: 'open' })).toEqual({ open: true, mode: 'raw' });
  });

  it('reads markdown from text or JSON responses', () => {
    expect(bundleMarkdown('# Context bundle – TASK-1')).toBe('# Context bundle – TASK-1');
    expect(bundleMarkdown({ markdown: '# X', meta: { stale: true } })).toBe('# X');
    expect(bundleMarkdown({})).toBe('');
    expect(bundleMarkdown(null)).toBe('');
  });
});

describe('connect help', () => {
  it('uses the announced MCP URL', () => {
    const c = connectInfo('https://mcp.example.org/mcp', 'https://spechub.example.org/');
    expect(c.mcpUrl).toBe('https://mcp.example.org/mcp');
    expect(c.relative).toBe(false);
    expect(c.restBase).toBe('https://spechub.example.org/api/v1');
    expect(c.command).toBe(
      'claude mcp add --transport http spechub https://mcp.example.org/mcp --header "Authorization: Bearer <TOKEN>"',
    );
  });

  it('falls back to the relative /mcp path', () => {
    for (const v of [undefined, null, '  ']) {
      const c = connectInfo(v, 'http://localhost:3000');
      expect(c.mcpUrl).toBe('/mcp');
      expect(c.relative).toBe(true);
      expect(c.command).toContain(' http://localhost:3000/mcp ');
    }
  });
});
