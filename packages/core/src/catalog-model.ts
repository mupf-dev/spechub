import type { z } from 'zod';
import type {
  catalogDocumentSchema,
  catalogEditSchema,
  ControlDocInput,
  GroupDocInput,
} from './catalog-schemas.ts';
import type { CatalogLinkJson, CatalogMetadataJson, CatalogPropJson } from './db/types.ts';
import { DomainError, validation } from './errors.ts';

/**
 * Catalog content (SPEC-2, ADR-24) in two shapes: the flat form stored per revision (groups and
 * controls with parent references and an order among siblings) and the nested,
 * OSCAL-independent interchange form `CatalogDocument` used by import/export. Pure functions:
 * conversion, edits (`catalogEditsSchema`) and the catalog diff.
 */
export type CatalogProp = CatalogPropJson;
export type CatalogLink = CatalogLinkJson;
export type CatalogMetadata = CatalogMetadataJson;

export type CatalogGroup = {
  id: string;
  parentId: string | null;
  class: string | null;
  title: string;
  /** Position among the siblings (same parent group). */
  order: number;
  /** Opaque OSCAL fields of the group (ADR-24); null when none. */
  extra: unknown;
};

export type CatalogControl = {
  id: string;
  /** Group of the control; nested controls carry the group of their parent. */
  groupId: string | null;
  parentControlId: string | null;
  label: string | null;
  class: string | null;
  title: string;
  statement: string;
  guidance: string;
  props: CatalogProp[];
  links: CatalogLink[];
  withdrawn: boolean;
  /** Secondary match key across editions (BSI `alt-identifier`, ADR-24). */
  altId: string | null;
  /** Position among the siblings (same parent control, or same group for top-level controls). */
  order: number;
  extra: unknown;
};

export type CatalogContent = {
  metadata: CatalogMetadata;
  /** Opaque catalog-level OSCAL fields (params, back matter, …). */
  oscalExtra: unknown;
  groups: CatalogGroup[];
  controls: CatalogControl[];
};

// Interchange shape (ADR-24): nested groups and controls.
export type ControlDoc = {
  id: string;
  class?: string | undefined;
  label?: string | undefined;
  title: string;
  statement: string;
  guidance: string;
  props: CatalogProp[];
  links: CatalogLink[];
  withdrawn: boolean;
  altId?: string | undefined;
  controls: ControlDoc[];
  extra?: unknown;
};
export type GroupDoc = {
  id: string;
  class?: string | undefined;
  title: string;
  groups: GroupDoc[];
  controls: ControlDoc[];
  extra?: unknown;
};
export type CatalogDocument = {
  metadata: CatalogMetadata;
  groups: GroupDoc[];
  controls: ControlDoc[];
  extra?: unknown;
};
export type CatalogDocumentInput = z.input<typeof catalogDocumentSchema>;
export type CatalogEdit = z.output<typeof catalogEditSchema>;
export type CatalogEditInput = z.input<typeof catalogEditSchema>;

export const emptyCatalogContent = (): CatalogContent => ({
  metadata: {},
  oscalExtra: null,
  groups: [],
  controls: [],
});

/** CONFLICT naming the ID (AC-2.1.1). */
export function duplicateIdError(id: string, existing: 'group' | 'control'): DomainError {
  return new DomainError(
    'CONFLICT',
    `ID ${id} already exists in this catalog revision (as a ${existing}).`,
    {
      hint: 'Group and control IDs are unique per revision. Choose another ID or update the existing one.',
      details: { id, existing },
    },
  );
}

const nn = (v: string | null | undefined): string | null => (v === undefined || v === '' ? null : v);
const extraOf = (v: unknown): unknown => (v === undefined ? null : v);

