import type { Kysely, Transaction } from 'kysely';
import type { Database } from './db/types.ts';
import {
  revealToken,
  encryptPersonal,
  ensurePersonKeys,
  erasedToken,
  isPiiToken,
  isUuid,
  loadPersonKeys,
  tokenPerson,
  type PersonKeyState,
} from './personal-data.ts';

/**
 * Which values of an audit entry are personal data, and how they are encrypted (REQ-1.38,
 * ADR-26). The rules are structural, so they apply to every service without changing it:
 *
 * 1. The label of a human actor (`actor_label`) belongs to `actor_user_id`.
 * 2. In `before`/`after`, an object with a `userId`/`user_id` (or, for entries about a user,
 *    the top-level object) owns its `email`, `displayName`, `display_name`, `label`,
 *    `humanEmail` and `humanName` values.
 * 3. A key `<x>UserId` / `<x>_user_id` owns its siblings `<x>Label`, `<x>Name`, `<x>Email`
 *    (and the `_label`, `_name`, `_email` forms).
 * 4. Any other string (or array element) under a person-ish key (`…By`, `…Label`, `owner`,
 *    `author`, `assignee`, `decider`, `email`, …) is encrypted when it equals a value that rules
 *    1–3 found for a person in the same entry, or else the display name or e-mail address of
 *    exactly one user.
 *
 * Encrypted values are replaced by `{"$pii": "<token>"}` in JSON and by the bare token in
 * `actor_label`. Free text (spec content, comments, chat quotes) is project content and is not
 * scanned.
 */
export type PiiEntry = {
  actorKind: string;
  actorUserId: string | null;
  actorLabel: string;
  objectType: string;
  objectId: string;
  before: unknown;
  after: unknown;
};

type AnyDb = Kysely<Database> | Transaction<Database>;
type Obj = Record<string, unknown>;

const OWNED_KEYS = new Set([
  'email',
  'displayName',
  'display_name',
  'label',
  'humanEmail',
  'humanName',
]);
const PAIR_SUFFIXES = ['Label', 'Name', 'Email', '_label', '_name', '_email'];
const PERSONISH =
  /(by|label|labels|owner|author|assignee|decider|email|displayname|display_name|humanname|actor|reviewers?|approvers?)$/i;

const isObj = (v: unknown): v is Obj => v !== null && typeof v === 'object' && !Array.isArray(v);
const isEnvelope = (v: unknown): v is { $pii: string } =>
  isObj(v) && Object.keys(v).length === 1 && isPiiToken(v.$pii);

/** Person who owns the plain-object node (rule 2). */
function ownerOf(node: Obj, isRoot: boolean, e: PiiEntry): string | null {
  if (isUuid(node.userId)) return node.userId;
  if (isUuid(node.user_id)) return node.user_id;
  if (isRoot && e.objectType === 'user' && isUuid(e.objectId)) return e.objectId;
  return null;
}

/** Person owning key `k` of `node` by pairing (rule 3). */
function pairedOwner(node: Obj, k: string): string | null {
  for (const s of PAIR_SUFFIXES) {
    if (!k.endsWith(s) || k.length === s.length) continue;
    const base = k.slice(0, -s.length);
    const id = s.startsWith('_') ? node[`${base}_user_id`] : node[`${base}UserId`];
    if (isUuid(id)) return id;
  }
  return null;
}

type Plan = {
  /** value -> persons that own it (from rules 1-3). */
  known: Map<string, Set<string>>;
  /** person-ish strings without a known owner yet (rule 4). */
  loose: Set<string>;
};

function addKnown(plan: Plan, personId: string, value: string) {
  if (!value) return;
  let s = plan.known.get(value);
  if (!s) plan.known.set(value, (s = new Set()));
  s.add(personId);
}

function collect(v: unknown, e: PiiEntry, plan: Plan, isRoot: boolean, personish: boolean) {
  if (Array.isArray(v)) {
    for (const x of v) collect(x, e, plan, false, personish);
    return;
  }
  if (typeof v === 'string') {
    if (personish) plan.loose.add(v);
    return;
  }
  if (!isObj(v) || isEnvelope(v)) return;
  const owner = ownerOf(v, isRoot, e);
  for (const [k, x] of Object.entries(v)) {
    const pid = (OWNED_KEYS.has(k) ? owner : null) ?? pairedOwner(v, k);
    if (pid && typeof x === 'string') addKnown(plan, pid, x);
    else collect(x, e, plan, false, PERSONISH.test(k));
  }
}

/** Resolves loose person-ish strings to users by display name or e-mail (unique matches only). */
async function resolveLoose(db: AnyDb, plan: Plan): Promise<void> {
  const loose = [...plan.loose].filter((s) => s && !plan.known.has(s) && s.length <= 320);
  if (!loose.length) return;
  const rows = await db
    .selectFrom('users')
    .select(['id', 'display_name', 'email'])
    .where((eb) => eb.or([eb('display_name', 'in', loose), eb('email', 'in', loose)]))
    .execute();
  const hits = new Map<string, Set<string>>();
  for (const r of rows) {
    for (const val of [r.display_name, r.email]) {
      if (val && plan.loose.has(val)) {
        let s = hits.get(val);
        if (!s) hits.set(val, (s = new Set()));
        s.add(r.id);
      }
    }
  }
  for (const [val, ids] of hits) if (ids.size === 1) addKnown(plan, [...ids][0]!, val);
}

function uniqueOwner(plan: Plan, value: string): string | null {
  const s = plan.known.get(value);
  return s && s.size === 1 ? [...s][0]! : null;
}

