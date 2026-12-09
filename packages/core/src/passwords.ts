import { randomBytes, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from 'node:crypto';
import { DomainError } from './errors.ts';

/**
 * Password hashing for local accounts (ADR-25): scrypt from node:crypto with a random salt per
 * hash. The encoded form carries its parameters, so they can be raised later without breaking
 * existing hashes: `scrypt$N=<n>,r=<r>,p=<p>$<salt base64url>$<hash base64url>`.
 */
export const PASSWORD_MIN_LENGTH = 12;
/** Upper bound keeps hashing cheap for absurd inputs. */
export const PASSWORD_MAX_LENGTH = 256;

const PARAMS = { N: 2 ** 15, r: 8, p: 1 } as const;
const KEY_LENGTH = 64;
const SALT_BYTES = 16;
const MAXMEM = 128 * 1024 * 1024;

function scrypt(password: string, salt: Buffer, keylen: number, o: ScryptOptions): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    scryptCb(password.normalize('NFC'), salt, keylen, o, (err, key) =>
      err ? reject(err) : resolve(key),
    ),
  );
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const key = await scrypt(password, salt, KEY_LENGTH, { ...PARAMS, maxmem: MAXMEM });
  return `scrypt$N=${PARAMS.N},r=${PARAMS.r},p=${PARAMS.p}$${salt.toString('base64url')}$${key.toString('base64url')}`;
}

const ENCODED = /^scrypt\$N=(\d+),r=(\d+),p=(\d+)\$([A-Za-z0-9_-]+)\$([A-Za-z0-9_-]+)$/;

/** A valid hash of a random password; verified against when the user is unknown (timing). */
let dummyHash: Promise<string> | undefined;

/**
 * Verifies a password against an encoded hash in constant time. With `encoded` null (unknown
 * user or no password set) a dummy hash is checked so the response time does not reveal it.
 */
export async function verifyPassword(password: string, encoded: string | null): Promise<boolean> {
  const target = encoded ?? (await (dummyHash ??= hashPassword(randomBytes(16).toString('hex'))));
  const m = ENCODED.exec(target);
  if (!m) return false;
  const [, n, r, p, salt, hash] = m as unknown as [string, string, string, string, string, string];
  const expected = Buffer.from(hash, 'base64url');
  const N = Number(n);
  if (!Number.isInteger(N) || N < 2 ** 10 || N > 2 ** 20 || expected.length < 32) return false;
  const key = await scrypt(password, Buffer.from(salt, 'base64url'), expected.length, {
    N,
    r: Number(r),
    p: Number(p),
    maxmem: MAXMEM,
  });
  return timingSafeEqual(key, expected) && encoded !== null;
}

/** Common passwords of the minimum length (a small deny list, ADR-25). */
const DENY = new Set([
  '123456789012',
  '1234567890123',
  '12345678901234',
  '123456789123',
  '111111111111',
  '000000000000',
  'passwordpassword',
  'password1234',
  'password12345',
  'password123456',
  'password123!',
  'passwort1234',
  'passwort12345',
  'qwertyuiopas',
  'qwertzuiopü+',
  'qwerty123456',
  'qwertz123456',
  'iloveyou1234',
  'administrator',
  'admin1234567',
  'adminadmin12',
  'letmein12345',
  'welcome12345',
  'willkommen12',
  'changeme1234',
  'abcdefghijkl',
  'abc123abc123',
  'spechub12345',
  'spechubspechub',
]);

/**
 * Checks the password policy: length 12–256, not on the deny list, not a single repeated
 * character and not the e-mail address (or its local part). Throws VALIDATION_FAILED.
 */
export function assertPasswordPolicy(password: string, email?: string | null): void {
  const fail = (message: string) => {
    throw new DomainError('VALIDATION_FAILED', message, {
      hint: `Choose a password of at least ${PASSWORD_MIN_LENGTH} characters that is not a common password; a passphrase of several words works well.`,
      details: { issues: [{ path: 'password', message }] },
    });
  };
  if (password.length < PASSWORD_MIN_LENGTH)
    fail(`The password must have at least ${PASSWORD_MIN_LENGTH} characters.`);
  if (password.length > PASSWORD_MAX_LENGTH)
    fail(`The password must have at most ${PASSWORD_MAX_LENGTH} characters.`);
  const lower = password.toLowerCase();
  if (DENY.has(lower) || /^(.)\1+$/.test(password)) fail('This password is too common.');
  if (email) {
    const e = email.trim().toLowerCase();
    const local = e.split('@')[0] ?? '';
    if (lower === e || (local.length >= 4 && lower === local))
      fail('The password must not be the e-mail address.');
  }
}
