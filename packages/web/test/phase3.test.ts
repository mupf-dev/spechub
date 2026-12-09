import { describe, expect, it } from 'vitest';
import { ApiError } from '../src/api/client';
import type { CommentThreadView, CommentView, Me, SpecContent } from '../src/api/types';
import { de } from '../src/i18n/de';
import {
  anchorDomId,
  anchorKey,
  anchorsOf,
  groupThreads,
  openThreadCount,
  parseAnchorKey,
  visibleThreads,
} from '../src/lib/anchors';
import {
  auditQuery,
  followUpRevision,
  fullObjectId,
  historyPath,
  jsonDiff,
  localToIso,
  objectPath,
  revisionObjectId,
  showValue,
} from '../src/lib/audit';
import {
  canEditComment,
  canResolveThread,
  eligibleReviewers,
  gateReasons,
  isOwnComment,
} from '../src/lib/review';

const me: Me = { id: 'u1', displayName: 'Ada', email: null };

const comment = (id: string, author: string, extra: Partial<CommentView> = {}): CommentView => ({
  id,
  threadId: 't1',
  parentId: null,
  anchor: { kind: 'requirement', key: 'REQ-1.2' },
  body: 'b',
  author,
  authorKind: 'human',
  createdAt: '2026-12-09T10:00:00Z',
  editedAt: null,
  version: 1,
  ...extra,
});

const thread = (
  id: string,
  anchor: CommentThreadView['anchor'],
  resolved = false,
  comments: CommentView[] = [comment('c1', 'Bob')],
): CommentThreadView => ({
  id,
  anchor,
  resolved,
  resolvedBy: null,
  resolvedAt: null,
  comments,
});

describe('anchor keys', () => {
  it('round-trips and rejects malformed keys', () => {
    const a = { kind: 'criterion', key: 'AC-1.2.3' } as const;
    expect(anchorKey(a)).toBe('criterion:AC-1.2.3');
    expect(parseAnchorKey(anchorKey(a))).toEqual(a);
    expect(parseAnchorKey('section:goals')).toEqual({ kind: 'section', key: 'goals' });
    expect(parseAnchorKey('section:requirements')).toBeNull();
    expect(parseAnchorKey('foo:REQ-1.1')).toBeNull();
    expect(parseAnchorKey('requirement:')).toBeNull();
    expect(parseAnchorKey(null)).toBeNull();
  });

  it('maps anchors to the DOM ids of the spec page', () => {
    expect(anchorDomId({ kind: 'section', key: 'context' })).toBe('sec-context');
    expect(anchorDomId({ kind: 'requirement', key: 'REQ-1.2' })).toBe('REQ-1.2');
  });

  it('lists anchors in document order', () => {
    const c: SpecContent = {
      context: '',
      goals: '',
      nonGoals: '',
      constraints: '',
      openQuestions: '',
      requirements: [
        {
          key: 'REQ-1.1',
          number: 1,
          priority: 'must',
          text: '',
          criteria: [{ key: 'AC-1.1.1', number: 1, text: '' }],
        },
      ],
    };
    expect(anchorsOf(c).map(anchorKey)).toEqual([
      'section:context',
      'section:goals',
      'section:nonGoals',
      'requirement:REQ-1.1',
      'criterion:AC-1.1.1',
      'section:constraints',
      'section:openQuestions',
    ]);
  });

  it('groups threads per anchor and counts open ones (AC-1.13.1)', () => {
    const req = { kind: 'requirement', key: 'REQ-1.2' } as const;
    const threads = [
      thread('t1', req),
      thread('t2', req, true),
      thread('t3', { kind: 'section', key: 'goals' }),
    ];
    const m = groupThreads(threads);
    expect(m.get('requirement:REQ-1.2')!.map((x) => x.id)).toEqual(['t1', 't2']);
    expect(openThreadCount(m.get('requirement:REQ-1.2'))).toBe(1);
    expect(openThreadCount(undefined)).toBe(0);
    expect(visibleThreads(m.get('requirement:REQ-1.2')!, false).map((x) => x.id)).toEqual(['t1']);
    expect(visibleThreads(m.get('requirement:REQ-1.2')!, true)).toHaveLength(2);
  });
});