function seal(personId: string, value: string, keys: Map<string, PersonKeyState>): string {
  const st = keys.get(personId);
  return st && 'key' in st ? encryptPersonal(personId, st.key, value) : erasedToken(personId);
}

function rewrite(
  v: unknown,
  e: PiiEntry,
  plan: Plan,
  keys: Map<string, PersonKeyState>,
  isRoot: boolean,
  personish: boolean,
): unknown {
  if (Array.isArray(v)) return v.map((x) => rewrite(x, e, plan, keys, false, personish));
  if (typeof v === 'string') {
    const pid = personish ? uniqueOwner(plan, v) : null;
    return pid ? { $pii: seal(pid, v, keys) } : v;
  }
  if (!isObj(v) || isEnvelope(v)) return v;
  const owner = ownerOf(v, isRoot, e);
  const out: Obj = {};
  for (const [k, x] of Object.entries(v)) {
    const pid = (OWNED_KEYS.has(k) ? owner : null) ?? pairedOwner(v, k);
    out[k] =
      pid && typeof x === 'string'
        ? { $pii: seal(pid, x, keys) }
        : rewrite(x, e, plan, keys, false, PERSONISH.test(k));
  }
  return out;
}

/**
 * Encrypts the personal fields of an entry before it is hashed and stored. Creates person
 * keys on first use; values of erased persons become key-less tokens.
 */
export async function protectAuditEntry(
  db: AnyDb,
  e: PiiEntry,
): Promise<{ actorLabel: string; before: unknown; after: unknown }> {
  // Stored as jsonb anyway: normalise first (Dates to strings, undefined keys dropped).
  const norm = (v: unknown) =>
    v === undefined ? undefined : (JSON.parse(JSON.stringify(v)) as unknown);
  e = { ...e, before: norm(e.before), after: norm(e.after) };
  const plan: Plan = { known: new Map(), loose: new Set() };
  const humanActor = e.actorKind === 'human' && isUuid(e.actorUserId);
  if (humanActor && !isPiiToken(e.actorLabel)) addKnown(plan, e.actorUserId!, e.actorLabel);
  collect(e.before, e, plan, true, false);
  collect(e.after, e, plan, true, false);
  await resolveLoose(db, plan);
  const persons = new Set<string>();
  for (const ids of plan.known.values()) for (const id of ids) persons.add(id);
  if (humanActor) persons.add(e.actorUserId!);
  const keys = persons.size ? await ensurePersonKeys(db, persons) : new Map();
  return {
    actorLabel:
      humanActor && !isPiiToken(e.actorLabel)
        ? seal(e.actorUserId!, e.actorLabel, keys)
        : e.actorLabel,
    before: rewrite(e.before, e, plan, keys, true, false),
    after: rewrite(e.after, e, plan, keys, true, false),
  };
}

function tokensIn(v: unknown, out: Set<string>) {
  if (isPiiToken(v)) {
    const p = tokenPerson(v);
    if (p) out.add(p);
  } else if (Array.isArray(v)) for (const x of v) tokensIn(x, out);
  else if (isObj(v)) for (const x of Object.values(v)) tokensIn(x, out);
}

/**
 * In `before`/`after` an erased (or unreadable) value becomes `{ erased: true, label }` (or
 * `{ unreadable: true, label }`), a neutral marker the UI translates.
 */
function reveal(v: unknown, keys: Map<string, PersonKeyState>): unknown {
  if (isEnvelope(v)) {
    const r = revealToken(v.$pii, keys);
    return 'value' in r ? r.value : r;
  }
  if (Array.isArray(v)) return v.map((x) => reveal(x, keys));
  if (isObj(v)) {
    const out: Obj = {};
    for (const [k, x] of Object.entries(v)) out[k] = reveal(x, keys);
    return out;
  }
  return v;
}

type StoredFields = { actor_label: string; before: unknown; after: unknown };

/** Persons referenced by encrypted fields of the rows. */
export function personsOf(rows: StoredFields[]): Set<string> {
  const ids = new Set<string>();
  for (const r of rows) {
    tokensIn(r.actor_label, ids);
    tokensIn(r.before, ids);
    tokensIn(r.after, ids);
  }
  return ids;
}

/** A revealed row: `actor_erased` marks an actor label that is a placeholder. */
export type Revealed<T> = T & { actor_erased?: 'erased' | 'unreadable' };

/**
 * Decrypts the personal fields of stored audit rows for reading (AC-1.38.2); erased persons
 * read as "Erased person (#…)" markers (AC-1.38.1). Returns new row objects.
 */
export async function revealAuditRows<T extends StoredFields>(
  db: AnyDb,
  rows: T[],
): Promise<Revealed<T>[]> {
  const ids = personsOf(rows);
  if (!ids.size) return rows;
  const keys = await loadPersonKeys(db, ids);
  return rows.map((r) => {
    const actor = isPiiToken(r.actor_label) ? revealToken(r.actor_label, keys) : null;
    return {
      ...r,
      actor_label: actor === null ? r.actor_label : 'value' in actor ? actor.value : actor.label,
      ...(actor &&
        !('value' in actor) && { actor_erased: 'erased' in actor ? 'erased' : 'unreadable' }),
      before: reveal(r.before, keys),
      after: reveal(r.after, keys),
    };
  });
}

/** Reveals with already loaded keys (used to recompute legacy hashes). */
export function revealWith(v: unknown, keys: Map<string, PersonKeyState>): unknown {
  return reveal(v, keys);
}
