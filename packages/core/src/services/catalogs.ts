import { sql, type Transaction } from 'kysely';
import type { z } from 'zod';
import type { Actor, AgentScope, SystemActor } from '../actor.ts';
import { appendAudit, canonicalJson } from '../audit.ts';
import {
  applyCatalogEdits,
  catalogContentToDocument,
  diffCatalogContent,
  documentOrder,
  emptyCatalogContent,
  flattenCatalogDocument,
  type CatalogContent,
  type CatalogContentDiff,
  type CatalogControl,
  type CatalogEditInput,
  type CatalogGroup,
  type CatalogMetadata,
} from '../catalog-model.ts';
import {
  agentCatalogScopeSchema,
  catalogEditsSchema,
  createCatalogRevisionSchema,
  createCatalogSchema,
  updateCatalogSchema,
} from '../catalog-schemas.ts';
import { checkVersion, inTransaction, type ServiceContext } from '../context.ts';
import type { Db } from '../db/index.ts';
import type {
  ActorKind,
  ApprovalMode,
  CatalogKind,
  CatalogOpenPointsJson,
  CatalogRevisionRow,
  CatalogRow,
  CatalogSourceJson,
  ChatOriginJson,
  Database,
  RevisionStatus,
  WorkspaceRow,
} from '../db/types.ts';
import { DomainError, validation } from '../errors.ts';
import { approvalOverrideSchema } from '../schemas.ts';
import {
  assertCanCatalog,
  canCatalog,
  type CatalogPermission,
  type CatalogStanding,
} from '../permissions.ts';
import { emitProjectEvent } from '../integrations/events.ts';
import { revealAuditRows } from '../audit-pii.ts';
import { toAuditEntryView, type AuditEntryView } from './audit-log.ts';
import { getProjectControl, subscribedProjects, type ProjectControlInfo } from './compliance.ts';
import { iso, isUniqueViolation, parseInput } from './input.ts';
import {
  effectiveCatalogRequiredApprovals,
  isComplianceManager,
  loadWorkspace,
  workspaceIdOf,
} from './workspace.ts';

/**
 * Compliance catalogs at workspace level (SPEC-2, ADR-17, docs/contracts/phase7.md): catalogs,
 * immutable revisions with groups and controls, edits, diff, the approval lifecycle (team/solo
 * with override, ADR-20) and agent catalog scopes (REQ-2.16). Every write is one audit entry
 * without project (`CATALOG/<KEY>`, `CATALOG/<KEY>/r<n>`).
 */
export type CatalogSource = CatalogSourceJson;
export type CatalogInput = z.input<typeof createCatalogSchema>;
export type CatalogUpdateInput = z.input<typeof updateCatalogSchema>;
export type CatalogRevisionInput = z.input<typeof createCatalogRevisionSchema>;
export type CatalogRevisionSelector = number | 'latest' | 'approved';

export type CatalogUpdateSourceView = {
  kind: 'url';
  url: string;
  format: 'oscal-json';
  interval: 'daily' | 'weekly';
  lastCheckedAt: string | null;
  lastStatus: string | null;
};

export type CatalogRevisionSummary = {
  catalog: string;
  number: number;
  status: RevisionStatus;
  basedOn: number | null;
  author: string;
  authorKind: ActorKind;
  /** User id (humans) or agent id (agents). */
  authorId: string | null;
  note: string | null;
  createdAt: string;
  submittedAt: string | null;
  decidedAt: string | null;
  approvedAt: string | null;
  approvedBy: string[];
  counts: { groups: number; controls: number; withdrawn: number };
  version: number;
};

export type CatalogApprovalView = {
  userId: string;
  displayName: string;
  approvedAt: string;
  override: boolean;
  overrideReason: string | null;
  /** Open comments at the time of an override approval (solo mode); null otherwise. */
  openPoints: CatalogOpenPointsJson | null;
  viaChat: ChatOriginJson | null;
};

export type CatalogGroupView = CatalogGroup;
export type CatalogControlView = CatalogControl;

export type CatalogRevisionView = CatalogRevisionSummary & {
  metadata: CatalogMetadata;
  oscalExtra: unknown;
  approvals: CatalogApprovalView[];
  requiredApprovals: number;
  approvalMode: ApprovalMode;
  /** Groups and controls in document order; empty when requested without content. */
  groups: CatalogGroupView[];
  controls: CatalogControlView[];
};

export type CatalogSummary = {
  key: string;
  title: string;
  description: string;
  kind: CatalogKind;
  source: CatalogSource;
  latestApproved: number | null;
  openDrafts: number;
  version: number;
  createdAt: string;
  updatedAt: string;
};

export type CatalogView = CatalogSummary & {
  updateSource: CatalogUpdateSourceView | null;
  revisions: CatalogRevisionSummary[];
};

export type CatalogDiff = CatalogContentDiff & { catalog: string; from: number; to: number };

export type ControlView = {
  catalog: string;
  revision: number;
  revisionStatus: RevisionStatus;
  source: CatalogSource;
  control: CatalogControlView;
  /** Groups from the top down to the control's group. */
  groups: { id: string; title: string }[];
  /** Parent controls from the top down (enhancements / sub-controls). */
  parents: { id: string; label: string | null; title: string }[];
  /** IDs of the direct sub-controls. */
  children: string[];
  /** Only with `project`: the control in that project. */
  project?: ProjectControlInfo;
};

export type AgentCatalogScopeView = { catalog: string | null; scope: AgentScope };
export type AgentCatalogScopeChange = {
  agent: string;
  catalog: string | null;
  scope: AgentScope | null;
};

type Trx = Transaction<Database>;
type Exec = Db | Trx;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INSERT_CHUNK = 500;

export const catalogObjectId = (key: string) => `CATALOG/${key}`;
export const catalogRevisionObjectId = (key: string, n: number) => `CATALOG/${key}/r${n}`;
const revLabel = (key: string, n: number) => `${key} revision ${n}`;

// ---------------------------------------------------------------------------------------------
// Standing and loading

/** Effective catalog scope of an agent: the stronger of the catalog's and the all-catalogs scope. */
export async function agentCatalogScopeOf(
  db: Exec,
  agentId: string,
  catalogId: string | null,
): Promise<AgentScope | undefined> {
  const rows = await db
    .selectFrom('agent_catalog_scopes as s')
    .innerJoin('agents as a', 'a.id', 's.agent_id')
    .select('s.scope')
    .where('s.agent_id', '=', agentId)
    .where('a.disabled_at', 'is', null)
    .where((eb) =>
      catalogId === null
        ? eb('s.catalog_id', 'is', null)
        : eb.or([eb('s.catalog_id', 'is', null), eb('s.catalog_id', '=', catalogId)]),
    )
    .execute();
  if (rows.some((r) => r.scope === 'propose')) return 'propose';
  return rows.length ? 'read' : undefined;
}

/** The caller's standing for a catalog (null: catalogs in general). */
export async function catalogStanding(
  db: Exec,
  actor: Actor,
  catalogId: string | null,
): Promise<CatalogStanding> {
  if (actor.kind === 'human')
    return { complianceManager: await isComplianceManager(db, actor.userId) };
  return { agentScope: await agentCatalogScopeOf(db, actor.agentId, catalogId) };
}

export async function assertCatalogPermission(
  ctx: ServiceContext,
  perm: CatalogPermission,
  catalog: CatalogRow | null,
): Promise<CatalogStanding> {
  const s = await catalogStanding(ctx.db, ctx.actor, catalog?.id ?? null);
  try {
    assertCanCatalog(ctx.actor, perm, s, catalog?.key);
  } catch (e) {
    throw await withCatalogChatHint(ctx, e, s);
  }
  return s;
}

