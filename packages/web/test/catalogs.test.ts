import { describe, expect, it } from 'vitest';
import { ApiError } from '../src/api/client';
import type {
  CatalogCommentThreadView,
  CatalogControl,
  CatalogGroup,
} from '../src/api/catalog-types';
import type { SearchHit } from '../src/api/types';
import { de } from '../src/i18n/de';
import { en } from '../src/i18n/en';
import { normalizeAgent } from '../src/lib/agents';
import {
  addControlEdit,
  approveHint,
  buildCatalogTree,
  canApproveCatalog,
  canEditCatalogComment,
  canResolveCatalogThread,
  catalogAnchorKey,
  catalogDiffPath,
  catalogGateReasons,
  catalogOverrideAllowed,
  catalogPath,
  controlEdits,
  controlForm,
  countControls,
  effectiveCatalogScope,
  filterTree,
  groupEdit,
  groupOptions,
  isComplianceManager,
  mayOpenWorkspace,
  newerOpenRevision,
  openRevision,
  pathToControl,
  propFilters,
  safeHref,
  sortCatalogScopes,
  sourceNotice,
  textToProps,
  usedIds,
  validCatalogKey,
  validItemId,
} from '../src/lib/catalogs';
import { chatDecisionLink } from '../src/lib/chat';
import { groupHits, hitPath } from '../src/lib/search';

