import { parseArgs } from 'node:util';
import { sql } from 'kysely';
import {
  ConfigError,
  configurePersonalData,
  createAdminAccount,
  createDb,
  currentKekId,
  DomainError,
  legacyHash,
  loadConfig,
  migrateToLatest,
  rewrapPersonKeys,
  verifyAuditChainUnchecked,
  type Config,
  type Db,
} from '@spechub/core';

/**
 * Operator commands (ADR-25, ADR-26). Reads the same environment as the server
 * (DATABASE_URL, PUBLIC_URL, PERSONAL_DATA_KEY).
 *
 *   node packages/server/src/cli.ts create-admin --email <e-mail> --name <name>
 *     Creates a local workspace admin (or makes the existing local or dev-login user with
 *     that e-mail admin) and prints a one-time link to set the password (valid 72 h).
 *   node packages/server/src/cli.ts verify-audit
 *     Verifies the audit hash chain (incl. entries converted by migration 0016) and prints
 *     the result with the current head hash; exit code 1 if the chain is broken.
 *   node packages/server/src/cli.ts rotate-personal-data-key
 *     Re-wraps all person keys with the current PERSONAL_DATA_KEY; the old value must be in
 *     PERSONAL_DATA_KEY_PREVIOUS.
 */
const USAGE = [
  'usage: node packages/server/src/cli.ts create-admin --email <e-mail> --name <name>',
  '       node packages/server/src/cli.ts verify-audit',
  '       node packages/server/src/cli.ts rotate-personal-data-key',
].join('\n');

const COMMANDS = ['create-admin', 'verify-audit', 'rotate-personal-data-key'];

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  if (!command || !COMMANDS.includes(command)) {
    console.error(USAGE);
    return 2;
  }
  let config: Config;
  try {
    config = loadConfig();
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(err.message);
      return 1;
    }
    throw err;
  }
  configurePersonalData({
    key: config.PERSONAL_DATA_KEY,
    previousKeys: config.PERSONAL_DATA_KEY_PREVIOUS,
  });
  const db = createDb(config.DATABASE_URL, 1);
  try {
    if (command === 'verify-audit') return await verifyAudit(db);
    if (command === 'rotate-personal-data-key') {
      await migrateToLatest(db);
      const r = await rewrapPersonKeys(db);
      console.log(`Re-wrapped ${r.rewrapped} person key(s) with key ${currentKekId()}.`);
      return 0;
    }
    const { values } = parseArgs({
      args: rest,
      options: { email: { type: 'string' }, name: { type: 'string' } },
      strict: true,
    });
    if (!values.email) {
      console.error(USAGE);
      return 2;
    }
    await migrateToLatest(db);
    const out = await createAdminAccount(db, {
      email: values.email,
      displayName: values.name?.trim() || values.email,
    });
    const url = new URL(`/password?token=${out.link.token}`, config.PUBLIC_URL).href;
    console.log(
      `${out.created ? 'Created' : 'Updated'} workspace admin ${out.user.email} (${out.user.displayName}).`,
    );
    console.log(`One-time link to set the password (valid until ${out.link.expiresAt}):`);
    console.log(url);
    if (!config.localEnabled) {
      console.log(
        'Note: AUTH_METHODS does not contain local; enable it to sign in with a password.',
      );
    }
    return 0;
  } catch (err) {
    if (err instanceof DomainError) {
      console.error(`${err.code}: ${err.message}${err.hint ? ` (${err.hint})` : ''}`);
      return 1;
    }
    throw err;
  } finally {
    await db.destroy();
  }
}

/** Read-only: does not apply migrations, so it can run before and after an upgrade. */
async function verifyAudit(db: Db): Promise<number> {
  const head = await db
    .selectFrom('audit_log')
    .select(['id', 'hash'])
    .orderBy('id', 'desc')
    .limit(1)
    .executeTakeFirst();
  const migrated = await sql<{ name: string }>`
    select name from kysely_migration where name = '0016_person_keys'`
    .execute(db)
    .then((r) => r.rows.length > 0)
    .catch(() => false);
  if (!migrated) {
    // Before the upgrade: the format-1 chain, verified like ADR-9 always did.
    let prev: string | null = null;
    let checked = 0;
    let last: string | null = null;
    for (;;) {
      const rows = await db
        .selectFrom('audit_log')
        .selectAll()
        .$if(last !== null, (q) => q.where('id', '>', last!))
        .orderBy('id')
        .limit(1000)
        .execute();
      for (const r of rows) {
        checked++;
        if (r.prev_hash !== prev || legacyHash(r, prev) !== r.hash) {
          console.log(JSON.stringify({ ok: false, checked, firstBrokenId: r.id, format: 1 }));
          return 1;
        }
        prev = r.hash;
      }
      if (rows.length < 1000) break;
      last = rows[rows.length - 1]!.id;
    }
    console.log(JSON.stringify({ ok: true, checked, format: 1, head: head ?? null }));
    return 0;
  }
  const r = await verifyAuditChainUnchecked(db);
  console.log(JSON.stringify({ ...r, head: head ?? null }));
  return r.ok ? 0 : 1;
}

process.exitCode = await main(process.argv.slice(2));