/**
 * HUMAN_APPROVAL_REQUIRED for an agent gains the chat-decision hint when the workspace accepts
 * catalog decisions taken in a chat (REQ-2.15, ADR-21) and the agent may propose.
 */
async function withCatalogChatHint(
  ctx: ServiceContext,
  e: unknown,
  s: CatalogStanding,
): Promise<unknown> {
  if (!(e instanceof DomainError) || e.code !== 'HUMAN_APPROVAL_REQUIRED') return e;
  if (ctx.actor.kind !== 'agent' || s.agentScope !== 'propose') return e;
  const ws = await loadWorkspace(ctx.db, await workspaceIdOf(ctx.db, ctx.actor));
  const mode = ws.catalog_chat_decisions;
  if (mode === 'off') return e;
  const extra =
    mode === 'delegation'
      ? 'If a compliance manager explicitly approved it in your conversation, record it with record_human_decision (REST: POST /api/v1/chat-decisions, action catalog.approve, target {catalog, revision}), quoting their words verbatim; with an active mandate from that human it takes effect at once.'
      : 'If a compliance manager explicitly approved it in your conversation, record it with record_human_decision (REST: POST /api/v1/chat-decisions, action catalog.approve, target {catalog, revision}), quoting their words verbatim; the human then confirms it in SpecHub.';
  return new DomainError(e.code, e.message, {
    hint: e.hint ? `${e.hint} ${extra}` : extra,
    details: e.details,
    permission: e.permission,
  });
}

async function loadCatalogRow(
  db: Exec,
  workspaceId: string,
  key: string,
  lock = false,
): Promise<CatalogRow> {
  const row = await db
    .selectFrom('catalogs')
    .selectAll()
    .where('workspace_id', '=', workspaceId)
    .where('key', '=', key)
    .$if(lock, (q) => q.forUpdate())
    .executeTakeFirst();
  if (!row) {
    throw new DomainError('NOT_FOUND', `Catalog ${key} not found`, {
      hint: 'List the catalogs of the workspace (GET /api/v1/catalogs) for valid keys.',
    });
  }
  return row;
}

/** Loads a catalog of the caller's workspace and checks the permission. */
export async function catalogFor(
  ctx: ServiceContext,
  key: string,
  perm: CatalogPermission,
  lock = false,
): Promise<{ catalog: CatalogRow; standing: CatalogStanding }> {
  const ws = await workspaceIdOf(ctx.db, ctx.actor);
  const catalog = await loadCatalogRow(ctx.db, ws, key, lock);
  const standing = await assertCatalogPermission(ctx, perm, catalog);
  return { catalog, standing };
}

export async function loadCatalogRevision(
  db: Exec,
  catalog: CatalogRow,
  n: number,
  lock = false,
): Promise<CatalogRevisionRow> {
  const row = await db
    .selectFrom('catalog_revisions')
    .selectAll()
    .where('catalog_id', '=', catalog.id)
    .where('number', '=', n)
    .$if(lock, (q) => q.forUpdate())
    .executeTakeFirst();
  if (!row) throw new DomainError('NOT_FOUND', `${revLabel(catalog.key, n)} not found`);
  return row;
}

export async function latestApprovedCatalogNo(db: Exec, catalogId: string): Promise<number | null> {
  const row = await db
    .selectFrom('catalog_revisions')
    .select('number')
    .where('catalog_id', '=', catalogId)
    .where('status', '=', 'approved')
    .executeTakeFirst();
  return row?.number ?? null;
}

export async function selectCatalogRevision(
  db: Exec,
  catalog: CatalogRow,
  sel: CatalogRevisionSelector = 'approved',
): Promise<CatalogRevisionRow> {
  if (typeof sel === 'number') return loadCatalogRevision(db, catalog, sel);
  if (sel === 'latest') {
    if (catalog.revision_counter === 0) {
      throw new DomainError('NOT_FOUND', `Catalog ${catalog.key} has no revision yet`, {
        hint: 'Create a revision (POST /api/v1/catalogs/{key}/revisions) or import a catalog.',
      });
    }
    return loadCatalogRevision(db, catalog, catalog.revision_counter);
  }
  const approved = await latestApprovedCatalogNo(db, catalog.id);
  if (approved === null) {
    throw new DomainError('NOT_FOUND', `Catalog ${catalog.key} has no approved revision`, {
      hint: 'Read the latest revision instead (revision=latest), or wait for its approval.',
    });
  }
  return loadCatalogRevision(db, catalog, approved);
}

export async function loadCatalogContent(
  db: Exec,
  rev: CatalogRevisionRow,
): Promise<CatalogContent> {
  const [groups, controls] = await Promise.all([
    db.selectFrom('catalog_groups').selectAll().where('revision_id', '=', rev.id).execute(),
    db
      .selectFrom('catalog_controls')
      .select([
        'control_id',
        'group_id',
        'parent_control_id',
        'label',
        'class',
        'title',
        'statement',
        'guidance',
        'props',
        'links',
        'withdrawn',
        'alt_id',
        'position',
        'extra',
      ])
      .where('revision_id', '=', rev.id)
      .execute(),
  ]);
  return {
    metadata: rev.metadata ?? {},
    oscalExtra: rev.oscal_extra ?? null,
    groups: groups.map((g) => ({
      id: g.group_id,
      parentId: g.parent_id,
      class: g.class,
      title: g.title,
      order: g.position,
      extra: g.extra ?? null,
    })),
    controls: controls.map((x) => ({
      id: x.control_id,
      groupId: x.group_id,
      parentControlId: x.parent_control_id,
      label: x.label,
      class: x.class,
      title: x.title,
      statement: x.statement,
      guidance: x.guidance,
      props: x.props ?? [],
      links: x.links ?? [],
      withdrawn: x.withdrawn,
      altId: x.alt_id,
      order: x.position,
      extra: x.extra ?? null,
    })),
  };
}

const jsonOrNull = (v: unknown) => (v === null || v === undefined ? null : JSON.stringify(v));

function groupRow(revisionId: string, g: CatalogGroup) {
  return {
    revision_id: revisionId,
    group_id: g.id,
    parent_id: g.parentId,
    class: g.class,
    title: g.title,
    position: g.order,
    extra: jsonOrNull(g.extra),
  };
}

function controlRow(revisionId: string, x: CatalogControl) {
  return {
    revision_id: revisionId,
    control_id: x.id,
    group_id: x.groupId,
    parent_control_id: x.parentControlId,
    label: x.label,
    class: x.class,
    title: x.title,
    statement: x.statement,
    guidance: x.guidance,
    props: JSON.stringify(x.props),
    links: JSON.stringify(x.links),
    withdrawn: x.withdrawn,
    alt_id: x.altId,
    position: x.order,
    extra: jsonOrNull(x.extra),
  };
}

/** Checks parent references of flat content (IDs exist, no cycles); content from edits is valid. */
function assertConsistent(c: CatalogContent): void {
  const groups = new Set<string>();
  const controls = new Set<string>();
  for (const g of c.groups) {
    if (groups.has(g.id) || controls.has(g.id)) throw validation(`Duplicate ID ${g.id}.`);
    groups.add(g.id);
  }
  for (const x of c.controls) {
    if (groups.has(x.id) || controls.has(x.id)) throw validation(`Duplicate ID ${x.id}.`);
    controls.add(x.id);
  }
  for (const g of c.groups)
    if (g.parentId !== null && !groups.has(g.parentId))
      throw validation(`Group ${g.id}: unknown parent group ${g.parentId}.`);
  for (const x of c.controls) {
    if (x.groupId !== null && !groups.has(x.groupId))
      throw validation(`Control ${x.id}: unknown group ${x.groupId}.`);
    if (x.parentControlId !== null && !controls.has(x.parentControlId))
      throw validation(`Control ${x.id}: unknown parent control ${x.parentControlId}.`);
  }
}

