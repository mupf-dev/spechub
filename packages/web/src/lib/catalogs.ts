import { ApiError } from '../api/client';
import type {
  CatalogAnchor,
  CatalogAnchorKind,
  CatalogApprovalMode,
  CatalogCommentThreadView,
  CatalogCommentView,
  CatalogControl,
  CatalogEdit,
  CatalogGroup,
  CatalogProp,
  CatalogRevisionSummary,
  CatalogRevisionView,
  CatalogSource,
  WhoAmI,
} from '../api/catalog-types';
import type { AgentCatalogScope, AgentScope, Me } from '../api/types';

/**
 * Pure helpers of the catalog area (SPEC-2, docs/contracts/phase7.md): permissions mirrored
 * from the server (`canCatalog` in permissions.ts), the group/control tree, filters, draft
 * edits, comment anchors and paths.
 */

// ---------------------------------------------------------------------------------------------
// Permissions (mirror of packages/core/src/permissions.ts, `canCatalog`)

/**
 * Workspace role compliance_manager from `GET /api/v1/me`. A workspace admin is NOT
 * automatically a compliance manager (ADR-17), unlike project.admin in projects.
 */
export const isComplianceManager = (who: Pick<WhoAmI, 'workspaceRoles'> | null | undefined) =>
  !!who?.workspaceRoles?.includes('compliance_manager');

/**
 * Whether the signed-in human may approve this revision: compliance manager, revision in
 * review, not yet approved by them, and in team mode not its author.
 */
export function canApproveCatalog(
  rev: Pick<CatalogRevisionView, 'status' | 'authorKind' | 'authorId' | 'approvals'>,
  meId: string | undefined,
  complianceManager: boolean,
  mode: CatalogApprovalMode,
): boolean {
  return complianceManager && rev.status === 'in_review' && approveHint(rev, meId, mode) === null;
}

/** Why a compliance manager cannot approve (`author` in team mode, `already` approved). */
export function approveHint(
  rev: Pick<CatalogRevisionView, 'authorKind' | 'authorId' | 'approvals'>,
  meId: string | undefined,
  mode: CatalogApprovalMode,
): 'author' | 'already' | null {
  if (!meId) return null;
  if (rev.approvals.some((a) => a.userId === meId)) return 'already';
  if (mode === 'team' && rev.authorKind === 'human' && rev.authorId === meId) return 'author';
  return null;
}

/** Edit own comment while the thread is open (humans: by user id). */
export const canEditCatalogComment = (
  c: Pick<CatalogCommentView, 'authorKind' | 'authorId'>,
  th: Pick<CatalogCommentThreadView, 'resolved'>,
  meId: string | undefined,
) => !th.resolved && !!meId && c.authorKind === 'human' && c.authorId === meId;

/** Resolve/reopen: author of the first comment, the revision author or a compliance manager. */
export function canResolveCatalogThread(
  th: CatalogCommentThreadView,
  meId: string | undefined,
  complianceManager: boolean,
  rev: Pick<CatalogRevisionSummary, 'authorKind' | 'authorId'>,
): boolean {
  if (complianceManager) return true;
  if (!meId) return false;
  const root = th.comments.find((c) => c.parentId === null) ?? th.comments[0];
  const mine = (kind: string, id: string | null) => kind === 'human' && id === meId;
  return (!!root && mine(root.authorKind, root.authorId)) || mine(rev.authorKind, rev.authorId);
}

/**
 * Who sees the "Arbeitsbereich" admin page: workspace admins (roles, settings) and compliance
 * managers (agent catalog scopes).
 */
export const mayOpenWorkspace = (me: Pick<Me, 'isWorkspaceAdmin'> | undefined, cm: boolean) =>
  !!me?.isWorkspaceAdmin || cm;

// ---------------------------------------------------------------------------------------------
// Keys, IDs, paths

const CATALOG_KEY = /^[A-Z][A-Z0-9]{1,11}$/;
const ITEM_ID = /^[\p{L}_][\p{L}\p{N}._-]*$/u;

