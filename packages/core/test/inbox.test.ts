import { randomBytes } from 'node:crypto';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { HumanActor } from '../src/actor.ts';
import { addDays, utcDay } from '../src/compliance-model.ts';
import {
  approveCatalogRevision,
  createCatalog,
  createCatalogRevision,
  submitCatalogRevision,
} from '../src/services/catalogs.ts';
import { recordChatDecision } from '../src/services/chat-decisions.ts';
import { addComment, resolveThread } from '../src/services/comments.ts';
import {
  approveDeviation,
  proposeMapping,
  setApplicability,
  subscribe,
} from '../src/services/compliance.ts';
import { proposeDecision } from '../src/services/decisions.ts';
import {
  countMyInbox,
  INBOX_KIND_LIMIT,
  listMyInbox,
  type InboxItem,
  type InboxKind,
} from '../src/services/inbox.ts';
import { createPlan, createTask, updateTask } from '../src/services/plans.ts';
import { getProject, setMember, updateProject } from '../src/services/projects.ts';
import { askQuestion } from '../src/services/questions.ts';
import { requestReview } from '../src/services/reviews.ts';
import { approveRevision, createSpec, submitRevision } from '../src/services/specs.ts';
import {
  getWorkspaceSettings,
  setWorkspaceRole,
  updateWorkspaceSettings,
} from '../src/services/workspace.ts';
import { ctx, expectCode, makeScopedAgent, makeTeam, makeUser, type Team } from './helpers.ts';

/** Personal inbox „Zu erledigen“ (REQ-1.31: AC-1.31.1–3). */

let t: Team;

/** Inbox items of the test project (workspace admins and compliance managers see more). */
async function inbox(who: HumanActor, kind?: InboxKind): Promise<InboxItem[]> {
  const v = await listMyInbox(ctx(who));
  return v.items.filter(
    (i) => (i.project === t.key || i.project === null) && (!kind || i.kind === kind),
  );
}
const keys = (items: InboxItem[]) => items.map((i) => [i.kind, i.key, i.reason]);

/** SPEC-1 r1 approved (plans need it), SPEC-2 r1 by the contributor in review. */
beforeEach(async () => {
  t = await makeTeam();
  await createSpec(ctx(t.contributor), t.key, {
    title: 'Checkout',
    content: { requirements: [{ priority: 'must', text: 'Pay by card' }] },
  });
  await submitRevision(ctx(t.contributor), t.key, 'SPEC-1', 1, 1);
  await approveRevision(ctx(t.maintainer), t.key, 'SPEC-1', 1, 2);
  await createSpec(ctx(t.contributor), t.key, { title: 'Invoices' });
  await submitRevision(ctx(t.contributor), t.key, 'SPEC-2', 1, 1);
});

