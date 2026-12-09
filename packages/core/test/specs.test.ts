import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentActor, AgentScope } from '../src/actor.ts';
import { auditHash } from '../src/audit.ts';
import { setAgentScopeResolver } from '../src/context.ts';
import { updateProject } from '../src/services/projects.ts';
import {
  approveRevision,
  archiveSpec,
  createDraft,
  createSpec,
  diffRevisions,
  getSpec,
  listRevisions,
  listSpecs,
  rejectRevision,
  submitRevision,
  updateDraft,
  updateSpecMeta,
  withdrawRevision,
  type SpecContentInput,
  type SpecView,
} from '../src/services/specs.ts';
import { auditOf, ctx, db, expectCode, makeAgent, makeTeam, type Team } from './helpers.ts';

type Req = SpecContentInput['requirements'] extends (infer R)[] | undefined ? R : never;

const req = (text: string, criteria: string[] = [], number?: number): Req => ({
  ...(number !== undefined && { number }),
  priority: 'must',
  text,
  criteria: criteria.map((c) => ({ text: c })),
});

/** Content of a view as input again (keeps all numbers). */
function asInput(v: SpecView): SpecContentInput {
  return {
    context: v.content.context,
    goals: v.content.goals,
    nonGoals: v.content.nonGoals,
    constraints: v.content.constraints,
    openQuestions: v.content.openQuestions,
    requirements: v.content.requirements.map((r) => ({
      number: r.number,
      priority: r.priority,
      text: r.text,
      criteria: r.criteria.map((a) => ({ number: a.number, text: a.text })),
    })),
  };
}

const keys = (v: SpecView) => v.content.requirements.map((r) => r.key);

let t: Team;
beforeEach(async () => {
  t = await makeTeam();
});

/** Spec with revision 1 approved (author: contributor, approver: maintainer). */
async function approvedSpec(
  requirements: Req[] = [req('A', ['a1']), req('B'), req('C', ['c1'])],
): Promise<SpecView> {
  const s = await createSpec(ctx(t.contributor), t.key, {
    title: 'Spec',
    content: { requirements },
  });
  await submitRevision(ctx(t.contributor), t.key, s.key, 1, 1);
  return approveRevision(ctx(t.maintainer), t.key, s.key, 1, 2);
}

