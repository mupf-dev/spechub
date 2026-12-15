import { createHash, randomBytes, scryptSync } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { loginLocal } from '../src/services/accounts.ts';
import { ensureDefaultWorkspace } from '../src/services/users.ts';
import {
  assertNewPassword,
  assertPasswordPolicy,
  breachCount,
  commonPasswords,
  configurePasswordPolicy,
  hashPassword,
  needsRehash,
  PASSWORD_MIN_LENGTH,
  verifyPassword,
} from '../src/passwords.ts';
import { db, uid } from './helpers.ts';

afterEach(() => configurePasswordPolicy());

/** A hash with the parameters before REQ-1.34 (N=2^15), encoded like hashPassword does. */
function legacyHash(password: string): string {
  const salt = randomBytes(16);
  const key = scryptSync(password.normalize('NFC'), salt, 64, {
    N: 2 ** 15,
    r: 8,
    p: 1,
    maxmem: 64 * 1024 * 1024,
  });
  return `scrypt$N=32768,r=8,p=1$${salt.toString('base64url')}$${key.toString('base64url')}`;
}

const rejected = (fn: () => unknown) =>
  expect(fn).toThrow(expect.objectContaining({ code: 'VALIDATION_FAILED' }));

describe('password hashing (ADR-25, REQ-1.34)', () => {
  it('hashes with scrypt N=2^17, r=8, p=1, a salt per hash and the parameters in the encoded form', async () => {
    const a = await hashPassword('correct horse battery');
    const b = await hashPassword('correct horse battery');
    expect(a).toMatch(/^scrypt\$N=131072,r=8,p=1\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{86}$/);
    expect(a).not.toBe(b);
    expect(a).not.toContain('correct');
    expect(await verifyPassword('correct horse battery', a)).toBe(true);
    expect(await verifyPassword('correct horse battery', b)).toBe(true);
    expect(await verifyPassword('correct horse batterY', a)).toBe(false);
    expect(await verifyPassword('', a)).toBe(false);
    expect(needsRehash(a)).toBe(false);
  });

  it('verifies hashes with other parameters and rejects malformed or missing hashes', async () => {
    const enc = await hashPassword('another long secret');
    // Same salt and key, parameters changed: must not verify (parameters are part of the hash).
    expect(await verifyPassword('another long secret', enc.replace('N=131072', 'N=65536'))).toBe(
      false,
    );
    expect(await verifyPassword('another long secret', 'plain')).toBe(false);
    expect(await verifyPassword('another long secret', 'scrypt$N=2,r=8,p=1$aa$bb')).toBe(false);
    expect(await verifyPassword('another long secret', enc.replace('r=8', 'r=99'))).toBe(false);
    // Unknown user: a dummy hash is checked, the result is always false.
    expect(await verifyPassword('another long secret', null)).toBe(false);
  });

  it('still verifies N=2^15 hashes and marks them for re-hashing', async () => {
    const old = legacyHash('legacy passphrase here');
    expect(await verifyPassword('legacy passphrase here', old)).toBe(true);
    expect(needsRehash(old)).toBe(true);
    expect(needsRehash(null)).toBe(false);
    expect(needsRehash('garbage')).toBe(false);
  });

  it('AC-1.34.1: a successful sign-in upgrades an N=2^15 hash to the current parameters', async () => {
    const ws = await ensureDefaultWorkspace(db);
    const email = `legacy-${uid()}@example.test`;
    const password = `legacy-${uid()}-tulpen-im-maerz`;
    const old = legacyHash(password);
    const row = await db
      .insertInto('users')
      .values({
        workspace_id: ws.id,
        issuer: 'local',
        subject: email,
        email,
        display_name: 'Legacy',
        password_hash: old,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    // A failed sign-in leaves the hash alone.
    await expect(loginLocal(db, { email, password: `${password}x` })).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });
    const before = await db
      .selectFrom('users')
      .select('password_hash')
      .where('id', '=', row.id)
      .executeTakeFirstOrThrow();
    expect(before.password_hash).toBe(old);

    const user = await loginLocal(db, { email, password });
    expect(user.password_hash).toMatch(/^scrypt\$N=131072,r=8,p=1\$/);
    const after = await db
      .selectFrom('users')
      .select('password_hash')
      .where('id', '=', row.id)
      .executeTakeFirstOrThrow();
    expect(after.password_hash).toBe(user.password_hash);
    expect(await verifyPassword(password, after.password_hash)).toBe(true);
    // The next sign-in keeps the upgraded hash.
    const again = await loginLocal(db, { email, password });
    expect(again.password_hash).toBe(after.password_hash);
  });
});