describe('spec revisions in review', () => {
  it('AC-1.31.1: maintainers see revisions to approve; readers and the author do not', async () => {
    const [item] = await inbox(t.maintainer, 'spec_review');
    expect(item).toMatchObject({
      kind: 'spec_review',
      reason: 'approval_needed',
      project: t.key,
      key: 'SPEC-2 r1',
      title: 'Invoices',
      why: expect.stringContaining('approval'),
      facts: { approvals: 0, requiredApprovals: 1, by: 'Carl' },
      target: { project: t.key, spec: 'SPEC-2', revision: 1, decision: null },
    });
    expect(await inbox(t.reader)).toEqual([]);
    // Team mode: the author may not approve their own revision.
    expect(await inbox(t.contributor, 'spec_review')).toEqual([]);
    // Workspace admins hold project.admin, not an approver role of a project they are not in.
    const wsAdmin = await makeUser('Wanda', { workspaceAdmin: true });
    expect(await inbox(wsAdmin)).toEqual([]);
  });

  it('explicit review requests come first and name the reviewer, also contributors', async () => {
    await createSpec(ctx(t.contributor), t.key, { title: 'Refunds' });
    await submitRevision(ctx(t.contributor), t.key, 'SPEC-3', 1, 1);
    await requestReview(ctx(t.contributor), t.key, 'SPEC-3', 1, [
      t.maintainer2.userId,
      t.admin.userId,
    ]);
    expect(keys(await inbox(t.maintainer2, 'spec_review'))).toEqual([
      ['spec_review', 'SPEC-3 r1', 'review_requested'],
      ['spec_review', 'SPEC-2 r1', 'approval_needed'],
    ]);
    // Approved by me: gone.
    await approveRevision(ctx(t.maintainer2), t.key, 'SPEC-3', 1, 2);
    expect(keys(await inbox(t.admin, 'spec_review'))).toEqual([
      ['spec_review', 'SPEC-2 r1', 'approval_needed'],
    ]);
  });

  it('solo mode: maintainers see their own revisions; team mode with author approval too', async () => {
    await createSpec(ctx(t.maintainer), t.key, { title: 'Own' });
    await submitRevision(ctx(t.maintainer), t.key, 'SPEC-3', 1, 1);
    const own = async () =>
      (await inbox(t.maintainer, 'spec_review')).filter((i) => i.key === 'SPEC-3 r1');
    expect(await own()).toEqual([]);
    const p = await getProject(ctx(t.admin), t.key);
    const solo = await updateProject(ctx(t.admin), t.key, { approvalMode: 'solo' }, p.version);
    expect(await own()).toHaveLength(1);
    await updateProject(
      ctx(t.admin),
      t.key,
      { approvalMode: 'team', authorMayApprove: true },
      solo.version,
    );
    expect(await own()).toHaveLength(1);
  });

  it('unresolved threads on my own revision in review are listed for the author', async () => {
    const c = await addComment(ctx(t.maintainer), t.key, 'SPEC-2', 1, {
      anchor: { kind: 'section', key: 'context' },
      body: 'Unclear?',
    });
    await addComment(ctx(t.maintainer2), t.key, 'SPEC-2', 1, {
      anchor: { kind: 'section', key: 'goals' },
      body: 'Why?',
    });
    expect(await inbox(t.contributor, 'comment_thread')).toEqual([
      expect.objectContaining({
        key: 'SPEC-2 r1',
        reason: 'threads_open',
        facts: expect.objectContaining({ count: 2 }),
        target: expect.objectContaining({ spec: 'SPEC-2', revision: 1 }),
      }),
    ]);
    expect(await inbox(t.maintainer, 'comment_thread')).toEqual([]);
    await resolveThread(ctx(t.maintainer), t.key, c.threadId, true);
    expect((await inbox(t.contributor, 'comment_thread'))[0]!.facts.count).toBe(1);
  });
});