describe('spec creation and stable IDs', () => {
  it('creates revision 1 as draft based on nothing, numbers requirements and criteria', async () => {
    const s = await createSpec(ctx(t.contributor), t.key, {
      title: ' Login ',
      tags: ['auth'],
      content: { context: 'Why\r\n\r\n', requirements: [req('R1', ['x', 'y']), req('R2')] },
    });
    expect(s).toMatchObject({
      key: 'SPEC-1',
      number: 1,
      title: 'Login',
      owner: 'Carl',
      tags: ['auth'],
      archived: false,
      version: 1,
      latestApprovedRevision: null,
      revision: {
        number: 1,
        status: 'draft',
        basedOn: null,
        baseOutdated: false,
        approved: false,
        author: 'Carl',
        authorKind: 'human',
        version: 1,
        approvedBy: [],
      },
    });
    expect(s.content.context).toBe('Why');
    expect(s.content.requirements).toEqual([
      {
        key: 'REQ-1.1',
        number: 1,
        priority: 'must',
        text: 'R1',
        criteria: [
          { key: 'AC-1.1.1', number: 1, text: 'x' },
          { key: 'AC-1.1.2', number: 2, text: 'y' },
        ],
      },
      { key: 'REQ-1.2', number: 2, priority: 'must', text: 'R2', criteria: [] },
    ]);
  });

  it('readers cannot create specs (FORBIDDEN), non-members see NOT_FOUND', async () => {
    await expectCode(createSpec(ctx(t.reader), t.key, { title: 'x' }), 'FORBIDDEN');
    await expectCode(createSpec(ctx(t.outsider), t.key, { title: 'x' }), 'NOT_FOUND');
    await expectCode(getSpec(ctx(t.outsider), t.key, 'SPEC-1'), 'NOT_FOUND');
  });

  it('numbers in the input of a new spec are rejected (nothing to refer to)', async () => {
    await expectCode(
      createSpec(ctx(t.contributor), t.key, {
        title: 'x',
        content: { requirements: [req('A', [], 1)] },
      }),
      'VALIDATION_FAILED',
    );
  });

  it('AC-1.4.1: an acceptance criterion needs a requirement; empty texts are rejected', async () => {
    await expectCode(
      createSpec(ctx(t.contributor), t.key, {
        title: 'x',
        content: { criteria: [{ text: 'orphan' }] } as never,
      }),
      'VALIDATION_FAILED',
    );
    await expectCode(
      createSpec(ctx(t.contributor), t.key, { title: 'x', content: { requirements: [req('  ')] } }),
      'VALIDATION_FAILED',
    );
  });

  it('AC-1.4.2: criteria without Given/When/Then are accepted', async () => {
    const s = await createSpec(ctx(t.contributor), t.key, {
      title: 'x',
      content: { requirements: [req('A', ['just text'])] },
    });
    expect(s.content.requirements[0]!.criteria[0]!.text).toBe('just text');
  });

  it('AC-1.2.1: spec numbers are never reused, also after archiving', async () => {
    await createSpec(ctx(t.contributor), t.key, { title: 'one' });
    const two = await createSpec(ctx(t.contributor), t.key, { title: 'two' });
    await archiveSpec(ctx(t.maintainer), t.key, two.key, 1);
    const three = await createSpec(ctx(t.contributor), t.key, { title: 'three' });
    expect(three.key).toBe('SPEC-3');
    expect((await listSpecs(ctx(t.reader), t.key)).map((s) => s.key)).toEqual(['SPEC-1', 'SPEC-3']);
    expect(
      (await listSpecs(ctx(t.reader), t.key, { includeArchived: true })).map((s) => s.key),
    ).toEqual(['SPEC-1', 'SPEC-2', 'SPEC-3']);
  });

  it('AC-1.3.1: a deleted requirement number is not reused; parallel drafts never share new numbers', async () => {
    const v1 = await approvedSpec([req('A'), req('B'), req('C')]);
    expect(keys(v1)).toEqual(['REQ-1.1', 'REQ-1.2', 'REQ-1.3']);
    const d2 = await createDraft(ctx(t.contributor), t.key, v1.key);
    expect(d2.revision).toMatchObject({ number: 2, basedOn: 1, status: 'draft' });
    expect(keys(d2)).toEqual(keys(v1));
    const input = asInput(d2);
    input.requirements = [...input.requirements!.slice(0, 2), req('D')];
    const u2 = await updateDraft(ctx(t.contributor), t.key, v1.key, 2, input, 1);
    expect(keys(u2)).toEqual(['REQ-1.1', 'REQ-1.2', 'REQ-1.4']);

    const d3 = await createDraft(ctx(t.maintainer), t.key, v1.key, {
      content: { requirements: [req('E')] },
    });
    expect(keys(d3)).toEqual(['REQ-1.5']);
    // Re-adding a removed number that exists in the base is allowed; an unknown one is not.
    const again = asInput(u2);
    again.requirements!.push(req('C again', [], 3));
    expect(keys(await updateDraft(ctx(t.contributor), t.key, v1.key, 2, again, 2))).toEqual([
      'REQ-1.1',
      'REQ-1.2',
      'REQ-1.4',
      'REQ-1.3',
    ]);
    await expectCode(
      updateDraft(ctx(t.contributor), t.key, v1.key, 2, { requirements: [req('X', [], 99)] }, 3),
      'VALIDATION_FAILED',
    );
    // REQ-1.5 lives only in draft 3, not in draft 2 or its base.
    await expectCode(
      updateDraft(ctx(t.contributor), t.key, v1.key, 2, { requirements: [req('X', [], 5)] }, 3),
      'VALIDATION_FAILED',
    );
    await expectCode(
      updateDraft(
        ctx(t.contributor),
        t.key,
        v1.key,
        2,
        { requirements: [req('X', [], 1), req('Y', [], 1)] },
        3,
      ),
      'VALIDATION_FAILED',
    );
  });

  it('AC-1.3.1 for criteria: criterion numbers are per requirement and never reused', async () => {
    const v1 = await approvedSpec([req('A', ['a1', 'a2'])]);
    const d = await createDraft(ctx(t.contributor), t.key, v1.key);
    const input = asInput(d);
    input.requirements![0]!.criteria = [{ number: 1, text: 'a1' }, { text: 'a3' }];
    const u = await updateDraft(ctx(t.contributor), t.key, v1.key, 2, input, 1);
    expect(u.content.requirements[0]!.criteria.map((c) => c.key)).toEqual(['AC-1.1.1', 'AC-1.1.3']);
    input.requirements![0]!.criteria = [{ number: 7, text: 'nope' }];
    await expectCode(
      updateDraft(ctx(t.contributor), t.key, v1.key, 2, input, 2),
      'VALIDATION_FAILED',
    );
    // A criterion number may not be moved to another requirement.
    await expectCode(
      updateDraft(
        ctx(t.contributor),
        t.key,
        v1.key,
        2,
        { requirements: [{ priority: 'must', text: 'new', criteria: [{ number: 1, text: 'x' }] }] },
        2,
      ),
      'VALIDATION_FAILED',
    );
  });

  it('AC-1.3.2: a requirement keeps its ID when its text changes', async () => {
    const v1 = await approvedSpec([req('Old text')]);
    const d = await createDraft(ctx(t.contributor), t.key, v1.key);
    const input = asInput(d);
    input.requirements![0]!.text = 'New text';
    input.requirements![0]!.priority = 'should';
    const u = await updateDraft(ctx(t.contributor), t.key, v1.key, 2, input, 1);
    expect(u.content.requirements).toEqual([
      { key: 'REQ-1.1', number: 1, priority: 'should', text: 'New text', criteria: [] },
    ]);
  });
});

