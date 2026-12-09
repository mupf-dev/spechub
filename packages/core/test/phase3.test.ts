import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AgentActor, HumanActor } from '../src/actor.ts';
import { setAgentScopeResolver } from '../src/context.ts';
import { getDecision } from '../src/services/decisions.ts';
import { setMember, updateProject } from '../src/services/projects.ts';
import {
  exportAudit,
  getObjectHistory,
  listAudit,
  verifyAuditChain,
  type AuditEntryView,
} from '../src/services/audit-log.ts';
import { addComment, editComment, listComments, resolveThread } from '../src/services/comments.ts';
import {
  answerQuestion,
  askQuestion,
  createDecisionFromQuestion,
  createDraftFromQuestion,
  listQuestions,
  reopenQuestion,
} from '../src/services/questions.ts';
import { getReview, listMyReviews, requestReview } from '../src/services/reviews.ts';
import {
  approveRevision,
  createDraft,
  createSpec,
  getSpec,
  submitRevision,
  withdrawRevision,
} from '../src/services/specs.ts';
import {
  auditOf,
  ctx,
  db,
  expectCode,
  makeAgent,
  makeTeam,
  makeUser,
  type Team,
} from './helpers.ts';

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
const REQ12 = { kind: 'requirement', key: 'REQ-1.2' } as const;

/** Team with SPEC-1 revision 1 (REQ-1.1 with AC-1.1.1, REQ-1.2) by the contributor, in review. */
beforeEach(async () => {
  t = await makeTeam();
  await createSpec(ctx(t.contributor), t.key, {
    title: 'Checkout',
    content: {
      goals: 'Sell things',
      requirements: [
        { priority: 'must', text: 'Pay by card', criteria: [{ text: 'Given a card' }] },
        { priority: 'should', text: 'Pay by invoice' },
      ],
    },
  });
  await submitRevision(ctx(t.contributor), t.key, S, 1, 1);
});

async function approvedRevision1() {
  await approveRevision(ctx(t.maintainer), t.key, S, 1, 2);
}

