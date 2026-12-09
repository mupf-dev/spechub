import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AgentActor } from '../src/actor.ts';
import { setAgentScopeResolver } from '../src/context.ts';
import { addComment, resolveThread } from '../src/services/comments.ts';
import { acceptDecision, proposeDecision } from '../src/services/decisions.ts';
import { getProject, updateProject } from '../src/services/projects.ts';
import { askQuestion } from '../src/services/questions.ts';
import { getReview, listMyReviews, requestReview } from '../src/services/reviews.ts';
import { approveRevision, createSpec, getSpec, submitRevision } from '../src/services/specs.ts';
import { auditOf, ctx, expectCode, makeAgent, makeTeam, type Team } from './helpers.ts';

/** Solo mode (REQ-1.28, ADR-20). */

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
const REQ11 = { kind: 'requirement', key: 'REQ-1.1' } as const;

async function setMode(mode: 'team' | 'solo') {
  const p = await getProject(ctx(t.admin), t.key);
  return updateProject(ctx(t.admin), t.key, { approvalMode: mode }, p.version);
}

/** SPEC-1 revision 1 authored by the maintainer (the solo user), in review. */
beforeEach(async () => {
  t = await makeTeam();
  await createSpec(ctx(t.maintainer), t.key, {
    title: 'Solo',
    content: { requirements: [{ priority: 'must', text: 'Works alone' }] },
  });
  await submitRevision(ctx(t.maintainer), t.key, S, 1, 1);
});

describe('approval mode setting', () => {
  it('defaults to team; switching is admin-only, validated and audited as project.updated', async () => {
    expect((await getProject(ctx(t.reader), t.key)).approvalMode).toBe('team');
    await expectCode(
      updateProject(ctx(t.maintainer), t.key, { approvalMode: 'solo' }, 1),
      'FORBIDDEN',
    );
    await expectCode(
      updateProject(ctx(t.admin), t.key, { approvalMode: 'alone' as 'solo' }, 1),
      'VALIDATION_FAILED',
    );
    await expectCode(
      updateProject(ctx(proposeAgent()), t.key, { approvalMode: 'solo' }, 1),
      'SCOPE_INSUFFICIENT',
    );
    const { entries, error } = await auditOf(() =>
      updateProject(ctx(t.admin), t.key, { approvalMode: 'solo' }, 1),
    );
    expect(error).toBeUndefined();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      action: 'project.updated',
      object_type: 'project',
      object_id: t.key,
      before: expect.objectContaining({ approvalMode: 'team', version: 1 }),
      after: expect.objectContaining({ approvalMode: 'solo', version: 2 }),
    });
    const p = await getProject(ctx(t.reader), t.key);
    expect(p).toMatchObject({
      approvalMode: 'solo',
      requiredApprovals: 1,
      authorMayApprove: false,
    });
  });

  it('stored team rules stay untouched and apply again after switching back', async () => {
    await updateProject(ctx(t.admin), t.key, { requiredApprovals: 2 }, 1);
    await setMode('solo');
    expect(await getProject(ctx(t.admin), t.key)).toMatchObject({
      approvalMode: 'solo',
      requiredApprovals: 2,
      authorMayApprove: false,
    });
    await setMode('team');
    await expectCode(approveRevision(ctx(t.maintainer), t.key, S, 1, 2), 'FORBIDDEN');
    const one = await approveRevision(ctx(t.maintainer2), t.key, S, 1, 2);
    expect(one.revision).toMatchObject({ status: 'in_review', approvedBy: ['Mona'] });
  });
});