describe('decisions, tasks, questions', () => {
  it('AC-1.31.2: each kind is listed for maintainers, blocking questions first, counted', async () => {
    await proposeDecision(ctx(t.contributor), t.key, { title: 'Use provider A' });
    const plan = await createPlan(ctx(t.contributor), t.key, { spec: 'SPEC-1', title: 'P' });
    const task = await createTask(ctx(t.contributor), t.key, plan.key, { title: 'Build it' });
    await updateTask(ctx(t.contributor), t.key, task.key, { status: 'in_review' }, task.version);
    const other = await createTask(ctx(t.maintainer), t.key, plan.key, { title: 'Not mine' });
    await updateTask(ctx(t.maintainer), t.key, other.key, { status: 'in_review' }, other.version);
    await askQuestion(ctx(t.contributor), t.key, { spec: 'SPEC-1' }, { text: 'Later?' });
    await askQuestion(
      ctx(t.contributor),
      t.key,
      { spec: 'SPEC-1' },
      { text: 'Card or invoice?', blocking: true },
    );

    const mine = await inbox(t.maintainer);
    expect(keys(mine.filter((i) => i.kind !== 'spec_review'))).toEqual([
      ['decision', 'ADR-1', 'decision_proposed'],
      ['task_review', 'TASK-1', 'task_in_review'],
      ['task_review', 'TASK-2', 'task_in_review'],
      ['question', 'SPEC-1', 'question_blocking'],
      ['question', 'SPEC-1', 'question_open'],
    ]);
    expect(mine.find((i) => i.kind === 'decision')!.target).toMatchObject({ decision: 'ADR-1' });
    expect(mine.find((i) => i.kind === 'task_review')!.target).toMatchObject({ task: 'TASK-1' });
    const q = mine.find((i) => i.kind === 'question')!;
    expect(q).toMatchObject({ title: 'Card or invoice?', target: { spec: 'SPEC-1' } });
    expect(q.target.question).toMatch(/^[0-9a-f-]{36}$/);

    const count = await countMyInbox(ctx(t.maintainer));
    expect(count.counts).toMatchObject({ decision: 1, task_review: 2, question: 2 });
    expect(count.byProject[t.key]).toBe(mine.length);
    expect(count.total).toBeGreaterThanOrEqual(mine.length);
    expect((await listMyInbox(ctx(t.maintainer))).truncated).toEqual([]);
    expect(INBOX_KIND_LIMIT).toBe(50);

    // The contributor: no decisions to decide, only the task they created, no own questions.
    expect(keys(await inbox(t.contributor))).toEqual([['task_review', 'TASK-1', 'task_in_review']]);
    // Readers act on nothing.
    expect(await inbox(t.reader)).toEqual([]);
    expect((await countMyInbox(ctx(t.reader))).byProject[t.key]).toBeUndefined();
  });

  it('pending chat decisions are listed for the named human only', async () => {
    const bot = await makeScopedAgent(t.key, 'propose', 'claude');
    const d = await recordChatDecision(ctx(bot), t.key, {
      humanUserId: t.maintainer.userId,
      action: 'approve_revision',
      target: { spec: 'SPEC-2', revision: 1 },
      quote: 'Ja, abnehmen.',
    });
    expect(await inbox(t.maintainer, 'chat_decision')).toEqual([
      expect.objectContaining({
        reason: 'chat_decision_pending',
        title: 'Ja, abnehmen.',
        facts: expect.objectContaining({ by: 'claude' }),
        target: expect.objectContaining({ chatDecision: d.id }),
      }),
    ]);
    expect(await inbox(t.maintainer2, 'chat_decision')).toEqual([]);
  });

  it('AC-1.31.3: agents have no inbox', async () => {
    const bot = await makeScopedAgent(t.key, 'propose');
    await expectCode(listMyInbox(ctx(bot)), 'FORBIDDEN');
    await expectCode(countMyInbox(ctx(bot)), 'FORBIDDEN');
  });
});

