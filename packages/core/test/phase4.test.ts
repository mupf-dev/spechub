import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AgentActor } from '../src/actor.ts';
import { setAgentScopeResolver } from '../src/context.ts';
import { getObjectHistory } from '../src/services/audit-log.ts';
import { proposeDecision } from '../src/services/decisions.ts';
import {
  addExternalRef,
  listExternalRefs,
  removeExternalRef,
} from '../src/services/external-refs.ts';
import {
  addTaskEvidence,
  claimTask,
  createPlan,
  createTask,
  deleteTask,
  getCoverage,
  getPlan,
  getTask,
  getTaskTrace,
  listPlans,
  listTasks,
  rebasePlan,
  rebaseTask,
  removeTaskEvidence,
  updatePlan,
  updateTask,
  type TaskView,
} from '../src/services/plans.ts';
import { askQuestion, listQuestions } from '../src/services/questions.ts';
import { search } from '../src/services/search.ts';
import {
  approveRevision,
  createDraft,
  createSpec,
  submitRevision,
  type SpecContentInput,
} from '../src/services/specs.ts';
import { getRequirementTrace } from '../src/services/trace.ts';
import { auditOf, ctx, expectCode, makeAgent, makeTeam, type Team } from './helpers.ts';

const agents = new Set<string>();
function proposeAgent(name = 'claude'): AgentActor {
  const a = makeAgent(name);
  agents.add(a.agentId);
  return a;
}
beforeAll(() => {
  setAgentScopeResolver(async (_db, agent) => (agents.has(agent.agentId) ? 'propose' : undefined));
});
afterAll(() => setAgentScopeResolver(null));

let t: Team;
const S = 'SPEC-1';

/** Revision content with stable numbers: REQ-1.1 (AC-1.1.1), REQ-1.2, REQ-1.3 (AC-1.3.1). */
function content(
  over: { r1?: string; r2?: string; r2priority?: 'must' | 'should'; drop3?: boolean } = {},
): SpecContentInput {
  return {
    goals: 'Sell things',
    requirements: [
      {
        number: 1,
        priority: 'must',
        text: over.r1 ?? 'Pay by card',
        criteria: [{ number: 1, text: 'Given a card' }],
      },
      { number: 2, priority: over.r2priority ?? 'must', text: over.r2 ?? 'Pay by invoice' },
      ...(over.drop3
        ? []
        : [
            {
              number: 3,
              priority: 'should' as const,
              text: 'Refunds',
              criteria: [{ number: 1, text: 'Given a refund' }],
            },
          ]),
    ],
  };
}

/** Creates, submits and approves the next revision; returns the audit entries of the approval. */
async function approveNext(c: SpecContentInput) {
  const d = await createDraft(ctx(t.contributor), t.key, S, { content: c });
  const n = d.revision.number;
  await submitRevision(ctx(t.contributor), t.key, S, n, 1);
  const { entries, error } = await auditOf(() =>
    approveRevision(ctx(t.maintainer), t.key, S, n, 2),
  );
  if (error) throw error;
  return entries;
}

/** Team with SPEC-1 revision 1 approved. */
beforeEach(async () => {
  t = await makeTeam();
  const { requirements, goals } = content();
  await createSpec(ctx(t.contributor), t.key, {
    title: 'Checkout',
    content: {
      goals,
      requirements: requirements!.map((r) => ({
        priority: r.priority,
        text: r.text,
        criteria: (r.criteria ?? []).map((a) => ({ text: a.text })),
      })),
    },
  });
  await submitRevision(ctx(t.contributor), t.key, S, 1, 1);
  await approveRevision(ctx(t.maintainer), t.key, S, 1, 2);
});

async function plan(title = 'Build checkout') {
  return createPlan(ctx(t.contributor), t.key, { spec: S, title, approach: 'Do it.' });
}

async function task(planKey: string, input: Parameters<typeof createTask>[3]) {
  return createTask(ctx(t.contributor), t.key, planKey, input);
}

async function setStatus(v: TaskView, status: TaskView['status'], actor = t.contributor) {
  return updateTask(ctx(actor), t.key, v.key, { status }, v.version);
}

