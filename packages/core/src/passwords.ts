import {
  createHash,
  randomBytes,
  scrypt as scryptCb,
  timingSafeEqual,
  type ScryptOptions,
} from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import type { Db } from './db/index.ts';
import { DomainError } from './errors.ts';

/**
 * Password hashing for local accounts (ADR-25, REQ-1.34): scrypt from node:crypto with a random
 * salt per hash and the OWASP parameters N=2^17, r=8, p=1. The encoded form carries its
 * parameters, so older hashes keep verifying and are upgraded on the next successful sign-in
 * (`needsRehash`): `scrypt$N=<n>,r=<r>,p=<p>$<salt base64url>$<hash base64url>`.
 */
export const PASSWORD_MIN_LENGTH = 12;
/** Upper bound keeps hashing cheap for absurd inputs. */
export const PASSWORD_MAX_LENGTH = 256;

/** Current scrypt parameters for new hashes (ASVS V11.4.2). */
export const SCRYPT_PARAMS = { N: 2 ** 17, r: 8, p: 1 } as const;
const PARAMS = SCRYPT_PARAMS;
const KEY_LENGTH = 64;
const SALT_BYTES = 16;
/**
 * scrypt needs about 128 * N * r bytes (128 MiB for the current parameters); Node's default
 * limit is 32 MiB. Twice the need leaves room for the block buffers.
 */
const maxmemFor = (N: number, r: number) => 256 * N * r;

function scrypt(password: string, salt: Buffer, keylen: number, o: ScryptOptions): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    scryptCb(password.normalize('NFC'), salt, keylen, o, (err, key) =>
      err ? reject(err) : resolve(key),
    ),
  );
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const key = await scrypt(password, salt, KEY_LENGTH, {
    ...PARAMS,
    maxmem: maxmemFor(PARAMS.N, PARAMS.r),
  });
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
  const R = Number(r);
  const P = Number(p);
  if (!Number.isInteger(N) || N < 2 ** 10 || N > 2 ** 20 || expected.length < 32) return false;
  if (!Number.isInteger(R) || R < 1 || R > 16 || !Number.isInteger(P) || P < 1 || P > 4)
    return false;
  const key = await scrypt(password, Buffer.from(salt, 'base64url'), expected.length, {
    N,
    r: R,
    p: P,
    maxmem: maxmemFor(N, R),
  });
  return timingSafeEqual(key, expected) && encoded !== null;
}

/**
 * True if a stored hash was made with other parameters than the current ones (AC-1.34.1); the
 * caller re-hashes the password after a successful verification.
 */
export function needsRehash(encoded: string | null): boolean {
  if (!encoded) return false;
  const m = ENCODED.exec(encoded);
  if (!m) return false;
  return Number(m[1]) !== PARAMS.N || Number(m[2]) !== PARAMS.r || Number(m[3]) !== PARAMS.p;
}

// ---------------------------------------------------------------------------------------------
// Password policy (REQ-1.34, ASVS V6.2.4, V6.2.11, V6.2.12)

/** The product name is always a context word. */
const PRODUCT_WORDS = ['SpecHub'];
/** Context words shorter than this (letters, after normalisation) are ignored. */
const MIN_CONTEXT_WORD = 4;
const BREACH_API = 'https://api.pwnedpasswords.com/range/';

export type PasswordPolicySettings = {
  /** Extra context words (env PASSWORD_CONTEXT_WORDS), e.g. organisation names. */
  contextWords: string[];
  /** Check against breached passwords via k-anonymity (env PASSWORD_BREACH_CHECK=on). */
  breachCheck: boolean;
  /** Injectable for tests. Only the 5-character SHA-1 prefix is ever sent. */
  fetch: typeof fetch;
  breachApiUrl: string;
  breachTimeoutMs: number;
  /** Called when the breach check cannot be done; the check then fails open. */
  onBreachCheckError: (info: { reason: string }) => void;
};

const defaults = (): PasswordPolicySettings => ({
  contextWords: [],
  breachCheck: false,
  fetch: (input, init) => fetch(input, init),
  breachApiUrl: BREACH_API,
  breachTimeoutMs: 3000,
  onBreachCheckError: () => {},
});
let settings = defaults();

/** Sets the policy options (server start, tests); omitted fields get their defaults. */
export function configurePasswordPolicy(o: Partial<PasswordPolicySettings> = {}): void {
  settings = { ...defaults(), ...o };
}

/** German classics and the product name, which the bundled English list lacks. */
const EXTRA_DENY = [
  'passwort1234',
  'passwort12345',
  'passwort123456',
  'qwertzuiopü+',
  'qwertz123456',
  'willkommen12',
  'willkommen123',
  'administrator',
];

let common: Set<string> | undefined;
/** The deny list after undoing leetspeak, so "p@ssw0rd1234" matches "password1234". */
let commonLeet: Set<string> | undefined;

/**
 * The bundled deny list: 20,000 common passwords of 12+ characters from SecLists (MIT, see
 * packages/core/data/NOTICE.md), lower-cased, loaded once on first use.
 */
export function commonPasswords(): ReadonlySet<string> {
  if (!common) {
    const raw = gunzipSync(
      readFileSync(new URL('../data/common-passwords.txt.gz', import.meta.url)),
    ).toString('utf8');
    common = new Set(raw.split('\n').filter((l) => l.length > 0));
    for (const p of EXTRA_DENY) common.add(p);
  }
  return common;
}

function commonDeLeeted(): ReadonlySet<string> {
  commonLeet ??= new Set(Array.from(commonPasswords(), (p) => deLeet(p)));
  return commonLeet;
}

