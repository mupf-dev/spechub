import { describe, expect, it } from 'vitest';
import type { AgentActor, HumanActor } from '../src/actor.ts';
import {
  applyCatalogEdits,
  catalogContentToDocument,
  diffCatalogContent,
  documentOrder,
  flattenCatalogDocument,
  type CatalogContent,
} from '../src/catalog-model.ts';
import { catalogEditsSchema } from '../src/catalog-schemas.ts';
import { assertCanCatalog, canCatalog, type CatalogPermission } from '../src/permissions.ts';

/** Pure catalog model: conversion, edits, diff and the catalog permission matrix (phase 7). */

const base = (): CatalogContent =>
  flattenCatalogDocument({
    metadata: { title: 'T' },
    groups: [
      {
        id: 'GC',
        title: 'Governance',
        groups: [
          {
            id: 'GC.1',
            title: 'Rules',
            controls: [
              { id: 'GC.1.1', title: 'One', statement: 'S1', altId: 'u1' },
              { id: 'GC.1.2', title: 'Two', controls: [{ id: 'GC.1.2.1', title: 'Two-one' }] },
            ],
          },
        ],
      },
    ],
    controls: [{ id: 'TOP', title: 'Top' }],
    extra: { 'back-matter': { resources: [] } },
  });

const edits = (e: unknown) => catalogEditsSchema.parse(e);

describe('flatten / document', () => {
  it('round-trips the nested document and keeps document order', () => {
    const c = base();
    expect(documentOrder(c).controls.map((x) => x.id)).toEqual([
      'TOP',
      'GC.1.1',
      'GC.1.2',
      'GC.1.2.1',
    ]);
    expect(c.controls.find((x) => x.id === 'GC.1.2.1')).toMatchObject({
      groupId: 'GC.1',
      parentControlId: 'GC.1.2',
    });
    const d = catalogContentToDocument(c);
    expect(d.extra).toEqual({ 'back-matter': { resources: [] } });
    expect(d.groups[0]!.groups[0]!.controls[1]!.controls[0]!.id).toBe('GC.1.2.1');
    const again = flattenCatalogDocument(d);
    expect(again.groups).toEqual(c.groups);
    expect(again.controls).toEqual(c.controls);
    expect(again.metadata).toMatchObject({ title: 'T', props: [], links: [] });
  });

  it('rejects duplicate IDs across groups and controls (AC-2.1.1)', () => {
    expect(() =>
      flattenCatalogDocument({
        groups: [{ id: 'X', title: 'g' }],
        controls: [{ id: 'X', title: 'c' }],
      }),
    ).toThrow(expect.objectContaining({ code: 'CONFLICT', message: expect.stringContaining('X') }));
  });
});

describe('catalogEditsSchema and applyCatalogEdits', () => {
  it('validates ops and IDs', () => {
    expect(() => edits([])).toThrow();
    expect(() => edits([{ op: 'add_control', id: '1bad', title: 'x' }])).toThrow();
    expect(() => edits([{ op: 'rename', id: 'A' }])).toThrow();
    expect(edits([{ op: 'add_control', id: 'Art.13', title: 'Transparency' }])[0]).toMatchObject({
      statement: '',
      props: [],
      withdrawn: false,
    });
  });

  it('adds, updates, moves and removes; base stays unchanged', () => {
    const b = base();
    const c = applyCatalogEdits(
      b,
      edits([
        { op: 'add_group', id: 'GC.2', parentId: 'GC', title: 'More' },
        { op: 'add_control', id: 'GC.2.1', groupId: 'GC.2', title: 'New' },
        { op: 'add_control', id: 'GC.2.1.1', parentControlId: 'GC.2.1', title: 'Sub' },
        { op: 'update_control', id: 'GC.1.1', statement: 'S1 new', label: 'GC 1.1' },
        { op: 'move_control', id: 'GC.1.2', groupId: 'GC.2', before: 'GC.2.1' },
        { op: 'update_group', id: 'GC.1', title: 'Rules (2026)' },
        { op: 'remove_control', id: 'TOP' },
        { op: 'set_metadata', version: '2026-12' },
      ]),
    );
    expect(b.controls).toHaveLength(4);
    expect(documentOrder(c).controls.map((x) => x.id)).toEqual([
      'GC.1.1',
      'GC.1.2',
      'GC.1.2.1',
      'GC.2.1',
      'GC.2.1.1',
    ]);
    expect(c.controls.find((x) => x.id === 'GC.1.2.1')!.groupId).toBe('GC.2');
    expect(c.controls.find((x) => x.id === 'GC.1.1')).toMatchObject({ label: 'GC 1.1' });
    expect(c.metadata).toMatchObject({ title: 'T', version: '2026-12' });
  });

  it('rejects duplicates, unknown IDs, non-empty removals and cycles', () => {
    const b = base();
    const fail = (e: unknown, code: string) =>
      expect(() => applyCatalogEdits(b, edits(e))).toThrow(expect.objectContaining({ code }));
    fail([{ op: 'add_control', id: 'GC.1.1', groupId: 'GC.1', title: 'dup' }], 'CONFLICT');
    fail([{ op: 'add_group', id: 'GC.1.1', title: 'dup of a control' }], 'CONFLICT');
    fail([{ op: 'update_control', id: 'NOPE', title: 'x' }], 'NOT_FOUND');
    fail([{ op: 'add_control', id: 'N', groupId: 'NOPE', title: 'x' }], 'NOT_FOUND');
    fail([{ op: 'remove_group', id: 'GC.1' }], 'CONFLICT');
    fail([{ op: 'remove_control', id: 'GC.1.2' }], 'CONFLICT');
    fail([{ op: 'move_control', id: 'GC.1.2', parentControlId: 'GC.1.2.1' }], 'VALIDATION_FAILED');
    fail(
      [{ op: 'move_control', id: 'GC.1.1', groupId: 'GC.1', before: 'TOP' }],
      'VALIDATION_FAILED',
    );
  });
});