/**
 * Writes `after` as the content of a revision, changing only what differs from `before`
 * (null: the revision is empty). Revision metadata is written by the caller.
 */
async function writeCatalogContent(
  trx: Trx,
  revisionId: string,
  before: CatalogContent | null,
  after: CatalogContent,
): Promise<void> {
  assertConsistent(after);
  const sync = async <T extends { id: string }>(
    table: 'catalog_groups' | 'catalog_controls',
    idCol: 'group_id' | 'control_id',
    old: T[],
    next: T[],
    toRow: (x: T) => Record<string, unknown>,
  ) => {
    const prev = new Map(old.map((x) => [x.id, x]));
    const ids = new Set(next.map((x) => x.id));
    const removed = old.filter((x) => !ids.has(x.id)).map((x) => x.id);
    for (let i = 0; i < removed.length; i += INSERT_CHUNK) {
      await trx
        .deleteFrom(table)
        .where('revision_id', '=', revisionId)
        .where(idCol, 'in', removed.slice(i, i + INSERT_CHUNK))
        .execute();
    }
    const added = next.filter((x) => !prev.has(x.id));
    for (let i = 0; i < added.length; i += INSERT_CHUNK) {
      await trx
        .insertInto(table)
        .values(added.slice(i, i + INSERT_CHUNK).map(toRow) as never)
        .execute();
    }
    for (const x of next) {
      const p = prev.get(x.id);
      if (!p || canonicalJson(p) === canonicalJson(x)) continue;
      const { revision_id: _r, [idCol]: _id, ...set } = toRow(x);
      await trx
        .updateTable(table)
        .set(set as never)
        .where('revision_id', '=', revisionId)
        .where(idCol, '=', x.id)
        .execute();
    }
  };
  await sync('catalog_groups', 'group_id', before?.groups ?? [], after.groups, (g) =>
    groupRow(revisionId, g),
  );
  await sync('catalog_controls', 'control_id', before?.controls ?? [], after.controls, (x) =>
    controlRow(revisionId, x),
  );
}

// ---------------------------------------------------------------------------------------------
// Views

async function countsOf(
  db: Exec,
  revisionIds: string[],
): Promise<Map<string, { groups: number; controls: number; withdrawn: number }>> {
  const out = new Map<string, { groups: number; controls: number; withdrawn: number }>();
  if (!revisionIds.length) return out;
  for (const id of revisionIds) out.set(id, { groups: 0, controls: 0, withdrawn: 0 });
  const [g, c] = await Promise.all([
    db
      .selectFrom('catalog_groups')
      .select(['revision_id', (eb) => eb.fn.countAll<string>().as('n')])
      .where('revision_id', 'in', revisionIds)
      .groupBy('revision_id')
      .execute(),
    db
      .selectFrom('catalog_controls')
      .select([
        'revision_id',
        (eb) => eb.fn.countAll<string>().as('n'),
        sql<string>`count(*) filter (where withdrawn)`.as('w'),
      ])
      .where('revision_id', 'in', revisionIds)
      .groupBy('revision_id')
      .execute(),
  ]);
  for (const r of g) out.get(r.revision_id)!.groups = Number(r.n);
  for (const r of c) {
    const o = out.get(r.revision_id)!;
    o.controls = Number(r.n);
    o.withdrawn = Number(r.w);
  }
  return out;
}

function summaryView(
  key: string,
  r: CatalogRevisionRow,
  counts: { groups: number; controls: number; withdrawn: number },
): CatalogRevisionSummary {
  return {
    catalog: key,
    number: r.number,
    status: r.status,
    basedOn: r.based_on,
    author: r.author_label,
    authorKind: r.author_kind,
    authorId: r.author_user_id ?? r.author_agent_id,
    note: r.note,
    createdAt: r.created_at.toISOString(),
    submittedAt: iso(r.submitted_at),
    decidedAt: iso(r.decided_at),
    approvedAt: iso(r.approved_at),
    approvedBy: r.approved_by,
    counts,
    version: r.version,
  };
}

async function revisionSummary(
  db: Exec,
  catalog: CatalogRow,
  r: CatalogRevisionRow,
): Promise<CatalogRevisionSummary> {
  const counts = await countsOf(db, [r.id]);
  return summaryView(catalog.key, r, counts.get(r.id)!);
}

async function listCatalogApprovals(db: Exec, revisionId: string): Promise<CatalogApprovalView[]> {
  const rows = await db
    .selectFrom('catalog_revision_approvals as a')
    .innerJoin('users as u', 'u.id', 'a.user_id')
    .select([
      'a.user_id',
      'u.display_name',
      'a.approved_at',
      'a.override',
      'a.override_reason',
      'a.open_points',
      'a.via_chat',
    ])
    .where('a.revision_id', '=', revisionId)
    .orderBy('a.approved_at')
    .orderBy('a.user_id')
    .execute();
  return rows.map((r) => ({
    userId: r.user_id,
    displayName: r.display_name,
    approvedAt: r.approved_at.toISOString(),
    override: r.override,
    overrideReason: r.override_reason,
    openPoints: r.open_points ?? null,
    viaChat: r.via_chat ?? null,
  }));
}

export async function buildCatalogRevisionView(
  db: Exec,
  catalog: CatalogRow,
  r: CatalogRevisionRow,
  opts: { content?: boolean; workspace?: WorkspaceRow } = {},
): Promise<CatalogRevisionView> {
  const ws = opts.workspace ?? (await loadWorkspace(db, catalog.workspace_id));
  const summary = await revisionSummary(db, catalog, r);
  const ordered =
    opts.content === false
      ? { groups: [], controls: [] }
      : documentOrder(await loadCatalogContent(db, r));
  return {
    ...summary,
    metadata: r.metadata ?? {},
    oscalExtra: r.oscal_extra ?? null,
    approvals: await listCatalogApprovals(db, r.id),
    requiredApprovals: effectiveCatalogRequiredApprovals(ws),
    approvalMode: ws.catalog_approval_mode,
    groups: ordered.groups,
    controls: ordered.controls,
  };
}

async function updateSourceOf(
  db: Exec,
  catalogId: string,
): Promise<CatalogUpdateSourceView | null> {
  const s = await db
    .selectFrom('catalog_update_sources')
    .selectAll()
    .where('catalog_id', '=', catalogId)
    .executeTakeFirst();
  if (!s) return null;
  return {
    kind: s.kind,
    url: s.url,
    format: s.format,
    interval: s.check_interval,
    lastCheckedAt: iso(s.last_checked_at),
    lastStatus: s.last_status,
  };
}

async function catalogSummaries(db: Exec, rows: CatalogRow[]): Promise<CatalogSummary[]> {
  if (!rows.length) return [];
  const stats = await db
    .selectFrom('catalog_revisions')
    .select([
      'catalog_id',
      sql<number | null>`max(number) filter (where status = 'approved')`.as('approved'),
      sql<string>`count(*) filter (where status in ('draft','in_review'))`.as('open'),
    ])
    .where(
      'catalog_id',
      'in',
      rows.map((r) => r.id),
    )
    .groupBy('catalog_id')
    .execute();
  const by = new Map(stats.map((s) => [s.catalog_id, s]));
  return rows.map((c) => ({
    key: c.key,
    title: c.title,
    description: c.description,
    kind: c.kind,
    source: c.source,
    latestApproved: by.get(c.id)?.approved ?? null,
    openDrafts: Number(by.get(c.id)?.open ?? 0),
    version: c.version,
    createdAt: c.created_at.toISOString(),
    updatedAt: c.updated_at.toISOString(),
  }));
}