const group = (id: string, over: Partial<CatalogGroup> = {}): CatalogGroup => ({
  id,
  parentId: null,
  class: null,
  title: `Group ${id}`,
  order: 0,
  extra: null,
  ...over,
});
const control = (id: string, over: Partial<CatalogControl> = {}): CatalogControl => ({
  id,
  groupId: null,
  parentControlId: null,
  label: null,
  class: null,
  title: `Control ${id}`,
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

const groups = [
  group('ac', { order: 0 }),
  group('ac-sub', { parentId: 'ac', order: 0 }),
  group('au', { order: 1 }),
];
const controls = [
  control('ac-2', { groupId: 'ac', order: 1, props: [{ name: 'sec_level', value: 'high' }] }),
  control('ac-1', {
    groupId: 'ac',
    order: 0,
    statement: 'Policy and procedures',
    props: [{ name: 'sec_level', value: 'basic' }],
  }),
  control('ac-2.1', {
    groupId: 'ac',
    parentControlId: 'ac-2',
    order: 0,
    title: 'Automated account management',
  }),
  control('ac-3', { groupId: 'ac-sub', order: 0, withdrawn: true }),
  control('au-1', { groupId: 'au', order: 0, label: 'AU-1' }),
  control('loose', { groupId: 'missing', order: 5 }),
];

describe('catalog permissions (mirror of canCatalog)', () => {
  it('compliance manager only from the workspace role, never from admin', () => {
    expect(isComplianceManager({ workspaceRoles: ['compliance_manager'] })).toBe(true);
    expect(isComplianceManager({ workspaceRoles: [] })).toBe(false);
    expect(isComplianceManager(undefined)).toBe(false);
    expect(mayOpenWorkspace({ isWorkspaceAdmin: true }, false)).toBe(true);
    expect(mayOpenWorkspace({ isWorkspaceAdmin: false }, true)).toBe(true);
    expect(mayOpenWorkspace({ isWorkspaceAdmin: false }, false)).toBe(false);
  });

  const rev = {
    status: 'in_review' as const,
    authorKind: 'human' as const,
    authorId: 'u1',
    approvals: [] as { userId: string }[],
  };
  it('team mode: the author may not approve; solo mode: the author may', () => {
    const r = { ...rev, approvals: [] } as never;
    expect(canApproveCatalog(r, 'u1', true, 'team')).toBe(false);
    expect(approveHint(r, 'u1', 'team')).toBe('author');
    expect(canApproveCatalog(r, 'u1', true, 'solo')).toBe(true);
    expect(canApproveCatalog(r, 'u2', true, 'team')).toBe(true);
    expect(canApproveCatalog(r, 'u2', false, 'team')).toBe(false);
  });
  it('approves once, only in review; agent authors do not block', () => {
    const approved = { ...rev, approvals: [{ userId: 'u2' }] } as never;
    expect(approveHint(approved, 'u2', 'team')).toBe('already');
    expect(canApproveCatalog({ ...rev, status: 'draft' } as never, 'u2', true, 'team')).toBe(false);
    const byAgent = { ...rev, authorKind: 'agent', authorId: null } as never;
    expect(canApproveCatalog(byAgent, 'u1', true, 'team')).toBe(true);
  });

  const thread = (authorId: string, resolved = false) =>
    ({
      id: 't',
      catalog: 'GS',
      revision: 2,
      anchor: { kind: 'control', key: 'ac-1' },
      resolved,
      resolvedBy: null,
      resolvedAt: null,
      comments: [
        {
          id: 'c',
          threadId: 't',
          parentId: null,
          anchor: { kind: 'control', key: 'ac-1' },
          body: 'x',
          author: 'Lea',
          authorKind: 'human',
          authorId,
          createdAt: '',
          editedAt: null,
          version: 1,
        },
      ],
    }) satisfies CatalogCommentThreadView;
  it('resolve: first comment author, revision author or compliance manager', () => {
    const r = { authorKind: 'human' as const, authorId: 'author' };
    expect(canResolveCatalogThread(thread('u1'), 'u1', false, r)).toBe(true);
    expect(canResolveCatalogThread(thread('u1'), 'author', false, r)).toBe(true);
    expect(canResolveCatalogThread(thread('u1'), 'u9', true, r)).toBe(true);
    expect(canResolveCatalogThread(thread('u1'), 'u9', false, r)).toBe(false);
  });
  it('edit: own comment in an open thread', () => {
    const th = thread('u1');
    expect(canEditCatalogComment(th.comments[0]!, th, 'u1')).toBe(true);
    expect(canEditCatalogComment(th.comments[0]!, th, 'u2')).toBe(false);
    expect(canEditCatalogComment(th.comments[0]!, thread('u1', true), 'u1')).toBe(false);
  });
});

describe('catalog keys, IDs and paths', () => {
  it('validates keys and item IDs like the server', () => {
    expect(validCatalogKey('GS')).toBe(true);
    expect(validCatalogKey('NIST80053')).toBe(true);
    expect(validCatalogKey('G')).toBe(false);
    expect(validCatalogKey('gs')).toBe(false);
    expect(validCatalogKey('ABCDEFGHIJKLM')).toBe(false);
    for (const id of ['ac-2.1', 'Art.13', 'A.8.24', 'GC.1.1', '_x'])
      expect(validItemId(id)).toBe(true);
    for (const id of ['1abc', 'a b', '', 'a/b']) expect(validItemId(id)).toBe(false);
  });
  it('builds paths with encoded control IDs', () => {
    expect(catalogPath('GS')).toBe('/catalogs/GS');
    expect(catalogPath('GS', { revision: 3, control: 'Art.13' })).toBe(
      '/catalogs/GS?revision=3&control=Art.13',
    );
    expect(catalogDiffPath('GS', 1, 2)).toBe('/catalogs/GS/diff?from=1&to=2');
  });
  it('finds open and newer revisions', () => {
    const revs = [
      { number: 1, status: 'superseded' as const },
      { number: 2, status: 'approved' as const },
      { number: 3, status: 'draft' as const },
    ];
    expect(openRevision(revs)?.number).toBe(3);
    expect(newerOpenRevision(revs, 2)?.number).toBe(3);
    expect(newerOpenRevision(revs, 3)).toBeUndefined();
  });
});

describe('source and licence notice', () => {
  const empty = {
    publisher: '',
    url: null,
    edition: '',
    publishedAt: null,
    licence: '',
    attribution: '',
    textRestricted: false,
  };
  it('is null without content, shown for licence or restricted text', () => {
    expect(sourceNotice(empty)).toBeNull();
    expect(sourceNotice({ ...empty, licence: 'CC BY 4.0' })?.licence).toBe('CC BY 4.0');
    expect(sourceNotice({ ...empty, textRestricted: true })?.textRestricted).toBe(true);
  });
  it('only links http(s)', () => {
    expect(safeHref('https://bsi.bund.de')).toBe('https://bsi.bund.de');
    expect(safeHref('javascript:alert(1)')).toBeNull();
    expect(safeHref(null)).toBeNull();
  });
});

describe('catalog tree', () => {
  const tree = buildCatalogTree(groups, controls);
  it('nests groups, sub-groups, controls and enhancements in order; orphans at top level', () => {
    expect(tree.map((n) => n.id)).toEqual(['ac', 'au', 'loose']);
    const ac = tree[0]!;
    expect(ac.children.map((n) => n.id)).toEqual(['ac-sub', 'ac-1', 'ac-2']);
    expect(ac.children[2]!.children.map((n) => n.id)).toEqual(['ac-2.1']);
    expect(countControls(tree)).toBe(6);
    expect(pathToControl(tree, 'ac-2.1')).toEqual(['ac', 'ac-2']);
    expect(pathToControl(tree, 'nope')).toBeNull();
  });
  it('hides withdrawn controls by default; empty groups stay without a filter', () => {
    const shown = filterTree(tree, {});
    expect(countControls(shown)).toBe(5);
    expect(shown[0]!.children[0]!.id).toBe('ac-sub');
    expect(countControls(filterTree(tree, { showWithdrawn: true }))).toBe(6);
  });
  it('text and property filters keep matching controls with their path', () => {
    const q = filterTree(tree, { query: 'automated' });
    expect(q.map((n) => n.id)).toEqual(['ac']);
    expect(q[0]!.children.map((n) => n.id)).toEqual(['ac-2']);
    expect(countControls(filterTree(tree, { query: 'POLICY' }))).toBe(1);
    expect(countControls(filterTree(tree, { query: 'AU-1' }))).toBe(1);
    const p = filterTree(tree, { prop: { name: 'sec_level', value: 'basic' } });
    expect(countControls(p)).toBe(1);
    expect(filterTree(tree, { query: 'zzz' })).toEqual([]);
  });
  it('offers property filters with few distinct values', () => {
    const many = Array.from({ length: 20 }, (_, i) =>
      control(`x${i}`, {
        props: [
          { name: 'sort-id', value: `${i}` },
          { name: 'n', value: `${i}` },
        ],
      }),
    );
    expect(propFilters([...controls, ...many])).toEqual([
      { name: 'sec_level', values: ['basic', 'high'] },
    ]);
  });
  it('group options indent by depth', () => {
    expect(groupOptions(groups).map((g) => g.id)).toEqual(['ac', 'ac-sub', 'au']);
    expect(groupOptions(groups)[1]!.label.startsWith('  ')).toBe(true);
  });
});

describe('draft edits', () => {
  const c = controls[0]!;
  it('no edits when nothing changed', () => {
    expect(controlEdits(c, controlForm(c))).toEqual([]);
  });
  it('update_control with the changed fields only, move_control for a new group', () => {
    const f = {
      ...controlForm(c),
      title: ' New title ',
      withdrawn: true,
      label: '',
      groupId: 'au',
    };
    expect(controlEdits(c, f)).toEqual([
      { op: 'update_control', id: 'ac-2', title: 'New title', withdrawn: true },
      { op: 'move_control', id: 'ac-2', groupId: 'au' },
    ]);
  });
  it('props as name=value lines', () => {
    expect(textToProps('a=1\n\n b = two=2 ')).toEqual([
      { name: 'a', value: '1' },
      { name: 'b', value: 'two=2' },
    ]);
    expect(textToProps('broken')).toBeNull();
    expect(controlEdits(c, { ...controlForm(c), propsText: '=x' })).toBeNull();
    expect(controlEdits(c, { ...controlForm(c), propsText: 'sec_level=low' })).toEqual([
      { op: 'update_control', id: 'ac-2', props: [{ name: 'sec_level', value: 'low' }] },
    ]);
  });
  it('enhancements are never moved by group', () => {
    const e = controls[2]!;
    expect(controlEdits(e, { ...controlForm(e), groupId: 'au' })).toEqual([]);
  });
  it('add_control under a group or a parent control', () => {
    const base = { id: ' ac-4 ', label: '', title: 'T', statement: 's' };
    expect(addControlEdit({ ...base, groupId: 'ac', parentControlId: null })).toEqual({
      op: 'add_control',
      id: 'ac-4',
      groupId: 'ac',
      label: null,
      title: 'T',
      statement: 's',
    });
    expect(addControlEdit({ ...base, groupId: null, parentControlId: 'ac-2' })).toMatchObject({
      parentControlId: 'ac-2',
    });
  });
  it('update_group only with changes', () => {
    expect(groupEdit(groups[0]!, 'Group ac', '')).toBeNull();
    expect(groupEdit(groups[0]!, 'Access control', 'family')).toEqual({
      op: 'update_group',
      id: 'ac',
      title: 'Access control',
      class: 'family',
    });
  });
  it('groups and controls share one ID space', () => {
    const ids = usedIds({ groups, controls });
    expect(ids.has('ac')).toBe(true);
    expect(ids.has('ac-2.1')).toBe(true);
  });
});

describe('approval gate of catalog revisions', () => {
  const blocked = new ApiError(409, {
    code: 'APPROVAL_BLOCKED',
    details: {
      openComments: [
        { id: 't1', anchor: { kind: 'control', key: 'ac-1' } },
        { id: 't2', anchor: { kind: 'catalog' } },
        { id: 't3', anchor: { kind: 'bogus', key: 'x' } },
      ],
      catalog: 'GS',
      overrideAllowed: true,
    },
  });
  it('reads open comments with catalog anchors', () => {
    expect(catalogGateReasons(blocked)).toEqual({
      openComments: [
        { id: 't1', anchor: { kind: 'control', key: 'ac-1' } },
        { id: 't2', anchor: { kind: 'catalog', key: '' } },
        { id: 't3', anchor: null },
      ],
    });
    expect(catalogGateReasons(new Error('x'))).toBeNull();
  });
  it('override only for APPROVAL_BLOCKED in solo mode or when the server allows it', () => {
    expect(catalogOverrideAllowed(blocked, 'team')).toBe(true);
    const plain = new ApiError(409, { code: 'APPROVAL_BLOCKED', details: {} });
    expect(catalogOverrideAllowed(plain, 'team')).toBe(false);
    expect(catalogOverrideAllowed(plain, 'solo')).toBe(true);
    expect(catalogOverrideAllowed(new ApiError(403, { code: 'FORBIDDEN' }), 'solo')).toBe(false);
  });
  it('anchor keys', () => {
    expect(catalogAnchorKey({ kind: 'catalog', key: 'whatever' })).toBe('catalog');
    expect(catalogAnchorKey({ kind: 'group', key: 'ac' })).toBe('group:ac');
  });
});

describe('agent catalog scopes', () => {
  it('normalizes catalog scopes and drops invalid entries', () => {
    const a = normalizeAgent({
      id: 'a',
      name: 'n',
      catalogScopes: [
        { catalog: null, scope: 'read' },
        { catalog: 'GS', scope: 'propose' },
        { catalog: 'X', scope: 'admin' },
        { catalog: 3, scope: 'read' },
      ],
    });
    expect(a.catalogScopes).toEqual([
      { catalog: null, scope: 'read' },
      { catalog: 'GS', scope: 'propose' },
    ]);
    expect(normalizeAgent({ id: 'b' }).catalogScopes).toEqual([]);
  });
  it('a catalog entry wins over the all-catalogs entry', () => {
    const s = [
      { catalog: 'GS', scope: 'propose' as const },
      { catalog: null, scope: 'read' as const },
    ];
    expect(effectiveCatalogScope(s, 'GS')).toBe('propose');
    expect(effectiveCatalogScope(s, 'NIST')).toBe('read');
    expect(effectiveCatalogScope([], 'GS')).toBeNull();
    expect(sortCatalogScopes(s).map((x) => x.catalog)).toEqual([null, 'GS']);
  });
});

describe('workspace-level links', () => {
  it('chat decisions for catalogs link to the catalog revision', () => {
    const target = {
      spec: null,
      revision: 4,
      decision: null,
      thread: null,
      question: null,
      catalog: 'GS',
    };
    expect(chatDecisionLink({ project: null, action: 'catalog.approve', target })).toBe(
      '/catalogs/GS?revision=4',
    );
    expect(
      chatDecisionLink({
        project: 'SH',
        action: 'approve_revision',
        target: { ...target, spec: 'SPEC-1', revision: 2, catalog: null },
      }),
    ).toBe('/projects/SH/specs/SPEC-1?revision=2');
  });
  it('control search hits open the control in its catalog revision and group last', () => {
    const hit: SearchHit = {
      type: 'control',
      key: 'ac-2.1',
      title: 'Automated',
      snippet: '',
      revision: 2,
      catalog: 'NIST',
      project: null,
    };
    expect(hitPath(hit, 'SH')).toBe('/catalogs/NIST?revision=2&control=ac-2.1');
    expect(hitPath({ ...hit, catalog: undefined })).toBeNull();
    const spec: SearchHit = { type: 'spec', key: 'SPEC-1', title: 's', snippet: '', project: 'SH' };
    expect(groupHits([hit, spec]).map((g) => g.type)).toEqual(['spec', 'control']);
  });
});

describe('catalog messages', () => {
  it('cover kinds, diff fields, chat action, search group and both locales', () => {
    for (const k of [
      'catalog.kind.external',
      'catalog.kind.internal',
      'catalog.interval.daily',
      'catalog.interval.weekly',
      'catalog.diff.field.label',
      'catalog.diff.field.title',
      'catalog.diff.field.statement',
      'catalog.diff.field.guidance',
      'catalog.diff.field.withdrawn',
      'chat.action.catalog.approve',
      'search.group.control',
      'nav.catalogs',
      'shortcuts.catalogs',
      'agentCatalog.hint.read',
      'agentCatalog.hint.propose',
      'workspace.settings.mode.team.help',
      'workspace.settings.mode.solo.help',
      'workspace.settings.chat.off',
      'workspace.settings.chat.confirm',
      'workspace.settings.chat.delegation',
    ]) {
      expect(de, k).toHaveProperty([k]);
      expect(en, k).toHaveProperty([k]);
    }
  });
});

describe('catalog wording', () => {
  it('calls the control statement „Vorgabe“, not „Anforderung“ (spec requirements)', () => {
    expect(de['catalog.control.statement']).toBe('Vorgabe');
    expect(de['catalog.diff.field.statement']).toBe('Vorgabe');
    expect(en['catalog.control.statement']).toBe('Statement');
  });
});