describe('solo mode approvals (REQ-1.28)', () => {
  it('the author approves alone without open points; one approval suffices, no override recorded', async () => {
    await updateProject(ctx(t.admin), t.key, { requiredApprovals: 3 }, 1);
    await setMode('solo');
    await requestReview(ctx(t.maintainer), t.key, S, 1, [t.maintainer.userId]);
    expect(await listMyReviews(ctx(t.maintainer))).toMatchObject([{ requiredApprovals: 1 }]);
    const { entries, error } = await auditOf(() =>
      approveRevision(ctx(t.maintainer), t.key, S, 1, 2),
    );
    expect(error).toBeUndefined();
    expect(entries.map((e) => e.action)).toEqual(['spec.revision_approved']);
    expect(entries[0]!.after).toMatchObject({ requiredApprovals: 1, approvalMode: 'solo' });
    expect(entries[0]!.after).not.toHaveProperty('override');
    const v = await getSpec(ctx(t.reader), t.key, S, { revision: 1 });
    expect(v.revision).toMatchObject({
      status: 'approved',
      approvedBy: ['Maria'],
      approvedWithOverride: false,
      approvals: [
        {
          userId: t.maintainer.userId,
          displayName: 'Maria',
          override: false,
          overrideReason: null,
          openPoints: null,
        },
      ],
    });
    expect(await getReview(ctx(t.reader), t.key, S, 1)).toMatchObject({
      requiredApprovals: 1,
      approvals: 1,
      approvalMode: 'solo',
      approvedWithOverride: false,
      open: false,
    });
  });

  it('AC-1.28.1: own unresolved comment, override with reason approves; audit has override and reason', async () => {
    await setMode('solo');
    const c = await addComment(ctx(t.maintainer), t.key, S, 1, {
      anchor: REQ11,
      body: 'Note to self',
    });
    const q = await askQuestion(
      ctx(t.maintainer),
      t.key,
      { spec: S },
      { text: 'Later?', blocking: true },
    );
    const openPoints = {
      openComments: [{ id: c.threadId, anchor: REQ11 }],
      blockingQuestions: [{ id: q.id }],
    };
    const { entries, error } = await auditOf(() =>
      approveRevision(ctx(t.maintainer), t.key, S, 1, 2, {
        override: { reason: '  Notes to self, handled in the next revision.  ' },
      }),
    );
    expect(error).toBeUndefined();
    expect(entries.map((e) => e.action)).toEqual(['spec.revision_approved']);
    expect(entries[0]).toMatchObject({
      actor_kind: 'human',
      actor_user_id: t.maintainer.userId,
      object_id: `${t.key}/${S}/1`,
      after: {
        status: 'approved',
        approvals: 1,
        requiredApprovals: 1,
        approvalMode: 'solo',
        override: { reason: 'Notes to self, handled in the next revision.', openPoints },
      },
    });
    const v = await getSpec(ctx(t.reader), t.key, S, { revision: 1 });
    expect(v.revision).toMatchObject({
      status: 'approved',
      approvedWithOverride: true,
      approvals: [
        {
          userId: t.maintainer.userId,
          override: true,
          overrideReason: 'Notes to self, handled in the next revision.',
          openPoints,
        },
      ],
    });
    expect(await getReview(ctx(t.reader), t.key, S, 1)).toBeNull();
    // The open points stay open; the override does not resolve them.
    expect((await resolveThread(ctx(t.maintainer), t.key, c.threadId, true)).resolved).toBe(true);
  });

  it('AC-1.28.2: without a reason the approval is rejected with the open points and a hint', async () => {
    await setMode('solo');
    const c = await addComment(ctx(t.maintainer), t.key, S, 1, { anchor: REQ11, body: 'Hm' });
    const blocked = await auditOf(() => approveRevision(ctx(t.maintainer), t.key, S, 1, 2));
    expect(blocked.entries).toHaveLength(0);
    expect(blocked.error).toMatchObject({
      code: 'APPROVAL_BLOCKED',
      message: expect.stringContaining(c.threadId),
      hint: expect.stringMatching(/solo mode.*reason.*resolve/i),
      details: {
        openComments: [{ id: c.threadId, anchor: REQ11 }],
        blockingQuestions: [],
        solo: true,
        overrideAllowed: true,
      },
    });
    for (const reason of ['', '   ']) {
      const r = await auditOf(() =>
        approveRevision(ctx(t.maintainer), t.key, S, 1, 2, { override: { reason } }),
      );
      expect(r.entries).toHaveLength(0);
      expect(r.error).toMatchObject({
        code: 'VALIDATION_FAILED',
        hint: expect.stringMatching(/reason.*resolve/i),
      });
    }
    await expectCode(
      approveRevision(ctx(t.maintainer), t.key, S, 1, 2, {
        override: { reason: 'x'.repeat(2001) },
      }),
      'VALIDATION_FAILED',
    );
    const v = await getSpec(ctx(t.reader), t.key, S, { revision: 1 });
    expect(v.revision).toMatchObject({ status: 'in_review', approvals: [], version: 2 });
  });

  it('AC-1.28.3: agents can neither approve nor accept, also in solo mode', async () => {
    await setMode('solo');
    const bot = proposeAgent();
    for (const opts of [{}, { override: { reason: 'please' } }]) {
      const err = await approveRevision(ctx(bot), t.key, S, 1, 2, opts).catch((e) => e);
      expect(err).toMatchObject({ code: 'HUMAN_APPROVAL_REQUIRED', hint: expect.any(String) });
    }
    const d = await proposeDecision(ctx(bot), t.key, { title: 'Agent idea' });
    await expectCode(acceptDecision(ctx(bot), t.key, d.key, d.version), 'HUMAN_APPROVAL_REQUIRED');
  });

  it('the proposer accepts their own decision in solo mode', async () => {
    await setMode('solo');
    const d = await proposeDecision(ctx(t.maintainer), t.key, { title: 'Go solo' });
    const acc = await acceptDecision(ctx(t.maintainer), t.key, d.key, d.version);
    expect(acc).toMatchObject({ status: 'accepted', decider: 'Maria' });
  });
});

describe('team mode stays unchanged', () => {
  it('override is rejected in team mode (with and without open points); author still forbidden', async () => {
    const plain = await auditOf(() =>
      approveRevision(ctx(t.maintainer2), t.key, S, 1, 2, { override: { reason: 'because' } }),
    );
    expect(plain.entries).toHaveLength(0);
    expect(plain.error).toMatchObject({
      code: 'VALIDATION_FAILED',
      message: expect.stringContaining('solo mode'),
    });
    await addComment(ctx(t.maintainer2), t.key, S, 1, { anchor: REQ11, body: 'Open' });
    await expectCode(
      approveRevision(ctx(t.maintainer2), t.key, S, 1, 2, { override: { reason: 'because' } }),
      'VALIDATION_FAILED',
    );
    const err = await approveRevision(ctx(t.maintainer2), t.key, S, 1, 2).catch((e) => e);
    expect(err).toMatchObject({ code: 'APPROVAL_BLOCKED' });
    expect(err.details).not.toHaveProperty('solo');
    expect(err.hint).not.toMatch(/solo/i);
    await expectCode(approveRevision(ctx(t.maintainer), t.key, S, 1, 2), 'FORBIDDEN');
  });
});
