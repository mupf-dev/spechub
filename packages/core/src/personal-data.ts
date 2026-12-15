import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';
import type { Kysely, Transaction } from 'kysely';
import type { Database } from './db/types.ts';
import { DomainError } from './errors.ts';

/**
 * Crypto-shredding of personal data (REQ-1.38, ADR-26).
 *
 * Every person (user id) gets a random 256-bit person key. Personal fields (names, e-mail
 * addresses) in audit entries are encrypted with it (AES-256-GCM, the person id as additional
 * data). Person keys live in `person_keys`, wrapped (AES-256-GCM) with a key-encryption key
 * (KEK) derived from `PERSONAL_DATA_KEY` via HKDF-SHA256. Erasing a person deletes the wrapped
 * key: the ciphertext stays in the append-only audit log, but nobody can read it any more.
 *
 * Formats (all parts base64url):
 * - wrapped person key: `v1.<iv>.<tag>.<ciphertext>`
 * - encrypted field (token): `pii1.<personId>.<iv>.<tag>.<ciphertext>`; written for a person
 *   that was already erased: `pii1.<personId>.-` (no ciphertext at all).
 */
export type PersonalDataSettings = {
  /** PERSONAL_DATA_KEY (or the development fallback derived from SESSION_SECRET). */
  key: string;
  /** Former values of PERSONAL_DATA_KEY, still accepted for unwrapping during a rotation. */
  previousKeys?: string[] | undefined;
};

type Kek = { id: string; key: Buffer };
type Keyring = { current: Kek; all: Map<string, Kek> };

const KEK_INFO = 'spechub/personal-data/kek/v1';
const DEV_INFO = 'spechub/personal-data/dev-fallback/v1';
export const PII_TOKEN_PREFIX = 'pii1.';

let keyring: Keyring | null = null;

function kekOf(secret: string): Kek {
  const key = Buffer.from(hkdfSync('sha256', Buffer.from(secret, 'utf8'), 'spechub', KEK_INFO, 32));
  const id = createHash('sha256').update(key).update('kek-id').digest('hex').slice(0, 16);
  return { id, key };
}

/**
 * Development fallback (never in production): a key derived from SESSION_SECRET, or from a
 * fixed public value if that is not set either. Offers no protection; the server warns.
 */
export function devPersonalDataKey(sessionSecret: string | undefined): string {
  const ikm = sessionSecret ?? 'spechub-insecure-development-only';
  return Buffer.from(
    hkdfSync('sha256', Buffer.from(ikm, 'utf8'), 'spechub', DEV_INFO, 32),
  ).toString('base64url');
}

/** Called at startup (buildApp, migrate CLI, admin CLI) with values from the configuration. */
export function configurePersonalData(s: PersonalDataSettings): void {
  const current = kekOf(s.key);
  const all = new Map<string, Kek>([[current.id, current]]);
  for (const p of s.previousKeys ?? []) {
    const k = kekOf(p);
    if (!all.has(k.id)) all.set(k.id, k);
  }
  keyring = { current, all };
}

/** Id of the current key-encryption key (shown by the rotation command, never the key). */
export function currentKekId(): string {
  return ring().current.id;
}

function ring(): Keyring {
  if (keyring) return keyring;
  // Lazy default for entry points that do not call configurePersonalData (tests, tools):
  // the same rules as loadConfig, read from the environment.
  const env = process.env;
  const key =
    env.PERSONAL_DATA_KEY ||
    (env.NODE_ENV !== 'production'
      ? devPersonalDataKey(env.SESSION_SECRET || undefined)
      : undefined);
  if (!key) {
    throw new DomainError('NOT_CONFIGURED', 'Personal data encryption is not configured.', {
      hint: 'An operator must set PERSONAL_DATA_KEY (at least 32 characters) and restart SpecHub.',
    });
  }
  configurePersonalData({
    key,
    previousKeys: (env.PERSONAL_DATA_KEY_PREVIOUS ?? '').split(',').filter(Boolean),
  });
  return keyring!;
}