describe('plans (REQ-1.9)', () => {
  it('AC-1.9.1: a plan for a draft revision is rejected', async () => {
    await createSpec(ctx(t.contributor), t.key, { title: 'Draft only' });
    await expectCode(
      createPlan(ctx(t.contributor), t.key, { spec: 'SPEC-2', title: 'x' }),
      'INVALID_TRANSITION',
    );
    await createDraft(ctx(t.contributor), t.key, S);
    const err = await createPlan(ctx(t.contributor), t.key, {
      spec: S,
      revision: 2,
      title: 'x',
    }).catch((e) => e);
    expect(err).toMatchObject({ code: 'INVALID_TRANSITION', hint: expect.stringContaining('1') });
    await expectCode(
      createPlan(ctx(t.contributor), t.key, { spec: S, revision: 9, title: 'x' }),
      'NOT_FOUND',
    );
  });

  it('creates plans bound to the latest approved revision; one audit entry; edit with versions', async () => {
    const { entries, error } = await auditOf(() => plan());
    expect(error).toBeUndefined();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      action: 'plan.created',
      object_type: 'plan',
      object_id: `${t.key}/PLAN-1`,
    });
    const p = await getPlan(ctx(t.reader), t.key, 'PLAN-1');
    expect(p).toMatchObject({
      key: 'PLAN-1',
      spec: S,
      revision: 1,
      latestApprovedRevision: 1,
      title: 'Build checkout',
      approach: 'Do it.',
      stale: false,
      staleSince: null,
      version: 1,
      tasks: [],
    });
    const p2 = await plan('Second plan');
    expect(p2.key).toBe('PLAN-2');
    await expectCode(
      updatePlan(ctx(t.contributor), t.key, 'PLAN-1', { title: 'New' }, undefined),
      'PRECONDITION_REQUIRED',
    );
    await expectCode(
      updatePlan(ctx(t.contributor), t.key, 'PLAN-1', { title: 'New' }, 7),
      'VERSION_MISMATCH',
    );
    const u = await auditOf(() =>
      updatePlan(ctx(t.contributor), t.key, 'PLAN-1', { approach: 'Better.' }, 1),
    );
    expect(u.entries.map((e) => e.action)).toEqual(['plan.updated']);
    expect(await getPlan(ctx(t.reader), t.key, 'PLAN-1')).toMatchObject({
      approach: 'Better.',
      version: 2,
    });
    const listed = await listPlans(ctx(t.reader), t.key, { spec: S });
    expect(listed.map((x) => x.key)).toEqual(['PLAN-1', 'PLAN-2']);
    expect(await listPlans(ctx(t.reader), t.key, { stale: true })).toEqual([]);
  });

  it('readers and agents cannot create or edit plans', async () => {
    await expectCode(createPlan(ctx(t.reader), t.key, { spec: S, title: 'x' }), 'FORBIDDEN');
    const err = await createPlan(ctx(proposeAgent()), t.key, { spec: S, title: 'x' }).catch(
      (e) => e,
    );
    expect(err).toMatchObject({ code: 'FORBIDDEN', hint: expect.any(String) });
    await plan();
    await expectCode(updatePlan(ctx(t.reader), t.key, 'PLAN-1', { title: 'x' }, 1), 'FORBIDDEN');
    await expectCode(getPlan(ctx(t.outsider), t.key, 'PLAN-1'), 'NOT_FOUND');
  });
});

