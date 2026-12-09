import { describe, expect, it } from 'vitest';
import {
  COVERAGE_STATUSES,
  EVIDENCE_TYPES,
  TASK_STATUSES,
  type CoverageRequirement,
  type Requirement,
  type SearchHit,
  type SpecDiff,
  type TaskSummary,
} from '../src/api/types';
import { de } from '../src/i18n/de';
import { objectPath, historyPath } from '../src/lib/audit';
import {
  coverageSegments,
  coverageSummary,
  coveredPercent,
  filterCoverage,
  summarizeCoverage,
} from '../src/lib/coverage';
import { groupHits, hitPath } from '../src/lib/search';
import {
  assigneeValue,
  boardMove,
  changedRequirementKeys,
  dependencyCandidates,
  dependencyRows,
  evidenceCount,
  groupByStatus,
  missingLinks,
  openDependencies,
  parseAssigneeValue,
  planTaskCounts,
  staleRows,
  statusOptions,
  taskPath,
  toggleCriterionLink,
  toggleRequirementLink,
} from '../src/lib/tasks';

const task = (key: string, status: TaskSummary['status'], extra: Partial<TaskSummary> = {}) =>
  ({
    key,
    plan: 'PLAN-1',
    title: `T ${key}`,
    status,
    assignee: null,
    stale: false,
    requirements: [],
    criteria: [],
    evidenceCount: 0,
    ...extra,
  }) satisfies TaskSummary;

describe('task status rules', () => {
  const byStatus = (opts: ReturnType<typeof statusOptions>) =>
    Object.fromEntries(opts.map((o) => [o.status, o]));

  it('offers all other statuses to contributors and marks the current one', () => {
    const o = byStatus(statusOptions({ status: 'todo', evidenceCount: 1 }, [], 'contributor'));
    expect(o.todo).toMatchObject({ enabled: false, block: 'current' });
    for (const s of ['in_progress', 'blocked', 'in_review', 'done'])
      expect(o[s]).toMatchObject({ enabled: true, force: false, block: null });
  });

  it('gates in_progress on unfinished dependencies but keeps blocked allowed', () => {
    const o = byStatus(
      statusOptions({ status: 'todo', evidenceCount: 0 }, ['TASK-2', 'TASK-3'], 'contributor'),
    );
    expect(o.in_progress).toMatchObject({
      enabled: false,
      block: 'dependencies',
      deps: ['TASK-2', 'TASK-3'],
    });
    expect(o.blocked).toMatchObject({ enabled: true, block: null });
  });

  it('done needs evidence; maintainers may force it', () => {
    const c = byStatus(statusOptions({ status: 'in_review', evidenceCount: 0 }, [], 'contributor'));
    expect(c.done).toMatchObject({ enabled: false, force: false, block: 'evidence' });
    const m = byStatus(statusOptions({ status: 'in_review', evidenceCount: 0 }, [], 'maintainer'));
    expect(m.done).toMatchObject({ enabled: true, force: true, block: 'evidence' });
    const a = byStatus(statusOptions({ status: 'in_review', evidenceCount: 0 }, [], 'admin'));
    expect(a.done).toMatchObject({ force: true });
  });

  it('readers cannot change status', () => {
    const o = statusOptions({ status: 'todo', evidenceCount: 3 }, [], 'reader');
    expect(o.every((x) => !x.enabled)).toBe(true);
    expect(o.filter((x) => x.block === 'permission')).toHaveLength(4);
    expect(statusOptions({ status: 'todo', evidenceCount: 3 }, [], null)[1]!.enabled).toBe(false);
  });
});

describe('dependencies', () => {
  const plan = [task('TASK-10', 'done'), task('TASK-2', 'in_progress'), task('TASK-1', 'todo')];

  it('resolves keys against the plan, sorted naturally; unknown keys are open', () => {
    const rows = dependencyRows(['TASK-10', 'TASK-2', 'TASK-99'], plan);
    expect(rows.map((r) => r.key)).toEqual(['TASK-2', 'TASK-10', 'TASK-99']);
    expect(rows[0]).toEqual({
      key: 'TASK-2',
      title: 'T TASK-2',
      status: 'in_progress',
      done: false,
    });
    expect(rows[1]!.done).toBe(true);
    expect(rows[2]).toEqual({ key: 'TASK-99', title: null, status: null, done: false });
    expect(openDependencies(rows)).toEqual(['TASK-2', 'TASK-99']);
  });

  it('candidates exclude the task itself', () => {
    expect(dependencyCandidates(plan, 'TASK-2').map((x) => x.key)).toEqual(['TASK-1', 'TASK-10']);
  });
});

