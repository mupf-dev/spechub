import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  createDb,
  exportDecision,
  exportSpec,
  getCoverage,
  getProject,
  getSpecTrace,
  listAgents,
  listComments,
  listDecisions,
  listQuestions,
  listRevisions,
  listSpecs,
  listTasks,
  getTask,
  migrateToLatest,
  type ServiceContext,
} from '@spechub/core';
import Fastify from 'fastify';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LogCapture } from './helpers.ts';
import { DEFAULT_DOCS_DIR, SAMPLE_PROJECT_KEY, seedSampleData } from '../src/seed.ts';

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

const docsFiles = (sub: string) =>
  readdirSync(join(DEFAULT_DOCS_DIR, sub))
    .filter((f) => f.endsWith('.md'))
    .map((f) => ({
      key: /^((?:SPEC|ADR)-\d+)/.exec(f)![1]!,
      text: readFileSync(join(DEFAULT_DOCS_DIR, sub, f), 'utf8'),
    }));

/** Front matter lines that the approval of an imported draft revision changes. */
const APPROVAL_LINES = /^(status|approved_at|approved_by): .*$/gm;
const approvalLines = (md: string) => md.match(APPROVAL_LINES) ?? [];

describe('sample data (REQ-1.25)', () => {
  let ctx: ServiceContext;

  it('imports the repository specs and then all decisions into SPECHUB', async () => {
    const logs = new LogCapture();
    const log = Fastify({ logger: { level: 'info', stream: logs } }).log;
    await seedSampleData(db, log);
    expect(logs.text).not.toContain('failed');
    expect(logs.text).toContain('traceability demo seeded');
    const owner = await db
      .selectFrom('users')
      .selectAll()
      .where('subject', '=', 'sample-data')
      .executeTakeFirstOrThrow();
    ctx = {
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
    expect(decisions.map((d) => d.key)).toEqual(
      Array.from({ length: 29 }, (_, i) => `ADR-${i + 1}`),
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
    expect(await listDecisions(ctx, SAMPLE_PROJECT_KEY)).toHaveLength(29);
    expect(await listTasks(ctx, SAMPLE_PROJECT_KEY)).toHaveLength(8);
  });

  it('exports the imported files byte-identically', async () => {
    for (const f of docsFiles('decisions')) {
      expect((await exportDecision(ctx, SAMPLE_PROJECT_KEY, f.key)).markdown, f.key).toBe(f.text);
    }
    for (const f of docsFiles('specs')) {
      const out = (await exportSpec(ctx, SAMPLE_PROJECT_KEY, f.key, 1)).markdown;
      if (f.key !== 'SPEC-1') {
        expect(out, f.key).toBe(f.text);
        continue;
      }
      // SPEC-1 revision 1 was approved (and superseded) by the demo: only status and approval
      // lines of the front matter differ; every other byte equals the docs file.
      expect(approvalLines(out)).toEqual([
        'status: Superseded',
        expect.stringMatching(/^approved_at: \S+/),
        'approved_by: [Sample Maintainer]',
      ]);
      const docLines = approvalLines(f.text);
      let i = 0;
      expect(out.replace(APPROVAL_LINES, () => docLines[i++]!)).toBe(f.text);
    }
  });

  it('shows traceability on SPEC-1: revisions, coverage, stale task, questions, evidence', async () => {
    const K = SAMPLE_PROJECT_KEY;
    expect((await getProject(ctx, K)).approvalMode).toBe('team');
    expect(
      (await listRevisions(ctx, K, 'SPEC-1')).map((r) => [r.number, r.status, r.basedOn]),
    ).toEqual([
      [1, 'superseded', null],
      [2, 'approved', 1],
      [3, 'in_review', 2],
    ]);

    const coverage = await getCoverage(ctx, K, 'SPEC-1');
    expect(coverage.revision).toBe(2);
    const uncovered = coverage.requirements.filter((r) => r.status === 'uncovered');
    expect(uncovered.map((r) => r.key)).toEqual([
      'REQ-1.23',
      'REQ-1.24',
      'REQ-1.26',
      'REQ-1.27',
      'REQ-1.30',
      'REQ-1.31',
      'REQ-1.32',
      'REQ-1.33',
      'REQ-1.34',
      'REQ-1.35',
      'REQ-1.36',
      'REQ-1.37',
      'REQ-1.38',
      'REQ-1.39',
    ]);
    expect(coverage.summary.requirements.total).toBe(39);
    expect(coverage.summary.requirements.uncovered).toBe(14);
    expect(coverage.summary.requirements.evidenced).toBeGreaterThan(0);

    const tasks = await listTasks(ctx, K, { plan: 'PLAN-1' });
    expect(tasks).toHaveLength(8);
    const full = await Promise.all(tasks.map((t) => getTask(ctx, K, t.key)));
    expect(full.filter((t) => t.stale).map((t) => t.key)).toEqual(['TASK-5']);
    expect(full.find((t) => t.key === 'TASK-5')!.staleChanges.map((c) => c.key)).toContain(
      'REQ-1.12',
    );
    expect(new Set(full.map((t) => t.status))).toEqual(
      new Set(['done', 'in_review', 'in_progress', 'blocked', 'todo']),
    );
    const evidence = full.flatMap((t) => t.evidence);
    expect(evidence).toHaveLength(3);
    expect(evidence.map((e) => e.type).sort()).toEqual(['commit', 'pr', 'test_run']);
    expect(evidence.every((e) => e.url.startsWith('https://example.com/'))).toBe(true);
    expect(full.filter((t) => t.dependsOn.length > 0).length).toBeGreaterThanOrEqual(3);

    const questions = await listQuestions(ctx, K, { spec: 'SPEC-1' });
    expect(questions).toHaveLength(2);
    const answered = questions.find((q) => q.status === 'answered')!;
    expect(answered.followUps).toEqual([{ type: 'decision', key: 'ADR-27' }]);
    const blocking = questions.filter((q) => q.status === 'open' && q.blocking);
    expect(blocking).toHaveLength(1);

    const threads = await listComments(ctx, K, 'SPEC-1', 3, { includeResolved: true });
    expect(threads).toHaveLength(2);
    expect(threads.filter((t) => t.resolved).length).toBe(1);

    const decisions = await listDecisions(ctx, K);
    const byKey = new Map(decisions.map((d) => [d.key, d]));
    expect(byKey.get('ADR-27')!.status).toBe('proposed');
    expect(byKey.get('ADR-28')!.status).toBe('proposed');
    expect(byKey.get('ADR-29')!.status).toBe('rejected');
    expect(decisions.filter((d) => d.number <= 26).every((d) => d.status === 'accepted')).toBe(
      true,
    );

    const agents = await listAgents(ctx);
    expect(agents.map((a) => a.name)).toEqual(['Sample Agent']);
    expect(agents[0]!.scopes).toEqual([expect.objectContaining({ project: K, scope: 'propose' })]);
  });
});
