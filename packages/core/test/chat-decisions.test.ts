import { beforeEach, describe, expect, it } from 'vitest';
import type { AgentActor } from '../src/actor.ts';
import { auditHash } from '../src/audit.ts';
import { verifyAuditChain } from '../src/services/audit-log.ts';
import {
  confirmChatDecision,
  confirmChatDecisions,
  discardChatDecision,
  grantMandate,
  listChatDecisions,
  listMandates,
  recordChatDecision,
  revokeMandate,
} from '../src/services/chat-decisions.ts';
import { addComment } from '../src/services/comments.ts';
import { getDecision, proposeDecision } from '../src/services/decisions.ts';
import { getProject, updateProject } from '../src/services/projects.ts';
import { askQuestion, listQuestions } from '../src/services/questions.ts';
import { approveRevision, createSpec, getSpec, submitRevision } from '../src/services/specs.ts';
import {
  auditOf,
  ctx,
  db,
  expectCode,
  makeScopedAgent,
  makeTeam,
  makeUser,
  type Team,
} from './helpers.ts';

/** Chat decisions (REQ-1.29, ADR-21). */

let t: Team;
let bot: AgentActor;
const S = 'SPEC-1';

async function settings(input: { approvalMode?: 'team' | 'solo'; chatDecisions?: string }) {
  const p = await getProject(ctx(t.admin), t.key);
  return updateProject(
    ctx(t.admin),
    t.key,
    input as { chatDecisions?: 'off' | 'confirm' | 'delegation' },
    p.version,
  );
}

const approveInput = (quote = 'Ja, SPEC-1 Revision 1 abnehmen.') => ({
  humanUserId: t.maintainer.userId,
  action: 'approve_revision' as const,
  target: { spec: S, revision: 1 },
  quote,
});

/** SPEC-1 revision 1 by the contributor, in review; a propose agent. */
beforeEach(async () => {
  t = await makeTeam();
  await createSpec(ctx(t.contributor), t.key, {
    title: 'Chat',
    content: { requirements: [{ priority: 'must', text: 'Decide in chat' }] },
  });
  await submitRevision(ctx(t.contributor), t.key, S, 1, 1);
  bot = await makeScopedAgent(t.key, 'propose', 'claude');
});

describe('project setting chatDecisions', () => {
  it('defaults to confirm; delegation only in solo mode, with a hint', async () => {
    expect((await getProject(ctx(t.reader), t.key)).chatDecisions).toBe('confirm');
    await expect(settings({ chatDecisions: 'delegation' })).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      hint: expect.stringContaining('solo'),
    });
    const p = await settings({ approvalMode: 'solo', chatDecisions: 'delegation' });
    expect(p).toMatchObject({ approvalMode: 'solo', chatDecisions: 'delegation' });
    // Back to team mode needs chat decisions away from delegation.
    await expect(settings({ approvalMode: 'team' })).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      hint: expect.stringContaining('chatDecisions'),
    });
    expect(await settings({ approvalMode: 'team', chatDecisions: 'off' })).toMatchObject({
      approvalMode: 'team',
      chatDecisions: 'off',
    });
    await expectCode(
      updateProject(ctx(t.maintainer), t.key, { chatDecisions: 'confirm' }, 4),
      'FORBIDDEN',
    );
  });
});

