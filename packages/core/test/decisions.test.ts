import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentActor, AgentScope } from '../src/actor.ts';
import { setAgentScopeResolver } from '../src/context.ts';
import {
  acceptDecision,
  getDecision,
  listDecisions,
  proposeDecision,
  rejectDecision,
  setDecisionLinks,
  updateDecision,
  type DecisionInput,
} from '../src/services/decisions.ts';
import {
  approveRevision,
  createDraft,
  createSpec,
  submitRevision,
  updateDraft,
} from '../src/services/specs.ts';
import { getRequirementTrace, getSpecTrace } from '../src/services/trace.ts';
import { auditOf, ctx, expectCode, makeAgent, makeTeam, type Team } from './helpers.ts';

const HINT = 'A human maintainer must accept it; leave a comment or question instead.';

let t: Team;
beforeEach(async () => {
  t = await makeTeam();
  // SPEC-1 revision 1 (approved): REQ-1.1 (AC-1.1.1), REQ-1.2, REQ-1.3
  const s = await createSpec(ctx(t.contributor), t.key, {
    title: 'Checkout',
    content: {
      requirements: [
        { priority: 'must', text: 'Pay by card', criteria: [{ text: 'Given a card' }] },
        { priority: 'should', text: 'Pay by invoice', criteria: [] },
        { priority: 'could', text: 'Pay by voucher', criteria: [] },
      ],
    },
  });
  await submitRevision(ctx(t.contributor), t.key, s.key, 1, 1);
  await approveRevision(ctx(t.maintainer), t.key, s.key, 1, 2);
  await createSpec(ctx(t.contributor), t.key, { title: 'Other' });
});

const input = (over: Partial<DecisionInput> = {}): DecisionInput => ({
  title: 'Use a payment provider',
  context: 'We need card payments.\n\n',
  options: [
    { name: 'Provider A', description: 'Hosted', pros: ['cheap'], cons: ['lock-in'] },
    { name: 'Own gateway', pros: [], cons: ['PCI scope'] },
  ],
  decision: 'Provider A.',
  consequences: '- contract needed',
  specs: ['SPEC-1'],
  requirements: ['REQ-1.1'],
  ...over,
});

const today = () => new Date().toISOString().slice(0, 10);

