import { describe, expect, it } from 'vitest';
import { ApiError } from '../src/api/client';
import type { CatalogControl, CatalogDiff } from '../src/api/catalog-types';
import type {
  ApplicabilityView,
  ControlCoverageStatus,
  DeviationView,
  ProjectControlSummary,
} from '../src/api/compliance-types';
import { de } from '../src/i18n/de';
import { en } from '../src/i18n/en';
import { complianceDe } from '../src/i18n/compliance.de';
import { complianceEn } from '../src/i18n/compliance.en';
import { placeholders } from '../src/i18n';
import { chatDecisionLink } from '../src/lib/chat';
import {
  addDays,
  approverRoles,
  bundleControls,
  complianceRights,
  compliancePath,
  COVERAGE_STATUSES,
  countByStatus,
  daysUntil,
  deadlineBadge,
  deadlineProblem,
  deadlineWindow,
  deviationApproveBlock,
  deviationRows,
  deviationSettings,
  emptyControlFilter,
  emptyForm,
  filterControls,
  formFrom,
  formFromInput,
  inputFromForm,
  isGap,
  missingApprovals,
  parseControlParam,
  qualifiesForDeviation,
  requirementOptions,
  selectedControlIds,
  serverFieldErrors,
  staleRows,
  toggleInSelection,
  upgradePreview,
  validateApplicability,
  type ApproverContext,
} from '../src/lib/compliance';
import { WEBHOOK_EVENTS } from '../src/lib/webhooks';

const TODAY = '2026-12-15';

const deviation = (over: Partial<DeviationView> = {}): DeviationView => ({
  owner: { userId: 'u-owner', label: 'Olga' },
  deadline: '2027-01-31',
  followUpTask: null,
  state: 'proposed',
  approvals: [],
  approvedBy: [],
  approvedAt: null,
  remindedAt: null,
  ...over,
});

const appl = (over: Partial<ApplicabilityView> = {}): ApplicabilityView => ({
  project: 'SH',
  catalog: 'AIACT',
  control: 'Art.13',
  status: 'applicable',
  scope: 'requirements',
  requirements: ['REQ-1.2'],
  justification: '',
  decision: null,
  deviation: null,
  stale: false,
  staleSince: null,
  staleChanges: [],
  updatedBy: 'Ann',
  updatedAt: '2026-12-01T10:00:00Z',
  version: 3,
  ...over,
});

const ctrl = (
  id: string,
  status: ControlCoverageStatus,
  over: Partial<ProjectControlSummary> = {},
): ProjectControlSummary => ({
  catalog: 'AIACT',
  revision: 2,
  id,
  label: null,
  title: `Title ${id}`,
  groupId: null,
  inRevision: true,
  status,
  stale: false,
  applicability: null,
  tasks: [],
  openProposals: 0,
  ...over,
});

const control = (id: string, over: Partial<CatalogControl> = {}): CatalogControl => ({
  id,
  groupId: null,
  parentControlId: null,
  label: null,
  class: null,
  title: id,
  statement: '',
  guidance: '',
  props: [],
  links: [],
  withdrawn: false,
  altId: null,
  order: 0,
  extra: null,
  ...over,
});

const approver = (over: Partial<ApproverContext> = {}): ApproverContext => ({
  meId: 'u-me',
  maintainer: true,
  complianceManager: false,
  solo: false,
  setting: 'maintainer',
  ...over,
});

describe('compliance permissions (mirror of permissions.ts)', () => {
  it('maintainer+ and workspace admins manage, contributors propose, readers read', () => {
    expect(complianceRights('maintainer', false)).toEqual({
      manage: true,
      propose: true,
      maintainer: true,
    });
    expect(complianceRights('admin', false).manage).toBe(true);
    expect(complianceRights('contributor', false)).toEqual({
      manage: false,
      propose: true,
      maintainer: false,
    });
    expect(complianceRights('reader', false)).toEqual({
      manage: false,
      propose: false,
      maintainer: false,
    });
    // Workspace admins hold project.admin in every project.
    expect(complianceRights(null, true).manage).toBe(true);
  });

  it('defaults the deviation settings for older servers', () => {
    expect(deviationSettings({})).toEqual({ approval: 'maintainer', reminderDays: 14 });
    expect(deviationSettings({ deviationApproval: 'both', deviationReminderDays: 30 })).toEqual({
      approval: 'both',
      reminderDays: 30,
    });
  });
});

