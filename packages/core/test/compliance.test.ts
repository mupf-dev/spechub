import { randomBytes } from 'node:crypto';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { HumanActor } from '../src/actor.ts';
import { addDays, utcDay, type ApplicabilityInput } from '../src/compliance-model.ts';
import { getContextBundle } from '../src/services/context-bundle.ts';
import { listAgents } from '../src/services/agents.ts';
import {
  approveCatalogRevision,
  createCatalog,
  createCatalogRevision,
  getControl,
  setAgentCatalogScope,
  submitCatalogRevision,
} from '../src/services/catalogs.ts';
import { confirmChatDecision, recordChatDecision } from '../src/services/chat-decisions.ts';
import {
  acceptMappingProposal,
  approveDeviation,
  confirmApplicability,
  exportStatementOfApplicability,
  getComplianceCoverage,
  getStatementOfApplicability,
  listControls,
  listMappingProposals,
  listSubscriptions,
  proposeMapping,
  rejectMappingProposal,
  runDeviationCheck,
  setApplicability,
  subscribe,
  unsubscribe,
  updateSubscription,
  upgradeSubscription,
} from '../src/services/compliance.ts';
import {
  acceptProposals,
  rejectProposals,
  type BulkProposalResult,
} from '../src/services/compliance-bulk.ts';
import { createPlan, createTask, updateTask } from '../src/services/plans.ts';
import { setMember, updateProject } from '../src/services/projects.ts';
import { search } from '../src/services/search.ts';
import { approveRevision, createDraft, createSpec, submitRevision } from '../src/services/specs.ts';
import { getRequirementTrace } from '../src/services/trace.ts';
import {
  getWorkspaceSettings,
  setWorkspaceRole,
  updateWorkspaceSettings,
} from '../src/services/workspace.ts';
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

/**
 * Compliance in projects, milestone 2 (SPEC-2: AC-2.3.1, 2.4.1/2, 2.5.1, 2.6.1, 2.10.1,
 * 2.11.1, 2.12.1/2, 2.13.1–3, 2.15 deviation part, 2.16.2; docs/contracts/phase7.md).
 */
let wsAdmin: HumanActor;
let cm: HumanActor;
let cm2: HumanActor;
let t: Team;
let K: string;

const catalogKey = () => `C${randomBytes(4).toString('hex').toUpperCase()}`;
const today = utcDay(new Date());
const inDays = (n: number) => addDays(today, n);

const doc = {
  metadata: { title: 'Test catalog', version: '1' },
  groups: [
    {
      id: 'A.8',
      title: 'Technological controls',
      controls: [
        { id: 'A.8.24', title: 'Use of cryptography', statement: 'Rules for cryptography.' },
        {
          id: 'A.8.25',
          label: 'A 8.25',
          title: 'Secure development',
          statement: 'Review {{ insert: param, a825_prm }} times.',
          extra: { params: [{ id: 'a825_prm', label: 'frequency' }] },
          controls: [{ id: 'A.8.25.1', title: 'Code review', statement: 'Review code.' }],
        },
        { id: 'X.1', title: 'Renamed later', statement: 'Old ID.', altId: 'alt-x' },
        { id: 'R.1', title: 'Removed later', statement: 'Goes away.' },
        { id: 'W.1', title: 'Withdrawn', statement: '', withdrawn: true },
      ],
    },
    {
      id: 'ORG',
      title: 'Organisation',
      controls: [{ id: 'ORG.1', title: 'Hosting', statement: 'Host on the company forge.' }],
    },
  ],
  controls: [],
};

/** Catalog with revision 1 approved (author cm, approver cm2). */
async function approvedCatalog(key = catalogKey()) {
  await createCatalog(ctx(cm), { key, title: `Catalog ${key}`, kind: 'external' });
  const r = await createCatalogRevision(ctx(cm), key, { document: doc });
  await submitCatalogRevision(ctx(cm), key, 1, r.version);
  await approveCatalogRevision(ctx(cm2), key, 1, 2);
  return key;
}

/** Revision 2: A.8.24 changed, X.1 renamed to X.2 (alt-identifier), R.1 removed, NEW.1 added. */
async function approveRevision2(key: string) {
  const r = await createCatalogRevision(ctx(cm), key, {
    edits: [
      { op: 'update_control', id: 'A.8.24', statement: 'Rules for cryptography and keys.' },
      { op: 'remove_control', id: 'X.1' },
      { op: 'add_control', id: 'X.2', groupId: 'A.8', title: 'Renamed', altId: 'alt-x' },
      { op: 'remove_control', id: 'R.1' },
      { op: 'add_control', id: 'NEW.1', groupId: 'A.8', title: 'New control' },
    ],
  });
  await submitCatalogRevision(ctx(cm), key, 2, r.version);
  await approveCatalogRevision(ctx(cm2), key, 2, r.version + 1);
}

/** SPEC-1 revision 1 approved with REQ-1.1 and REQ-1.2. */
async function approvedSpec(t: Team) {
  await createSpec(ctx(t.contributor), t.key, {
    title: 'Checkout',
    content: {
      requirements: [
        { priority: 'must', text: 'Pay by card', criteria: [{ text: 'Given a card' }] },
        { priority: 'must', text: 'Pay by invoice' },
      ],
    },
  });
  await submitRevision(ctx(t.contributor), t.key, 'SPEC-1', 1, 1);
  await approveRevision(ctx(t.maintainer), t.key, 'SPEC-1', 1, 2);
}

const applicable = (...requirements: string[]): ApplicabilityInput => ({
  status: 'applicable',
  requirements,
});
const deviation = (deadline = inDays(200), owner = t.maintainer.userId): ApplicabilityInput => ({
  status: 'deviation',
  justification: 'Vendor fix pending.',
  deviation: { owner, deadline },
});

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

beforeEach(async () => {
  // Built in locals and published at the end: a hook that overran its timeout must not swap
  // the team or catalog of the test that runs after it.
  const [team, key] = await Promise.all([
    makeTeam().then(async (team) => {
      await approvedSpec(team);
      return team;
    }),
    approvedCatalog(),
  ]);
  t = team;
  K = key;
});

