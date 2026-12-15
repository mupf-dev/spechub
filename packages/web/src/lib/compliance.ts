import { ApiError } from '../api/client';
import type { CatalogControl, CatalogDiff, CatalogGroup } from '../api/catalog-types';
import type {
  ApplicabilityInput,
  ApplicabilityScope,
  ApplicabilityStaleChange,
  ApplicabilityStatus,
  ApplicabilityView,
  ApproverRole,
  ComplianceCoverageView,
  ControlCoverageStatus,
  DeviationApproval,
  DeviationState,
  DeviationView,
  ProjectControlSummary,
  SubscriptionSelection,
} from '../api/compliance-types';
import type { Priority, ProjectRole, ProjectView, SpecView } from '../api/types';

/**
 * Pure helpers of the project tab "Compliance" (SPEC-2 REQ-2.3–2.6, 2.12, 2.13, ADR-22,
 * ADR-23, docs/contracts/phase7.md): permissions mirrored from the server, applicability form
 * and its validation (mirror of `checkApplicability`), deviation approval and deadlines,
 * coverage filters, subscription selection, upgrade preview and the bundle's `## Controls`.
 */

// ---------------------------------------------------------------------------------------------
// Permissions (mirror of packages/core/src/permissions.ts and services/compliance.ts)

export type ComplianceRights = {
  /** Subscribe, change, upgrade, unsubscribe, decide, confirm, accept/reject proposals. */
  manage: boolean;
  /** Propose a mapping (contributor+). */
  propose: boolean;
  /** Maintainer role for deviation approval (maintainer+, workspace admins hold admin). */
  maintainer: boolean;
};

const isMaintainerRole = (r: ProjectRole | null | undefined) => r === 'admin' || r === 'maintainer';

/** `compliance.manage` = maintainer+, `compliance.propose` = contributor+ (humans). */
export function complianceRights(
  myRole: ProjectRole | null | undefined,
  isWorkspaceAdmin: boolean,
): ComplianceRights {
  const maintainer = isWorkspaceAdmin || isMaintainerRole(myRole);
  return { manage: maintainer, propose: maintainer || myRole === 'contributor', maintainer };
}

/** The deviation settings of a project; older servers answer without them (defaults). */
export function deviationSettings(
  p: Pick<ProjectView, 'deviationApproval' | 'deviationReminderDays'>,
): {
  approval: DeviationApproval;
  reminderDays: number;
} {
  return {
    approval: p.deviationApproval ?? 'maintainer',
    reminderDays: p.deviationReminderDays ?? 14,
  };
}

export type ApproverContext = {
  meId: string | undefined;
  maintainer: boolean;
  complianceManager: boolean;
  solo: boolean;
  setting: DeviationApproval;
};

/** Roles the signed-in human approves with (`approverRoles` of the core). */
export function approverRoles(ctx: ApproverContext, ownerId: string | null): ApproverRole[] {
  const roles: ApproverRole[] = [];
  if (ctx.maintainer) roles.push('maintainer');
  if (ctx.complianceManager) roles.push('compliance_manager');
  if (ctx.solo && ctx.meId !== undefined && ownerId === ctx.meId) roles.push('owner');
  return roles;
}

/** Whether these roles may approve under the project setting (`qualifies` of the core). */
export function qualifiesForDeviation(setting: DeviationApproval, roles: ApproverRole[]): boolean {
  if (roles.includes('owner')) return true;
  switch (setting) {
    case 'maintainer':
      return roles.includes('maintainer');
    case 'compliance_manager':
      return roles.includes('compliance_manager');
    case 'both':
      return roles.includes('maintainer') || roles.includes('compliance_manager');
  }
}

export type ApproveBlock = 'state' | 'owner' | 'role' | 'already' | null;

/**
 * Why the signed-in human cannot approve this deviation, or null when they can: only
 * `proposed` deviations; team mode: never the owner; the setting's role; not twice.
 */
