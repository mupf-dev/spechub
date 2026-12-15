import { Kysely, PostgresDialect } from 'kysely';
import { Migrator, type Migration, type MigrationProvider } from 'kysely/migration';
import pg from 'pg';
import type { Database } from './types.ts';
import * as m0001 from './migrations/0001_init.ts';
import * as m0002 from './migrations/0002_decisions_search_refs.ts';
import * as m0003 from './migrations/0003_review_comments_questions.ts';
import * as m0004 from './migrations/0004_plans_tasks.ts';
import * as m0005 from './migrations/0005_solo_mode.ts';
import * as m0006 from './migrations/0006_agents_tokens.ts';
import * as m0007 from './migrations/0007_outbox_webhooks.ts';
import * as m0008 from './migrations/0008_chat_decisions.ts';
import * as m0009 from './migrations/0009_local_accounts.ts';
import * as m0010 from './migrations/0010_user_api_keys.ts';
import * as m0011 from './migrations/0011_catalogs.ts';
import * as m0012 from './migrations/0012_compliance.ts';
import * as m0013 from './migrations/0013_working_agreement.ts';
import * as m0014 from './migrations/0014_mfa.ts';
import * as m0015 from './migrations/0015_sessions_security.ts';
import * as m0016 from './migrations/0016_person_keys.ts';

export type Db = Kysely<Database>;

// Return bigint/int8 (audit ids) as strings; keep dates as Date.
pg.types.setTypeParser(20, (v) => v);
// Calendar dates (deviation deadlines) stay `YYYY-MM-DD` strings, independent of the time zone.
pg.types.setTypeParser(1082, (v) => v);

export function createDb(connectionString: string, max = 10): Db {
  return new Kysely<Database>({
    dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString, max }) }),
  });
}

/** Migrations are registered explicitly so the order is reviewable in one place. */
const migrations: Record<string, Migration> = {
  '0001_init': m0001,
  '0002_decisions_search_refs': m0002,
  '0003_review_comments_questions': m0003,
  '0004_plans_tasks': m0004,
  '0005_solo_mode': m0005,
  '0006_agents_tokens': m0006,
  '0007_outbox_webhooks': m0007,
  '0008_chat_decisions': m0008,
  '0009_local_accounts': m0009,
  '0010_user_api_keys': m0010,
  '0011_catalogs': m0011,
  '0012_compliance': m0012,
  '0013_working_agreement': m0013,
  '0014_mfa': m0014,
  '0015_sessions_security': m0015,
  '0016_person_keys': m0016,
};

class StaticProvider implements MigrationProvider {
  async getMigrations(): Promise<Record<string, Migration>> {
    return migrations;
  }
}

export async function migrateToLatest(db: Db): Promise<string[]> {
  const migrator = new Migrator({ db, provider: new StaticProvider() });
  const { error, results } = await migrator.migrateToLatest();
  if (error) throw error;
  return (results ?? []).filter((r) => r.status === 'Success').map((r) => r.migrationName);
}

/** Applies migrations up to and including `name` (tests of data conversions). */
export async function migrateTo(db: Db, name: string): Promise<string[]> {
  const migrator = new Migrator({ db, provider: new StaticProvider() });
  const { error, results } = await migrator.migrateTo(name);
  if (error) throw error;
  return (results ?? []).filter((r) => r.status === 'Success').map((r) => r.migrationName);
}

export async function isReady(db: Db): Promise<boolean> {
  try {
    const migrator = new Migrator({ db, provider: new StaticProvider() });
    const list = await migrator.getMigrations();
    return list.every((m) => m.executedAt !== undefined);
  } catch {
    return false;
  }
}

export * from './roles.ts';
export type { Database } from './types.ts';
export * from './types.ts';