describe('revision lifecycle', () => {
  it('draft -> in review -> draft -> in review -> approved, versions increase', async () => {
    const s = await createSpec(ctx(t.contributor), t.key, { title: 'x' });
    const sub = await submitRevision(ctx(t.contributor), t.key, s.key, 1, 1);
    expect(sub.revision).toMatchObject({
      status: 'in_review',
      version: 2,
      submittedAt: expect.any(String),
    });
    const wd = await withdrawRevision(ctx(t.contributor), t.key, s.key, 1, 2);
    expect(wd.revision).toMatchObject({ status: 'draft', version: 3, submittedAt: null });
    await submitRevision(ctx(t.contributor), t.key, s.key, 1, 3);
    const ap = await approveRevision(ctx(t.maintainer), t.key, s.key, 1, 4);
    expect(ap.revision).toMatchObject({
      status: 'approved',
      approved: true,
      version: 5,
      approvedBy: ['Maria'],
      approvedAt: expect.any(String),
    });
    expect(ap.latestApprovedRevision).toBe(1);
  });

  it('in review -> rejected (maintainer only); rejected is final', async () => {
    const s = await createSpec(ctx(t.contributor), t.key, { title: 'x' });
    await submitRevision(ctx(t.contributor), t.key, s.key, 1, 1);
    await expectCode(rejectRevision(ctx(t.contributor), t.key, s.key, 1, 2), 'FORBIDDEN');
    const r = await rejectRevision(ctx(t.maintainer), t.key, s.key, 1, 2);
    expect(r.revision.status).toBe('rejected');
    await expectCode(submitRevision(ctx(t.contributor), t.key, s.key, 1, 3), 'INVALID_TRANSITION');
    await expectCode(
      withdrawRevision(ctx(t.contributor), t.key, s.key, 1, 3),
      'INVALID_TRANSITION',
    );
    await expectCode(approveRevision(ctx(t.maintainer), t.key, s.key, 1, 3), 'INVALID_TRANSITION');
    await expectCode(rejectRevision(ctx(t.maintainer), t.key, s.key, 1, 3), 'INVALID_TRANSITION');
    await expectCode(updateDraft(ctx(t.contributor), t.key, s.key, 1, {}, 3), 'REVISION_IMMUTABLE');
  });

  it('invalid transitions are rejected', async () => {
    const s = await createSpec(ctx(t.contributor), t.key, { title: 'x' });
    await expectCode(approveRevision(ctx(t.maintainer), t.key, s.key, 1, 1), 'INVALID_TRANSITION');
    await expectCode(rejectRevision(ctx(t.maintainer), t.key, s.key, 1, 1), 'INVALID_TRANSITION');
    await expectCode(
      withdrawRevision(ctx(t.contributor), t.key, s.key, 1, 1),
      'INVALID_TRANSITION',
    );
    await submitRevision(ctx(t.contributor), t.key, s.key, 1, 1);
    await expectCode(submitRevision(ctx(t.contributor), t.key, s.key, 1, 2), 'INVALID_TRANSITION');
    await expectCode(updateDraft(ctx(t.contributor), t.key, s.key, 1, {}, 2), 'REVISION_IMMUTABLE');
    await approveRevision(ctx(t.maintainer), t.key, s.key, 1, 2);
    for (const op of [
      () => submitRevision(ctx(t.contributor), t.key, s.key, 1, 3),
      () => withdrawRevision(ctx(t.contributor), t.key, s.key, 1, 3),
      () => approveRevision(ctx(t.maintainer2), t.key, s.key, 1, 3),
      () => rejectRevision(ctx(t.maintainer), t.key, s.key, 1, 3),
    ]) {
      await expectCode(op(), 'INVALID_TRANSITION');
    }
    await expectCode(getSpec(ctx(t.reader), t.key, s.key, { revision: 9 }), 'NOT_FOUND');
    await expectCode(submitRevision(ctx(t.contributor), t.key, s.key, 9, 1), 'NOT_FOUND');
    await expectCode(getSpec(ctx(t.reader), t.key, 'SPEC-99'), 'NOT_FOUND');
    await expectCode(getSpec(ctx(t.reader), t.key, 'nonsense'), 'NOT_FOUND');
  });

  it('optimistic locking on revisions and spec meta', async () => {
    const s = await createSpec(ctx(t.contributor), t.key, { title: 'x' });
    await expectCode(
      updateDraft(ctx(t.contributor), t.key, s.key, 1, {}, undefined),
      'PRECONDITION_REQUIRED',
    );
    await expectCode(updateDraft(ctx(t.contributor), t.key, s.key, 1, {}, 5), 'VERSION_MISMATCH');
    await expectCode(submitRevision(ctx(t.contributor), t.key, s.key, 1, 2), 'VERSION_MISMATCH');
    const u = await updateDraft(ctx(t.contributor), t.key, s.key, 1, { goals: 'G' }, 1);
    expect(u.revision.version).toBe(2);
    await expectCode(updateDraft(ctx(t.contributor), t.key, s.key, 1, {}, 1), 'VERSION_MISMATCH');
    await expectCode(
      updateSpecMeta(ctx(t.contributor), t.key, s.key, { title: 'y' }, undefined),
      'PRECONDITION_REQUIRED',
    );
    const m = await updateSpecMeta(
      ctx(t.contributor),
      t.key,
      s.key,
      { title: 'y', tags: ['a'], owner: 'Team' },
      1,
    );
    expect(m).toMatchObject({ title: 'y', tags: ['a'], owner: 'Team', version: 2 });
    await expectCode(
      updateSpecMeta(ctx(t.contributor), t.key, s.key, { title: 'z' }, 1),
      'VERSION_MISMATCH',
    );
    await expectCode(archiveSpec(ctx(t.maintainer), t.key, s.key, 1), 'VERSION_MISMATCH');
  });

  it('AC-1.16.2: readers cannot edit drafts; contributors cannot archive', async () => {
    const s = await createSpec(ctx(t.contributor), t.key, { title: 'x' });
    await expectCode(updateDraft(ctx(t.reader), t.key, s.key, 1, { goals: 'x' }, 1), 'FORBIDDEN');
    await expectCode(createDraft(ctx(t.reader), t.key, s.key), 'FORBIDDEN');
    await expectCode(submitRevision(ctx(t.reader), t.key, s.key, 1, 1), 'FORBIDDEN');
    await expectCode(updateSpecMeta(ctx(t.reader), t.key, s.key, { title: 'y' }, 1), 'FORBIDDEN');
    await expectCode(archiveSpec(ctx(t.contributor), t.key, s.key, 1), 'FORBIDDEN');
    // Humans with the role may edit drafts of other humans.
    expect(
      (await updateDraft(ctx(t.maintainer), t.key, s.key, 1, { goals: 'x' }, 1)).content.goals,
    ).toBe('x');
  });

  it('archived specs cannot be changed', async () => {
    const s = await createSpec(ctx(t.contributor), t.key, { title: 'x' });
    const a = await archiveSpec(ctx(t.maintainer), t.key, s.key, 1);
    expect(a).toMatchObject({ archived: true, version: 2 });
    await expectCode(updateDraft(ctx(t.contributor), t.key, s.key, 1, {}, 1), 'INVALID_TRANSITION');
    await expectCode(createDraft(ctx(t.contributor), t.key, s.key), 'INVALID_TRANSITION');
    await expectCode(archiveSpec(ctx(t.maintainer), t.key, s.key, 2), 'INVALID_TRANSITION');
    expect((await getSpec(ctx(t.reader), t.key, s.key)).archived).toBe(true);
  });

  it('getSpec defaults to the latest approved revision; drafts only on request and flagged', async () => {
    const s = await createSpec(ctx(t.contributor), t.key, { title: 'x', content: { goals: 'v1' } });
    const none = await getSpec(ctx(t.reader), t.key, s.key);
    expect(none.revision).toMatchObject({ number: 1, status: 'draft', approved: false });
    await submitRevision(ctx(t.contributor), t.key, s.key, 1, 1);
    await approveRevision(ctx(t.maintainer), t.key, s.key, 1, 2);
    await createDraft(ctx(t.contributor), t.key, s.key, { content: { goals: 'v2' } });
    const def = await getSpec(ctx(t.reader), t.key, s.key);
    expect(def.revision).toMatchObject({ number: 1, approved: true });
    expect(def.content.goals).toBe('v1');
    const latest = await getSpec(ctx(t.reader), t.key, s.key, { revision: 'latest' });
    expect(latest.revision).toMatchObject({
      number: 2,
      status: 'draft',
      approved: false,
      basedOn: 1,
      baseOutdated: false,
    });
    expect(latest.content.goals).toBe('v2');
    expect((await getSpec(ctx(t.reader), t.key, s.key, { revision: 2 })).revision.number).toBe(2);
    expect(await listRevisions(ctx(t.reader), t.key, s.key)).toMatchObject([
      {
        number: 1,
        status: 'approved',
        basedOn: null,
        author: 'Carl',
        approvedAt: expect.any(String),
        version: 3,
      },
      { number: 2, status: 'draft', basedOn: 1, author: 'Carl', approvedAt: null, version: 1 },
    ]);
    expect(await listSpecs(ctx(t.reader), t.key)).toEqual([
      {
        key: s.key,
        number: 1,
        title: 'x',
        owner: 'Carl',
        tags: [],
        archived: false,
        latestApprovedRevision: 1,
        latestRevision: 2,
        latestStatus: 'draft',
        openDrafts: 1,
      },
    ]);
  });
});