export function deviationApproveBlock(
  dev: Pick<DeviationView, 'state' | 'owner' | 'approvals'>,
  ctx: ApproverContext,
): ApproveBlock {
  if (dev.state !== 'proposed') return 'state';
  if (ctx.meId !== undefined && dev.approvals.some((a) => a.userId === ctx.meId)) return 'already';
  if (!ctx.solo && dev.owner.userId === ctx.meId) return 'owner';
  if (!qualifiesForDeviation(ctx.setting, approverRoles(ctx, dev.owner.userId))) return 'role';
  return null;
}

/**
 * Still missing approvals: a role, `any` (solo mode: one approval by a qualified person or the
 * owner) or `other` (four-eyes mode: a second person).
 */
export type MissingApproval = 'maintainer' | 'compliance_manager' | 'any' | 'other';

/** Mirror of `approvalComplete`: what a proposed deviation still needs. */
export function missingApprovals(
  dev: Pick<DeviationView, 'state' | 'approvals'>,
  setting: DeviationApproval,
  solo: boolean,
): MissingApproval[] {
  if (dev.state !== 'proposed') return [];
  const a = dev.approvals;
  if (solo) return a.length > 0 ? [] : ['any'];
  if (setting !== 'both') return a.length > 0 ? [] : [setting];
  const complete = a.some((x) =>
    a.some(
      (y) =>
        x.userId !== y.userId &&
        x.roles.includes('maintainer') &&
        y.roles.includes('compliance_manager'),
    ),
  );
  if (complete) return [];
  const hasM = a.some((x) => x.roles.includes('maintainer'));
  const hasC = a.some((x) => x.roles.includes('compliance_manager'));
  if (!hasM && !hasC) return ['maintainer', 'compliance_manager'];
  if (!hasM) return ['maintainer'];
  if (!hasC) return ['compliance_manager'];
  return ['other'];
}

// ---------------------------------------------------------------------------------------------
// Dates (deviation deadlines are UTC days, like the server's `utcDay`)

export const utcToday = (now: Date = new Date()) => now.toISOString().slice(0, 10);

export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Allowed deadline window (ADR-23): today < deadline ≤ today + 365 days. */
export const deadlineWindow = (today: string) => ({
  min: addDays(today, 1),
  max: addDays(today, 365),
});

export function deadlineProblem(deadline: string, today: string): 'past' | 'tooFar' | null {
  if (deadline <= today) return 'past';
  if (deadline > addDays(today, 365)) return 'tooFar';
  return null;
}

/** Whole days from `today` to `deadline` (negative when passed). */
export function daysUntil(deadline: string, today: string): number {
  const ms = Date.parse(`${deadline}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`);
  return Math.round(ms / 86_400_000);
}

export type DeadlineTone = 'overdue' | 'due' | 'ok' | 'closed';

/**
 * Badge of a deviation deadline: `overdue` when the job marked it or the day passed, `due`
 * inside the reminder window (`deviationReminderDays`), `closed` for closed deviations.
 */
export function deadlineBadge(
  dev: Pick<DeviationView, 'deadline' | 'state'>,
  today: string,
  reminderDays: number,
): { tone: DeadlineTone; days: number } {
  const days = daysUntil(dev.deadline, today);
  if (dev.state === 'closed') return { tone: 'closed', days };
  if (dev.state === 'overdue' || days < 0) return { tone: 'overdue', days };
  if (days <= reminderDays) return { tone: 'due', days };
  return { tone: 'ok', days };
}

// ---------------------------------------------------------------------------------------------
// Applicability form and validation (mirror of `checkApplicability`, AC-2.4.1, AC-2.13.1)

export type ApplicabilityForm = {
  status: ApplicabilityStatus;
  scope: ApplicabilityScope;
  requirements: string[];
  justification: string;
  decision: string;
  owner: string;
  deadline: string;
  followUpTask: string;
};

export type ApplicabilityField =
  | 'status'
  | 'scope'
  | 'requirements'
  | 'justification'
  | 'decision'
  | 'owner'
  | 'deadline'
  | 'followUpTask';

/** Client error codes (`compliance.error.<code>`) or a server message (`{ server }`). */
export type FieldError =
  | { code: 'requirementsRequired' | 'justificationRequired' | 'ownerRequired' }
  | { code: 'deadlineRequired' | 'deadlinePast' | 'deadlineTooFar' }
  | { server: string };
