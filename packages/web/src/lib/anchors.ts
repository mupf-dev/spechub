import {
  TEXT_SECTIONS,
  type Anchor,
  type AnchorKind,
  type CommentThreadView,
  type SpecContent,
  type TextSection,
} from '../api/types';

const KINDS: AnchorKind[] = ['section', 'requirement', 'criterion'];

/** Stable string key of an anchor, e.g. `requirement:REQ-1.2` (used for maps and `data-anchor`). */
export const anchorKey = (a: Anchor) => `${a.kind}:${a.key}`;

/** Inverse of {@link anchorKey}; `null` for malformed input. */
export function parseAnchorKey(s: string | null | undefined): Anchor | null {
  if (!s) return null;
  const i = s.indexOf(':');
  if (i <= 0) return null;
  const kind = s.slice(0, i) as AnchorKind;
  const key = s.slice(i + 1);
  if (!KINDS.includes(kind) || !key) return null;
  if (kind === 'section' && !(TEXT_SECTIONS as readonly string[]).includes(key)) return null;
  return { kind, key };
}

/** DOM id of the anchored element on the spec page (requirements and criteria use their key). */
export const anchorDomId = (a: Anchor) => (a.kind === 'section' ? `sec-${a.key}` : a.key);
export const threadDomId = (id: string) => `thread-${id}`;
export const commentDomId = (id: string) => `comment-${id}`;
export const questionDomId = (id: string) => `question-${id}`;

/** All anchors of a revision in document order (sections, requirements with their criteria). */
export function anchorsOf(c: SpecContent): Anchor[] {
  const section = (key: TextSection): Anchor => ({ kind: 'section', key });
  const reqs = c.requirements.flatMap((r): Anchor[] => [
    { kind: 'requirement', key: r.key },
    ...r.criteria.map((ac): Anchor => ({ kind: 'criterion', key: ac.key })),
  ]);
  return [
    section('context'),
    section('goals'),
    section('nonGoals'),
    ...reqs,
    section('constraints'),
    section('openQuestions'),
  ];
}

/** Threads grouped by anchor key, in the order given. */
export function groupThreads(threads: CommentThreadView[]): Map<string, CommentThreadView[]> {
  const m = new Map<string, CommentThreadView[]>();
  for (const th of threads) {
    const k = anchorKey(th.anchor);
    const list = m.get(k);
    if (list) list.push(th);
    else m.set(k, [th]);
  }
  return m;
}

/** Threads to show: unresolved always, resolved only with `showResolved`. */
export const visibleThreads = (threads: CommentThreadView[], showResolved: boolean) =>
  showResolved ? threads : threads.filter((th) => !th.resolved);

export const openThreadCount = (threads: CommentThreadView[] | undefined) =>
  (threads ?? []).filter((th) => !th.resolved).length;