describe('approval rules', () => {
  it('AC-1.14.1: the author may not approve by default; allowed with authorMayApprove', async () => {
    const s = await createSpec(ctx(t.maintainer), t.key, { title: 'x' });
    await submitRevision(ctx(t.maintainer), t.key, s.key, 1, 1);
    const err = await approveRevision(ctx(t.maintainer), t.key, s.key, 1, 2).catch((e) => e);
    expect(err).toMatchObject({ code: 'FORBIDDEN', message: expect.stringContaining('author') });
    await updateProject(ctx(t.admin), t.key, { authorMayApprove: true }, 1);
    const ok = await approveRevision(ctx(t.maintainer), t.key, s.key, 1, 2);
    expect(ok.revision.status).toBe('approved');
  });

  it('only maintainers/admins approve; contributors get FORBIDDEN', async () => {
    const s = await createSpec(ctx(t.contributor), t.key, { title: 'x' });
    await submitRevision(ctx(t.contributor), t.key, s.key, 1, 1);
    await expectCode(approveRevision(ctx(t.contributor), t.key, s.key, 1, 2), 'FORBIDDEN');
    await expectCode(approveRevision(ctx(t.reader), t.key, s.key, 1, 2), 'FORBIDDEN');
    expect((await approveRevision(ctx(t.admin), t.key, s.key, 1, 2)).revision.status).toBe(
      'approved',
    );
  });

  it('AC-1.14.3: agents get HUMAN_APPROVAL_REQUIRED with a hint to request a review', async () => {
    const s = await createSpec(ctx(t.contributor), t.key, { title: 'x' });
    await submitRevision(ctx(t.contributor), t.key, s.key, 1, 1);
    const err = await approveRevision(ctx(makeAgent()), t.key, s.key, 1, 2).catch((e) => e);
    expect(err).toMatchObject({
      code: 'HUMAN_APPROVAL_REQUIRED',
      hint: expect.stringContaining('review'),
    });
    await expectCode(
      rejectRevision(ctx(makeAgent()), t.key, s.key, 1, 2),
      'HUMAN_APPROVAL_REQUIRED',
    );
  });

  it('AC-1.5.2: approving revision 2 supersedes revision 1 in the same transaction', async () => {
    const v1 = await approvedSpec();
    await createDraft(ctx(t.contributor), t.key, v1.key);
    await submitRevision(ctx(t.contributor), t.key, v1.key, 2, 1);
    const { entries } = await auditOf(async () => {
      const v2 = await approveRevision(ctx(t.maintainer), t.key, v1.key, 2, 2);
      expect(v2.revision).toMatchObject({ number: 2, status: 'approved' });
      expect(v2.latestApprovedRevision).toBe(2);
    });
    expect(entries).toHaveLength(1);
    expect(entries[0]!.after).toMatchObject({ status: 'approved', supersededRevision: 1 });
    const revs = await listRevisions(ctx(t.reader), t.key, v1.key);
    expect(revs.map((r) => [r.number, r.status])).toEqual([
      [1, 'superseded'],
      [2, 'approved'],
    ]);
    expect((await getSpec(ctx(t.reader), t.key, v1.key)).revision.number).toBe(2);
  });

  it('AC-1.5.3: a draft whose base is outdated cannot be approved', async () => {
    const v1 = await approvedSpec();
    await createDraft(ctx(t.contributor), t.key, v1.key);
    await createDraft(ctx(t.contributor), t.key, v1.key);
    await submitRevision(ctx(t.contributor), t.key, v1.key, 2, 1);
    await submitRevision(ctx(t.contributor), t.key, v1.key, 3, 1);
    await approveRevision(ctx(t.maintainer), t.key, v1.key, 2, 2);
    const r3 = await getSpec(ctx(t.reader), t.key, v1.key, { revision: 3 });
    expect(r3.revision).toMatchObject({ basedOn: 1, baseOutdated: true });
    const err = await approveRevision(ctx(t.maintainer), t.key, v1.key, 3, 2).catch((e) => e);
    expect(err).toMatchObject({
      code: 'BASE_OUTDATED',
      hint: expect.stringContaining('new draft from the latest approved revision (2)'),
    });
    // Nothing changed.
    expect((await getSpec(ctx(t.reader), t.key, v1.key, { revision: 3 })).revision.status).toBe(
      'in_review',
    );
  });

  it('a parallel first draft (based on nothing) cannot be approved once another is approved', async () => {
    const s = await createSpec(ctx(t.contributor), t.key, { title: 'x' });
    await createDraft(ctx(t.contributor), t.key, s.key);
    await submitRevision(ctx(t.contributor), t.key, s.key, 1, 1);
    await submitRevision(ctx(t.contributor), t.key, s.key, 2, 1);
    await approveRevision(ctx(t.maintainer), t.key, s.key, 1, 2);
    await expectCode(approveRevision(ctx(t.maintainer), t.key, s.key, 2, 2), 'BASE_OUTDATED');
  });

  it('required approvals: approvals accumulate, duplicates are rejected, withdrawal clears them', async () => {
    await updateProject(ctx(t.admin), t.key, { requiredApprovals: 2 }, 1);
    const s = await createSpec(ctx(t.contributor), t.key, { title: 'x' });
    await submitRevision(ctx(t.contributor), t.key, s.key, 1, 1);
    const one = await approveRevision(ctx(t.maintainer), t.key, s.key, 1, 2);
    expect(one.revision).toMatchObject({
      status: 'in_review',
      approvedBy: ['Maria'],
      version: 3,
      approved: false,
    });
    await expectCode(approveRevision(ctx(t.maintainer), t.key, s.key, 1, 3), 'CONFLICT');
    const wd = await withdrawRevision(ctx(t.contributor), t.key, s.key, 1, 3);
    expect(wd.revision.approvedBy).toEqual([]);
    await submitRevision(ctx(t.contributor), t.key, s.key, 1, 4);
    await approveRevision(ctx(t.maintainer), t.key, s.key, 1, 5);
    const two = await approveRevision(ctx(t.maintainer2), t.key, s.key, 1, 6);
    expect(two.revision).toMatchObject({ status: 'approved', approvedBy: ['Maria', 'Mona'] });
  });
});