describe('tasks (REQ-1.10)', () => {
  it('validates links against the plan revision; a criterion adds its requirement', async () => {
    const p = await plan();
    const a = await task(p.key, {
      title: 'Card payments',
      description: 'Use the PSP.',
      criteria: ['AC-1.1.1'],
    });
    expect(a).toMatchObject({
      key: 'TASK-1',
      plan: 'PLAN-1',
      spec: S,
      revision: 1,
      requirements: ['REQ-1.1'],
      criteria: ['AC-1.1.1'],
      dependsOn: [],
      dependents: [],
      status: 'todo',
      assignee: null,
      notes: '',
      evidence: [],
      stale: false,
      staleChanges: [],
      version: 1,
    });
    const err = await task(p.key, {
      title: 'x',
      requirements: ['REQ-1.9'],
      criteria: ['AC-1.2.1'],
    }).catch((e) => e);
    expect(err).toMatchObject({
      code: 'VALIDATION_FAILED',
      details: { missing: ['REQ-1.9', 'AC-1.2.1'] },
    });
    await expectCode(task(p.key, { title: 'x', requirements: ['REQ-2.1'] }), 'VALIDATION_FAILED');
    await expectCode(task(p.key, { title: 'x', dependsOn: ['TASK-99'] }), 'VALIDATION_FAILED');
    // Dependencies only within the same plan.
    const other = await plan('Other');
    await expectCode(task(other.key, { title: 'x', dependsOn: [a.key] }), 'VALIDATION_FAILED');
    const b = await task(p.key, {
      title: 'Invoices',
      requirements: ['REQ-1.2'],
      dependsOn: [a.key],
    });
    expect(b).toMatchObject({ key: 'TASK-2', dependsOn: ['TASK-1'] });
    expect((await getTask(ctx(t.reader), t.key, a.key)).dependents).toEqual(['TASK-2']);
    expect((await getPlan(ctx(t.reader), t.key, p.key)).tasks.map((x) => x.key)).toEqual([
      'TASK-1',
      'TASK-2',
    ]);
  });

  it('AC-1.10.1: a dependency from B back to A is rejected as a cycle', async () => {
    const p = await plan();
    const b = await task(p.key, { title: 'B' });
    const a = await task(p.key, { title: 'A', dependsOn: [b.key] });
    const err = await updateTask(ctx(t.contributor), t.key, b.key, { dependsOn: [a.key] }, 1).catch(
      (e) => e,
    );
    expect(err).toMatchObject({
      code: 'VALIDATION_FAILED',
      details: { cycle: ['TASK-1', 'TASK-2', 'TASK-1'] },
    });
    expect(err.message).toContain('TASK-1 → TASK-2 → TASK-1');
    const c = await task(p.key, { title: 'C', dependsOn: [a.key] });
    await expectCode(
      updateTask(ctx(t.contributor), t.key, b.key, { dependsOn: [c.key] }, 1),
      'VALIDATION_FAILED',
    );
    await expectCode(
      updateTask(ctx(t.contributor), t.key, b.key, { dependsOn: [b.key] }, 1),
      'VALIDATION_FAILED',
    );
    expect((await getTask(ctx(t.reader), t.key, b.key)).dependsOn).toEqual([]);
  });

  it('AC-1.10.2: evidence with an invalid URL is rejected', async () => {
    const p = await plan();
    const a = await task(p.key, { title: 'A' });
    for (const url of ['not a url', 'ftp://example.com/x', 'javascript:alert(1)', '/relative']) {
      await expectCode(
        addTaskEvidence(ctx(t.contributor), t.key, a.key, { type: 'pr', url }),
        'VALIDATION_FAILED',
      );
    }
    await expectCode(
      addTaskEvidence(ctx(t.contributor), t.key, a.key, {
        type: 'video' as 'pr',
        url: 'https://x.test',
      }),
      'VALIDATION_FAILED',
    );
    const { entries, error } = await auditOf(() =>
      addTaskEvidence(ctx(t.contributor), t.key, a.key, {
        type: 'pr',
        url: 'https://git.example/pr/1',
        label: 'PR 1',
      }),
    );
    expect(error).toBeUndefined();
    expect(entries.map((e) => [e.action, e.object_id])).toEqual([
      ['task.evidence_added', `${t.key}/TASK-1`],
    ]);
    const v = await getTask(ctx(t.reader), t.key, a.key);
    expect(v.evidence).toEqual([
      {
        id: expect.any(String),
        type: 'pr',
        url: 'https://git.example/pr/1',
        label: 'PR 1',
        addedBy: 'Carl',
        addedByKind: 'human',
        addedAt: expect.any(String),
      },
    ]);
    expect(v.version).toBe(2);
    const r = await auditOf(() =>
      removeTaskEvidence(ctx(t.contributor), t.key, a.key, v.evidence[0]!.id),
    );
    expect(r.entries.map((e) => e.action)).toEqual(['task.evidence_removed']);
    expect((await getTask(ctx(t.reader), t.key, a.key)).evidence).toEqual([]);
  });

  it('a task whose dependencies are not done cannot start; blocked is allowed', async () => {
    const p = await plan();
    const a = await task(p.key, { title: 'A' });
    const b = await task(p.key, { title: 'B', dependsOn: [a.key] });
    const err = await setStatus(b, 'in_progress').catch((e) => e);
    expect(err).toMatchObject({
      code: 'INVALID_TRANSITION',
      hint: expect.stringContaining('TASK-1'),
      details: { openDependencies: ['TASK-1'] },
    });
    await expectCode(claimTask(ctx(t.contributor), t.key, b.key), 'INVALID_TRANSITION');
    const blocked = await setStatus(b, 'blocked');
    expect(blocked.status).toBe('blocked');
    let a2 = await addTaskEvidence(ctx(t.contributor), t.key, a.key, {
      type: 'commit',
      url: 'https://git.example/c/abc',
    });
    a2 = await setStatus(a2, 'done');
    expect(a2.status).toBe('done');
    expect((await setStatus(blocked, 'in_progress')).status).toBe('in_progress');
  });

  it('done requires evidence unless a maintainer forces it (audited as status change)', async () => {
    const p = await plan();
    const a = await task(p.key, { title: 'A', requirements: ['REQ-1.1'] });
    const err = await setStatus(a, 'done').catch((e) => e);
    expect(err).toMatchObject({ code: 'INVALID_TRANSITION', hint: expect.any(String) });
    await expectCode(
      updateTask(ctx(t.contributor), t.key, a.key, { status: 'done', force: true }, 1),
      'FORBIDDEN',
    );
    const { entries } = await auditOf(() =>
      updateTask(ctx(t.maintainer), t.key, a.key, { status: 'done', force: true }, 1),
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      action: 'task.status_changed',
      object_type: 'task',
      object_id: `${t.key}/TASK-1`,
      before: expect.objectContaining({ status: 'todo' }),
      after: expect.objectContaining({ status: 'done', forced: true }),
    });
    // Humans may reopen; other edits are `task.updated`.
    const done = await getTask(ctx(t.reader), t.key, a.key);
    const re = await auditOf(() => setStatus(done, 'in_review'));
    expect(re.entries.map((e) => e.action)).toEqual(['task.status_changed']);
    const n = await auditOf(() =>
      updateTask(ctx(t.contributor), t.key, a.key, { notes: 'Note' }, 3),
    );
    expect(n.entries.map((e) => e.action)).toEqual(['task.updated']);
  });

  it('assignee: project members (contributor+) or agents; filters', async () => {
    const p = await plan();
    const a = await task(p.key, { title: 'A', requirements: ['REQ-1.2'] });
    await task(p.key, { title: 'B' });
    await expectCode(
      updateTask(
        ctx(t.contributor),
        t.key,
        a.key,
        { assignee: { kind: 'human', userId: t.reader.userId } },
        1,
      ),
      'VALIDATION_FAILED',
    );
    const u = await updateTask(
      ctx(t.contributor),
      t.key,
      a.key,
      { assignee: { kind: 'human', userId: t.maintainer.userId } },
      1,
    );
    expect(u.assignee).toEqual({ kind: 'human', id: t.maintainer.userId, label: 'Maria' });
    expect(
      (await listTasks(ctx(t.maintainer), t.key, { assignee: 'me' })).map((x) => x.key),
    ).toEqual(['TASK-1']);
    expect(await listTasks(ctx(t.contributor), t.key, { assignee: 'me' })).toEqual([]);
    expect(
      (await listTasks(ctx(t.reader), t.key, { requirement: 'REQ-1.2' })).map((x) => x.key),
    ).toEqual(['TASK-1']);
    expect(
      (await listTasks(ctx(t.reader), t.key, { status: ['todo'], plan: p.key, spec: S })).map(
        (x) => x.key,
      ),
    ).toEqual(['TASK-1', 'TASK-2']);
    const bot = proposeAgent('bot');
    const g = await updateTask(
      ctx(t.contributor),
      t.key,
      a.key,
      { assignee: { kind: 'agent', agentId: bot.agentId, label: 'bot' } },
      2,
    );
    expect(g.assignee).toEqual({ kind: 'agent', id: bot.agentId, label: 'bot' });
    expect((await listTasks(ctx(bot), t.key, { assignee: 'me' })).map((x) => x.key)).toEqual([
      'TASK-1',
    ]);
  });

  it('delete: maintainer+, only todo tasks without evidence or dependents', async () => {
    const p = await plan();
    const a = await task(p.key, { title: 'A' });
    const b = await task(p.key, { title: 'B', dependsOn: [a.key] });
    await expectCode(deleteTask(ctx(t.contributor), t.key, b.key, 1), 'FORBIDDEN');
    await expectCode(deleteTask(ctx(t.maintainer), t.key, a.key, 1), 'CONFLICT');
    await expectCode(
      deleteTask(ctx(t.maintainer), t.key, b.key, undefined),
      'PRECONDITION_REQUIRED',
    );
    const blocked = await setStatus(b, 'blocked');
    await expectCode(
      deleteTask(ctx(t.maintainer), t.key, b.key, blocked.version),
      'INVALID_TRANSITION',
    );
    const todo = await setStatus(blocked, 'todo');
    const { entries } = await auditOf(() =>
      deleteTask(ctx(t.maintainer), t.key, b.key, todo.version),
    );
    expect(entries.map((e) => [e.action, e.object_id])).toEqual([
      ['task.deleted', `${t.key}/TASK-2`],
    ]);
    await expectCode(getTask(ctx(t.reader), t.key, b.key), 'NOT_FOUND');
    // Numbers are not reused.
    expect((await task(p.key, { title: 'C' })).key).toBe('TASK-3');
  });

  it('versions: 428 without and 412 with a stale expected version', async () => {
    const p = await plan();
    const a = await task(p.key, { title: 'A' });
    await expectCode(
      updateTask(ctx(t.contributor), t.key, a.key, { title: 'x' }, undefined),
      'PRECONDITION_REQUIRED',
    );
    await expectCode(
      updateTask(ctx(t.contributor), t.key, a.key, { title: 'x' }, 2),
      'VERSION_MISMATCH',
    );
    await expectCode(claimTask(ctx(t.contributor), t.key, a.key, 5), 'VERSION_MISMATCH');
    await expectCode(
      rebaseTask(ctx(t.contributor), t.key, a.key, undefined),
      'PRECONDITION_REQUIRED',
    );
    await expectCode(rebasePlan(ctx(t.contributor), t.key, p.key, 9), 'VERSION_MISMATCH');
  });
});