describe('diffCatalogContent', () => {
  it('reports added, removed, changed and renamed (altId) controls and group changes', () => {
    const a = base();
    const b = applyCatalogEdits(
      a,
      edits([
        { op: 'remove_control', id: 'GC.1.1' },
        {
          op: 'add_control',
          id: 'GC.1.9',
          groupId: 'GC.1',
          title: 'One',
          statement: 'S1',
          altId: 'u1',
        },
        { op: 'update_control', id: 'TOP', withdrawn: true },
        { op: 'remove_control', id: 'GC.1.2.1' },
        { op: 'add_control', id: 'NEW', title: 'New' },
        { op: 'update_group', id: 'GC', title: 'Governance 2' },
      ]),
    );
    const d = diffCatalogContent(a, b);
    expect(d.summary).toEqual({ added: 1, removed: 1, changed: 1, renamed: 1 });
    expect(d.controls.find((x) => x.id === 'GC.1.9')).toMatchObject({
      change: 'renamed',
      previousId: 'GC.1.1',
      fields: [],
    });
    expect(d.controls.find((x) => x.id === 'TOP')).toMatchObject({
      change: 'changed',
      fields: ['withdrawn'],
      before: { withdrawn: false },
      after: { withdrawn: true },
    });
    expect(d.groups).toEqual([
      expect.objectContaining({
        id: 'GC',
        change: 'changed',
        after: expect.objectContaining({ title: 'Governance 2' }),
      }),
    ]);
    expect(diffCatalogContent(a, a)).toMatchObject({ groups: [], controls: [] });
  });
});

describe('catalog permission matrix', () => {
  const human: HumanActor = {
    kind: 'human',
    userId: 'u',
    displayName: 'H',
    isWorkspaceAdmin: true,
  };
  const agent: AgentActor = { kind: 'agent', agentId: 'a', tokenId: 't', displayName: 'A' };
  const perms: CatalogPermission[] = [
    'catalog.read',
    'catalog.edit',
    'catalog.propose',
    'catalog.approve',
    'catalog.comment',
    'catalog.moderate',
    'catalog.manage_scopes',
  ];
  const row = (actor: HumanActor | AgentActor, s: Parameters<typeof canCatalog>[2]) =>
    perms.filter((p) => canCatalog(actor, p, s));

  it('compliance managers do everything, other humans (even workspace admins) only read', () => {
    expect(row(human, { complianceManager: true })).toEqual(perms);
    expect(row(human, { complianceManager: false })).toEqual(['catalog.read']);
  });

  it('agents: read, propose (never approve), none', () => {
    expect(row(agent, { agentScope: 'read' })).toEqual(['catalog.read']);
    expect(row(agent, { agentScope: 'propose' })).toEqual([
      'catalog.read',
      'catalog.propose',
      'catalog.comment',
    ]);
    expect(row(agent, {})).toEqual([]);
    const code = (p: CatalogPermission, s: Parameters<typeof canCatalog>[2]) => {
      try {
        assertCanCatalog(agent, p, s);
      } catch (e) {
        return (e as { code: string }).code;
      }
      return 'OK';
    };
    expect(code('catalog.approve', { agentScope: 'propose' })).toBe('HUMAN_APPROVAL_REQUIRED');
    expect(code('catalog.propose', { agentScope: 'read' })).toBe('SCOPE_INSUFFICIENT');
    expect(code('catalog.edit', { agentScope: 'propose' })).toBe('FORBIDDEN');
    expect(code('catalog.read', {})).toBe('FORBIDDEN');
  });
});
