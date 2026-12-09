import { beforeEach, describe, expect, it } from 'vitest';
import {
  acceptDecision,
  decisionExcerpt,
  getDecision,
  listDecisions,
  proposeDecision,
} from '../src/services/decisions.ts';
import { addTaskEvidence, createPlan, createTask } from '../src/services/plans.ts';
import { search } from '../src/services/search.ts';
import {
  approveRevision,
  createDraft,
  createSpec,
  submitRevision,
  type SpecContentInput,
} from '../src/services/specs.ts';
import { getDecisionTrace, getRequirementTrace } from '../src/services/trace.ts';
import { ctx, expectCode, makeScopedAgent, makeTeam, type Team } from './helpers.ts';

/** UX concept docs/ux/traceability-ux.md, backend additions B1–B5. */

let t: Team;
const S = 'SPEC-1';

const DECISION_MD = `Some intro that is a heading-less paragraph? No: lists come first here.

- On approval of revision N, every plan bound to an **earlier** revision is marked
  stale. See [ADR-7](https://example.test/adr-7).
- Second item is not part of the excerpt.`;

/** r1: REQ-1.1 (AC-1.1.1), REQ-1.2, REQ-1.3 (AC-1.3.1); r2 drops REQ-1.3; r3 (draft) adds REQ-1.4. */
function content(drop3 = false, add4 = false): SpecContentInput {
  return {
    requirements: [
      { number: 1, priority: 'must', text: 'Pay by card', criteria: [{ number: 1, text: 'Card' }] },
      { number: 2, priority: 'must', text: 'Pay by invoice' },
      ...(drop3
        ? []
        : [
            {
              number: 3,
              priority: 'should' as const,
              text: 'Refunds',
              criteria: [{ number: 1, text: 'Given a refund' }],
            },
          ]),
      ...(add4 ? [{ priority: 'could' as const, text: 'Gift cards' }] : []),
    ],
  };
}

beforeEach(async () => {
  t = await makeTeam();
  await createSpec(ctx(t.contributor), t.key, {
    title: 'Checkout',
    content: {
      context: 'Selling things online.',
      requirements: content().requirements!.map((r) => ({
        priority: r.priority,
        text: r.text,
        criteria: (r.criteria ?? []).map((a) => ({ text: a.text })),
      })),
    },
  });
  await submitRevision(ctx(t.contributor), t.key, S, 1, 1);
  await approveRevision(ctx(t.maintainer), t.key, S, 1, 2);
});

async function approveNext(c: SpecContentInput) {
  const d = await createDraft(ctx(t.contributor), t.key, S, { content: c });
  const n = d.revision.number;
  await submitRevision(ctx(t.contributor), t.key, S, n, 1);
  await approveRevision(ctx(t.maintainer), t.key, S, n, 2);
}

/** ADR-1 accepted (REQ-1.1, REQ-1.3, SPEC-1); TASK-1 (REQ-1.1, 2 evidence), TASK-2 (REQ-1.3). */
async function seed() {
  const d = await proposeDecision(ctx(t.contributor), t.key, {
    title: 'Stale rules',
    scope: 'spec',
    decision: DECISION_MD,
    specs: [S],
    requirements: ['REQ-1.3', 'REQ-1.1'],
  });
  await acceptDecision(ctx(t.maintainer), t.key, d.key, d.version);
  const plan = await createPlan(ctx(t.contributor), t.key, { spec: S, title: 'Build' });
  const a = await createTask(ctx(t.contributor), t.key, plan.key, {
    title: 'Cards',
    requirements: ['REQ-1.1'],
  });
  await addTaskEvidence(ctx(t.contributor), t.key, a.key, {
    type: 'pr',
    url: 'https://git.example/pr/1',
    label: 'PR 1',
  });
  await addTaskEvidence(ctx(t.contributor), t.key, a.key, {
    type: 'test_run',
    url: 'https://ci.example/run/7',
  });
  await createTask(ctx(t.contributor), t.key, plan.key, {
    title: 'Refunds',
    requirements: ['REQ-1.3'],
  });
}