describe('deviation approval (ADR-23)', () => {
  it('qualifies by the project setting', () => {
    expect(qualifiesForDeviation('maintainer', ['maintainer'])).toBe(true);
    expect(qualifiesForDeviation('maintainer', ['compliance_manager'])).toBe(false);
    expect(qualifiesForDeviation('compliance_manager', ['maintainer'])).toBe(false);
    expect(qualifiesForDeviation('compliance_manager', ['compliance_manager'])).toBe(true);
    expect(qualifiesForDeviation('both', ['maintainer'])).toBe(true);
    expect(qualifiesForDeviation('both', ['compliance_manager'])).toBe(true);
    expect(qualifiesForDeviation('both', [])).toBe(false);
    expect(qualifiesForDeviation('compliance_manager', ['owner'])).toBe(true);
  });

  it('the owner counts only in solo mode', () => {
    expect(approverRoles(approver({ maintainer: false, meId: 'u-owner' }), 'u-owner')).toEqual([]);
    expect(
      approverRoles(approver({ maintainer: false, meId: 'u-owner', solo: true }), 'u-owner'),
    ).toEqual(['owner']);
  });

  it('explains why the human cannot approve', () => {
    const d = deviation();
    expect(deviationApproveBlock(d, approver())).toBeNull();
    expect(deviationApproveBlock(deviation({ state: 'approved' }), approver())).toBe('state');
    expect(deviationApproveBlock(deviation({ state: 'overdue' }), approver())).toBe('state');
    // Team mode: never the owner, even as maintainer.
    expect(deviationApproveBlock(d, approver({ meId: 'u-owner' }))).toBe('owner');
    // Solo mode: the owner may approve their own deviation without the role.
    expect(
      deviationApproveBlock(d, approver({ meId: 'u-owner', maintainer: false, solo: true })),
    ).toBeNull();
    expect(deviationApproveBlock(d, approver({ setting: 'compliance_manager' }))).toBe('role');
    expect(
      deviationApproveBlock(
        d,
        approver({ setting: 'compliance_manager', complianceManager: true }),
      ),
    ).toBeNull();
    const approved = deviation({
      approvals: [
        { userId: 'u-me', label: 'Me', roles: ['maintainer'], at: '2026-12-10T00:00:00Z' },
      ],
    });
    expect(deviationApproveBlock(approved, approver({ setting: 'both' }))).toBe('already');
  });

  it('names the missing approvals (four eyes = two people)', () => {
    const m = (userId: string, roles: ('maintainer' | 'compliance_manager')[]) => ({
      userId,
      label: userId,
      roles,
      at: '2026-12-10T00:00:00Z',
    });
    expect(missingApprovals(deviation(), 'maintainer', false)).toEqual(['maintainer']);
    expect(missingApprovals(deviation(), 'compliance_manager', false)).toEqual([
      'compliance_manager',
    ]);
    expect(missingApprovals(deviation(), 'both', true)).toEqual(['any']);
    expect(missingApprovals(deviation(), 'both', false)).toEqual([
      'maintainer',
      'compliance_manager',
    ]);
    expect(
      missingApprovals(deviation({ approvals: [m('a', ['maintainer'])] }), 'both', false),
    ).toEqual(['compliance_manager']);
    expect(
      missingApprovals(
        deviation({ approvals: [m('a', ['maintainer', 'compliance_manager'])] }),
        'both',
        false,
      ),
    ).toEqual(['other']);
    expect(
      missingApprovals(
        deviation({ approvals: [m('a', ['maintainer']), m('b', ['compliance_manager'])] }),
        'both',
        false,
      ),
    ).toEqual([]);
    expect(missingApprovals(deviation({ state: 'approved' }), 'both', false)).toEqual([]);
  });
});

