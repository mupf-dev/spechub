import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { flattenCatalogDocument } from '../src/catalog-model.ts';
import {
  addDays,
  checkApplicability,
  coverageStatusOf,
  deadlineProblem,
  isGap,
  renderControlsSection,
  selectedControls,
  soaToCsv,
  type BundleControl,
} from '../src/compliance-model.ts';
import { applicabilityInputSchema } from '../src/compliance-schemas.ts';
import { parseInput } from '../src/services/input.ts';

/** Pure compliance rules (docs/contracts/phase7.md, test plan "Unit"). */
const TODAY = '2026-12-15';
const parse = (v: unknown) => parseInput(applicabilityInputSchema, v);
const owner = '00000000-0000-4000-8000-000000000001';

describe('deviation deadline window (ADR-23)', () => {
  it('accepts tomorrow and today + 365, rejects today and today + 366', () => {
    expect(addDays(TODAY, 365)).toBe('2027-12-15');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(deadlineProblem(TODAY, TODAY)).toMatch(/after today/);
    expect(deadlineProblem(addDays(TODAY, 1), TODAY)).toBeNull();
    expect(deadlineProblem(addDays(TODAY, 365), TODAY)).toBeNull();
    expect(deadlineProblem(addDays(TODAY, 366), TODAY)).toMatch(/365 days/);
  });

  it('AC-2.13.1: names every missing field', () => {
    const err = (v: unknown) => {
      try {
        checkApplicability(parse(v), TODAY);
        return null;
      } catch (e) {
        return (e as { details: { issues: { path: string }[] } }).details.issues.map((i) => i.path);
      }
    };
    expect(err({ status: 'deviation', justification: 'x', deviation: {} })).toEqual([
      'deviation.owner',
      'deviation.deadline',
    ]);
    expect(
      err({
        status: 'deviation',
        justification: 'x',
        deviation: { owner, deadline: '2027-01-01' },
      }),
    ).toBeNull();
    expect(err({ status: 'not_applicable' })).toEqual(['justification']);
    expect(err({ status: 'not_applicable', justification: 'x', scope: 'project' })).toEqual([
      'scope',
    ]);
    expect(err({ status: 'applicable' })).toEqual(['requirements']);
    expect(err({ status: 'applicable', scope: 'project' })).toBeNull();
    expect(err({ status: 'applicable', requirements: ['REQ-1.1'], deviation: { owner } })).toEqual([
      'deviation',
    ]);
  });

  it('normalises requirement order and scope defaults', () => {
    const a = checkApplicability(
      parse({ status: 'applicable', requirements: ['REQ-2.1', 'REQ-1.10', 'REQ-1.2', 'REQ-1.2'] }),
      TODAY,
    );
    expect(a).toMatchObject({
      scope: 'requirements',
      requirements: ['REQ-1.2', 'REQ-1.10', 'REQ-2.1'],
    });
  });
});

describe('coverage status derivation (REQ-2.5)', () => {
  const row = (over: Partial<Parameters<typeof coverageStatusOf>[0] & object> = {}) => ({
    status: 'applicable' as const,
    scope: 'requirements' as const,
    requirements: ['REQ-1.1'],
    deviationState: null,
    ...over,
  });
  it('derives every status', () => {
    expect(coverageStatusOf(null, [])).toBe('unmapped');
    expect(coverageStatusOf(row({ status: 'not_applicable', requirements: [] }), [])).toBe(
      'not_applicable',
    );
    expect(coverageStatusOf(row({ scope: 'project', requirements: [] }), [])).toBe('project_wide');
    expect(coverageStatusOf(row(), [])).toBe('mapped_uncovered');
    expect(coverageStatusOf(row(), [{ status: 'todo', evidence: 0 }])).toBe('covered');
    expect(
      coverageStatusOf(row(), [
        { status: 'done', evidence: 1 },
        { status: 'done', evidence: 0 },
      ]),
    ).toBe('done');
    expect(coverageStatusOf(row(), [{ status: 'done', evidence: 2 }])).toBe('evidenced');
    for (const [state, status] of [
      ['proposed', 'proposed_deviation'],
      ['approved', 'deviation'],
      ['overdue', 'deviation_overdue'],
    ] as const) {
      expect(coverageStatusOf(row({ status: 'deviation', deviationState: state }), [])).toBe(
        status,
      );
    }
    expect(isGap('deviation_overdue', false)).toBe(true);
    expect(isGap('proposed_deviation', false)).toBe(false);
    expect(isGap('covered', true)).toBe(true);
  });
});