export type FieldErrors = Partial<Record<ApplicabilityField, FieldError>>;

export const emptyForm = (): ApplicabilityForm => ({
  status: 'applicable',
  scope: 'requirements',
  requirements: [],
  justification: '',
  decision: '',
  owner: '',
  deadline: '',
  followUpTask: '',
});

/** Form from a stored decision, or from a proposal's input. */
export function formFrom(
  a: Pick<ApplicabilityView, 'status' | 'scope' | 'requirements' | 'justification' | 'decision'> & {
    deviation?: {
      owner: string | { userId: string };
      deadline: string;
      followUpTask?: string | null;
    } | null;
  },
): ApplicabilityForm {
  const d = a.deviation;
  const owner = d ? (typeof d.owner === 'string' ? d.owner : d.owner.userId) : '';
  return {
    status: a.status,
    scope: a.scope ?? 'requirements',
    requirements: [...a.requirements],
    justification: a.justification,
    decision: a.decision ?? '',
    owner,
    deadline: d?.deadline ?? '',
    followUpTask: d?.followUpTask ?? '',
  };
}

export const formFromInput = (i: ApplicabilityInput): ApplicabilityForm =>
  formFrom({
    status: i.status,
    scope: i.scope ?? null,
    requirements: i.requirements ?? [],
    justification: i.justification ?? '',
    decision: i.decision ?? null,
    deviation: i.deviation ?? null,
  });

/** Request body of a form: only the fields its status allows. */
export function inputFromForm(f: ApplicabilityForm): ApplicabilityInput {
  const justification = f.justification.trim();
  const decision = f.decision.trim() || null;
  const requirements = [...new Set(f.requirements)];
  switch (f.status) {
    case 'applicable':
      return {
        status: 'applicable',
        scope: f.scope,
        requirements,
        ...(justification && { justification }),
        decision,
      };
    case 'not_applicable':
      return { status: 'not_applicable', justification, decision };
    case 'deviation':
      return {
        status: 'deviation',
        scope: f.scope,
        requirements,
        justification,
        decision,
        deviation: {
          owner: f.owner,
          deadline: f.deadline,
          followUpTask: f.followUpTask.trim() || null,
        },
      };
  }
}

/** Field errors before saving; empty object when the form may be sent. */
export function validateApplicability(f: ApplicabilityForm, today: string): FieldErrors {
  const e: FieldErrors = {};
  const justification = f.justification.trim();
  if (f.status === 'applicable' && f.scope === 'requirements' && f.requirements.length === 0)
    e.requirements = { code: 'requirementsRequired' };
  if (f.status !== 'applicable' && justification === '')
    e.justification = { code: 'justificationRequired' };
  if (f.status === 'deviation') {
    if (!f.owner) e.owner = { code: 'ownerRequired' };
    if (!f.deadline) e.deadline = { code: 'deadlineRequired' };
    else {
      const p = deadlineProblem(f.deadline, today);
      if (p) e.deadline = { code: p === 'past' ? 'deadlinePast' : 'deadlineTooFar' };
    }
  }
  return e;
}

const FIELD_OF_PATH: Record<string, ApplicabilityField> = {
  status: 'status',
  scope: 'scope',
  requirements: 'requirements',
  justification: 'justification',
  decision: 'decision',
  deviation: 'status',
  'deviation.owner': 'owner',
  'deviation.deadline': 'deadline',
  'deviation.followUpTask': 'followUpTask',
};

/**
 * Field errors from a `VALIDATION_FAILED` problem (`details.issues[].path`, e.g.
 * `requirements.0`, `deviation.deadline`); null when the error is not field-specific.
 */