describe('deadlines (ADR-23: today < deadline ≤ today + 365)', () => {
  it('checks the window boundaries', () => {
    expect(deadlineProblem(TODAY, TODAY)).toBe('past');
    expect(deadlineProblem(addDays(TODAY, 1), TODAY)).toBeNull();
    expect(deadlineProblem(addDays(TODAY, 365), TODAY)).toBeNull();
    expect(deadlineProblem(addDays(TODAY, 366), TODAY)).toBe('tooFar');
    expect(deadlineWindow(TODAY)).toEqual({ min: '2026-12-16', max: '2027-12-15' });
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
  });

  it('computes badge tone with the reminder window', () => {
    expect(daysUntil('2026-12-20', TODAY)).toBe(5);
    expect(deadlineBadge({ deadline: '2027-03-01', state: 'approved' }, TODAY, 14).tone).toBe('ok');
    expect(deadlineBadge({ deadline: '2026-12-29', state: 'approved' }, TODAY, 14)).toEqual({
      tone: 'due',
      days: 14,
    });
    expect(deadlineBadge({ deadline: '2026-12-10', state: 'approved' }, TODAY, 14)).toEqual({
      tone: 'overdue',
      days: -5,
    });
    expect(deadlineBadge({ deadline: '2027-03-01', state: 'overdue' }, TODAY, 14).tone).toBe(
      'overdue',
    );
    expect(deadlineBadge({ deadline: '2026-12-10', state: 'closed' }, TODAY, 14).tone).toBe(
      'closed',
    );
  });
});