describe('B1: decision excerpt', () => {
  it('takes the first paragraph, strips Markdown and cuts at 280 characters', () => {
    expect(decisionExcerpt('')).toBe('');
    expect(decisionExcerpt('# Decision\n\nUse **Postgres** with `pg`, see [docs](http://x).')).toBe(
      'Use Postgres with pg, see docs.',
    );
    expect(decisionExcerpt('First line\ncontinues here.\n\nSecond paragraph.')).toBe(
      'First line continues here.',
    );
    expect(decisionExcerpt('```ts\ncode\n```\n\n> Quoted *text*')).toBe('Quoted text');
    const long = 'word '.repeat(100);
    const e = decisionExcerpt(long);
    expect(e.length).toBeLessThanOrEqual(280);
    expect(e.endsWith('…')).toBe(true);
    expect(e).not.toMatch(/\s…$/);
  });

  it('uses the first list item when the text starts with a list', () => {
    expect(decisionExcerpt('- A is first.\n  Still A.\n- B is second.')).toBe(
      'A is first. Still A.',
    );
    expect(decisionExcerpt('1. One\n2. Two')).toBe('One');
  });

  it('is part of every decision summary (list, trace)', async () => {
    await seed();
    const [d] = await listDecisions(ctx(t.reader), t.key);
    expect(d!.excerpt).toBe(
      'Some intro that is a heading-less paragraph? No: lists come first here.',
    );
    const rt = await getRequirementTrace(ctx(t.reader), t.key, 'REQ-1.1');
    expect(rt.decisions[0]!.excerpt).toBe(d!.excerpt);
    const v = await getDecision(ctx(t.reader), t.key, 'ADR-1');
    expect(decisionExcerpt(v.decision.split('\n\n')[1]!)).toBe(
      'On approval of revision N, every plan bound to an earlier revision is marked stale. See ADR-7.',
    );
  });
});

describe('B3/B4: requirement trace with state, revision and evidence items', () => {
  it('current, removed and draft-only requirements; ?revision', async () => {
    await seed();
    await approveNext(content(true));
    await createDraft(ctx(t.contributor), t.key, S, { content: content(true, true) });

    const cur = await getRequirementTrace(ctx(t.reader), t.key, 'REQ-1.1');
    expect(cur).toMatchObject({ state: 'current', revision: 2, latestApprovedRevision: 2 });
    expect(cur.tasks).toEqual([
      {
        key: 'TASK-1',
        title: 'Cards',
        status: 'todo',
        stale: false,
        plan: 'PLAN-1',
        evidence: 2,
        evidenceItems: [
          { type: 'pr', url: 'https://git.example/pr/1', label: 'PR 1' },
          { type: 'test_run', url: 'https://ci.example/run/7', label: null },
        ],
      },
    ]);
    expect(
      (await getRequirementTrace(ctx(t.reader), t.key, 'REQ-1.1', { revision: 1 })).revision,
    ).toBe(1);

    const removed = await getRequirementTrace(ctx(t.reader), t.key, 'REQ-1.3');
    expect(removed).toMatchObject({
      state: 'removed',
      revision: 1,
      latestApprovedRevision: 2,
      text: 'Refunds',
      criteria: [{ key: 'AC-1.3.1', text: 'Given a refund' }],
      decisions: [{ key: 'ADR-1' }],
      tasks: [{ key: 'TASK-2', stale: true }],
    });

    const draft = await getRequirementTrace(ctx(t.reader), t.key, 'REQ-1.4');
    expect(draft).toMatchObject({ state: 'draft_only', revision: 3, text: 'Gift cards' });
    await expectCode(
      getRequirementTrace(ctx(t.reader), t.key, 'REQ-1.4', { revision: 2 }),
      'NOT_FOUND',
    );
    await expectCode(
      getRequirementTrace(ctx(t.reader), t.key, 'REQ-1.3', { revision: 2 }),
      'NOT_FOUND',
    );
  });
});

