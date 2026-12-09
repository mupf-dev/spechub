import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createProject,
  importDecision,
  importSpec,
  listMembers,
  setMember,
  upsertOidcUser,
  type Db,
  type HumanActor,
  type ServiceContext,
} from '@spechub/core';
import type { FastifyBaseLogger } from 'fastify';

export const SAMPLE_PROJECT_KEY = 'SPECHUB';
const SAMPLE_ISSUER = 'system';
const SAMPLE_SUBJECT = 'sample-data';

/** Repository docs (`docs/specs`); absent in images that do not ship the docs. */
export const DEFAULT_DOCS_DIR = fileURLToPath(new URL('../../../docs', import.meta.url));

async function sampleUser(db: Db): Promise<HumanActor> {
  const row = await upsertOidcUser(db, {
    issuer: SAMPLE_ISSUER,
    subject: SAMPLE_SUBJECT,
    email: null,
    displayName: 'SpecHub Sample',
  });
  return {
    kind: 'human',
    userId: row.id,
    displayName: row.display_name,
    isWorkspaceAdmin: row.is_workspace_admin,
  };
}

/**
 * Seeds sample data when no project exists yet: project SPECHUB with the repository's own
 * specs (`docs/specs`) and then its decisions (`docs/decisions`, which link REQ keys of those
 * specs), imported by the system user "SpecHub Sample" (REQ-1.25).
 */
export async function seedSampleData(
  db: Db,
  log: FastifyBaseLogger,
  docsDir = DEFAULT_DOCS_DIR,
): Promise<void> {
  const any = await db.selectFrom('projects').select('id').limit(1).executeTakeFirst();
  if (any) {
    log.info('sample data: projects exist, skipping');
    return;
  }
  const specsDir = join(docsDir, 'specs');
  if (!existsSync(specsDir)) {
    log.info({ specsDir }, 'sample data: docs/specs not present, skipping');
    return;
  }
  const ctx: ServiceContext = { db, actor: await sampleUser(db) };
  await createProject(ctx, {
    key: SAMPLE_PROJECT_KEY,
    name: 'SpecHub',
    description: 'Sample project: the specifications of SpecHub itself.',
  });
  const files = (await readdir(specsDir)).filter((f) => f.endsWith('.md')).sort();
  for (const f of files) {
    try {
      const s = await importSpec(
        ctx,
        SAMPLE_PROJECT_KEY,
        await readFile(join(specsDir, f), 'utf8'),
      );
      log.info({ spec: s.key }, 'sample data: spec imported');
    } catch (err) {
      log.warn(
        { file: f, code: (err as { code?: string }).code },
        'sample data: spec import failed',
      );
    }
  }
  const decisionsDir = join(docsDir, 'decisions');
  if (!existsSync(decisionsDir)) return;
  const adrs = (await readdir(decisionsDir))
    .filter((f) => f.endsWith('.md'))
    .sort((a, b) => adrNumber(a) - adrNumber(b) || a.localeCompare(b));
  for (const f of adrs) {
    try {
      const d = await importDecision(
        ctx,
        SAMPLE_PROJECT_KEY,
        await readFile(join(decisionsDir, f), 'utf8'),
      );
      log.info({ decision: d.key }, 'sample data: decision imported');
    } catch (err) {
      log.warn(
        { file: f, code: (err as { code?: string }).code },
        'sample data: decision import failed',
      );
    }
  }
}

const adrNumber = (file: string) => Number(/^ADR-(\d+)/.exec(file)?.[1] ?? Number.MAX_SAFE_INTEGER);

/**
 * Dev-only convenience (DEV_LOGIN=true): every dev-login user becomes maintainer of the
 * sample project so the sample data is visible and reviewable. Never active with OIDC only.
 */
export async function grantSampleAccess(db: Db, userId: string): Promise<void> {
  const project = await db
    .selectFrom('projects')
    .select('id')
    .where('key', '=', SAMPLE_PROJECT_KEY)
    .executeTakeFirst();
  if (!project) return;
  const owner = await db
    .selectFrom('users')
    .select('id')
    .where('issuer', '=', SAMPLE_ISSUER)
    .where('subject', '=', SAMPLE_SUBJECT)
    .executeTakeFirst();
  if (!owner || owner.id === userId) return;
  const ctx: ServiceContext = {
    db,
    actor: {
      kind: 'human',
      userId: owner.id,
      displayName: 'SpecHub Sample',
      isWorkspaceAdmin: false,
    },
  };
  const members = await listMembers(ctx, SAMPLE_PROJECT_KEY);
  if (members.some((m) => m.userId === userId)) return;
  await setMember(ctx, SAMPLE_PROJECT_KEY, userId, 'maintainer');
}