describe('compliance', () => {
  let wsAdmin: HumanActor;
  let cm: HumanActor;
  let cm2: HumanActor;
  const today = utcDay(new Date());
  const doc = {
    metadata: { title: 'Inbox catalog', version: '1' },
    groups: [
      {
        id: 'G',
        title: 'Group',
        controls: [
          { id: 'C.1', title: 'One', statement: 'One.' },
          { id: 'C.2', title: 'Two', statement: 'Two.' },
          { id: 'C.3', title: 'Three', statement: 'Three.' },
        ],
      },
    ],
    controls: [],
  };

  beforeAll(async () => {
    wsAdmin = await makeUser('Wanda', { workspaceAdmin: true });
    [cm, cm2] = await Promise.all([makeUser('Clara'), makeUser('Conny')]);
    await setWorkspaceRole(ctx(wsAdmin), cm.userId, 'compliance_manager', true);
    await setWorkspaceRole(ctx(wsAdmin), cm2.userId, 'compliance_manager', true);
    const s = await getWorkspaceSettings(ctx(wsAdmin));
    await updateWorkspaceSettings(
      ctx(wsAdmin),
      { catalogApprovalMode: 'team', catalogRequiredApprovals: 1, catalogChatDecisions: 'confirm' },
      s.version,
    );
  });

  async function catalogInReview() {
    const key = `C${randomBytes(4).toString('hex').toUpperCase()}`;
    await createCatalog(ctx(cm), { key, title: `Catalog ${key}`, kind: 'external' });
    const r = await createCatalogRevision(ctx(cm), key, { document: doc });
    await submitCatalogRevision(ctx(cm), key, 1, r.version);
    return key;
  }
  const catalogItems = async (who: HumanActor, key: string) =>
    (await listMyInbox(ctx(who))).items.filter((i) => i.catalog === key);

  it('catalog revisions in review: other compliance managers, not the author (team)', async () => {
    const K = await catalogInReview();
    expect(await catalogItems(cm2, K)).toEqual([
      expect.objectContaining({
        kind: 'catalog_review',
        reason: 'catalog_approval_needed',
        project: null,
        key: `${K} r1`,
        facts: expect.objectContaining({ approvals: 0, requiredApprovals: 1, by: 'Clara' }),
        target: expect.objectContaining({ catalog: K, revision: 1 }),
      }),
    ]);
    expect(await catalogItems(cm, K)).toEqual([]);
    expect(await catalogItems(t.maintainer, K)).toEqual([]);
    expect(await catalogItems(wsAdmin, K)).toEqual([]);
    await approveCatalogRevision(ctx(cm2), K, 1, 2);
    expect(await catalogItems(cm2, K)).toEqual([]);
  });

  it('mapping proposals for maintainers; deviations to approve and own deviations due', async () => {
    const K = await catalogInReview();
    await approveCatalogRevision(ctx(cm2), K, 1, 2);
    await subscribe(ctx(t.maintainer), t.key, { catalog: K, revision: 1 });
    const agent = await makeScopedAgent(t.key, 'propose');
    await proposeMapping(ctx(agent), t.key, K, 'C.1', {
      status: 'applicable',
      requirements: ['REQ-1.1'],
      note: 'Card data is encrypted.',
    });
    await proposeMapping(ctx(t.contributor), t.key, K, 'C.1', {
      status: 'not_applicable',
      justification: 'No card data.',
    });
    // REQ-2.18: one item per project and catalog, not one per proposal.
    expect(await inbox(t.maintainer, 'mapping_proposal')).toEqual([
      expect.objectContaining({
        id: `mapping_proposal:${t.key}/${K}`,
        reason: 'mapping_proposed',
        catalog: K,
        key: K,
        title: `Catalog ${K}`,
        facts: expect.objectContaining({
          count: 2,
          by: [agent.displayName, t.contributor.displayName].sort().join(', '),
        }),
        target: expect.objectContaining({ project: t.key, catalog: K, control: null }),
      }),
    ]);
    expect(await inbox(t.contributor, 'mapping_proposal')).toEqual([]);

    // Proposed deviation owned by the maintainer: maintainer2 approves (deviationApproval
    // maintainer); the owner may not in team mode, contributors and non-member CMs never.
    const dev = await setApplicability(ctx(t.maintainer), t.key, K, 'C.2', {
      status: 'deviation',
      justification: 'Vendor fix pending.',
      deviation: { owner: t.maintainer.userId, deadline: addDays(today, 200) },
    });
    const devOf = async (who: HumanActor) =>
      keys((await inbox(who, 'deviation')).filter((i) => i.catalog === K));
    expect(await devOf(t.maintainer2)).toEqual([['deviation', 'C.2', 'deviation_approval_needed']]);
    expect(await devOf(t.maintainer)).toEqual([]);
    expect(await devOf(t.contributor)).toEqual([]);
    expect(await devOf(cm)).toEqual([]);
    // deviationApproval = compliance_manager: a member compliance manager approves instead.
    await setMember(ctx(t.admin), t.key, cm.userId, 'reader');
    const p = await getProject(ctx(t.admin), t.key);
    await updateProject(
      ctx(t.admin),
      t.key,
      { deviationApproval: 'compliance_manager' },
      p.version,
    );
    expect(await devOf(cm)).toEqual([['deviation', 'C.2', 'deviation_approval_needed']]);
    expect(await devOf(t.maintainer2)).toEqual([]);
    await approveDeviation(ctx(cm), t.key, K, 'C.2', dev.version);
    expect(await devOf(cm)).toEqual([]);

    // An approved deviation within the reminder window is due for its owner.
    const soon = await setApplicability(ctx(t.maintainer), t.key, K, 'C.3', {
      status: 'deviation',
      justification: 'Short.',
      deviation: { owner: t.maintainer2.userId, deadline: addDays(today, 1) },
    });
    await approveDeviation(ctx(cm), t.key, K, 'C.3', soon.version);
    expect(await devOf(t.maintainer2)).toEqual([['deviation', 'C.3', 'deviation_due']]);
    expect((await inbox(t.maintainer2, 'deviation'))[0]!.facts.deadline).toBe(addDays(today, 1));
    expect(await devOf(t.maintainer)).toEqual([]);
  });
});
