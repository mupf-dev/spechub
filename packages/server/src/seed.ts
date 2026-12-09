import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  addComment,
  addTaskEvidence,
  answerQuestion,
  approveRevision,
  askQuestion,
  claimTask,
  createAgent,
  createDecisionFromQuestion,
  createDraft,
  createPlan,
  createProject,
  createTask,
  getSpec,
  importDecision,
  importSpec,
  listMembers,
  proposeDecision,
  rejectDecision,
  resolveThread,
  setMember,
  submitRevision,
  updateTask,
  upsertOidcUser,
  type Db,
  type HumanActor,
  type ServiceContext,
  type TaskStatus,
  type TaskView,
} from '@spechub/core';
import type { FastifyBaseLogger } from 'fastify';

export const SAMPLE_PROJECT_KEY = 'SPECHUB';
const SAMPLE_ISSUER = 'system';
const SAMPLE_SUBJECT = 'sample-data';
const SAMPLE_MAINTAINER_SUBJECT = 'sample-maintainer';
export const SAMPLE_AGENT_NAME = 'Sample Agent';

/** Repository docs (`docs/specs`); absent in images that do not ship the docs. */
export const DEFAULT_DOCS_DIR = fileURLToPath(new URL('../../../docs', import.meta.url));

async function sampleUser(
  db: Db,
  subject = SAMPLE_SUBJECT,
  displayName = 'SpecHub Sample',
): Promise<HumanActor> {
  const row = await upsertOidcUser(db, {
    issuer: SAMPLE_ISSUER,
    subject,
    email: null,
    displayName,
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
 * specs), imported by the system user "SpecHub Sample" (REQ-1.25). On top of that a
 * traceability demo on SPEC-1 (see `seedTraceabilityDemo`), so the UI shows the product.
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
  const imported = new Set<string>();
  for (const f of files) {
    try {
      const s = await importSpec(
        ctx,
        SAMPLE_PROJECT_KEY,
        await readFile(join(specsDir, f), 'utf8'),
      );
      imported.add(s.key);
      log.info({ spec: s.key }, 'sample data: spec imported');
    } catch (err) {
      log.warn(
        { file: f, code: (err as { code?: string }).code },
        'sample data: spec import failed',
      );
    }
  }
  const decisionsDir = join(docsDir, 'decisions');
  if (existsSync(decisionsDir)) await importDecisions(ctx, log, decisionsDir);
  // The demo builds on the imported SPEC-1 (and comes after the ADRs, so its ADRs get the next
  // numbers). Imported files stay as they are; the demo only adds revisions and objects.
  if (!imported.has('SPEC-1')) return;
  try {
    await seedTraceabilityDemo(db, ctx);
    log.info('sample data: traceability demo seeded');
  } catch (err) {
    log.warn(
      { code: (err as { code?: string }).code, message: (err as Error).message },
      'sample data: traceability demo failed',
    );
  }
}

async function importDecisions(
  ctx: ServiceContext,
  log: FastifyBaseLogger,
  decisionsDir: string,
): Promise<void> {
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

const EXAMPLE = 'https://example.com/spechub';

type DemoTask = {
  title: string;
  description: string;
  requirements: string[];
  criteria?: string[];
  dependsOn?: number[];
};

/**
 * Plan PLAN-1 on SPEC-1 revision 1: eight tasks covering most requirements. REQ-1.23,
 * REQ-1.24, REQ-1.26 and REQ-1.27 stay uncovered; only task 5 links REQ-1.12, which revision 2
 * changes, so exactly that task becomes stale.
 */
const DEMO_TASKS: DemoTask[] = [
  {
    title: 'Domain model: projects, specs, requirements, criteria',
    description: 'Tables, stable keys and counters for specs, requirements and criteria.',
    requirements: ['REQ-1.1', 'REQ-1.2', 'REQ-1.3', 'REQ-1.4'],
    criteria: ['AC-1.3.1', 'AC-1.4.1'],
  },
  {
    title: 'Revision workflow, diff and Markdown import/export',
    description: 'Draft → In Review → Approved → Superseded, section diff, ADR-1 round trip.',
    requirements: ['REQ-1.5', 'REQ-1.6', 'REQ-1.22'],
    dependsOn: [1],
  },
  {
    title: 'Decisions with links and scope',
    description: 'ADR numbering, statuses, links to specs and requirements.',
    requirements: ['REQ-1.7', 'REQ-1.8'],
    criteria: ['AC-1.8.1', 'AC-1.8.2'],
    dependsOn: [1],
  },
  {
    title: 'Plans, tasks and evidence',
    description: 'Plans on approved revisions; tasks with links, dependencies and evidence.',
    requirements: ['REQ-1.9', 'REQ-1.10'],
    criteria: ['AC-1.10.1', 'AC-1.10.2'],
    dependsOn: [2],
  },
  {
    title: 'Stale marking and coverage view',
    description: 'Mark plans and tasks stale on approval; coverage per approved revision.',
    requirements: ['REQ-1.11', 'REQ-1.12'],
    criteria: ['AC-1.11.1', 'AC-1.12.1'],
    dependsOn: [4],
  },
  {
    title: 'Reviews, comments, questions and approval rules',
    description: 'Review requests, anchored comments, questions, approval gate, solo mode.',
    requirements: ['REQ-1.13', 'REQ-1.14', 'REQ-1.15', 'REQ-1.28'],
    dependsOn: [2],
  },
  {
    title: 'Sign-in, agent identities and audit log',
    description: 'OIDC, roles, agent tokens with scopes, immutable audit log, operations.',
    requirements: ['REQ-1.16', 'REQ-1.17', 'REQ-1.18', 'REQ-1.25'],
  },
  {
    title: 'REST API, MCP server and context bundle',
    description: 'Versioned REST API with OpenAPI, MCP tools, context bundles, chat decisions.',
    requirements: ['REQ-1.19', 'REQ-1.20', 'REQ-1.21', 'REQ-1.29'],
    dependsOn: [7],
  },
];

type DemoEvidence = { type: 'pr' | 'commit' | 'test_run'; url: string; label: string };

/**
 * Traceability demo on SPEC-1 (only on a fresh sample project), written through the core
 * services so the audit log tells the same story: revision 1 approved, PLAN-1 with tasks,
 * evidence and dependencies, revision 2 (changed REQ-1.12, one task stale) approved, revision 3
 * in review with comments, two questions (one answered with an ADR follow-up, one open and
 * blocking), a proposed and a rejected ADR and the agent identity "Sample Agent" (no token).
 * A second system user "Sample Maintainer" approves: the project stays in team mode, where
 * authors may not approve their own revisions.
 */
async function seedTraceabilityDemo(db: Db, owner: ServiceContext): Promise<void> {
  const K = SAMPLE_PROJECT_KEY;
  const S = 'SPEC-1';
  const maintActor = await sampleUser(db, SAMPLE_MAINTAINER_SUBJECT, 'Sample Maintainer');
  const maint: ServiceContext = { db, actor: maintActor };
  const ownerId = (owner.actor as HumanActor).userId;
  await setMember(owner, K, maintActor.userId, 'maintainer');

  /** The author submits, the sample maintainer approves. */
  const approve = async (author: ServiceContext, revision: number) => {
    const v = await getSpec(author, K, S, { revision });
    const sub = await submitRevision(author, K, S, revision, v.revision.version);
    return approveRevision(maint, K, S, revision, sub.revision.version);
  };
  // Revision 1 (imported from docs/specs) is reviewed and approved.
  const rev1 = await approve(owner, 1);

  // PLAN-1 against revision 1.
  const plan = await createPlan(owner, K, {
    spec: S,
    title: 'SpecHub MVP',
    approach:
      'Domain model and revision workflow first, then decisions and plans, then reviews, ' +
      'agents and the API surface. Every task links the requirements it implements.',
  });
  const tasks: TaskView[] = [];
  for (const t of DEMO_TASKS) {
    tasks.push(
      await createTask(owner, K, plan.key, {
        title: t.title,
        description: t.description,
        requirements: t.requirements,
        criteria: t.criteria ?? [],
        dependsOn: (t.dependsOn ?? []).map((n) => tasks[n - 1]!.key),
      }),
    );
  }
  const task = (n: number) => tasks[n - 1]!.key;
  const work = async (
    who: ServiceContext,
    n: number,
    evidence: DemoEvidence | null,
    status: TaskStatus,
  ) => {
    let t = await claimTask(who, K, task(n));
    if (evidence) t = await addTaskEvidence(who, K, task(n), evidence);
    if (status !== 'in_progress') t = await updateTask(who, K, task(n), { status }, t.version);
    return t;
  };
  await work(maint, 1, { type: 'pr', url: `${EXAMPLE}/pull/12`, label: 'PR #12' }, 'done');
  await work(
    owner,
    2,
    { type: 'commit', url: `${EXAMPLE}/commit/4f2c9e1`, label: 'Revision workflow' },
    'done',
  );
  await work(
    maint,
    3,
    { type: 'test_run', url: `${EXAMPLE}/actions/runs/1042`, label: 'Test run 1042' },
    'in_review',
  );
  await work(owner, 4, null, 'in_progress');
  await updateTask(
    owner,
    K,
    task(6),
    {
      status: 'blocked',
      notes: 'Waiting for the open question on search ranking (REQ-1.23).',
    },
    tasks[5]!.version,
  );

  // Revision 2 changes REQ-1.12, so the task linking it (task 5) becomes stale.
  const req12 = rev1.content.requirements.find((r) => r.key === 'REQ-1.12')!;
  const rev2 = await createDraft(owner, K, S, {
    edits: [
      {
        op: 'update_requirement',
        key: 'REQ-1.12',
        text: `${req12.text}\n\nThe view can be filtered by priority and by task status.`,
      },
    ],
  });
  const rev2Approved = await approve(owner, rev2.revision.number);

  // Revision 3: a small change, submitted with a review request to the sample owner.
  const req23 = rev2Approved.content.requirements.find((r) => r.key === 'REQ-1.23')!;
  const rev3 = await createDraft(maint, K, S, {
    edits: [
      {
        op: 'update_requirement',
        key: 'REQ-1.23',
        text: `${req23.text} Results are ranked by relevance.`,
      },
    ],
  });
  const r3 = rev3.revision.number;
  await submitRevision(maint, K, S, r3, rev3.revision.version, { reviewers: [ownerId] });

  // Anchored comments on revision 3: one thread resolved, one open.
  const c1 = await addComment(owner, K, S, r3, {
    anchor: { kind: 'requirement', key: 'REQ-1.23' },
    body: 'Relevance compared to what? Please name the ranking function.',
  });
  await addComment(maint, K, S, r3, {
    parentId: c1.id,
    body: 'PostgreSQL `ts_rank` over the weighted search vector; the exact function is an open question.',
  });
  await resolveThread(owner, K, c1.threadId, true);
  await addComment(owner, K, S, r3, {
    anchor: { kind: 'criterion', key: 'AC-1.23.1' },
    body: 'Should this criterion also state the expected order of results?',
  });

  // Questions: one answered with an ADR draft as follow-up, one open and blocking.
  const q1 = await askQuestion(
    maint,
    K,
    { spec: S, anchor: { kind: 'requirement', key: 'REQ-1.8' } },
    {
      text: 'Do spec-scoped decisions also appear on other specs that link one of their requirements?',
      blocking: false,
    },
  );
  await answerQuestion(
    owner,
    K,
    q1.id,
    'Yes: a decision shows up wherever one of its linked requirements is shown. Record this as an ADR.',
    q1.version,
  );
  await createDecisionFromQuestion(owner, K, q1.id);
  await askQuestion(
    owner,
    K,
    { spec: S, anchor: { kind: 'requirement', key: 'REQ-1.23' } },
    {
      text: 'Which ranking function does full-text search use: `ts_rank` or `ts_rank_cd`?',
      blocking: true,
    },
  );

  // A proposed ADR linked to a requirement, and a rejected one.
  await proposeDecision(maint, K, {
    title: 'Coverage counts a requirement as evidenced only when all its tasks have evidence',
    scope: 'spec',
    context:
      'The coverage view (REQ-1.12) distinguishes covered, done and evidenced requirements. ' +
      'With several tasks per requirement it is unclear when a requirement counts as evidenced.',
    options: [
      {
        name: 'All linked tasks done with evidence',
        description: 'Strict: one task without evidence keeps the requirement at "done".',
        pros: ['Matches what an auditor expects'],
        cons: ['A single forgotten evidence link lowers the coverage'],
      },
      {
        name: 'At least one task with evidence',
        description: 'Lenient: one evidenced task is enough.',
        pros: ['Simple to explain'],
        cons: ['Hides unfinished work'],
      },
    ],
    decision: 'All linked tasks must be done and backed by evidence.',
    consequences: 'Coverage numbers drop until every linked task has evidence.',
    specs: [S],
    requirements: ['REQ-1.12'],
  });
  const rejected = await proposeDecision(owner, K, {
    title: 'Store spec content as one Markdown blob per revision',
    scope: 'spec',
    context: 'Simpler storage than individual requirement and criterion rows.',
    decision: 'Keep the Markdown file as the only storage format.',
    consequences: 'Requirements lose stable row identities; links need text parsing.',
    specs: [S],
    requirements: ['REQ-1.3'],
  });
  await rejectDecision(
    maint,
    K,
    rejected.key,
    rejected.version,
    'Requirements must stay individual objects with stable IDs (REQ-1.3, ADR-7).',
  );

  // Agent identity with scope `propose` in the sample project; no token is created.
  await createAgent(owner, {
    name: SAMPLE_AGENT_NAME,
    description: 'Example agent identity; create a token for it to connect an agent.',
    project: K,
    scope: 'propose',
  });
}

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
