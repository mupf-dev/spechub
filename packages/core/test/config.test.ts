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