describe('confirm mode', () => {
  it('AC-1.29.1: recorded approval stays pending until the named human confirms it', async () => {
    const { entries, error } = await auditOf(() =>
      recordChatDecision(ctx(bot), t.key, approveInput()),
    );
    expect(error).toBeUndefined();
    expect(entries.map((e) => [e.action, e.actor_kind, e.actor_agent_id])).toEqual([
      ['chat_decision.recorded', 'agent', bot.agentId],
    ]);
    expect((await getSpec(ctx(t.reader), t.key, S, { revision: 1 })).revision.status).toBe(
      'in_review',
    );
    const pending = await listChatDecisions(ctx(t.maintainer), { status: 'pending' });
    expect(pending).toEqual([
      expect.objectContaining({
        project: t.key,
        human: { userId: t.maintainer.userId, displayName: 'Maria' },
        agent: { id: bot.agentId, name: 'claude' },
        tokenId: bot.tokenId,
        mode: 'confirm',
        action: 'approve_revision',
        target: {
          spec: S,
          revision: 1,
          decision: null,
          thread: null,
          question: null,
          catalog: null,
          control: null,
        },
        targetLabel: 'SPEC-1 revision 1',
        quote: 'Ja, SPEC-1 Revision 1 abnehmen.',
        status: 'pending',
        decidedAt: null,
      }),
    ]);
    // Nobody else sees or confirms it.
    expect(await listChatDecisions(ctx(t.maintainer2))).toEqual([]);
    await expect(confirmChatDecision(ctx(t.maintainer2), pending[0]!.id)).rejects.toMatchObject({
      code: 'FORBIDDEN',
      hint: expect.stringContaining('human who took it'),
    });
    await expectCode(confirmChatDecision(ctx(bot), pending[0]!.id), 'FORBIDDEN');
    // Project admins see all with `all`.
    expect(await listChatDecisions(ctx(t.admin), { all: true })).toHaveLength(1);
    expect(await listChatDecisions(ctx(t.maintainer2), { all: true })).toEqual([]);

    const confirmed = await auditOf(() => confirmChatDecision(ctx(t.maintainer), pending[0]!.id));
    expect(confirmed.error).toBeUndefined();
    const s = await getSpec(ctx(t.reader), t.key, S, { revision: 1 });
    expect(s.revision.status).toBe('approved');
    expect(s.revision.approvals).toEqual([
      expect.objectContaining({
        userId: t.maintainer.userId,
        viaChat: expect.objectContaining({
          chatDecisionId: pending[0]!.id,
          mode: 'confirm',
          agentId: bot.agentId,
          agentLabel: 'claude',
          tokenId: bot.tokenId,
          quote: 'Ja, SPEC-1 Revision 1 abnehmen.',
        }),
      }),
    ]);
    const approved = confirmed.entries.find((e) => e.action === 'spec.revision_approved')!;
    expect(approved).toMatchObject({
      actor_kind: 'human',
      actor_user_id: t.maintainer.userId,
      actor_agent_id: null,
      after: expect.objectContaining({
        via: 'chat',
        decidedBy: { userId: t.maintainer.userId, label: 'Maria' },
        recordedBy: { agentId: bot.agentId, label: 'claude', tokenId: bot.tokenId },
        quote: 'Ja, SPEC-1 Revision 1 abnehmen.',
        chatMode: 'confirm',
      }),
    });
    expect(confirmed.entries.map((e) => e.action)).toContain('chat_decision.confirmed');
    expect((await listChatDecisions(ctx(t.maintainer)))[0]).toMatchObject({
      status: 'confirmed',
      decidedAt: expect.any(String),
    });
    await expectCode(confirmChatDecision(ctx(t.maintainer), pending[0]!.id), 'INVALID_TRANSITION');
    // The hash chain covers the chat origin (names encrypted, ADR-26) and still verifies.
    const stored = await db
      .selectFrom('audit_log')
      .selectAll()
      .where('id', '=', approved.id)
      .executeTakeFirstOrThrow();
    const { id: _id, hash, ...row } = stored;
    expect(JSON.stringify(row.after)).not.toContain('Maria');
    expect(auditHash(row)).toBe(hash);
    const wsAdmin = await makeUser('Vera', { workspaceAdmin: true });
    expect((await verifyAuditChain(ctx(wsAdmin))).ok).toBe(true);
  });

  it('gates still apply on confirmation; discard; duplicates; validation', async () => {
    const c = await addComment(ctx(t.maintainer2), t.key, S, 1, {
      anchor: { kind: 'requirement', key: 'REQ-1.1' },
      body: 'Unclear',
    });
    const d = await recordChatDecision(ctx(bot), t.key, approveInput());
    await expectCode(recordChatDecision(ctx(bot), t.key, approveInput('nochmal')), 'CONFLICT');
    await expectCode(confirmChatDecision(ctx(t.maintainer), d.id), 'APPROVAL_BLOCKED');
    expect((await listChatDecisions(ctx(t.maintainer)))[0]!.status).toBe('pending');
    await expectCode(discardChatDecision(ctx(t.maintainer2), d.id), 'FORBIDDEN');
    const discarded = await discardChatDecision(ctx(t.maintainer), d.id);
    expect(discarded.status).toBe('discarded');
    await expectCode(confirmChatDecision(ctx(t.maintainer), d.id), 'INVALID_TRANSITION');
    expect(c.threadId).toBeTruthy();
    // Validation: target fields per action, quote required, human must be a member.
    await expectCode(
      recordChatDecision(ctx(bot), t.key, { ...approveInput(), target: { decision: 'ADR-1' } }),
      'VALIDATION_FAILED',
    );
    await expectCode(recordChatDecision(ctx(bot), t.key, approveInput('  ')), 'VALIDATION_FAILED');
    await expectCode(
      recordChatDecision(ctx(bot), t.key, { ...approveInput(), humanUserId: t.outsider.userId }),
      'NOT_FOUND',
    );
    // The human must be allowed to take the decision (contributors cannot approve).
    await expectCode(
      recordChatDecision(ctx(bot), t.key, { ...approveInput(), humanUserId: t.contributor.userId }),
      'FORBIDDEN',
    );
    // By e-mail works too.
    const email = (await db
      .selectFrom('users')
      .select('email')
      .where('id', '=', t.maintainer2.userId)
      .executeTakeFirstOrThrow())!.email!;
    const byMail = await recordChatDecision(ctx(bot), t.key, {
      humanEmail: email.toUpperCase(),
      action: 'resolve_thread',
      target: { thread: c.threadId },
      quote: 'Thread ist erledigt.',
    });
    expect(byMail.human.userId).toBe(t.maintainer2.userId);
    expect((await confirmChatDecision(ctx(t.maintainer2), byMail.id)).status).toBe('confirmed');
  });

  it('humans and read agents cannot record; mode off refuses with a hint', async () => {
    await expectCode(recordChatDecision(ctx(t.maintainer), t.key, approveInput()), 'FORBIDDEN');
    const reader = await makeScopedAgent(t.key, 'read', 'reader');
    await expectCode(recordChatDecision(ctx(reader), t.key, approveInput()), 'SCOPE_INSUFFICIENT');
    await settings({ chatDecisions: 'off' });
    await expect(recordChatDecision(ctx(bot), t.key, approveInput())).rejects.toMatchObject({
      code: 'FORBIDDEN',
      hint: expect.stringContaining('approve the revision in SpecHub'),
    });
  });

  it('HUMAN_APPROVAL_REQUIRED names record_human_decision only when chat decisions are on', async () => {
    await expect(approveRevision(ctx(bot), t.key, S, 1, 2)).rejects.toMatchObject({
      code: 'HUMAN_APPROVAL_REQUIRED',
      hint: expect.stringContaining('record_human_decision'),
    });
    await settings({ chatDecisions: 'off' });
    const e = await approveRevision(ctx(bot), t.key, S, 1, 2).catch((x: unknown) => x);
    expect(e).toMatchObject({ code: 'HUMAN_APPROVAL_REQUIRED' });
    expect((e as { hint: string }).hint).not.toContain('record_human_decision');
  });

  it('batch confirm: accept, reject and answer; failures per item', async () => {
    const a = await proposeDecision(ctx(bot), t.key, { title: 'Use Postgres' });
    const b = await proposeDecision(ctx(bot), t.key, { title: 'Use Mongo' });
    const q = await askQuestion(ctx(bot), t.key, { spec: S }, { text: 'EUR only?' });
    const r1 = await recordChatDecision(ctx(bot), t.key, {
      humanUserId: t.maintainer.userId,
      action: 'accept_decision',
      target: { decision: a.key },
      quote: 'Postgres, klar.',
    });
    const r2 = await recordChatDecision(ctx(bot), t.key, {
      humanUserId: t.maintainer.userId,
      action: 'reject_decision',
      target: { decision: b.key },
      payload: { reason: 'Kein Mongo.' },
      quote: 'Mongo nein.',
    });
    const r3 = await recordChatDecision(ctx(bot), t.key, {
      humanUserId: t.maintainer.userId,
      action: 'answer_question',
      target: { question: q.id },
      payload: { answer: 'Ja, nur EUR.' },
      quote: 'Nur EUR.',
    });
    await expectCode(
      recordChatDecision(ctx(bot), t.key, {
        humanUserId: t.maintainer.userId,
        action: 'answer_question',
        target: { question: q.id },
        quote: 'x',
      }),
      'VALIDATION_FAILED',
    );
    await discardChatDecision(ctx(t.maintainer), r2.id);
    const res = await confirmChatDecisions(ctx(t.maintainer), { ids: [r1.id, r2.id, r3.id] });
    expect(res.items).toEqual([
      { id: r1.id, ok: true, status: 'confirmed', error: null },
      {
        id: r2.id,
        ok: false,
        status: null,
        error: expect.objectContaining({ code: 'INVALID_TRANSITION' }),
      },
      { id: r3.id, ok: true, status: 'confirmed', error: null },
    ]);
    const accepted = await getDecision(ctx(t.reader), t.key, a.key);
    expect(accepted).toMatchObject({
      status: 'accepted',
      decider: 'Maria',
      decidedViaChat: expect.objectContaining({ quote: 'Postgres, klar.', agentLabel: 'claude' }),
    });
    expect((await getDecision(ctx(t.reader), t.key, b.key)).status).toBe('proposed');
    const answered = await listQuestions(ctx(t.reader), t.key, { status: 'answered' });
    expect(answered).toEqual([expect.objectContaining({ id: q.id, answer: 'Ja, nur EUR.' })]);
  });
});