describe('proposing and editing (REQ-1.7, REQ-1.8)', () => {
  it('contributors propose: sequential ADR numbers, origin human, one audit entry', async () => {
    const { entries, error } = await auditOf(() =>
      proposeDecision(ctx(t.contributor), t.key, input()),
    );
    expect(error).toBeUndefined();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      action: 'decision.proposed',
      object_type: 'decision',
      object_id: `${t.key}/ADR-1`,
      actor_user_id: t.contributor.userId,
    });
    const d = await getDecision(ctx(t.reader), t.key, 'ADR-1');
    expect(d).toMatchObject({
      key: 'ADR-1',
      number: 1,
      status: 'proposed',
      scope: 'project',
      context: 'We need card payments.',
      options: [
        { name: 'Provider A', description: 'Hosted', pros: ['cheap'], cons: ['lock-in'] },
        { name: 'Own gateway', description: '', pros: [], cons: ['PCI scope'] },
      ],
      decision: 'Provider A.',
      specs: ['SPEC-1'],
      requirements: ['REQ-1.1'],
      decider: null,
      decidedAt: null,
      date: today(),
      origin: { kind: 'human', actor: 'Carl', task: null },
      originTask: null,
      supersedes: null,
      supersededBy: null,
      version: 1,
      rejectionReason: null,
    });
    expect((await proposeDecision(ctx(t.maintainer), t.key, input())).key).toBe('ADR-2');
  });

  it('readers and outsiders cannot propose', async () => {
    await expectCode(proposeDecision(ctx(t.reader), t.key, input()), 'FORBIDDEN');
    await expectCode(proposeDecision(ctx(t.outsider), t.key, input()), 'NOT_FOUND');
    await expectCode(getDecision(ctx(t.outsider), t.key, 'ADR-1'), 'NOT_FOUND');
  });

  it('validates input and links', async () => {
    const bad = async (over: Partial<DecisionInput>) =>
      expectCode(proposeDecision(ctx(t.contributor), t.key, input(over)), 'VALIDATION_FAILED');
    await bad({ title: '' });
    await bad({ title: 'two\nlines' });
    await bad({ scope: 'spec', specs: [] });
    await bad({ specs: ['SPEC-9'] });
    await bad({ specs: ['spec-1'] });
    await bad({ specs: ['SPEC-1', 'SPEC-1'] });
    await bad({ requirements: ['REQ-1.9'] });
    await bad({ requirements: ['REQ-7.1'] });
    await bad({ options: [{ name: 'x', pros: ['a\n\nb'] }] });
    await expectCode(
      proposeDecision(ctx(t.contributor), t.key, { ...input(), unknown: 1 } as DecisionInput),
      'VALIDATION_FAILED',
    );
    // Spec scope with a link is fine; nothing was written by the failed attempts.
    const d = await proposeDecision(ctx(t.contributor), t.key, input({ scope: 'spec' }));
    expect(d).toMatchObject({ key: 'ADR-1', scope: 'spec' });
  });

  it('a requirement link is valid if the REQ exists in any revision of the spec', async () => {
    const draft = await createDraft(ctx(t.contributor), t.key, 'SPEC-1');
    await updateDraft(
      ctx(t.contributor),
      t.key,
      'SPEC-1',
      draft.revision.number,
      {
        requirements: [
          { number: 1, priority: 'must', text: 'Pay by card', criteria: [] },
          { priority: 'must', text: 'Pay by wallet', criteria: [] },
        ],
      },
      draft.revision.version,
    );
    // REQ-1.4 exists only in the draft, REQ-1.3 only in the approved revision.
    const d = await proposeDecision(
      ctx(t.contributor),
      t.key,
      input({ requirements: ['REQ-1.4', 'REQ-1.3', 'REQ-1.1'] }),
    );
    expect(d.requirements).toEqual(['REQ-1.4', 'REQ-1.3', 'REQ-1.1']);
  });

  it('only proposed decisions are editable; optimistic locking (428/412)', async () => {
    const d = await proposeDecision(ctx(t.contributor), t.key, input());
    await expectCode(
      updateDecision(ctx(t.contributor), t.key, d.key, input(), undefined),
      'PRECONDITION_REQUIRED',
    );
    await expectCode(
      updateDecision(ctx(t.contributor), t.key, d.key, input(), 9),
      'VERSION_MISMATCH',
    );
    await expectCode(updateDecision(ctx(t.reader), t.key, d.key, input(), 1), 'FORBIDDEN');
    const { entries, error } = await auditOf(() =>
      updateDecision(
        ctx(t.maintainer),
        t.key,
        d.key,
        input({ title: 'Use provider A', originTask: 'TASK-1' }),
        1,
      ),
    );
    expect(error).toBeUndefined();
    expect(entries.map((e) => e.action)).toEqual(['decision.updated']);
    const u = await getDecision(ctx(t.reader), t.key, d.key);
    // The origin is fixed at proposal time.
    expect(u).toMatchObject({ title: 'Use provider A', version: 2, origin: { actor: 'Carl' } });
    await acceptDecision(ctx(t.maintainer), t.key, d.key, 2);
    await expectCode(
      updateDecision(ctx(t.maintainer), t.key, d.key, input(), 3),
      'INVALID_TRANSITION',
    );
  });
});