describe('immutability (AC-1.5.1, AC-1.18.2)', () => {
  it('service: approved and superseded revisions reject changes with a hint to create a new revision', async () => {
    const v1 = await approvedSpec();
    const err = await updateDraft(ctx(t.contributor), t.key, v1.key, 1, { goals: 'x' }, 3).catch(
      (e) => e,
    );
    expect(err).toMatchObject({
      code: 'REVISION_IMMUTABLE',
      hint: expect.stringContaining('new draft'),
    });
    await createDraft(ctx(t.contributor), t.key, v1.key);
    await submitRevision(ctx(t.contributor), t.key, v1.key, 2, 1);
    await approveRevision(ctx(t.maintainer), t.key, v1.key, 2, 2);
    await expectCode(
      updateDraft(ctx(t.contributor), t.key, v1.key, 1, { goals: 'x' }, 4),
      'REVISION_IMMUTABLE',
    );
  });

  it('database: frozen revisions and their content cannot be changed even with direct SQL', async () => {
    const v1 = await approvedSpec();
    const spec = await db
      .selectFrom('specs')
      .innerJoin('projects', 'projects.id', 'specs.project_id')
      .select('specs.id')
      .where('projects.key', '=', t.key)
      .executeTakeFirstOrThrow();
    const rev = await db
      .selectFrom('spec_revisions')
      .selectAll()
      .where('spec_id', '=', spec.id)
      .where('number', '=', 1)
      .executeTakeFirstOrThrow();
    const req = await db
      .selectFrom('requirements')
      .selectAll()
      .where('revision_id', '=', rev.id)
      .orderBy('number')
      .executeTakeFirstOrThrow();
    const frozen = /frozen/;
    await expect(
      db.updateTable('spec_revisions').set({ goals: 'hacked' }).where('id', '=', rev.id).execute(),
    ).rejects.toThrow(frozen);
    await expect(
      db.updateTable('spec_revisions').set({ status: 'draft' }).where('id', '=', rev.id).execute(),
    ).rejects.toThrow(frozen);
    await expect(
      db.deleteFrom('spec_revisions').where('id', '=', rev.id).execute(),
    ).rejects.toThrow(frozen);
    await expect(
      db.updateTable('requirements').set({ text: 'hacked' }).where('id', '=', req.id).execute(),
    ).rejects.toThrow(frozen);
    await expect(db.deleteFrom('requirements').where('id', '=', req.id).execute()).rejects.toThrow(
      frozen,
    );
    await expect(
      db
        .insertInto('requirements')
        .values({ revision_id: rev.id, number: 50, priority: 'must', text: 'x', position: 9 })
        .execute(),
    ).rejects.toThrow(frozen);
    await expect(
      db
        .insertInto('acceptance_criteria')
        .values({ requirement_id: req.id, number: 50, text: 'x', position: 9 })
        .execute(),
    ).rejects.toThrow(frozen);
    await expect(
      db
        .updateTable('acceptance_criteria')
        .set({ text: 'x' })
        .where('requirement_id', '=', req.id)
        .execute(),
    ).rejects.toThrow(frozen);

    // Superseded is final as well.
    await createDraft(ctx(t.contributor), t.key, v1.key);
    await submitRevision(ctx(t.contributor), t.key, v1.key, 2, 1);
    await approveRevision(ctx(t.maintainer), t.key, v1.key, 2, 2);
    await expect(
      db
        .updateTable('spec_revisions')
        .set({ status: 'approved' })
        .where('id', '=', rev.id)
        .execute(),
    ).rejects.toThrow(frozen);
    const after = await getSpec(ctx(t.reader), t.key, v1.key, { revision: 1 });
    expect(after.content).toEqual(v1.content);
  });

  it('database: the audit log is append-only (UPDATE, DELETE, TRUNCATE rejected)', async () => {
    await createSpec(ctx(t.contributor), t.key, { title: 'x' });
    const row = await db
      .selectFrom('audit_log')
      .select('id')
      .orderBy('id', 'desc')
      .limit(1)
      .executeTakeFirstOrThrow();
    await expect(
      db.updateTable('audit_log').set({ action: 'x' }).where('id', '=', row.id).execute(),
    ).rejects.toThrow(/append-only/);
    await expect(db.deleteFrom('audit_log').where('id', '=', row.id).execute()).rejects.toThrow(
      /append-only/,
    );
    await expect(sql`truncate audit_log`.execute(db)).rejects.toThrow(/append-only/);
  });
});