async function subscribed(selection?: Parameters<typeof subscribe>[2]['selection']) {
  return subscribe(ctx(t.maintainer), t.key, {
    catalog: K,
    revision: 1,
    ...(selection && { selection }),
  });
}

describe('subscriptions (REQ-2.3)', () => {
  it('AC-2.3.1: stays pinned when a newer revision is approved; maintainers upgrade', async () => {
    const { entries } = await auditOf(() => subscribed());
    expect(entries.map((e) => [e.action, e.object_type, e.object_id])).toEqual([
      ['subscription.created', 'subscription', `${t.key}/SUB-${K}`],
    ]);
    const before = await db
      .selectFrom('domain_events')
      .select('id')
      .where('type', '=', 'catalog.revision.approved')
      .execute();
    await approveRevision2(K);
    const [sub] = await listSubscriptions(ctx(t.reader), t.key);
    expect(sub).toMatchObject({
      key: `SUB-${K}`,
      revision: 1,
      latestApproved: 2,
      upgradeAvailable: true,
      controlCount: 6,
    });
    const events = await db
      .selectFrom('domain_events')
      .select(['type', 'payload', 'project_id'])
      .where('type', '=', 'catalog.revision.approved')
      .where(
        'id',
        'not in',
        before.map((e) => e.id).concat(['00000000-0000-0000-0000-000000000000']),
      )
      .execute();
    expect(events).toHaveLength(1);
    expect(events[0]!.payload).toMatchObject({
      project: { key: t.key },
      data: { catalog: K, revision: 2, supersededRevision: 1, subscribedRevision: 1 },
    });
    // Only maintainers upgrade; then the subscription moves.
    await expectCode(
      upgradeSubscription(ctx(t.contributor), t.key, K, { revision: 2 }, sub!.version),
      'FORBIDDEN',
    );
    const up = await upgradeSubscription(
      ctx(t.maintainer),
      t.key,
      K,
      { revision: 2 },
      sub!.version,
    );
    expect(up).toMatchObject({ revision: 2, upgradeAvailable: false });
  });

  it('validates revision, selection and duplicates; permissions', async () => {
    await expectCode(
      subscribe(ctx(t.contributor), t.key, { catalog: K, revision: 1 }),
      'FORBIDDEN',
    );
    const agent = await makeScopedAgent(t.key, 'propose');
    await expectCode(subscribe(ctx(agent), t.key, { catalog: K, revision: 1 }), 'FORBIDDEN');
    await createCatalogRevision(ctx(cm), K, { edits: [{ op: 'set_metadata', version: '2' }] });
    await expectCode(
      subscribe(ctx(t.maintainer), t.key, { catalog: K, revision: 2 }),
      'VALIDATION_FAILED',
    );
    await expectCode(subscribed({ groups: ['NOPE'], controls: [] }), 'VALIDATION_FAILED');
    const s = await subscribed({ groups: ['ORG'], controls: ['A.8.25'] });
    expect(s.controlCount).toBe(3); // ORG.1, A.8.25, A.8.25.1
    await expectCode(subscribed(), 'CONFLICT');
    const ids = (await listControls(ctx(t.reader), t.key)).map((c) => c.id);
    expect(ids).toEqual(['A.8.25', 'A.8.25.1', 'ORG.1']);
  });

  it('narrowing the selection and unsubscribing archive decisions', async () => {
    let s = await subscribed();
    await setApplicability(ctx(t.maintainer), t.key, K, 'ORG.1', {
      status: 'applicable',
      scope: 'project',
    });
    s = await updateSubscription(
      ctx(t.maintainer),
      t.key,
      K,
      { selection: { groups: ['A.8'], controls: [] } },
      s.version,
    );
    expect((await listControls(ctx(t.reader), t.key)).map((c) => c.id)).not.toContain('ORG.1');
    const { entries } = await auditOf(() => unsubscribe(ctx(t.maintainer), t.key, K, s.version));
    expect(entries.map((e) => e.action)).toEqual(['subscription.removed']);
    expect(await listSubscriptions(ctx(t.reader), t.key)).toEqual([]);
    const rows = await db
      .selectFrom('control_applicability as a')
      .innerJoin('projects as p', 'p.id', 'a.project_id')
      .select(['a.control_id', 'a.archived_at'])
      .where('p.key', '=', t.key)
      .execute();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.archived_at).not.toBeNull();
    // Subscribing again starts without decisions.
    await subscribed();
    const c = await listControls(ctx(t.reader), t.key, { status: ['unmapped'] });
    expect(c.map((x) => x.id)).toContain('ORG.1');
  });
});

