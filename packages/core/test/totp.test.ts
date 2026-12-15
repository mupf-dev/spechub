import { describe, expect, it } from 'vitest';
import {
  base32Decode,
  base32Encode,
  configureMfa,
  decryptTotpSecret,
  encryptTotpSecret,
  mfaRequiredFor,
  normalizeRecoveryCode,
  oidcAuthStrengthIssue,
  otpauthUri,
  totp,
  totpStep,
  verifyTotp,
} from '../src/index.ts';

/** TOTP (RFC 6238) and the pure parts of the second factor (REQ-1.33). */
describe('TOTP (RFC 6238)', () => {
  // RFC 6238 appendix B: seeds are the ASCII strings, 8 digits.
  const seeds = {
    sha1: Buffer.from('12345678901234567890'),
    sha256: Buffer.from('12345678901234567890123456789012'),
    sha512: Buffer.from('1234567890123456789012345678901234567890123456789012345678901234'),
  };
  const vectors: [number, string, string, string][] = [
    [59, '94287082', '46119246', '90693936'],
    [1111111109, '07081804', '68084774', '25091201'],
    [1111111111, '14050471', '67062674', '99943326'],
    [1234567890, '89005924', '91819424', '93441116'],
    [2000000000, '69279037', '90698825', '38618901'],
    [20000000000, '65353130', '77737706', '47863826'],
  ];

  it('matches the test vectors of RFC 6238 appendix B (SHA-1, SHA-256, SHA-512)', () => {
    for (const [t, sha1, sha256, sha512] of vectors) {
      expect(totp(seeds.sha1, t * 1000, 8, 'sha1'), `sha1 ${t}`).toBe(sha1);
      expect(totp(seeds.sha256, t * 1000, 8, 'sha256'), `sha256 ${t}`).toBe(sha256);
      expect(totp(seeds.sha512, t * 1000, 8, 'sha512'), `sha512 ${t}`).toBe(sha512);
    }
    // SpecHub uses 6 digits: the last six of the 8-digit value.
    expect(totp(seeds.sha1, 59_000)).toBe('287082');
  });

  it('accepts ±1 step, rejects older and newer codes, and every step only once', () => {
    const t = 1_700_000_000_000;
    const now = totpStep(t);
    const code = (dt: number) => totp(seeds.sha1, t + dt * 30_000);
    expect(verifyTotp(seeds.sha1, code(0), t)).toBe(now);
    expect(verifyTotp(seeds.sha1, code(-1), t)).toBe(now - 1);
    expect(verifyTotp(seeds.sha1, code(1), t)).toBe(now + 1);
    expect(verifyTotp(seeds.sha1, code(-2), t)).toBeNull();
    expect(verifyTotp(seeds.sha1, code(2), t)).toBeNull();
    // Replay protection: a step at or before the last used step is refused.
    expect(verifyTotp(seeds.sha1, code(0), t, now)).toBeNull();
    expect(verifyTotp(seeds.sha1, code(-1), t, now - 1)).toBeNull();
    expect(verifyTotp(seeds.sha1, code(1), t, now)).toBe(now + 1);
    // Formatting from copy & paste is tolerated, anything else is not a code.
    const c = code(0);
    expect(verifyTotp(seeds.sha1, `${c.slice(0, 3)} ${c.slice(3)}`, t)).toBe(now);
    expect(verifyTotp(seeds.sha1, 'abcdef', t)).toBeNull();
    expect(verifyTotp(seeds.sha1, `${c}0`, t)).toBeNull();
  });

  it('encodes base32 like RFC 4648 and builds the otpauth URI', () => {
    expect(base32Encode(Buffer.from('foobar'))).toBe('MZXW6YTBOI');
    expect(base32Decode('mzxw 6ytb oi==').toString()).toBe('foobar');
    const key = Buffer.from('12345678901234567890');
    expect(base32Decode(base32Encode(key))).toEqual(key);
    expect(() => base32Decode('1!')).toThrow();
    const uri = new URL(otpauthUri({ issuer: 'SpecHub', account: 'a@b.test', secret: 'ABC' }));
    expect(uri.protocol).toBe('otpauth:');
    expect(uri.host).toBe('totp');
    expect(decodeURIComponent(uri.pathname)).toBe('/SpecHub:a@b.test');
    expect(Object.fromEntries(uri.searchParams)).toEqual({
      secret: 'ABC',
      issuer: 'SpecHub',
      algorithm: 'SHA1',
      digits: '6',
      period: '30',
    });
  });

  it('encrypts secrets bound to the user and the configured key', () => {
    configureMfa({ secretKey: 'k'.repeat(32), publicUrl: 'https://spechub.example' });
    const secret = Buffer.from('12345678901234567890');
    const enc = encryptTotpSecret(secret, 'user-a');
    expect(enc).toMatch(/^v1\./);
    expect(enc).not.toContain(base32Encode(secret));
    expect(decryptTotpSecret(enc, 'user-a')).toEqual(secret);
    expect(() => decryptTotpSecret(enc, 'user-b')).toThrow();
    configureMfa({ secretKey: 'x'.repeat(32), publicUrl: 'https://spechub.example' });
    expect(() => decryptTotpSecret(enc, 'user-a')).toThrow();
  });
});

describe('second factor rules', () => {
  it('requires a factor by workspace setting, for local accounts only', () => {
    const local = { issuer: 'local', is_workspace_admin: false };
    const admin = { issuer: 'local', is_workspace_admin: true };
    const oidc = { issuer: 'https://idp.example', is_workspace_admin: true };
    expect([local, admin, oidc].map((u) => mfaRequiredFor('off', u))).toEqual([
      false,
      false,
      false,
    ]);
    expect([local, admin, oidc].map((u) => mfaRequiredFor('admins', u))).toEqual([
      false,
      true,
      false,
    ]);
    expect([local, admin, oidc].map((u) => mfaRequiredFor('all', u))).toEqual([true, true, false]);
  });

  it('normalises recovery codes', () => {
    expect(normalizeRecoveryCode(' ABCD-efgh 2345-6789 ')).toBe('abcdefgh23456789');
  });

  it('checks amr and acr of OIDC ID tokens', () => {
    const none = { amr: [], acr: [] };
    expect(oidcAuthStrengthIssue({}, none)).toBeNull();
    const amr = { amr: ['mfa', 'hwk'], acr: [] };
    expect(oidcAuthStrengthIssue({ amr: ['pwd', 'mfa'] }, amr)).toBeNull();
    expect(oidcAuthStrengthIssue({ amr: ['pwd'] }, amr)).toBe('amr');
    expect(oidcAuthStrengthIssue({ amr: 'mfa' }, amr)).toBe('amr');
    expect(oidcAuthStrengthIssue({}, amr)).toBe('amr');
    const acr = { amr: [], acr: ['urn:example:loa:2'] };
    expect(oidcAuthStrengthIssue({ acr: 'urn:example:loa:2' }, acr)).toBeNull();
    expect(oidcAuthStrengthIssue({ acr: 'urn:example:loa:1' }, acr)).toBe('acr');
    expect(oidcAuthStrengthIssue({ amr: ['mfa'] }, { amr: ['mfa'], acr: ['x'] })).toBe('acr');
  });
});
