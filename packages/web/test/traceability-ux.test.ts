import { describe, expect, it } from 'vitest';
import type {
  CoverageView,
  DecisionSummary,
  SearchHit,
  SpecTrace,
  TaskSummary,
} from '../src/api/types';
import { de } from '../src/i18n/de';
import {
  applicableKeys,
  bundleDecisionKeys,
  decisionGroups,
  flattenEvidence,
  impactSummary,
  nextRequirement,
  orphanLinks,
  sidebarGroups,
  sortPanelTasks,
  stripModel,
} from '../src/lib/links';
import {
  chipModel,
  firstLine,
  limitList,
  plainExcerpt,
  refKindOf,
  refPath,
  requirementOfCriterion,
  shorten,
  specOfKey,
} from '../src/lib/refs';
import { groupHits, hitPath, parseKeyQuery } from '../src/lib/search';

/** Pure helpers of the traceability UX (docs/ux/traceability-ux.md, P1.1–P1.8). */

const adr = (
  n: number,
  status: DecisionSummary['status'],
  scope: DecisionSummary['scope'] = 'spec',
  extra: Partial<DecisionSummary> = {},
): DecisionSummary => ({
  key: `ADR-${n}`,
  number: n,
  title: `Decision ${n}`,
  status,
  scope,
  date: '2026-12-09',
  specs: scope === 'spec' ? ['SPEC-1'] : [],
  requirements: [],
  origin: { kind: 'human', actor: 'Lea', task: null },
  excerpt: `Excerpt ${n}`,
  ...extra,
});

const task = (key: string, over: Partial<TaskSummary> = {}): TaskSummary => ({
  key,
  plan: 'PLAN-1',
  title: `Task ${key}`,
  status: 'todo',
  assignee: null,
  stale: false,
  requirements: [],
  criteria: [],
  evidenceCount: 0,
  ...over,
});