describe('audit (AC-1.18.1)', () => {
  it('every write appends exactly one entry with actor, action and before/after', async () => {
    const c = ctx(t.contributor);
    const m = ctx(t.maintainer);
    let key = '';
    const steps: [string, () => Promise<unknown>, string, boolean][] = [
      [
        'spec.created',
        async () =>
          (key = (await createSpec(c, t.key, { title: 'x', content: { requirements: [req('A')] } }))
            .key),
        t.contributor.userId,
        false,
      ],
      [
        'spec.meta_updated',
        () => updateSpecMeta(c, t.key, key, { title: 'y' }, 1),
        t.contributor.userId,
        true,
      ],
      [
        'spec.draft_updated',
        () => updateDraft(c, t.key, key, 1, { goals: 'g', requirements: [req('A2', [], 1)] }, 1),
        t.contributor.userId,
        true,
      ],
      [
        'spec.revision_submitted',
        () => submitRevision(c, t.key, key, 1, 2),
        t.contributor.userId,
        true,
      ],
      [
        'spec.revision_withdrawn',
        () => withdrawRevision(c, t.key, key, 1, 3),
        t.contributor.userId,
        true,
      ],
      [
        'spec.revision_submitted',
        () => submitRevision(c, t.key, key, 1, 4),
        t.contributor.userId,
        true,
      ],
      [
        'spec.revision_approved',
        () => approveRevision(m, t.key, key, 1, 5),
        t.maintainer.userId,
        true,
      ],
      ['spec.draft_created', () => createDraft(c, t.key, key), t.contributor.userId, false],
      [
        'spec.revision_submitted',
        () => submitRevision(c, t.key, key, 2, 1),
        t.contributor.userId,
        true,
      ],
      [
        'spec.revision_rejected',
        () => rejectRevision(m, t.key, key, 2, 2),
        t.maintainer.userId,
        true,
      ],
      ['spec.archived', () => archiveSpec(m, t.key, key, 2), t.maintainer.userId, true],
    ];
    for (const [action, fn, userId, hasBefore] of steps) {
      const { entries, error } = await auditOf(fn);
      expect(error, action).toBeUndefined();
      expect(entries, action).toHaveLength(1);
      const e = entries[0]!;
      expect(e).toMatchObject({
        action,
        actor_kind: 'human',
        actor_user_id: userId,
        project_id: expect.any(String),
      });
      expect(e.after, action).not.toBeNull();
      if (hasBefore) expect(e.before, action).not.toBeNull();
      else expect(e.before, action).toBeNull();
    }
    const updated = await db
      .selectFrom('audit_log')
      .selectAll()
      .where('action', '=', 'spec.draft_updated')
      .where('object_id', '=', `${t.key}/${key}/1`)
      .executeTakeFirstOrThrow();
    expect(updated.before).toMatchObject({
      content: { goals: '', requirements: [{ key: 'REQ-1.1', text: 'A' }] },
    });
    expect(updated.after).toMatchObject({
      content: { goals: 'g', requirements: [{ key: 'REQ-1.1', text: 'A2' }] },
    });
  });

  it('failed writes leave no audit entry', async () => {
    const s = await createSpec(ctx(t.contributor), t.key, { title: 'x' });
    const { entries, error } = await auditOf(() =>
      approveRevision(ctx(t.maintainer), t.key, s.key, 1, 1),
    );
    expect(error).toMatchObject({ code: 'INVALID_TRANSITION' });
    expect(entries).toHaveLength(0);
    const r2 = await auditOf(() =>
      updateDraft(ctx(t.contributor), t.key, s.key, 1, { requirements: [req('x', [], 42)] }, 1),
    );
    expect(r2.error).toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(r2.entries).toHaveLength(0);
  });

  it('entries form a verifiable hash chain', async () => {
    await createSpec(ctx(t.contributor), t.key, { title: 'x' });
    await createSpec(ctx(t.contributor), t.key, { title: 'y' });
    const rows = await db
      .selectFrom('audit_log')
      .selectAll()
      .orderBy('id', 'desc')
      .limit(3)
      .execute();
    const [last, prev] = rows;
    expect(last!.prev_hash).toBe(prev!.hash);
    const { id: _id, hash, ...rest } = last!;
    expect(auditHash({ ...rest, before: rest.before, after: rest.after })).toBe(hash);
  });
});

