import type { DecisionStatus, RequirementState, TaskStatus } from '../api/types';
import { t } from '../i18n';
import { decisionPath, requirementPath, specOfRequirement, specPath } from './decision';
import { planPath, taskPath } from './tasks';

/**
 * Reference chips (UX P1.1, docs/ux/traceability-ux.md): every reference to a spec,
 * requirement, criterion, decision, task or plan is shown with type, key, short title and
 * status. This module holds the pure parts: key parsing, the display model and routes.
 */
export type RefKind = 'spec' | 'req' | 'ac' | 'adr' | 'task' | 'plan';

const KIND_RE: [RefKind, RegExp][] = [
  ['spec', /^SPEC-\d+$/],
  ['req', /^REQ-\d+\.\d+$/],
  ['ac', /^AC-\d+\.\d+\.\d+$/],
  ['adr', /^ADR-\d+$/],
  ['task', /^TASK-\d+$/],
  ['plan', /^PLAN-\d+$/],
];

/** Kind of a key (`REQ-1.2` → `req`); null for anything else. */
export function refKindOf(key: string): RefKind | null {
  for (const [kind, re] of KIND_RE) if (re.test(key)) return kind;
  return null;
}

/** `AC-1.2.3` → `REQ-1.2`; null for other keys. */
export function requirementOfCriterion(ac: string): string | null {
  const m = /^AC-(\d+)\.(\d+)\.\d+$/.exec(ac);
  return m ? `REQ-${m[1]}.${m[2]}` : null;
}

/** Spec key of a REQ or AC key. */
export function specOfKey(key: string): string | null {
  const req = key.startsWith('AC-') ? requirementOfCriterion(key) : key;
  return req ? specOfRequirement(req) : null;
}

/** Status of the referenced object, as far as the list it comes from knows it. */
export type RefStatus = DecisionStatus | TaskStatus;

/**
 * State of a requirement/criterion link (`removed`, `draft_only`) or of a task (`stale`).
 * `revision` is the revision the state refers to (removed in r{n}, only in draft r{n}).
 */
export type RefChipInput = {
  kind: RefKind;
  refKey: string;
  title?: string | null;
  status?: RefStatus | null;
  state?: RequirementState | 'stale' | null;
  /** removed: the revision without it; draft_only: the draft revision. */
  revision?: number | null;
  /** Superseded decisions: the successor. */
  supersededBy?: string | null;
};

export type ChipModel = {
  /** CSS classes (kind, status, state). */
  className: string;
  /** Decorative glyph next to the key; status is never colour-only. */
  glyph: string;
  /** Title shortened to about 28 characters (empty when none). */
  shortTitle: string;
  /** Status/state texts (shown in the peek, part of the accessible name). */
  statusTexts: string[];
  /** Accessible name: key, full title, status texts. */
  ariaLabel: string;
  /** The key is struck through (removed requirement, superseded decision). */
  struck: boolean;
};

export const TITLE_MAX = 28;

/** Shortens text to `max` characters at a word boundary, with `…`. */
export function shorten(text: string, max = TITLE_MAX): string {
  const s = text.replace(/\s+/g, ' ').trim();
  if (s.length <= max) return s;
  const cut = s.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.5 ? cut.slice(0, space) : cut).replace(/[\s,;:.–-]+$/, '')}…`;
}

/** First line of a (Markdown) text without leading list/heading marks. */
export function firstLine(text: string): string {
  const line =
    text
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l !== '') ?? '';
  return line
    .replace(/^(#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s?)/, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/`+([^`]*)`+/g, '$1')
    .replace(/(\*\*|__)(.+?)\1/g, '$2');
}

const DECISION_GLYPH: Record<DecisionStatus, string> = {
  accepted: '✓',
  proposed: '◌',
  superseded: '→',
  rejected: '✕',
};

function decisionText(status: DecisionStatus, supersededBy?: string | null): string {
  if (status === 'proposed') return t('ref.notBinding');
  if (status === 'superseded' && supersededBy) return t('ref.supersededBy', { key: supersededBy });
  return t(`decisionStatus.${status}` as const);
}

const isDecisionStatus = (s: unknown): s is DecisionStatus =>
  s === 'accepted' || s === 'proposed' || s === 'superseded' || s === 'rejected';