const b64 = (b: Buffer) => b.toString('base64url');
const unb64 = (s: string) => Buffer.from(s, 'base64url');

function seal(key: Buffer, plain: Buffer, aad: string): string[] {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(aad, 'utf8'));
  const ct = Buffer.concat([c.update(plain), c.final()]);
  return [b64(iv), b64(c.getAuthTag()), b64(ct)];
}

function open(key: Buffer, iv: string, tag: string, ct: string, aad: string): Buffer {
  const d = createDecipheriv('aes-256-gcm', key, unb64(iv));
  d.setAAD(Buffer.from(aad, 'utf8'));
  d.setAuthTag(unb64(tag));
  return Buffer.concat([d.update(unb64(ct)), d.final()]);
}

/** Wraps a person key with the current KEK; the person id is bound as additional data. */
export function wrapPersonKey(personId: string, key: Buffer): { wrapped: string; kekId: string } {
  const kek = ring().current;
  return {
    wrapped: ['v1', ...seal(kek.key, key, `person-key:${personId}`)].join('.'),
    kekId: kek.id,
  };
}

/** Unwraps a person key; throws if the KEK is unknown or the data was tampered with. */
export function unwrapPersonKey(personId: string, wrapped: string, kekId: string): Buffer {
  const kek = ring().all.get(kekId);
  if (!kek) throw new Error(`unknown personal data key ${kekId}`);
  const [v, iv, tag, ct] = wrapped.split('.');
  if (v !== 'v1' || !iv || !tag || ct === undefined) throw new Error('unknown person key format');
  return open(kek.key, iv, tag, ct, `person-key:${personId}`);
}

/** Encrypts one personal value for a person (`pii1.` token). */
export function encryptPersonal(personId: string, key: Buffer, value: string): string {
  return `${PII_TOKEN_PREFIX}${[personId, ...seal(key, Buffer.from(value, 'utf8'), personId)].join('.')}`;
}

/** Token for a value of a person that is already erased: carries no ciphertext at all. */
export const erasedToken = (personId: string) => `${PII_TOKEN_PREFIX}${personId}.-`;

export const isPiiToken = (v: unknown): v is string =>
  typeof v === 'string' && v.startsWith(PII_TOKEN_PREFIX);

/** Person id of a token (null if it is no token). */
export function tokenPerson(token: string): string | null {
  if (!isPiiToken(token)) return null;
  return token.slice(PII_TOKEN_PREFIX.length).split('.')[0] || null;
}

/**
 * Neutral placeholder for an erased person (REQ-1.38); the web UI translates it. The same text
 * replaces name columns of erased users.
 */
export const erasedPersonLabel = (personId: string) => `Erased person (#${personId.slice(0, 8)})`;
/** Placeholder for a value whose person key cannot be unwrapped (wrong PERSONAL_DATA_KEY). */
export const unreadablePersonLabel = (personId: string) => `Unreadable (#${personId.slice(0, 8)})`;

/** What a personal value reads as: the clear text, or a marker for API consumers. */
export type RevealedValue =
  { value: string } | { erased: true; label: string } | { unreadable: true; label: string };

/** A loaded person key, or why there is none. */
export type PersonKeyState = { key: Buffer } | { erased: true } | { unreadable: true };

/** Decrypts a token with the loaded key states into a value or an erased/unreadable marker. */
export function revealToken(token: string, keys: Map<string, PersonKeyState>): RevealedValue {
  const [personId, iv, tag, ct] = token.slice(PII_TOKEN_PREFIX.length).split('.');
  if (!personId) return { value: token };
  const state = keys.get(personId);
  if (iv === '-' || !state || 'erased' in state) {
    return { erased: true, label: erasedPersonLabel(personId) };
  }
  const unreadable = { unreadable: true as const, label: unreadablePersonLabel(personId) };
  if ('unreadable' in state || !tag || ct === undefined) return unreadable;
  try {
    return { value: open(state.key, iv!, tag, ct, personId).toString('utf8') };
  } catch {
    return unreadable;
  }
}