describe('lifecycle: accept, reject, supersede (REQ-1.7)', () => {
  it('maintainers accept: decider, decision date, version; further transitions are rejected', async () => {
    const d = await proposeDecision(ctx(t.contributor), t.key, input());
    await expectCode(acceptDecision(ctx(t.contributor), t.key, d.key, 1), 'FORBIDDEN');
    await expectCode(
      acceptDecision(ctx(t.maintainer), t.key, d.key, undefined),
      'PRECONDITION_REQUIRED',
    );
    await expectCode(acceptDecision(ctx(t.maintainer), t.key, d.key, 5), 'VERSION_MISMATCH');
    const { entries } = await auditOf(() => acceptDecision(ctx(t.maintainer), t.key, d.key, 1));
    expect(entries.map((e) => e.action)).toEqual(['decision.accepted']);
    const a = await getDecision(ctx(t.reader), t.key, d.key);
    expect(a).toMatchObject({ status: 'accepted', decider: 'Maria', date: today(), version: 2 });
    expect(Date.parse(a.decidedAt!)).toBeGreaterThan(Date.now() - 60_000);
    await expectCode(acceptDecision(ctx(t.maintainer), t.key, d.key, 2), 'INVALID_TRANSITION');
    await expectCode(rejectDecision(ctx(t.maintainer), t.key, d.key, 2), 'INVALID_TRANSITION');
    await expectCode(acceptDecision(ctx(t.maintainer), t.key, 'ADR-99', 1), 'NOT_FOUND');
  });

  it('AC-1.7.2: a rejected decision cannot be accepted', async () => {
    const d = await proposeDecision(ctx(t.contributor), t.key, input());
    const { entries } = await auditOf(() =>
      rejectDecision(ctx(t.admin), t.key, d.key, 1, ' Too expensive \n'),
    );
    expect(entries.map((e) => e.action)).toEqual(['decision.rejected']);
    const r = await getDecision(ctx(t.reader), t.key, d.key);
    expect(r).toMatchObject({
      status: 'rejected',
      decider: 'Alice',
      rejectionReason: 'Too expensive',
      version: 2,
    });
    const err = acceptDecision(ctx(t.maintainer), t.key, d.key, 2);
    await expectCode(err, 'INVALID_TRANSITION');
    await expect(acceptDecision(ctx(t.maintainer), t.key, d.key, 2)).rejects.toMatchObject({
      hint: expect.stringContaining('Propose a new decision'),
    });
    expect((await getDecision(ctx(t.reader), t.key, d.key)).status).toBe('rejected');
  });

  it('AC-1.7.1: accepting ADR-B as superseding ADR-A links both directions in one write', async () => {
    const a = await proposeDecision(ctx(t.contributor), t.key, input({ title: 'A' }));
    await acceptDecision(ctx(t.maintainer), t.key, a.key, 1);
    const b = await proposeDecision(ctx(t.contributor), t.key, input({ title: 'B' }));
    const other = await proposeDecision(ctx(t.contributor), t.key, input({ title: 'C' }));

    // Only accepted decisions can be superseded; the failed attempt changes nothing.
    await expectCode(
      acceptDecision(ctx(t.maintainer), t.key, b.key, 1, { supersedes: other.key }),
      'INVALID_TRANSITION',
    );
    await expectCode(
      acceptDecision(ctx(t.maintainer), t.key, b.key, 1, { supersedes: b.key }),
      'VALIDATION_FAILED',
    );
    await expectCode(
      acceptDecision(ctx(t.maintainer), t.key, b.key, 1, { supersedes: 'ADR-77' }),
      'NOT_FOUND',
    );
    await expectCode(
      acceptDecision(ctx(t.maintainer), t.key, b.key, 1, { supersedes: 'nope' }),
      'VALIDATION_FAILED',
    );
    expect((await getDecision(ctx(t.reader), t.key, b.key)).status).toBe('proposed');

    const { entries } = await auditOf(() =>
      acceptDecision(ctx(t.maintainer), t.key, b.key, 1, { supersedes: a.key }),
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      action: 'decision.superseded',
      object_id: `${t.key}/${b.key}`,
    });
    expect(entries[0]!.after).toMatchObject({
      decision: { key: b.key, status: 'accepted', supersedes: a.key },
      superseded: { key: a.key, status: 'superseded', supersededBy: b.key },
    });
    expect(await getDecision(ctx(t.reader), t.key, a.key)).toMatchObject({
      status: 'superseded',
      supersededBy: b.key,
      supersedes: null,
      version: 3,
    });
    expect(await getDecision(ctx(t.reader), t.key, b.key)).toMatchObject({
      status: 'accepted',
      supersedes: a.key,
      supersededBy: null,
    });
    // A superseded decision cannot be superseded again or accepted.
    await acceptDecision(ctx(t.maintainer), t.key, other.key, 1);
    const d = await proposeDecision(ctx(t.contributor), t.key, input({ title: 'D' }));
    await expectCode(
      acceptDecision(ctx(t.maintainer), t.key, d.key, 1, { supersedes: a.key }),
      'INVALID_TRANSITION',
    );
  });
});