describe('chip model (P1.1)', () => {
  it('accepted, proposed, superseded and rejected decisions', () => {
    const acc = chipModel({
      kind: 'adr',
      refKey: 'ADR-15',
      title: 'Stale rules',
      status: 'accepted',
    });
    expect(acc.className).toContain('ref-accepted');
    expect(acc.glyph).toBe('✓');
    expect(acc.ariaLabel).toBe('ADR-15 – Stale rules – Angenommen');
    expect(acc.struck).toBe(false);

    const prop = chipModel({ kind: 'adr', refKey: 'ADR-20', status: 'proposed' });
    expect(prop.className).toContain('ref-proposed');
    expect(prop.glyph).toBe('◌');
    expect(prop.ariaLabel).toContain('Vorgeschlagen');
    expect(prop.statusTexts).toEqual([de['ref.notBinding']]);

    const sup = chipModel({
      kind: 'adr',
      refKey: 'ADR-3',
      status: 'superseded',
      supersededBy: 'ADR-9',
    });
    expect(sup.struck).toBe(true);
    expect(sup.className).toContain('ref-superseded');
    expect(sup.statusTexts).toEqual(['Abgelöst durch ADR-9']);
    expect(chipModel({ kind: 'adr', refKey: 'ADR-3', status: 'superseded' }).statusTexts).toEqual([
      de['decisionStatus.superseded'],
    ]);

    const rej = chipModel({ kind: 'adr', refKey: 'ADR-4', status: 'rejected' });
    expect(rej.glyph).toBe('✕');
    expect(rej.ariaLabel).toContain(de['decisionStatus.rejected']);
  });

  it('task status and stale; requirement removed and draft-only', () => {
    const tk = chipModel({ kind: 'task', refKey: 'TASK-2', status: 'in_progress', state: 'stale' });
    expect(tk.className).toContain('ref-t-in_progress');
    expect(tk.className).toContain('ref-stale');
    expect(tk.statusTexts).toEqual([de['taskStatus.in_progress'], de['stale.badge']]);

    const removed = chipModel({ kind: 'req', refKey: 'REQ-1.26', state: 'removed', revision: 2 });
    expect(removed.struck).toBe(true);
    expect(removed.className).toContain('ref-removed');
    expect(removed.ariaLabel).toBe('REQ-1.26 – In r2 entfernt');

    const draft = chipModel({ kind: 'req', refKey: 'REQ-1.29', state: 'draft_only', revision: 3 });
    expect(draft.className).toContain('ref-draft');
    expect(draft.statusTexts).toEqual(['Nur im Entwurf r3']);
    expect(draft.struck).toBe(false);

    const plain = chipModel({ kind: 'req', refKey: 'REQ-1.8' });
    expect(plain.className).toBe('ref ref-req');
    expect(plain.ariaLabel).toBe('REQ-1.8');
  });

  it('shortens titles to about 28 characters, full title in the accessible name', () => {
    const long = 'Unveränderliche Revisionen und ihre Freigabe im Team';
    const m = chipModel({ kind: 'adr', refKey: 'ADR-7', title: long, status: 'accepted' });
    expect(m.shortTitle.length).toBeLessThanOrEqual(28);
    expect(m.shortTitle.endsWith('…')).toBe(true);
    expect(m.ariaLabel).toContain(long);
    expect(shorten('kurz')).toBe('kurz');
    expect(firstLine('\n- First item\nsecond')).toBe('First item');
  });

  it('kinds, parents and routes of keys', () => {
    expect(
      ['SPEC-1', 'REQ-1.2', 'AC-1.2.3', 'ADR-4', 'TASK-5', 'PLAN-6', 'X-1'].map(refKindOf),
    ).toEqual(['spec', 'req', 'ac', 'adr', 'task', 'plan', null]);
    expect(requirementOfCriterion('AC-1.2.3')).toBe('REQ-1.2');
    expect(specOfKey('AC-4.2.3')).toBe('SPEC-4');
    expect(refPath('P', 'REQ-1.8')).toBe('/projects/P/specs/SPEC-1?req=REQ-1.8#REQ-1.8');
    expect(refPath('P', 'REQ-1.26', { removed: true })).toBe('/projects/P/specs/SPEC-1#orphans');
    expect(refPath('P', 'AC-1.8.2')).toBe('/projects/P/specs/SPEC-1#AC-1.8.2');
    expect(refPath('P', 'ADR-15')).toBe('/projects/P/decisions/ADR-15');
    expect(refPath('P', 'TASK-2')).toBe('/projects/P/tasks/TASK-2');
    expect(refPath('P', 'PLAN-1')).toBe('/projects/P/plans/PLAN-1');
    expect(refPath('P', 'nope')).toBeNull();
    expect(limitList([1, 2, 3, 4, 5, 6], 4)).toEqual({ shown: [1, 2, 3, 4], more: 2 });
    expect(limitList([1], 4)).toEqual({ shown: [1], more: 0 });
  });

  it('client excerpt matches the server rule (first paragraph or list item)', () => {
    expect(
      plainExcerpt('## Decision\n\n- On approval of **N**, plans\n  are stale.\n- Second.'),
    ).toBe('On approval of N, plans are stale.');
    expect(plainExcerpt('Use [Postgres](http://x) with `pg`.\n\nMore.')).toBe(
      'Use Postgres with pg.',
    );
    expect(plainExcerpt('x '.repeat(400)).length).toBeLessThanOrEqual(280);
  });
});