const LEET: Record<string, string> = {
  '0': 'o',
  '3': 'e',
  '4': 'a',
  '5': 's',
  '7': 't',
  '8': 'b',
  '9': 'g',
  '@': 'a',
  $: 's',
  '!': 'i',
  '|': 'i',
  '€': 'e',
};

/** Lower case and common leetspeak substitutions ("Acm3" → "acme"); `one` is what 1 becomes. */
function deLeet(s: string, one: 'i' | 'l' = 'i'): string {
  return Array.from(s.normalize('NFKC').toLowerCase(), (c) =>
    c === '1' ? one : (LEET[c] ?? c),
  ).join('');
}

/** Letters only, after undoing leetspeak: "AC-m3 2027" → "acmeot". */
const lettersOf = (s: string, one: 'i' | 'l' = 'i') => deLeet(s, one).replace(/[^\p{L}]/gu, '');

const PLACEHOLDER_WORKSPACE_NAMES = new Set(['default', 'workspace']);

/** Normalised context words: product name, configured words and the given (workspace) names. */
function contextWordsOf(extra: readonly string[]): string[] {
  const words = new Set<string>();
  for (const raw of [...PRODUCT_WORDS, ...settings.contextWords, ...extra]) {
    // A multi-word name counts as a whole and word by word ("Acme Corp" → acmecorp, acme, corp).
    for (const part of [raw, ...raw.split(/[\s,;._-]+/)]) {
      const w = lettersOf(part);
      if (w.length >= MIN_CONTEXT_WORD) words.add(w);
    }
  }
  return [...words];
}

function policyError(message: string): DomainError {
  return new DomainError('VALIDATION_FAILED', message, {
    hint: `Choose a password of at least ${PASSWORD_MIN_LENGTH} characters that is not a common password and does not contain the product, workspace or organisation name; a passphrase of several words works well.`,
    details: { issues: [{ path: 'password', message }] },
  });
}

/**
 * Checks the password policy offline: length 12–256, not on the bundled deny list (also after
 * undoing leetspeak), not a single repeated character, not the e-mail address (or its local
 * part) and no context word (product name, PASSWORD_CONTEXT_WORDS and `contextWords`, compared
 * case-insensitively, letters only and after undoing leetspeak). Throws VALIDATION_FAILED.
 */
export function assertPasswordPolicy(
  password: string,
  email?: string | null,
  contextWords: readonly string[] = [],
): void {
  if (password.length < PASSWORD_MIN_LENGTH)
    throw policyError(`The password must have at least ${PASSWORD_MIN_LENGTH} characters.`);
  if (password.length > PASSWORD_MAX_LENGTH)
    throw policyError(`The password must have at most ${PASSWORD_MAX_LENGTH} characters.`);
  const lower = password.normalize('NFKC').toLowerCase();
  if (
    commonPasswords().has(lower) ||
    commonDeLeeted().has(deLeet(password)) ||
    /^(.)\1+$/u.test(password)
  )
    throw policyError('This password is too common.');
  if (email) {
    const e = email.trim().toLowerCase();
    const local = e.split('@')[0] ?? '';
    if (lower === e || (local.length >= 4 && lower === local))
      throw policyError('The password must not be the e-mail address.');
  }
  const variants = [lettersOf(password), lettersOf(password, 'l')];
  for (const w of contextWordsOf(contextWords)) {
    if (variants.some((v) => v.includes(w)))
      throw policyError(
        'The password must not contain the product, workspace or organisation name.',
      );
  }
}

/**
 * How often the password appears in the breach corpus (Have I Been Pwned, k-anonymity: only the
 * first 5 hex characters of the SHA-1 are sent, the response is padded). Returns null when the
 * service cannot be asked (timeout, network, bad status): the check fails open.
 */
export async function breachCount(password: string): Promise<number | null> {
  const sha1 = createHash('sha1').update(password, 'utf8').digest('hex').toUpperCase();
  const prefix = sha1.slice(0, 5);
  const suffix = sha1.slice(5);
  try {
    const res = await settings.fetch(`${settings.breachApiUrl}${prefix}`, {
      headers: { 'Add-Padding': 'true', 'User-Agent': 'SpecHub-password-check' },
      signal: AbortSignal.timeout(settings.breachTimeoutMs),
    });
    if (!res.ok) {
      settings.onBreachCheckError({ reason: `status ${res.status}` });
      return null;
    }
    const body = await res.text();
    for (const line of body.split('\n')) {
      const [s, n] = line.trim().split(':');
      if (s?.toUpperCase() === suffix) return Number(n) || 0;
    }
    return 0;
  } catch (err) {
    settings.onBreachCheckError({ reason: (err as Error).name || 'error' });
    return null;
  }
}

/**
 * The full policy for a new password: the offline checks with the workspace names as context
 * words, then (PASSWORD_BREACH_CHECK=on) the breach check. Throws VALIDATION_FAILED.
 */
export async function assertNewPassword(
  db: Pick<Db, 'selectFrom'>,
  password: string,
  email?: string | null,
): Promise<void> {
  const workspaces = await db.selectFrom('workspaces').select('name').execute();
  assertPasswordPolicy(
    password,
    email,
    // Placeholder workspace names (e.g. the bootstrap name "Default") are not context words.
    workspaces
      .map((w) => w.name)
      .filter((n) => !PLACEHOLDER_WORKSPACE_NAMES.has(n.trim().toLowerCase())),
  );
  if (settings.breachCheck) {
    const n = await breachCount(password);
    if (n !== null && n > 0)
      throw policyError('This password appears in known data breaches. Choose another one.');
  }
}