/** Catalog key: 2–12 characters A–Z/0–9, starting with a letter (same rule as the server). */
export const validCatalogKey = (k: string) => CATALOG_KEY.test(k);
/** Group/control ID (OSCAL token): `ac-2.1`, `Art.13`, `A.8.24`, max. 100 characters. */
export const validItemId = (id: string) => id.length <= 100 && ITEM_ID.test(id);

const enc = encodeURIComponent;
export const catalogsPath = () => '/catalogs';
export function catalogPath(
  catalog: string,
  opts: { revision?: number | null; control?: string | null } = {},
): string {
  const q = new URLSearchParams();
  if (opts.revision != null) q.set('revision', String(opts.revision));
  if (opts.control) q.set('control', opts.control);
  const qs = q.toString();
  return `/catalogs/${enc(catalog)}${qs ? `?${qs}` : ''}`;
}
export const catalogDiffPath = (catalog: string, from: number, to: number) =>
  `/catalogs/${enc(catalog)}/diff?from=${from}&to=${to}`;
export const catalogHistoryPath = (catalog: string) => `/catalogs/${enc(catalog)}/history`;

/** Newest draft or in-review revision newer than `n` (the "in Arbeit" link). */
export function newerOpenRevision(
  revisions: Pick<CatalogRevisionSummary, 'number' | 'status'>[] | undefined,
  n: number,
) {
  return (revisions ?? [])
    .filter((x) => x.number > n && (x.status === 'draft' || x.status === 'in_review'))
    .sort((a, b) => b.number - a.number)[0];
}

/** Open draft or review of a catalog (a new draft is refused while one exists). */
export const openRevision = (revisions: Pick<CatalogRevisionSummary, 'status' | 'number'>[]) =>
  revisions
    .filter((x) => x.status === 'draft' || x.status === 'in_review')
    .sort((a, b) => b.number - a.number)[0];

// ---------------------------------------------------------------------------------------------
// Source and licence (ADR-19)

export type SourceNotice = {
  publisher: string;
  edition: string;
  publishedAt: string | null;
  url: string | null;
  licence: string;
  attribution: string;
  textRestricted: boolean;
};

/** The licence/source notice to show, or null when the source carries nothing to show. */
export function sourceNotice(s: CatalogSource | null | undefined): SourceNotice | null {
  if (!s) return null;
  const n: SourceNotice = {
    publisher: s.publisher.trim(),
    edition: s.edition.trim(),
    publishedAt: s.publishedAt?.trim() || null,
    url: s.url?.trim() || null,
    licence: s.licence.trim(),
    attribution: s.attribution.trim(),
    textRestricted: s.textRestricted,
  };
  const any = n.publisher || n.edition || n.publishedAt || n.url || n.licence || n.attribution;
  return any || n.textRestricted ? n : null;
}

/** Only http(s) links are rendered as links (the server allows both). */
export const safeHref = (url: string | null | undefined) =>
  url && /^https?:\/\//i.test(url) ? url : null;

// ---------------------------------------------------------------------------------------------
// Tree

export type TreeNode =
  | { kind: 'group'; id: string; group: CatalogGroup; children: TreeNode[] }
  | { kind: 'control'; id: string; control: CatalogControl; children: TreeNode[] };

const byOrder = <T extends { order: number }>(a: T, b: T) => a.order - b.order;

/**
 * Nested tree from the flat lists of a revision: per group its sub-groups, then its top-level
 * controls; per control its enhancements. Siblings by `order`. Items whose parent is missing
 * are shown at the top level, so nothing gets lost.
 */