describe('applicability form (AC-2.4.1, AC-2.13.1)', () => {
  it('requires a requirement for scope requirements, not for project-wide', () => {
    const f = { ...emptyForm() };
    expect(validateApplicability(f, TODAY)).toEqual({
      requirements: { code: 'requirementsRequired' },
    });
    expect(validateApplicability({ ...f, scope: 'project' }, TODAY)).toEqual({});
    expect(validateApplicability({ ...f, requirements: ['REQ-1.1'] }, TODAY)).toEqual({});
  });

  it('rejects not applicable without justification', () => {
    const f = { ...emptyForm(), status: 'not_applicable' as const, justification: '  ' };
    expect(validateApplicability(f, TODAY)).toEqual({
      justification: { code: 'justificationRequired' },
    });
    expect(validateApplicability({ ...f, justification: 'No AI system.' }, TODAY)).toEqual({});
  });

  it('names every missing deviation field', () => {
    const f = { ...emptyForm(), status: 'deviation' as const };
    expect(validateApplicability(f, TODAY)).toEqual({
      justification: { code: 'justificationRequired' },
      owner: { code: 'ownerRequired' },
      deadline: { code: 'deadlineRequired' },
    });
    const filled = { ...f, justification: 'Fix in Q1', owner: 'u-1' };
    expect(validateApplicability({ ...filled, deadline: TODAY }, TODAY).deadline).toEqual({
      code: 'deadlinePast',
    });
    expect(
      validateApplicability({ ...filled, deadline: addDays(TODAY, 366) }, TODAY).deadline,
    ).toEqual({ code: 'deadlineTooFar' });
    expect(validateApplicability({ ...filled, deadline: addDays(TODAY, 30) }, TODAY)).toEqual({});
  });

  it('sends only the fields the status allows', () => {
    const base = {
      ...emptyForm(),
      requirements: ['REQ-1.2', 'REQ-1.2'],
      justification: ' why ',
      decision: 'ADR-3',
      owner: 'u-1',
      deadline: '2027-01-31',
      followUpTask: 'TASK-4',
    };
    expect(inputFromForm(base)).toEqual({
      status: 'applicable',
      scope: 'requirements',
      requirements: ['REQ-1.2'],
      justification: 'why',
      decision: 'ADR-3',
    });
    expect(inputFromForm({ ...base, justification: '', decision: '' })).toEqual({
      status: 'applicable',
      scope: 'requirements',
      requirements: ['REQ-1.2'],
      decision: null,
    });
    expect(inputFromForm({ ...base, status: 'not_applicable' })).toEqual({
      status: 'not_applicable',
      justification: 'why',
      decision: 'ADR-3',
    });
    expect(inputFromForm({ ...base, status: 'deviation', scope: 'project' })).toEqual({
      status: 'deviation',
      scope: 'project',
      requirements: ['REQ-1.2'],
      justification: 'why',
      decision: 'ADR-3',
      deviation: { owner: 'u-1', deadline: '2027-01-31', followUpTask: 'TASK-4' },
    });
  });

  it('round-trips stored decisions and proposals', () => {
    const a = appl({
      status: 'deviation',
      scope: null,
      justification: 'later',
      deviation: deviation({ followUpTask: 'TASK-9' }),
    });
    expect(formFrom(a)).toEqual({
      status: 'deviation',
      scope: 'requirements',
      requirements: ['REQ-1.2'],
      justification: 'later',
      decision: '',
      owner: 'u-owner',
      deadline: '2027-01-31',
      followUpTask: 'TASK-9',
    });
    expect(
      formFromInput({ status: 'applicable', scope: 'project', decision: 'ADR-1' }),
    ).toMatchObject({
      status: 'applicable',
      scope: 'project',
      requirements: [],
      decision: 'ADR-1',
    });
  });

  it('maps server issues to fields', () => {
    const err = new ApiError(400, {
      code: 'VALIDATION_FAILED',
      details: {
        issues: [
          { path: 'requirements.1', message: 'REQ-9.9 not in an approved revision' },
          { path: 'deviation.owner', message: 'not a project member' },
          { path: 'deviation.followUpTask', message: 'TASK-77 not found' },
          { path: ['deviation', 'deadline'], message: 'must be after today' },
        ],
      },
    });
    expect(serverFieldErrors(err)).toEqual({
      requirements: { server: 'REQ-9.9 not in an approved revision' },
      owner: { server: 'not a project member' },
      followUpTask: { server: 'TASK-77 not found' },
      deadline: { server: 'must be after today' },
    });
    expect(serverFieldErrors(new ApiError(409, { code: 'CONFLICT' }))).toBeNull();
    expect(serverFieldErrors(new Error('x'))).toBeNull();
  });

  it('lists requirements of approved revisions sorted by key', () => {
    const spec = (key: string, reqs: string[]) => ({
      key,
      content: {
        context: '',
        goals: '',
        nonGoals: '',
        constraints: '',
        openQuestions: '',
        requirements: reqs.map((k, i) => ({
          key: k,
          number: i + 1,
          priority: 'must' as const,
          text: `Text ${k}`,
          criteria: [],
        })),
      },
    });
    expect(
      requirementOptions([
        spec('SPEC-2', ['REQ-2.1']),
        spec('SPEC-1', ['REQ-1.10', 'REQ-1.2']),
      ]).map((o) => o.key),
    ).toEqual(['REQ-1.2', 'REQ-1.10', 'REQ-2.1']);
  });
});