describe('agents (AC-1.8.1, ADR-8)', () => {
  const scopes = new Map<string, AgentScope>();
  beforeEach(() => {
    scopes.clear();
    setAgentScopeResolver(async (_db, agent: AgentActor) => scopes.get(agent.agentId));
  });
  afterEach(() => setAgentScopeResolver(null));

  it('records the agent identity and task as origin', async () => {
    const bot = makeAgent('claude');
    scopes.set(bot.agentId, 'propose');
    const { entries } = await auditOf(() =>
      proposeDecision(ctx(bot), t.key, input({ originTask: 'TASK-42' })),
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      action: 'decision.proposed',
      actor_kind: 'agent',
      actor_agent_id: bot.agentId,
    });
    const d = await getDecision(ctx(t.reader), t.key, 'ADR-1');
    expect(d.origin).toEqual({ kind: 'agent', actor: 'claude', task: 'TASK-42' });
    expect(d.originTask).toBe('TASK-42');
    expect((await listDecisions(ctx(t.reader), t.key))[0]!.origin).toEqual(d.origin);
  });

  it('agents cannot accept or reject (HUMAN_APPROVAL_REQUIRED with hint)', async () => {
    const bot = makeAgent('bot');
    scopes.set(bot.agentId, 'propose');
    const d = await proposeDecision(ctx(bot), t.key, input());
    for (const call of [
      () => acceptDecision(ctx(bot), t.key, d.key, 1),
      () => rejectDecision(ctx(bot), t.key, d.key, 1),
      () => acceptDecision(ctx(bot), t.key, d.key, 1, { supersedes: 'ADR-1' }),
    ]) {
      await expect(call()).rejects.toMatchObject({ code: 'HUMAN_APPROVAL_REQUIRED', hint: HINT });
    }
    expect((await getDecision(ctx(t.reader), t.key, d.key)).status).toBe('proposed');
  });

  it('propose agents edit only their own proposals; read agents cannot propose', async () => {
    const bot = makeAgent('bot');
    const reader = makeAgent('reader');
    scopes.set(bot.agentId, 'propose');
    scopes.set(reader.agentId, 'read');
    const own = await proposeDecision(ctx(bot), t.key, input());
    const human = await proposeDecision(ctx(t.contributor), t.key, input());
    expect((await updateDecision(ctx(bot), t.key, own.key, input({ title: 'x' }), 1)).title).toBe(
      'x',
    );
    await expectCode(updateDecision(ctx(bot), t.key, human.key, input(), 1), 'FORBIDDEN');
    await expectCode(
      setDecisionLinks(ctx(bot), t.key, human.key, { specs: [], requirements: [] }, 1),
      'FORBIDDEN',
    );
    await expectCode(proposeDecision(ctx(reader), t.key, input()), 'SCOPE_INSUFFICIENT');
    await expectCode(proposeDecision(ctx(makeAgent()), t.key, input()), 'FORBIDDEN');
    // Accepted decisions: agents may not change links (maintainers only).
    await acceptDecision(ctx(t.maintainer), t.key, own.key, 2);
    await expectCode(
      setDecisionLinks(ctx(bot), t.key, own.key, { specs: [], requirements: [] }, 3),
      'SCOPE_INSUFFICIENT',
    );
  });
});