describe('comments (REQ-1.13)', () => {
  it('AC-1.13.1: a comment anchored at REQ-1.2 appears at REQ-1.2 of the revision', async () => {
    const c = await addComment(ctx(t.maintainer), t.key, S, 1, {
      anchor: REQ12,
      body: 'Which invoice provider?',
    });
    expect(c).toMatchObject({
      anchor: REQ12,
      parentId: null,
      author: 'Maria',
      authorKind: 'human',
      authorId: t.maintainer.userId,
      version: 1,
      editedAt: null,
    });
    const view = await getSpec(ctx(t.reader), t.key, S, { revision: 1 });
    const threads = await listComments(ctx(t.reader), t.key, S, 1);
    expect(threads).toHaveLength(1);
    const at = threads.filter((th) => th.anchor.key === 'REQ-1.2');
    expect(at[0]!.comments.map((x) => x.body)).toEqual(['Which invoice provider?']);
    expect(view.content.requirements.map((r) => r.key)).toContain(at[0]!.anchor.key);
  });

  it('replies join the thread with the root as parent; anchors are validated', async () => {
    const root = await addComment(ctx(t.maintainer), t.key, S, 1, {
      anchor: { kind: 'criterion', key: 'AC-1.1.1' },
      body: 'Root',
    });
    const r1 = await addComment(ctx(t.contributor), t.key, S, 1, { body: 'R1', parentId: root.id });
    const r2 = await addComment(ctx(t.maintainer), t.key, S, 1, { body: 'R2', parentId: r1.id });
    expect([r1.threadId, r2.threadId]).toEqual([root.threadId, root.threadId]);
    expect([r1.parentId, r2.parentId]).toEqual([root.id, root.id]);
    expect(r1.anchor).toEqual({ kind: 'criterion', key: 'AC-1.1.1' });
    const sec = await addComment(ctx(t.contributor), t.key, S, 1, {
      anchor: { kind: 'section', key: 'goals' },
      body: 'Goals?',
    });
    expect(sec.anchor).toEqual({ kind: 'section', key: 'goals' });
    for (const anchor of [
      { kind: 'requirement', key: 'REQ-1.9' },
      { kind: 'requirement', key: 'REQ-2.1' },
      { kind: 'criterion', key: 'AC-1.2.1' },
      { kind: 'section', key: 'requirements' },
    ] as const) {
      await expectCode(
        addComment(ctx(t.contributor), t.key, S, 1, { anchor: anchor as never, body: 'x' }),
        'VALIDATION_FAILED',
      );
    }
    await expectCode(
      addComment(ctx(t.contributor), t.key, S, 1, { body: 'x' }),
      'VALIDATION_FAILED',
    );
    await expectCode(
      addComment(ctx(t.contributor), t.key, S, 1, {
        anchor: REQ12,
        body: 'x',
        parentId: root.id,
      }),
      'VALIDATION_FAILED',
    );
  });

  it('readers and outsiders cannot comment; propose agents can', async () => {
    await expectCode(
      addComment(ctx(t.reader), t.key, S, 1, { anchor: REQ12, body: 'x' }),
      'FORBIDDEN',
    );
    await expectCode(
      addComment(ctx(t.outsider), t.key, S, 1, { anchor: REQ12, body: 'x' }),
      'NOT_FOUND',
    );
    await expectCode(
      addComment(ctx(makeAgent()), t.key, S, 1, { anchor: REQ12, body: 'x' }),
      'FORBIDDEN',
    );
    const c = await addComment(ctx(proposeAgent()), t.key, S, 1, { anchor: REQ12, body: 'Hm' });
    expect(c).toMatchObject({ authorKind: 'agent', author: 'claude' });
  });

  it('only the author edits, with version, while the thread is open', async () => {
    const c = await addComment(ctx(t.contributor), t.key, S, 1, { anchor: REQ12, body: 'v1' });
    await expectCode(editComment(ctx(t.maintainer), t.key, c.id, 'x', 1), 'FORBIDDEN');
    await expectCode(
      editComment(ctx(t.contributor), t.key, c.id, 'x', undefined),
      'PRECONDITION_REQUIRED',
    );
    await expectCode(editComment(ctx(t.contributor), t.key, c.id, 'x', 7), 'VERSION_MISMATCH');
    const e = await editComment(ctx(t.contributor), t.key, c.id, 'v2', 1);
    expect(e).toMatchObject({ body: 'v2', version: 2, editedAt: expect.any(String) });
    await resolveThread(ctx(t.contributor), t.key, c.threadId, true);
    await expectCode(editComment(ctx(t.contributor), t.key, c.id, 'v3', 2), 'INVALID_TRANSITION');
    await expectCode(editComment(ctx(t.contributor), t.key, 'nope', 'v3', 2), 'NOT_FOUND');
  });

  it('resolve/reopen: root author, revision author or maintainer; agents only their own threads', async () => {
    const other = await makeUser('Cora');
    await setMember(ctx(t.admin), t.key, other.userId, 'contributor');
    const byMaintainer = await addComment(ctx(t.maintainer), t.key, S, 1, {
      anchor: REQ12,
      body: 'm',
    });
    await expectCode(resolveThread(ctx(other), t.key, byMaintainer.threadId, true), 'FORBIDDEN');
    await expectCode(resolveThread(ctx(t.reader), t.key, byMaintainer.threadId, true), 'FORBIDDEN');
    // The revision author (contributor) may resolve.
    const r = await resolveThread(ctx(t.contributor), t.key, byMaintainer.threadId, true);
    expect(r).toMatchObject({ resolved: true, resolvedBy: 'Carl', resolvedAt: expect.any(String) });
    await expectCode(
      resolveThread(ctx(t.contributor), t.key, byMaintainer.threadId, true),
      'INVALID_TRANSITION',
    );
    expect(await listComments(ctx(t.reader), t.key, S, 1)).toEqual([]);
    expect(await listComments(ctx(t.reader), t.key, S, 1, { includeResolved: true })).toHaveLength(
      1,
    );
    // A maintainer may reopen.
    const ro = await resolveThread(ctx(t.maintainer2), t.key, byMaintainer.threadId, false);
    expect(ro).toMatchObject({ resolved: false, resolvedBy: null });

    const bot = proposeAgent();
    await expectCode(resolveThread(ctx(bot), t.key, byMaintainer.threadId, true), 'FORBIDDEN');
    const own = await addComment(ctx(bot), t.key, S, 1, { anchor: REQ12, body: 'bot' });
    expect((await resolveThread(ctx(bot), t.key, own.threadId, true)).resolved).toBe(true);
  });
});