describe('password policy (REQ-1.34)', () => {
  it('bundles at least 10,000 common passwords of the minimum length', () => {
    const list = commonPasswords();
    expect(list.size).toBeGreaterThanOrEqual(10_000);
    for (const p of list) expect(p.length).toBeGreaterThanOrEqual(PASSWORD_MIN_LENGTH);
    expect(list.has('qwerty123456')).toBe(true);
    expect(list.has('1qaz2wsx3edc')).toBe(true);
  });

  it('enforces length, the deny list (also in leetspeak and other case) and not-the-e-mail', () => {
    rejected(() => assertPasswordPolicy('short-pass1'));
    rejected(() => assertPasswordPolicy('x'.repeat(257)));
    rejected(() => assertPasswordPolicy('password1234'));
    rejected(() => assertPasswordPolicy('P@ssw0rd1234'));
    rejected(() => assertPasswordPolicy('PasswordPassword'));
    rejected(() => assertPasswordPolicy('QWERTY123456'));
    rejected(() => assertPasswordPolicy('1qaz2wsx3edc'));
    rejected(() => assertPasswordPolicy('passwort1234'));
    rejected(() => assertPasswordPolicy('aaaaaaaaaaaaaaa'));
    rejected(() => assertPasswordPolicy('alice.smith@example.test', 'Alice.Smith@example.test'));
    rejected(() => assertPasswordPolicy('alice.smith1', 'alice.smith1@example.test'));
    expect(() => assertPasswordPolicy('tulpen-im-maerz', 'a@example.test')).not.toThrow();
    expect(() => assertPasswordPolicy('x'.repeat(11) + 'y')).not.toThrow();
  });

  it('AC-1.34.2: rejects context words, also in other case and leetspeak', () => {
    configurePasswordPolicy({ contextWords: ['acme'] });
    rejected(() => assertPasswordPolicy('acme-acme-2027'));
    rejected(() => assertPasswordPolicy('ACME-tulpen-2027'));
    rejected(() => assertPasswordPolicy('tulpen-@cm3-im-maerz'));
    rejected(() => assertPasswordPolicy('tulpen a c m e maerz'));
    expect(() => assertPasswordPolicy('tulpen-im-maerz')).not.toThrow();
    // The product name is always a context word.
    rejected(() => assertPasswordPolicy('Sp3cHub-rocks-2027'));
    // Context words from the caller (workspace names), word by word; short words are ignored.
    rejected(() => assertPasswordPolicy('blue-umbrella-corp-7', null, ['Umbrella Corp']));
    expect(() => assertPasswordPolicy('blue-it-sky-at-night', null, ['IT'])).not.toThrow();
    try {
      assertPasswordPolicy('acme-acme-2027');
      expect.unreachable();
    } catch (e) {
      expect(e).toMatchObject({
        code: 'VALIDATION_FAILED',
        details: { issues: [{ path: 'password' }] },
      });
    }
  });

  it('uses the workspace names as context words', async () => {
    const name = `Zorblex${uid()}`;
    await db.insertInto('workspaces').values({ name }).execute();
    try {
      await expect(assertNewPassword(db, `${name.toLowerCase()}-tulpen`)).rejects.toMatchObject({
        code: 'VALIDATION_FAILED',
      });
      await expect(assertNewPassword(db, 'tulpen-im-maerz-gelb')).resolves.toBeUndefined();
    } finally {
      await db.deleteFrom('workspaces').where('name', '=', name).execute();
    }
  });

  it('ignores the placeholder workspace name "Default"', async () => {
    await ensureDefaultWorkspace(db);
    await expect(assertNewPassword(db, 'default-tulpen-im-maerz')).resolves.toBeUndefined();
  });
});

describe('breach check (REQ-1.34, k-anonymity)', () => {
  const sha1 = (s: string) => createHash('sha1').update(s).digest('hex').toUpperCase();

  function mockFetch(body: string | Error, status = 200) {
    const urls: string[] = [];
    const fetch = (async (url: string | URL | Request) => {
      urls.push(String(url));
      if (body instanceof Error) throw body;
      return new Response(body, { status });
    }) as typeof globalThis.fetch;
    return { urls, fetch };
  }

  it('sends only the 5-character SHA-1 prefix and rejects a breached password', async () => {
    const pw = 'tulpen-im-maerz-breached';
    const h = sha1(pw);
    const m = mockFetch(`0000000000000000000000000000000000A:0\r\n${h.slice(5)}:42\r\n`);
    configurePasswordPolicy({ breachCheck: true, fetch: m.fetch });
    expect(await breachCount(pw)).toBe(42);
    await expect(assertNewPassword(db, pw)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(m.urls).toHaveLength(2);
    for (const u of m.urls) {
      expect(u).toBe(`https://api.pwnedpasswords.com/range/${h.slice(0, 5)}`);
      expect(u).not.toContain(h.slice(5));
      expect(u).not.toContain(pw);
    }
  });

  it('accepts passwords not in the breach corpus (padding entries with count 0 included)', async () => {
    const pw = 'tulpen-im-maerz-unknown';
    const m = mockFetch(`${sha1('other').slice(5)}:3\n${sha1(pw).slice(5)}:0\n`);
    configurePasswordPolicy({ breachCheck: true, fetch: m.fetch });
    await expect(assertNewPassword(db, pw)).resolves.toBeUndefined();
  });

  it('fails open with a callback on errors, timeouts and bad status', async () => {
    const reasons: string[] = [];
    const onBreachCheckError = ({ reason }: { reason: string }) => reasons.push(reason);
    configurePasswordPolicy({
      breachCheck: true,
      fetch: mockFetch(new TypeError('fetch failed')).fetch,
      onBreachCheckError,
    });
    await expect(assertNewPassword(db, 'tulpen-im-maerz-offline')).resolves.toBeUndefined();
    configurePasswordPolicy({
      breachCheck: true,
      fetch: mockFetch('', 503).fetch,
      onBreachCheckError,
    });
    expect(await breachCount('tulpen-im-maerz-offline')).toBeNull();
    const slow = (async (_u: unknown, init?: RequestInit) =>
      new Promise((_resolve, reject) =>
        init?.signal?.addEventListener('abort', () => reject(init.signal!.reason as Error)),
      )) as typeof globalThis.fetch;
    configurePasswordPolicy({
      breachCheck: true,
      fetch: slow,
      breachTimeoutMs: 20,
      onBreachCheckError,
    });
    expect(await breachCount('tulpen-im-maerz-slow')).toBeNull();
    expect(reasons).toEqual(['TypeError', 'status 503', 'TimeoutError']);
  });

  it('is off by default: no request is made', async () => {
    const m = mockFetch('');
    configurePasswordPolicy({ fetch: m.fetch });
    await expect(assertNewPassword(db, 'tulpen-im-maerz-local')).resolves.toBeUndefined();
    expect(m.urls).toHaveLength(0);
  });
});