describe('diff (AC-1.6.1)', () => {
  it('reports changed requirement text and added criterion by stable ID', async () => {
    const v1 = await approvedSpec([req('One'), req('Two'), req('Three', ['t1'])]);
    expect(v1.key).toBe('SPEC-1');
    const d = await createDraft(ctx(t.contributor), t.key, v1.key);
    const input = asInput(d);
    input.requirements![1]!.text = 'Two, changed';
    input.requirements![2]!.criteria!.push({ text: 't2' });
    input.goals = 'new goal';
    await updateDraft(ctx(t.contributor), t.key, v1.key, 2, input, 1);
    const diff = await diffRevisions(ctx(t.reader), t.key, v1.key, 1, 2);
    const r2 = diff.requirements.find((r) => r.key === 'REQ-1.2');
    expect(r2).toMatchObject({
      change: 'changed',
      before: { text: 'Two' },
      after: { text: 'Two, changed' },
    });
    const r3 = diff.requirements.find((r) => r.key === 'REQ-1.3')!;
    expect(r3.change).toBe('unchanged');
    expect(r3.criteria).toEqual([
      { key: 'AC-1.3.1', change: 'unchanged', before: 't1', after: 't1' },
      { key: 'AC-1.3.2', change: 'added', before: null, after: 't2' },
    ]);
    expect(diff.requirements.find((r) => r.key === 'REQ-1.1')!.change).toBe('unchanged');
    expect(diff.sections.find((s) => s.section === 'goals')).toMatchObject({
      change: 'changed',
      after: 'new goal',
    });
    await expectCode(diffRevisions(ctx(t.reader), t.key, v1.key, 1, 9), 'NOT_FOUND');
  });
});