describe('approval gate and approvals (REQ-1.14)', () => {
  it('AC-1.14.1: the author may not approve their own revision by default', async () => {
    await createSpec(ctx(t.maintainer), t.key, { title: 'Mine' });
    await submitRevision(ctx(t.maintainer), t.key, 'SPEC-2', 1, 1);
    const err = await approveRevision(ctx(t.maintainer), t.key, 'SPEC-2', 1, 2).catch((e) => e);
    expect(err).toMatchObject({ code: 'FORBIDDEN', message: expect.stringContaining('author') });
  });

  it('AC-1.14.2: an unresolved comment blocks approval, naming the comment', async () => {
    const c = await addComment(ctx(t.maintainer2), t.key, S, 1, { anchor: REQ12, body: 'Hm' });
    const { entries, error } = await auditOf(() =>
      approveRevision(ctx(t.maintainer), t.key, S, 1, 2),
    );
    expect(entries).toHaveLength(0);
    expect(error).toMatchObject({
      code: 'APPROVAL_BLOCKED',
      message: expect.stringContaining(c.threadId),
      hint: expect.any(String),
      details: { openComments: [{ id: c.threadId, anchor: REQ12 }], blockingQuestions: [] },
    });
    expect((error as Error).message).toContain('REQ-1.2');
    await resolveThread(ctx(t.maintainer2), t.key, c.threadId, true);
    const ok = await approveRevision(ctx(t.maintainer), t.key, S, 1, 2);
    expect(ok.revision.status).toBe('approved');
  });

  it('AC-1.14.3: an agent approval is rejected with the hint to request a review', async () => {
    const err = await approveRevision(ctx(proposeAgent()), t.key, S, 1, 2).catch((e) => e);
    expect(err).toMatchObject({
      code: 'HUMAN_APPROVAL_REQUIRED',
      hint: expect.stringContaining('review'),
    });
  });

  it('an open blocking question blocks approval; a non-blocking one does not', async () => {
    const q = await askQuestion(
      ctx(t.contributor),
      t.key,
      { spec: S },
      {
        text: 'Which provider?',
        blocking: true,
      },
    );
    await askQuestion(ctx(t.contributor), t.key, { spec: S }, { text: 'Nice to know?' });
    const err = await approveRevision(ctx(t.maintainer), t.key, S, 1, 2).catch((e) => e);
    expect(err).toMatchObject({
      code: 'APPROVAL_BLOCKED',
      details: { openComments: [], blockingQuestions: [{ id: q.id }] },
    });
    await answerQuestion(ctx(t.maintainer2), t.key, q.id, 'Provider A', 1);
    expect((await approveRevision(ctx(t.maintainer), t.key, S, 1, 2)).revision.status).toBe(
      'approved',
    );
  });

  it('required approvals 2: distinct users count (even with equal names), same user twice is a conflict', async () => {
    await updateProject(ctx(t.admin), t.key, { requiredApprovals: 2 }, 1);
    const twin: HumanActor = await makeUser('Maria');
    await setMember(ctx(t.admin), t.key, twin.userId, 'maintainer');
    const first = await auditOf(() => approveRevision(ctx(t.maintainer), t.key, S, 1, 2));
    expect(first.entries.map((e) => e.action)).toEqual(['review.approval_added']);
    await expectCode(approveRevision(ctx(t.maintainer), t.key, S, 1, 3), 'CONFLICT');
    const second = await auditOf(async () => {
      const v = await approveRevision(ctx(twin), t.key, S, 1, 3);
      expect(v.revision).toMatchObject({ status: 'approved', approvedBy: ['Maria', 'Maria'] });
    });
    expect(second.error).toBeUndefined();
    expect(second.entries.map((e) => e.action)).toEqual(['spec.revision_approved']);
    const rows = await db
      .selectFrom('revision_approvals')
      .innerJoin('spec_revisions', 'spec_revisions.id', 'revision_approvals.revision_id')
      .innerJoin('specs', 'specs.id', 'spec_revisions.spec_id')
      .innerJoin('projects', 'projects.id', 'specs.project_id')
      .select('revision_approvals.user_id')
      .where('projects.key', '=', t.key)
      .execute();
    expect(rows.map((r) => r.user_id).sort()).toEqual([t.maintainer.userId, twin.userId].sort());
  });

  it('withdrawing clears approvals and closes the review request', async () => {
    await updateProject(ctx(t.admin), t.key, { requiredApprovals: 2 }, 1);
    await requestReview(ctx(t.contributor), t.key, S, 1, [
      t.maintainer.userId,
      t.maintainer2.userId,
    ]);
    await approveRevision(ctx(t.maintainer), t.key, S, 1, 2);
    expect(await getReview(ctx(t.reader), t.key, S, 1)).toMatchObject({ approvals: 1, open: true });
    const wd = await withdrawRevision(ctx(t.contributor), t.key, S, 1, 3);
    expect(wd.revision.approvedBy).toEqual([]);
    expect(await getReview(ctx(t.reader), t.key, S, 1)).toMatchObject({
      approvals: 0,
      open: false,
      reviewers: [
        expect.objectContaining({ approvedAt: null }),
        expect.objectContaining({ approvedAt: null }),
      ],
    });
    expect(await listMyReviews(ctx(t.maintainer))).toEqual([]);
    // Resubmitted: the earlier approval does not count any more.
    await submitRevision(ctx(t.contributor), t.key, S, 1, 4);
    const again = await approveRevision(ctx(t.maintainer), t.key, S, 1, 5);
    expect(again.revision).toMatchObject({ status: 'in_review', approvedBy: ['Maria'] });
  });
});

