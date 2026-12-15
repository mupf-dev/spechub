import { randomBytes } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, afterEach, describe, expect, inject, it } from 'vitest';
import { ConfigError, loadConfig } from '../src/config.ts';
import { createDb, migrateDatabase, prepareRuntimeRole, type Db } from '../src/db/index.ts';
import { getDocument, outboundHostAllowed, webhookUrlProblem } from '../src/integrations/http.ts';
import { configureIntegrations } from '../src/integrations/secrets.ts';
import { RateLimiter, rateLimitKey } from '../src/rate-limit.ts';
import { db } from './helpers.ts';

/** REQ-1.35 (TRUST_PROXY, database roles) and REQ-1.36 (rate limiter, outbound allowlist). */

const base = { NODE_ENV: 'test', DATABASE_URL: 'postgres://x@localhost/x' } as const;

describe('TRUST_PROXY configuration (REQ-1.35)', () => {
  it('is off by default and accepts hop counts and IP/CIDR lists', () => {
    expect(loadConfig({ ...base }).TRUST_PROXY).toBe(false);
    expect(loadConfig({ ...base, TRUST_PROXY: '' }).TRUST_PROXY).toBe(false);
    expect(loadConfig({ ...base, TRUST_PROXY: 'false' }).TRUST_PROXY).toBe(false);
    expect(loadConfig({ ...base, TRUST_PROXY: '1' }).TRUST_PROXY).toBe(1);
    expect(loadConfig({ ...base, TRUST_PROXY: '10.0.0.0/8, 127.0.0.1,::1' }).TRUST_PROXY).toEqual([
      '10.0.0.0/8',
      '127.0.0.1',
      '::1',
    ]);
    expect(loadConfig({ ...base, TRUST_PROXY: 'loopback' }).TRUST_PROXY).toEqual(['loopback']);
    expect(() => loadConfig({ ...base, TRUST_PROXY: 'proxy.example.com' })).toThrow(ConfigError);
  });

  it('parses OUTBOUND_ALLOWED_HOSTS and MIGRATION_DATABASE_URL', () => {
    const c = loadConfig({
      ...base,
      OUTBOUND_ALLOWED_HOSTS: ' Hooks.Example.com, *.oscal.example ',
      MIGRATION_DATABASE_URL: 'postgres://owner@localhost/x',
    });
    expect(c.OUTBOUND_ALLOWED_HOSTS).toEqual(['hooks.example.com', '*.oscal.example']);
    expect(c.MIGRATION_DATABASE_URL).toBe('postgres://owner@localhost/x');
    expect(loadConfig({ ...base, MIGRATION_DATABASE_URL: '' }).MIGRATION_DATABASE_URL).toBe(
      undefined,
    );
  });
});

describe('RateLimiter (REQ-1.36)', () => {
  it('counts per key in a fixed window and reports Retry-After', () => {
    let now = 1_000_000;
    const rl = new RateLimiter(2, 60_000, () => now);
    expect(rl.hit('a').ok).toBe(true);
    expect(rl.hit('a').ok).toBe(true);
    const third = rl.hit('a');
    expect(third).toEqual({ ok: false, retryAfterSeconds: 60 });
    expect(rl.hit('b').ok).toBe(true);
    now += 30_000;
    expect(rl.hit('a')).toEqual({ ok: false, retryAfterSeconds: 30 });
    now += 30_000;
    expect(rl.hit('a').ok).toBe(true);
  });

  it('max 0 disables the limit', () => {
    const rl = new RateLimiter(0, 1000);
    for (let i = 0; i < 100; i++) expect(rl.hit('x').ok).toBe(true);
  });

  it('keys per agent token, API key, session, or client IP', () => {
    const agent = { kind: 'agent', agentId: 'a', tokenId: 't1', displayName: 'A' } as const;
    const human = {
      kind: 'human',
      userId: 'u',
      displayName: 'U',
      isWorkspaceAdmin: false,
    } as const;
    expect(rateLimitKey(agent, { ip: '1.1.1.1' })).toBe('token:t1');
    expect(rateLimitKey({ ...human, apiKeyId: 'k' }, { ip: '1.1.1.1' })).toBe('apikey:k');
    const s1 = rateLimitKey(human, { sessionToken: 'secret-1', ip: '1.1.1.1' });
    const s2 = rateLimitKey(human, { sessionToken: 'secret-2', ip: '1.1.1.1' });
    expect(s1).toMatch(/^session:[0-9a-f]{24}$/);
    expect(s1).not.toContain('secret');
    expect(s1).not.toBe(s2);
    expect(rateLimitKey(null, { ip: '1.1.1.1' })).toBe('ip:1.1.1.1');
  });
});