describe('links and traceability (REQ-1.8, AC-1.8.2)', () => {
  it('links are editable while proposed, by maintainers when accepted, never afterwards', async () => {
    const d = await proposeDecision(ctx(t.contributor), t.key, input());
    const { entries } = await auditOf(() =>
      setDecisionLinks(
        ctx(t.contributor),
        t.key,
        d.key,
        { specs: ['SPEC-1', 'SPEC-2'], requirements: ['REQ-1.2'] },
        1,
      ),
    );
    expect(entries.map((e) => e.action)).toEqual(['decision.links_set']);
    expect(entries[0]!.after).toMatchObject({
      specs: ['SPEC-1', 'SPEC-2'],
      requirements: ['REQ-1.2'],
    });
    await expectCode(
      setDecisionLinks(ctx(t.contributor), t.key, d.key, { specs: [], requirements: [] }, 1),
      'VERSION_MISMATCH',
    );
    await expectCode(
      setDecisionLinks(
        ctx(t.contributor),
        t.key,
        d.key,
        { specs: [], requirements: ['REQ-2.1'] },
        2,
      ),
      'VALIDATION_FAILED',
    );
    await acceptDecision(ctx(t.maintainer), t.key, d.key, 2);
    await expectCode(
      setDecisionLinks(ctx(t.contributor), t.key, d.key, { specs: [], requirements: [] }, 3),
      'FORBIDDEN',
    );
    const v = await setDecisionLinks(
      ctx(t.maintainer),
      t.key,
      d.key,
      { specs: ['SPEC-1'], requirements: ['REQ-1.1', 'REQ-1.3'] },
      3,
    );
    expect(v).toMatchObject({
      status: 'accepted',
      requirements: ['REQ-1.1', 'REQ-1.3'],
      version: 4,
    });

    const s = await proposeDecision(ctx(t.contributor), t.key, input({ scope: 'spec' }));
    await expectCode(
      setDecisionLinks(ctx(t.contributor), t.key, s.key, { specs: [], requirements: [] }, 1),
      'VALIDATION_FAILED',
    );
    await rejectDecision(ctx(t.maintainer), t.key, s.key, 1);
    await expectCode(
      setDecisionLinks(ctx(t.maintainer), t.key, s.key, { specs: ['SPEC-1'], requirements: [] }, 2),
      'INVALID_TRANSITION',
    );
  });

  it('lists with filters by status, spec, requirement and scope', async () => {
    const a = await proposeDecision(ctx(t.contributor), t.key, input({ title: 'A' }));
    const b = await proposeDecision(
      ctx(t.contributor),
      t.key,
      input({ title: 'B', scope: 'spec', specs: ['SPEC-2'], requirements: [] }),
    );
    const c = await proposeDecision(
      ctx(t.contributor),
      t.key,
      input({ title: 'C', specs: [], requirements: ['REQ-1.2'] }),
    );
    await acceptDecision(ctx(t.maintainer), t.key, a.key, 1);
    const keys = async (f: Parameters<typeof listDecisions>[2]) =>
      (await listDecisions(ctx(t.reader), t.key, f)).map((d) => d.key);
    expect(await keys({})).toEqual([a.key, b.key, c.key]);
    expect(await keys({ status: ['accepted'] })).toEqual([a.key]);
    expect(await keys({ status: ['proposed', 'rejected'] })).toEqual([b.key, c.key]);
    expect(await keys({ scope: 'spec' })).toEqual([b.key]);
    expect(await keys({ spec: 'SPEC-1' })).toEqual([a.key, c.key]);
    expect(await keys({ spec: 'SPEC-2' })).toEqual([b.key]);
    expect(await keys({ requirement: 'REQ-1.2' })).toEqual([c.key]);
    expect(await keys({ requirement: 'REQ-1.1', status: ['proposed'] })).toEqual([]);
    const summary = (await listDecisions(ctx(t.reader), t.key, { scope: 'spec' }))[0];
    expect(summary).toEqual({
      key: b.key,
      number: b.number,
      title: 'B',
      status: 'proposed',
      scope: 'spec',
      date: today(),
      specs: ['SPEC-2'],
      requirements: [],
      origin: { kind: 'human', actor: 'Carl', task: null },
    });
  });

  it('navigates REQ -> ADR and ADR -> REQ', async () => {
    const a = await proposeDecision(
      ctx(t.contributor),
      t.key,
      input({ title: 'A', requirements: ['REQ-1.1', 'REQ-1.2'] }),
    );
    const b = await proposeDecision(
      ctx(t.contributor),
      t.key,
      input({ title: 'B', specs: ['SPEC-1'], requirements: [] }),
    );
    await proposeDecision(
      ctx(t.contributor),
      t.key,
      input({ title: 'C', specs: ['SPEC-2'], requirements: [] }),
    );

    const trace = await getRequirementTrace(ctx(t.reader), t.key, 'REQ-1.1');
    expect(trace).toMatchObject({
      key: 'REQ-1.1',
      spec: 'SPEC-1',
      priority: 'must',
      text: 'Pay by card',
      revision: 1,
      criteria: [{ key: 'AC-1.1.1', text: 'Given a card' }],
    });
    expect(trace.decisions.map((d) => d.key)).toEqual([a.key]);
    // ... and back: the decision lists the requirement.
    expect((await getDecision(ctx(t.reader), t.key, a.key)).requirements).toContain('REQ-1.1');

    const spec = await getSpecTrace(ctx(t.reader), t.key, 'SPEC-1');
    expect(spec.spec).toBe('SPEC-1');
    expect(spec.decisions.map((d) => d.key)).toEqual([a.key, b.key]);
    expect(spec.requirements).toEqual([
      { key: 'REQ-1.1', decisions: [a.key] },
      { key: 'REQ-1.2', decisions: [a.key] },
      { key: 'REQ-1.3', decisions: [] },
    ]);
    await expectCode(getRequirementTrace(ctx(t.reader), t.key, 'REQ-1.9'), 'NOT_FOUND');
    await expectCode(getRequirementTrace(ctx(t.reader), t.key, 'REQ-x'), 'NOT_FOUND');
    await expectCode(getSpecTrace(ctx(t.reader), t.key, 'SPEC-9'), 'NOT_FOUND');
    await expectCode(getSpecTrace(ctx(t.outsider), t.key, 'SPEC-1'), 'NOT_FOUND');
  });

  it('a requirement trace prefers the approved revision, otherwise the latest containing it', async () => {
    const draft = await createDraft(ctx(t.contributor), t.key, 'SPEC-1');
    await updateDraft(
      ctx(t.contributor),
      t.key,
      'SPEC-1',
      2,
      {
        requirements: [
          { number: 1, priority: 'must', text: 'Pay by card (changed)', criteria: [] },
          { priority: 'must', text: 'Pay by wallet', criteria: [] },
        ],
      },
      draft.revision.version,
    );
    expect((await getRequirementTrace(ctx(t.reader), t.key, 'REQ-1.1')).text).toBe('Pay by card');
    expect(await getRequirementTrace(ctx(t.reader), t.key, 'REQ-1.4')).toMatchObject({
      text: 'Pay by wallet',
      revision: 2,
    });
  });
});