export function serverFieldErrors(err: unknown): FieldErrors | null {
  if (!(err instanceof ApiError) || err.problem.code !== 'VALIDATION_FAILED') return null;
  const details = err.problem.details as { issues?: unknown } | undefined;
  if (!details || !Array.isArray(details.issues)) return null;
  const out: FieldErrors = {};
  for (const raw of details.issues) {
    if (typeof raw !== 'object' || raw === null) continue;
    const issue = raw as { path?: unknown; message?: unknown };
    const path = Array.isArray(issue.path) ? issue.path.join('.') : String(issue.path ?? '');
    const field =
      FIELD_OF_PATH[path] ??
      FIELD_OF_PATH[path.replace(/\.\d+$/, '')] ??
      FIELD_OF_PATH[path.split('.')[0] ?? ''];
    if (!field || out[field]) continue;
    out[field] = { server: typeof issue.message === 'string' ? issue.message : path };
  }
  return Object.keys(out).length ? out : null;
}

// ---------------------------------------------------------------------------------------------
// Coverage (REQ-2.5)

export const COVERAGE_STATUSES: readonly ControlCoverageStatus[] = [
  'unmapped',
  'mapped_uncovered',
  'deviation_overdue',
  'proposed_deviation',
  'deviation',
  'project_wide',
  'covered',
  'done',
  'evidenced',
  'not_applicable',
];

const GAP_STATUSES = new Set<ControlCoverageStatus>([
  'unmapped',
  'mapped_uncovered',
  'deviation_overdue',
]);

/** Gap = unmapped, mapped without task, overdue deviation, or stale (as `isGap` of the core). */
export const isGap = (c: Pick<ProjectControlSummary, 'status' | 'stale'>) =>
  c.stale || GAP_STATUSES.has(c.status);

/** CSS class of a coverage status (shape + colour + label, never colour only). */
export function coverageClass(s: ControlCoverageStatus): string {
  switch (s) {
    case 'unmapped':
    case 'mapped_uncovered':
      return 'cov-uncovered';
    case 'covered':
      return 'cov-covered';
    case 'done':
      return 'cov-done';
    case 'evidenced':
      return 'cov-evidenced';
    case 'project_wide':
      return 'ccov-project';
    case 'not_applicable':
      return 'ccov-na';
    case 'deviation':
      return 'ccov-deviation';
    case 'proposed_deviation':
      return 'ccov-deviation ccov-proposed';
    case 'deviation_overdue':
      return 'ccov-overdue';
  }
}

export const allControls = (cov: ComplianceCoverageView | undefined): ProjectControlSummary[] =>
  (cov?.catalogs ?? []).flatMap((c) => c.controls);

export type ControlFilter = {
  statuses: ControlCoverageStatus[];
  catalog: string;
  query: string;
  gapsOnly: boolean;
  staleOnly: boolean;
  proposalsOnly: boolean;
};

export const emptyControlFilter = (): ControlFilter => ({
  statuses: [],
  catalog: '',
  query: '',
  gapsOnly: false,
  staleOnly: false,
  proposalsOnly: false,
});

export function filterControls(
  controls: ProjectControlSummary[],
  f: ControlFilter,
): ProjectControlSummary[] {
  const q = f.query.trim().toLowerCase();
  return controls.filter(
    (c) =>
      (!f.catalog || c.catalog === f.catalog) &&
      (f.statuses.length === 0 || f.statuses.includes(c.status)) &&
      (!f.gapsOnly || isGap(c)) &&
      (!f.staleOnly || c.stale) &&
      (!f.proposalsOnly || c.openProposals > 0) &&
      (!q ||
        c.id.toLowerCase().includes(q) ||
        (c.label ?? '').toLowerCase().includes(q) ||
        c.title.toLowerCase().includes(q) ||
        (c.applicability?.requirements ?? []).some((r) => r.toLowerCase() === q)),
  );
}

/** Number of controls per coverage status (for the filter chips). */
export function countByStatus(
  controls: ProjectControlSummary[],
): Record<ControlCoverageStatus, number> {
  const out = Object.fromEntries(COVERAGE_STATUSES.map((s) => [s, 0])) as Record<
    ControlCoverageStatus,
    number
  >;
  for (const c of controls) out[c.status] += 1;
  return out;
}

export type DeviationRow = {
  control: ProjectControlSummary;
  applicability: ApplicabilityView;
  deviation: DeviationView;
};

