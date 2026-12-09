import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../src/config.ts';

const base = { DATABASE_URL: 'postgres://x@localhost/x' };
const prod = {
  ...base,
  NODE_ENV: 'production',
  OIDC_ISSUER: 'https://idp.example.test',
  OIDC_CLIENT_ID: 'spechub',
};

describe('SESSION_SECRET', () => {
  it('production requires a secret of at least 32 characters', () => {
    expect(() => loadConfig(prod)).toThrow(ConfigError);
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

describe('AUTH_METHODS (ADR-25)', () => {
  const secret = { SESSION_SECRET: 'x'.repeat(32) };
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
