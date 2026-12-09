import { describe, expect, it } from 'vitest';
import type { SpecDiff } from '../src/api/types';
import { countChanges, lineDiff, onlyChanged, requirementDisplayChange } from '../src/lib/textdiff';
import { lacksGivenWhenThen, move, toDraft, toInput } from '../src/lib/draft';
import { isSafeLink, renderMarkdown } from '../src/lib/markdown';

const diff: SpecDiff = {
  sections: [
    { section: 'context', change: 'unchanged', before: 'a', after: 'a' },
    { section: 'goals', change: 'changed', before: 'x', after: 'y' },
  ],
  requirements: [
    {
      key: 'REQ-1.1',
      change: 'unchanged',
      before: { priority: 'must', text: 't' },
      after: { priority: 'must', text: 't' },
      criteria: [
        { key: 'AC-1.1.1', change: 'unchanged', before: 'c', after: 'c' },
        { key: 'AC-1.1.2', change: 'added', before: null, after: 'new' },
      ],
    },
    {
      key: 'REQ-1.2',
      change: 'changed',
      before: { priority: 'must', text: 'old' },
      after: { priority: 'must', text: 'new' },
      criteria: [],
    },
    {
      key: 'REQ-1.3',
      change: 'unchanged',
      before: { priority: 'could', text: 'z' },
      after: { priority: 'could', text: 'z' },
      criteria: [],
    },
  ],
};

describe('diff helpers', () => {
  it('lineDiff marks added and removed lines', () => {
    expect(lineDiff('a\nb\nc', 'a\nB\nc')).toEqual([
      { op: 'same', text: 'a' },
      { op: 'del', text: 'b' },
      { op: 'add', text: 'B' },
      { op: 'same', text: 'c' },
    ]);
    expect(lineDiff(null, 'x')).toEqual([{ op: 'add', text: 'x' }]);
    expect(lineDiff('x', null)).toEqual([{ op: 'del', text: 'x' }]);
  });

  it('counts changes per level (AC-1.6.1 shape)', () => {
    const c = countChanges(diff);
    expect(c.sections.changed).toBe(1);
    expect(c.requirements.changed).toBe(1);
    expect(c.criteria.added).toBe(1);
  });

  it('flags requirements whose criteria changed and filters unchanged items', () => {
    expect(requirementDisplayChange(diff.requirements[0]!)).toBe('criteria');
    expect(requirementDisplayChange(diff.requirements[2]!)).toBe('unchanged');
    const f = onlyChanged(diff);
    expect(f.sections.map((s) => s.section)).toEqual(['goals']);
    expect(f.requirements.map((r) => r.key)).toEqual(['REQ-1.1', 'REQ-1.2']);
    expect(f.requirements[0]!.criteria.map((c) => c.key)).toEqual(['AC-1.1.2']);
  });
});

describe('draft helpers', () => {
  it('keeps existing numbers and omits them for new items', () => {
    const d = toDraft({
      context: 'c',
      goals: '',
      nonGoals: '',
      constraints: '',
      openQuestions: '',
      requirements: [
        {
          key: 'REQ-1.1',
          number: 1,
          priority: 'must',
          text: 'r',
          criteria: [{ key: 'AC-1.1.1', number: 1, text: 'a' }],
        },
      ],
    });
    d.requirements.push({
      uid: 'x',
      number: null,
      priority: 'should',
      text: 'n',
      criteria: [{ uid: 'y', number: null, text: 'k' }],
    });
    const input = toInput(d);
    expect(input.requirements[0]).toEqual({
      number: 1,
      priority: 'must',
      text: 'r',
      criteria: [{ number: 1, text: 'a' }],
    });
    expect(input.requirements[1]).toEqual({
      priority: 'should',
      text: 'n',
      criteria: [{ text: 'k' }],
    });
  });

  it('move reorders and ignores out-of-range targets', () => {
    expect(move([1, 2, 3], 0, 1)).toEqual([2, 1, 3]);
    expect(move([1, 2, 3], 0, -1)).toEqual([1, 2, 3]);
  });

  it('detects missing Given/When/Then (AC-1.4.2)', () => {
    expect(lacksGivenWhenThen('Given a spec, when saved, then it is stored.')).toBe(false);
    expect(lacksGivenWhenThen('Gegeben eine Spec, wenn gespeichert, dann gespeichert.')).toBe(
      false,
    );
    expect(lacksGivenWhenThen('Must be fast.')).toBe(true);
    expect(lacksGivenWhenThen('')).toBe(false);
  });
});

describe('markdown', () => {
  it('escapes raw HTML and drops unsafe links', () => {
    expect(renderMarkdown('<script>x</script>')).not.toContain('<script>');
    expect(renderMarkdown('[a](javascript:alert(1))')).not.toContain('href="javascript');
    expect(renderMarkdown('[a](https://example.org)')).toContain(
      'rel="noopener noreferrer nofollow"',
    );
    expect(isSafeLink('/projects/A')).toBe(true);
    expect(isSafeLink('data:text/html,x')).toBe(false);
  });
});