/** Nested document → flat content. Duplicate IDs are rejected with CONFLICT. */
export function flattenCatalogDocument(doc: {
  metadata?: CatalogMetadata | undefined;
  groups?: GroupDocInput[] | undefined;
  controls?: ControlDocInput[] | undefined;
  extra?: unknown;
}): CatalogContent {
  const out = emptyCatalogContent();
  out.metadata = doc.metadata ?? {};
  out.oscalExtra = extraOf(doc.extra);
  const seen = new Map<string, 'group' | 'control'>();
  const claim = (id: string, kind: 'group' | 'control') => {
    const existing = seen.get(id);
    if (existing) throw duplicateIdError(id, existing);
    seen.set(id, kind);
  };
  const addControls = (
    list: ControlDocInput[] | undefined,
    groupId: string | null,
    parent: string | null,
  ) => {
    (list ?? []).forEach((c, i) => {
      claim(c.id, 'control');
      out.controls.push({
        id: c.id,
        groupId,
        parentControlId: parent,
        label: nn(c.label),
        class: nn(c.class),
        title: c.title,
        statement: c.statement ?? '',
        guidance: c.guidance ?? '',
        props: (c.props ?? []) as CatalogProp[],
        links: (c.links ?? []) as CatalogLink[],
        withdrawn: c.withdrawn ?? false,
        altId: nn(c.altId),
        order: i,
        extra: extraOf(c.extra),
      });
      addControls(c.controls, groupId, c.id);
    });
  };
  const addGroups = (list: GroupDocInput[] | undefined, parent: string | null) => {
    (list ?? []).forEach((g, i) => {
      claim(g.id, 'group');
      out.groups.push({
        id: g.id,
        parentId: parent,
        class: nn(g.class),
        title: g.title,
        order: i,
        extra: extraOf(g.extra),
      });
      addControls(g.controls, g.id, null);
      addGroups(g.groups, g.id);
    });
  };
  addControls(doc.controls, null, null);
  addGroups(doc.groups, null);
  return out;
}

const byOrder = <T extends { order: number; id: string }>(a: T, b: T) =>
  a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

type Index = {
  groupsByParent: Map<string | null, CatalogGroup[]>;
  controlsByGroup: Map<string | null, CatalogControl[]>;
  controlsByParent: Map<string, CatalogControl[]>;
};

function indexContent(c: CatalogContent): Index {
  const groupsByParent = new Map<string | null, CatalogGroup[]>();
  const controlsByGroup = new Map<string | null, CatalogControl[]>();
  const controlsByParent = new Map<string, CatalogControl[]>();
  const push = <K, V>(m: Map<K, V[]>, k: K, v: V) => {
    const list = m.get(k);
    if (list) list.push(v);
    else m.set(k, [v]);
  };
  for (const g of c.groups) push(groupsByParent, g.parentId, g);
  for (const x of c.controls) {
    if (x.parentControlId !== null) push(controlsByParent, x.parentControlId, x);
    else push(controlsByGroup, x.groupId, x);
  }
  for (const m of [groupsByParent, controlsByGroup, controlsByParent]) {
    for (const list of m.values()) (list as { order: number; id: string }[]).sort(byOrder);
  }
  return { groupsByParent, controlsByGroup, controlsByParent };
}

/** Flat content → nested document (document order: top-level controls, then groups). */
export function catalogContentToDocument(c: CatalogContent): CatalogDocument {
  const ix = indexContent(c);
  const controlDoc = (x: CatalogControl): ControlDoc => ({
    id: x.id,
    ...(x.class !== null && { class: x.class }),
    ...(x.label !== null && { label: x.label }),
    title: x.title,
    statement: x.statement,
    guidance: x.guidance,
    props: x.props,
    links: x.links,
    withdrawn: x.withdrawn,
    ...(x.altId !== null && { altId: x.altId }),
    controls: (ix.controlsByParent.get(x.id) ?? []).map(controlDoc),
    ...(x.extra !== null && x.extra !== undefined && { extra: x.extra }),
  });
  const groupDoc = (g: CatalogGroup): GroupDoc => ({
    id: g.id,
    ...(g.class !== null && { class: g.class }),
    title: g.title,
    groups: (ix.groupsByParent.get(g.id) ?? []).map(groupDoc),
    controls: (ix.controlsByGroup.get(g.id) ?? []).map(controlDoc),
    ...(g.extra !== null && g.extra !== undefined && { extra: g.extra }),
  });
  return {
    metadata: c.metadata,
    groups: (ix.groupsByParent.get(null) ?? []).map(groupDoc),
    controls: (ix.controlsByGroup.get(null) ?? []).map(controlDoc),
    ...(c.oscalExtra !== null && c.oscalExtra !== undefined && { extra: c.oscalExtra }),
  };
}