async function catalogView(db: Exec, c: CatalogRow): Promise<CatalogView> {
  const [summary] = await catalogSummaries(db, [c]);
  const revs = await db
    .selectFrom('catalog_revisions')
    .selectAll()
    .where('catalog_id', '=', c.id)
    .orderBy('number')
    .execute();
  const counts = await countsOf(
    db,
    revs.map((r) => r.id),
  );
  return {
    ...summary!,
    updateSource: await updateSourceOf(db, c.id),
    revisions: revs.map((r) => summaryView(c.key, r, counts.get(r.id)!)),
  };
}

const catalogSnapshot = (c: CatalogRow) => ({
  key: c.key,
  title: c.title,
  description: c.description,
  kind: c.kind,
  source: c.source,
  version: c.version,
});

// ---------------------------------------------------------------------------------------------
// Guards

function isOwnRevision(actor: Actor, r: CatalogRevisionRow): boolean {
  return actor.kind === 'agent'
    ? r.author_kind === 'agent' && r.author_agent_id === actor.agentId
    : r.author_kind === 'human' && r.author_user_id === actor.userId;
}

/** Compliance managers change any draft; `propose` agents only their own (REQ-2.16). */
function assertDraftEditor(
  actor: Actor,
  s: CatalogStanding,
  catalog: CatalogRow,
  r: CatalogRevisionRow,
): void {
  if (canCatalog(actor, 'catalog.edit', s)) return;
  assertCanCatalog(actor, 'catalog.propose', s, catalog.key);
  if (!isOwnRevision(actor, r)) {
    throw new DomainError(
      'FORBIDDEN',
      `${revLabel(catalog.key, r.number)} was not created by this agent.`,
      {
        hint: 'Agents may only change their own drafts. Propose a change (new draft) instead.',
      },
    );
  }
}

function assertCatalogStatus(
  catalog: CatalogRow,
  r: CatalogRevisionRow,
  expected: RevisionStatus,
  action: string,
  hint?: string,
): void {
  if (r.status === expected) return;
  if (expected === 'draft' && action === 'edit') {
    throw new DomainError(
      'REVISION_IMMUTABLE',
      r.status === 'in_review'
        ? `${revLabel(catalog.key, r.number)} is in review and cannot be edited.`
        : `${revLabel(catalog.key, r.number)} is ${r.status} and can never be changed.`,
      {
        hint:
          r.status === 'in_review'
            ? 'Withdraw the revision from review to edit it again, or create a new draft.'
            : 'Create a new draft revision based on the latest approved revision and change that instead.',
      },
    );
  }
  throw new DomainError(
    'INVALID_TRANSITION',
    `Cannot ${action} ${revLabel(catalog.key, r.number)}: status is ${r.status}, expected ${expected}.`,
    hint ? { hint } : {},
  );
}

const authorColumns = (a: Actor | SystemActor) => ({
  author_kind: a.kind as ActorKind,
  author_user_id: a.kind === 'human' ? a.userId : null,
  author_agent_id: a.kind === 'agent' ? a.agentId : null,
  author_label: a.displayName,
});

/**
 * Inserts a catalog row (no permission check, no audit): the caller checked `catalog.edit`
 * and writes the one audit entry of its operation.
 */