describe('permissions for tasks (ADR-8)', () => {
  it('agents claim, update status/notes and add evidence; no create, links or done', async () => {
    const p = await plan();
    const a = await task(p.key, { title: 'A', requirements: ['REQ-1.1'] });
    const b = await task(p.key, { title: 'B' });
    const bot = proposeAgent();
    // Not assigned yet: agents must claim first.
    await expectCode(updateTask(ctx(bot), t.key, a.key, { notes: 'x' }, 1), 'FORBIDDEN');
    const c = await auditOf(() => claimTask(ctx(bot), t.key, a.key));
    expect(c.entries.map((e) => [e.action, e.actor_kind])).toEqual([['task.claimed', 'agent']]);
    let v = await getTask(ctx(bot), t.key, a.key);
    expect(v).toMatchObject({
      status: 'in_progress',
      assignee: { kind: 'agent', id: bot.agentId, label: 'claude' },
    });
    await updateTask(ctx(bot), t.key, a.key, { notes: 'Working on it' }, v.version);
    v = await addTaskEvidence(ctx(bot), t.key, a.key, {
      type: 'test_run',
      url: 'https://ci.example/run/1',
    });
    expect(v.evidence[0]).toMatchObject({ addedBy: 'claude', addedByKind: 'agent' });
    const done = await updateTask(ctx(bot), t.key, a.key, { status: 'done' }, v.version).catch(
      (e) => e,
    );
    expect(done).toMatchObject({ code: 'FORBIDDEN', hint: expect.stringContaining('in_review') });
    v = await updateTask(ctx(bot), t.key, a.key, { status: 'in_review' }, v.version);
    expect(v).toMatchObject({ status: 'in_review', notes: 'Working on it' });
    for (const input of [
      { requirements: ['REQ-1.2'] },
      { criteria: ['AC-1.1.1'] },
      { dependsOn: [b.key] },
      { title: 'New' },
      { assignee: null },
    ]) {
      const err = await updateTask(ctx(bot), t.key, a.key, input, v.version).catch((e) => e);
      expect(err).toMatchObject({ code: 'FORBIDDEN', hint: expect.any(String) });
    }
    await expectCode(createTask(ctx(bot), t.key, p.key, { title: 'x' }), 'FORBIDDEN');
    await expectCode(deleteTask(ctx(bot), t.key, b.key, 1), 'FORBIDDEN');
    await expectCode(removeTaskEvidence(ctx(bot), t.key, a.key, v.evidence[0]!.id), 'FORBIDDEN');
    // A task claimed by a human cannot be claimed by the agent.
    await claimTask(ctx(t.contributor), t.key, b.key);
    await expectCode(claimTask(ctx(bot), t.key, b.key), 'CONFLICT');
    await expectCode(
      addTaskEvidence(ctx(bot), t.key, b.key, { type: 'pr', url: 'https://x.test/1' }),
      'FORBIDDEN',
    );
    // Agents without a scope have no access at all.
    await expectCode(claimTask(ctx(makeAgent()), t.key, a.key), 'FORBIDDEN');
  });

  it('readers can read but not change tasks', async () => {
    const p = await plan();
    const a = await task(p.key, { title: 'A' });
    await expectCode(createTask(ctx(t.reader), t.key, p.key, { title: 'x' }), 'FORBIDDEN');
    await expectCode(
      updateTask(ctx(t.reader), t.key, a.key, { status: 'blocked' }, 1),
      'FORBIDDEN',
    );
    await expectCode(updateTask(ctx(t.reader), t.key, a.key, { title: 'x' }, 1), 'FORBIDDEN');
    await expectCode(claimTask(ctx(t.reader), t.key, a.key), 'FORBIDDEN');
    await expectCode(
      addTaskEvidence(ctx(t.reader), t.key, a.key, { type: 'pr', url: 'https://x.test/1' }),
      'FORBIDDEN',
    );
    await expectCode(rebaseTask(ctx(t.reader), t.key, a.key, 1), 'FORBIDDEN');
    await expectCode(rebasePlan(ctx(t.reader), t.key, p.key, 1), 'FORBIDDEN');
    expect((await getTask(ctx(t.reader), t.key, a.key)).key).toBe(a.key);
    await expectCode(getTask(ctx(t.outsider), t.key, a.key), 'NOT_FOUND');
  });
});