const isTaskStatus = (s: unknown): s is TaskStatus =>
  s === 'todo' || s === 'in_progress' || s === 'blocked' || s === 'in_review' || s === 'done';

/** Display model of a reference chip (P1.1 table "Kind/state"). */
export function chipModel(c: RefChipInput): ChipModel {
  const classes = ['ref', `ref-${c.kind}`];
  const texts: string[] = [];
  let glyph = '';
  let struck = false;
  if (c.kind === 'adr' && isDecisionStatus(c.status)) {
    classes.push(`ref-${c.status}`);
    glyph = DECISION_GLYPH[c.status];
    texts.push(decisionText(c.status, c.supersededBy));
    if (c.status === 'superseded') struck = true;
  }
  if (c.kind === 'task' && isTaskStatus(c.status)) {
    classes.push(`ref-t-${c.status}`);
    texts.push(t(`taskStatus.${c.status}` as const));
  }
  if (c.state === 'stale') {
    classes.push('ref-stale');
    texts.push(t('stale.badge'));
  } else if (c.state === 'removed') {
    classes.push('ref-removed');
    struck = true;
    texts.push(c.revision != null ? t('ref.removedIn', { n: c.revision }) : t('ref.removed'));
  } else if (c.state === 'draft_only') {
    classes.push('ref-draft');
    texts.push(c.revision != null ? t('ref.draftOnly', { n: c.revision }) : t('ref.draftOnlyAny'));
  }
  const title = (c.title ?? '').trim();
  return {
    className: classes.join(' '),
    glyph,
    shortTitle: title ? shorten(firstLine(title)) : '',
    statusTexts: texts,
    ariaLabel: [c.refKey, title ? firstLine(title) : null, ...texts].filter(Boolean).join(' – '),
    struck,
  };
}

/**
 * Route of a reference. Requirements open the spec with the Verknüpfungen panel; criteria the
 * spec at the criterion; removed requirements the spec's orphan block (`#orphans`).
 */
export function refPath(
  project: string,
  key: string,
  opts: { spec?: string | null; removed?: boolean } = {},
): string | null {
  switch (refKindOf(key)) {
    case 'spec':
      return specPath(project, key);
    case 'req': {
      const spec = opts.spec ?? specOfRequirement(key);
      if (!spec) return null;
      return opts.removed
        ? `${specPath(project, spec)}#orphans`
        : requirementPath(project, key, spec);
    }
    case 'ac': {
      const spec = opts.spec ?? specOfKey(key);
      if (!spec) return null;
      return opts.removed
        ? `${specPath(project, spec)}#orphans`
        : `${specPath(project, spec)}#${encodeURIComponent(key)}`;
    }
    case 'adr':
      return decisionPath(project, key);
    case 'task':
      return taskPath(project, key);
    case 'plan':
      return planPath(project, key);
    default:
      return null;
  }
}

/** First `limit` items and the number of the rest ("+n"). */
export function limitList<T>(items: T[], limit: number): { shown: T[]; more: number } {
  if (items.length <= limit) return { shown: items, more: 0 };
  return { shown: items.slice(0, limit), more: items.length - limit };
}

/**
 * Plain-text excerpt of a decision text (client-side twin of the server's B1 excerpt, for
 * views that only have the full decision): first paragraph or first list item, at most
 * `max` characters.
 */
export function plainExcerpt(markdown: string, max = 280): string {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const block: string[] = [];
  let fence = false;
  for (const raw of lines) {
    if (/^\s{0,3}(```|~~~)/.test(raw)) {
      if (block.length) break;
      fence = !fence;
      continue;
    }
    if (fence) continue;
    const line = raw.replace(/^\s{0,3}>\s?/, '');
    if (!line.trim() || /^\s{0,3}#{1,6}(\s|$)/.test(line)) {
      if (block.length) break;
      continue;
    }
    const item = /^\s{0,3}(?:[-*+]|\d{1,9}[.)])\s+/.exec(line);
    if (item) {
      if (block.length) break;
      block.push(line.slice(item[0].length));
      continue;
    }
    block.push(line.trim());
  }
  const text = block
    .join(' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/`+([^`]*)`+/g, '$1')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(^|\W)[*_]([^*_\s][^*_]*?)[*_](?=\W|$)/g, '$1$2')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length <= max ? text : shorten(text, max);
}