/** Groups and controls in document order (depth first), e.g. for views and exports. */
export function documentOrder(c: CatalogContent): {
  groups: CatalogGroup[];
  controls: CatalogControl[];
} {
  const ix = indexContent(c);
  const groups: CatalogGroup[] = [];
  const controls: CatalogControl[] = [];
  const walkControl = (x: CatalogControl) => {
    controls.push(x);
    for (const k of ix.controlsByParent.get(x.id) ?? []) walkControl(k);
  };
  const walkGroup = (g: CatalogGroup) => {
    groups.push(g);
    for (const x of ix.controlsByGroup.get(g.id) ?? []) walkControl(x);
    for (const s of ix.groupsByParent.get(g.id) ?? []) walkGroup(s);
  };
  for (const x of ix.controlsByGroup.get(null) ?? []) walkControl(x);
  for (const g of ix.groupsByParent.get(null) ?? []) walkGroup(g);
  // Orphans cannot occur through edits; keep them visible rather than dropping data.
  const seenG = new Set(groups.map((g) => g.id));
  const seenC = new Set(controls.map((x) => x.id));
  return {
    groups: [...groups, ...c.groups.filter((g) => !seenG.has(g.id))],
    controls: [...controls, ...c.controls.filter((x) => !seenC.has(x.id))],
  };
}

// ---------------------------------------------------------------------------------------------
// Edits

function notInRevision(kind: 'Group' | 'Control', id: string, path: string): DomainError {
  return new DomainError('NOT_FOUND', `${kind} ${id} does not exist in this catalog revision.`, {
    hint: 'Check the ID against the revision the draft is based on (IDs are case-sensitive).',
    details: { issues: [{ path, message: `Unknown ${kind.toLowerCase()}` }] },
  });
}

/**
 * Applies edits in order to a copy of `base`. Errors name the edit (`edits.<i>`) and the ID:
 * duplicate IDs → CONFLICT (AC-2.1.1), unknown IDs → NOT_FOUND, structural problems →
 * VALIDATION_FAILED or CONFLICT with a hint.
 */
