import { randomBytes } from 'node:crypto';
import {
  createDb,
  getSpecTrace,
  listDecisions,
  listSpecs,
  migrateToLatest,
  type ServiceContext,
} from '@spechub/core';
import Fastify from 'fastify';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LogCapture } from './helpers.ts';
import { SAMPLE_PROJECT_KEY, seedSampleData } from '../src/seed.ts';

// The seed only runs on an empty installation, so it gets its own database.
const adminUrl = process.env.TEST_DATABASE_URL!;
const name = `spechub_seed_${Date.now()}_${randomBytes(3).toString('hex')}`;
const url = new URL(adminUrl);
url.pathname = `/${name}`;
const db = createDb(url.toString(), 2);

async function admin(statement: string) {
  const a = createDb(adminUrl, 1);
  try {
    await sql.raw(statement).execute(a);
  } finally {
    await a.destroy();
  }
}

beforeAll(async () => {
  await admin(`create database ${name}`);
  await migrateToLatest(db);
});
afterAll(async () => {
  await db.destroy();
  await admin(`drop database if exists ${name} with (force)`);
});

describe('sample data (REQ-1.25)', () => {
  it('imports the repository specs and then all decisions into SPECHUB', async () => {
    const logs = new LogCapture();
    const log = Fastify({ logger: { level: 'info', stream: logs } }).log;
    await seedSampleData(db, log);
    expect(logs.text).not.toContain('import failed');
    const owner = await db
      .selectFrom('users')
      .selectAll()
      .where('subject', '=', 'sample-data')
      .executeTakeFirstOrThrow();
    const ctx: ServiceContext = {
      db,
      actor: {
        kind: 'human',
        userId: owner.id,
        displayName: owner.display_name,
        isWorkspaceAdmin: false,
      },
    };
    const specs = await listSpecs(ctx, SAMPLE_PROJECT_KEY);
    expect(specs.map((s) => s.key)).toEqual(['SPEC-1', 'SPEC-2']);
    const decisions = await listDecisions(ctx, SAMPLE_PROJECT_KEY);
    expect(decisions).toHaveLength(25);
    expect(decisions.map((d) => d.key)).toEqual(
      Array.from({ length: 25 }, (_, i) => `ADR-${i + 1}`),
    );
    const trace = await getSpecTrace(ctx, SAMPLE_PROJECT_KEY, 'SPEC-2');
    expect(trace.decisions.map((d) => d.key)).toEqual([
      'ADR-17',
      'ADR-18',
      'ADR-19',
      'ADR-22',
      'ADR-23',
      'ADR-24',
    ]);
    // A second run is a no-op.
    await seedSampleData(db, log);
    expect(await listDecisions(ctx, SAMPLE_PROJECT_KEY)).toHaveLength(25);
  });
});
