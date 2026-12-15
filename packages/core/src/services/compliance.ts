import { sql, type Transaction } from 'kysely';
import type { z } from 'zod';
import type { Actor, HumanActor, SystemActor } from '../actor.ts';
import { appendAudit } from '../audit.ts';
import {
  diffCatalogContent,
  documentOrder,
  type CatalogContent,
  type CatalogControl,
} from '../catalog-model.ts';
import {
  applicabilityInputSchema,
  controlFilterSchema,
  mappingProposalInputSchema,
  rejectProposalSchema,
  subscribeSchema,
  updateSubscriptionSchema,
  upgradeSubscriptionSchema,
} from '../compliance-schemas.ts';
import {
  assertSelectionKnown,
  checkApplicability,
  coverageStatusOf,
  isGap,
  renderControlsSection,
  selectedControls,
  soaToCsv,
  soaToMarkdown,
  utcDay,
  type ApplicabilityInput,
  type BundleControl,
  type CheckedApplicability,
  type ControlCoverageStatus,
} from '../compliance-model.ts';
import {
  checkVersion,
  humanOnlyFor,
  inTransaction,
  membershipOf,
  projectFor,
  type ServiceContext,
} from '../context.ts';
import type { Db } from '../db/index.ts';
import type {
  ApplicabilityInputJson,
  ApplicabilityProposalRow,
  ApplicabilityScope,
  ApplicabilityStaleChangeJson,
  ApplicabilityStatus,
  CatalogRevisionRow,
  CatalogRow,
  CatalogSubscriptionRow,
  ControlApplicabilityRow,
  Database,
  DeviationApprovalJson,
  DeviationState,
  ProjectRow,
  SpecRow,
  SubscriptionSelectionJson,
} from '../db/types.ts';
import { diffSpec } from '../diff.ts';
import { DomainError, validation } from '../errors.ts';
import type { StatementOfApplicability, SoaControl } from '../oscal/soa.ts';
import type { OscalParam } from '../oscal/types.ts';
import { renderParameterInsertions } from '../oscal/markdown.ts';
import { specKey } from '../model.ts';
import {
  assertCatalogPermission,
  latestApprovedCatalogNo,
  loadCatalogContent,
  loadCatalogRevision,
  type ControlView,
} from './catalogs.ts';
import { iso, parseInput } from './input.ts';
import { staleChangesOf, taskIdOf, taskKey } from './plans.ts';
import { loadContent, loadRevision } from './specs.ts';
import { exportSoaOscal } from './soa-oscal.ts';
import { isComplianceManager } from './workspace.ts';

/**
 * Compliance in projects (SPEC-2 REQ-2.3–2.6, 2.10–2.13, ADR-22, ADR-23,
 * docs/contracts/phase7.md): subscriptions pinned to approved catalog revisions,
 * applicability per subscribed control (scope, requirement mapping, deviations with approval
 * and the daily reminder/overdue job), mapping proposals, stale marking, coverage, the
 * statement of applicability and the `## Controls` section of context bundles. Writes are one
 * audit entry each (`<PROJECT>/SUB-<KEY>`, `<PROJECT>/<KEY>/<controlId>`).
 */

export type SubscriptionView = {
  /** `SUB-<catalogKey>` */
  key: string;
  project: string;
  catalog: string;
  catalogTitle: string;
  /** Pinned approved revision (AC-2.3.1). */
  revision: number;
  latestApproved: number | null;
  upgradeAvailable: boolean;
  selection: SubscriptionSelectionJson;
  /** Number of subscribed controls (selection, without withdrawn controls). */
  controlCount: number;
  createdAt: string;
  updatedAt: string;
  version: number;
};

export type DeviationApprovalView = {
  userId: string;
  label: string;
  roles: DeviationApprovalJson['roles'];
  at: string;
};

export type DeviationView = {
  owner: { userId: string; label: string };
  deadline: string;
  followUpTask: string | null;
  state: DeviationState;
  approvals: DeviationApprovalView[];
  approvedBy: string[];
  approvedAt: string | null;
  remindedAt: string | null;
};

export type ApplicabilityView = {
  project: string;
  catalog: string;
  control: string;
  status: ApplicabilityStatus;
  scope: ApplicabilityScope | null;
  requirements: string[];
  justification: string;
  decision: string | null;
  /** Present for deviations and closed former deviations. */
  deviation: DeviationView | null;
  stale: boolean;
  staleSince: string | null;
  staleChanges: ApplicabilityStaleChangeJson[];
  updatedBy: string;
  updatedAt: string;
  version: number;
};

export type ProjectControlSummary = {
  catalog: string;
  revision: number;
  id: string;
  label: string | null;
  title: string;
  groupId: string | null;
  /** False for a row whose control was removed by an upgrade (stale until confirmed). */
  inRevision: boolean;
  status: ControlCoverageStatus;
  stale: boolean;
  applicability: ApplicabilityView | null;
  /** Tasks linking a mapped requirement (or one of its criteria). */
  tasks: string[];
  openProposals: number;
};

export type ApplicabilityProposalView = {
  id: string;
  project: string;
  catalog: string;
  control: string;
  proposed: ApplicabilityInputJson;
  note: string;
  state: 'open' | 'accepted' | 'rejected';
  proposedBy: string;
  proposedByKind: 'human' | 'agent';
  proposedById: string | null;
  createdAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
  reason: string | null;
  version: number;
};

export type CoverageCountsView = Record<ControlCoverageStatus, number> & {
  total: number;
  stale: number;
  /** unmapped + mapped_uncovered + deviation_overdue + stale (each control once). */
  gaps: number;
};

export type ComplianceCoverageView = {
  project: string;
  summary: CoverageCountsView;
  catalogs: {
    catalog: string;
    title: string;
    revision: number;
    latestApproved: number | null;
    summary: CoverageCountsView;
    controls: ProjectControlSummary[];
  }[];
};

export type ProjectControlInfo = {
  key: string;
  subscribedRevision: number;
  subscribed: boolean;
  applicability: ApplicabilityView | null;
  status: ControlCoverageStatus;
  stale: boolean;
  tasks: string[];
  proposals: ApplicabilityProposalView[];
};

/** The SoA as data (REQ-2.5, REQ-2.17); `renderOscalComponentDefinition` accepts it as is. */
export type SoaExportControl = SoaControl & {
  label?: string;
  title: string;
  scope: ApplicabilityScope | null;
  requirements: string[];
  justification: string | null;
  decision: string | null;
  deviation:
    | (NonNullable<SoaControl['deviation']> & {
        ownerId: string;
        state: DeviationState;
        approvedBy: string[];
        approvedAt: string | null;
        followUpTask: string | null;
      })
    | null;
  coverage: ControlCoverageStatus;
  stale: boolean;
  tasks: string[];
};
export type SoaExport = StatementOfApplicability & {
  project: { key: string; name: string; description: string };
  summary: CoverageCountsView;
  catalogs: {
    key: string;
    title: string;
    revision: number;
    latestApproved: number | null;
    controls: SoaExportControl[];
  }[];
};

export type ControlFilter = z.input<typeof controlFilterSchema>;
export type MappingProposalInput = z.input<typeof mappingProposalInputSchema>;
export type SoaFormat = 'csv' | 'json' | 'markdown' | 'oscal';

type Trx = Transaction<Database>;
type Exec = Db | Trx;

const SYSTEM: SystemActor = { kind: 'system', displayName: 'system' };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const subscriptionKey = (catalogKey: string) => `SUB-${catalogKey}`;
export const subscriptionObjectId = (projectKey: string, catalogKey: string) =>
  `${projectKey}/${subscriptionKey(catalogKey)}`;
export const applicabilityObjectId = (projectKey: string, catalogKey: string, control: string) =>
  `${projectKey}/${catalogKey}/${control}`;

// ---------------------------------------------------------------------------------------------
// Loading

async function catalogInWorkspace(db: Exec, workspaceId: string, key: string): Promise<CatalogRow> {
  const row = await db
    .selectFrom('catalogs')
    .selectAll()
    .where('workspace_id', '=', workspaceId)
    .where('key', '=', key)
    .executeTakeFirst();
  if (!row) {
    throw new DomainError('NOT_FOUND', `Catalog ${key} not found`, {
      hint: 'List the catalogs of the workspace (GET /api/v1/catalogs) for valid keys.',
    });
  }
  return row;
}

async function revisionById(db: Exec, id: string): Promise<CatalogRevisionRow> {
  return db
    .selectFrom('catalog_revisions')
    .selectAll()
    .where('id', '=', id)
    .executeTakeFirstOrThrow();
}

type Subscription = {
  sub: CatalogSubscriptionRow;
  catalog: CatalogRow;
  revision: CatalogRevisionRow;
};

async function findSubscription(
  db: Exec,
  project: ProjectRow,
  catalog: CatalogRow,
  lock = false,
): Promise<CatalogSubscriptionRow | undefined> {
  return db
    .selectFrom('catalog_subscriptions')
    .selectAll()
    .where('project_id', '=', project.id)
    .where('catalog_id', '=', catalog.id)
    .$if(lock, (q) => q.forUpdate())
    .executeTakeFirst();
}

async function subscriptionFor(
  db: Exec,
  project: ProjectRow,
  catalogKey: string,
  lock = false,
): Promise<Subscription> {
  const catalog = await catalogInWorkspace(db, project.workspace_id, catalogKey);
  const sub = await findSubscription(db, project, catalog, lock);
  if (!sub) {
    throw new DomainError(
      'NOT_FOUND',
      `Project ${project.key} is not subscribed to catalog ${catalogKey}`,
      {
        hint: 'Subscribe the project to the catalog first (POST /api/v1/projects/{key}/subscriptions).',
      },
    );
  }
  return { sub, catalog, revision: await revisionById(db, sub.revision_id) };
}