describe('link grouping (P1.2, P1.5)', () => {
  const projectWide = [
    adr(1, 'accepted', 'project'),
    adr(2, 'accepted', 'project'),
    adr(7, 'accepted', 'project'),
  ];

  it('groups linked decisions by status and adds project-wide ones once', () => {
    const linked = [
      adr(15, 'accepted'),
      adr(7, 'accepted', 'project'),
      adr(20, 'proposed'),
      adr(3, 'superseded'),
      adr(4, 'rejected'),
    ];
    const g = decisionGroups(linked, projectWide);
    expect(g.linked.map((d) => d.key)).toEqual(['ADR-7', 'ADR-15']);
    expect(g.proposed.map((d) => d.key)).toEqual(['ADR-20']);
    expect(g.project.map((d) => d.key)).toEqual(['ADR-1', 'ADR-2']);
    expect(g.inactive.map((d) => d.key)).toEqual(['ADR-3', 'ADR-4']);
  });

  it('no linked decision: „Keine verknüpfte Entscheidung“ and all project-wide ones', () => {
    const g = decisionGroups([], projectWide);
    expect(g.linked).toEqual([]);
    expect(g.project).toHaveLength(3);
    expect(de['links.group.project'].replace('{n}', String(g.project.length))).toBe(
      'Gilt projektweit (3)',
    );
    // A non-accepted or spec-scoped entry in the project list is ignored.
    expect(
      decisionGroups([], [adr(9, 'proposed', 'project'), adr(10, 'accepted')]).project,
    ).toEqual([]);
  });

  it('task page shows exactly the decisions of the agent context bundle', () => {
    const cases: [DecisionSummary[], DecisionSummary[]][] = [
      [[], projectWide],
      [[adr(15, 'accepted'), adr(20, 'proposed')], projectWide],
      [[adr(7, 'accepted', 'project'), adr(3, 'superseded')], projectWide],
      [[adr(15, 'accepted')], []],
    ];
    for (const [linked, pw] of cases) {
      const shown = applicableKeys(decisionGroups(linked, pw));
      expect(new Set(shown)).toEqual(new Set(bundleDecisionKeys(linked, pw)));
      expect(shown).toHaveLength(new Set(shown).size);
    }
  });

  it('spec sidebar: spec-scoped, project-wide (also on specs without links), proposed, inactive', () => {
    const spec = [
      adr(15, 'accepted'),
      adr(5, 'accepted', 'project'),
      adr(20, 'proposed'),
      adr(3, 'superseded'),
    ];
    const g = sidebarGroups(spec, projectWide);
    expect(g.spec.map((d) => d.key)).toEqual(['ADR-15']);
    expect(g.project.map((d) => d.key)).toEqual(['ADR-1', 'ADR-2', 'ADR-5', 'ADR-7']);
    expect(g.proposed.map((d) => d.key)).toEqual(['ADR-20']);
    expect(g.inactive.map((d) => d.key)).toEqual(['ADR-3']);
    // SPEC-2 without own decisions still lists the project-wide ones.
    expect(sidebarGroups([], projectWide).project).toHaveLength(3);
  });

  it('tasks in panel order, evidence flattened, impact counts', () => {
    const tasks = [
      { key: 'TASK-1', status: 'done' as const, stale: false, evidence: 2 },
      { key: 'TASK-3', status: 'todo' as const, stale: true, evidence: 0 },
      { key: 'TASK-2', status: 'in_review' as const, stale: false, evidence: 0 },
    ];
    expect(sortPanelTasks(tasks).map((x) => x.key)).toEqual(['TASK-2', 'TASK-3', 'TASK-1']);
    expect(
      flattenEvidence([
        {
          ...tasks[0]!,
          evidenceItems: [
            { type: 'pr', url: 'https://x/pr/42', label: 'PR #42' },
            { type: 'test_run', url: 'https://ci/1', label: null },
          ],
        },
        tasks[1]!,
      ]),
    ).toEqual([
      { type: 'pr', url: 'https://x/pr/42', label: 'PR #42', task: 'TASK-1' },
      { type: 'test_run', url: 'https://ci/1', label: null, task: 'TASK-1' },
    ]);
    expect(impactSummary(tasks)).toEqual({ total: 3, done: 1, stale: 1 });
  });
});

describe('requirement strip and orphans (P1.3)', () => {
  const trace: SpecTrace = {
    spec: 'SPEC-1',
    decisions: [
      adr(8, 'accepted'),
      adr(20, 'proposed'),
      adr(4, 'rejected'),
      adr(5, 'accepted', 'project'),
    ],
    requirements: [
      { key: 'REQ-1.14', decisions: ['ADR-20', 'ADR-8', 'ADR-4'] },
      { key: 'REQ-1.8', decisions: [] },
      { key: 'REQ-1.26', decisions: ['ADR-5'] },
    ],
  };
  const coverage: CoverageView = {
    spec: 'SPEC-1',
    revision: 2,
    summary: {
      requirements: { total: 1, uncovered: 0, covered: 1, done: 0, evidenced: 0 },
      criteria: { total: 0, uncovered: 0, covered: 0, done: 0, evidenced: 0 },
    },
    requirements: [
      { key: 'REQ-1.8', priority: 'must', status: 'covered', tasks: ['TASK-2'], criteria: [] },
    ],
  };
  const tasks = [
    task('TASK-2', { requirements: ['REQ-1.8'], evidenceCount: 1 }),
    task('TASK-5', { requirements: ['REQ-1.26'] }),
  ];

  it('accepted solid and proposed dashed, rejected hidden; coverage only when given', () => {
    const m = stripModel('REQ-1.14', trace, coverage, tasks);
    expect(m.decisions.map((d) => [d.key, d.status])).toEqual([
      ['ADR-8', 'accepted'],
      ['ADR-20', 'proposed'],
    ]);
    expect(m.coverage).toBeNull();
    expect(stripModel('REQ-1.8', trace, coverage, tasks).coverage).toEqual({
      status: 'covered',
      tasks: ['TASK-2'],
      evidence: 1,
    });
    expect(stripModel('REQ-1.8', trace, undefined, tasks).coverage).toBeNull();
  });

  it('lists removed requirements with their decisions and tasks', () => {
    expect(orphanLinks(['REQ-1.8', 'REQ-1.14'], trace, tasks, 'SPEC-1')).toEqual([
      { key: 'REQ-1.26', decisions: ['ADR-5'], tasks: ['TASK-5'] },
    ]);
    expect(orphanLinks(['REQ-1.8', 'REQ-1.14', 'REQ-1.26'], trace, tasks, 'SPEC-1')).toEqual([]);
    // Tasks of other specs are not orphans of this one.
    expect(
      orphanLinks([], undefined, [task('TASK-9', { requirements: ['REQ-2.1'] })], 'SPEC-1'),
    ).toEqual([]);
  });
});

