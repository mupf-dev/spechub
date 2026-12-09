import { describe, expect, it } from 'vitest';
import type { DecisionView, SearchHit } from '../src/api/types';
import { queryString } from '../src/api/client';
import { de } from '../src/i18n/de';
import {
  addListItem,
  compareKeys,
  decisionActions,
  emptyForm,
  emptyOption,
  fromView,
  removeListItem,
  removeOption,
  requirementPath,
  setListItem,
  sortKeys,
  specOfRequirement,
  toDecisionInput,
  toggleKey,
  updateOption,
  validateForm,
} from '../src/lib/decision';
import { flattenGroups, groupHits, hitPath, isSearchable, snippetParts } from '../src/lib/search';

const view: DecisionView = {
  key: 'ADR-3',
  number: 3,
  title: 'Use Postgres',
  scope: 'spec',
  context: 'ctx',
  options: [{ name: 'Postgres', description: 'd', pros: ['fts'], cons: [] }],
  decision: 'Postgres',
  consequences: 'c',
  specs: ['SPEC-10', 'SPEC-2'],
  requirements: ['REQ-1.10', 'REQ-1.2'],
  originTask: null,
  status: 'proposed',
  decider: null,
  decidedAt: null,
  date: '2026-12-09',
  origin: { kind: 'agent', actor: 'claude', task: 'T-2.1' },
  supersedes: null,
  supersededBy: null,
  version: 1,
  createdAt: '2026-12-09T10:00:00Z',
  rejectionReason: null,
};

describe('decision form model', () => {
  it('round-trips a view through the form (sorted links, origin task kept)', () => {
    const f = fromView(view);
    expect(f.specs).toEqual(['SPEC-2', 'SPEC-10']);
    expect(f.requirements).toEqual(['REQ-1.2', 'REQ-1.10']);
    expect(f.originTask).toBe('T-2.1');
    const input = toDecisionInput(f);
    expect(input.options).toEqual(view.options);
    expect(input.originTask).toBe('T-2.1');
    expect(input.scope).toBe('spec');
  });

  it('drops blank options and empty pros/cons, trims names', () => {
    let f = emptyForm();
    expect(f.options).toHaveLength(2);
    const [a] = f.options;
    f = {
      ...f,
      title: '  T ',
      options: updateOption(f.options, a!.uid, (o) => {
        let x = { ...o, name: ' A ' };
        x = addListItem(x, 'pros', { uid: 'p1', text: ' fast ' });
        x = addListItem(x, 'pros', { uid: 'p2', text: '  ' });
        x = addListItem(x, 'cons', { uid: 'c1', text: 'old' });
        return x;
      }),
    };
    const input = toDecisionInput(f);
    expect(input.title).toBe('T');
    expect(input.options).toEqual([{ name: 'A', description: '', pros: ['fast'], cons: ['old'] }]);
    expect(input.originTask).toBeNull();
  });

  it('edits and removes list items and options immutably', () => {
    const o = addListItem(emptyOption(), 'cons', { uid: 'x', text: 'a' });
    const edited = setListItem(o, 'cons', 'x', 'b');
    expect(o.cons[0]!.text).toBe('a');
    expect(edited.cons[0]!.text).toBe('b');
    expect(removeListItem(edited, 'cons', 'x').cons).toEqual([]);
    const list = [o, emptyOption()];
    expect(removeOption(list, o.uid)).toHaveLength(1);
    expect(list).toHaveLength(2);
  });

  it('validates title, spec scope and option names', () => {
    const f = emptyForm();
    expect(validateForm(f)).toEqual(['decision.err.title']);
    const g = { ...f, title: 'x', scope: 'spec' as const };
    expect(validateForm(g)).toEqual(['decision.err.scopeSpec']);
    const h = {
      ...g,
      specs: ['SPEC-1'],
      options: [{ ...emptyOption(), description: 'no name' }],
    };
    expect(validateForm(h)).toEqual(['decision.err.optionName']);
    for (const k of ['decision.err.title', 'decision.err.scopeSpec', 'decision.err.optionName'])
      expect(de).toHaveProperty([k]);
  });

  it('prefills spec scope from links', () => {
    const f = emptyForm({ specs: ['SPEC-1'], requirements: ['REQ-1.3'] });
    expect(f.scope).toBe('spec');
    expect(f.requirements).toEqual(['REQ-1.3']);
    expect(emptyForm().scope).toBe('project');
  });
});

