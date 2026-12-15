import type { z } from 'zod';
import { documentOrder, type CatalogContent, type CatalogControl } from './catalog-model.ts';
import type { applicabilityInputSchema, coverageStatusSchema } from './compliance-schemas.ts';
import type {
  ApplicabilityScope,
  ApplicabilityStatus,
  DeviationState,
  SubscriptionSelectionJson,
} from './db/types.ts';
import { DomainError } from './errors.ts';
import type { SoaControlStatus } from './oscal/soa.ts';

/**
 * Pure rules of compliance coverage (SPEC-2 REQ-2.3–2.6, 2.10, 2.12, 2.13, ADR-22, ADR-23):
 * subscription selection, applicability validation with the deviation deadline window,
 * coverage status derivation, the `## Controls` section of context bundles and the statement
 * of applicability as CSV and Markdown. No database access.
 */
export type ControlCoverageStatus = z.output<typeof coverageStatusSchema>;
export type ApplicabilityInput = z.input<typeof applicabilityInputSchema>;
export type ParsedApplicabilityInput = z.output<typeof applicabilityInputSchema>;

/** Normalised applicability as stored. */
export type CheckedApplicability = {
  status: ApplicabilityStatus;
  scope: ApplicabilityScope | null;
  requirements: string[];
  justification: string;
  decision: string | null;
  deviation: { owner: string; deadline: string; followUpTask: string | null } | null;
};

/** Coverage statuses that count as a gap (stale rows count as well). */
export const GAP_STATUSES: readonly ControlCoverageStatus[] = [
  'unmapped',
  'mapped_uncovered',
  'deviation_overdue',
];

export const utcDay = (d: Date): string => d.toISOString().slice(0, 10);

export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return utcDay(d);
}

/** Deadline window of a deviation (ADR-23): today < deadline ≤ today + 365 days. */
export function deadlineProblem(deadline: string, today: string): string | null {
  if (deadline <= today) return `must be after today (${today})`;
  const max = addDays(today, 365);
  if (deadline > max) return `must be at most 365 days ahead (${max})`;
  return null;
}

type Issue = { path: string; message: string };

const byRequirementKey = (a: string, b: string) => {
  const pa = a.slice(4).split('.').map(Number);
  const pb = b.slice(4).split('.').map(Number);
  return (pa[0]! - pb[0]!) * 1e6 + (pa[1]! - pb[1]!);
};

/**
 * Conditional applicability rules (AC-2.4.1, AC-2.13.1): justification for `not_applicable`
 * and `deviation`, ≥1 requirement for scope `requirements`, owner and deadline (window) for a
 * deviation. Throws VALIDATION_FAILED naming every offending field.
 */
export function checkApplicability(
  input: ParsedApplicabilityInput,
  today: string,
): CheckedApplicability {
  const issues: Issue[] = [];
  const justification = input.justification ?? '';
  const requirements = [...new Set(input.requirements ?? [])].sort(byRequirementKey);
  let scope: ApplicabilityScope | null = input.scope ?? null;
  let deviation: CheckedApplicability['deviation'] = null;
  switch (input.status) {
    case 'applicable':
      scope ??= 'requirements';
      if (scope === 'requirements' && requirements.length === 0) {
        issues.push({
          path: 'requirements',
          message: 'at least one requirement is required for scope "requirements"',
        });
      }
      break;
    case 'not_applicable':
      if (justification === '')
        issues.push({ path: 'justification', message: 'required for not_applicable' });
      if (scope !== null)
        issues.push({ path: 'scope', message: 'only for applicable and deviation' });
      if (requirements.length > 0)
        issues.push({ path: 'requirements', message: 'not allowed for not_applicable' });
      break;
    case 'deviation': {
      if (justification === '')
        issues.push({ path: 'justification', message: 'required for a deviation' });
      const d = input.deviation;
      if (!d?.owner) issues.push({ path: 'deviation.owner', message: 'required for a deviation' });
      if (!d?.deadline) {
        issues.push({ path: 'deviation.deadline', message: 'required for a deviation' });
      } else {
        const p = deadlineProblem(d.deadline, today);
        if (p) issues.push({ path: 'deviation.deadline', message: p });
      }
      if (d?.owner && d.deadline) {
        deviation = { owner: d.owner, deadline: d.deadline, followUpTask: d.followUpTask ?? null };
      }
      break;
    }
  }
  if (input.status !== 'deviation' && input.deviation) {
    issues.push({ path: 'deviation', message: 'only for status deviation' });
  }
  if (issues.length) {
    const first = issues[0]!;
    throw new DomainError('VALIDATION_FAILED', `${first.path}: ${first.message}`, {
      hint:
        input.status === 'deviation'
          ? 'A deviation needs a justification, an owner (a human project member) and a deadline after today, at most 365 days ahead.'
          : input.status === 'not_applicable'
            ? 'Explain why the control does not apply (justification).'
            : 'Map the control to requirements of approved spec revisions, or use scope "project".',
      details: { issues },
    });
  }
  return {
    status: input.status,
    scope,
    requirements,
    justification,
    decision: input.decision ?? null,
    deviation,
  };
}