/** All subscriptions of a project, ordered by catalog key. */
async function subscriptionsOf(db: Exec, project: ProjectRow): Promise<Subscription[]> {
  const rows = await db
    .selectFrom('catalog_subscriptions as s')
    .innerJoin('catalogs as c', 'c.id', 's.catalog_id')
    .selectAll('s')
    .where('s.project_id', '=', project.id)
    .orderBy('c.key')
    .execute();
  const out: Subscription[] = [];
  for (const sub of rows) {
    const catalog = await db
      .selectFrom('catalogs')
      .selectAll()
      .where('id', '=', sub.catalog_id)
      .executeTakeFirstOrThrow();
    out.push({ sub, catalog, revision: await revisionById(db, sub.revision_id) });
  }
  return out;
}

/**
 * Structure of a revision without texts (statement and guidance empty): enough for selection,
 * document order, labels and titles without loading large catalogs in full.
 */
async function loadSkeleton(db: Exec, revisionId: string): Promise<CatalogContent> {
  const [groups, controls] = await Promise.all([
    db
      .selectFrom('catalog_groups')
      .select(['group_id', 'parent_id', 'class', 'title', 'position'])
      .where('revision_id', '=', revisionId)
      .execute(),
    db
      .selectFrom('catalog_controls')
      .select([
        'control_id',
        'group_id',
        'parent_control_id',
        'label',
        'title',
        'withdrawn',
        'alt_id',
        'position',
      ])
      .where('revision_id', '=', revisionId)
      .execute(),
  ]);
  return {
    metadata: {},
    oscalExtra: null,
    groups: groups.map((g) => ({
      id: g.group_id,
      parentId: g.parent_id,
      class: g.class,
      title: g.title,
      order: g.position,
      extra: null,
    })),
    controls: controls.map((x) => ({
      id: x.control_id,
      groupId: x.group_id,
      parentControlId: x.parent_control_id,
      label: x.label,
      class: null,
      title: x.title,
      statement: '',
      guidance: '',
      props: [],
      links: [],
      withdrawn: x.withdrawn,
      altId: x.alt_id,
      order: x.position,
      extra: null,
    })),
  };
}

async function activeRows(
  db: Exec,
  project: ProjectRow,
  catalogId?: string,
): Promise<ControlApplicabilityRow[]> {
  return db
    .selectFrom('control_applicability')
    .selectAll()
    .where('project_id', '=', project.id)
    .where('archived_at', 'is', null)
    .$if(catalogId !== undefined, (q) => q.where('catalog_id', '=', catalogId!))
    .execute();
}

async function activeRow(
  db: Exec,
  project: ProjectRow,
  catalogId: string,
  controlId: string,
  lock = false,
): Promise<ControlApplicabilityRow | undefined> {
  return db
    .selectFrom('control_applicability')
    .selectAll()
    .where('project_id', '=', project.id)
    .where('catalog_id', '=', catalogId)
    .where('control_id', '=', controlId)
    .where('archived_at', 'is', null)
    .$if(lock, (q) => q.forUpdate())
    .executeTakeFirst();
}

async function userLabels(db: Exec, ids: (string | null)[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter((i): i is string => i !== null))];
  if (!unique.length) return new Map();
  const rows = await db
    .selectFrom('users')
    .select(['id', 'display_name'])
    .where('id', 'in', unique)
    .execute();
  return new Map(rows.map((r) => [r.id, r.display_name]));
}

function toApplicabilityView(
  row: ControlApplicabilityRow,
  projectKey: string,
  catalogKey: string,
  labels: Map<string, string>,
): ApplicabilityView {
  const deviation: DeviationView | null =
    row.deviation_state !== null && row.deviation_owner !== null && row.deviation_deadline !== null
      ? {
          owner: {
            userId: row.deviation_owner,
            label: labels.get(row.deviation_owner) ?? 'unknown',
          },
          deadline: row.deviation_deadline,
          followUpTask: row.follow_up_task,
          state: row.deviation_state,
          approvals: row.deviation_approvals.map((a) => ({
            userId: a.userId,
            label: a.label,
            roles: a.roles,
            at: a.at,
          })),
          approvedBy: row.approved_by,
          approvedAt: iso(row.approved_at),
          remindedAt: iso(row.reminded_at),
        }
      : null;
  return {
    project: projectKey,
    catalog: catalogKey,
    control: row.control_id,
    status: row.status,
    scope: row.scope,
    requirements: row.requirements,
    justification: row.justification,
    decision: row.decision,
    deviation,
    stale: row.stale,
    staleSince: iso(row.stale_since),
    staleChanges: row.stale_changes,
    updatedBy: row.updated_by_label,
    updatedAt: row.updated_at.toISOString(),
    version: row.version,
  };
}

async function applicabilityView(
  db: Exec,
  row: ControlApplicabilityRow,
  projectKey: string,
  catalogKey: string,
): Promise<ApplicabilityView> {
  return toApplicabilityView(
    row,
    projectKey,
    catalogKey,
    await userLabels(db, [row.deviation_owner]),
  );
}

type TaskLink = { key: string; status: string; evidence: number };

/** Tasks of the project with their links (coverage of mapped requirements). */
async function projectTasks(db: Exec, project: ProjectRow) {
  const rows = await db
    .selectFrom('tasks as t')
    .select([
      't.number',
      't.status',
      't.requirements',
      't.criteria',
      sql<number>`(select count(*)::int from task_evidence e where e.task_id = t.id)`.as(
        'evidence',
      ),
    ])
    .where('t.project_id', '=', project.id)
    .orderBy('t.number')
    .execute();
  return (requirements: string[]): TaskLink[] => {
    if (!requirements.length) return [];
    const prefixes = requirements.map((r) => `AC-${r.slice(4)}.`);
    return rows
      .filter(
        (t) =>
          t.requirements.some((r) => requirements.includes(r)) ||
          t.criteria.some((c) => prefixes.some((p) => c.startsWith(p))),
      )
      .map((t) => ({ key: taskKey(t.number), status: t.status, evidence: t.evidence }));
  };
}

async function openProposalCounts(db: Exec, project: ProjectRow): Promise<Map<string, number>> {
  const rows = await db
    .selectFrom('applicability_proposals')
    .select(['catalog_id', 'control_id', (eb) => eb.fn.countAll<string>().as('n')])
    .where('project_id', '=', project.id)
    .where('state', '=', 'open')
    .groupBy(['catalog_id', 'control_id'])
    .execute();
  return new Map(rows.map((r) => [`${r.catalog_id}/${r.control_id}`, Number(r.n)]));
}

type CatalogControls = {
  subscription: Subscription;
  latestApproved: number | null;
  controls: ProjectControlSummary[];
};

/**
 * Subscribed controls of each subscription (document order) with applicability, coverage and
 * open proposals; rows of controls removed by an upgrade follow at the end (`inRevision`
 * false).
 */
async function loadProjectControls(
  db: Exec,
  project: ProjectRow,
  catalogKey?: string,
): Promise<CatalogControls[]> {
  const subs = (await subscriptionsOf(db, project)).filter(
    (s) => catalogKey === undefined || s.catalog.key === catalogKey,
  );
  if (catalogKey !== undefined && subs.length === 0) {
    await subscriptionFor(db, project, catalogKey);
  }
  if (!subs.length) return [];
  const [rows, linking, proposals] = await Promise.all([
    activeRows(db, project),
    projectTasks(db, project),
    openProposalCounts(db, project),
  ]);
  const labels = await userLabels(
    db,
    rows.map((r) => r.deviation_owner),
  );
  const out: CatalogControls[] = [];
  for (const s of subs) {
    const skeleton = await loadSkeleton(db, s.revision.id);
    const selected = selectedControls(skeleton, s.sub.selection);
    const byControl = new Map(
      rows.filter((r) => r.catalog_id === s.catalog.id).map((r) => [r.control_id, r]),
    );
    const summarize = (
      id: string,
      x: Pick<CatalogControl, 'label' | 'title' | 'groupId'> | null,
      row: ControlApplicabilityRow | undefined,
    ): ProjectControlSummary => {
      const tasks =
        row && row.status !== 'not_applicable' ? linking(row.requirements) : ([] as TaskLink[]);
      const status = coverageStatusOf(
        row
          ? {
              status: row.status,
              scope: row.scope,
              requirements: row.requirements,
              deviationState: row.deviation_state,
            }
          : null,
        tasks,
      );
      return {
        catalog: s.catalog.key,
        revision: s.revision.number,
        id,
        label: x?.label ?? null,
        title: x?.title ?? '',
        groupId: x?.groupId ?? null,
        inRevision: x !== null,
        status,
        stale: row?.stale ?? false,
        applicability: row ? toApplicabilityView(row, project.key, s.catalog.key, labels) : null,
        tasks: tasks.map((t) => t.key),
        openProposals: proposals.get(`${s.catalog.id}/${id}`) ?? 0,
      };
    };
    const controls = selected.map((x) => summarize(x.id, x, byControl.get(x.id)));
    const selectedIds = new Set(selected.map((x) => x.id));
    const all = new Map(skeleton.controls.map((x) => [x.id, x]));
    for (const row of byControl.values()) {
      if (selectedIds.has(row.control_id)) continue;
      // Orphans: rows whose control was removed (or withdrawn) in the subscribed revision.
      const x = all.get(row.control_id) ?? null;
      const before = row.stale_changes.find(
        (c) => c.kind === 'control' && c.control === row.control_id,
      );
      const title = x?.title ?? (before?.kind === 'control' ? (before.before?.title ?? '') : '');
      controls.push(summarize(row.control_id, x ?? { label: null, title, groupId: null }, row));
      controls[controls.length - 1]!.inRevision = false;
    }
    out.push({
      subscription: s,
      latestApproved: await latestApprovedCatalogNo(db, s.catalog.id),
      controls,
    });
  }
  return out;
}

function emptyCounts(): CoverageCountsView {
  return {
    total: 0,
    unmapped: 0,
    not_applicable: 0,
    project_wide: 0,
    mapped_uncovered: 0,
    covered: 0,
    done: 0,
    evidenced: 0,
    deviation: 0,
    deviation_overdue: 0,
    proposed_deviation: 0,
    stale: 0,
    gaps: 0,
  };
}