describe('B2: decision trace', () => {
  it('lists specs, requirements with state and the tasks with evidence', async () => {
    await seed();
    await approveNext(content(true));
    const dt = await getDecisionTrace(ctx(t.reader), t.key, 'ADR-1');
    expect(dt.decision).toMatchObject({
      key: 'ADR-1',
      status: 'accepted',
      excerpt: expect.any(String),
    });
    expect(dt.specs).toEqual([{ key: S, title: 'Checkout', latestApprovedRevision: 2 }]);
    expect(dt.requirements).toEqual([
      {
        key: 'REQ-1.1',
        spec: S,
        priority: 'must',
        text: 'Pay by card',
        revision: 2,
        state: 'current',
      },
      {
        key: 'REQ-1.3',
        spec: S,
        priority: 'should',
        text: 'Refunds',
        revision: 1,
        state: 'removed',
      },
    ]);
    expect(dt.tasks.map((x) => [x.key, x.plan, x.evidence, x.stale])).toEqual([
      ['TASK-1', 'PLAN-1', 2, false],
      ['TASK-2', 'PLAN-1', 0, true],
    ]);
  });

  it('agents with read scope may read it; non-members get 404', async () => {
    await seed();
    const agent = await makeScopedAgent(t.key, 'read');
    expect((await getDecisionTrace(ctx(agent), t.key, 'ADR-1')).decision.key).toBe('ADR-1');
    await expectCode(getDecisionTrace(ctx(t.outsider), t.key, 'ADR-1'), 'NOT_FOUND');
    await expectCode(getDecisionTrace(ctx(t.reader), t.key, 'ADR-9'), 'NOT_FOUND');
    const empty = await proposeDecision(ctx(t.contributor), t.key, { title: 'Unlinked' });
    expect(await getDecisionTrace(ctx(t.reader), t.key, empty.key)).toMatchObject({
      specs: [],
      requirements: [],
      tasks: [],
    });
  });
});

describe('B5: exact key search', () => {
  it('returns the object with that key first, case-insensitive', async () => {
    await seed();
    const first = async (q: string) => (await search(ctx(t.reader), t.key, q))[0];
    expect(await first('REQ-1.1')).toMatchObject({
      type: 'requirement',
      key: 'REQ-1.1',
      title: 'Pay by card',
      spec: S,
      revision: 1,
      project: t.key,
    });
    expect(await first('  req-1.1 ')).toMatchObject({ type: 'requirement', key: 'REQ-1.1' });
    expect(await first('AC-1.1.1')).toMatchObject({
      type: 'criterion',
      key: 'AC-1.1.1',
      title: 'Card',
      spec: S,
    });
    expect(await first('ADR-1')).toMatchObject({
      type: 'decision',
      key: 'ADR-1',
      title: 'Stale rules',
    });
    expect(await first('task-2')).toMatchObject({ type: 'task', key: 'TASK-2', spec: S });
    expect(await first('PLAN-1')).toMatchObject({ type: 'plan', key: 'PLAN-1', title: 'Build' });
    expect(await first('SPEC-1')).toMatchObject({ type: 'spec', key: S, revision: 1 });
    const hits = await search(ctx(t.reader), t.key, 'REQ-1.1');
    expect(hits.filter((h) => h.key === 'REQ-1.1')).toHaveLength(1);
  });

  it('no hit for unknown keys; types and visibility apply', async () => {
    await seed();
    expect(await search(ctx(t.reader), t.key, 'REQ-9.9')).toEqual([]);
    expect(await search(ctx(t.reader), t.key, 'ADR-77')).toEqual([]);
    expect(
      (await search(ctx(t.reader), t.key, 'REQ-1.1', { types: ['decision'] })).map((h) => h.key),
    ).not.toContain('REQ-1.1');
    expect(await search(ctx(t.reader), t.key, 'PLAN-1', { types: ['plan'] })).toEqual([
      expect.objectContaining({ type: 'plan', key: 'PLAN-1' }),
    ]);
    expect(await search(ctx(t.outsider), null, 'ADR-1')).toEqual([]);
    // Removed requirements are still found (text of the last approved revision with them).
    await approveNext(content(true));
    expect((await search(ctx(t.reader), t.key, 'REQ-1.3'))[0]).toMatchObject({
      key: 'REQ-1.3',
      revision: 1,
    });
  });
});