describe('review requests (REQ-1.13)', () => {
  it('request, re-request replaces reviewers, my reviews, closed on approval', async () => {
    expect(await getReview(ctx(t.reader), t.key, S, 1)).toBeNull();
    const r = await requestReview(ctx(t.contributor), t.key, S, 1, [t.maintainer.userId]);
    expect(r).toMatchObject({
      revision: 1,
      reviewers: [{ userId: t.maintainer.userId, displayName: 'Maria', approvedAt: null }],
      requiredApprovals: 1,
      approvals: 0,
      open: true,
      requestedBy: 'Carl',
      requestedAt: expect.any(String),
    });
    const mine = await listMyReviews(ctx(t.maintainer));
    expect(mine).toEqual([
      {
        project: t.key,
        spec: S,
        revision: 1,
        title: 'Checkout',
        requestedBy: 'Carl',
        requestedAt: expect.any(String),
        approvals: 0,
        requiredApprovals: 1,
        approvedByMe: false,
      },
    ]);
    const re = await requestReview(ctx(proposeAgent()), t.key, S, 1, [t.maintainer2.userId]);
    expect(re.reviewers.map((x) => x.userId)).toEqual([t.maintainer2.userId]);
    expect(re.requestedBy).toBe('claude');
    expect(await listMyReviews(ctx(t.maintainer))).toEqual([]);
    expect(await listMyReviews(ctx(t.maintainer2))).toHaveLength(1);
    expect(await listMyReviews(ctx(proposeAgent()))).toEqual([]);

    await expectCode(
      requestReview(ctx(t.contributor), t.key, S, 1, [t.reader.userId]),
      'VALIDATION_FAILED',
    );
    await expectCode(
      requestReview(ctx(t.contributor), t.key, S, 1, [t.outsider.userId]),
      'VALIDATION_FAILED',
    );
    await expectCode(requestReview(ctx(t.reader), t.key, S, 1, [t.maintainer.userId]), 'FORBIDDEN');

    await approveRevision(ctx(t.maintainer2), t.key, S, 1, 2);
    expect(await getReview(ctx(t.reader), t.key, S, 1)).toMatchObject({
      open: false,
      approvals: 1,
    });
    expect(await listMyReviews(ctx(t.maintainer2))).toEqual([]);
    await createDraft(ctx(t.contributor), t.key, S);
    await expectCode(
      requestReview(ctx(t.contributor), t.key, S, 2, [t.maintainer.userId]),
      'INVALID_TRANSITION',
    );
  });

  it('submitting may name reviewers (one audit entry)', async () => {
    await createDraft(ctx(t.contributor), t.key, S);
    const { entries } = await auditOf(() =>
      submitRevision(ctx(t.contributor), t.key, S, 2, 1, { reviewers: [t.maintainer.userId] }),
    );
    expect(entries.map((e) => e.action)).toEqual(['spec.revision_submitted']);
    expect(entries[0]!.after).toMatchObject({ review: { open: true } });
    expect(await getReview(ctx(t.reader), t.key, S, 2)).toMatchObject({
      reviewers: [{ userId: t.maintainer.userId }],
    });
    expect((await listMyReviews(ctx(t.maintainer))).map((x) => x.revision)).toEqual([2]);
  });
});