describe('approval gate and permissions', () => {
  it('maps APPROVAL_BLOCKED details to gate reasons (AC-1.14.2)', () => {
    const err = new ApiError(409, {
      code: 'APPROVAL_BLOCKED',
      hint: 'resolve first',
      details: {
        openComments: [
          { id: 't1', anchor: { kind: 'requirement', key: 'REQ-1.2' } },
          { id: 't2', anchor: { kind: 'bogus', key: 'x' } },
          'not-an-object-id',
          { noId: true },
        ],
        blockingQuestions: [{ id: 'q1' }, { id: 7 }],
      },
    });
    expect(gateReasons(err)).toEqual({
      openComments: [
        { id: 't1', anchor: { kind: 'requirement', key: 'REQ-1.2' } },
        { id: 't2', anchor: null },
        { id: 'not-an-object-id', anchor: null },
      ],
      blockingQuestions: [{ id: 'q1' }, { id: '7' }],
    });
  });

  it('ignores other errors and tolerates missing details', () => {
    expect(gateReasons(new ApiError(409, { code: 'CONFLICT' }))).toBeNull();
    expect(gateReasons(new Error('x'))).toBeNull();
    expect(gateReasons(new ApiError(409, { code: 'APPROVAL_BLOCKED' }))).toEqual({
      openComments: [],
      blockingQuestions: [],
    });
  });

  it('offers only contributor+ members as reviewers', () => {
    const m = (userId: string, role: 'admin' | 'maintainer' | 'contributor' | 'reader') => ({
      userId,
      displayName: userId,
      email: null,
      role,
    });
    expect(
      eligibleReviewers([m('a', 'admin'), m('r', 'reader'), m('c', 'contributor')]).map(
        (x) => x.userId,
      ),
    ).toEqual(['a', 'c']);
  });

  it('recognises own comments by id or name and limits editing to unresolved threads', () => {
    const own = comment('c2', 'Ada');
    expect(isOwnComment(own, me)).toBe(true);
    expect(isOwnComment(comment('c3', 'x', { authorId: 'u1' }), me)).toBe(true);
    expect(isOwnComment(comment('c4', 'Ada', { authorId: 'u9' }), me)).toBe(false);
    const req = { kind: 'requirement', key: 'REQ-1.2' } as const;
    expect(canEditComment(own, thread('t', req, false, [own]), me)).toBe(true);
    expect(canEditComment(own, thread('t', req, true, [own]), me)).toBe(false);
  });

  it('lets root author, revision author and maintainers resolve', () => {
    const req = { kind: 'requirement', key: 'REQ-1.2' } as const;
    const byBob = thread('t', req);
    const byMe = thread('t', req, false, [comment('c1', 'Ada')]);
    expect(canResolveThread(byBob, me, 'contributor', 'Carl')).toBe(false);
    expect(canResolveThread(byMe, me, 'contributor', 'Carl')).toBe(true);
    expect(canResolveThread(byBob, me, 'contributor', 'Ada')).toBe(true);
    expect(canResolveThread(byBob, me, 'maintainer', 'Carl')).toBe(true);
    expect(canResolveThread(byMe, me, 'reader', 'Ada')).toBe(false);
  });
});

describe('audit helpers', () => {
  it('builds the audit query string from filter and paging', () => {
    expect(auditQuery({})).toBe('');
    expect(
      auditQuery(
        { actorKind: 'agent', action: ' spec. ', objectType: '', from: '2026-12-01T00:00:00.000Z' },
        { cursor: 'abc/1', limit: 50 },
      ),
    ).toBe(
      '?actorKind=agent&action=spec.&from=2026-12-01T00%3A00%3A00.000Z&limit=50&cursor=abc%2F1',
    );
    expect(auditQuery({ actorKind: '' }, { format: 'csv' })).toBe('?format=csv');
  });

  it('converts datetime-local values to ISO', () => {
    expect(localToIso('')).toBeUndefined();
    expect(localToIso('nonsense')).toBeUndefined();
    expect(localToIso('2026-12-09T10:30')).toBe(new Date('2026-12-09T10:30').toISOString());
  });

  it('diffs JSON before/after at leaf level', () => {
    expect(jsonDiff(null, null)).toEqual([]);
    expect(
      jsonDiff(
        { status: 'draft', tags: ['a'], meta: { n: 1 }, gone: true },
        { status: 'in_review', tags: ['a', 'b'], meta: { n: 1 } },
      ),
    ).toEqual([
      { path: 'gone', op: 'removed', before: true },
      { path: 'status', op: 'changed', before: 'draft', after: 'in_review' },
      { path: 'tags[1]', op: 'added', after: 'b' },
    ]);
    expect(jsonDiff(null, { a: 1 })).toEqual([{ path: 'a', op: 'added', after: 1 }]);
    expect(jsonDiff({ a: [] }, { a: [1] })).toEqual([
      { path: 'a', op: 'removed', before: [] },
      { path: 'a[0]', op: 'added', after: 1 },
    ]);
    expect(showValue('x')).toBe('x');
    expect(showValue({ a: 1 })).toBe('{"a":1}');
    expect(showValue(undefined)).toBe('');
  });

  it('builds history and object paths from audit object ids', () => {
    const id = revisionObjectId('SH', 'SPEC-1', 3);
    expect(id).toBe('SH/SPEC-1/3');
    expect(historyPath('SH', 'spec_revision', id)).toBe(
      '/projects/SH/history/spec_revision/SPEC-1/3',
    );
    expect(fullObjectId('SH', 'SPEC-1/3')).toBe('SH/SPEC-1/3');
    expect(fullObjectId('SH', 'SH/SPEC-1')).toBe('SH/SPEC-1');
    expect(objectPath('SH', 'spec_revision', id)).toBe('/projects/SH/specs/SPEC-1?revision=3');
    expect(objectPath('SH', 'decision', 'SH/ADR-2')).toBe('/projects/SH/decisions/ADR-2');
    expect(objectPath('SH', 'comment', 'SH/x')).toBeNull();
  });

  it('reads the revision number of a follow-up key', () => {
    expect(followUpRevision('4')).toBe(4);
    expect(followUpRevision('r4')).toBe(4);
    expect(followUpRevision('SPEC-1/4')).toBe(4);
    expect(followUpRevision('SPEC-1@r12')).toBe(12);
    expect(followUpRevision('SPEC-1')).toBeNull();
  });
});

describe('phase 3 catalogue', () => {
  it('has labels for actor kinds and question filters', () => {
    for (const k of ['human', 'agent', 'system']) expect(de).toHaveProperty([`actor.${k}`]);
    for (const f of ['open', 'answered', 'all']) expect(de).toHaveProperty([`questions.${f}`]);
  });
});