/**
 * Controls of a subscription in document order (REQ-2.3): all, or those in a selected group
 * (incl. subgroups), selected themselves, or below a selected control. Withdrawn controls are
 * never subscribed.
 */
export function selectedControls(
  content: CatalogContent,
  selection: SubscriptionSelectionJson,
): CatalogControl[] {
  const { controls } = documentOrder(content);
  const active = controls.filter((x) => !x.withdrawn);
  if ('all' in selection) return active;
  const groupParent = new Map(content.groups.map((g) => [g.id, g.parentId]));
  const controlParent = new Map(content.controls.map((x) => [x.id, x.parentControlId]));
  const groups = new Set(selection.groups);
  const picked = new Set(selection.controls);
  const inGroup = (id: string | null): boolean => {
    for (let g = id; g !== null && g !== undefined; g = groupParent.get(g) ?? null) {
      if (groups.has(g)) return true;
    }
    return false;
  };
  const underControl = (id: string): boolean => {
    for (let c: string | null | undefined = id; c; c = controlParent.get(c)) {
      if (picked.has(c)) return true;
    }
    return false;
  };
  return active.filter((x) => underControl(x.id) || inGroup(x.groupId));
}

/** Unknown group or control IDs of a selection (VALIDATION_FAILED). */
export function assertSelectionKnown(
  content: CatalogContent,
  selection: SubscriptionSelectionJson,
): void {
  if ('all' in selection) return;
  const groups = new Set(content.groups.map((g) => g.id));
  const controls = new Set(content.controls.map((x) => x.id));
  const issues: Issue[] = [
    ...selection.groups
      .map((id, i) => ({ id, path: `selection.groups.${i}` }))
      .filter((g) => !groups.has(g.id))
      .map((g) => ({ path: g.path, message: `unknown group ${g.id}` })),
    ...selection.controls
      .map((id, i) => ({ id, path: `selection.controls.${i}` }))
      .filter((x) => !controls.has(x.id))
      .map((x) => ({ path: x.path, message: `unknown control ${x.id}` })),
  ];
  if (issues.length === 0 && selection.groups.length + selection.controls.length === 0) {
    issues.push({ path: 'selection', message: 'select at least one group or control' });
  }
  if (issues.length) {
    throw new DomainError('VALIDATION_FAILED', `${issues[0]!.path}: ${issues[0]!.message}`, {
      hint: 'Use IDs of the catalog revision, or { all: true }.',
      details: { issues },
    });
  }
}

/** Coverage of one subscribed control (REQ-2.5, ADR-22, ADR-23). */
export function coverageStatusOf(
  row: {
    status: ApplicabilityStatus;
    scope: ApplicabilityScope | null;
    requirements: string[];
    deviationState: DeviationState | null;
  } | null,
  tasks: { status: string; evidence: number }[],
): ControlCoverageStatus {
  if (!row) return 'unmapped';
  if (row.status === 'not_applicable') return 'not_applicable';
  if (row.status === 'deviation') {
    if (row.deviationState === 'overdue') return 'deviation_overdue';
    if (row.deviationState === 'approved') return 'deviation';
    return 'proposed_deviation';
  }
  if (row.requirements.length === 0) return 'project_wide';
  if (tasks.length === 0) return 'mapped_uncovered';
  if (tasks.some((t) => t.status !== 'done')) return 'covered';
  return tasks.every((t) => t.evidence > 0) ? 'evidenced' : 'done';
}

export const isGap = (status: ControlCoverageStatus, stale: boolean): boolean =>
  stale || GAP_STATUSES.includes(status);

// ---------------------------------------------------------------------------------------------
// Context bundle section `## Controls` (REQ-2.10, REQ-2.12, ADR-22)

export type BundleControl = {
  catalog: string;
  revision: number;
  id: string;
  label: string | null;
  title: string;
  /** Statement with parameter insertions rendered (ADR-24). */
  statement: string;
  status: ApplicabilityStatus;
  scope: ApplicabilityScope | null;
  requirements: string[];
  decision: string | null;
  deviation: { deadline: string; state: DeviationState } | null;
  stale: boolean;
};

const NONE = '_None._';

function deviationNote(c: BundleControl): string | null {
  if (c.status !== 'deviation' || !c.deviation) return null;
  if (c.deviation.state === 'overdue') return `OVERDUE (deadline ${c.deviation.deadline})`;
  if (c.deviation.state === 'approved') return `DEVIATION until ${c.deviation.deadline}`;
  return `deviation until ${c.deviation.deadline} proposed, not approved: the control applies`;
}

function mappingNote(c: BundleControl): string {
  const reqs = c.requirements.length ? ` to ${c.requirements.join(', ')}` : '';
  if (c.status === 'deviation') return `deviation${reqs ? `, mapped${reqs}` : ''}`;
  return `applicable${c.scope === 'project' ? ' project-wide' : ''}${reqs}`;
}

/**
 * Mapped controls in full (catalog, revision, ID, label, title, mapping, statement; no
 * guidance), then project-wide controls in short form; each list is already de-duplicated and
 * ordered by catalog key and control order.
 */