/** Active deviations (not closed), sorted by deadline; overdue ones come first naturally. */
export function deviationRows(controls: ProjectControlSummary[]): DeviationRow[] {
  const rows: DeviationRow[] = [];
  for (const c of controls) {
    const a = c.applicability;
    if (a?.status === 'deviation' && a.deviation && a.deviation.state !== 'closed')
      rows.push({ control: c, applicability: a, deviation: a.deviation });
  }
  const rank = (s: DeviationState) => (s === 'overdue' ? 0 : 1);
  return rows.sort(
    (x, y) =>
      rank(x.deviation.state) - rank(y.deviation.state) ||
      x.deviation.deadline.localeCompare(y.deviation.deadline) ||
      x.control.catalog.localeCompare(y.control.catalog) ||
      x.control.id.localeCompare(y.control.id),
  );
}

// ---------------------------------------------------------------------------------------------
// Requirements of approved spec revisions (picker)

export type RequirementOption = { key: string; spec: string; text: string; priority: Priority };

const reqNumbers = (k: string) => k.replace(/^REQ-/, '').split('.').map(Number);
export const byRequirementKey = (a: string, b: string) => {
  const pa = reqNumbers(a);
  const pb = reqNumbers(b);
  return (pa[0]! - pb[0]!) * 1e6 + ((pa[1] ?? 0) - (pb[1] ?? 0));
};

/** Requirements of the given approved spec revisions, sorted by key. */
export function requirementOptions(
  specs: Pick<SpecView, 'key' | 'content'>[],
): RequirementOption[] {
  return specs
    .flatMap((s) =>
      s.content.requirements.map((r) => ({
        key: r.key,
        spec: s.key,
        text: r.text,
        priority: r.priority,
      })),
    )
    .sort((a, b) => byRequirementKey(a.key, b.key));
}

// ---------------------------------------------------------------------------------------------
// Subscription selection (REQ-2.3; mirror of `selectedControls`)

export const selectionIsAll = (s: SubscriptionSelection): s is { all: true } => 'all' in s;

export const emptySelection = (): { groups: string[]; controls: string[] } => ({
  groups: [],
  controls: [],
});

export function toggleInSelection(
  s: { groups: string[]; controls: string[] },
  kind: 'groups' | 'controls',
  id: string,
): { groups: string[]; controls: string[] } {
  const list = s[kind];
  return { ...s, [kind]: list.includes(id) ? list.filter((x) => x !== id) : [...list, id] };
}

/** IDs of the controls a selection subscribes (without withdrawn controls), document order. */
export function selectedControlIds(
  rev: { groups: Pick<CatalogGroup, 'id' | 'parentId'>[]; controls: CatalogControl[] },
  selection: SubscriptionSelection,
): string[] {
  const active = rev.controls.filter((c) => !c.withdrawn);
  if (selectionIsAll(selection)) return active.map((c) => c.id);
  const groupParent = new Map(rev.groups.map((g) => [g.id, g.parentId]));
  const controlParent = new Map(rev.controls.map((c) => [c.id, c.parentControlId]));
  const groups = new Set(selection.groups);
  const picked = new Set(selection.controls);
  const inGroup = (id: string | null) => {
    const seen = new Set<string>();
    for (let g = id; g && !seen.has(g); g = groupParent.get(g) ?? null) {
      seen.add(g);
      if (groups.has(g)) return true;
    }
    return false;
  };
  const underControl = (id: string) => {
    const seen = new Set<string>();
    for (let c: string | null | undefined = id; c && !seen.has(c); c = controlParent.get(c)) {
      seen.add(c);
      if (picked.has(c)) return true;
    }
    return false;
  };
  return active.filter((c) => underControl(c.id) || inGroup(c.groupId)).map((c) => c.id);
}

// ---------------------------------------------------------------------------------------------
// Upgrade preview (REQ-2.6)

export type UpgradePreview = {
  /** Changed, removed or renamed controls of the current subscription. */
  affected: CatalogDiff['controls'];
  /** Of those, the controls with a decision: they become stale. */
  staleIds: string[];
  /** New controls of the catalog (unmapped after the upgrade if in the selection). */
  added: CatalogDiff['controls'];
};