export function buildCatalogTree(groups: CatalogGroup[], controls: CatalogControl[]): TreeNode[] {
  const groupIds = new Set(groups.map((g) => g.id));
  const controlIds = new Set(controls.map((c) => c.id));
  const subGroups = new Map<string | null, CatalogGroup[]>();
  for (const g of groups) {
    const p = g.parentId && groupIds.has(g.parentId) && g.parentId !== g.id ? g.parentId : null;
    subGroups.set(p, [...(subGroups.get(p) ?? []), g]);
  }
  const inGroup = new Map<string | null, CatalogControl[]>();
  const underControl = new Map<string, CatalogControl[]>();
  for (const c of controls) {
    if (c.parentControlId && controlIds.has(c.parentControlId) && c.parentControlId !== c.id) {
      underControl.set(c.parentControlId, [...(underControl.get(c.parentControlId) ?? []), c]);
    } else {
      const g = c.groupId && groupIds.has(c.groupId) ? c.groupId : null;
      inGroup.set(g, [...(inGroup.get(g) ?? []), c]);
    }
  }
  const seen = new Set<string>();
  const controlNode = (c: CatalogControl): TreeNode => {
    seen.add(c.id);
    return {
      kind: 'control',
      id: c.id,
      control: c,
      children: [...(underControl.get(c.id) ?? [])]
        .sort(byOrder)
        .filter((x) => !seen.has(x.id))
        .map(controlNode),
    };
  };
  const groupNode = (g: CatalogGroup): TreeNode => {
    seen.add(g.id);
    return {
      kind: 'group',
      id: g.id,
      group: g,
      children: [
        ...[...(subGroups.get(g.id) ?? [])]
          .sort(byOrder)
          .filter((x) => !seen.has(x.id))
          .map(groupNode),
        ...[...(inGroup.get(g.id) ?? [])].sort(byOrder).map(controlNode),
      ],
    };
  };
  return [
    ...[...(subGroups.get(null) ?? [])].sort(byOrder).map(groupNode),
    ...[...(inGroup.get(null) ?? [])].sort(byOrder).map(controlNode),
  ];
}

export type TreeFilter = {
  /** Free text over ID, label, title and statement (case-insensitive). */
  query?: string;
  /** Withdrawn controls are hidden by default (UI contract). */
  showWithdrawn?: boolean;
  /** Property filter, e.g. `{ name: 'sec_level', value: 'basic' }`. */
  prop?: { name: string; value: string } | null;
};

const norm = (s: string | null | undefined) => (s ?? '').toLocaleLowerCase();

function controlMatches(c: CatalogControl, f: TreeFilter): boolean {
  if (f.prop && !c.props.some((p) => p.name === f.prop!.name && p.value === f.prop!.value))
    return false;
  const q = norm(f.query?.trim());
  if (!q) return true;
  return [c.id, c.label, c.title, c.statement].some((x) => norm(x).includes(q));
}

/** Whether a filter narrows the tree (then empty groups are dropped). */
export const isFiltering = (f: TreeFilter) => !!f.query?.trim() || !!f.prop;

/**
 * Applies the filter: withdrawn controls (and their enhancements) are hidden unless
 * `showWithdrawn`; with a query or property filter a control stays when it or one of its
 * enhancements matches, and only groups containing matches stay.
 */
export function filterTree(nodes: TreeNode[], f: TreeFilter): TreeNode[] {
  const narrowing = isFiltering(f);
  const walk = (list: TreeNode[]): TreeNode[] =>
    list.flatMap((n): TreeNode[] => {
      if (n.kind === 'control') {
        if (n.control.withdrawn && !f.showWithdrawn) return [];
        const children = walk(n.children);
        if (!narrowing || controlMatches(n.control, f) || children.length > 0)
          return [{ ...n, children }];
        return [];
      }
      const children = walk(n.children);
      if (narrowing && children.length === 0) return [];
      return [{ ...n, children }];
    });
  return walk(nodes);
}

/** Number of controls in a (filtered) tree. */
export function countControls(nodes: TreeNode[]): number {
  return nodes.reduce(
    (sum, n) => sum + (n.kind === 'control' ? 1 : 0) + countControls(n.children),
    0,
  );
}

/** Group IDs on the way to a control (to open the tree there). */
export function pathToControl(nodes: TreeNode[], id: string): string[] | null {
  for (const n of nodes) {
    if (n.id === id && n.kind === 'control') return [];
    const sub = pathToControl(n.children, id);
    if (sub) return [n.id, ...sub];
  }
  return null;
}

/** OSCAL bookkeeping props that are not useful as filters. */
const NO_FILTER_PROPS = new Set(['label', 'sort-id', 'alt-identifier', 'alt-label']);
const MAX_FILTER_VALUES = 12;

/**
 * Property filters offered over the controls (e.g. `sec_level`): names with 1–12 distinct
 * values, sorted by name; values sorted.
 */