export function applyCatalogEdits(base: CatalogContent, edits: CatalogEdit[]): CatalogContent {
  const c: CatalogContent = {
    metadata: { ...base.metadata },
    oscalExtra: base.oscalExtra,
    groups: base.groups.map((g) => ({ ...g })),
    controls: base.controls.map((x) => ({ ...x })),
  };
  const group = (id: string) => c.groups.find((g) => g.id === id);
  const control = (id: string) => c.controls.find((x) => x.id === id);
  const assertFree = (id: string) => {
    if (group(id)) throw duplicateIdError(id, 'group');
    if (control(id)) throw duplicateIdError(id, 'control');
  };
  const nextOrder = (list: { order: number }[]) =>
    list.reduce((m, x) => Math.max(m, x.order + 1), 0);
  const siblingsOf = (groupId: string | null, parent: string | null) =>
    c.controls.filter((x) =>
      parent !== null
        ? x.parentControlId === parent
        : x.parentControlId === null && x.groupId === groupId,
    );
  const descendants = (id: string): CatalogControl[] => {
    const out: CatalogControl[] = [];
    for (const k of c.controls.filter((x) => x.parentControlId === id)) {
      out.push(k, ...descendants(k.id));
    }
    return out;
  };

  edits.forEach((e, i) => {
    const at = `edits.${i}`;
    switch (e.op) {
      case 'set_metadata': {
        const { op: _op, ...rest } = e;
        for (const [k, v] of Object.entries(rest)) {
          if (v !== undefined) (c.metadata as Record<string, unknown>)[k] = v;
        }
        return;
      }
      case 'add_group': {
        assertFree(e.id);
        const parent = e.parentId ?? null;
        if (parent !== null && !group(parent))
          throw notInRevision('Group', parent, `${at}.parentId`);
        c.groups.push({
          id: e.id,
          parentId: parent,
          class: nn(e.class),
          title: e.title,
          order: nextOrder(c.groups.filter((g) => g.parentId === parent)),
          extra: null,
        });
        return;
      }
      case 'update_group': {
        const g = group(e.id);
        if (!g) throw notInRevision('Group', e.id, `${at}.id`);
        if (e.title !== undefined) g.title = e.title;
        if (e.class !== undefined) g.class = nn(e.class);
        return;
      }
      case 'remove_group': {
        const g = group(e.id);
        if (!g) throw notInRevision('Group', e.id, `${at}.id`);
        const sub = c.groups.filter((x) => x.parentId === g.id).length;
        const ctl = c.controls.filter((x) => x.groupId === g.id).length;
        if (sub || ctl) {
          throw new DomainError(
            'CONFLICT',
            `Group ${g.id} is not empty (${ctl} control(s), ${sub} subgroup(s)).`,
            {
              hint: 'Move or remove its controls and subgroups first (move_control, remove_control, remove_group).',
              details: { id: g.id, controls: ctl, groups: sub },
            },
          );
        }
        c.groups = c.groups.filter((x) => x !== g);
        return;
      }
      case 'add_control': {
        assertFree(e.id);
        const parentId = e.parentControlId ?? null;
        let groupId = e.groupId ?? null;
        if (parentId !== null) {
          const parent = control(parentId);
          if (!parent) throw notInRevision('Control', parentId, `${at}.parentControlId`);
          if (e.groupId !== undefined && e.groupId !== null && e.groupId !== parent.groupId) {
            throw validation(`${at}: a sub-control belongs to the group of its parent.`, {
              issues: [{ path: `${at}.groupId`, message: 'Omit groupId with parentControlId' }],
            });
          }
          groupId = parent.groupId;
        } else if (groupId !== null && !group(groupId)) {
          throw notInRevision('Group', groupId, `${at}.groupId`);
        }
        c.controls.push({
          id: e.id,
          groupId,
          parentControlId: parentId,
          label: nn(e.label),
          class: nn(e.class),
          title: e.title,
          statement: e.statement,
          guidance: e.guidance,
          props: e.props as CatalogProp[],
          links: e.links as CatalogLink[],
          withdrawn: e.withdrawn,
          altId: nn(e.altId),
          order: nextOrder(siblingsOf(groupId, parentId)),
          extra: null,
        });
        return;
      }
      case 'update_control': {
        const x = control(e.id);
        if (!x) throw notInRevision('Control', e.id, `${at}.id`);
        if (e.title !== undefined) x.title = e.title;
        if (e.statement !== undefined) x.statement = e.statement;
        if (e.guidance !== undefined) x.guidance = e.guidance;
        if (e.label !== undefined) x.label = nn(e.label);
        if (e.class !== undefined) x.class = nn(e.class);
        if (e.altId !== undefined) x.altId = nn(e.altId);
        if (e.props !== undefined) x.props = e.props as CatalogProp[];
        if (e.links !== undefined) x.links = e.links as CatalogLink[];
        if (e.withdrawn !== undefined) x.withdrawn = e.withdrawn;
        return;
      }
      case 'remove_control': {
        const x = control(e.id);
        if (!x) throw notInRevision('Control', e.id, `${at}.id`);
        const kids = c.controls.filter((k) => k.parentControlId === x.id).length;
        if (kids) {
          throw new DomainError('CONFLICT', `Control ${x.id} has ${kids} sub-control(s).`, {
            hint: 'Remove or move the sub-controls first, or mark the control withdrawn instead (update_control withdrawn: true).',
            details: { id: x.id, controls: kids },
          });
        }
        c.controls = c.controls.filter((k) => k !== x);
        return;
      }
      case 'move_control': {
        const x = control(e.id);
        if (!x) throw notInRevision('Control', e.id, `${at}.id`);
        const parentId = e.parentControlId ?? null;
        let groupId = e.groupId ?? null;
        if (parentId !== null) {
          const parent = control(parentId);
          if (!parent) throw notInRevision('Control', parentId, `${at}.parentControlId`);
          if (parent === x || descendants(x.id).includes(parent)) {
            throw validation(`${at}: a control cannot be moved below itself.`, {
              issues: [{ path: `${at}.parentControlId`, message: 'Cycle' }],
            });
          }
          groupId = parent.groupId;
        } else if (groupId !== null && !group(groupId)) {
          throw notInRevision('Group', groupId, `${at}.groupId`);
        }
        const siblings = siblingsOf(groupId, parentId)
          .filter((s) => s !== x)
          .sort(byOrder);
        let index = siblings.length;
        if (e.before !== undefined) {
          index = siblings.findIndex((s) => s.id === e.before);
          if (index < 0) {
            throw validation(`${at}: ${e.before} is not a sibling at the target position.`, {
              issues: [{ path: `${at}.before`, message: 'Not a sibling in the target' }],
            });
          }
        }
        siblings.splice(index, 0, x);
        siblings.forEach((s, n) => (s.order = n));
        x.parentControlId = parentId;
        x.groupId = groupId;
        for (const d of descendants(x.id)) d.groupId = groupId;
        return;
      }
    }
  });
  return c;
}

// ---------------------------------------------------------------------------------------------
// Diff