describe('coverage view (REQ-2.5)', () => {
  const controls = [
    ctrl('Art.9', 'unmapped'),
    ctrl('Art.10', 'not_applicable', {
      applicability: appl({ status: 'not_applicable', scope: null, requirements: [] }),
    }),
    ctrl('Art.13', 'covered', { applicability: appl(), tasks: ['TASK-1'] }),
    ctrl('Art.14', 'evidenced', {
      stale: true,
      applicability: appl({ requirements: ['REQ-1.3'] }),
    }),
    ctrl('ORG.1', 'deviation_overdue', {
      applicability: appl({
        status: 'deviation',
        deviation: deviation({ state: 'overdue', deadline: '2026-12-01' }),
      }),
      openProposals: 1,
    }),
    ctrl('ORG.2', 'proposed_deviation', {
      catalog: 'BSI',
      applicability: appl({
        status: 'deviation',
        deviation: deviation({ deadline: '2027-02-01' }),
      }),
    }),
    ctrl('ORG.3', 'deviation', {
      applicability: appl({
        status: 'deviation',
        deviation: deviation({ state: 'approved', deadline: '2027-01-10' }),
      }),
    }),
  ];

  it('counts gaps as the server does (stale counts)', () => {
    expect(controls.filter(isGap).map((c) => c.id)).toEqual(['Art.9', 'Art.14', 'ORG.1']);
  });

  it('counts per status and lists every status once', () => {
    expect(new Set(COVERAGE_STATUSES).size).toBe(10);
    const n = countByStatus(controls);
    expect(n.unmapped).toBe(1);
    expect(n.deviation).toBe(1);
    expect(n.done).toBe(0);
  });

  it('filters by status, catalog, query, gaps, stale and proposals', () => {
    const f = emptyControlFilter();
    expect(filterControls(controls, f)).toHaveLength(7);
    expect(filterControls(controls, { ...f, statuses: ['unmapped', 'covered'] })).toHaveLength(2);
    expect(filterControls(controls, { ...f, catalog: 'BSI' }).map((c) => c.id)).toEqual(['ORG.2']);
    expect(filterControls(controls, { ...f, query: 'art.1' }).map((c) => c.id)).toEqual([
      'Art.10',
      'Art.13',
      'Art.14',
    ]);
    expect(filterControls(controls, { ...f, query: 'req-1.3' }).map((c) => c.id)).toEqual([
      'Art.14',
    ]);
    expect(filterControls(controls, { ...f, gapsOnly: true })).toHaveLength(3);
    expect(filterControls(controls, { ...f, staleOnly: true })).toHaveLength(1);
    expect(filterControls(controls, { ...f, proposalsOnly: true }).map((c) => c.id)).toEqual([
      'ORG.1',
    ]);
  });

  it('sorts deviations by deadline with overdue first', () => {
    expect(deviationRows(controls).map((r) => r.control.id)).toEqual(['ORG.1', 'ORG.3', 'ORG.2']);
  });
});