describe('keys and links', () => {
  it('sorts keys naturally and uniquely', () => {
    expect(sortKeys(['REQ-1.10', 'SPEC-10', 'REQ-1.2', 'SPEC-2', 'REQ-1.2'])).toEqual([
      'REQ-1.2',
      'REQ-1.10',
      'SPEC-2',
      'SPEC-10',
    ]);
    expect(compareKeys('REQ-2.1', 'REQ-10.1')).toBeLessThan(0);
  });

  it('toggles keys and derives the spec of a requirement', () => {
    expect(toggleKey(['SPEC-1'], 'SPEC-1')).toEqual([]);
    expect(toggleKey(['SPEC-3'], 'SPEC-1')).toEqual(['SPEC-1', 'SPEC-3']);
    expect(specOfRequirement('REQ-3.4')).toBe('SPEC-3');
    expect(specOfRequirement('AC-3.4.1')).toBeNull();
    expect(requirementPath('P', 'REQ-3.4')).toBe('/projects/P/specs/SPEC-3?req=REQ-3.4#REQ-3.4');
  });

  it('offers actions by role and status', () => {
    expect(decisionActions('contributor', 'proposed')).toEqual({
      edit: true,
      decide: false,
      links: true,
    });
    expect(decisionActions('maintainer', 'proposed').decide).toBe(true);
    expect(decisionActions('contributor', 'accepted').links).toBe(false);
    expect(decisionActions('maintainer', 'accepted')).toEqual({
      edit: false,
      decide: false,
      links: true,
    });
    expect(decisionActions('reader', 'proposed').edit).toBe(false);
    expect(decisionActions('admin', 'rejected')).toEqual({
      edit: false,
      decide: false,
      links: false,
    });
  });

  it('builds query strings from set values only', () => {
    expect(queryString({ status: 'accepted', spec: undefined, scope: '' })).toBe(
      '?status=accepted',
    );
    expect(queryString({})).toBe('');
    expect(queryString({ q: 'a b&c' })).toBe('?q=a%20b%26c');
  });
});

describe('search helpers', () => {
  const hits: SearchHit[] = [
    { type: 'decision', key: 'ADR-1', title: 'D', snippet: '' },
    { type: 'requirement', key: 'REQ-2.1', title: 'R', snippet: '' },
    { type: 'spec', key: 'SPEC-2', title: 'S', snippet: '', revision: 3 },
    { type: 'decision', key: 'ADR-4', title: 'D4', snippet: '', project: 'OTHER' },
  ];

  it('groups by type in fixed order and keeps rank order', () => {
    const groups = groupHits(hits);
    expect(groups.map((g) => g.type)).toEqual(['spec', 'requirement', 'decision']);
    expect(groups[2]!.hits.map((h) => h.key)).toEqual(['ADR-1', 'ADR-4']);
    expect(flattenGroups(groups).map((h) => h.key)).toEqual([
      'SPEC-2',
      'REQ-2.1',
      'ADR-1',
      'ADR-4',
    ]);
    expect(groupHits([])).toEqual([]);
    for (const g of ['spec', 'requirement', 'decision'])
      expect(de).toHaveProperty([`search.group.${g}`]);
  });

  it('resolves routes per hit type and project', () => {
    expect(hitPath(hits[2]!, 'P')).toBe('/projects/P/specs/SPEC-2?revision=3');
    expect(hitPath(hits[1]!, 'P')).toBe('/projects/P/specs/SPEC-2?req=REQ-2.1#REQ-2.1');
    expect(hitPath(hits[0]!, 'P')).toBe('/projects/P/decisions/ADR-1');
    expect(hitPath(hits[3]!, 'P')).toBe('/projects/OTHER/decisions/ADR-4');
    expect(hitPath(hits[0]!, null)).toBeNull();
  });

  it('splits snippets into marked parts without interpreting other markup', () => {
    expect(snippetParts('a <b>word</b> and <mark>more</mark>.')).toEqual([
      { text: 'a ', mark: false },
      { text: 'word', mark: true },
      { text: ' and ', mark: false },
      { text: 'more', mark: true },
      { text: '.', mark: false },
    ]);
    expect(snippetParts('<img src=x onerror=y>')).toEqual([
      { text: '<img src=x onerror=y>', mark: false },
    ]);
    expect(snippetParts('')).toEqual([]);
  });

  it('requires two characters', () => {
    expect(isSearchable(' a ')).toBe(false);
    expect(isSearchable('ab')).toBe(true);
  });
});

describe('phase-2 catalogue coverage', () => {
  it('covers decision status, scope and origin kinds', () => {
    for (const s of ['proposed', 'accepted', 'rejected', 'superseded'])
      expect(de).toHaveProperty([`decisionStatus.${s}`]);
    for (const s of ['project', 'spec']) expect(de).toHaveProperty([`scope.${s}`]);
    for (const k of ['human', 'agent', 'system']) expect(de).toHaveProperty([`origin.${k}`]);
    expect(de['trace.tasksSoon']).toBe('Tasks folgen in Phase 4.');
  });
});