describe('OUTBOUND_ALLOWED_HOSTS (REQ-1.36)', () => {
  afterEach(() => configureIntegrations({}));

  it('matches exact hosts and *.domain entries; empty allows all', () => {
    expect(outboundHostAllowed('anything.example', [])).toBe(true);
    const list = ['hooks.example.com', '*.oscal.example'];
    expect(outboundHostAllowed('hooks.example.com', list)).toBe(true);
    expect(outboundHostAllowed('HOOKS.example.com.', list)).toBe(true);
    expect(outboundHostAllowed('evil.example.com', list)).toBe(false);
    expect(outboundHostAllowed('a.oscal.example', list)).toBe(true);
    expect(outboundHostAllowed('a.b.oscal.example', list)).toBe(true);
    expect(outboundHostAllowed('oscal.example', list)).toBe(false);
    expect(outboundHostAllowed('evil-oscal.example', list)).toBe(false);
    expect(outboundHostAllowed('[::1]', ['::1'])).toBe(true);
  });

  it('the shared outbound guard refuses hosts outside the list (webhooks, update sources)', async () => {
    configureIntegrations({ outboundAllowedHosts: ['hooks.example.com'] });
    expect(webhookUrlProblem('https://hooks.example.com/x', false)).toBeNull();
    expect(webhookUrlProblem('https://other.example.com/x', false)).toBe(
      'host not in OUTBOUND_ALLOWED_HOSTS',
    );
    // The allowlist also applies when private targets are allowed.
    expect(webhookUrlProblem('http://127.0.0.1:9/x', true)).toBe(
      'host not in OUTBOUND_ALLOWED_HOSTS',
    );
    await expect(
      getDocument('https://other.example.com/catalog.json', {
        timeoutMs: 1000,
        allowPrivate: false,
        maxBytes: 1000,
      }),
    ).rejects.toThrow(/OUTBOUND_ALLOWED_HOSTS/);
  });
});

describe('AC-1.35.3: the runtime role cannot alter or drop tables and triggers', () => {
  const role = `spechub_rt_${randomBytes(4).toString('hex')}`;
  const pw = randomBytes(12).toString('hex');
  const runtimeUrl = (() => {
    const u = new URL(inject('databaseUrl'));
    u.username = role;
    u.password = pw;
    return u.toString();
  })();
  let runtime: Db | null = null;

  afterAll(async () => {
    await runtime?.destroy();
    await sql.raw(`drop owned by ${role}`).execute(db);
    await sql.raw(`drop role if exists ${role}`).execute(db);
  });

  const refused = async (stmt: string) => {
    const err = await sql
      .raw(stmt)
      .execute(runtime!)
      .then(
        () => null,
        (e: { code?: string }) => e,
      );
    expect(err, stmt).not.toBeNull();
    // 42501 insufficient_privilege, 42P01-style errors would hide the real reason.
    expect(err!.code, stmt).toBe('42501');
  };

  it('migrateDatabase with MIGRATION_DATABASE_URL creates and grants the runtime role', async () => {
    const warnings: string[] = [];
    const tmp = createDb(runtimeUrl, 1);
    try {
      const r = await migrateDatabase(
        { DATABASE_URL: runtimeUrl, MIGRATION_DATABASE_URL: inject('databaseUrl') },
        tmp,
        (m) => warnings.push(m),
      );
      expect(r.applied).toEqual([]);
      expect(r.role).toEqual({ status: 'granted', role, created: true });
      expect(warnings).toEqual([]);
    } finally {
      await tmp.destroy();
    }
    // Idempotent: a second run keeps the existing role.
    expect(await prepareRuntimeRole(db, runtimeUrl)).toEqual({
      status: 'granted',
      role,
      created: false,
    });
    runtime = createDb(runtimeUrl, 2);
  });

  it('PostgreSQL refuses DDL on audit_log and other tables', async () => {
    await refused('drop trigger audit_log_append_only on audit_log');
    await refused('alter table audit_log disable trigger audit_log_append_only');
    await refused('drop table projects');
    await refused('alter table projects add column x int');
    await refused('truncate audit_log');
    await refused('update audit_log set action = action');
    await refused('delete from audit_log');
    await refused('create table rt_probe (id int)');
    await refused('delete from kysely_migration');
  });

  it('DML on application tables and reading the audit log still work', async () => {
    const { rows } = await sql<{
      n: number;
    }>`select count(*)::int as n from audit_log`.execute(runtime!);
    expect(rows[0]!.n).toBeGreaterThanOrEqual(0);
    await sql`select id from projects limit 1 for update`.execute(runtime!);
    await sql`select name from kysely_migration limit 1`.execute(runtime!);
  });

  it('same role in both URLs is reported, not granted', async () => {
    expect(await prepareRuntimeRole(db, inject('databaseUrl'))).toEqual({
      status: 'same-role',
      role: new URL(inject('databaseUrl')).username,
    });
  });

  it('migrateDatabase without MIGRATION_DATABASE_URL warns (backward compatible)', async () => {
    const warnings: string[] = [];
    const r = await migrateDatabase({ DATABASE_URL: inject('databaseUrl') }, db, (m) =>
      warnings.push(m),
    );
    expect(r).toEqual({ applied: [], role: null });
    expect(warnings[0]).toMatch(/MIGRATION_DATABASE_URL is not set/);
  });
});