describe('subscriptions (REQ-2.3, REQ-2.6)', () => {
  const rev = {
    groups: [
      { id: 'G1', parentId: null },
      { id: 'G1.a', parentId: 'G1' },
      { id: 'G2', parentId: null },
    ],
    controls: [
      control('c1', { groupId: 'G1' }),
      control('c2', { groupId: 'G1.a' }),
      control('c2.1', { groupId: 'G1.a', parentControlId: 'c2' }),
      control('c3', { groupId: 'G2' }),
      control('c4', { groupId: 'G2', withdrawn: true }),
    ],
  };

  it('resolves a selection like the server (subgroups, enhancements, no withdrawn)', () => {
    expect(selectedControlIds(rev, { all: true })).toEqual(['c1', 'c2', 'c2.1', 'c3']);
    expect(selectedControlIds(rev, { groups: ['G1'], controls: [] })).toEqual(['c1', 'c2', 'c2.1']);
    expect(selectedControlIds(rev, { groups: [], controls: ['c2', 'c4'] })).toEqual(['c2', 'c2.1']);
    expect(toggleInSelection({ groups: ['G1'], controls: [] }, 'groups', 'G1')).toEqual({
      groups: [],
      controls: [],
    });
    expect(toggleInSelection({ groups: [], controls: [] }, 'controls', 'c3').controls).toEqual([
      'c3',
    ]);
  });

  it('previews which decisions become stale on upgrade', () => {
    const fields = (title: string) => ({
      label: null,
      title,
      statement: title,
      guidance: '',
      withdrawn: false,
    });
    const diff: CatalogDiff = {
      catalog: 'AIACT',
      from: 2,
      to: 3,
      groups: [],
      controls: [
        {
          id: 'Art.13',
          previousId: null,
          change: 'changed',
          fields: ['statement'],
          before: fields('a'),
          after: fields('b'),
        },
        {
          id: 'Art.99',
          previousId: null,
          change: 'removed',
          fields: [],
          before: fields('x'),
          after: null,
        },
        {
          id: 'Art.14a',
          previousId: 'Art.14',
          change: 'renamed',
          fields: [],
          before: fields('y'),
          after: fields('y'),
        },
        {
          id: 'Art.50',
          previousId: null,
          change: 'added',
          fields: [],
          before: null,
          after: fields('n'),
        },
        {
          id: 'Other',
          previousId: null,
          change: 'changed',
          fields: ['title'],
          before: fields('o'),
          after: fields('p'),
        },
      ],
      summary: { added: 1, removed: 1, changed: 2, renamed: 1 },
    };
    const p = upgradePreview(diff, ['Art.13', 'Art.99', 'Art.14'], ['Art.13', 'Art.14']);
    expect(p.affected.map((c) => c.id)).toEqual(['Art.13', 'Art.99', 'Art.14a']);
    expect(p.staleIds).toEqual(['Art.13', 'Art.14']);
    expect(p.added.map((c) => c.id)).toEqual(['Art.50']);
  });

  it('shows old and new control text of stale decisions (AC-2.6.1)', () => {
    const rows = staleRows([
      {
        kind: 'control',
        control: 'Art.13',
        change: 'changed',
        previousId: null,
        fromRevision: 2,
        toRevision: 3,
        before: { label: null, title: 'T', statement: 'old text', guidance: '', withdrawn: false },
        after: { label: null, title: 'T2', statement: 'new text', guidance: '', withdrawn: false },
      },
      {
        kind: 'requirement',
        requirement: 'REQ-1.2',
        change: 'removed',
        fromRevision: 1,
        toRevision: 2,
        before: { text: 'req text' },
        after: null,
      },
    ]);
    expect(rows[0]).toMatchObject({
      key: 'Art.13',
      before: 'old text',
      after: 'new text',
      titleAfter: 'T2',
    });
    expect(rows[1]).toMatchObject({ key: 'REQ-1.2', before: 'req text', after: null });
    expect(staleRows(null)).toEqual([]);
  });
});

describe('links and bundle (AC-2.4.2, REQ-2.10, REQ-2.12)', () => {
  it('builds and parses control deep links', () => {
    expect(compliancePath('SH', { catalog: 'AIACT', id: 'Art.13' })).toBe(
      '/projects/SH?tab=compliance&control=AIACT%2FArt.13',
    );
    expect(parseControlParam('AIACT/Art.13')).toEqual({ catalog: 'AIACT', control: 'Art.13' });
    expect(parseControlParam('AIACT')).toBeNull();
    expect(parseControlParam('/x')).toBeNull();
    expect(parseControlParam(null)).toBeNull();
  });

  it('links deviation chat decisions to the control in the compliance tab', () => {
    expect(
      chatDecisionLink({
        project: 'SH',
        action: 'deviation.approve',
        target: {
          spec: null,
          revision: null,
          decision: null,
          thread: null,
          question: null,
          catalog: 'AIACT',
          control: 'Art.14',
        },
      }),
    ).toBe('/projects/SH?tab=compliance&control=AIACT%2FArt.14');
  });

  it('reads the controls of a bundle (golden file shape)', () => {
    const md = [
      '# TASK-1',
      '',
      '## Controls',
      '',
      '### AIACT Art.13 – Transparency',
      '',
      'Catalog AIACT, revision 2 · label Art. 13 · applicable to REQ-1.1 · decision ADR-3',
      '',
      '### AIACT Art.14 – Human oversight',
      '',
      'Catalog AIACT, revision 2 · deviation, mapped to REQ-1.1 · DEVIATION until 2027-02-28 · STALE: the mapping awaits review after a change',
      '',
      '### BSI GC.1.1 – Proposed exception',
      '',
      'Catalog BSI, revision 1 · deviation, mapped to REQ-1.1 · deviation until 2027-03-31 proposed, not approved: the control applies',
      '',
      '### Project-wide: AIACT ORG.2 – Secrets',
      '',
      'Catalog AIACT, revision 2 · project-wide · OVERDUE (deadline 2027-01-31)',
      '',
      '## Next',
      '### Not a control',
    ].join('\n');
    expect(bundleControls(md)).toEqual([
      {
        catalog: 'AIACT',
        id: 'Art.13',
        title: 'Transparency',
        projectWide: false,
        deviation: null,
        stale: false,
      },
      {
        catalog: 'AIACT',
        id: 'Art.14',
        title: 'Human oversight',
        projectWide: false,
        deviation: 'active',
        stale: true,
      },
      {
        catalog: 'BSI',
        id: 'GC.1.1',
        title: 'Proposed exception',
        projectWide: false,
        deviation: 'proposed',
        stale: false,
      },
      {
        catalog: 'AIACT',
        id: 'ORG.2',
        title: 'Secrets',
        projectWide: true,
        deviation: 'overdue',
        stale: false,
      },
    ]);
    expect(bundleControls('# no controls')).toEqual([]);
  });
});