export type ControlDiffFields = {
  label: string | null;
  title: string;
  statement: string;
  guidance: string;
  withdrawn: boolean;
};
export type CatalogControlDiff = {
  id: string;
  /** For `renamed`: the ID in the older revision (matched by `altId`). */
  previousId: string | null;
  change: 'added' | 'removed' | 'changed' | 'renamed';
  /** Changed fields among label, title, statement, guidance, withdrawn. */
  fields: (keyof ControlDiffFields)[];
  before: ControlDiffFields | null;
  after: ControlDiffFields | null;
};
export type GroupDiffFields = { title: string; class: string | null; parentId: string | null };
export type CatalogGroupDiff = {
  id: string;
  change: 'added' | 'removed' | 'changed';
  before: GroupDiffFields | null;
  after: GroupDiffFields | null;
};
export type CatalogContentDiff = {
  groups: CatalogGroupDiff[];
  controls: CatalogControlDiff[];
  summary: { added: number; removed: number; changed: number; renamed: number };
};

const CONTROL_FIELDS: (keyof ControlDiffFields)[] = [
  'label',
  'title',
  'statement',
  'guidance',
  'withdrawn',
];
const controlFields = (x: CatalogControl): ControlDiffFields => ({
  label: x.label,
  title: x.title,
  statement: x.statement,
  guidance: x.guidance,
  withdrawn: x.withdrawn,
});
const groupFields = (g: CatalogGroup): GroupDiffFields => ({
  title: g.title,
  class: g.class,
  parentId: g.parentId,
});

/**
 * Structured diff a → b (contract phase 7): only changed entries, in the document order of b
 * (removed ones after, in the order of a). Controls match by ID, then by `altId` (`renamed`).
 */
export function diffCatalogContent(a: CatalogContent, b: CatalogContent): CatalogContentDiff {
  const oa = documentOrder(a);
  const ob = documentOrder(b);
  const groups: CatalogGroupDiff[] = [];
  const ga = new Map(oa.groups.map((g) => [g.id, g]));
  const gb = new Set(ob.groups.map((g) => g.id));
  for (const g of ob.groups) {
    const prev = ga.get(g.id);
    if (!prev) groups.push({ id: g.id, change: 'added', before: null, after: groupFields(g) });
    else if (JSON.stringify(groupFields(prev)) !== JSON.stringify(groupFields(g))) {
      groups.push({ id: g.id, change: 'changed', before: groupFields(prev), after: groupFields(g) });
    }
  }
  for (const g of oa.groups) {
    if (!gb.has(g.id))
      groups.push({ id: g.id, change: 'removed', before: groupFields(g), after: null });
  }

  const ca = new Map(oa.controls.map((x) => [x.id, x]));
  const cbIds = new Set(ob.controls.map((x) => x.id));
  // Unmatched controls of a, by altId, for rename detection.
  const unmatchedByAlt = new Map<string, CatalogControl>();
  for (const x of oa.controls) {
    if (!cbIds.has(x.id) && x.altId !== null && !unmatchedByAlt.has(x.altId))
      unmatchedByAlt.set(x.altId, x);
  }
  const renamedFrom = new Set<string>();
  const controls: CatalogControlDiff[] = [];
  const changedFields = (p: CatalogControl, x: CatalogControl) =>
    CONTROL_FIELDS.filter((f) => p[f] !== x[f]);
  for (const x of ob.controls) {
    let prev = ca.get(x.id);
    let previousId: string | null = null;
    if (!prev && x.altId !== null) {
      const alt = unmatchedByAlt.get(x.altId);
      if (alt && !renamedFrom.has(alt.id)) {
        prev = alt;
        previousId = alt.id;
        renamedFrom.add(alt.id);
      }
    }
    if (!prev) {
      controls.push({
        id: x.id,
        previousId: null,
        change: 'added',
        fields: [],
        before: null,
        after: controlFields(x),
      });
      continue;
    }
    const fields = changedFields(prev, x);
    if (previousId === null && fields.length === 0) continue;
    controls.push({
      id: x.id,
      previousId,
      change: previousId !== null ? 'renamed' : 'changed',
      fields,
      before: controlFields(prev),
      after: controlFields(x),
    });
  }
  for (const x of oa.controls) {
    if (!cbIds.has(x.id) && !renamedFrom.has(x.id)) {
      controls.push({
        id: x.id,
        previousId: null,
        change: 'removed',
        fields: [],
        before: controlFields(x),
        after: null,
      });
    }
  }
  const count = (k: CatalogControlDiff['change']) => controls.filter((d) => d.change === k).length;
  return {
    groups,
    controls,
    summary: {
      added: count('added'),
      removed: count('removed'),
      changed: count('changed'),
      renamed: count('renamed'),
    },
  };
}