export function propFilters(controls: CatalogControl[]): { name: string; values: string[] }[] {
  const m = new Map<string, Set<string>>();
  for (const c of controls)
    for (const p of c.props) {
      if (NO_FILTER_PROPS.has(p.name) || !p.value) continue;
      const set = m.get(p.name) ?? new Set<string>();
      set.add(p.value);
      m.set(p.name, set);
    }
  return [...m.entries()]
    .filter(([, v]) => v.size <= MAX_FILTER_VALUES)
    .map(([name, v]) => ({ name, values: [...v].sort((a, b) => a.localeCompare(b)) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** `name=value` per line ↔ props (editor of a control's properties). */
export const propsToText = (props: CatalogProp[]) =>
  props.map((p) => `${p.name}=${p.value}`).join('\n');
export function textToProps(text: string): CatalogProp[] | null {
  const out: CatalogProp[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const i = line.indexOf('=');
    if (i <= 0) return null;
    out.push({ name: line.slice(0, i).trim(), value: line.slice(i + 1).trim() });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Draft edits (catalogEditsSchema)

export type ControlForm = {
  label: string;
  title: string;
  statement: string;
  guidance: string;
  withdrawn: boolean;
  propsText: string;
  /** Group of a top-level control; `''` = no group. Enhancements keep their parent. */
  groupId: string;
};

export const controlForm = (c: CatalogControl): ControlForm => ({
  label: c.label ?? '',
  title: c.title,
  statement: c.statement,
  guidance: c.guidance,
  withdrawn: c.withdrawn,
  propsText: propsToText(c.props),
  groupId: c.groupId ?? '',
});

const sameProps = (a: CatalogProp[], b: CatalogProp[]) =>
  a.length === b.length && a.every((p, i) => p.name === b[i]!.name && p.value === b[i]!.value);

/**
 * Edits that turn `c` into the form values: one `update_control` with the changed fields and,
 * for a top-level control whose group changed, a `move_control`. Empty when nothing changed;
 * null when the properties cannot be parsed.
 */
export function controlEdits(c: CatalogControl, f: ControlForm): CatalogEdit[] | null {
  const props = textToProps(f.propsText);
  if (!props) return null;
  const upd: Extract<CatalogEdit, { op: 'update_control' }> = { op: 'update_control', id: c.id };
  const label = f.label.trim() || null;
  if (label !== (c.label ?? null)) upd.label = label;
  if (f.title.trim() !== c.title) upd.title = f.title.trim();
  if (f.statement !== c.statement) upd.statement = f.statement;
  if (f.guidance !== c.guidance) upd.guidance = f.guidance;
  if (f.withdrawn !== c.withdrawn) upd.withdrawn = f.withdrawn;
  if (!sameProps(props, c.props)) upd.props = props;
  const edits: CatalogEdit[] = Object.keys(upd).length > 2 ? [upd] : [];
  const group = f.groupId || null;
  if (!c.parentControlId && group !== (c.groupId ?? null))
    edits.push({ op: 'move_control', id: c.id, groupId: group });
  return edits;
}

export type NewControl = {
  id: string;
  label: string;
  title: string;
  statement: string;
  groupId: string | null;
  parentControlId: string | null;
};

export const addControlEdit = (n: NewControl): CatalogEdit => ({
  op: 'add_control',
  id: n.id.trim(),
  ...(n.parentControlId ? { parentControlId: n.parentControlId } : { groupId: n.groupId ?? null }),
  label: n.label.trim() || null,
  title: n.title.trim(),
  statement: n.statement,
});

export const addGroupEdit = (n: {
  id: string;
  title: string;
  parentId: string | null;
}): CatalogEdit => ({
  op: 'add_group',
  id: n.id.trim(),
  parentId: n.parentId,
  title: n.title.trim(),
});

/** `update_group` with the changed fields, or null when unchanged. */
export function groupEdit(g: CatalogGroup, title: string, cls: string): CatalogEdit | null {
  const e: Extract<CatalogEdit, { op: 'update_group' }> = { op: 'update_group', id: g.id };
  if (title.trim() !== g.title) e.title = title.trim();
  const c = cls.trim() || null;
  if (c !== (g.class ?? null)) e.class = c;
  return Object.keys(e).length > 2 ? e : null;
}

/** IDs in use in a revision (groups and controls share one ID space per revision). */
export const usedIds = (rev: Pick<CatalogRevisionView, 'groups' | 'controls'>) =>
  new Set([...rev.groups.map((g) => g.id), ...rev.controls.map((c) => c.id)]);

/** Groups with indentation by depth (for selects), in tree order. */
export function groupOptions(groups: CatalogGroup[]): { id: string; label: string }[] {
  const tree = buildCatalogTree(groups, []);
  const out: { id: string; label: string }[] = [];
  const walk = (ns: TreeNode[], depth: number) => {
    for (const n of ns)
      if (n.kind === 'group') {
        out.push({ id: n.id, label: `${'  '.repeat(depth)}${n.id} – ${n.group.title}` });
        walk(n.children, depth + 1);
      }
  };
  walk(tree, 0);
  return out;
}

// ---------------------------------------------------------------------------------------------
// Comment anchors

const ANCHOR_KINDS: CatalogAnchorKind[] = ['catalog', 'group', 'control'];
export const CATALOG_ANCHOR: CatalogAnchor = { kind: 'catalog', key: '' };

/** Stable key of an anchor (`control:ac-2`); the catalog anchor ignores its key. */
export const catalogAnchorKey = (a: CatalogAnchor) =>
  a.kind === 'catalog' ? 'catalog' : `${a.kind}:${a.key}`;
export const catalogAnchorDomId = (a: CatalogAnchor) =>
  a.kind === 'catalog' ? 'cat-anchor-catalog' : `cat-${a.kind}-${a.key}`;

export function groupCatalogThreads(threads: CatalogCommentThreadView[]) {
  const m = new Map<string, CatalogCommentThreadView[]>();
  for (const th of threads) {
    const k = catalogAnchorKey(th.anchor);
    m.set(k, [...(m.get(k) ?? []), th]);
  }
  return m;
}

/** Open comment threads from an `APPROVAL_BLOCKED` problem of a catalog approval. */
export function catalogGateReasons(
  err: unknown,
): { openComments: { id: string; anchor: CatalogAnchor | null }[] } | null {
  if (!(err instanceof ApiError) || err.problem.code !== 'APPROVAL_BLOCKED') return null;
  const d = (err.problem.details ?? {}) as { openComments?: unknown };
  const list = Array.isArray(d.openComments) ? d.openComments : [];
  return {
    openComments: list.flatMap((x: unknown) => {
      if (!x || typeof x !== 'object') return [];
      const { id, anchor } = x as { id?: unknown; anchor?: unknown };
      if (typeof id !== 'string') return [];
      const a = anchor as { kind?: unknown; key?: unknown } | undefined;
      const ok = !!a && ANCHOR_KINDS.includes(a.kind as CatalogAnchorKind);
      return [
        {
          id,
          anchor: ok
            ? { kind: a.kind as CatalogAnchorKind, key: typeof a.key === 'string' ? a.key : '' }
            : null,
        },
      ];
    }),
  };
}

/** Override allowed for a blocked catalog approval: catalog solo mode. */
export function catalogOverrideAllowed(err: unknown, mode: CatalogApprovalMode): boolean {
  if (!(err instanceof ApiError) || err.problem.code !== 'APPROVAL_BLOCKED') return false;
  const d = (err.problem.details ?? {}) as { overrideAllowed?: unknown };
  return d.overrideAllowed === true || mode === 'solo';
}

// ---------------------------------------------------------------------------------------------
// Agent catalog scopes

/** Scope of an agent for a catalog: the catalog's own entry, else the all-catalogs entry. */
export function effectiveCatalogScope(
  scopes: AgentCatalogScope[],
  catalog: string,
): AgentScope | null {
  return (
    scopes.find((s) => s.catalog === catalog)?.scope ??
    scopes.find((s) => s.catalog === null)?.scope ??
    null
  );
}

/** All-catalogs entry first, then by catalog key. */
export const sortCatalogScopes = (scopes: AgentCatalogScope[]) =>
  [...scopes].sort((a, b) =>
    a.catalog === b.catalog
      ? 0
      : a.catalog === null
        ? -1
        : b.catalog === null
          ? 1
          : a.catalog.localeCompare(b.catalog),
  );