export function upgradePreview(
  diff: CatalogDiff,
  subscribed: Iterable<string>,
  decided: Iterable<string>,
): UpgradePreview {
  const sub = new Set(subscribed);
  const dec = new Set(decided);
  const oldId = (c: CatalogDiff['controls'][number]) =>
    c.change === 'renamed' ? (c.previousId ?? c.id) : c.id;
  const affected = diff.controls.filter((c) => c.change !== 'added' && sub.has(oldId(c)));
  return {
    affected,
    staleIds: affected.filter((c) => dec.has(oldId(c))).map(oldId),
    added: diff.controls.filter((c) => c.change === 'added'),
  };
}

// ---------------------------------------------------------------------------------------------
// Stale changes (AC-2.6.1: old and new control text)

export type StaleRow =
  | {
      kind: 'control';
      key: string;
      change: 'changed' | 'removed' | 'renamed';
      previousId: string | null;
      from: number;
      to: number;
      titleBefore: string | null;
      titleAfter: string | null;
      before: string | null;
      after: string | null;
    }
  | {
      kind: 'requirement';
      key: string;
      change: 'changed' | 'removed';
      from: number;
      to: number;
      before: string | null;
      after: string | null;
    };

export function staleRows(changes: ApplicabilityStaleChange[] | null | undefined): StaleRow[] {
  return (changes ?? []).map((c) =>
    c.kind === 'control'
      ? {
          kind: 'control',
          key: c.control,
          change: c.change,
          previousId: c.previousId,
          from: c.fromRevision,
          to: c.toRevision,
          titleBefore: c.before?.title ?? null,
          titleAfter: c.after?.title ?? null,
          before: c.before?.statement ?? null,
          after: c.after?.statement ?? null,
        }
      : {
          kind: 'requirement',
          key: c.requirement,
          change: c.change,
          from: c.fromRevision,
          to: c.toRevision,
          before: c.before?.text ?? null,
          after: c.after?.text ?? null,
        },
  );
}

// ---------------------------------------------------------------------------------------------
// Paths

/** `?control=` value: `<CATALOG>/<controlId>` (control IDs contain no slash). */
export const controlParam = (catalog: string, control: string) => `${catalog}/${control}`;

export function parseControlParam(v: string | null): { catalog: string; control: string } | null {
  if (!v) return null;
  const i = v.indexOf('/');
  if (i <= 0 || i === v.length - 1) return null;
  return { catalog: v.slice(0, i), control: v.slice(i + 1) };
}

export function compliancePath(project: string, control?: { catalog: string; id: string }): string {
  const q = new URLSearchParams({ tab: 'compliance' });
  if (control) q.set('control', controlParam(control.catalog, control.id));
  return `/projects/${encodeURIComponent(project)}?${q.toString()}`;
}

// ---------------------------------------------------------------------------------------------
// Context bundle (REQ-2.10, REQ-2.12, ADR-22)

export type BundleControl = {
  catalog: string;
  id: string;
  title: string;
  projectWide: boolean;
  deviation: 'active' | 'proposed' | 'overdue' | null;
  stale: boolean;
};

/** Controls listed in the `## Controls` section of a context bundle (headings `### …`). */
export function bundleControls(markdown: string): BundleControl[] {
  const lines = markdown.split('\n');
  const start = lines.findIndex((l) => l.trim() === '## Controls');
  if (start < 0) return [];
  const out: BundleControl[] = [];
  let current: BundleControl | null = null;
  for (const line of lines.slice(start + 1)) {
    if (/^## /.test(line)) break;
    const h = /^### (Project-wide: )?(\S+) (\S+)(?: – (.*))?$/.exec(line);
    if (h) {
      current = {
        catalog: h[2]!,
        id: h[3]!,
        title: h[4] ?? '',
        projectWide: !!h[1],
        deviation: null,
        stale: false,
      };
      out.push(current);
      continue;
    }
    if (current && line.startsWith('Catalog ')) {
      if (/\bOVERDUE\b/.test(line)) current.deviation = 'overdue';
      else if (/\bDEVIATION until\b/.test(line)) current.deviation = 'active';
      else if (/\bdeviation until .* proposed\b/.test(line)) current.deviation = 'proposed';
      current.stale = /\bSTALE\b/.test(line);
    }
  }
  return out;
}
