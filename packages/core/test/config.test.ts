import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../src/config.ts';

const base = { DATABASE_URL: 'postgres://x@localhost/x' };
const prod = {
  ...base,
  NODE_ENV: 'production',
  OIDC_ISSUER: 'https://idp.example.test',
  OIDC_CLIENT_ID: 'spechub',
  PERSONAL_DATA_KEY: 'p'.repeat(32),
};

describe('SESSION_SECRET', () => {
  it('production requires a secret of at least 32 characters', () => {
    expect(() => loadConfig(prod)).toThrow(ConfigError);
    expect(() => loadConfig(prod)).toThrow(/SESSION_SECRET/);
    expect(() => loadConfig({ ...prod, SESSION_SECRET: 'short' })).toThrow(/SESSION_SECRET/);
    const c = loadConfig({ ...prod, SESSION_SECRET: 'x'.repeat(32) });
    expect(c).toMatchObject({ SESSION_SECRET: 'x'.repeat(32), sessionSecretGenerated: false });
  });

  it('development generates one random secret per process and flags it', () => {
    const a = loadConfig(base);
    const b = loadConfig({ ...base, NODE_ENV: 'test' });
    expect(a.sessionSecretGenerated).toBe(true);
    expect(a.SESSION_SECRET.length).toBeGreaterThanOrEqual(32);
    expect(b.SESSION_SECRET).toBe(a.SESSION_SECRET);
  });
});

describe('phase 6 settings', () => {
  it('WEBHOOK_SECRET_KEY needs 32 characters; limits and MCP hosts have defaults', () => {
    expect(() => loadConfig({ ...base, WEBHOOK_SECRET_KEY: 'short' })).toThrow(
      /WEBHOOK_SECRET_KEY/,
    );
    const c = loadConfig({ ...base, WEBHOOK_SECRET_KEY: '' });
    expect(c).toMatchObject({
      WEBHOOK_SECRET_KEY: undefined,
      WEBHOOK_ALLOW_PRIVATE: false,
      OUTBOX_INTERVAL_MS: 2000,
      RATE_LIMIT_AUTH_MAX: 30,
      RATE_LIMIT_WRITE_MAX: 300,
      RATE_LIMIT_WINDOW_SECONDS: 60,
      MCP_ALLOWED_HOSTS: [],
    });
    expect(
      loadConfig({ ...base, MCP_ALLOWED_HOSTS: ' MCP.example.com , ,b.test' }).MCP_ALLOWED_HOSTS,
    ).toEqual(['mcp.example.com', 'b.test']);
  });
});

describe('personal data and privacy settings (REQ-1.38, ADR-26)', () => {
  const secret = { SESSION_SECRET: 'x'.repeat(32) };
  it('production requires PERSONAL_DATA_KEY; development derives one and flags it', () => {
    const { PERSONAL_DATA_KEY: _k, ...noKey } = prod;
    expect(() => loadConfig({ ...noKey, ...secret })).toThrow(/PERSONAL_DATA_KEY/);
    expect(() => loadConfig({ ...prod, ...secret, PERSONAL_DATA_KEY: 'short' })).toThrow(
      /PERSONAL_DATA_KEY/,
    );
    expect(loadConfig({ ...prod, ...secret })).toMatchObject({
      PERSONAL_DATA_KEY: 'p'.repeat(32),
      personalDataKeyDerived: false,
    });
    const dev = loadConfig({ ...base, ...secret });
    expect(dev.personalDataKeyDerived).toBe(true);
    expect(dev.PERSONAL_DATA_KEY).toBe(loadConfig({ ...base, ...secret }).PERSONAL_DATA_KEY);
    expect(dev.PERSONAL_DATA_KEY).not.toBe(loadConfig(base).PERSONAL_DATA_KEY);
    expect(
      loadConfig({ ...base, PERSONAL_DATA_KEY_PREVIOUS: ' a , ,b ' }).PERSONAL_DATA_KEY_PREVIOUS,
    ).toEqual(['a', 'b']);
  });

  it('privacy and imprint links are optional URLs; retention has defaults', () => {
    const c = loadConfig(base);
    expect([c.PRIVACY_URL, c.IMPRINT_URL]).toEqual([undefined, undefined]);
    expect([
      c.RETENTION_SESSIONS_DAYS,
      c.RETENTION_OUTBOX_DAYS,
      c.RETENTION_LINKS_DAYS,
      c.RETENTION_INTERVAL_MS,
    ]).toEqual([7, 30, 30, 86_400_000]);
    const links = loadConfig({
      ...base,
      PRIVACY_URL: 'https://example.test/privacy',
      IMPRINT_URL: '',
    });
    expect([links.PRIVACY_URL, links.IMPRINT_URL]).toEqual([
      'https://example.test/privacy',
      undefined,
    ]);
    expect(() => loadConfig({ ...base, PRIVACY_URL: 'not a url' })).toThrow(/PRIVACY_URL/);
    expect(() => loadConfig({ ...base, RETENTION_OUTBOX_DAYS: '0' })).toThrow(
      /RETENTION_OUTBOX_DAYS/,
    );
  });
});

describe('AUTH_METHODS (ADR-25)', () => {
  const secret = { SESSION_SECRET: 'x'.repeat(32), PERSONAL_DATA_KEY: 'p'.repeat(32) };
  it('defaults to local without OIDC and to oidc with OIDC', () => {
    expect(loadConfig(base)).toMatchObject({
      AUTH_METHODS: ['local'],
      localEnabled: true,
      oidcEnabled: false,
    });
    expect(loadConfig({ ...prod, ...secret })).toMatchObject({
      AUTH_METHODS: ['oidc'],
      localEnabled: false,
      oidcEnabled: true,
    });
  });

  it('parses a comma list, rejects unknown methods and oidc without configuration', () => {
    expect(loadConfig({ ...prod, ...secret, AUTH_METHODS: ' local , OIDC ' }).AUTH_METHODS).toEqual(
      ['oidc', 'local'],
    );
    expect(() => loadConfig({ ...base, AUTH_METHODS: 'local,ldap' })).toThrow(/ldap/);
    expect(() => loadConfig({ ...base, AUTH_METHODS: 'oidc' })).toThrow(/OIDC_ISSUER/);
  });

  it('production runs with local accounts only, but never with the dev login', () => {
    const local = { ...base, NODE_ENV: 'production', ...secret };
    expect(loadConfig(local)).toMatchObject({ AUTH_METHODS: ['local'], oidcEnabled: false });
    expect(loadConfig({ ...local, AUTH_METHODS: 'local' }).localEnabled).toBe(true);
    expect(() => loadConfig({ ...local, DEV_LOGIN: 'true' })).toThrow(/DEV_LOGIN/);
  });
});