describe('agents (scopes resolved by the agent module)', () => {
  const scopes = new Map<string, AgentScope>();
  beforeEach(() => {
    scopes.clear();
    setAgentScopeResolver(async (_db, agent: AgentActor) => scopes.get(agent.agentId));
  });
  afterEach(() => setAgentScopeResolver(null));

  it('propose agents create and edit only their own drafts, submit, but never approve', async () => {
    const bot = makeAgent('bot');
    const other = makeAgent('other');
    const reader = makeAgent('reader');
    scopes.set(bot.agentId, 'propose');
    scopes.set(other.agentId, 'propose');
    scopes.set(reader.agentId, 'read');
    const v1 = await approvedSpec();

    const { entries } = await auditOf(() =>
      createDraft(ctx(bot), t.key, v1.key, { content: { goals: 'proposal' } }),
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      actor_kind: 'agent',
      actor_agent_id: bot.agentId,
      actor_token_id: bot.tokenId,
      actor_user_id: null,
    });
    const d = await getSpec(ctx(bot), t.key, v1.key, { revision: 2 });
    expect(d.revision).toMatchObject({ authorKind: 'agent', author: 'bot', approved: false });

    expect(
      (await updateDraft(ctx(bot), t.key, v1.key, 2, { goals: 'better' }, 1)).content.goals,
    ).toBe('better');
    await expectCode(updateDraft(ctx(other), t.key, v1.key, 2, { goals: 'mine' }, 2), 'FORBIDDEN');
    const human = await createDraft(ctx(t.contributor), t.key, v1.key);
    await expectCode(
      updateDraft(ctx(bot), t.key, v1.key, human.revision.number, { goals: 'x' }, 1),
      'FORBIDDEN',
    );
    // Humans may edit agent drafts.
    await updateDraft(ctx(t.contributor), t.key, v1.key, 2, { goals: 'edited by human' }, 2);

    await submitRevision(ctx(bot), t.key, v1.key, 2, 3);
    await expectCode(approveRevision(ctx(bot), t.key, v1.key, 2, 4), 'HUMAN_APPROVAL_REQUIRED');
    await expectCode(updateSpecMeta(ctx(bot), t.key, v1.key, { title: 'x' }, 1), 'FORBIDDEN');
    await expectCode(archiveSpec(ctx(bot), t.key, v1.key, 1), 'SCOPE_INSUFFICIENT');
    // The approved revision is untouched (AC-1.20.2).
    expect((await getSpec(ctx(bot), t.key, v1.key)).content).toEqual(v1.content);

    await expectCode(createDraft(ctx(reader), t.key, v1.key), 'SCOPE_INSUFFICIENT');
    expect((await getSpec(ctx(reader), t.key, v1.key)).revision.number).toBe(1);
    await expectCode(getSpec(ctx(makeAgent()), t.key, v1.key), 'FORBIDDEN');
  });
});