describe('applicability (REQ-2.4, REQ-2.12)', () => {
  beforeEach(async () => {
    await subscribed();
  });

  it('AC-2.4.1: not applicable without justification is rejected; links are checked', async () => {
    const err = await setApplicability(ctx(t.maintainer), t.key, K, 'A.8.24', {
      status: 'not_applicable',
    }).catch((e: unknown) => e);
    expect(err).toMatchObject({
      code: 'VALIDATION_FAILED',
      details: { issues: [{ path: 'justification' }] },
    });
    await expectCode(
      setApplicability(ctx(t.maintainer), t.key, K, 'A.8.24', { status: 'applicable' }),
      'VALIDATION_FAILED',
    );
    await expectCode(
      setApplicability(ctx(t.maintainer), t.key, K, 'A.8.24', applicable('REQ-1.9')),
      'VALIDATION_FAILED',
    );
    await expectCode(
      setApplicability(ctx(t.maintainer), t.key, K, 'W.1', applicable('REQ-1.1')),
      'NOT_FOUND',
    );
    await expectCode(
      setApplicability(ctx(t.contributor), t.key, K, 'A.8.24', applicable('REQ-1.1')),
      'FORBIDDEN',
    );
    const agent = await makeScopedAgent(t.key, 'propose');
    const e2 = await setApplicability(ctx(agent), t.key, K, 'A.8.24', applicable('REQ-1.1')).catch(
      (e: unknown) => e,
    );
    expect(e2).toMatchObject({ code: 'FORBIDDEN', hint: expect.stringMatching(/propose_mapping/) });

    const { entries } = await auditOf(() =>
      setApplicability(ctx(t.maintainer), t.key, K, 'A.8.24', {
        status: 'not_applicable',
        justification: 'No cryptography in scope.',
      }),
    );
    expect(entries.map((e) => [e.action, e.object_type, e.object_id])).toEqual([
      ['applicability.set', 'applicability', `${t.key}/${K}/A.8.24`],
    ]);
    // An existing decision needs the expected version.
    await expectCode(
      setApplicability(ctx(t.maintainer), t.key, K, 'A.8.24', applicable('REQ-1.1')),
      'PRECONDITION_REQUIRED',
    );
    const v = await setApplicability(
      ctx(t.maintainer),
      t.key,
      K,
      'A.8.24',
      { ...applicable('REQ-1.2', 'REQ-1.1'), decision: null },
      1,
    );
    expect(v).toMatchObject({ requirements: ['REQ-1.1', 'REQ-1.2'], scope: 'requirements' });
  });

  it('AC-2.4.2: a mapped control appears on the requirement and vice versa', async () => {
    await setApplicability(ctx(t.maintainer), t.key, K, 'A.8.24', applicable('REQ-1.1'));
    const trace = await getRequirementTrace(ctx(t.reader), t.key, 'REQ-1.1');
    expect(trace.controls).toEqual([
      {
        catalog: K,
        revision: 1,
        id: 'A.8.24',
        label: null,
        title: 'Use of cryptography',
        status: 'applicable',
        scope: 'requirements',
        deviationState: null,
        stale: false,
      },
    ]);
    expect((await getRequirementTrace(ctx(t.reader), t.key, 'REQ-1.2')).controls).toEqual([]);
    const c = await getControl(ctx(t.reader), K, 'A.8.24', { project: t.key });
    expect(c.project).toMatchObject({
      key: t.key,
      subscribedRevision: 1,
      status: 'mapped_uncovered',
      applicability: { requirements: ['REQ-1.1'] },
    });
    // A read agent of the project reads subscribed controls without a catalog scope.
    const reader = await makeScopedAgent(t.key, 'read');
    expect((await getControl(ctx(reader), K, 'A.8.24', { project: t.key })).control.id).toBe(
      'A.8.24',
    );
    await expectCode(getControl(ctx(reader), K, 'A.8.24'), 'FORBIDDEN');
    await expectCode(getControl(ctx(reader), K, 'W.1', { project: t.key }), 'FORBIDDEN');
  });

  it('AC-2.5.1: coverage shows exactly the unmapped controls; the SoA exports all', async () => {
    await updateSubscription(
      ctx(t.maintainer),
      t.key,
      K,
      { selection: { groups: [], controls: ['A.8.24', 'X.1', 'ORG.1'] } },
      1,
    );
    await setApplicability(ctx(t.maintainer), t.key, K, 'A.8.24', applicable('REQ-1.1'));
    await setApplicability(ctx(t.maintainer), t.key, K, 'X.1', {
      status: 'not_applicable',
      justification: 'Not relevant, "quoted", =cmd',
    });
    const cov = await getComplianceCoverage(ctx(t.reader), t.key);
    expect(cov.summary).toMatchObject({
      total: 3,
      unmapped: 1,
      mapped_uncovered: 1,
      not_applicable: 1,
      gaps: 2,
    });
    expect(
      cov.catalogs[0]!.controls.filter((c) => c.status === 'unmapped').map((c) => c.id),
    ).toEqual(['ORG.1']);
    // A task linking REQ-1.1 covers the control; done with evidence → evidenced.
    const plan = await createPlan(ctx(t.contributor), t.key, { spec: 'SPEC-1', title: 'P' });
    const task = await createTask(ctx(t.contributor), t.key, plan.key, {
      title: 'Crypto',
      requirements: ['REQ-1.1'],
    });
    expect((await listControls(ctx(t.reader), t.key, { requirement: 'REQ-1.1' }))[0]).toMatchObject(
      {
        status: 'covered',
        tasks: [task.key],
      },
    );
    await updateTask(
      ctx(t.maintainer),
      t.key,
      task.key,
      { status: 'done', force: true },
      task.version,
    );
    expect((await listControls(ctx(t.reader), t.key, { requirement: 'REQ-1.1' }))[0]!.status).toBe(
      'done',
    );

    const csv = await exportStatementOfApplicability(ctx(t.reader), t.key, 'csv');
    const lines = csv.trimEnd().split('\r\n');
    expect(lines).toHaveLength(4);
    expect(lines[0]).toBe(
      'catalog,revision,control,label,title,status,coverage,scope,requirements,justification,decision,deviation_owner,deviation_deadline,deviation_state,stale,tasks',
    );
    expect(lines[1]).toBe(
      `${K},1,A.8.24,,Use of cryptography,applicable,done,requirements,REQ-1.1,,,,,,false,${task.key}`,
    );
    expect(lines[2]).toContain('not_applicable');
    expect(lines[2]).toContain('"Not relevant, ""quoted"", =cmd"');
    expect(lines[3]).toBe(`${K},1,ORG.1,,Hosting,unmapped,unmapped,,,,,,,,false,`);
    const json = JSON.parse(await exportStatementOfApplicability(ctx(t.reader), t.key, 'json'));
    expect(
      json.catalogs[0].controls.map((c: { id: string; status: string }) => [c.id, c.status]),
    ).toEqual([
      ['A.8.24', 'applicable'],
      ['X.1', 'not_applicable'],
      ['ORG.1', 'unmapped'],
    ]);
    const md = await exportStatementOfApplicability(ctx(t.reader), t.key, 'markdown');
    expect(md).toContain(`## ${K} – Catalog ${K} (revision 1)`);
    expect(md.match(/^\| (A\.8\.24|X\.1|ORG\.1) \|/gm)).toHaveLength(3);
    const oscal = JSON.parse(await exportStatementOfApplicability(ctx(t.reader), t.key, 'oscal'));
    expect(oscal['component-definition'].components).toHaveLength(1);
  });

  it('AC-2.12.1/2, AC-2.10.1: the bundle lists mapped and project-wide controls once', async () => {
    await setApplicability(ctx(t.maintainer), t.key, K, 'ORG.1', {
      status: 'applicable',
      scope: 'project',
    });
    await setApplicability(ctx(t.maintainer), t.key, K, 'A.8.25', applicable('REQ-1.1'));
    await setApplicability(ctx(t.maintainer), t.key, K, 'A.8.24', {
      ...applicable('REQ-1.1'),
      scope: 'project',
    });
    await setApplicability(ctx(t.maintainer), t.key, K, 'A.8.25.1', applicable('REQ-1.2'));
    const plan = await createPlan(ctx(t.contributor), t.key, { spec: 'SPEC-1', title: 'P' });
    const linked = await createTask(ctx(t.contributor), t.key, plan.key, {
      title: 'Card',
      criteria: ['AC-1.1.1'],
    });
    const unlinked = await createTask(ctx(t.contributor), t.key, plan.key, { title: 'Docs' });
    const agent = await makeScopedAgent(t.key, 'read');

    const b = await getContextBundle(ctx(agent), t.key, { task: linked.key });
    const md = b.markdown;
    const headings = md.split('\n').filter((l) => l.startsWith('## '));
    expect(headings.indexOf('## Controls')).toBe(headings.indexOf('## Decisions') + 1);
    expect(b.meta.controls).toEqual([`${K}/A.8.24`, `${K}/A.8.25`, `${K}/ORG.1`]);
    // AC-2.10.1: catalog, revision and control text; parameters rendered (ADR-24).
    expect(md).toContain(`### ${K} A.8.25 – Secure development`);
    expect(md).toContain(`Catalog ${K}, revision 1 · label A 8.25 · applicable to REQ-1.1`);
    expect(md).toContain('Review [Assignment: frequency] times.');
    // AC-2.12.2: mapped and project-wide → once, in the mapped part.
    expect(md.match(/A\.8\.24 – Use of cryptography/g)).toHaveLength(1);
    expect(md).toContain(`### ${K} A.8.24 – Use of cryptography`);
    expect(md).toContain(`### Project-wide: ${K} ORG.1 – Hosting`);
    expect(md).not.toContain('A.8.25.1');

    // AC-2.12.1: a task without mapped requirements still gets the project-wide controls.
    const u = await getContextBundle(ctx(agent), t.key, { task: unlinked.key });
    expect(u.meta.controls).toEqual([`${K}/A.8.24`, `${K}/ORG.1`]);
    expect(u.markdown).toContain(
      `### Project-wide: ${K} ORG.1 – Hosting\n\nCatalog ${K}, revision 1 · project-wide\n\nHost on the company forge.`,
    );

    // The spec bundle maps all requirements of the spec.
    const s = await getContextBundle(ctx(agent), t.key, { spec: 'SPEC-1' });
    expect(s.meta.controls).toEqual([`${K}/A.8.24`, `${K}/A.8.25`, `${K}/A.8.25.1`, `${K}/ORG.1`]);
  });

  it('search in a project finds subscribed controls', async () => {
    const hits = await search(ctx(t.reader), t.key, 'company forge', { types: ['control'] });
    expect(hits).toEqual([
      expect.objectContaining({ type: 'control', key: 'ORG.1', catalog: K, project: t.key }),
    ]);
  });
});