function countControls(controls: ProjectControlSummary[]): CoverageCountsView {
  const c = emptyCounts();
  for (const x of controls) {
    c.total++;
    c[x.status]++;
    if (x.stale) c.stale++;
    if (isGap(x.status, x.stale)) c.gaps++;
  }
  return c;
}

function addCounts(a: CoverageCountsView, b: CoverageCountsView): CoverageCountsView {
  const out = { ...a };
  for (const k of Object.keys(b) as (keyof CoverageCountsView)[]) out[k] += b[k];
  return out;
}

// ---------------------------------------------------------------------------------------------
// Permissions

/** Subscriptions and applicability writes: maintainer+ humans (agents propose instead). */
async function manageProject(ctx: ServiceContext, projectKey: string): Promise<ProjectRow> {
  return projectFor(ctx, projectKey, 'compliance.manage');
}

const lockProject = (trx: Trx, project: ProjectRow) =>
  trx.selectFrom('projects').select('id').where('id', '=', project.id).forUpdate().execute();

// ---------------------------------------------------------------------------------------------
// Subscriptions (REQ-2.3)

async function subscriptionView(
  db: Exec,
  project: ProjectRow,
  s: Subscription,
): Promise<SubscriptionView> {
  const latest = await latestApprovedCatalogNo(db, s.catalog.id);
  const skeleton = await loadSkeleton(db, s.revision.id);
  return {
    key: subscriptionKey(s.catalog.key),
    project: project.key,
    catalog: s.catalog.key,
    catalogTitle: s.catalog.title,
    revision: s.revision.number,
    latestApproved: latest,
    upgradeAvailable: latest !== null && latest > s.revision.number,
    selection: s.sub.selection,
    controlCount: selectedControls(skeleton, s.sub.selection).length,
    createdAt: s.sub.created_at.toISOString(),
    updatedAt: s.sub.updated_at.toISOString(),
    version: s.sub.version,
  };
}

const subSnapshot = (v: SubscriptionView) => {
  const { latestApproved: _l, upgradeAvailable: _u, ...rest } = v;
  return rest;
};

async function approvedRevision(
  db: Exec,
  catalog: CatalogRow,
  n: number,
): Promise<CatalogRevisionRow> {
  const rev = await loadCatalogRevision(db, catalog, n);
  if (rev.status !== 'approved') {
    const latest = await latestApprovedCatalogNo(db, catalog.id);
    throw new DomainError(
      'VALIDATION_FAILED',
      `revision: ${catalog.key} revision ${n} is ${rev.status}; projects subscribe to approved revisions only.`,
      {
        hint:
          latest === null
            ? `${catalog.key} has no approved revision yet; a compliance manager approves one first.`
            : `Use the approved revision ${latest}.`,
        details: { issues: [{ path: 'revision', message: `revision ${n} is ${rev.status}` }] },
      },
    );
  }
  return rev;
}

export async function listSubscriptions(
  ctx: ServiceContext,
  projectKey: string,
): Promise<SubscriptionView[]> {
  const project = await projectFor(ctx, projectKey, 'project.read');
  const subs = await subscriptionsOf(ctx.db, project);
  const out: SubscriptionView[] = [];
  for (const s of subs) out.push(await subscriptionView(ctx.db, project, s));
  return out;
}

export async function getSubscription(
  ctx: ServiceContext,
  projectKey: string,
  catalogKey: string,
): Promise<SubscriptionView> {
  const project = await projectFor(ctx, projectKey, 'project.read');
  return subscriptionView(ctx.db, project, await subscriptionFor(ctx.db, project, catalogKey));
}