describe('stale marking (REQ-1.11, ADR-15)', () => {
  it('AC-1.11.1: a task linked to a changed requirement becomes stale and shows the diff', async () => {
    const p = await plan();
    const a = await task(p.key, { title: 'Invoices', requirements: ['REQ-1.2'] });
    const entries = await approveNext(content({ r2: 'Pay by invoice within 30 days' }));
    expect(entries.map((e) => [e.action, e.object_id])).toEqual([
      ['spec.revision_approved', `${t.key}/${S}/2`],
      ['plan.marked_stale', `${t.key}/PLAN-1`],
    ]);
    expect(entries[1]!.after).toMatchObject({
      key: 'PLAN-1',
      stale: true,
      approvedRevision: 2,
      affectedTasks: [{ key: 'TASK-1', stale: true, staleChanges: [expect.any(Object)] }],
    });
    expect(entries[1]!.before).toMatchObject({
      stale: false,
      affectedTasks: [{ key: 'TASK-1', stale: false }],
    });
    const v = await getTask(ctx(t.reader), t.key, a.key);
    expect(v).toMatchObject({
      stale: true,
      staleSince: expect.any(String),
      revision: 1,
      version: 2,
      staleChanges: [
        {
          key: 'REQ-1.2',
          change: 'changed',
          before: { priority: 'must', text: 'Pay by invoice' },
          after: { priority: 'must', text: 'Pay by invoice within 30 days' },
        },
      ],
    });
    expect(await getPlan(ctx(t.reader), t.key, p.key)).toMatchObject({
      stale: true,
      revision: 1,
      latestApprovedRevision: 2,
    });
    expect((await listPlans(ctx(t.reader), t.key, { stale: true }))[0]).toMatchObject({
      key: 'PLAN-1',
      staleTaskCount: 1,
      taskCounts: { total: 1, todo: 1, in_progress: 0, blocked: 0, in_review: 0, done: 0 },
    });
    expect((await listTasks(ctx(t.reader), t.key, { stale: true })).map((x) => x.key)).toEqual([
      'TASK-1',
    ]);
    // A priority change counts as well; the plan stays stale, staleSince is kept.
    await approveNext(content({ r2: 'Pay by invoice within 30 days', r2priority: 'should' }));
    const v3 = await getTask(ctx(t.reader), t.key, a.key);
    expect(v3.staleSince).toBe(v.staleSince);
    expect(v3.staleChanges).toEqual([
      {
        key: 'REQ-1.2',
        change: 'changed',
        before: { priority: 'must', text: 'Pay by invoice' },
        after: { priority: 'should', text: 'Pay by invoice within 30 days' },
      },
    ]);
  });

  it('AC-1.11.2: a task linked only to unchanged requirements is not stale, the plan is', async () => {
    const p = await plan();
    const a = await task(p.key, { title: 'Cards', criteria: ['AC-1.1.1'] });
    const entries = await approveNext(content({ r2: 'Pay by invoice (changed)' }));
    expect(entries.map((e) => e.action)).toEqual(['spec.revision_approved', 'plan.marked_stale']);
    expect(entries[1]!.after).toMatchObject({ affectedTasks: [] });
    expect(await getTask(ctx(t.reader), t.key, a.key)).toMatchObject({
      stale: false,
      staleChanges: [],
      version: 1,
    });
    expect((await getPlan(ctx(t.reader), t.key, p.key)).stale).toBe(true);
  });

  it('a removed requirement counts as changed (also its criteria); done tasks become stale too', async () => {
    const p = await plan();
    const a = await task(p.key, { title: 'Refunds', criteria: ['AC-1.3.1'] });
    const evidenced = await addTaskEvidence(ctx(t.contributor), t.key, a.key, {
      type: 'pr',
      url: 'https://git.example/pr/7',
    });
    await setStatus(evidenced, 'done');
    await approveNext(content({ drop3: true }));
    const v = await getTask(ctx(t.reader), t.key, a.key);
    expect(v).toMatchObject({ stale: true, status: 'done' });
    expect(v.evidence).toHaveLength(1);
    expect(v.staleChanges).toEqual([
      {
        key: 'REQ-1.3',
        change: 'removed',
        before: { priority: 'should', text: 'Refunds' },
        after: null,
      },
      { key: 'AC-1.3.1', change: 'removed', before: { text: 'Given a refund' }, after: null },
    ]);
  });

  it('rebase task: missing keys need unlinking first; success clears stale', async () => {
    const p = await plan();
    const gone = await task(p.key, { title: 'Refunds', criteria: ['AC-1.3.1'] });
    const changed = await task(p.key, { title: 'Invoices', requirements: ['REQ-1.2'] });
    await approveNext(content({ r2: 'Invoices v2', drop3: true }));
    let g = await getTask(ctx(t.reader), t.key, gone.key);
    const err = await rebaseTask(ctx(t.contributor), t.key, gone.key, g.version).catch((e) => e);
    expect(err).toMatchObject({
      code: 'VALIDATION_FAILED',
      hint: expect.stringContaining('Unlink'),
      details: { missing: ['REQ-1.3', 'AC-1.3.1'] },
    });
    expect(err.message).toContain('REQ-1.3');

    let c = await getTask(ctx(t.reader), t.key, changed.key);
    const r = await auditOf(() => rebaseTask(ctx(t.contributor), t.key, changed.key, c.version));
    expect(r.entries.map((e) => [e.action, e.object_id])).toEqual([
      ['task.rebased', `${t.key}/TASK-2`],
    ]);
    c = await getTask(ctx(t.reader), t.key, changed.key);
    expect(c).toMatchObject({ stale: false, staleSince: null, staleChanges: [], revision: 2 });
    // After rebasing, links validate against the new revision.
    await expectCode(
      updateTask(ctx(t.contributor), t.key, c.key, { criteria: ['AC-1.3.1'] }, c.version),
      'VALIDATION_FAILED',
    );

    // Unlinking the removed keys clears the stale state, then the rebase succeeds.
    g = await updateTask(
      ctx(t.contributor),
      t.key,
      gone.key,
      { requirements: ['REQ-1.1'], criteria: [] },
      g.version,
    );
    expect(g).toMatchObject({ requirements: ['REQ-1.1'], criteria: [], stale: false });
    g = await rebaseTask(ctx(t.contributor), t.key, gone.key, g.version);
    expect(g).toMatchObject({ revision: 2, stale: false });
  });

  it('rebase plan: refused while tasks are stale unless a maintainer forces it', async () => {
    const p = await plan();
    const a = await task(p.key, { title: 'Invoices', requirements: ['REQ-1.2'] });
    const b = await task(p.key, { title: 'Cards', requirements: ['REQ-1.1'] });
    await approveNext(content({ r2: 'Invoices v2' }));
    let pv = await getPlan(ctx(t.reader), t.key, p.key);
    const err = await rebasePlan(ctx(t.contributor), t.key, p.key, pv.version).catch((e) => e);
    expect(err).toMatchObject({
      code: 'INVALID_TRANSITION',
      details: { staleTasks: ['TASK-1'] },
      hint: expect.stringContaining('TASK-1'),
    });
    await expectCode(
      rebasePlan(ctx(t.contributor), t.key, p.key, pv.version, { force: true }),
      'FORBIDDEN',
    );
    const av = await getTask(ctx(t.reader), t.key, a.key);
    await rebaseTask(ctx(t.contributor), t.key, a.key, av.version);
    pv = await getPlan(ctx(t.reader), t.key, p.key);
    const r = await auditOf(() => rebasePlan(ctx(t.contributor), t.key, p.key, pv.version));
    expect(r.entries.map((e) => [e.action, e.object_id])).toEqual([
      ['plan.rebased', `${t.key}/PLAN-1`],
    ]);
    expect(r.entries[0]!.after).toMatchObject({ alignedTasks: ['TASK-2'] });
    expect(await getPlan(ctx(t.reader), t.key, p.key)).toMatchObject({
      revision: 2,
      stale: false,
      staleSince: null,
    });
    expect((await getTask(ctx(t.reader), t.key, b.key)).revision).toBe(2);

    // Maintainer force with a stale task left: the task stays stale.
    await approveNext(content({ r2: 'Invoices v3' }));
    pv = await getPlan(ctx(t.reader), t.key, p.key);
    const f = await auditOf(() =>
      rebasePlan(ctx(t.maintainer), t.key, p.key, pv.version, { force: true }),
    );
    expect(f.entries[0]!.after).toMatchObject({ forced: true, staleTasks: ['TASK-1'] });
    expect(await getPlan(ctx(t.reader), t.key, p.key)).toMatchObject({ revision: 3, stale: false });
    expect(await getTask(ctx(t.reader), t.key, a.key)).toMatchObject({ stale: true, revision: 2 });
  });

  it('a task created on a stale plan gets its stale state from its own links', async () => {
    const p = await plan();
    await approveNext(content({ r2: 'Invoices v2' }));
    const a = await task(p.key, { title: 'Invoices', requirements: ['REQ-1.2'] });
    expect(a).toMatchObject({ stale: true, revision: 1, staleChanges: [{ key: 'REQ-1.2' }] });
    const b = await task(p.key, { title: 'Cards', requirements: ['REQ-1.1'] });
    expect(b.stale).toBe(false);
    // A plan created after the approval is not stale.
    const p2 = await plan('Fresh');
    expect(p2).toMatchObject({ revision: 2, stale: false });
  });
});

