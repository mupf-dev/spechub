import { describe, expect, it } from 'vitest';
import { initials, projectNav, projectOfPath } from '../src/lib/shell';

describe('app shell navigation', () => {
  it('reads the project key from the path', () => {
    expect(projectOfPath('/projects/SPECHUB/specs/SPEC-1')).toBe('SPECHUB');
    expect(projectOfPath('/projects/A%20B')).toBe('A B');
    expect(projectOfPath('/projects')).toBeNull();
    expect(projectOfPath('/reviews')).toBeNull();
  });

  it('marks the active sidebar entry', () => {
    expect(projectNav('/projects/P', '', 'P')).toEqual({ area: 'specs', exact: true, spec: null });
    expect(projectNav('/projects/P', '?tab=plans', 'P').area).toBe('plans');
    expect(projectNav('/projects/P', '?tab=members', 'P')).toEqual({
      area: 'settings',
      exact: false,
      spec: null,
    });
    expect(projectNav('/projects/P/specs/SPEC-2/diff', '', 'P')).toEqual({
      area: 'specs',
      exact: false,
      spec: 'SPEC-2',
    });
    expect(projectNav('/projects/P/tasks/TASK-1', '', 'P').area).toBe('plans');
    expect(projectNav('/projects/P/decisions/ADR-3', '', 'P').area).toBe('decisions');
    expect(projectNav('/projects/P/audit', '', 'P').area).toBe('audit');
    // Another route or another project: nothing active.
    expect(projectNav('/reviews', '', 'P').area).toBeNull();
    expect(projectNav('/projects/Q', '', 'P').area).toBeNull();
  });

  it('builds initials', () => {
    expect(initials('Lea Lead')).toBe('LL');
    expect(initials('spechub')).toBe('SP');
    expect(initials('ui-rev@example.test')).toBe('UR');
    expect(initials('  ')).toBe('?');
  });
});