describe('delegation mode', () => {
  async function solo() {
    await settings({ approvalMode: 'solo', chatDecisions: 'delegation' });
  }

  it('AC-1.29.2: with an active mandate the approval applies at once as the human', async () => {
    await solo();
    // Mandates only cover actions the human may take; agents cannot grant.
    await expectCode(
      grantMandate(ctx(t.contributor), t.key, {
        agentId: bot.agentId,
        actions: ['approve_revision'],
        expiresInDays: 7,
      }),
      'FORBIDDEN',
    );
    await expectCode(
      grantMandate(ctx(bot), t.key, {
        agentId: bot.agentId,
        actions: ['approve_revision'],
        expiresInDays: 7,
      }),
      'FORBIDDEN',
    );
    await expectCode(
      grantMandate(ctx(t.maintainer), t.key, {
        agentId: bot.agentId,
        actions: ['approve_revision'],
        expiresInDays: 31,
      }),
      'VALIDATION_FAILED',
    );
    const m = await grantMandate(ctx(t.maintainer), t.key, {
      agentId: bot.agentId,
      actions: ['approve_revision', 'resolve_thread'],
      expiresInDays: 7,
    });
    expect(m).toMatchObject({ status: 'active', agent: { id: bot.agentId, name: 'claude' } });
    expect(await listMandates(ctx(t.maintainer))).toEqual([expect.objectContaining({ id: m.id })]);
    expect(await listMandates(ctx(t.maintainer2))).toEqual([]);

    const { entries, error } = await auditOf(() =>
      recordChatDecision(ctx(bot), t.key, approveInput('Freigeben, passt.')),
    );
    expect(error).toBeUndefined();
    const s = await getSpec(ctx(t.reader), t.key, S, { revision: 1 });
    expect(s.revision).toMatchObject({ status: 'approved', approvedBy: ['Maria'] });
    expect(s.revision.approvals[0]!.viaChat).toMatchObject({
      mode: 'delegation',
      tokenId: bot.tokenId,
      quote: 'Freigeben, passt.',
    });
    const approved = entries.find((e) => e.action === 'spec.revision_approved')!;
    expect(approved).toMatchObject({
      actor_kind: 'human',
      actor_user_id: t.maintainer.userId,
      after: expect.objectContaining({
        via: 'chat',
        recordedBy: { agentId: bot.agentId, label: 'claude', tokenId: bot.tokenId },
        quote: 'Freigeben, passt.',
        chatMode: 'delegation',
      }),
    });
    expect(entries[0]).toMatchObject({ action: 'chat_decision.recorded', actor_kind: 'agent' });
    expect((await listChatDecisions(ctx(t.maintainer)))[0]).toMatchObject({ status: 'applied' });
    const wsAdmin = await makeUser('Vera', { workspaceAdmin: true });
    expect((await verifyAuditChain(ctx(wsAdmin))).ok).toBe(true);
  });

  it('gates apply: an open comment blocks; the override reason comes from the payload', async () => {
    await solo();
    await grantMandate(ctx(t.maintainer), t.key, {
      agentId: bot.agentId,
      actions: ['approve_revision'],
      expiresInDays: 1,
    });
    await addComment(ctx(t.maintainer), t.key, S, 1, {
      anchor: { kind: 'requirement', key: 'REQ-1.1' },
      body: 'Note to self',
    });
    await expectCode(recordChatDecision(ctx(bot), t.key, approveInput()), 'APPROVAL_BLOCKED');
    // Nothing was stored for the failed attempt.
    expect(await listChatDecisions(ctx(t.maintainer))).toEqual([]);
    const ok = await recordChatDecision(ctx(bot), t.key, {
      ...approveInput('Trotzdem freigeben, der Kommentar ist nur eine Notiz.'),
      payload: { overrideReason: 'Kommentar ist nur eine Notiz' },
    });
    expect(ok.status).toBe('applied');
    const s = await getSpec(ctx(t.reader), t.key, S, { revision: 1 });
    expect(s.revision.approvals[0]).toMatchObject({
      override: true,
      overrideReason: 'Kommentar ist nur eine Notiz',
    });
  });

  it('AC-1.29.3: no, expired or revoked mandate is refused with a hint', async () => {
    await solo();
    await expect(recordChatDecision(ctx(bot), t.key, approveInput())).rejects.toMatchObject({
      code: 'FORBIDDEN',
      hint: expect.stringContaining('Vollmachten'),
      details: { mandate: 'none' },
    });
    const m = await grantMandate(ctx(t.maintainer), t.key, {
      agentId: bot.agentId,
      actions: ['approve_revision'],
      expiresInDays: 2,
    });
    await db
      .updateTable('agent_mandates')
      .set({
        created_at: new Date(Date.now() - 3 * 86_400_000),
        expires_at: new Date(Date.now() - 1000),
      })
      .where('id', '=', m.id)
      .execute();
    await expect(recordChatDecision(ctx(bot), t.key, approveInput())).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: expect.stringContaining('expired'),
      details: { mandate: 'expired' },
    });
    const m2 = await grantMandate(ctx(t.maintainer), t.key, {
      agentId: bot.agentId,
      actions: ['approve_revision'],
      expiresInDays: 2,
    });
    await expectCode(revokeMandate(ctx(t.maintainer2), t.key, m2.id), 'FORBIDDEN');
    const revoked = await revokeMandate(ctx(t.maintainer), t.key, m2.id);
    expect(revoked.status).toBe('revoked');
    await expect(recordChatDecision(ctx(bot), t.key, approveInput())).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: expect.stringContaining('revoked'),
    });
    // A project admin may revoke other people's mandates.
    const m3 = await grantMandate(ctx(t.maintainer), t.key, {
      agentId: bot.agentId,
      actions: ['resolve_thread'],
      expiresInDays: 2,
    });
    expect((await revokeMandate(ctx(t.admin), t.key, m3.id)).status).toBe('revoked');
    expect((await getSpec(ctx(t.reader), t.key, S, { revision: 1 })).revision.status).toBe(
      'in_review',
    );
  });

  it('mandates need delegation mode (not available in team mode)', async () => {
    await expectCode(
      grantMandate(ctx(t.maintainer), t.key, {
        agentId: bot.agentId,
        actions: ['approve_revision'],
        expiresInDays: 7,
      }),
      'CONFLICT',
    );
  });
});