describe('coverage (REQ-1.12)', () => {
  it('AC-1.12.1: three requirements, two linked → the third is uncovered', async () => {
    const p = await plan();
    await task(p.key, { title: 'A', requirements: ['REQ-1.1'] });
    await task(p.key, { title: 'B', requirements: ['REQ-1.2'] });
    const cov = await getCoverage(ctx(t.reader), t.key, S);
    expect(cov.revision).toBe(1);
    expect(cov.requirements.map((r) => [r.key, r.status])).toEqual([
      ['REQ-1.1', 'covered'],
      ['REQ-1.2', 'covered'],
      ['REQ-1.3', 'uncovered'],
    ]);
    expect(cov.summary.requirements).toEqual({
      total: 3,
      uncovered: 1,
      covered: 2,
      done: 0,
      evidenced: 0,
    });
  });

  it('covered, done and evidenced states for requirements and criteria', async () => {
    const p = await plan();
    // TASK-1 links AC-1.1.1 (and thereby REQ-1.1), done with evidence.
    let a = await task(p.key, { title: 'A', criteria: ['AC-1.1.1'] });
    a = await addTaskEvidence(ctx(t.contributor), t.key, a.key, {
      type: 'pr',
      url: 'https://git.example/pr/1',
    });
    await setStatus(a, 'done');
    // TASK-2 links REQ-1.2, forced done without evidence.
    const b = await task(p.key, { title: 'B', requirements: ['REQ-1.2'] });
    await updateTask(ctx(t.maintainer), t.key, b.key, { status: 'done', force: true }, 1);
    // TASK-3 links REQ-1.3 only (not its criterion), still open.
    await task(p.key, { title: 'C', requirements: ['REQ-1.3'] });
    const cov = await getCoverage(ctx(t.reader), t.key, S, 1);
    expect(cov.requirements).toEqual([
      {
        key: 'REQ-1.1',
        priority: 'must',
        text: 'Pay by card',
        status: 'evidenced',
        tasks: ['TASK-1'],
        criteria: [
          { key: 'AC-1.1.1', text: 'Given a card', status: 'evidenced', tasks: ['TASK-1'] },
        ],
      },
      {
        key: 'REQ-1.2',
        priority: 'must',
        text: 'Pay by invoice',
        status: 'done',
        tasks: ['TASK-2'],
        criteria: [],
      },
      {
        key: 'REQ-1.3',
        priority: 'should',
        text: 'Refunds',
        status: 'covered',
        tasks: ['TASK-3'],
        criteria: [{ key: 'AC-1.3.1', text: 'Given a refund', status: 'uncovered', tasks: [] }],
      },
    ]);
    expect(cov.summary).toEqual({
      requirements: { total: 3, uncovered: 0, covered: 1, done: 1, evidenced: 1 },
      criteria: { total: 2, uncovered: 1, covered: 0, done: 0, evidenced: 1 },
    });
    // A second, open task on REQ-1.1 makes it covered again.
    await task(p.key, { title: 'D', requirements: ['REQ-1.1'] });
    const again = await getCoverage(ctx(t.reader), t.key, S);
    expect(again.requirements[0]).toMatchObject({ status: 'covered', tasks: ['TASK-1', 'TASK-4'] });
    expect(again.requirements[0]!.criteria[0]!.status).toBe('evidenced');
  });

  it('coverage needs an approved revision', async () => {
    await createDraft(ctx(t.contributor), t.key, S);
    await expectCode(getCoverage(ctx(t.reader), t.key, S, 2), 'VALIDATION_FAILED');
    await createSpec(ctx(t.contributor), t.key, { title: 'Draft only' });
    await expectCode(getCoverage(ctx(t.reader), t.key, 'SPEC-2'), 'NOT_FOUND');
  });
});