describe('task board', () => {
  it('groups by status in workflow order including empty groups', () => {
    const g = groupByStatus([
      task('TASK-3', 'done'),
      task('TASK-1', 'todo'),
      task('TASK-2', 'todo'),
    ]);
    expect(g.map((x) => x.status)).toEqual(TASK_STATUSES);
    expect(g[0]!.tasks.map((x) => x.key)).toEqual(['TASK-1', 'TASK-2']);
    expect(g[4]!.tasks).toHaveLength(1);
    expect(g[1]!.tasks).toHaveLength(0);
  });

  const sizes = [2, 0, 1, 0, 3];

  it('columns: left/right skip empty columns and clamp the row', () => {
    expect(boardMove(sizes, { col: 0, row: 1 }, 'ArrowRight', 'columns')).toEqual({
      col: 2,
      row: 0,
    });
    expect(boardMove(sizes, { col: 2, row: 0 }, 'ArrowRight', 'columns')).toEqual({
      col: 4,
      row: 0,
    });
    expect(boardMove(sizes, { col: 4, row: 2 }, 'ArrowLeft', 'columns')).toEqual({
      col: 2,
      row: 0,
    });
    expect(boardMove(sizes, { col: 4, row: 0 }, 'ArrowRight', 'columns')).toBeNull();
    expect(boardMove(sizes, { col: 0, row: 0 }, 'ArrowLeft', 'columns')).toBeNull();
  });

  it('columns: up/down stay in the column', () => {
    expect(boardMove(sizes, { col: 0, row: 0 }, 'ArrowDown', 'columns')).toEqual({
      col: 0,
      row: 1,
    });
    expect(boardMove(sizes, { col: 0, row: 1 }, 'ArrowDown', 'columns')).toBeNull();
    expect(boardMove(sizes, { col: 4, row: 1 }, 'ArrowUp', 'columns')).toEqual({ col: 4, row: 0 });
    expect(boardMove(sizes, { col: 4, row: 0 }, 'ArrowUp', 'columns')).toBeNull();
  });

  it('list: up/down run through all groups; left/right are ignored', () => {
    expect(boardMove(sizes, { col: 0, row: 1 }, 'ArrowDown', 'list')).toEqual({ col: 2, row: 0 });
    expect(boardMove(sizes, { col: 2, row: 0 }, 'ArrowUp', 'list')).toEqual({ col: 0, row: 1 });
    expect(boardMove(sizes, { col: 4, row: 2 }, 'ArrowDown', 'list')).toBeNull();
    expect(boardMove(sizes, { col: 0, row: 0 }, 'ArrowRight', 'list')).toBeNull();
  });

  it('Home/End and unknown keys', () => {
    expect(boardMove(sizes, { col: 2, row: 0 }, 'Home', 'columns')).toEqual({ col: 0, row: 0 });
    expect(boardMove(sizes, { col: 2, row: 0 }, 'End', 'list')).toEqual({ col: 4, row: 2 });
    expect(boardMove(sizes, { col: 0, row: 0 }, 'Home', 'list')).toBeNull();
    expect(boardMove(sizes, { col: 0, row: 0 }, 'x', 'columns')).toBeNull();
    expect(boardMove([0, 0], { col: 0, row: 0 }, 'ArrowDown', 'list')).toBeNull();
  });
});

describe('plan list counts', () => {
  const base = { key: 'PLAN-1', spec: 'SPEC-1', revision: 2, title: 'P', stale: false };

  it('reads taskCounts, tasks or taskCount', () => {
    expect(planTaskCounts({ ...base, taskCounts: { todo: 2, done: 1 } })).toMatchObject({
      total: 3,
      done: 1,
      byStatus: { todo: 2, in_progress: 0, done: 1 },
    });
    expect(
      planTaskCounts({ ...base, tasks: [{ status: 'done' }, { status: 'blocked' }] }),
    ).toMatchObject({ total: 2, done: 1, byStatus: { blocked: 1 } });
    expect(planTaskCounts({ ...base, taskCount: 4 })).toMatchObject({ total: 4, done: 0 });
    expect(planTaskCounts(base)).toBeNull();
  });
});