describe('subscription selection (REQ-2.3)', () => {
  const content = flattenCatalogDocument({
    groups: [
      {
        id: 'G1',
        title: 'G1',
        groups: [{ id: 'G1.1', title: 'Sub', controls: [{ id: 'c3', title: 'C3' }] }],
        controls: [
          { id: 'c1', title: 'C1', controls: [{ id: 'c1.1', title: 'C1.1' }] },
          { id: 'c2', title: 'C2', withdrawn: true },
        ],
      },
      { id: 'G2', title: 'G2', controls: [{ id: 'c4', title: 'C4' }] },
    ],
    controls: [],
  });
  const ids = (sel: Parameters<typeof selectedControls>[1]) =>
    selectedControls(content, sel).map((x) => x.id);
  it('selects groups with subgroups, controls with sub-controls, never withdrawn ones', () => {
    expect(ids({ all: true })).toEqual(['c1', 'c1.1', 'c3', 'c4']);
    expect(ids({ groups: ['G1'], controls: [] })).toEqual(['c1', 'c1.1', 'c3']);
    expect(ids({ groups: ['G1.1'], controls: ['c1'] })).toEqual(['c1', 'c1.1', 'c3']);
    expect(ids({ groups: [], controls: ['c1.1', 'c2', 'c4'] })).toEqual(['c1.1', 'c4']);
  });
});

describe('context bundle section ## Controls (REQ-2.10, REQ-2.12, ADR-22)', () => {
  const base: BundleControl = {
    catalog: 'AIACT',
    revision: 2,
    id: 'Art.13',
    label: 'Art. 13',
    title: 'Transparency',
    statement: 'Provide information to deployers.',
    status: 'applicable',
    scope: 'requirements',
    requirements: ['REQ-1.1', 'REQ-1.2'],
    decision: 'ADR-3',
    deviation: null,
    stale: false,
  };
  it('renders mapped controls in full and project-wide ones in short form (golden file)', () => {
    const lines = renderControlsSection(
      [
        base,
        {
          ...base,
          id: 'Art.14',
          label: null,
          title: 'Human oversight',
          statement: '',
          status: 'deviation',
          scope: null,
          requirements: ['REQ-1.1'],
          decision: null,
          deviation: { deadline: '2027-02-28', state: 'approved' },
          stale: true,
        },
        {
          ...base,
          catalog: 'BSI',
          revision: 1,
          id: 'GC.1.1',
          label: 'GC.1.1',
          title: 'Proposed exception',
          statement: 'Line one.\n\nLine two.',
          status: 'deviation',
          scope: null,
          decision: null,
          deviation: { deadline: '2027-03-31', state: 'proposed' },
        },
      ],
      [
        {
          ...base,
          id: 'ORG.1',
          label: null,
          title: 'Hosting',
          statement: 'Host on the company forge.',
          scope: 'project',
          requirements: [],
          decision: null,
        },
        {
          ...base,
          id: 'ORG.2',
          label: null,
          title: 'Secrets',
          statement: 'No secrets in repositories.',
          status: 'deviation',
          scope: 'project',
          requirements: [],
          decision: null,
          deviation: { deadline: '2027-01-31', state: 'overdue' },
        },
      ],
    );
    const golden = readFileSync(
      new URL('./fixtures/context-controls.golden.md', import.meta.url),
      'utf8',
    );
    expect(`${lines.join('\n').trimEnd()}\n`).toBe(golden);
    expect(renderControlsSection([], [])).toEqual(['## Controls', '', '_None._', '']);
  });
});

describe('statement of applicability CSV', () => {
  it('quotes and neutralises formula cells', () => {
    const csv = soaToCsv({
      project: { key: 'P', name: 'P' },
      generatedAt: '2026-12-15T00:00:00.000Z',
      catalogs: [
        {
          key: 'K',
          title: 'K',
          revision: 1,
          controls: [
            {
              id: 'c1',
              title: '=HYPERLINK("x")',
              status: 'not_applicable',
              justification: 'a, b\nc',
              coverage: 'not_applicable',
              stale: false,
              tasks: [],
            },
          ],
        },
      ],
    });
    expect(csv.split('\r\n')[1]).toBe(
      `K,1,c1,,"'=HYPERLINK(""x"")",not_applicable,not_applicable,,,"a, b\nc",,,,,false,`,
    );
  });
});