/** Decrypts a token to text; erased/unreadable persons yield their placeholder label. */
export function decryptToken(token: string, keys: Map<string, PersonKeyState>): string {
  const r = revealToken(token, keys);
  return 'value' in r ? r.value : r.label;
}

type AnyDb = Kysely<Database> | Transaction<Database>;

/**
 * Person keys for writing: existing keys are unwrapped, missing ones are created. Erased
 * persons yield `{ erased: true }` (no new key is ever created for them).
 */
export async function ensurePersonKeys(
  db: AnyDb,
  personIds: Iterable<string>,
): Promise<Map<string, PersonKeyState>> {
  const ids = [...new Set(personIds)];
  const out = await loadPersonKeys(db, ids);
  const missing = ids.filter((id) => !out.has(id));
  if (missing.length) {
    const fresh = missing.map((id) => {
      const key = randomBytes(32);
      const w = wrapPersonKey(id, key);
      return { person_id: id, wrapped_key: w.wrapped, kek_id: w.kekId };
    });
    await db
      .insertInto('person_keys')
      .values(fresh)
      .onConflict((oc) => oc.column('person_id').doNothing())
      .execute();
    // Concurrent writers may have won the race: read back what is stored.
    for (const [id, s] of await loadPersonKeys(db, missing)) out.set(id, s);
  }
  return out;
}

/** Loads (unwraps) the person keys that exist; ids without a row are absent from the map. */
export async function loadPersonKeys(
  db: AnyDb,
  personIds: Iterable<string>,
): Promise<Map<string, PersonKeyState>> {
  const ids = [...new Set(personIds)].filter((id) => UUID.test(id));
  const out = new Map<string, PersonKeyState>();
  if (!ids.length) return out;
  const rows = await db
    .selectFrom('person_keys')
    .select(['person_id', 'wrapped_key', 'kek_id', 'erased_at'])
    .where('person_id', 'in', ids)
    .execute();
  for (const r of rows) {
    if (r.erased_at !== null || r.wrapped_key === null || r.kek_id === null) {
      out.set(r.person_id, { erased: true });
      continue;
    }
    try {
      out.set(r.person_id, { key: unwrapPersonKey(r.person_id, r.wrapped_key, r.kek_id) });
    } catch {
      out.set(r.person_id, { unreadable: true });
    }
  }
  return out;
}

/**
 * Destroys the person key (crypto-shredding). The row stays as a tombstone without any key
 * material, so later writes know the person is erased and never create a new key.
 */
export async function shredPersonKey(db: AnyDb, personId: string): Promise<void> {
  await db
    .insertInto('person_keys')
    .values({ person_id: personId, wrapped_key: null, kek_id: null, erased_at: new Date() })
    .onConflict((oc) =>
      oc
        .column('person_id')
        .doUpdateSet({ wrapped_key: null, kek_id: null, erased_at: new Date() }),
    )
    .execute();
}

/**
 * Key rotation: re-wraps every person key with the current KEK (old keys must be listed in
 * PERSONAL_DATA_KEY_PREVIOUS). Returns how many keys were re-wrapped.
 */
export async function rewrapPersonKeys(db: Kysely<Database>): Promise<{ rewrapped: number }> {
  const current = ring().current.id;
  return db.transaction().execute(async (trx) => {
    const rows = await trx
      .selectFrom('person_keys')
      .select(['person_id', 'wrapped_key', 'kek_id'])
      .where('wrapped_key', 'is not', null)
      .where('kek_id', '!=', current)
      .forUpdate()
      .execute();
    for (const r of rows) {
      const key = unwrapPersonKey(r.person_id, r.wrapped_key!, r.kek_id!);
      const w = wrapPersonKey(r.person_id, key);
      await trx
        .updateTable('person_keys')
        .set({ wrapped_key: w.wrapped, kek_id: w.kekId })
        .where('person_id', '=', r.person_id)
        .execute();
    }
    return { rewrapped: rows.length };
  });
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);