describe('stale changes rendering model', () => {
  it('normalises text and object sides, derives the change kind and sorts by key', () => {
    const rows = staleRows([
      { key: 'REQ-1.10', change: 'changed', before: 'a', after: 'b' },
      {
        key: 'REQ-1.2',
        change: 'changed',
        before: { priority: 'must', text: 'x' },
        after: { priority: 'should', text: 'y' },
      },
      { key: 'AC-1.2.1', change: 'whatever', before: 'old', after: null },
      { key: 'AC-1.2.2', change: 'removed', before: { text: 'gone' }, after: undefined },
    ]);
    expect(rows.map((r) => r.key)).toEqual(['AC-1.2.1', 'AC-1.2.2', 'REQ-1.2', 'REQ-1.10']);
    expect(rows[0]).toMatchObject({
      kind: 'criterion',
      change: 'removed',
      before: 'old',
      after: null,
    });
    expect(rows[1]).toMatchObject({ change: 'removed', before: 'gone', after: null });
    expect(rows[2]).toMatchObject({
      kind: 'requirement',
      before: 'x',
      after: 'y',
      priorityBefore: 'must',
      priorityAfter: 'should',
    });
    expect(rows[3]).toMatchObject({ before: 'a', after: 'b', priorityBefore: null });
  });

  it('accepts missing changes and derives added', () => {
    expect(staleRows(null)).toEqual([]);
    expect(staleRows(undefined)).toEqual([]);
    expect(staleRows([{ key: 'REQ-2.1', change: '', before: null, after: 'n' }])[0]!.change).toBe(
      'added',
    );
  });

  it('changed requirement keys from a diff (incl. criteria-only changes)', () => {
    const d: SpecDiff = {
      sections: [],
      requirements: [
        { key: 'REQ-1.1', change: 'unchanged', before: null, after: null, criteria: [] },
        {
          key: 'REQ-1.3',
          change: 'unchanged',
          before: null,
          after: null,
          criteria: [{ key: 'AC-1.3.1', change: 'changed', before: 'a', after: 'b' }],
        },
        { key: 'REQ-1.2', change: 'removed', before: null, after: null, criteria: [] },
      ],
    };
    expect(changedRequirementKeys(d)).toEqual(['REQ-1.2', 'REQ-1.3']);
  });
});

describe('requirement/criterion links', () => {
  const req: Requirement = {
    key: 'REQ-1.2',
    number: 2,
    priority: 'must',
    text: 'r',
    criteria: [
      { key: 'AC-1.2.1', number: 1, text: 'a' },
      { key: 'AC-1.2.2', number: 2, text: 'b' },
    ],
  };

  it('a criterion implies its requirement', () => {
    expect(toggleCriterionLink({ requirements: [], criteria: [] }, 'REQ-1.2', 'AC-1.2.2')).toEqual({
      requirements: ['REQ-1.2'],
      criteria: ['AC-1.2.2'],
    });
    expect(
      toggleCriterionLink(
        { requirements: ['REQ-1.2'], criteria: ['AC-1.2.2'] },
        'REQ-1.2',
        'AC-1.2.2',
      ),
    ).toEqual({ requirements: ['REQ-1.2'], criteria: [] });
  });

  it('unchecking a requirement drops its criteria', () => {
    expect(
      toggleRequirementLink(
        { requirements: ['REQ-1.2', 'REQ-1.3'], criteria: ['AC-1.2.1', 'AC-1.3.1'] },
        req,
      ),
    ).toEqual({ requirements: ['REQ-1.3'], criteria: ['AC-1.3.1'] });
    expect(toggleRequirementLink({ requirements: ['REQ-1.10'], criteria: [] }, req)).toEqual({
      requirements: ['REQ-1.2', 'REQ-1.10'],
      criteria: [],
    });
  });

  it('missing links are keys not in the revision', () => {
    expect(
      missingLinks({ requirements: ['REQ-1.2', 'REQ-1.9'], criteria: ['AC-1.2.3'] }, [req]),
    ).toEqual(['AC-1.2.3', 'REQ-1.9']);
  });
});

describe('assignee and evidence helpers', () => {
  it('round-trips select values', () => {
    expect(assigneeValue(null)).toBe('');
    expect(assigneeValue({ kind: 'human', id: 'u1', label: 'Ada' })).toBe('human:u1');
    expect(parseAssigneeValue('human:u1')).toEqual({ kind: 'human', userId: 'u1' });
    expect(parseAssigneeValue('agent:a:b')).toEqual({ kind: 'agent', agentId: 'a:b' });
    expect(parseAssigneeValue('')).toBeNull();
    expect(parseAssigneeValue('human:')).toBeNull();
    expect(parseAssigneeValue('robot:x')).toBeNull();
  });

  it('reads trace evidence as count', () => {
    expect(evidenceCount(2)).toBe(2);
    expect(evidenceCount(true)).toBe(1);
    expect(evidenceCount(false)).toBe(0);
    expect(evidenceCount([{}, {}, {}])).toBe(3);
    expect(evidenceCount(undefined)).toBe(0);
  });
});