export async function insertCatalogRow(
  trx: Trx,
  workspaceId: string,
  data: z.output<typeof createCatalogSchema>,
  createdBy: string,
): Promise<CatalogRow> {
  const exists = await trx
    .selectFrom('catalogs')
    .select('id')
    .where('workspace_id', '=', workspaceId)
    .where('key', '=', data.key)
    .executeTakeFirst();
  if (exists) {
    throw new DomainError('CONFLICT', `Catalog ${data.key} already exists.`, {
      hint: 'Catalog keys are unique per workspace and never change; choose another key.',
      details: { catalog: data.key },
    });
  }
  try {
    return await trx
      .insertInto('catalogs')
      .values({
        workspace_id: workspaceId,
        key: data.key,
        title: data.title,
        description: data.description,
        kind: data.kind,
        source: JSON.stringify(data.source),
        created_by_label: createdBy,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
  } catch (e) {
    if (isUniqueViolation(e))
      throw new DomainError('CONFLICT', `Catalog ${data.key} already exists.`);
    throw e;
  }
}

/**
 * Inserts a draft revision with the given content, based on the latest approved revision (no
 * permission check, no audit). `catalog` must be locked by the caller. Returns the new row.
 */
export async function insertCatalogRevision(
  trx: Trx,
  catalog: CatalogRow,
  author: Actor | SystemActor,
  content: CatalogContent,
  opts: { note?: string | null | undefined } = {},
): Promise<{ row: CatalogRevisionRow; catalog: CatalogRow; basedOn: number | null }> {
  const latest = await latestApprovedCatalogNo(trx, catalog.id);
  const number = catalog.revision_counter + 1;
  await trx
    .updateTable('catalogs')
    .set({ revision_counter: number, updated_at: new Date() })
    .where('id', '=', catalog.id)
    .execute();
  const row = await trx
    .insertInto('catalog_revisions')
    .values({
      catalog_id: catalog.id,
      number,
      status: 'draft',
      based_on: latest,
      metadata: JSON.stringify(content.metadata),
      oscal_extra: jsonOrNull(content.oscalExtra),
      note: opts.note ?? null,
      ...authorColumns(author),
    })
    .returningAll()
    .executeTakeFirstOrThrow();
  await writeCatalogContent(trx, row.id, null, content);
  return { row, catalog: { ...catalog, revision_counter: number }, basedOn: latest };
}

/** Loads a catalog of a workspace by key (no permission check). */
export async function loadCatalogByKey(
  db: Exec,
  workspaceId: string,
  key: string,
  lock = false,
): Promise<CatalogRow> {
  return loadCatalogRow(db, workspaceId, key, lock);
}

export { catalogSnapshot };

// ---------------------------------------------------------------------------------------------
// Catalogs

/** Compliance managers create a catalog (without revision; add one or import content). */
export async function createCatalog(
  ctx: ServiceContext,
  input: CatalogInput,
): Promise<CatalogView> {
  const data = parseInput(createCatalogSchema, input);
  return inTransaction(ctx.db, async (trx) => {
    const tctx = { ...ctx, db: trx };
    await assertCatalogPermission(tctx, 'catalog.edit', null);
    const ws = await workspaceIdOf(trx, ctx.actor);
    const row = await insertCatalogRow(trx, ws, data, ctx.actor.displayName);
    const view = await catalogView(trx, row);
    await appendAudit(trx, ctx.actor, {
      projectId: null,
      action: 'catalog.created',
      objectType: 'catalog',
      objectId: catalogObjectId(row.key),
      after: catalogSnapshot(row),
      requestId: ctx.requestId,
    });
    return view;
  });
}

/** Catalogs of the workspace: every human sees all; agents those in their catalog scope. */
export async function listCatalogs(
  ctx: ServiceContext,
  filter: { kind?: CatalogKind | undefined } = {},
): Promise<CatalogSummary[]> {
  const ws = await workspaceIdOf(ctx.db, ctx.actor);
  const a = ctx.actor;
  let q = ctx.db
    .selectFrom('catalogs')
    .selectAll()
    .where('workspace_id', '=', ws)
    .$if(filter.kind !== undefined, (b) => b.where('kind', '=', filter.kind!));
  if (a.kind === 'agent') {
    const all = await agentCatalogScopeOf(ctx.db, a.agentId, null);
    if (!all) {
      q = q.where('id', 'in', (eb) =>
        eb
          .selectFrom('agent_catalog_scopes as s')
          .innerJoin('agents as ag', 'ag.id', 's.agent_id')
          .select('s.catalog_id')
          .where('s.agent_id', '=', a.agentId)
          .where('ag.disabled_at', 'is', null)
          .where('s.catalog_id', 'is not', null)
          .$narrowType<{ catalog_id: string }>(),
      );
    }
  }
  const rows = await q.orderBy('key').execute();
  return catalogSummaries(ctx.db, rows);
}

export async function getCatalog(ctx: ServiceContext, key: string): Promise<CatalogView> {
  const { catalog } = await catalogFor(ctx, key, 'catalog.read');
  return catalogView(ctx.db, catalog);
}

export async function updateCatalog(
  ctx: ServiceContext,
  key: string,
  input: CatalogUpdateInput,
  expectedVersion: number | undefined,
): Promise<CatalogView> {
  const data = parseInput(updateCatalogSchema, input);
  return inTransaction(ctx.db, async (trx) => {
    const { catalog: before } = await catalogFor({ ...ctx, db: trx }, key, 'catalog.edit', true);
    checkVersion(before.version, expectedVersion, `Catalog ${key}`);
    const source = data.source
      ? Object.fromEntries(
          Object.entries({ ...before.source, ...data.source }).filter(([, v]) => v !== undefined),
        )
      : undefined;
    const after = await trx
      .updateTable('catalogs')
      .set({
        ...(data.title !== undefined && { title: data.title }),
        ...(data.description !== undefined && { description: data.description }),
        ...(data.kind !== undefined && { kind: data.kind }),
        ...(source && { source: JSON.stringify(source) }),
        version: before.version + 1,
        updated_at: new Date(),
      })
      .where('id', '=', before.id)
      .returningAll()
      .executeTakeFirstOrThrow();
    await appendAudit(trx, ctx.actor, {
      projectId: null,
      action: 'catalog.updated',
      objectType: 'catalog',
      objectId: catalogObjectId(key),
      before: catalogSnapshot(before),
      after: catalogSnapshot(after),
      requestId: ctx.requestId,
    });
    return catalogView(trx, after);
  });
}

// ---------------------------------------------------------------------------------------------
// Revisions

export async function listCatalogRevisions(
  ctx: ServiceContext,
  key: string,
): Promise<CatalogRevisionSummary[]> {
  return (await getCatalog(ctx, key)).revisions;
}

/** A revision; default the latest approved one. `content: false` omits groups and controls. */
export async function getCatalogRevision(
  ctx: ServiceContext,
  key: string,
  revision: CatalogRevisionSelector = 'approved',
  opts: { content?: boolean } = {},
): Promise<CatalogRevisionView> {
  const { catalog } = await catalogFor(ctx, key, 'catalog.read');
  const r = await selectCatalogRevision(ctx.db, catalog, revision);
  return buildCatalogRevisionView(ctx.db, catalog, r, opts);
}

/**
 * Creates a draft based on the latest approved revision: its content, the given `document`
 * (import) or the base with `edits` applied. Compliance managers; agents with catalog scope
 * `propose` only with edits (a change proposal). Audited `catalog.revision_created` with the
 * edits and the resulting change.
 */
export async function createCatalogRevision(
  ctx: ServiceContext,
  key: string,
  input: CatalogRevisionInput,
): Promise<CatalogRevisionView> {
  const data = parseInput(createCatalogRevisionSchema, input);
  if (data.document !== undefined && data.edits !== undefined) {
    throw new DomainError('VALIDATION_FAILED', 'Give either document or edits, not both.', {
      hint: 'Send a full document to replace the content, or edits for targeted changes.',
    });
  }
  return inTransaction(ctx.db, async (trx) => {
    const tctx = { ...ctx, db: trx };
    const ws = await workspaceIdOf(trx, ctx.actor);
    const catalog = await loadCatalogRow(trx, ws, key, true);
    const s = await catalogStanding(trx, ctx.actor, catalog.id);
    if (!canCatalog(ctx.actor, 'catalog.edit', s)) {
      await assertCatalogPermission(tctx, 'catalog.propose', catalog);
      if (data.edits === undefined) {
        throw new DomainError('VALIDATION_FAILED', 'edits: a change proposal needs edits.', {
          hint: 'Agents propose targeted changes (edits: add_control, update_control, …) based on the latest approved revision.',
          details: { issues: [{ path: 'edits', message: 'Required' }] },
        });
      }
    }
    const latest = await latestApprovedCatalogNo(trx, catalog.id);
    if (data.basedOn !== undefined && data.basedOn !== latest) {
      throw new DomainError(
        'BASE_OUTDATED',
        `${key}: revision ${data.basedOn} is not the latest approved revision (${latest ?? 'none'}).`,
        {
          hint:
            latest === null
              ? 'The catalog has no approved revision yet; omit basedOn.'
              : `Base the change on revision ${latest} (or omit basedOn).`,
        },
      );
    }
    const base =
      latest === null
        ? emptyCatalogContent()
        : await loadCatalogContent(trx, await loadCatalogRevision(trx, catalog, latest));
    const content =
      data.document !== undefined
        ? flattenCatalogDocument(data.document)
        : data.edits !== undefined
          ? applyCatalogEdits(base, data.edits)
          : base;
    const { row, catalog: updated } = await insertCatalogRevision(
      trx,
      catalog,
      ctx.actor,
      content,
      { note: data.note },
    );
    const number = row.number;
    const view = await buildCatalogRevisionView(trx, updated, row, { content: false });
    const { groups: _g, controls: _c, ...summary } = view;
    await appendAudit(trx, ctx.actor, {
      projectId: null,
      action: 'catalog.revision_created',
      objectType: 'catalog_revision',
      objectId: catalogRevisionObjectId(key, number),
      after: {
        ...summary,
        source: data.document !== undefined ? 'document' : data.edits ? 'edits' : 'copy',
        ...(data.edits && { edits: data.edits, changes: diffCatalogContent(base, content) }),
      },
      requestId: ctx.requestId,
    });
    return buildCatalogRevisionView(trx, catalog, row);
  });
}

/** An agent's change proposal (MCP `propose_catalog_change`): a draft from edits (REQ-2.16). */
export async function proposeCatalogChange(
  ctx: ServiceContext,
  key: string,
  input: { basedOn?: number | undefined; edits: CatalogEditInput[]; note?: string | undefined },
): Promise<CatalogRevisionView> {
  return createCatalogRevision(ctx, key, {
    edits: input.edits,
    ...(input.basedOn !== undefined && { basedOn: input.basedOn }),
    ...(input.note !== undefined && { note: input.note }),
  });
}

type CatalogRevisionWrite = {
  trx: Trx;
  catalog: CatalogRow;
  standing: CatalogStanding;
  rev: CatalogRevisionRow;
};

async function withCatalogRevision<T>(
  ctx: ServiceContext,
  key: string,
  n: number,
  perm: CatalogPermission,
  fn: (w: CatalogRevisionWrite) => Promise<T>,
): Promise<T> {
  return inTransaction(ctx.db, async (trx) => {
    const { catalog, standing } = await catalogFor({ ...ctx, db: trx }, key, perm, true);
    const rev = await loadCatalogRevision(trx, catalog, n, true);
    return fn({ trx, catalog, standing, rev });
  });
}

async function auditCatalogRevision(
  ctx: ServiceContext,
  w: CatalogRevisionWrite,
  action: string,
  before: unknown,
  after: unknown,
): Promise<void> {
  await appendAudit(w.trx, ctx.actor, {
    projectId: null,
    action,
    objectType: 'catalog_revision',
    objectId: catalogRevisionObjectId(w.catalog.key, w.rev.number),
    before,
    after,
    requestId: ctx.requestId,
  });
}

/** Applies edits to a draft (If-Match). Audited with the edits and the per-item before/after. */
export async function editCatalogRevision(
  ctx: ServiceContext,
  key: string,
  n: number,
  edits: CatalogEditInput[],
  expectedVersion: number | undefined,
): Promise<CatalogRevisionView> {
  const parsed = parseInput(catalogEditsSchema, edits);
  return withCatalogRevision(ctx, key, n, 'catalog.read', async (w) => {
    assertDraftEditor(ctx.actor, w.standing, w.catalog, w.rev);
    assertCatalogStatus(w.catalog, w.rev, 'draft', 'edit');
    checkVersion(w.rev.version, expectedVersion, revLabel(key, n));
    const before = await loadCatalogContent(w.trx, w.rev);
    const after = applyCatalogEdits(before, parsed);
    await writeCatalogContent(w.trx, w.rev.id, before, after);
    const updated = await w.trx
      .updateTable('catalog_revisions')
      .set({ metadata: JSON.stringify(after.metadata), version: w.rev.version + 1 })
      .where('id', '=', w.rev.id)
      .returningAll()
      .executeTakeFirstOrThrow();
    const sBefore = await revisionSummary(w.trx, w.catalog, w.rev);
    const sAfter = await revisionSummary(w.trx, w.catalog, updated);
    await auditCatalogRevision(ctx, w, 'catalog.revision_edited', sBefore, {
      ...sAfter,
      edits: parsed,
      changes: diffCatalogContent(before, after),
      ...(canonicalJson(before.metadata) !== canonicalJson(after.metadata) && {
        metadata: { before: before.metadata, after: after.metadata },
      }),
    });
    return buildCatalogRevisionView(w.trx, w.catalog, updated);
  });
}

/** Draft → in review (request a review). Compliance managers; agents for their own drafts. */
export async function submitCatalogRevision(
  ctx: ServiceContext,
  key: string,
  n: number,
  expectedVersion: number | undefined,
): Promise<CatalogRevisionView> {
  return withCatalogRevision(ctx, key, n, 'catalog.read', async (w) => {
    assertDraftEditor(ctx.actor, w.standing, w.catalog, w.rev);
    assertCatalogStatus(w.catalog, w.rev, 'draft', 'submit');
    checkVersion(w.rev.version, expectedVersion, revLabel(key, n));
    const updated = await w.trx
      .updateTable('catalog_revisions')
      .set({
        status: 'in_review',
        submitted_at: new Date(),
        approved_by: [],
        version: w.rev.version + 1,
      })
      .where('id', '=', w.rev.id)
      .returningAll()
      .executeTakeFirstOrThrow();
    await w.trx
      .deleteFrom('catalog_revision_approvals')
      .where('revision_id', '=', w.rev.id)
      .execute();
    await auditCatalogRevision(
      ctx,
      w,
      'catalog.revision_submitted',
      await revisionSummary(w.trx, w.catalog, w.rev),
      await revisionSummary(w.trx, w.catalog, updated),
    );
    return buildCatalogRevisionView(w.trx, w.catalog, updated, { content: false });
  });
}

/** In review → draft; recorded approvals are invalidated. */
export async function withdrawCatalogRevision(
  ctx: ServiceContext,
  key: string,
  n: number,
  expectedVersion: number | undefined,
): Promise<CatalogRevisionView> {
  return withCatalogRevision(ctx, key, n, 'catalog.read', async (w) => {
    assertDraftEditor(ctx.actor, w.standing, w.catalog, w.rev);
    assertCatalogStatus(w.catalog, w.rev, 'in_review', 'withdraw');
    checkVersion(w.rev.version, expectedVersion, revLabel(key, n));
    const updated = await w.trx
      .updateTable('catalog_revisions')
      .set({ status: 'draft', submitted_at: null, approved_by: [], version: w.rev.version + 1 })
      .where('id', '=', w.rev.id)
      .returningAll()
      .executeTakeFirstOrThrow();
    await w.trx
      .deleteFrom('catalog_revision_approvals')
      .where('revision_id', '=', w.rev.id)
      .execute();
    await auditCatalogRevision(
      ctx,
      w,
      'catalog.revision_withdrawn',
      await revisionSummary(w.trx, w.catalog, w.rev),
      await revisionSummary(w.trx, w.catalog, updated),
    );
    return buildCatalogRevisionView(w.trx, w.catalog, updated, { content: false });
  });
}

export async function rejectCatalogRevision(
  ctx: ServiceContext,
  key: string,
  n: number,
  expectedVersion: number | undefined,
): Promise<CatalogRevisionView> {
  return withCatalogRevision(ctx, key, n, 'catalog.approve', async (w) => {
    assertCatalogStatus(w.catalog, w.rev, 'in_review', 'reject');
    checkVersion(w.rev.version, expectedVersion, revLabel(key, n));
    const updated = await w.trx
      .updateTable('catalog_revisions')
      .set({ status: 'rejected', decided_at: new Date(), version: w.rev.version + 1 })
      .where('id', '=', w.rev.id)
      .returningAll()
      .executeTakeFirstOrThrow();
    await auditCatalogRevision(
      ctx,
      w,
      'catalog.revision_rejected',
      await revisionSummary(w.trx, w.catalog, w.rev),
      await revisionSummary(w.trx, w.catalog, updated),
    );
    return buildCatalogRevisionView(w.trx, w.catalog, updated, { content: false });
  });
}

/** Unresolved comment threads on a catalog revision (the approval gate, REQ-2.14). */
export async function catalogApprovalBlockers(
  db: Exec,
  revisionId: string,
): Promise<CatalogOpenPointsJson> {
  const threads = await db
    .selectFrom('comment_threads')
    .select(['id', 'anchor_kind', 'anchor_key'])
    .where('catalog_revision_id', '=', revisionId)
    .where('resolved_at', 'is', null)
    .orderBy('created_at')
    .orderBy('id')
    .execute();
  return {
    openComments: threads.map((t) => ({
      id: t.id,
      anchor: { kind: t.anchor_kind as 'catalog' | 'group' | 'control', key: t.anchor_key },
    })),
  };
}

export type CatalogApproveOptions = {
  /** Catalog solo mode only: approve despite open comments, with a reason (REQ-2.14). */
  override?: { reason: string } | undefined;
};

/**
 * Records the caller's approval (compliance managers, humans only). When the workspace's
 * required number of approvals is reached the revision becomes approved and the previous one
 * superseded; subscriptions stay pinned (AC-2.3.1). Team mode: the author may not approve.
 * Solo mode: one approval, the author may approve, open comments need an override with a
 * reason that is stored with the approval and audited (ADR-20).
 */
export async function approveCatalogRevision(
  ctx: ServiceContext,
  key: string,
  n: number,
  expectedVersion: number | undefined,
  opts: CatalogApproveOptions = {},
): Promise<CatalogRevisionView> {
  const actor = ctx.actor;
  const overrideReason =
    opts.override === undefined
      ? undefined
      : parseInput(approvalOverrideSchema, opts.override).reason;
  return withCatalogRevision(ctx, key, n, 'catalog.approve', async (w) => {
    if (actor.kind !== 'human') throw new Error('unreachable: agents cannot approve');
    if (overrideReason === '') {
      throw new DomainError(
        'VALIDATION_FAILED',
        'override.reason: a reason is required for an override.',
        {
          hint: 'Give a reason for the override, or resolve the open comments.',
          details: { issues: [{ path: 'override.reason', message: 'Required' }] },
        },
      );
    }
    const ws = await loadWorkspace(w.trx, w.catalog.workspace_id);
    const mode = ws.catalog_approval_mode;
    if (overrideReason !== undefined && mode !== 'solo') {
      throw new DomainError('VALIDATION_FAILED', 'override is only allowed in catalog solo mode.', {
        hint: 'Resolve the open comments, or let a workspace admin switch catalog approval to solo mode.',
        details: { issues: [{ path: 'override', message: 'override only in solo mode' }] },
      });
    }
    const what = revLabel(key, n);
    assertCatalogStatus(
      w.catalog,
      w.rev,
      'in_review',
      'approve',
      w.rev.status === 'draft' ? 'Submit the revision for review first.' : undefined,
    );
    checkVersion(w.rev.version, expectedVersion, what);
    if (mode === 'team' && w.rev.author_kind === 'human' && w.rev.author_user_id === actor.userId) {
      throw new DomainError('FORBIDDEN', `The author of ${what} may not approve it.`, {
        hint: 'Ask another compliance manager to approve it, or let a workspace admin switch catalog approval to solo mode.',
      });
    }
    const latest = await latestApprovedCatalogNo(w.trx, w.catalog.id);
    if (w.rev.based_on !== latest) {
      throw new DomainError(
        'BASE_OUTDATED',
        `${what} is based on ${w.rev.based_on === null ? 'no revision' : `revision ${w.rev.based_on}`}, but the latest approved revision is ${latest ?? 'none'}.`,
        {
          hint: `Create a new draft from the latest approved revision${latest === null ? '' : ` (${latest})`} and carry the changes over.`,
        },
      );
    }
    const mine = await w.trx
      .selectFrom('catalog_revision_approvals')
      .select('user_id')
      .where('revision_id', '=', w.rev.id)
      .where('user_id', '=', actor.userId)
      .executeTakeFirst();
    if (mine) {
      throw new DomainError('CONFLICT', `${actor.displayName} has already approved ${what}.`, {
        hint: 'Each person approves once; another compliance manager adds the next approval.',
      });
    }
    const blockers = await catalogApprovalBlockers(w.trx, w.rev.id);
    const blocked = blockers.openComments.length > 0;
    if (blocked && overrideReason === undefined) {
      const list = blockers.openComments.map((c) => `${c.id} (at ${c.anchor.key})`).join(', ');
      throw new DomainError(
        'APPROVAL_BLOCKED',
        `${what} cannot be approved${mode === 'solo' ? ' without override' : ''}: unresolved comment${blockers.openComments.length > 1 ? 's' : ''} ${list}.`,
        mode === 'solo'
          ? {
              hint: 'Solo mode: override with a reason (override.reason) or resolve the open comments, then approve again.',
              details: {
                ...blockers,
                blockingQuestions: [],
                catalog: key,
                solo: true,
                overrideAllowed: true,
              },
            }
          : {
              hint: 'Resolve the open comment threads, then approve again.',
              details: { ...blockers, blockingQuestions: [], catalog: key },
            },
      );
    }
    const override = blocked ? { reason: overrideReason!, openPoints: blockers } : null;
    const now = new Date();
    await w.trx
      .insertInto('catalog_revision_approvals')
      .values({
        revision_id: w.rev.id,
        user_id: actor.userId,
        approved_at: now,
        override: override !== null,
        override_reason: override?.reason ?? null,
        open_points: override ? JSON.stringify(override.openPoints) : null,
        via_chat: actor.onBehalf ? JSON.stringify(actor.onBehalf) : null,
      })
      .execute();
    const approvedBy = [...w.rev.approved_by, actor.displayName];
    const count = await w.trx
      .selectFrom('catalog_revision_approvals')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .where('revision_id', '=', w.rev.id)
      .executeTakeFirstOrThrow();
    const approvals = Number(count.n);
    const requiredApprovals = effectiveCatalogRequiredApprovals(ws);
    const complete = approvals >= requiredApprovals;
    let superseded: number | null = null;
    if (complete && latest !== null) {
      const prev = await loadCatalogRevision(w.trx, w.catalog, latest, true);
      await w.trx
        .updateTable('catalog_revisions')
        .set({ status: 'superseded', version: prev.version + 1 })
        .where('id', '=', prev.id)
        .execute();
      superseded = latest;
    }
    const updated = await w.trx
      .updateTable('catalog_revisions')
      .set({
        approved_by: approvedBy,
        version: w.rev.version + 1,
        ...(complete && { status: 'approved' as const, approved_at: now, decided_at: now }),
      })
      .where('id', '=', w.rev.id)
      .returningAll()
      .executeTakeFirstOrThrow();
    await auditCatalogRevision(
      ctx,
      w,
      complete ? 'catalog.revision_approved' : 'catalog.approval_added',
      await revisionSummary(w.trx, w.catalog, w.rev),
      {
        ...(await revisionSummary(w.trx, w.catalog, updated)),
        approvals,
        requiredApprovals,
        approvalMode: mode,
        supersededRevision: superseded,
        ...(override && { override }),
      },
    );
    // "Upgrade available" for every subscribed project; subscriptions stay pinned (AC-2.3.1).
    if (complete) {
      for (const p of await subscribedProjects(w.trx, w.catalog.id)) {
        await emitProjectEvent(w.trx, actor, {
          projectId: p.projectId,
          projectKey: p.projectKey,
          type: 'catalog.revision.approved',
          data: {
            catalog: key,
            revision: n,
            supersededRevision: superseded,
            subscribedRevision: p.revision,
          },
        });
      }
    }
    return buildCatalogRevisionView(w.trx, w.catalog, updated, { content: false, workspace: ws });
  });
}

/** Structured diff between two revisions of a catalog (controls by ID, then `altId`). */
export async function diffCatalogRevisions(
  ctx: ServiceContext,
  key: string,
  from: number,
  to: number,
): Promise<CatalogDiff> {
  const { catalog } = await catalogFor(ctx, key, 'catalog.read');
  const a = await loadCatalogContent(ctx.db, await loadCatalogRevision(ctx.db, catalog, from));
  const b = await loadCatalogContent(ctx.db, await loadCatalogRevision(ctx.db, catalog, to));
  return { catalog: key, from, to, ...diffCatalogContent(a, b) };
}

/**
 * One control with its catalog revision, source and licence (default: latest approved). With
 * `project`: the subscribed revision by default, plus the project's applicability, coverage,
 * mapped requirements and open proposals (AC-2.4.2); subscribed controls need only the project
 * scope.
 */
export async function getControl(
  ctx: ServiceContext,
  key: string,
  controlId: string,
  opts: { revision?: CatalogRevisionSelector | undefined; project?: string | undefined } = {},
): Promise<ControlView> {
  if (opts.project !== undefined) {
    return getProjectControl(ctx, opts.project, key, controlId, opts.revision, (rev) =>
      controlOf(ctx, key, controlId, rev),
    );
  }
  const { catalog } = await catalogFor(ctx, key, 'catalog.read');
  return readControl(ctx, catalog, key, controlId, opts.revision ?? 'approved');
}

/** Reads a control without a permission check (callers checked catalog or project access). */
async function controlOf(
  ctx: ServiceContext,
  key: string,
  controlId: string,
  revision: CatalogRevisionSelector,
): Promise<ControlView> {
  const ws = await workspaceIdOf(ctx.db, ctx.actor);
  return readControl(ctx, await loadCatalogRow(ctx.db, ws, key), key, controlId, revision);
}

async function readControl(
  ctx: ServiceContext,
  catalog: CatalogRow,
  key: string,
  controlId: string,
  revision: CatalogRevisionSelector,
): Promise<ControlView> {
  const r = await selectCatalogRevision(ctx.db, catalog, revision);
  const row = await ctx.db
    .selectFrom('catalog_controls')
    .select('control_id')
    .where('revision_id', '=', r.id)
    .where('control_id', '=', controlId)
    .executeTakeFirst();
  if (!row) {
    throw new DomainError(
      'NOT_FOUND',
      `Control ${controlId} not found in ${revLabel(key, r.number)}`,
      { hint: 'Control IDs are case-sensitive; list the controls of the revision for valid IDs.' },
    );
  }
  const content = await loadCatalogContent(ctx.db, r);
  const control = content.controls.find((x) => x.id === controlId)!;
  const groups = new Map(content.groups.map((g) => [g.id, g]));
  const controls = new Map(content.controls.map((x) => [x.id, x]));
  const groupPath: { id: string; title: string }[] = [];
  for (let g = control.groupId ? groups.get(control.groupId) : undefined; g;) {
    groupPath.unshift({ id: g.id, title: g.title });
    g = g.parentId ? groups.get(g.parentId) : undefined;
  }
  const parents: ControlView['parents'] = [];
  for (let p = control.parentControlId ? controls.get(control.parentControlId) : undefined; p;) {
    parents.unshift({ id: p.id, label: p.label, title: p.title });
    p = p.parentControlId ? controls.get(p.parentControlId) : undefined;
  }
  return {
    catalog: key,
    revision: r.number,
    revisionStatus: r.status,
    source: catalog.source,
    control,
    groups: groupPath,
    parents,
    children: content.controls
      .filter((x) => x.parentControlId === control.id)
      .sort((a, b) => a.order - b.order)
      .map((x) => x.id),
  };
}

/** The document form of a revision (for exports, ADR-24). */
export async function getCatalogDocument(
  ctx: ServiceContext,
  key: string,
  revision: CatalogRevisionSelector = 'approved',
) {
  const { catalog } = await catalogFor(ctx, key, 'catalog.read');
  const r = await selectCatalogRevision(ctx.db, catalog, revision);
  return {
    catalog,
    revision: r,
    document: catalogContentToDocument(await loadCatalogContent(ctx.db, r)),
  };
}

/**
 * Audit history of a catalog (catalog, revisions, comments), oldest first. Compliance managers
 * and workspace admins.
 */
export async function getCatalogHistory(
  ctx: ServiceContext,
  key: string,
): Promise<AuditEntryView[]> {
  const { catalog, standing } = await catalogFor(ctx, key, 'catalog.read');
  const admin = ctx.actor.kind === 'human' && ctx.actor.isWorkspaceAdmin;
  if (!standing.complianceManager && !admin) {
    throw new DomainError('FORBIDDEN', `Only compliance managers can read the history of ${key}.`, {
      hint: 'Ask a compliance manager or a workspace admin.',
    });
  }
  const id = catalogObjectId(catalog.key);
  const rows = await ctx.db
    .selectFrom('audit_log as l')
    .leftJoin('projects as p', 'p.id', 'l.project_id')
    .selectAll('l')
    .select('p.key as project_key')
    .where('l.project_id', 'is', null)
    .where((eb) => eb.or([eb('l.object_id', '=', id), eb('l.object_id', 'like', `${id}/%`)]))
    .orderBy('l.id')
    .execute();
  return (await revealAuditRows(ctx.db, rows)).map(toAuditEntryView);
}

// ---------------------------------------------------------------------------------------------
// Agent catalog scopes (REQ-2.16)

/** Catalog scopes of agents (for agent views and `GET /me`). */
export async function agentCatalogScopes(
  db: Exec,
  agentIds: string[],
): Promise<Map<string, AgentCatalogScopeView[]>> {
  const out = new Map<string, AgentCatalogScopeView[]>();
  if (!agentIds.length) return out;
  const rows = await db
    .selectFrom('agent_catalog_scopes as s')
    .leftJoin('catalogs as c', 'c.id', 's.catalog_id')
    .select(['s.agent_id', 's.scope', 'c.key'])
    .where('s.agent_id', 'in', agentIds)
    .orderBy(sql`c.key nulls first`)
    .execute();
  for (const r of rows) {
    const list = out.get(r.agent_id) ?? [];
    list.push({ catalog: r.key, scope: r.scope });
    out.set(r.agent_id, list);
  }
  return out;
}

/**
 * Sets (`scope`) or removes (`null`) the catalog scope of an agent for one catalog or, with
 * `catalogKey` null, for all catalogs. Compliance managers only; audited `agent.catalog_scope_set`.
 */
export async function setAgentCatalogScope(
  ctx: ServiceContext,
  agentId: string,
  catalogKey: string | null,
  scope: AgentScope | null,
): Promise<AgentCatalogScopeChange> {
  if (scope !== null) parseInput(agentCatalogScopeSchema, { catalog: catalogKey, scope });
  if (ctx.actor.kind !== 'human') {
    throw new DomainError('FORBIDDEN', 'Agents cannot change agent catalog scopes.', {
      hint: 'Catalog scopes are granted by compliance managers.',
    });
  }
  return inTransaction(ctx.db, async (trx) => {
    const tctx = { ...ctx, db: trx };
    const ws = await workspaceIdOf(trx, ctx.actor);
    const catalog = catalogKey === null ? null : await loadCatalogRow(trx, ws, catalogKey);
    await assertCatalogPermission(tctx, 'catalog.manage_scopes', catalog);
    const agent = UUID.test(agentId)
      ? await trx
          .selectFrom('agents')
          .selectAll()
          .where('id', '=', agentId)
          .where('workspace_id', '=', ws)
          .forUpdate()
          .executeTakeFirst()
      : undefined;
    if (!agent) throw new DomainError('NOT_FOUND', `Agent ${agentId} not found`);
    if (scope !== null && agent.disabled_at) {
      throw new DomainError('INVALID_TRANSITION', `Agent ${agent.name} is disabled.`, {
        hint: 'Create a new agent instead; disabled agents stay disabled.',
      });
    }
    const current = await trx
      .selectFrom('agent_catalog_scopes')
      .select('scope')
      .where('agent_id', '=', agent.id)
      .where((eb) =>
        catalog === null ? eb('catalog_id', 'is', null) : eb('catalog_id', '=', catalog.id),
      )
      .executeTakeFirst();
    const before = current?.scope ?? null;
    const result = { agent: agent.id, catalog: catalog?.key ?? null, scope };
    if (before === scope) return result;
    await trx
      .deleteFrom('agent_catalog_scopes')
      .where('agent_id', '=', agent.id)
      .where((eb) =>
        catalog === null ? eb('catalog_id', 'is', null) : eb('catalog_id', '=', catalog.id),
      )
      .execute();
    if (scope !== null) {
      await trx
        .insertInto('agent_catalog_scopes')
        .values({ agent_id: agent.id, catalog_id: catalog?.id ?? null, scope })
        .execute();
    }
    await appendAudit(trx, ctx.actor, {
      projectId: null,
      action: 'agent.catalog_scope_set',
      objectType: 'agent_catalog_scope',
      objectId: `${catalog ? catalogObjectId(catalog.key) : 'CATALOG/*'}/agents/${agent.id}`,
      before: before === null ? null : { ...result, scope: before },
      after: scope === null ? null : result,
      requestId: ctx.requestId,
    });
    return result;
  });
}