describe('questions (REQ-1.15)', () => {
  it('agents ask but cannot answer; readers cannot ask; reopen is for maintainers', async () => {
    const bot = proposeAgent();
    const q = await askQuestion(
      ctx(bot),
      t.key,
      { spec: S, anchor: REQ12 },
      {
        text: 'Which invoice provider?',
        blocking: true,
      },
    );
    expect(q).toMatchObject({
      spec: S,
      task: null,
      anchor: REQ12,
      blocking: true,
      status: 'open',
      askedBy: 'claude',
      askedByKind: 'agent',
      answer: null,
      followUps: [],
      version: 1,
    });
    const err = await answerQuestion(ctx(bot), t.key, q.id, 'A', 1).catch((e) => e);
    expect(err).toMatchObject({ code: 'FORBIDDEN', hint: expect.any(String) });
    await expectCode(askQuestion(ctx(t.reader), t.key, { spec: S }, { text: 'x' }), 'FORBIDDEN');
    await expectCode(answerQuestion(ctx(t.reader), t.key, q.id, 'A', 1), 'FORBIDDEN');
    await expectCode(answerQuestion(ctx(t.contributor), t.key, q.id, 'A', 9), 'VERSION_MISMATCH');
    const a = await answerQuestion(ctx(t.contributor), t.key, q.id, 'Provider A', 1);
    expect(a).toMatchObject({
      status: 'answered',
      answer: 'Provider A',
      answeredBy: 'Carl',
      answeredAt: expect.any(String),
      version: 2,
    });
    await expectCode(answerQuestion(ctx(t.contributor), t.key, q.id, 'B', 2), 'INVALID_TRANSITION');
    await expectCode(reopenQuestion(ctx(t.contributor), t.key, q.id, 2), 'FORBIDDEN');
    const ro = await reopenQuestion(ctx(t.maintainer), t.key, q.id, 2);
    expect(ro).toMatchObject({ status: 'open', answer: null, version: 3 });

    // Since phase 4 task targets are validated (questions on existing tasks: phase4.test.ts).
    await expectCode(
      askQuestion(ctx(t.contributor), t.key, { task: 'TASK-7' }, { text: 'T?' }),
      'NOT_FOUND',
    );
    expect(await listQuestions(ctx(t.reader), t.key, { task: 'TASK-7' })).toEqual([]);
    expect(
      (await listQuestions(ctx(t.reader), t.key, { spec: S, blocking: true })).map((x) => x.id),
    ).toEqual([q.id]);
    expect(await listQuestions(ctx(t.reader), t.key, { status: 'answered' })).toEqual([]);
    await expectCode(
      askQuestion(
        ctx(t.contributor),
        t.key,
        { spec: S, anchor: { kind: 'requirement', key: 'REQ-1.9' } },
        { text: 'x' },
      ),
      'VALIDATION_FAILED',
    );
    await expectCode(
      askQuestion(ctx(t.contributor), t.key, { spec: 'SPEC-9' }, { text: 'x' }),
      'NOT_FOUND',
    );
  });

  it('AC-1.15.1: "create ADR draft" from an answered question yields a linked proposed ADR', async () => {
    const q = await askQuestion(
      ctx(t.contributor),
      t.key,
      { spec: S, anchor: REQ12 },
      {
        text: 'Which invoice provider do we use?',
      },
    );
    await expectCode(
      createDecisionFromQuestion(ctx(t.contributor), t.key, q.id),
      'INVALID_TRANSITION',
    );
    await answerQuestion(ctx(t.maintainer), t.key, q.id, 'Provider A, because it is cheap.', 1);
    const { entries, error } = await auditOf(async () => {
      const d = await createDecisionFromQuestion(ctx(t.maintainer), t.key, q.id);
      expect(d).toMatchObject({
        key: 'ADR-1',
        status: 'proposed',
        scope: 'spec',
        specs: [S],
        requirements: ['REQ-1.2'],
        origin: { kind: 'human', actor: 'Maria', task: null },
      });
      expect(d.context).toContain('Which invoice provider do we use?');
      expect(d.context).toContain('Provider A, because it is cheap.');
      expect(d.title).toContain('Which invoice provider');
    });
    expect(error).toBeUndefined();
    expect(entries.map((e) => e.action)).toEqual(['question.followup_created']);
    const [after] = await listQuestions(ctx(t.reader), t.key, { spec: S });
    expect(after!.followUps).toEqual([{ type: 'decision', key: 'ADR-1' }]);
    expect((await getDecision(ctx(t.reader), t.key, 'ADR-1')).status).toBe('proposed');
    // The decision's history shows where it came from.
    const hist = await getObjectHistory(ctx(t.reader), t.key, 'decision', 'ADR-1');
    expect(hist.map((h) => h.action)).toEqual(['question.followup_created']);
  });

  it('"create change proposal" from an answered question yields a draft with the Q/A appended', async () => {
    await approvedRevision1();
    const q = await askQuestion(ctx(t.contributor), t.key, { spec: S }, { text: 'Max amount?' });
    await answerQuestion(ctx(t.maintainer), t.key, q.id, '500 EUR', 1);
    const { entries } = await auditOf(async () => {
      const d = await createDraftFromQuestion(ctx(t.contributor), t.key, q.id);
      expect(d.revision).toMatchObject({ number: 2, status: 'draft', basedOn: 1, author: 'Carl' });
      expect(d.content.openQuestions).toContain('Max amount?');
      expect(d.content.openQuestions).toContain('500 EUR');
      expect(d.content.requirements.map((r) => r.key)).toEqual(['REQ-1.1', 'REQ-1.2']);
    });
    expect(entries.map((e) => e.action)).toEqual(['question.followup_created']);
    const [after] = await listQuestions(ctx(t.reader), t.key, { spec: S });
    expect(after!.followUps).toEqual([{ type: 'revision', key: 'SPEC-1/2' }]);
    const hist = await getObjectHistory(ctx(t.reader), t.key, 'spec_revision', `${t.key}/SPEC-1/2`);
    expect(hist.map((h) => h.action)).toEqual(['question.followup_created']);
    await expectCode(createDraftFromQuestion(ctx(t.reader), t.key, q.id), 'FORBIDDEN');
  });
});

