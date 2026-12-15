import { sql } from 'kysely';
import { createDb, migrateToLatest, type Db } from './index.ts';

/**
 * Separate database roles (REQ-1.35, ADR-9): the owner role (MIGRATION_DATABASE_URL) owns the
 * schema and runs migrations; the runtime role (DATABASE_URL, app + MCP) gets DML only. It does
 * not own any table, so it can neither alter nor drop tables or triggers (the append-only
 * trigger of audit_log stays in force), and it may only read and append audit entries.
 */

const ROLE_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;

/** Tables the runtime role may read and append to, but never change. */
const APPEND_ONLY = ['audit_log'];
/** Migration bookkeeping: readable for /ready, otherwise owner-only. */
const OWNER_ONLY_WRITE = ['kysely_migration', 'kysely_migration_lock'];

export type RuntimeRoleResult =
  { status: 'same-role'; role: string } | { status: 'granted'; role: string; created: boolean };

export class RoleSetupError extends Error {
  override name = 'RoleSetupError';
}

/** User name of a postgres:// URL (decoded), or null. */
export function databaseUser(url: string): string | null {
  try {
    const u = new URL(url);
    return u.username ? decodeURIComponent(u.username) : null;
  } catch {
    return null;
  }
}

function password(url: string): string | null {
  try {
    const u = new URL(url);
    return u.password ? decodeURIComponent(u.password) : null;
  } catch {
    return null;
  }
}

/** Runs a statement built server-side with format() (%I identifiers, %L literals). */
async function exec(db: Db, template: string, ...args: string[]): Promise<void> {
  const params = args.map((a) => sql`${a}::text`);
  const { rows } = await sql<{
    stmt: string;
  }>`select format(${template}::text, ${sql.join(params)}) as stmt`.execute(db);
  await sql.raw(rows[0]!.stmt).execute(db);
}

/**
 * Prepares the runtime role with the owner connection (idempotent; run after every migration).
 * Creates the role with the password from `runtimeUrl` if it does not exist yet (the owner then
 * needs CREATEROLE), grants DML on all tables and sequences of `public`, and keeps `audit_log`
 * append-only. Refuses a runtime role that is a superuser or owns tables.
 */
export async function prepareRuntimeRole(
  owner: Db,
  runtimeUrl: string,
): Promise<RuntimeRoleResult> {
  const role = databaseUser(runtimeUrl);
  if (!role || !ROLE_NAME.test(role)) {
    throw new RoleSetupError('DATABASE_URL must name the runtime role (user name [A-Za-z0-9_]).');
  }
  const { rows: me } = await sql<{ user: string }>`select current_user as user`.execute(owner);
  if (me[0]!.user === role) return { status: 'same-role', role };

  const { rows: existing } = await sql<{
    rolsuper: boolean;
  }>`select rolsuper from pg_roles where rolname = ${role}`.execute(owner);
  let created = false;
  if (existing.length === 0) {
    const pw = password(runtimeUrl);
    if (!pw) {
      throw new RoleSetupError(
        `Runtime role ${role} does not exist and DATABASE_URL has no password to create it with.`,
      );
    }
    try {
      await exec(owner, 'create role %I login password %L', role, pw);
      created = true;
    } catch (err) {
      throw new RoleSetupError(
        `Runtime role ${role} does not exist and could not be created (${(err as Error).message}). Create it (login, no superuser) or give the owner role CREATEROLE.`,
      );
    }
  } else if (existing[0]!.rolsuper) {
    throw new RoleSetupError(
      `Runtime role ${role} is a superuser; use a role without superuser rights for DATABASE_URL.`,
    );
  }
  const { rows: owned } = await sql<{ n: number }>`
    select count(*)::int as n from pg_tables
    where schemaname = 'public' and tableowner = ${role}`.execute(owner);
  if (owned[0]!.n > 0) {
    throw new RoleSetupError(
      `Runtime role ${role} owns ${owned[0]!.n} table(s); tables must belong to the migration (owner) role.`,
    );
  }

  const { rows: dbn } = await sql<{ name: string }>`select current_database() as name`.execute(
    owner,
  );
  await exec(owner, 'grant connect on database %I to %I', dbn[0]!.name, role);
  await exec(owner, 'grant usage on schema public to %I', role);
  await exec(owner, 'revoke create on schema public from %I', role);
  await exec(
    owner,
    'grant select, insert, update, delete on all tables in schema public to %I',
    role,
  );
  await exec(owner, 'grant usage, select on all sequences in schema public to %I', role);
  await exec(
    owner,
    'revoke truncate, references, trigger on all tables in schema public from %I',
    role,
  );
  for (const t of APPEND_ONLY) {
    await exec(owner, 'revoke update, delete on table %I from %I', t, role);
  }
  for (const t of OWNER_ONLY_WRITE) {
    await exec(owner, 'revoke insert, update, delete on table %I from %I', t, role);
  }
  return { status: 'granted', role, created };
}

/**
 * Applies pending migrations at startup (REQ-1.35). With MIGRATION_DATABASE_URL the owner
 * connection migrates and then prepares the runtime role of DATABASE_URL; without it the
 * runtime connection migrates itself (backward compatible, logged as a warning).
 */
export async function migrateDatabase(
  config: { DATABASE_URL: string; MIGRATION_DATABASE_URL?: string | undefined },
  runtimeDb: Db,
  warn: (msg: string) => void,
): Promise<{ applied: string[]; role: RuntimeRoleResult | null }> {
  if (!config.MIGRATION_DATABASE_URL) {
    warn(
      'MIGRATION_DATABASE_URL is not set: the DATABASE_URL role runs migrations and owns the schema, so it could alter or drop tables and the audit trigger. Use a separate owner role for migrations and a DML-only runtime role (docs/operations.md, Database roles).',
    );
    return { applied: await migrateToLatest(runtimeDb), role: null };
  }
  const owner = createDb(config.MIGRATION_DATABASE_URL, 1);
  try {
    const applied = await migrateToLatest(owner);
    const role = await prepareRuntimeRole(owner, config.DATABASE_URL);
    if (role.status === 'same-role') {
      warn(
        `DATABASE_URL and MIGRATION_DATABASE_URL use the same role (${role.role}); the runtime role can alter or drop tables. Set a separate runtime role in DATABASE_URL.`,
      );
    }
    return { applied, role };
  } finally {
    await owner.destroy();
  }
}