describe('compliance i18n (DE/EN)', () => {
  it('the compliance block has the same keys and placeholders in both languages', () => {
    expect(Object.keys(complianceEn).sort()).toEqual(Object.keys(complianceDe).sort());
    for (const [k, v] of Object.entries(complianceDe))
      expect(placeholders(complianceEn[k as keyof typeof complianceDe]), k).toEqual(
        placeholders(v),
      );
  });

  it('labels every status, state, role, setting and new webhook event', () => {
    for (const s of COVERAGE_STATUSES) expect(de).toHaveProperty([`compliance.cov.${s}`]);
    for (const s of ['applicable', 'not_applicable', 'deviation']) {
      expect(de).toHaveProperty([`compliance.status.${s}`]);
      expect(de).toHaveProperty([`compliance.statusHelp.${s}`]);
      expect(de).toHaveProperty([`compliance.justificationHelp.${s}`]);
    }
    for (const s of ['proposed', 'approved', 'overdue', 'closed'])
      expect(de).toHaveProperty([`compliance.devState.${s}`]);
    for (const s of ['maintainer', 'compliance_manager', 'both']) {
      expect(de).toHaveProperty([`compliance.settings.approval.${s}`]);
      expect(de).toHaveProperty([`compliance.dev.approvalNote.${s}`]);
    }
    for (const r of ['maintainer', 'compliance_manager', 'owner'])
      expect(de).toHaveProperty([`compliance.role.${r}`]);
    for (const m of ['maintainer', 'compliance_manager', 'any', 'other'])
      expect(de).toHaveProperty([`compliance.missing.${m}`]);
    for (const b of ['state', 'owner', 'role', 'already'])
      expect(de).toHaveProperty([`compliance.dev.block.${b}`]);
    for (const e of [
      'requirementsRequired',
      'justificationRequired',
      'ownerRequired',
      'deadlineRequired',
      'deadlinePast',
      'deadlineTooFar',
    ])
      expect(de).toHaveProperty([`compliance.error.${e}`]);
    for (const f of ['csv', 'json', 'markdown', 'oscal'])
      expect(de).toHaveProperty([`compliance.soa.${f}`]);
    for (const e of WEBHOOK_EVENTS) {
      expect(de).toHaveProperty([`webhooks.event.${e}`]);
      expect(en).toHaveProperty([`webhooks.event.${e}`]);
    }
    expect(de).toHaveProperty(['chat.action.deviation.approve']);
    expect(en['project.tab.compliance']).toBe('Compliance');
  });
});