describe('coverage', () => {
  const rows: CoverageRequirement[] = [
    {
      key: 'REQ-1.1',
      priority: 'must',
      status: 'covered',
      tasks: ['TASK-1'],
      criteria: [
        { key: 'AC-1.1.1', status: 'covered', tasks: ['TASK-1'] },
        { key: 'AC-1.1.2', status: 'uncovered', tasks: [] },
      ],
    },
    { key: 'REQ-1.2', priority: 'should', status: 'evidenced', tasks: ['TASK-2'], criteria: [] },
    {
      key: 'REQ-1.3',
      priority: 'could',
      status: 'uncovered',
      tasks: [],
      criteria: [{ key: 'AC-1.3.1', status: 'uncovered', tasks: [] }],
    },
  ];

  it('summarises rows (AC-1.12.1: the third requirement is uncovered)', () => {
    const s = summarizeCoverage(rows);
    expect(s.requirements).toEqual({ total: 3, uncovered: 1, covered: 1, done: 0, evidenced: 1 });
    expect(s.criteria).toEqual({ total: 3, uncovered: 2, covered: 1, done: 0, evidenced: 0 });
    expect(coveredPercent(s.requirements)).toBe(67);
    expect(coveredPercent({ total: 0, uncovered: 0, covered: 0, done: 0, evidenced: 0 })).toBe(0);
  });

  it('prefers the server summary', () => {
    const summary = {
      requirements: { total: 9, uncovered: 9, covered: 0, done: 0, evidenced: 0 },
      criteria: { total: 0, uncovered: 0, covered: 0, done: 0, evidenced: 0 },
    };
    expect(coverageSummary({ spec: 'SPEC-1', revision: 1, summary, requirements: rows })).toBe(
      summary,
    );
  });

  it('segments in status order with percentages', () => {
    const segs = coverageSegments({ total: 4, uncovered: 1, covered: 1, done: 0, evidenced: 2 });
    expect(segs.map((s) => s.status)).toEqual(COVERAGE_STATUSES);
    expect(segs.map((s) => s.percent)).toEqual([25, 25, 0, 50]);
    expect(
      coverageSegments({ total: 0, uncovered: 0, covered: 0, done: 0, evidenced: 0 })[0]!.percent,
    ).toBe(0);
    expect(
      coverageSegments({ total: 3, uncovered: 1, covered: 2, done: 0, evidenced: 0 })[0]!.percent,
    ).toBe(33.3);
  });

  it('filter "only uncovered" keeps rows with uncovered parts and only uncovered criteria', () => {
    expect(filterCoverage(rows, false)).toBe(rows);
    const f = filterCoverage(rows, true);
    expect(f.map((r) => r.key)).toEqual(['REQ-1.1', 'REQ-1.3']);
    expect(f[0]!.criteria.map((c) => c.key)).toEqual(['AC-1.1.2']);
    expect(f[1]!.criteria.map((c) => c.key)).toEqual(['AC-1.3.1']);
  });
});

describe('search, history and paths for tasks', () => {
  it('groups task hits last and links them', () => {
    const hits: SearchHit[] = [
      { type: 'task', key: 'TASK-3', title: 't', snippet: '' },
      { type: 'spec', key: 'SPEC-1', title: 's', snippet: '' },
    ];
    expect(groupHits(hits).map((g) => g.type)).toEqual(['spec', 'task']);
    expect(hitPath(hits[0]!, 'P')).toBe('/projects/P/tasks/TASK-3');
    expect(taskPath('P', 'TASK-3')).toBe('/projects/P/tasks/TASK-3');
  });

  it('history and object paths for plans and tasks', () => {
    expect(historyPath('P', 'task', 'P/TASK-3')).toBe('/projects/P/history/task/TASK-3');
    expect(objectPath('P', 'plan', 'P/PLAN-2')).toBe('/projects/P/plans/PLAN-2');
    expect(objectPath('P', 'task', 'TASK-3')).toBe('/projects/P/tasks/TASK-3');
  });
});

describe('phase-4 catalogue coverage', () => {
  it('covers task statuses, evidence types and coverage statuses', () => {
    for (const s of TASK_STATUSES) expect(de).toHaveProperty([`taskStatus.${s}`]);
    for (const e of EVIDENCE_TYPES) expect(de).toHaveProperty([`evidence.type.${e}`]);
    for (const c of COVERAGE_STATUSES) expect(de).toHaveProperty([`coverage.${c}`]);
    expect(de).toHaveProperty(['search.group.task']);
    expect(de['spec.view.coverage']).toBe('Abdeckung');
  });
});