/** Subscribes the project to an approved catalog revision (maintainer+, one per catalog). */
export async function subscribe(
  ctx: ServiceContext,
  projectKey: string,
  input: z.input<typeof subscribeSchema>,
): Promise<SubscriptionView> {
  const data = parseInput(subscribeSchema, input);
  return inTransaction(ctx.db, async (trx) => {
    const tctx = { ...ctx, db: trx };
    const project = await manageProject(tctx, projectKey);
    await lockProject(trx, project);
    const catalog = await catalogInWorkspace(trx, project.workspace_id, data.catalog);
    await assertCatalogPermission(tctx, 'catalog.read', catalog);
    if (await findSubscription(trx, project, catalog)) {
      throw new DomainError(
        'CONFLICT',
        `Project ${project.key} is already subscribed to ${catalog.key}.`,
        {
          hint: 'Change the selection (PATCH) or upgrade the subscription instead.',
          details: { subscription: subscriptionKey(catalog.key) },
        },
      );
    }
    const rev = await approvedRevision(trx, catalog, data.revision);
    const selection: SubscriptionSelectionJson = data.selection ?? { all: true };
    assertSelectionKnown(await loadSkeleton(trx, rev.id), selection);
    const sub = await trx
      .insertInto('catalog_subscriptions')
      .values({
        project_id: project.id,
        catalog_id: catalog.id,
        revision_id: rev.id,
        selection: JSON.stringify(selection),
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    const view = await subscriptionView(trx, project, { sub, catalog, revision: rev });
    await appendAudit(trx, ctx.actor, {
      projectId: project.id,
      action: 'subscription.created',
      objectType: 'subscription',
      objectId: subscriptionObjectId(project.key, catalog.key),
      after: subSnapshot(view),
      requestId: ctx.requestId,
    });
    return view;
  });
}

/** Archives active rows of controls that are no longer subscribed; returns their IDs. */
async function archiveRows(
  trx: Trx,
  project: ProjectRow,
  catalogId: string,
  keep: Set<string> | null,
): Promise<string[]> {
  const rows = await activeRows(trx, project, catalogId);
  const gone = rows.filter((r) => keep === null || !keep.has(r.control_id));
  if (!gone.length) return [];
  await trx
    .updateTable('control_applicability')
    .set({ archived_at: new Date() })
    .where(
      'id',
      'in',
      gone.map((r) => r.id),
    )
    .execute();
  return gone.map((r) => r.control_id).sort();
}

/** Changes the selection; rows of deselected controls are archived (kept for the audit). */
export async function updateSubscription(
  ctx: ServiceContext,
  projectKey: string,
  catalogKey: string,
  input: z.input<typeof updateSubscriptionSchema>,
  expectedVersion: number | undefined,
): Promise<SubscriptionView> {
  const data = parseInput(updateSubscriptionSchema, input);
  return inTransaction(ctx.db, async (trx) => {
    const project = await manageProject({ ...ctx, db: trx }, projectKey);
    const s = await subscriptionFor(trx, project, catalogKey, true);
    checkVersion(s.sub.version, expectedVersion, subscriptionKey(catalogKey));
    const skeleton = await loadSkeleton(trx, s.revision.id);
    assertSelectionKnown(skeleton, data.selection);
    const before = await subscriptionView(trx, project, s);
    const keep = new Set(selectedControls(skeleton, data.selection).map((x) => x.id));
    const archived = await archiveRows(trx, project, s.catalog.id, keep);
    const sub = await trx
      .updateTable('catalog_subscriptions')
      .set({
        selection: JSON.stringify(data.selection),
        version: s.sub.version + 1,
        updated_at: new Date(),
      })
      .where('id', '=', s.sub.id)
      .returningAll()
      .executeTakeFirstOrThrow();
    const view = await subscriptionView(trx, project, { ...s, sub });
    await appendAudit(trx, ctx.actor, {
      projectId: project.id,
      action: 'subscription.updated',
      objectType: 'subscription',
      objectId: subscriptionObjectId(project.key, catalogKey),
      before: subSnapshot(before),
      after: { ...subSnapshot(view), archivedControls: archived },
      requestId: ctx.requestId,
    });
    return view;
  });
}

/**
 * Moves the subscription to a newer approved revision (REQ-2.6): in one transaction, rows of
 * changed or removed controls become stale with the control diff, renamed controls (matched
 * by alt-identifier) move to the new ID and become stale; new controls appear unmapped.
 */
export async function upgradeSubscription(
  ctx: ServiceContext,
  projectKey: string,
  catalogKey: string,
  input: z.input<typeof upgradeSubscriptionSchema>,
  expectedVersion: number | undefined,
): Promise<SubscriptionView> {
  const data = parseInput(upgradeSubscriptionSchema, input);
  return inTransaction(ctx.db, async (trx) => {
    const project = await manageProject({ ...ctx, db: trx }, projectKey);
    const s = await subscriptionFor(trx, project, catalogKey, true);
    checkVersion(s.sub.version, expectedVersion, subscriptionKey(catalogKey));
    if (data.revision <= s.revision.number) {
      throw new DomainError(
        'VALIDATION_FAILED',
        `revision: the subscription is on revision ${s.revision.number}; upgrade to a newer one.`,
        {
          hint: 'Upgrades only move forward to a newer approved revision.',
          details: { issues: [{ path: 'revision', message: 'must be newer' }] },
        },
      );
    }
    const target = await approvedRevision(trx, s.catalog, data.revision);
    const before = await subscriptionView(trx, project, s);
    const diff = diffCatalogContent(
      await loadCatalogContent(trx, s.revision),
      await loadCatalogContent(trx, target),
    );
    const rows = new Map(
      (await activeRows(trx, project, s.catalog.id)).map((r) => [r.control_id, r]),
    );
    const now = new Date();
    const marked: { control: string; change: string; previousId: string | null }[] = [];
    for (const d of diff.controls) {
      if (d.change === 'added') continue;
      const fromId = d.change === 'renamed' ? d.previousId! : d.id;
      const row = rows.get(fromId);
      if (!row) continue;
      const change: ApplicabilityStaleChangeJson = {
        kind: 'control',
        control: d.change === 'removed' ? fromId : d.id,
        change: d.change,
        previousId: d.change === 'renamed' ? fromId : null,
        fromRevision: s.revision.number,
        toRevision: target.number,
        before: d.before,
        after: d.after,
      };
      const moveTo = d.change === 'renamed' && !rows.has(d.id) ? d.id : null;
      await trx
        .updateTable('control_applicability')
        .set({
          ...(moveTo !== null && { control_id: moveTo }),
          stale: true,
          stale_since: row.stale_since ?? now,
          stale_changes: JSON.stringify([...row.stale_changes, change]),
          version: row.version + 1,
          updated_at: now,
        })
        .where('id', '=', row.id)
        .execute();
      marked.push({
        control: moveTo ?? row.control_id,
        change: d.change,
        previousId: change.previousId,
      });
    }
    const sub = await trx
      .updateTable('catalog_subscriptions')
      .set({ revision_id: target.id, version: s.sub.version + 1, updated_at: now })
      .where('id', '=', s.sub.id)
      .returningAll()
      .executeTakeFirstOrThrow();
    const view = await subscriptionView(trx, project, { ...s, sub, revision: target });
    await appendAudit(trx, ctx.actor, {
      projectId: project.id,
      action: 'subscription.upgraded',
      objectType: 'subscription',
      objectId: subscriptionObjectId(project.key, catalogKey),
      before: subSnapshot(before),
      after: { ...subSnapshot(view), diffSummary: diff.summary, staleMarked: marked },
      requestId: ctx.requestId,
    });
    return view;
  });
}

/**
 * Removes the subscription. Applicability rows stay archived for the audit and the SoA
 * history; open proposals for the catalog are rejected.
 */
export async function unsubscribe(
  ctx: ServiceContext,
  projectKey: string,
  catalogKey: string,
  expectedVersion: number | undefined,
): Promise<void> {
  await inTransaction(ctx.db, async (trx) => {
    const project = await manageProject({ ...ctx, db: trx }, projectKey);
    const s = await subscriptionFor(trx, project, catalogKey, true);
    checkVersion(s.sub.version, expectedVersion, subscriptionKey(catalogKey));
    const before = await subscriptionView(trx, project, s);
    const archived = await archiveRows(trx, project, s.catalog.id, null);
    const rejected = await trx
      .updateTable('applicability_proposals')
      .set({
        state: 'rejected',
        decided_at: new Date(),
        decided_by_label: ctx.actor.displayName,
        reason: 'The subscription was removed.',
        version: sql<number>`version + 1`,
      })
      .where('project_id', '=', project.id)
      .where('catalog_id', '=', s.catalog.id)
      .where('state', '=', 'open')
      .returning('id')
      .execute();
    await trx.deleteFrom('catalog_subscriptions').where('id', '=', s.sub.id).execute();
    await appendAudit(trx, ctx.actor, {
      projectId: project.id,
      action: 'subscription.removed',
      objectType: 'subscription',
      objectId: subscriptionObjectId(project.key, catalogKey),
      before: subSnapshot(before),
      after: {
        archivedControls: archived,
        rejectedProposals: rejected.map((r) => r.id),
      },
      requestId: ctx.requestId,
    });
  });
}

// ---------------------------------------------------------------------------------------------
// Controls, applicability (REQ-2.4, REQ-2.12, REQ-2.13)

export async function listControls(
  ctx: ServiceContext,
  projectKey: string,
  filter: ControlFilter = {},
): Promise<ProjectControlSummary[]> {
  const f = parseInput(controlFilterSchema, filter);
  const project = await projectFor(ctx, projectKey, 'project.read');
  const all = (await loadProjectControls(ctx.db, project, f.catalog)).flatMap((c) => c.controls);
  return all.filter(
    (x) =>
      (f.status === undefined || f.status.includes(x.status)) &&
      (f.stale === undefined || x.stale === f.stale) &&
      (f.scope === undefined || x.applicability?.scope === f.scope) &&
      (f.requirement === undefined ||
        (x.applicability?.requirements.includes(f.requirement) ?? false)),
  );
}

/** One subscribed control of the project (for getControl with project and MCP). */
export async function projectControlInfo(
  db: Exec,
  project: ProjectRow,
  catalogKey: string,
  controlId: string,
): Promise<{ info: ProjectControlInfo; selected: boolean; revision: CatalogRevisionRow }> {
  const [c] = await loadProjectControls(db, project, catalogKey);
  const s = c!.subscription;
  const x = c!.controls.find((k) => k.id === controlId);
  const proposals = await db
    .selectFrom('applicability_proposals')
    .selectAll()
    .where('project_id', '=', project.id)
    .where('catalog_id', '=', s.catalog.id)
    .where('control_id', '=', controlId)
    .where('state', '=', 'open')
    .orderBy('created_at')
    .execute();
  return {
    selected: x?.inRevision ?? false,
    revision: s.revision,
    info: {
      key: project.key,
      subscribedRevision: s.revision.number,
      subscribed: x?.inRevision ?? false,
      applicability: x?.applicability ?? null,
      status: x?.status ?? 'unmapped',
      stale: x?.stale ?? false,
      tasks: x?.tasks ?? [],
      proposals: proposals.map((p) => toProposalView(p, project.key, catalogKey)),
    },
  };
}

/**
 * `getControl` with a project (contract phase 7): subscribed controls are readable with the
 * project scope alone; the default revision is the subscribed one. Other revisions or
 * controls outside the selection need catalog read access.
 */
export async function getProjectControl(
  ctx: ServiceContext,
  projectKey: string,
  catalogKey: string,
  controlId: string,
  revision: number | 'latest' | 'approved' | undefined,
  read: (rev: number | 'latest' | 'approved') => Promise<ControlView>,
): Promise<ControlView> {
  const project = await projectFor(ctx, projectKey, 'project.read');
  const {
    info,
    selected,
    revision: subscribed,
  } = await projectControlInfo(ctx.db, project, catalogKey, controlId);
  const own = revision === undefined || revision === subscribed.number;
  if (!own || !selected) {
    const catalog = await catalogInWorkspace(ctx.db, project.workspace_id, catalogKey);
    await assertCatalogPermission(ctx, 'catalog.read', catalog);
  }
  const view = await read(own ? subscribed.number : revision!);
  return { ...view, project: info };
}

type References = {
  requirements: Set<string>;
};

/** Requirement keys of the approved revisions of the project's specs. */
async function approvedRequirementKeys(db: Exec, project: ProjectRow): Promise<References> {
  const rows = await db
    .selectFrom('requirements as q')
    .innerJoin('spec_revisions as r', 'r.id', 'q.revision_id')
    .innerJoin('specs as s', 's.id', 'r.spec_id')
    .select(['s.number as spec', 'q.number as req'])
    .where('s.project_id', '=', project.id)
    .where('r.status', '=', 'approved')
    .execute();
  return { requirements: new Set(rows.map((r) => `REQ-${r.spec}.${r.req}`)) };
}

/** Checks the links of an applicability decision against the project. */
async function checkReferences(
  db: Exec,
  project: ProjectRow,
  a: CheckedApplicability,
): Promise<void> {
  const issues: { path: string; message: string }[] = [];
  if (a.requirements.length) {
    const known = (await approvedRequirementKeys(db, project)).requirements;
    a.requirements.forEach((r, i) => {
      if (!known.has(r)) {
        issues.push({
          path: `requirements.${i}`,
          message: `${r} is not in an approved spec revision of ${project.key}`,
        });
      }
    });
  }
  if (a.decision !== null) {
    const n = Number(a.decision.slice(4));
    const d = await db
      .selectFrom('decisions')
      .select('id')
      .where('project_id', '=', project.id)
      .where('number', '=', n)
      .executeTakeFirst();
    if (!d) issues.push({ path: 'decision', message: `${a.decision} not found in ${project.key}` });
  }
  if (a.deviation) {
    const owner = UUID.test(a.deviation.owner)
      ? await db
          .selectFrom('project_members')
          .select('user_id')
          .where('project_id', '=', project.id)
          .where('user_id', '=', a.deviation.owner)
          .executeTakeFirst()
      : undefined;
    if (!owner) {
      issues.push({
        path: 'deviation.owner',
        message: `must be a human member of ${project.key}`,
      });
    }
    if (a.deviation.followUpTask !== null) {
      try {
        await taskIdOf(db, project, a.deviation.followUpTask);
      } catch {
        issues.push({
          path: 'deviation.followUpTask',
          message: `${a.deviation.followUpTask} not found in ${project.key}`,
        });
      }
    }
  }
  if (issues.length) {
    throw new DomainError('VALIDATION_FAILED', `${issues[0]!.path}: ${issues[0]!.message}`, {
      hint: 'Link requirements of approved spec revisions, decisions and tasks of this project; the owner must be a project member.',
      details: { issues },
    });
  }
}

/** The subscribed control or NOT_FOUND (controls outside the selection count as unknown). */
async function subscribedControl(
  db: Exec,
  project: ProjectRow,
  catalogKey: string,
  controlId: string,
  lock = false,
): Promise<Subscription & { control: CatalogControl }> {
  const s = await subscriptionFor(db, project, catalogKey, lock);
  const skeleton = await loadSkeleton(db, s.revision.id);
  const control = selectedControls(skeleton, s.sub.selection).find((x) => x.id === controlId);
  if (!control) {
    throw new DomainError(
      'NOT_FOUND',
      `Control ${controlId} is not subscribed in ${project.key} (${catalogKey} revision ${s.revision.number})`,
      {
        hint: 'List the subscribed controls (GET /api/v1/projects/{key}/controls); IDs are case-sensitive.',
      },
    );
  }
  return { ...s, control };
}

const sameDeviation = (row: ControlApplicabilityRow, a: CheckedApplicability) =>
  row.status === 'deviation' &&
  a.deviation !== null &&
  row.deviation_owner === a.deviation.owner &&
  row.deviation_deadline === a.deviation.deadline &&
  row.justification === a.justification;

/** Column values for an applicability decision on top of the current row (if any). */
function applicabilityColumns(
  row: ControlApplicabilityRow | undefined,
  a: CheckedApplicability,
  actor: Actor,
  now: Date,
) {
  const base = {
    status: a.status,
    scope: a.scope,
    requirements: a.requirements,
    justification: a.justification,
    decision: a.decision,
    stale: false,
    stale_since: null,
    stale_changes: JSON.stringify([]),
    updated_by_label: actor.displayName,
    updated_at: now,
  };
  if (a.deviation) {
    // A changed deviation (owner, deadline, justification) needs a new approval (ADR-23).
    const keep = row !== undefined && sameDeviation(row, a);
    return {
      ...base,
      deviation_owner: a.deviation.owner,
      deviation_deadline: a.deviation.deadline,
      follow_up_task: a.deviation.followUpTask,
      deviation_state: keep ? row.deviation_state : ('proposed' as const),
      deviation_approvals: keep ? JSON.stringify(row.deviation_approvals) : JSON.stringify([]),
      approved_by: keep ? row.approved_by : [],
      approved_at: keep ? row.approved_at : null,
      reminded_at: keep ? row.reminded_at : null,
    };
  }
  // Leaving `deviation` closes it; the former deviation fields stay as history.
  const wasDeviation = row?.status === 'deviation';
  return {
    ...base,
    deviation_state: wasDeviation || row?.deviation_state === 'closed' ? ('closed' as const) : null,
  };
}

/** Applies a checked decision as one write (shared by setApplicability and proposals). */
async function writeApplicability(
  trx: Trx,
  ctx: ServiceContext,
  project: ProjectRow,
  catalog: CatalogRow,
  controlId: string,
  a: CheckedApplicability,
  row: ControlApplicabilityRow | undefined,
): Promise<{ row: ControlApplicabilityRow; before: ApplicabilityView | null }> {
  const now = new Date();
  const cols = applicabilityColumns(row, a, ctx.actor, now);
  const before = row ? await applicabilityView(trx, row, project.key, catalog.key) : null;
  const written = row
    ? await trx
        .updateTable('control_applicability')
        .set({ ...cols, version: row.version + 1 })
        .where('id', '=', row.id)
        .returningAll()
        .executeTakeFirstOrThrow()
    : await trx
        .insertInto('control_applicability')
        .values({
          ...cols,
          project_id: project.id,
          catalog_id: catalog.id,
          control_id: controlId,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
  return { row: written, before };
}

/**
 * Records the applicability decision of a subscribed control (maintainer+, humans; AC-2.4.1,
 * AC-2.13.1). An existing decision needs the expected version (If-Match). Setting a deviation
 * starts it as `proposed` until a human approves it; leaving `deviation` closes it. A new
 * decision clears the stale flag.
 */
export async function setApplicability(
  ctx: ServiceContext,
  projectKey: string,
  catalogKey: string,
  controlId: string,
  input: ApplicabilityInput,
  expectedVersion?: number,
  opts: { now?: Date } = {},
): Promise<ApplicabilityView> {
  const parsed = parseInput(applicabilityInputSchema, input);
  return inTransaction(ctx.db, async (trx) => {
    const project = await manageProject({ ...ctx, db: trx }, projectKey);
    const a = checkApplicability(parsed, utcDay(opts.now ?? new Date()));
    const s = await subscribedControl(trx, project, catalogKey, controlId);
    await checkReferences(trx, project, a);
    const row = await activeRow(trx, project, s.catalog.id, controlId, true);
    if (row)
      checkVersion(row.version, expectedVersion, `Applicability of ${catalogKey} ${controlId}`);
    const { row: written, before } = await writeApplicability(
      trx,
      ctx,
      project,
      s.catalog,
      controlId,
      a,
      row,
    );
    const view = await applicabilityView(trx, written, project.key, catalogKey);
    await appendAudit(trx, ctx.actor, {
      projectId: project.id,
      action:
        row?.status === 'deviation' && a.status !== 'deviation'
          ? 'deviation.closed'
          : 'applicability.set',
      objectType: 'applicability',
      objectId: applicabilityObjectId(project.key, catalogKey, controlId),
      before,
      after: { ...view, revision: s.revision.number },
      requestId: ctx.requestId,
    });
    return view;
  });
}

/**
 * Clears the stale flag after review (maintainer+). A row whose control was removed from the
 * subscribed revision is archived instead (the removal is confirmed).
 */
export async function confirmApplicability(
  ctx: ServiceContext,
  projectKey: string,
  catalogKey: string,
  controlId: string,
  expectedVersion: number | undefined,
): Promise<ApplicabilityView> {
  return inTransaction(ctx.db, async (trx) => {
    const project = await manageProject({ ...ctx, db: trx }, projectKey);
    const s = await subscriptionFor(trx, project, catalogKey);
    const row = await activeRow(trx, project, s.catalog.id, controlId, true);
    if (!row) {
      throw new DomainError(
        'NOT_FOUND',
        `No applicability decision for ${catalogKey} ${controlId} in ${project.key}`,
      );
    }
    checkVersion(row.version, expectedVersion, `Applicability of ${catalogKey} ${controlId}`);
    if (!row.stale) {
      throw new DomainError(
        'INVALID_TRANSITION',
        `The applicability of ${catalogKey} ${controlId} is not stale.`,
        { hint: 'Only stale decisions are confirmed; change the decision with PUT instead.' },
      );
    }
    const skeleton = await loadSkeleton(trx, s.revision.id);
    const inRevision = selectedControls(skeleton, s.sub.selection).some((x) => x.id === controlId);
    const before = await applicabilityView(trx, row, project.key, catalogKey);
    const now = new Date();
    const updated = await trx
      .updateTable('control_applicability')
      .set({
        stale: false,
        stale_since: null,
        stale_changes: JSON.stringify([]),
        version: row.version + 1,
        updated_by_label: ctx.actor.displayName,
        updated_at: now,
        ...(!inRevision && { archived_at: now }),
      })
      .where('id', '=', row.id)
      .returningAll()
      .executeTakeFirstOrThrow();
    const view = await applicabilityView(trx, updated, project.key, catalogKey);
    await appendAudit(trx, ctx.actor, {
      projectId: project.id,
      action: 'applicability.confirmed',
      objectType: 'applicability',
      objectId: applicabilityObjectId(project.key, catalogKey, controlId),
      before,
      after: { ...view, ...(!inRevision && { archived: true }) },
      requestId: ctx.requestId,
    });
    return view;
  });
}

// ---------------------------------------------------------------------------------------------
// Deviation approval (REQ-2.13, ADR-23)

export type DeviationApproverRole = DeviationApprovalJson['roles'][number];

async function approverRoles(
  db: Exec,
  human: HumanActor,
  project: ProjectRow,
  ownerId: string | null,
): Promise<DeviationApproverRole[]> {
  const m = await membershipOf(db, human, project.id);
  const roles: DeviationApproverRole[] = [];
  if (m.role === 'maintainer' || m.role === 'admin') roles.push('maintainer');
  if (await isComplianceManager(db, human.userId)) roles.push('compliance_manager');
  if (project.approval_mode === 'solo' && ownerId === human.userId) roles.push('owner');
  return roles;
}

/** Whether approver roles satisfy the project's `deviationApproval` setting (ADR-23). */
export function qualifiesForDeviationApproval(
  project: ProjectRow,
  roles: DeviationApproverRole[],
): boolean {
  if (roles.includes('owner')) return true;
  switch (project.deviation_approval) {
    case 'maintainer':
      return roles.includes('maintainer');
    case 'compliance_manager':
      return roles.includes('compliance_manager');
    case 'both':
      return roles.includes('maintainer') || roles.includes('compliance_manager');
  }
}

/** Whether a human may approve deviations in the project at all (chat decisions). */
export async function canApproveDeviations(
  db: Exec,
  human: HumanActor,
  project: ProjectRow,
): Promise<boolean> {
  return qualifiesForDeviationApproval(project, await approverRoles(db, human, project, null));
}

function approvalComplete(project: ProjectRow, approvals: DeviationApprovalJson[]): boolean {
  if (project.approval_mode === 'solo') return approvals.length > 0;
  if (project.deviation_approval !== 'both') return approvals.length > 0;
  return approvals.some((a) =>
    approvals.some(
      (b) =>
        a.userId !== b.userId &&
        a.roles.includes('maintainer') &&
        b.roles.includes('compliance_manager'),
    ),
  );
}

const approverHint: Record<ProjectRow['deviation_approval'], string> = {
  maintainer: 'Deviations in this project are approved by maintainers.',
  compliance_manager: 'Deviations in this project are approved by compliance managers.',
  both: 'Deviations in this project need a maintainer and a compliance manager (four eyes).',
};

/**
 * Approves a proposed deviation (humans only). Who approves follows the project setting
 * `deviationApproval`; `both` needs a maintainer and a compliance manager (two people). Solo
 * mode: one approval, the owner may approve their own deviation; team mode: the owner may not.
 */
export async function approveDeviation(
  ctx: ServiceContext,
  projectKey: string,
  catalogKey: string,
  controlId: string,
  expectedVersion: number | undefined,
): Promise<ApplicabilityView> {
  const actor = ctx.actor;
  if (actor.kind !== 'human') {
    throw await humanOnlyFor(
      ctx,
      projectKey,
      new DomainError('HUMAN_APPROVAL_REQUIRED', 'Approving a deviation requires a human.', {
        hint: 'Deviations are approved by humans. Propose the deviation (propose_mapping) and ask a maintainer or compliance manager to approve it.',
      }),
    );
  }
  return inTransaction(ctx.db, async (trx) => {
    const project = await projectFor({ ...ctx, db: trx }, projectKey, 'project.read');
    const s = await subscriptionFor(trx, project, catalogKey);
    const row = await activeRow(trx, project, s.catalog.id, controlId, true);
    const what = `The deviation of ${catalogKey} ${controlId}`;
    if (!row || row.status !== 'deviation') {
      throw new DomainError(
        'NOT_FOUND',
        `No deviation for ${catalogKey} ${controlId} in ${project.key}`,
      );
    }
    checkVersion(row.version, expectedVersion, what);
    if (row.deviation_state !== 'proposed') {
      throw new DomainError('INVALID_TRANSITION', `${what} is ${row.deviation_state}.`, {
        hint:
          row.deviation_state === 'overdue'
            ? 'Set a new deadline (PUT applicability); the changed deviation is approved again.'
            : 'It is already approved. Extending the deadline is a new decision that needs a new approval.',
      });
    }
    const roles = await approverRoles(trx, actor, project, row.deviation_owner);
    if (project.approval_mode !== 'solo' && row.deviation_owner === actor.userId) {
      throw new DomainError('FORBIDDEN', `The owner of a deviation may not approve it.`, {
        hint: `${approverHint[project.deviation_approval]} Ask another one; in solo mode the owner may approve.`,
      });
    }
    if (!qualifiesForDeviationApproval(project, roles)) {
      throw new DomainError('FORBIDDEN', `You may not approve deviations in ${project.key}.`, {
        hint: approverHint[project.deviation_approval],
      });
    }
    if (row.deviation_approvals.some((a) => a.userId === actor.userId)) {
      throw new DomainError(
        'CONFLICT',
        `${actor.displayName} has already approved ${what.toLowerCase()}.`,
        {
          hint: approverHint[project.deviation_approval],
        },
      );
    }
    const now = new Date();
    const approvals: DeviationApprovalJson[] = [
      ...row.deviation_approvals,
      {
        userId: actor.userId,
        label: actor.displayName,
        roles,
        at: now.toISOString(),
        ...(actor.onBehalf && { viaChat: actor.onBehalf }),
      },
    ];
    const complete = approvalComplete(project, approvals);
    const before = await applicabilityView(trx, row, project.key, catalogKey);
    const updated = await trx
      .updateTable('control_applicability')
      .set({
        deviation_approvals: JSON.stringify(approvals),
        approved_by: [...row.approved_by, actor.displayName],
        version: row.version + 1,
        updated_at: now,
        ...(complete && { deviation_state: 'approved' as const, approved_at: now }),
      })
      .where('id', '=', row.id)
      .returningAll()
      .executeTakeFirstOrThrow();
    const view = await applicabilityView(trx, updated, project.key, catalogKey);
    await appendAudit(trx, actor, {
      projectId: project.id,
      action: complete ? 'deviation.approved' : 'deviation.approval_added',
      objectType: 'applicability',
      objectId: applicabilityObjectId(project.key, catalogKey, controlId),
      before,
      after: { ...view, deviationApproval: project.deviation_approval, approverRoles: roles },
      requestId: ctx.requestId,
    });
    return view;
  });
}

/**
 * The daily deviation check (ADR-23), run by the server next to the outbox worker; an
 * advisory lock lets only one instance run. Overdue: the day after the deadline the state
 * becomes `overdue` (`compliance.deviation_overdue`). Reminder: once per deviation when
 * `deadline - deviationReminderDays` is reached (`compliance.deviation_due`). Both are audited
 * with the system actor. `now` is injected (tests, AC-2.13.2).
 */
export async function runDeviationCheck(
  db: Db,
  now: Date,
): Promise<{ reminded: number; overdue: number }> {
  const today = utcDay(now);
  return db.transaction().execute(async (trx) => {
    const lock = await sql<{
      ok: boolean;
    }>`select pg_try_advisory_xact_lock(7461004) as ok`.execute(trx);
    if (!lock.rows[0]?.ok) return { reminded: 0, overdue: 0 };
    const select = () =>
      trx
        .selectFrom('control_applicability as a')
        .innerJoin('projects as p', 'p.id', 'a.project_id')
        .innerJoin('catalogs as c', 'c.id', 'a.catalog_id')
        .selectAll('a')
        .select(['p.key as project_key', 'c.key as catalog_key'])
        .where('a.status', '=', 'deviation')
        .where('a.archived_at', 'is', null)
        .where('a.deviation_state', 'in', ['proposed', 'approved'])
        .orderBy('a.deviation_deadline')
        .orderBy('a.id')
        .forUpdate('a');
    const due = await select().where('a.deviation_deadline', '<', today).execute();
    for (const r of due) {
      const before = await applicabilityView(trx, r, r.project_key, r.catalog_key);
      const updated = await trx
        .updateTable('control_applicability')
        .set({ deviation_state: 'overdue', version: r.version + 1, updated_at: now })
        .where('id', '=', r.id)
        .returningAll()
        .executeTakeFirstOrThrow();
      await appendAudit(trx, SYSTEM, {
        projectId: r.project_id,
        action: 'deviation.overdue',
        objectType: 'applicability',
        objectId: applicabilityObjectId(r.project_key, r.catalog_key, r.control_id),
        before,
        after: {
          ...(await applicabilityView(trx, updated, r.project_key, r.catalog_key)),
          checkedOn: today,
        },
      });
    }
    const remind = await select()
      .where('a.reminded_at', 'is', null)
      .where('a.deviation_deadline', '>=', today)
      .where(sql<boolean>`a.deviation_deadline - p.deviation_reminder_days <= ${today}::date`)
      .execute();
    for (const r of remind) {
      const before = await applicabilityView(trx, r, r.project_key, r.catalog_key);
      const updated = await trx
        .updateTable('control_applicability')
        .set({ reminded_at: now, version: r.version + 1 })
        .where('id', '=', r.id)
        .returningAll()
        .executeTakeFirstOrThrow();
      await appendAudit(trx, SYSTEM, {
        projectId: r.project_id,
        action: 'deviation.reminded',
        objectType: 'applicability',
        objectId: applicabilityObjectId(r.project_key, r.catalog_key, r.control_id),
        before,
        after: {
          ...(await applicabilityView(trx, updated, r.project_key, r.catalog_key)),
          checkedOn: today,
        },
      });
    }
    return { reminded: remind.length, overdue: due.length };
  });
}

export type DeviationJob = { stop(): Promise<void> };

/**
 * Runs `runDeviationCheck` at start and then every `intervalMs` (default hourly); the check
 * itself is idempotent per day, so "daily" holds with any interval up to a day.
 */
export function startDeviationJob(
  db: Db,
  opts: {
    intervalMs?: number;
    log?: (level: 'info' | 'error', msg: string, extra?: Record<string, unknown>) => void;
  } = {},
): DeviationJob {
  let running: Promise<void> | null = null;
  let stopped = false;
  const tick = () => {
    if (running || stopped) return;
    running = runDeviationCheck(db, new Date())
      .then((r) => {
        if (r.reminded || r.overdue) opts.log?.('info', 'deviation check', r);
      })
      .catch((err: unknown) =>
        opts.log?.('error', 'deviation check failed', {
          error: err instanceof Error ? err.message : String(err),
        }),
      )
      .finally(() => {
        running = null;
      });
  };
  const timer = setInterval(tick, opts.intervalMs ?? 3_600_000);
  timer.unref();
  tick();
  return {
    async stop() {
      stopped = true;
      clearInterval(timer);
      await running;
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Mapping proposals (propose_mapping, REQ-2.16)

function toProposalView(
  p: ApplicabilityProposalRow,
  projectKey: string,
  catalogKey: string,
): ApplicabilityProposalView {
  return {
    id: p.id,
    project: projectKey,
    catalog: catalogKey,
    control: p.control_id,
    proposed: p.proposed,
    note: p.note,
    state: p.state,
    proposedBy: p.proposed_by_label,
    proposedByKind: p.proposed_by_kind,
    proposedById: p.proposed_by_user_id ?? p.proposed_by_agent_id,
    createdAt: p.created_at.toISOString(),
    decidedAt: iso(p.decided_at),
    decidedBy: p.decided_by_label,
    reason: p.reason,
    version: p.version,
  };
}

const storedInput = (a: CheckedApplicability): ApplicabilityInputJson => ({
  status: a.status,
  ...(a.scope !== null && { scope: a.scope }),
  ...(a.requirements.length > 0 && { requirements: a.requirements }),
  ...(a.justification !== '' && { justification: a.justification }),
  ...(a.decision !== null && { decision: a.decision }),
  ...(a.deviation && { deviation: a.deviation }),
});

/**
 * Proposes an applicability decision (contributor+ or `propose` agents). The proposal is
 * validated like a decision but changes nothing until a maintainer accepts it (AC-2.16.2).
 */
export async function proposeMapping(
  ctx: ServiceContext,
  projectKey: string,
  catalogKey: string,
  controlId: string,
  input: MappingProposalInput,
  opts: { now?: Date } = {},
): Promise<ApplicabilityProposalView> {
  const { note, ...rest } = parseInput(mappingProposalInputSchema, input);
  return inTransaction(ctx.db, async (trx) => {
    const project = await projectFor({ ...ctx, db: trx }, projectKey, 'compliance.propose');
    const a = checkApplicability(rest, utcDay(opts.now ?? new Date()));
    const s = await subscribedControl(trx, project, catalogKey, controlId);
    await checkReferences(trx, project, a);
    const actor = ctx.actor;
    const p = await trx
      .insertInto('applicability_proposals')
      .values({
        project_id: project.id,
        catalog_id: s.catalog.id,
        control_id: controlId,
        proposed: JSON.stringify(storedInput(a)),
        note: note ?? '',
        proposed_by_kind: actor.kind,
        proposed_by_user_id: actor.kind === 'human' ? actor.userId : null,
        proposed_by_agent_id: actor.kind === 'agent' ? actor.agentId : null,
        proposed_by_label: actor.displayName,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    const view = toProposalView(p, project.key, catalogKey);
    await appendAudit(trx, actor, {
      projectId: project.id,
      action: 'applicability.proposed',
      objectType: 'applicability',
      objectId: applicabilityObjectId(project.key, catalogKey, controlId),
      after: { ...view, revision: s.revision.number },
      requestId: ctx.requestId,
    });
    return view;
  });
}

export async function listMappingProposals(
  ctx: ServiceContext,
  projectKey: string,
  filter: {
    state?: 'open' | 'accepted' | 'rejected' | undefined;
    catalog?: string | undefined;
    control?: string | undefined;
  } = {},
): Promise<ApplicabilityProposalView[]> {
  const project = await projectFor(ctx, projectKey, 'project.read');
  const rows = await ctx.db
    .selectFrom('applicability_proposals as p')
    .innerJoin('catalogs as c', 'c.id', 'p.catalog_id')
    .selectAll('p')
    .select('c.key as catalog_key')
    .where('p.project_id', '=', project.id)
    .$if(filter.state !== undefined, (q) => q.where('p.state', '=', filter.state!))
    .$if(filter.catalog !== undefined, (q) => q.where('c.key', '=', filter.catalog!))
    .$if(filter.control !== undefined, (q) => q.where('p.control_id', '=', filter.control!))
    .orderBy('p.created_at')
    .orderBy('p.id')
    .execute();
  return rows.map((r) => toProposalView(r, project.key, r.catalog_key));
}

/** Marks the per-item audit entries of a bulk decision (REQ-2.18). */
export type ProposalBatchRef = { id: string; note?: string };

async function openProposal(
  trx: Trx,
  project: ProjectRow,
  id: string,
): Promise<ApplicabilityProposalRow & { catalog_key: string }> {
  const p = UUID.test(id)
    ? await trx
        .selectFrom('applicability_proposals as p')
        .innerJoin('catalogs as c', 'c.id', 'p.catalog_id')
        .selectAll('p')
        .select('c.key as catalog_key')
        .where('p.project_id', '=', project.id)
        .where('p.id', '=', id)
        .forUpdate('p')
        .executeTakeFirst()
    : undefined;
  if (!p) throw new DomainError('NOT_FOUND', `Mapping proposal ${id} not found`);
  if (p.state !== 'open') {
    throw new DomainError('INVALID_TRANSITION', `Mapping proposal ${id} is already ${p.state}.`);
  }
  return p;
}

/**
 * Accepts a proposal (maintainer+): applies it as one write on top of the current decision,
 * audited as `applicability.proposal_accepted` with the proposal.
 */
export async function acceptMappingProposal(
  ctx: ServiceContext,
  projectKey: string,
  id: string,
  opts: { now?: Date; batch?: ProposalBatchRef } = {},
): Promise<ApplicabilityView> {
  return inTransaction(ctx.db, async (trx) => {
    const project = await manageProject({ ...ctx, db: trx }, projectKey);
    const p = await openProposal(trx, project, id);
    const a = checkApplicability(
      parseInput(applicabilityInputSchema, p.proposed),
      utcDay(opts.now ?? new Date()),
    );
    const s = await subscribedControl(trx, project, p.catalog_key, p.control_id);
    await checkReferences(trx, project, a);
    const row = await activeRow(trx, project, s.catalog.id, p.control_id, true);
    const { row: written, before } = await writeApplicability(
      trx,
      ctx,
      project,
      s.catalog,
      p.control_id,
      a,
      row,
    );
    const now = new Date();
    const decided = await trx
      .updateTable('applicability_proposals')
      .set({
        state: 'accepted',
        decided_at: now,
        decided_by_label: ctx.actor.displayName,
        version: p.version + 1,
      })
      .where('id', '=', p.id)
      .returningAll()
      .executeTakeFirstOrThrow();
    const view = await applicabilityView(trx, written, project.key, p.catalog_key);
    await appendAudit(trx, ctx.actor, {
      projectId: project.id,
      action: 'applicability.proposal_accepted',
      objectType: 'applicability',
      objectId: applicabilityObjectId(project.key, p.catalog_key, p.control_id),
      before,
      after: {
        ...view,
        revision: s.revision.number,
        proposal: toProposalView(decided, project.key, p.catalog_key),
        ...(opts.batch && { batch: opts.batch }),
      },
      requestId: ctx.requestId,
    });
    return view;
  });
}

export async function rejectMappingProposal(
  ctx: ServiceContext,
  projectKey: string,
  id: string,
  input: z.input<typeof rejectProposalSchema>,
  opts: { batch?: ProposalBatchRef } = {},
): Promise<ApplicabilityProposalView> {
  const { reason } = parseInput(rejectProposalSchema, input);
  return inTransaction(ctx.db, async (trx) => {
    const project = await manageProject({ ...ctx, db: trx }, projectKey);
    const p = await openProposal(trx, project, id);
    const before = toProposalView(p, project.key, p.catalog_key);
    const decided = await trx
      .updateTable('applicability_proposals')
      .set({
        state: 'rejected',
        decided_at: new Date(),
        decided_by_label: ctx.actor.displayName,
        reason,
        version: p.version + 1,
      })
      .where('id', '=', p.id)
      .returningAll()
      .executeTakeFirstOrThrow();
    const view = toProposalView(decided, project.key, p.catalog_key);
    await appendAudit(trx, ctx.actor, {
      projectId: project.id,
      action: 'applicability.proposal_rejected',
      objectType: 'applicability',
      objectId: applicabilityObjectId(project.key, p.catalog_key, p.control_id),
      before,
      after: opts.batch ? { ...view, batch: opts.batch } : view,
      requestId: ctx.requestId,
    });
    return view;
  });
}

// ---------------------------------------------------------------------------------------------
// Staleness on spec approval (REQ-2.6, ADR-15)

/**
 * Called by `approveRevision` in the approval transaction: rows mapped to requirements that
 * changed or vanished between the previous and the new approved revision become stale. One
 * `applicability.marked_stale` entry per affected subscription.
 */
export async function markApplicabilityStaleOnApproval(
  trx: Trx,
  actor: Actor | SystemActor,
  requestId: string | undefined,
  project: ProjectRow,
  spec: SpecRow,
  previous: number | null,
  approved: number,
): Promise<void> {
  if (previous === null) return;
  const prefix = `REQ-${spec.number}.`;
  const rows = await trx
    .selectFrom('control_applicability as a')
    .innerJoin('catalogs as c', 'c.id', 'a.catalog_id')
    .selectAll('a')
    .select('c.key as catalog_key')
    .where('a.project_id', '=', project.id)
    .where('a.archived_at', 'is', null)
    .where(
      sql<boolean>`exists (select 1 from unnest(a.requirements) as l(k) where l.k like ${`${prefix}%`})`,
    )
    .orderBy('c.key')
    .orderBy('a.control_id')
    .forUpdate('a')
    .execute();
  if (!rows.length) return;
  const [prevContent, nextContent] = await Promise.all([
    loadRevision(trx, spec, previous).then((r) => loadContent(trx, r)),
    loadRevision(trx, spec, approved).then((r) => loadContent(trx, r)),
  ]);
  const diff = diffSpec(spec.number, prevContent, nextContent);
  const now = new Date();
  const byCatalog = new Map<
    string,
    { control: string; staleChanges: ApplicabilityStaleChangeJson[] }[]
  >();
  for (const row of rows) {
    const changes = staleChangesOf(
      diff,
      new Set(row.requirements.filter((k) => k.startsWith(prefix))),
    )
      .filter((c) => c.key.startsWith('REQ-'))
      .map((c): ApplicabilityStaleChangeJson => ({
        kind: 'requirement',
        requirement: c.key,
        change: c.change,
        fromRevision: previous,
        toRevision: approved,
        before: c.before,
        after: c.after,
      }));
    if (!changes.length) continue;
    await trx
      .updateTable('control_applicability')
      .set({
        stale: true,
        stale_since: row.stale_since ?? now,
        stale_changes: JSON.stringify([...row.stale_changes, ...changes]),
        version: row.version + 1,
        updated_at: now,
      })
      .where('id', '=', row.id)
      .execute();
    const list = byCatalog.get(row.catalog_key) ?? [];
    list.push({ control: row.control_id, staleChanges: changes });
    byCatalog.set(row.catalog_key, list);
  }
  for (const [catalogKey, controls] of byCatalog) {
    await appendAudit(trx, actor, {
      projectId: project.id,
      action: 'applicability.marked_stale',
      objectType: 'subscription',
      objectId: subscriptionObjectId(project.key, catalogKey),
      before: { controls: controls.map((c) => ({ control: c.control })) },
      after: {
        spec: specKey(spec.number),
        approvedRevision: approved,
        previousRevision: previous,
        controls,
      },
      requestId,
    });
  }
}

// ---------------------------------------------------------------------------------------------
// Coverage and statement of applicability (REQ-2.5, REQ-2.13, REQ-2.17)

export async function getComplianceCoverage(
  ctx: ServiceContext,
  projectKey: string,
  filter: { catalog?: string | undefined } = {},
): Promise<ComplianceCoverageView> {
  const project = await projectFor(ctx, projectKey, 'project.read');
  const loaded = await loadProjectControls(ctx.db, project, filter.catalog);
  let summary = emptyCounts();
  const catalogs = loaded.map((c) => {
    const s = countControls(c.controls);
    summary = addCounts(summary, s);
    return {
      catalog: c.subscription.catalog.key,
      title: c.subscription.catalog.title,
      revision: c.subscription.revision.number,
      latestApproved: c.latestApproved,
      summary: s,
      controls: c.controls,
    };
  });
  return { project: project.key, summary, catalogs };
}

/** The SoA as data; input of the CSV/JSON/Markdown exports and the OSCAL component definition. */
export async function getStatementOfApplicability(
  ctx: ServiceContext,
  projectKey: string,
  opts: { now?: Date } = {},
): Promise<SoaExport> {
  const project = await projectFor(ctx, projectKey, 'project.read');
  const loaded = await loadProjectControls(ctx.db, project);
  let summary = emptyCounts();
  const catalogs = loaded.map((c) => {
    summary = addCounts(summary, countControls(c.controls));
    return {
      key: c.subscription.catalog.key,
      title: c.subscription.catalog.title,
      revision: c.subscription.revision.number,
      latestApproved: c.latestApproved,
      controls: c.controls.map((x): SoaExportControl => {
        const a = x.applicability;
        const d = a?.deviation && a.status === 'deviation' ? a.deviation : null;
        return {
          id: x.id,
          ...(x.label !== null && { label: x.label }),
          title: x.title,
          status: a ? a.status : 'unmapped',
          scope: a?.scope ?? null,
          requirements: a?.requirements ?? [],
          justification: a && a.justification !== '' ? a.justification : null,
          decision: a?.decision ?? null,
          deviation: d
            ? {
                owner: d.owner.label,
                ownerId: d.owner.userId,
                deadline: d.deadline,
                state: d.state,
                approvedBy: d.approvedBy,
                approvedAt: d.approvedAt,
                followUpTask: d.followUpTask,
              }
            : null,
          coverage: x.status,
          stale: x.stale,
          tasks: x.tasks,
        };
      }),
    };
  });
  return {
    project: { key: project.key, name: project.name, description: project.description },
    generatedAt: (opts.now ?? new Date()).toISOString(),
    summary,
    catalogs,
  };
}

/** Statement of applicability as CSV, JSON, Markdown or OSCAL component definition. */
export async function exportStatementOfApplicability(
  ctx: ServiceContext,
  projectKey: string,
  format: SoaFormat,
  opts: { now?: Date } = {},
): Promise<string> {
  if (!['csv', 'json', 'markdown', 'oscal'].includes(format)) {
    throw validation(`Unknown format "${format}".`, {
      issues: [{ path: 'format', message: 'csv, json, markdown or oscal' }],
    });
  }
  if (format === 'oscal') {
    const soa = await getStatementOfApplicability(ctx, projectKey, opts);
    return (await exportSoaOscal(ctx, projectKey, { load: () => Promise.resolve(soa), ...opts }))
      .body;
  }
  const soa = await getStatementOfApplicability(ctx, projectKey, opts);
  switch (format) {
    case 'csv':
      return soaToCsv(soa);
    case 'markdown':
      return soaToMarkdown(soa);
    case 'json':
      return `${JSON.stringify(soa, null, 2)}\n`;
  }
}

// ---------------------------------------------------------------------------------------------
// Context bundle (REQ-2.10, REQ-2.12, ADR-22) and requirement trace (AC-2.4.2)

export type ControlTrace = {
  catalog: string;
  revision: number;
  id: string;
  label: string | null;
  title: string;
  status: ApplicabilityStatus;
  scope: ApplicabilityScope | null;
  deviationState: DeviationState | null;
  stale: boolean;
};

/** Active decisions mapping a requirement (applicable or deviation), catalog and control order. */
export async function controlsMappedTo(
  db: Exec,
  project: ProjectRow,
  requirementKey: string,
): Promise<ControlTrace[]> {
  const rows = await db
    .selectFrom('control_applicability as a')
    .innerJoin('catalogs as c', 'c.id', 'a.catalog_id')
    .innerJoin('catalog_subscriptions as s', (j) =>
      j.onRef('s.catalog_id', '=', 'a.catalog_id').onRef('s.project_id', '=', 'a.project_id'),
    )
    .innerJoin('catalog_revisions as r', 'r.id', 's.revision_id')
    .leftJoin('catalog_controls as x', (j) =>
      j.onRef('x.revision_id', '=', 's.revision_id').onRef('x.control_id', '=', 'a.control_id'),
    )
    .select([
      'c.key as catalog',
      'r.number as revision',
      'a.control_id',
      'x.label',
      'x.title',
      'x.position',
      'a.status',
      'a.scope',
      'a.deviation_state',
      'a.stale',
    ])
    .where('a.project_id', '=', project.id)
    .where('a.archived_at', 'is', null)
    .where('a.status', '!=', 'not_applicable')
    .where(sql<boolean>`a.requirements @> array[${requirementKey}]::text[]`)
    .orderBy('c.key')
    .execute();
  const out: ControlTrace[] = [];
  const order = new Map<string, Map<string, number>>();
  for (const r of rows) {
    if (!order.has(r.catalog)) {
      const s = await db
        .selectFrom('catalog_subscriptions as s')
        .innerJoin('catalogs as c', 'c.id', 's.catalog_id')
        .select('s.revision_id')
        .where('s.project_id', '=', project.id)
        .where('c.key', '=', r.catalog)
        .executeTakeFirstOrThrow();
      const skeleton = await loadSkeleton(db, s.revision_id);
      order.set(r.catalog, new Map(documentOrder(skeleton).controls.map((x, i) => [x.id, i])));
    }
    out.push({
      catalog: r.catalog,
      revision: r.revision,
      id: r.control_id,
      label: r.label,
      title: r.title ?? '',
      status: r.status,
      scope: r.scope,
      deviationState: r.deviation_state,
      stale: r.stale,
    });
  }
  return out.sort(
    (a, b) =>
      (a.catalog < b.catalog ? -1 : a.catalog > b.catalog ? 1 : 0) ||
      (order.get(a.catalog)!.get(a.id) ?? 1e9) - (order.get(b.catalog)!.get(b.id) ?? 1e9),
  );
}

const paramsOf = (extra: unknown): OscalParam[] => {
  const p = (extra as { params?: unknown } | null)?.params;
  return Array.isArray(p) ? (p as OscalParam[]) : [];
};

/**
 * Controls for the context bundle of a target with the given requirements: mapped ones
 * (requirements overlap) and project-wide ones, each once, in catalog and control order.
 * Null when the project has no subscription (the bundle then has no `## Controls` section).
 */
export async function bundleControls(
  ctx: ServiceContext,
  projectKey: string,
  requirementKeys: string[],
): Promise<{ mapped: BundleControl[]; projectWide: BundleControl[] } | null> {
  const project = await projectFor(ctx, projectKey, 'project.read');
  const subs = await subscriptionsOf(ctx.db, project);
  if (!subs.length) return null;
  const wanted = new Set(requirementKeys);
  const rows = await activeRows(ctx.db, project);
  const mapped: BundleControl[] = [];
  const projectWide: BundleControl[] = [];
  for (const s of subs) {
    const mine = rows.filter((r) => r.catalog_id === s.catalog.id && r.status !== 'not_applicable');
    const isMapped = (r: ControlApplicabilityRow) => r.requirements.some((k) => wanted.has(k));
    const picked = mine.filter((r) => isMapped(r) || r.scope === 'project');
    if (!picked.length) continue;
    const skeleton = await loadSkeleton(ctx.db, s.revision.id);
    const subscribed = new Set(selectedControls(skeleton, s.sub.selection).map((x) => x.id));
    const order = new Map(documentOrder(skeleton).controls.map((x, i) => [x.id, i]));
    const parents = new Map(skeleton.controls.map((x) => [x.id, x.parentControlId]));
    const ids = picked.map((r) => r.control_id).filter((id) => subscribed.has(id));
    const withAncestors = new Set(ids);
    for (const id of ids) {
      for (let p = parents.get(id) ?? null; p; p = parents.get(p) ?? null) withAncestors.add(p);
    }
    const texts = ids.length
      ? await ctx.db
          .selectFrom('catalog_controls')
          .select(['control_id', 'label', 'title', 'statement', 'extra'])
          .where('revision_id', '=', s.revision.id)
          .where('control_id', 'in', [...withAncestors])
          .execute()
      : [];
    const byId = new Map(texts.map((t) => [t.control_id, t]));
    const catalogParams = paramsOf(s.revision.oscal_extra);
    const sorted = picked
      .filter((r) => byId.has(r.control_id))
      .sort((a, b) => (order.get(a.control_id) ?? 0) - (order.get(b.control_id) ?? 0));
    for (const r of sorted) {
      const t = byId.get(r.control_id)!;
      const params = [...paramsOf(t.extra)];
      for (let p = parents.get(r.control_id) ?? null; p; p = parents.get(p) ?? null) {
        params.push(...paramsOf(byId.get(p)?.extra));
      }
      params.push(...catalogParams);
      const c: BundleControl = {
        catalog: s.catalog.key,
        revision: s.revision.number,
        id: r.control_id,
        label: t.label,
        title: t.title,
        statement: renderParameterInsertions(t.statement, params),
        status: r.status,
        scope: r.scope,
        requirements: r.requirements,
        decision: r.decision,
        deviation:
          r.status === 'deviation' && r.deviation_deadline && r.deviation_state
            ? { deadline: r.deviation_deadline, state: r.deviation_state }
            : null,
        stale: r.stale,
      };
      (isMapped(r) ? mapped : projectWide).push(c);
    }
  }
  return { mapped, projectWide };
}

/** The `## Controls` section lines, or [] when the project has no subscription. */
export async function controlsSectionFor(
  ctx: ServiceContext,
  projectKey: string,
  requirementKeys: string[],
): Promise<{ lines: string[]; keys: string[] }> {
  const c = await bundleControls(ctx, projectKey, requirementKeys);
  if (!c) return { lines: [], keys: [] };
  return {
    lines: renderControlsSection(c.mapped, c.projectWide),
    keys: [...c.mapped, ...c.projectWide].map((x) => `${x.catalog}/${x.id}`),
  };
}

// ---------------------------------------------------------------------------------------------
// Events and search helpers

/** Projects subscribed to a catalog (events `catalog.revision.approved`, `catalog.update_available`). */
export async function subscribedProjects(
  db: Exec,
  catalogId: string,
): Promise<{ projectId: string; projectKey: string; revision: number }[]> {
  const rows = await db
    .selectFrom('catalog_subscriptions as s')
    .innerJoin('projects as p', 'p.id', 's.project_id')
    .innerJoin('catalog_revisions as r', 'r.id', 's.revision_id')
    .select(['p.id', 'p.key', 'r.number'])
    .where('s.catalog_id', '=', catalogId)
    .orderBy('p.key')
    .execute();
  return rows.map((r) => ({ projectId: r.id, projectKey: r.key, revision: r.number }));
}

/** Subscribed control IDs per pinned revision id of a project (search in a project). */
export async function subscribedControlIds(
  db: Exec,
  project: ProjectRow,
): Promise<Map<string, { catalog: string; ids: Set<string> }>> {
  const out = new Map<string, { catalog: string; ids: Set<string> }>();
  for (const s of await subscriptionsOf(db, project)) {
    const skeleton = await loadSkeleton(db, s.revision.id);
    out.set(s.revision.id, {
      catalog: s.catalog.key,
      ids: new Set(selectedControls(skeleton, s.sub.selection).map((x) => x.id)),
    });
  }
  return out;
}