describe('mapping proposals (REQ-2.16, REQ-2.11)', () => {
  beforeEach(async () => {
    await subscribed();
  });

  it('AC-2.11.1, AC-2.16.2: an agent proposal names agent and token; nothing changes until accepted', async () => {
    const agent = await makeScopedAgent(t.key, 'propose');
    const { entries } = await auditOf(() =>
      proposeMapping(ctx(agent), t.key, K, 'A.8.24', {
        ...applicable('REQ-1.1'),
        note: 'Crypto is used for card data.',
      }),
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      action: 'applicability.proposed',
      actor_kind: 'agent',
      actor_agent_id: agent.agentId,
      actor_token_id: agent.tokenId,
      object_id: `${t.key}/${K}/A.8.24`,
    });
    const event = await db
      .selectFrom('domain_events')
      .select('payload')
      .where('type', '=', 'compliance.applicability_proposed')
      .orderBy('seq', 'desc')
      .limit(1)
      .executeTakeFirstOrThrow();
    expect(event.payload).toMatchObject({ data: { catalog: K, control: 'A.8.24' } });
    const [c] = await listControls(ctx(t.reader), t.key, { catalog: K });
    expect(c).toMatchObject({ id: 'A.8.24', status: 'unmapped', openProposals: 1 });
    expect((await getComplianceCoverage(ctx(t.reader), t.key)).summary.unmapped).toBe(6);
    // Read agents and readers cannot propose.
    await expectCode(
      proposeMapping(
        ctx(await makeScopedAgent(t.key, 'read')),
        t.key,
        K,
        'A.8.24',
        applicable('REQ-1.1'),
      ),
      'SCOPE_INSUFFICIENT',
    );
    await expectCode(
      proposeMapping(ctx(t.reader), t.key, K, 'A.8.24', applicable('REQ-1.1')),
      'FORBIDDEN',
    );
    const [p] = await listMappingProposals(ctx(t.reader), t.key, { state: 'open' });
    await expectCode(acceptMappingProposal(ctx(t.contributor), t.key, p!.id), 'FORBIDDEN');
    const { entries: acc } = await auditOf(() =>
      acceptMappingProposal(ctx(t.maintainer), t.key, p!.id),
    );
    expect(acc.map((e) => e.action)).toEqual(['applicability.proposal_accepted']);
    expect(acc[0]!.after).toMatchObject({ proposal: { id: p!.id, state: 'accepted' } });
    expect((await listControls(ctx(t.reader), t.key, { requirement: 'REQ-1.1' }))[0]).toMatchObject(
      { id: 'A.8.24', status: 'mapped_uncovered', openProposals: 0 },
    );
    await expectCode(acceptMappingProposal(ctx(t.maintainer), t.key, p!.id), 'INVALID_TRANSITION');

    const q = await proposeMapping(ctx(t.contributor), t.key, K, 'ORG.1', {
      status: 'applicable',
      scope: 'project',
    });
    const r = await rejectMappingProposal(ctx(t.maintainer), t.key, q.id, { reason: 'Not ours.' });
    expect(r).toMatchObject({ state: 'rejected', reason: 'Not ours.', decidedBy: 'Maria' });
  });
});