export function renderControlsSection(
  mapped: BundleControl[],
  projectWide: BundleControl[],
): string[] {
  const out = ['## Controls', ''];
  if (mapped.length + projectWide.length === 0) out.push(NONE, '');
  const statement = (s: string) => (s.trim() === '' ? NONE : s.trim());
  for (const c of mapped) {
    const meta = [
      `Catalog ${c.catalog}, revision ${c.revision}`,
      ...(c.label && c.label !== c.id ? [`label ${c.label}`] : []),
      mappingNote(c),
      ...(c.decision ? [`decision ${c.decision}`] : []),
      ...(deviationNote(c) ? [deviationNote(c)!] : []),
      ...(c.stale ? ['STALE: the mapping awaits review after a change'] : []),
    ];
    out.push(`### ${c.catalog} ${c.id} – ${c.title}`, '', meta.join(' · '), '');
    out.push(statement(c.statement), '');
  }
  for (const c of projectWide) {
    const meta = [
      `Catalog ${c.catalog}, revision ${c.revision}`,
      'project-wide',
      ...(deviationNote(c) ? [deviationNote(c)!] : []),
    ];
    out.push(`### Project-wide: ${c.catalog} ${c.id} – ${c.title}`, '', meta.join(' · '), '');
    out.push(statement(c.statement), '');
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Statement of applicability: CSV and Markdown (REQ-2.5)

/** One control in the SoA (the OSCAL `SoaControl` plus coverage, see SoaExport). */
export type SoaRow = {
  id: string;
  label?: string;
  title?: string;
  status: SoaControlStatus;
  scope?: ApplicabilityScope | null;
  requirements?: string[];
  justification?: string | null;
  decision?: string | null;
  deviation?: { owner: string; deadline: string; state?: DeviationState } | null;
  coverage: ControlCoverageStatus;
  stale: boolean;
  tasks: string[];
};
export type SoaTable = {
  project: { key: string; name: string };
  generatedAt: string;
  catalogs: { key: string; title: string; revision: number; controls: SoaRow[] }[];
};

const CSV_HEADER = [
  'catalog',
  'revision',
  'control',
  'label',
  'title',
  'status',
  'coverage',
  'scope',
  'requirements',
  'justification',
  'decision',
  'deviation_owner',
  'deviation_deadline',
  'deviation_state',
  'stale',
  'tasks',
];

/** RFC 4180 cell; cells starting with = + - @ are prefixed with ' (spreadsheet formulas). */
function csvCell(v: string): string {
  const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

export function soaToCsv(soa: SoaTable): string {
  const lines = [CSV_HEADER.join(',')];
  for (const c of soa.catalogs) {
    for (const x of c.controls) {
      lines.push(
        [
          c.key,
          String(c.revision),
          x.id,
          x.label ?? '',
          x.title ?? '',
          x.status,
          x.coverage,
          x.scope ?? '',
          (x.requirements ?? []).join(';'),
          x.justification ?? '',
          x.decision ?? '',
          x.deviation?.owner ?? '',
          x.deviation?.deadline ?? '',
          x.deviation?.state ?? '',
          x.stale ? 'true' : 'false',
          x.tasks.join(';'),
        ]
          .map(csvCell)
          .join(','),
      );
    }
  }
  return `${lines.join('\r\n')}\r\n`;
}

const mdCell = (v: string) =>
  v
    .replaceAll('\\', '\\\\')
    .replaceAll('|', '\\|')
    .replace(/\s*\r?\n\s*/g, ' ')
    .trim() || '–';

export function soaToMarkdown(soa: SoaTable): string {
  const out = [
    `# Statement of applicability – ${soa.project.key}`,
    '',
    `> Project ${soa.project.name} · generated ${soa.generatedAt}`,
    '',
  ];
  if (soa.catalogs.length === 0) out.push('_No subscribed catalogs._', '');
  for (const c of soa.catalogs) {
    out.push(`## ${c.key} – ${c.title} (revision ${c.revision})`, '');
    out.push(
      '| Control | Title | Status | Coverage | Requirements | Justification | Deviation | Tasks |',
      '| --- | --- | --- | --- | --- | --- | --- | --- |',
    );
    for (const x of c.controls) {
      const status =
        x.status === 'applicable' && x.scope === 'project' ? 'applicable (project-wide)' : x.status;
      const dev = x.deviation
        ? `${x.deviation.owner}, until ${x.deviation.deadline}${x.deviation.state ? ` (${x.deviation.state})` : ''}`
        : '';
      out.push(
        `| ${[
          x.label && x.label !== x.id ? `${x.id} (${x.label})` : x.id,
          x.title ?? '',
          status,
          `${x.coverage}${x.stale ? ', stale' : ''}`,
          (x.requirements ?? []).join(', '),
          x.justification ?? '',
          dev,
          x.tasks.join(', '),
        ]
          .map(mdCell)
          .join(' | ')} |`,
      );
    }
    out.push('');
  }
  return `${out.join('\n').trimEnd()}\n`;
}
