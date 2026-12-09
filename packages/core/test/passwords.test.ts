import { describe, expect, it } from 'vitest';
import { assertPasswordPolicy, hashPassword, verifyPassword } from '../src/passwords.ts';

describe('password hashing (ADR-25)', () => {
  it('hashes with scrypt, a salt per hash and the parameters in the encoded form', async () => {
    const a = await hashPassword('correct horse battery');
    const b = await hashPassword('correct horse battery');
    expect(a).toMatch(/^scrypt\$N=32768,r=8,p=1\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{86}$/);
    expect(a).not.toBe(b);
    expect(a).not.toContain('correct');
    expect(await verifyPassword('correct horse battery', a)).toBe(true);
    expect(await verifyPassword('correct horse battery', b)).toBe(true);
    expect(await verifyPassword('correct horse batterY', a)).toBe(false);
    expect(await verifyPassword('', a)).toBe(false);
  });

  it('verifies hashes with other parameters and rejects malformed or missing hashes', async () => {
    const enc = await hashPassword('another long secret');
    // Same salt and key, parameters changed: must not verify (parameters are part of the hash).
    expect(await verifyPassword('another long secret', enc.replace('N=32768', 'N=16384'))).toBe(
      false,
    );
    expect(await verifyPassword('another long secret', 'plain')).toBe(false);
    expect(await verifyPassword('another long secret', 'scrypt$N=2,r=8,p=1$aa$bb')).toBe(false);
    // Unknown user: a dummy hash is checked, the result is always false.
    expect(await verifyPassword('another long secret', null)).toBe(false);
  });

  it('enforces length, the deny list and not-the-e-mail', () => {
    const bad = (pw: string, email?: string) =>
      expect(() => assertPasswordPolicy(pw, email)).toThrow(
        expect.objectContaining({ code: 'VALIDATION_FAILED' }),
      );
    bad('short-pass1');
    bad('x'.repeat(257));
    bad('password1234');
    bad('PasswordPassword');
    bad('aaaaaaaaaaaaaaa');
    bad('alice.smith@example.test', 'Alice.Smith@example.test');
    bad('alice.smith1', 'alice.smith1@example.test');
    expect(() => assertPasswordPolicy('tulpen-im-maerz', 'a@example.test')).not.toThrow();
    expect(() => assertPasswordPolicy('x'.repeat(11) + 'y')).not.toThrow();
  });
});