describe('bulk review of mapping proposals (REQ-2.18)', () => {
  beforeEach(async () => {
    await subscribed();
  });

  /** An agent proposes four mappings: applicable, not applicable, deviation, applicable. */
  async function proposals() {
    const agent = await makeScopedAgent(t.key, 'propose');
    const a = await proposeMapping(ctx(agent), t.key, K, 'A.8.24', applicable('REQ-1.1'));
    const n = await proposeMapping(ctx(agent), t.key, K, 'A.8.25', {
      status: 'not_applicable',
      justification: 'No in-house development.',
    });
    const d = await proposeMapping(ctx(agent), t.key, K, 'ORG.1', deviation());
    const x = await proposeMapping(ctx(t.contributor), t.key, K, 'X.1', applicable('REQ-1.2'));
    return { agent, a, n, d, x };
  }

  it('AC-2.18.1: accepts per item; one bad proposal does not block the rest; audit per item and batch', async () => {
    const { agent, a, n, d, x } = await proposals();
    // Only human maintainers decide; the whole call is refused.
    await expectCode(acceptProposals(ctx(t.contributor), t.key, { ids: [a.id] }), 'FORBIDDEN');
    await expectCode(acceptProposals(ctx(agent), t.key, { ids: [a.id] }), 'FORBIDDEN');
    await expectCode(
      rejectProposals(ctx(t.contributor), t.key, { ids: [a.id], reason: 'No.' }),
      'FORBIDDEN',
    );
    await expectCode(acceptProposals(ctx(t.maintainer), t.key, {}), 'VALIDATION_FAILED');
    await expectCode(
      acceptProposals(ctx(t.maintainer), t.key, { ids: [a.id], filter: {} }),
      'VALIDATION_FAILED',
    );
    // X.1 is decided in between: its bulk accept fails, the others are applied.
    await rejectMappingProposal(ctx(t.maintainer), t.key, x.id, { reason: 'Covered elsewhere.' });
    const missing = '00000000-0000-4000-8000-000000000000';
    let result!: BulkProposalResult;
    const { entries } = await auditOf(async () => {
      result = await acceptProposals(ctx(t.maintainer), t.key, {
        ids: [a.id, x.id, n.id, missing, 'nope', d.id, a.id],
        note: 'Reviewed with the ISO lead.',
      });
    });
    expect(result).toMatchObject({
      action: 'accept',
      requested: 6,
      succeeded: 3,
      failed: 3,
      remaining: 0,
      byStatus: { applicable: 1, not_applicable: 1, deviation: 1 },
      deviationsPendingApproval: 1,
      notice: expect.stringContaining('deviation approval'),
    });
    expect(result.items.map((i) => [i.id, i.outcome, i.error?.code ?? null])).toEqual([
      [a.id, 'accepted', null],
      [x.id, 'failed', 'INVALID_TRANSITION'],
      [n.id, 'accepted', null],
      [missing, 'failed', 'NOT_FOUND'],
      ['nope', 'failed', 'NOT_FOUND'],
      [d.id, 'accepted', null],
    ]);
    expect(result.items[1]).toMatchObject({ catalog: K, control: 'X.1', status: 'applicable' });
    expect(result.items[5]).toMatchObject({ control: 'ORG.1', deviationApprovalPending: true });
    // One entry per accepted decision as with the single accept, plus the batch entry.
    expect(entries.map((e) => [e.action, e.object_id])).toEqual([
      ['applicability.proposal_accepted', `${t.key}/${K}/A.8.24`],
      ['applicability.proposal_accepted', `${t.key}/${K}/A.8.25`],
      ['applicability.proposal_accepted', `${t.key}/${K}/ORG.1`],
      ['applicability.proposals_bulk_accepted', `${t.key}/proposals/${result.batch}`],
    ]);
    expect(entries[0]!.after).toMatchObject({
      proposal: { id: a.id, state: 'accepted' },
      batch: { id: result.batch, note: 'Reviewed with the ISO lead.' },
    });
    expect(entries[3]!.after).toMatchObject({
      note: 'Reviewed with the ISO lead.',
      requested: 6,
      succeeded: 3,
      decided: [a.id, n.id, d.id],
      failures: [
        { id: x.id, code: 'INVALID_TRANSITION' },
        { id: missing, code: 'NOT_FOUND' },
        { id: 'nope', code: 'NOT_FOUND' },
      ],
    });
    // Applied like single accepts; the deviation still waits for its approval (ADR-23).
    const rows = await listControls(ctx(t.reader), t.key, { catalog: K });
    const status = (id: string) => rows.find((c) => c.id === id)?.status;
    expect([status('A.8.24'), status('A.8.25'), status('ORG.1')]).toEqual([
      'mapped_uncovered',
      'not_applicable',
      'proposed_deviation',
    ]);
    expect(await listMappingProposals(ctx(t.reader), t.key, { state: 'open' })).toEqual([]);
  });

  it('AC-2.18.2: accepts by filter (catalog, status, proposer) and rejects in bulk with a reason', async () => {
    const { agent, a, n, d, x } = await proposals();
    const other = await approvedCatalog();
    await subscribe(ctx(t.maintainer), t.key, { catalog: other, revision: 1 });
    const o = await proposeMapping(ctx(agent), t.key, other, 'A.8.24', applicable('REQ-1.1'));

    const none = await acceptProposals(ctx(t.maintainer), t.key, {
      filter: { catalog: K, proposedBy: 'Nobody' },
    });
    expect(none).toMatchObject({ requested: 0, succeeded: 0, items: [] });

    let result!: BulkProposalResult;
    const { entries } = await auditOf(async () => {
      result = await acceptProposals(ctx(t.maintainer), t.key, {
        filter: { catalog: K, status: 'applicable', proposedBy: agent.agentId },
      });
    });
    expect(result.items.map((i) => i.id)).toEqual([a.id]);
    expect(entries.at(-1)).toMatchObject({
      action: 'applicability.proposals_bulk_accepted',
      after: { filter: { catalog: K, status: 'applicable', proposedBy: agent.agentId } },
    });
    const byLabel = await acceptProposals(ctx(t.maintainer), t.key, {
      filter: { proposedBy: t.contributor.displayName },
    });
    expect(byLabel.items.map((i) => i.id)).toEqual([x.id]);

    await expectCode(
      rejectProposals(ctx(t.maintainer), t.key, { ids: [n.id], reason: ' ' }),
      'VALIDATION_FAILED',
    );
    let rej!: BulkProposalResult;
    const { entries: rejEntries } = await auditOf(async () => {
      rej = await rejectProposals(ctx(t.maintainer), t.key, {
        ids: [n.id, d.id, a.id],
        reason: 'Needs a second look.',
      });
    });
    expect(rej).toMatchObject({ action: 'reject', requested: 3, succeeded: 2, failed: 1 });
    expect(rej.items.map((i) => i.outcome)).toEqual(['rejected', 'rejected', 'failed']);
    expect(rejEntries.map((e) => e.action)).toEqual([
      'applicability.proposal_rejected',
      'applicability.proposal_rejected',
      'applicability.proposals_bulk_rejected',
    ]);
    expect(rejEntries[0]!.after).toMatchObject({
      state: 'rejected',
      reason: 'Needs a second look.',
      batch: { id: rej.batch },
    });
    expect(
      (await listMappingProposals(ctx(t.reader), t.key, { state: 'open' })).map((p) => p.id),
    ).toEqual([o.id]);
  });
});

