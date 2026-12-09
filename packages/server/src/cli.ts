import { parseArgs } from 'node:util';
import {
  ConfigError,
  createAdminAccount,
  createDb,
  DomainError,
  loadConfig,
  migrateToLatest,
} from '@spechub/core';

/**
 * Operator commands (ADR-25). Reads the same environment as the server (DATABASE_URL,
 * PUBLIC_URL).
 *
 *   node packages/server/src/cli.ts create-admin --email <e-mail> --name <name>
 *
 * Creates a local workspace admin (or makes the existing local or dev-login user with that
 * e-mail admin) and prints a one-time link to set the password (valid 72 h).
 */
const USAGE = 'usage: node packages/server/src/cli.ts create-admin --email <e-mail> --name <name>';

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  if (command !== 'create-admin') {
    console.error(USAGE);
    return 2;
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
  let config;
  try {
    config = loadConfig();
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(err.message);
      return 1;
    }
    throw err;
  }
  const db = createDb(config.DATABASE_URL, 1);
  try {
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

process.exitCode = await main(process.argv.slice(2));