describe('key search and keyboard (P1.7, P1.8)', () => {
  it('parses keys case-insensitively, only whole well-formed keys', () => {
    expect(parseKeyQuery('REQ-1.8')).toEqual({ prefix: 'REQ', key: 'REQ-1.8' });
    expect(parseKeyQuery('  req-1.8 ')).toEqual({ prefix: 'REQ', key: 'REQ-1.8' });
    expect(parseKeyQuery('ac-1.8.2')?.key).toBe('AC-1.8.2');
    expect(parseKeyQuery('adr-15')?.key).toBe('ADR-15');
    expect(parseKeyQuery('TASK-2')?.key).toBe('TASK-2');
    expect(parseKeyQuery('plan-1')?.key).toBe('PLAN-1');
    expect(parseKeyQuery('SPEC-1')?.key).toBe('SPEC-1');
    for (const q of ['REQ-1', 'REQ-1.8.2', 'ADR-1.2', 'AC-1.8', 'REQ-0.1', 'foo', 'REQ-1.8 x', ''])
      expect(parseKeyQuery(q), q).toBeNull();
  });

  it('puts the exact key first as „Gehe zu“ and routes criteria and plans', () => {
    const hits: SearchHit[] = [
      { type: 'spec', key: 'SPEC-1', title: 'S', snippet: '', project: 'P' },
      {
        type: 'requirement',
        key: 'REQ-1.8',
        title: 'R',
        snippet: '',
        spec: 'SPEC-1',
        project: 'P',
      },
      { type: 'decision', key: 'ADR-2', title: 'D', snippet: '', project: 'P' },
    ];
    const groups = groupHits(hits, 'req-1.8');
    expect(groups.map((g) => g.type)).toEqual(['goto', 'spec', 'decision']);
    expect(groups[0]!.hits.map((h) => h.key)).toEqual(['REQ-1.8']);
    expect(groupHits(hits, 'REQ-9.9').map((g) => g.type)).toEqual([
      'spec',
      'requirement',
      'decision',
    ]);
    expect(groupHits(hits).map((g) => g.type)).toEqual(['spec', 'requirement', 'decision']);
    expect(hitPath(hits[1]!)).toBe('/projects/P/specs/SPEC-1?req=REQ-1.8#REQ-1.8');
    expect(
      hitPath({ type: 'criterion', key: 'AC-1.8.2', title: '', snippet: '', project: 'P' }),
    ).toBe('/projects/P/specs/SPEC-1#AC-1.8.2');
    expect(hitPath({ type: 'plan', key: 'PLAN-1', title: '', snippet: '', project: 'P' })).toBe(
      '/projects/P/plans/PLAN-1',
    );
    for (const g of ['goto', 'criterion', 'plan', 'task'])
      expect(de).toHaveProperty([`search.group.${g}`]);
    expect(de['search.goto']).toBe('Gehe zu {key}');
  });

  it('j/J move through requirements and stop at the ends', () => {
    const keys = ['REQ-1.1', 'REQ-1.2', 'REQ-1.3'];
    let cur: string | null = null;
    for (let i = 0; i < 3; i++) cur = nextRequirement(keys, cur, 1);
    expect(cur).toBe('REQ-1.3');
    expect(nextRequirement(keys, cur, 1)).toBeNull();
    expect(nextRequirement(keys, 'REQ-1.2', -1)).toBe('REQ-1.1');
    expect(nextRequirement(keys, null, -1)).toBe('REQ-1.3');
    expect(nextRequirement(keys, 'REQ-9.9', 1)).toBe('REQ-1.1');
    expect(nextRequirement([], null, 1)).toBeNull();
    for (const k of ['shortcuts.nextReq', 'shortcuts.prevReq', 'shortcuts.links', 'keys.shift'])
      expect(de).toHaveProperty([k]);
  });
});