describe('staleness (REQ-2.6)', () => {
  beforeEach(async () => {
    await subscribed();
  });

  it('AC-2.6.1: upgrade marks changed, renamed and removed controls stale with the diff', async () => {
    for (const id of ['A.8.24', 'X.1', 'R.1', 'ORG.1']) {
      await setApplicability(ctx(t.maintainer), t.key, K, id, applicable('REQ-1.1'));
    }
    await approveRevision2(K);
    const { entries } = await auditOf(() =>
      upgradeSubscription(ctx(t.maintainer), t.key, K, { revision: 2 }, 1),
    );
    expect(entries.map((e) => e.action)).toEqual(['subscription.upgraded']);
    expect(entries[0]!.after).toMatchObject({
      revision: 2,
      staleMarked: expect.arrayContaining([
        { control: 'A.8.24', change: 'changed', previousId: null },
        { control: 'X.2', change: 'renamed', previousId: 'X.1' },
        { control: 'R.1', change: 'removed', previousId: null },
      ]),
    });
    const controls = await listControls(ctx(t.reader), t.key);
    const byId = new Map(controls.map((c) => [c.id, c]));
    expect(byId.get('A.8.24')).toMatchObject({ stale: true, inRevision: true });
    expect(byId.get('A.8.24')!.applicability!.staleChanges).toEqual([
      {
        kind: 'control',
        control: 'A.8.24',
        change: 'changed',
        previousId: null,
        fromRevision: 1,
        toRevision: 2,
        before: expect.objectContaining({ statement: 'Rules for cryptography.' }),
        after: expect.objectContaining({ statement: 'Rules for cryptography and keys.' }),
      },
    ]);
    expect(byId.get('X.2')).toMatchObject({ stale: true, applicability: { control: 'X.2' } });
    expect(byId.get('R.1')).toMatchObject({
      stale: true,
      inRevision: false,
      title: 'Removed later',
    });
    expect(byId.get('ORG.1')!.stale).toBe(false);
    expect(byId.get('NEW.1')).toMatchObject({ status: 'unmapped', stale: false });
    expect((await getComplianceCoverage(ctx(t.reader), t.key)).summary.stale).toBe(3);

    // Confirm clears stale; a removed control's decision is archived.
    const a = byId.get('A.8.24')!.applicability!;
    await expectCode(
      confirmApplicability(ctx(t.contributor), t.key, K, 'A.8.24', a.version),
      'FORBIDDEN',
    );
    const ok = await confirmApplicability(ctx(t.maintainer), t.key, K, 'A.8.24', a.version);
    expect(ok).toMatchObject({ stale: false, staleChanges: [] });
    await expectCode(
      confirmApplicability(ctx(t.maintainer), t.key, K, 'A.8.24', ok.version),
      'INVALID_TRANSITION',
    );
    await confirmApplicability(
      ctx(t.maintainer),
      t.key,
      K,
      'R.1',
      byId.get('R.1')!.applicability!.version,
    );
    expect((await listControls(ctx(t.reader), t.key)).map((c) => c.id)).not.toContain('R.1');
  });

  it('approving a spec revision that changes a mapped requirement marks the decision stale', async () => {
    await setApplicability(ctx(t.maintainer), t.key, K, 'A.8.24', applicable('REQ-1.1'));
    await setApplicability(ctx(t.maintainer), t.key, K, 'ORG.1', applicable('REQ-1.2'));
    const d = await createDraft(ctx(t.contributor), t.key, 'SPEC-1', {
      content: {
        requirements: [
          { number: 1, priority: 'must', text: 'Pay by card or wallet' },
          { number: 2, priority: 'must', text: 'Pay by invoice' },
        ],
      },
    });
    await submitRevision(ctx(t.contributor), t.key, 'SPEC-1', 2, d.revision.version);
    const { entries } = await auditOf(() =>
      approveRevision(ctx(t.maintainer), t.key, 'SPEC-1', 2, d.revision.version + 1),
    );
    expect(entries.map((e) => e.action)).toEqual([
      'spec.revision_approved',
      'applicability.marked_stale',
    ]);
    expect(entries[1]).toMatchObject({ object_id: `${t.key}/SUB-${K}` });
    const [row] = await listControls(ctx(t.reader), t.key, { stale: true });
    expect(row).toMatchObject({ id: 'A.8.24' });
    expect(row!.applicability!.staleChanges).toEqual([
      {
        kind: 'requirement',
        requirement: 'REQ-1.1',
        change: 'changed',
        fromRevision: 1,
        toRevision: 2,
        before: { text: 'Pay by card', priority: 'must' },
        after: { text: 'Pay by card or wallet', priority: 'must' },
      },
    ]);
  });
});