describe('traceability, questions, references, search, history', () => {
  it('requirement trace lists tasks; task trace has texts and decisions', async () => {
    const p = await plan();
    let a = await task(p.key, { title: 'Invoices', requirements: ['REQ-1.2'] });
    a = await addTaskEvidence(ctx(t.contributor), t.key, a.key, {
      type: 'pr',
      url: 'https://git.example/pr/2',
    });
    const trace = await getRequirementTrace(ctx(t.reader), t.key, 'REQ-1.2');
    expect(trace.tasks).toEqual([
      { key: 'TASK-1', title: 'Invoices', status: 'todo', stale: false, evidence: 1 },
    ]);
    expect((await getRequirementTrace(ctx(t.reader), t.key, 'REQ-1.1')).tasks).toEqual([]);
    const d = await proposeDecision(ctx(t.contributor), t.key, {
      title: 'Invoice provider',
      requirements: ['REQ-1.2'],
    });
    await approveNext(content({ r2: 'Invoices v2' }));
    const tt = await getTaskTrace(ctx(t.reader), t.key, a.key);
    expect(tt.task.key).toBe('TASK-1');
    expect(tt.revision).toBe(2);
    expect(tt.requirements).toEqual([
      {
        key: 'REQ-1.2',
        priority: 'must',
        text: 'Invoices v2',
        criteria: [],
        revision: 2,
        removed: false,
      },
    ]);
    expect(tt.decisions.map((x) => x.key)).toEqual([d.key]);
    expect(tt.task.stale).toBe(true);
  });

  it('questions on tasks are validated; external refs on tasks; task history', async () => {
    const p = await plan();
    const a = await task(p.key, { title: 'A' });
    await expectCode(
      askQuestion(ctx(t.contributor), t.key, { task: 'TASK-99' }, { text: 'x' }),
      'NOT_FOUND',
    );
    const bot = proposeAgent();
    const q = await askQuestion(ctx(bot), t.key, { task: a.key }, { text: 'Which PSP?' });
    expect(q).toMatchObject({ spec: null, task: 'TASK-1' });
    expect((await listQuestions(ctx(t.reader), t.key, { task: a.key })).map((x) => x.id)).toEqual([
      q.id,
    ]);
    const add = await auditOf(() =>
      addExternalRef(
        ctx(t.contributor),
        t.key,
        { task: a.key },
        {
          system: 'github',
          type: 'issue',
          url: 'https://github.com/x/y/issues/1',
          externalId: '1',
        },
      ),
    );
    expect(add.entries.map((e) => [e.action, e.object_id.replace(/[0-9a-f-]{36}$/, 'ID')])).toEqual(
      [['external_ref.added', `${t.key}/TASK-1/ID`]],
    );
    const refs = await listExternalRefs(ctx(t.reader), t.key, { task: a.key });
    expect(refs).toMatchObject([{ system: 'github', url: 'https://github.com/x/y/issues/1' }]);
    expect(await listExternalRefs(ctx(t.reader), t.key, { spec: S })).toEqual([]);
    await expectCode(
      addExternalRef(
        ctx(t.contributor),
        t.key,
        { task: 'TASK-9' },
        {
          system: 'x',
          type: 'y',
          url: 'https://x.test',
        },
      ),
      'NOT_FOUND',
    );
    const hist = await getObjectHistory(ctx(t.reader), t.key, 'task', 'TASK-1');
    expect(hist.map((e) => e.action)).toEqual([
      'task.created',
      'question.asked',
      'external_ref.added',
    ]);
    const rm = await auditOf(() => removeExternalRef(ctx(t.contributor), t.key, refs[0]!.id));
    expect(rm.entries[0]!.object_id).toBe(`${t.key}/TASK-1/${refs[0]!.id}`);
    expect(await listExternalRefs(ctx(t.reader), t.key, { task: a.key })).toEqual([]);
    expect(
      (await getObjectHistory(ctx(t.reader), t.key, 'plan', 'PLAN-1')).map((e) => e.action),
    ).toEqual(['plan.created']);
  });

  it('search finds tasks by title, description and notes', async () => {
    const p = await plan();
    const a = await task(p.key, { title: 'Zebrafish importer', description: 'Parse quokka files' });
    await updateTask(ctx(t.contributor), t.key, a.key, { notes: 'Wombat detail' }, 1);
    for (const q of ['zebrafish', 'quokka', 'wombat']) {
      const hits = await search(ctx(t.reader), t.key, q);
      expect(hits).toEqual([
        {
          type: 'task',
          key: 'TASK-1',
          title: 'Zebrafish importer',
          snippet: expect.stringContaining('<mark>'),
          spec: S,
          project: t.key,
        },
      ]);
    }
    expect(await search(ctx(t.reader), t.key, 'zebrafish', { types: ['decision'] })).toEqual([]);
    expect(await search(ctx(t.outsider), null, 'zebrafish')).toEqual([]);
  });
});