/** Minimal RFC 4180 parser for the export test. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r' && text[i + 1] === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      i++;
    } else field += ch;
  }
  if (field !== '' || row.length) rows.push([...row, field]);
  return rows;
}

async function collect(it: AsyncIterable<string>): Promise<string> {
  let out = '';
  for await (const chunk of it) out += chunk;
  return out;
}

describe('audit log (REQ-1.18)', () => {
  it('filters, cursor pagination and permissions', async () => {
    const bot = proposeAgent();
    await addComment(ctx(bot), t.key, S, 1, { anchor: REQ12, body: 'bot says' });
    await askQuestion(ctx(bot), t.key, { spec: S }, { text: 'bot asks' });
    const all = await listAudit(ctx(t.maintainer), t.key, {}, { limit: 200 });
    // project.created, 4x member_set, spec.created, submitted, comment, question
    expect(all.items.map((e) => e.action)).toEqual([
      'question.asked',
      'comment.created',
      'spec.revision_submitted',
      'spec.created',
      'project.member_set',
      'project.member_set',
      'project.member_set',
      'project.member_set',
      'project.created',
    ]);
    expect(all.nextCursor).toBeNull();
    const agentOnly = await listAudit(ctx(t.maintainer), t.key, { actorKind: 'agent' });
    expect(agentOnly.items.map((e) => e.action)).toEqual(['question.asked', 'comment.created']);
    expect(agentOnly.items[0]!.actor).toEqual({
      kind: 'agent',
      id: bot.agentId,
      label: 'claude',
      tokenId: bot.tokenId,
    });
    const byId = await listAudit(ctx(t.maintainer), t.key, { actorId: t.contributor.userId });
    expect(byId.items.map((e) => e.action)).toEqual(['spec.revision_submitted', 'spec.created']);
    expect(
      (await listAudit(ctx(t.maintainer), t.key, { action: 'spec.' })).items.map((e) => e.action),
    ).toEqual(['spec.revision_submitted', 'spec.created']);
    // `_` in the prefix is literal, not a wildcard.
    expect((await listAudit(ctx(t.maintainer), t.key, { action: 'project_' })).items).toEqual([]);
    const obj = await listAudit(ctx(t.maintainer), t.key, { objectType: 'spec', objectId: S });
    expect(obj.items.map((e) => e.action)).toEqual(['spec.created']);
    expect(obj.items[0]!.objectId).toBe(`${t.key}/${S}`);
    const at = all.items[3]!.at; // spec.created
    const ranged = await listAudit(ctx(t.maintainer), t.key, { from: at, to: at });
    expect(ranged.items.map((e) => e.action)).toContain('spec.created');
    expect(
      (await listAudit(ctx(t.maintainer), t.key, { to: '2000-01-01T00:00:00Z' })).items,
    ).toEqual([]);

    // Pagination by id cursor visits every entry exactly once, newest first.
    const seen: AuditEntryView[] = [];
    let cursor: string | null = null;
    do {
      const p: Awaited<ReturnType<typeof listAudit>> = await listAudit(
        ctx(t.maintainer),
        t.key,
        {},
        { limit: 2, cursor },
      );
      expect(p.items.length).toBeLessThanOrEqual(2);
      seen.push(...p.items);
      cursor = p.nextCursor;
    } while (cursor);
    expect(seen.map((e) => e.id)).toEqual(all.items.map((e) => e.id));

    await expectCode(listAudit(ctx(t.contributor), t.key, {}), 'FORBIDDEN');
    await expectCode(listAudit(ctx(bot), t.key, {}), 'SCOPE_INSUFFICIENT');
    await expectCode(listAudit(ctx(t.maintainer), null, {}), 'FORBIDDEN');
    await expectCode(
      listAudit(ctx(t.maintainer), t.key, {}, { cursor: 'abc' }),
      'VALIDATION_FAILED',
    );
    await expectCode(
      listAudit(ctx(t.maintainer), t.key, { from: 'yesterday' }),
      'VALIDATION_FAILED',
    );
    const ws = await makeUser('Wanda', { workspaceAdmin: true });
    expect((await listAudit(ctx(ws), t.key, {})).items).toHaveLength(9);
    const global = await listAudit(ctx(ws), null, { action: 'question.' }, { limit: 1 });
    expect(global.items).toHaveLength(1);
  });

  it('exports CSV (escaped) and JSON with the same filters', async () => {
    const tricky = 'He said "no", then\nleft; =SUM(A1)';
    await addComment(ctx(t.maintainer), t.key, S, 1, { anchor: REQ12, body: tricky });
    const csv = await collect(exportAudit(ctx(t.maintainer), t.key, {}, 'csv'));
    const rows = parseCsv(csv);
    expect(rows[0]).toEqual([
      'id',
      'at',
      'project',
      'actor_kind',
      'actor_id',
      'actor_label',
      'token_id',
      'action',
      'object_type',
      'object_id',
      'request_id',
      'before',
      'after',
    ]);
    expect(rows).toHaveLength(1 + 8);
    expect(rows.every((r) => r.length === 13)).toBe(true);
    const comment = rows.find((r) => r[7] === 'comment.created')!;
    expect(comment[3]).toBe('human');
    expect(comment[4]).toBe(t.maintainer.userId);
    expect(JSON.parse(comment[12]!)).toMatchObject({ body: tricky, anchor: REQ12 });
    // Oldest first.
    expect(rows[1]![7]).toBe('project.created');

    const json = JSON.parse(await collect(exportAudit(ctx(t.maintainer), t.key, {}, 'json')));
    const listed = await listAudit(ctx(t.maintainer), t.key, {}, { limit: 200 });
    expect(json).toEqual([...listed.items].reverse());
    const filtered = JSON.parse(
      await collect(exportAudit(ctx(t.maintainer), t.key, { action: 'comment.' }, 'json')),
    );
    expect(filtered.map((e: AuditEntryView) => e.action)).toEqual(['comment.created']);
    const empty = JSON.parse(
      await collect(exportAudit(ctx(t.maintainer), t.key, { action: 'nothing.' }, 'json')),
    );
    expect(empty).toEqual([]);
    await expect(collect(exportAudit(ctx(t.contributor), t.key, {}, 'csv'))).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });

  it('history per object: spec includes revisions, comments and questions; members may read', async () => {
    const c = await addComment(ctx(t.maintainer), t.key, S, 1, { anchor: REQ12, body: 'x' });
    await editComment(ctx(t.maintainer), t.key, c.id, 'y', 1);
    await askQuestion(ctx(t.contributor), t.key, { spec: S }, { text: 'q' });
    const spec = await getObjectHistory(ctx(t.reader), t.key, 'spec', S);
    expect(spec.map((e) => e.action)).toEqual([
      'spec.created',
      'spec.revision_submitted',
      'comment.created',
      'comment.edited',
      'question.asked',
    ]);
    const rev = await getObjectHistory(ctx(t.reader), t.key, 'spec_revision', `${t.key}/SPEC-1/1`);
    expect(rev.map((e) => e.action)).toEqual([
      'spec.revision_submitted',
      'comment.created',
      'comment.edited',
    ]);
    const com = await getObjectHistory(ctx(t.reader), t.key, 'comment', c.id);
    expect(com.map((e) => e.action)).toEqual(['comment.created', 'comment.edited']);
    expect(com[1]!.before).toMatchObject({ body: 'x' });
    expect(com[1]!.after).toMatchObject({ body: 'y' });
    expect(await getObjectHistory(ctx(t.reader), t.key, 'spec', 'SPEC-99')).toEqual([]);
    await expectCode(getObjectHistory(ctx(t.outsider), t.key, 'spec', S), 'NOT_FOUND');
  });

  it('AC-1.18.1: every phase-3 write appends exactly one entry with actor and before/after', async () => {
    const m = ctx(t.maintainer);
    const c = ctx(t.contributor);
    const bot = proposeAgent();
    let commentId = '';
    let threadId = '';
    let qid = '';
    const steps: [string, () => Promise<unknown>, boolean][] = [
      ['review.requested', () => requestReview(c, t.key, S, 1, [t.maintainer.userId]), false],
      [
        'comment.created',
        async () => {
          const x = await addComment(m, t.key, S, 1, { anchor: REQ12, body: 'a' });
          commentId = x.id;
          threadId = x.threadId;
        },
        false,
      ],
      [
        'comment.created',
        () => addComment(ctx(bot), t.key, S, 1, { body: 'r', parentId: commentId }),
        false,
      ],
      ['comment.edited', () => editComment(m, t.key, commentId, 'b', 1), true],
      ['comment.thread_resolved', () => resolveThread(m, t.key, threadId, true), true],
      ['comment.thread_reopened', () => resolveThread(m, t.key, threadId, false), true],
      ['comment.thread_resolved', () => resolveThread(m, t.key, threadId, true), true],
      [
        'question.asked',
        async () => {
          qid = (await askQuestion(ctx(bot), t.key, { spec: S }, { text: 'q', blocking: true })).id;
        },
        false,
      ],
      ['question.answered', () => answerQuestion(m, t.key, qid, 'a', 1), true],
      ['question.reopened', () => reopenQuestion(m, t.key, qid, 2), true],
      ['question.answered', () => answerQuestion(m, t.key, qid, 'a2', 3), true],
      ['question.followup_created', () => createDecisionFromQuestion(m, t.key, qid), true],
      ['spec.revision_approved', () => approveRevision(m, t.key, S, 1, 2), true],
      ['question.followup_created', () => createDraftFromQuestion(c, t.key, qid), true],
    ];
    for (const [action, fn, hasBefore] of steps) {
      const { entries, error } = await auditOf(fn);
      expect(error, action).toBeUndefined();
      expect(entries, action).toHaveLength(1);
      const e = entries[0]!;
      expect(e.action, action).toBe(action);
      expect(e.project_id, action).toEqual(expect.any(String));
      expect(e.actor_kind === 'agent' ? e.actor_token_id : e.actor_user_id, action).toBeTruthy();
      expect(e.after, action).not.toBeNull();
      if (hasBefore) expect(e.before, action).not.toBeNull();
      else expect(e.before, action).toBeNull();
    }
  });

  it('verifyAuditChain: ok on the intact chain, detects a tampered entry (workspace admin)', async () => {
    await addComment(ctx(t.maintainer), t.key, S, 1, { anchor: REQ12, body: 'chain' });
    const admin = await makeUser('Vera', { workspaceAdmin: true });
    await expectCode(verifyAuditChain(ctx(t.admin)), 'FORBIDDEN');
    const ok = await verifyAuditChain(ctx(admin));
    const total = await db
      .selectFrom('audit_log')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .executeTakeFirstOrThrow();
    expect(ok).toEqual({ ok: true, checked: Number(total.n), firstBrokenId: null });

    const victim = await db
      .selectFrom('audit_log')
      .select(['id', 'action'])
      .where('action', '=', 'comment.created')
      .orderBy('id', 'desc')
      .limit(1)
      .executeTakeFirstOrThrow();
    // Test only: the superuser connection bypasses the append-only trigger, then restores it.
    await sql`alter table audit_log disable trigger audit_log_append_only`.execute(db);
    try {
      await db
        .updateTable('audit_log')
        .set({ action: 'comment.forged' })
        .where('id', '=', victim.id)
        .execute();
      const broken = await verifyAuditChain(ctx(admin));
      expect(broken).toMatchObject({ ok: false, firstBrokenId: victim.id });
      expect(broken.checked).toBeLessThanOrEqual(ok.checked);
    } finally {
      await db
        .updateTable('audit_log')
        .set({ action: victim.action })
        .where('id', '=', victim.id)
        .execute();
      await sql`alter table audit_log enable trigger audit_log_append_only`.execute(db);
    }
    expect((await verifyAuditChain(ctx(admin))).ok).toBe(true);
    await expect(
      db.updateTable('audit_log').set({ action: 'x' }).where('id', '=', victim.id).execute(),
    ).rejects.toThrow(/append-only/);
  });
});