describe('deviations (REQ-2.13, ADR-23)', () => {
  beforeEach(async () => {
    await subscribed();
  });

  it('AC-2.13.1: owner and deadline are required; the deadline lies in (today, today+365]', async () => {
    const set = (input: ApplicabilityInput) =>
      setApplicability(ctx(t.maintainer), t.key, K, 'A.8.24', input).catch((e: unknown) => e);
    const paths = async (input: ApplicabilityInput) =>
      ((await set(input)) as { details: { issues: { path: string }[] } }).details.issues.map(
        (i) => i.path,
      );
    expect(
      await paths({ status: 'deviation', justification: 'x', deviation: { deadline: inDays(10) } }),
    ).toEqual(['deviation.owner']);
    expect(
      await paths({
        status: 'deviation',
        justification: 'x',
        deviation: { owner: t.maintainer.userId },
      }),
    ).toEqual(['deviation.deadline']);
    expect(await paths({ status: 'deviation' })).toEqual([
      'justification',
      'deviation.owner',
      'deviation.deadline',
    ]);
    for (const bad of [today, inDays(-1), inDays(366)]) {
      expect(await set(deviation(bad))).toMatchObject({
        code: 'VALIDATION_FAILED',
        message: expect.stringMatching(/^deviation\.deadline: /),
      });
    }
    // The owner must be a human member of the project.
    expect(await set(deviation(inDays(30), t.outsider.userId))).toMatchObject({
      code: 'VALIDATION_FAILED',
      details: { issues: [{ path: 'deviation.owner' }] },
    });
    const ok = await set(deviation(inDays(365)));
    expect(ok).toMatchObject({ status: 'deviation', deviation: { state: 'proposed' } });
    const ok1 = await setApplicability(ctx(t.maintainer), t.key, K, 'ORG.1', deviation(inDays(1)));
    expect(ok1.deviation).toMatchObject({ deadline: inDays(1), owner: { label: 'Maria' } });
  });

  it('AC-2.13.3 and approval rules: maintainer (default), compliance_manager, both, solo', async () => {
    const dev = await setApplicability(ctx(t.maintainer), t.key, K, 'A.8.24', {
      ...deviation(),
      deviation: { owner: t.maintainer.userId, deadline: inDays(200), followUpTask: null },
      decision: null,
    });
    const agent = await makeScopedAgent(t.key, 'propose');
    const err = await approveDeviation(ctx(agent), t.key, K, 'A.8.24', dev.version).catch(
      (e: unknown) => e,
    );
    expect(err).toMatchObject({
      code: 'HUMAN_APPROVAL_REQUIRED',
      hint: expect.stringMatching(/human/),
    });
    await expectCode(
      approveDeviation(ctx(t.contributor), t.key, K, 'A.8.24', dev.version),
      'FORBIDDEN',
    );
    // Team mode: the owner may not approve their own deviation.
    await expectCode(
      approveDeviation(ctx(t.maintainer), t.key, K, 'A.8.24', dev.version),
      'FORBIDDEN',
    );
    const { entries } = await auditOf(() =>
      approveDeviation(ctx(t.maintainer2), t.key, K, 'A.8.24', dev.version),
    );
    expect(entries.map((e) => e.action)).toEqual(['deviation.approved']);
    const cov = await getComplianceCoverage(ctx(t.reader), t.key);
    expect(cov.catalogs[0]!.controls.find((c) => c.id === 'A.8.24')!.status).toBe('deviation');

    // compliance_manager: maintainers may not, a compliance manager who is a member may.
    let p = await updateProject(
      ctx(t.admin),
      t.key,
      { deviationApproval: 'compliance_manager' },
      1,
    );
    expect(p.deviationApproval).toBe('compliance_manager');
    await setMember(ctx(t.admin), t.key, cm.userId, 'reader');
    await setMember(ctx(t.admin), t.key, cm2.userId, 'maintainer');
    const d2 = await setApplicability(ctx(t.maintainer), t.key, K, 'ORG.1', deviation());
    await expectCode(
      approveDeviation(ctx(t.maintainer2), t.key, K, 'ORG.1', d2.version),
      'FORBIDDEN',
    );
    expect(
      (await approveDeviation(ctx(cm), t.key, K, 'ORG.1', d2.version)).deviation,
    ).toMatchObject({ state: 'approved', approvedBy: ['Clara'] });

    // both: one maintainer and one compliance manager (two people).
    p = await updateProject(ctx(t.admin), t.key, { deviationApproval: 'both' }, p.version);
    const d3 = await setApplicability(ctx(t.maintainer), t.key, K, 'A.8.25', deviation());
    const { entries: e3 } = await auditOf(() =>
      approveDeviation(ctx(t.maintainer2), t.key, K, 'A.8.25', d3.version),
    );
    expect(e3.map((e) => e.action)).toEqual(['deviation.approval_added']);
    const half = (e3[0]!.after as { version: number }).version;
    await expectCode(approveDeviation(ctx(t.maintainer2), t.key, K, 'A.8.25', half), 'CONFLICT');
    // cm2 is maintainer and compliance manager: counts as the compliance manager here.
    const done = await approveDeviation(ctx(cm2), t.key, K, 'A.8.25', half);
    expect(done.deviation).toMatchObject({ state: 'approved', approvedBy: ['Mona', 'Conny'] });
    // Changing the deadline needs a new approval.
    const ext = await setApplicability(
      ctx(t.maintainer),
      t.key,
      K,
      'A.8.25',
      deviation(inDays(300)),
      done.version,
    );
    expect(ext.deviation).toMatchObject({ state: 'proposed', approvals: [] });

    // Solo mode: the owner approves their own deviation.
    await updateProject(ctx(t.admin), t.key, { approvalMode: 'solo' }, p.version);
    expect(
      (await approveDeviation(ctx(t.maintainer), t.key, K, 'A.8.25', ext.version)).deviation,
    ).toMatchObject({ state: 'approved' });

    // Leaving `deviation` closes it.
    const a = (await listControls(ctx(t.reader), t.key)).find((c) => c.id === 'A.8.25')!;
    const { entries: e4 } = await auditOf(() =>
      setApplicability(
        ctx(t.maintainer),
        t.key,
        K,
        'A.8.25',
        applicable('REQ-1.1'),
        a.applicability!.version,
      ),
    );
    expect(e4.map((e) => e.action)).toEqual(['deviation.closed']);
    expect(e4[0]!.after).toMatchObject({ status: 'applicable', deviation: { state: 'closed' } });
  });

  it('REQ-2.15: a deviation approval decided in a chat is recorded and confirmed', async () => {
    const dev = await setApplicability(ctx(t.maintainer), t.key, K, 'A.8.24', deviation());
    const bot = await makeScopedAgent(t.key, 'propose', 'bot');
    await expectCode(
      recordChatDecision(ctx(bot), t.key, {
        humanUserId: t.contributor.userId,
        action: 'deviation.approve',
        target: { catalog: K, control: 'A.8.24' },
        quote: 'Passt so.',
      }),
      'FORBIDDEN',
    );
    const d = await recordChatDecision(ctx(bot), t.key, {
      humanUserId: t.maintainer2.userId,
      action: 'deviation.approve',
      target: { catalog: K, control: 'A.8.24' },
      quote: 'Ja, die Abweichung bis Juli ist ok.',
    });
    expect(d).toMatchObject({
      status: 'pending',
      targetLabel: `deviation of ${K} A.8.24`,
      target: { catalog: K, control: 'A.8.24' },
    });
    expect((await listControls(ctx(t.reader), t.key))[0]!.status).toBe('proposed_deviation');
    const { entries } = await auditOf(() => confirmChatDecision(ctx(t.maintainer2), d.id));
    expect(entries.map((e) => e.action)).toEqual(['deviation.approved', 'chat_decision.confirmed']);
    expect(entries[0]!.after).toMatchObject({
      via: 'chat',
      recordedBy: { agentId: bot.agentId, tokenId: bot.tokenId },
      quote: 'Ja, die Abweichung bis Juli ist ok.',
    });
    void dev;
  });

  it('AC-2.13.2: reminder once in the window, overdue the day after the deadline (gap)', async () => {
    const now = new Date('2027-01-10T09:00:00Z');
    const dev = await setApplicability(
      ctx(t.maintainer),
      t.key,
      K,
      'A.8.24',
      deviation('2027-02-28'),
      undefined,
      { now },
    );
    await approveDeviation(ctx(t.maintainer2), t.key, K, 'A.8.24', dev.version);
    const events = async (type: string) =>
      (
        await db
          .selectFrom('domain_events as e')
          .innerJoin('projects as p', 'p.id', 'e.project_id')
          .select(['e.payload'])
          .where('p.key', '=', t.key)
          .where('e.type', '=', type)
          .execute()
      ).map((e) => e.payload);
    await runDeviationCheck(db, new Date('2027-02-13T23:00:00Z'));
    expect(await events('compliance.deviation_due')).toHaveLength(0);
    const { entries } = await auditOf(() =>
      runDeviationCheck(db, new Date('2027-02-14T06:00:00Z')),
    );
    const mine = entries.filter((e) => e.object_id === `${t.key}/${K}/A.8.24`);
    expect(mine.map((e) => [e.action, e.actor_kind])).toEqual([['deviation.reminded', 'system']]);
    await runDeviationCheck(db, new Date('2027-02-20T06:00:00Z'));
    const due = await events('compliance.deviation_due');
    expect(due).toHaveLength(1);
    expect(due[0]).toMatchObject({
      actor: { kind: 'system' },
      data: { catalog: K, control: 'A.8.24', deadline: '2027-02-28', owner: 'Maria' },
    });
    await runDeviationCheck(db, new Date('2027-02-28T22:00:00Z'));
    expect(await events('compliance.deviation_overdue')).toHaveLength(0);
    await runDeviationCheck(db, new Date('2027-03-01T00:30:00Z'));
    expect(await events('compliance.deviation_overdue')).toHaveLength(1);
    const cov = await getComplianceCoverage(ctx(t.reader), t.key);
    const c = cov.catalogs[0]!.controls.find((x) => x.id === 'A.8.24')!;
    expect(c).toMatchObject({
      status: 'deviation_overdue',
      applicability: { deviation: { state: 'overdue' } },
    });
    expect(cov.summary.deviation_overdue).toBe(1);
    expect(cov.summary.gaps).toBe(cov.summary.unmapped + 1);
    const soa = await getStatementOfApplicability(ctx(t.reader), t.key);
    expect(soa.catalogs[0]!.controls[0]).toMatchObject({
      id: 'A.8.24',
      status: 'deviation',
      coverage: 'deviation_overdue',
      deviation: { owner: 'Maria', deadline: '2027-02-28', state: 'overdue' },
    });
    // The bundle marks it OVERDUE.
    await setApplicability(ctx(t.maintainer), t.key, K, 'ORG.1', {
      status: 'applicable',
      scope: 'project',
    });
    const row = await db
      .selectFrom('control_applicability as a')
      .innerJoin('projects as p', 'p.id', 'a.project_id')
      .select('a.id')
      .where('p.key', '=', t.key)
      .where('a.control_id', '=', 'A.8.24')
      .executeTakeFirstOrThrow();
    await db
      .updateTable('control_applicability')
      .set({ scope: 'project' })
      .where('id', '=', row.id)
      .execute();
    const plan = await createPlan(ctx(t.contributor), t.key, { spec: 'SPEC-1', title: 'P' });
    const task = await createTask(ctx(t.contributor), t.key, plan.key, { title: 'x' });
    const b = await getContextBundle(ctx(t.reader), t.key, { task: task.key });
    expect(b.markdown).toContain('project-wide · OVERDUE (deadline 2027-02-28)');
  });
});

describe('workspace: compliance managers see all agents', () => {
  it('lists every agent of the workspace for compliance managers', async () => {
    const agent = await makeScopedAgent(t.key, 'read', `hidden-${randomBytes(3).toString('hex')}`);
    const outsider = await makeUser('Olaf');
    expect((await listAgents(ctx(outsider))).map((a) => a.id)).not.toContain(agent.agentId);
    expect((await listAgents(ctx(cm))).map((a) => a.id)).toContain(agent.agentId);
    // and may grant catalog scopes
    await expect(setAgentCatalogScope(ctx(cm), agent.agentId, K, 'read')).resolves.toMatchObject({
      scope: 'read',
    });
  });
});
