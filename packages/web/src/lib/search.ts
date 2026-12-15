import { SEARCH_TYPES, type SearchHit, type SearchType } from '../api/types';
import { catalogPath } from './catalogs';
import { decisionPath, requirementPath, specOfRequirement, specPath } from './decision';
import { specOfKey } from './refs';
import { planPath, taskPath } from './tasks';

/** `goto`: the exact key match („Gehe zu {key}“), always first. */
export type HitGroup = { type: SearchType | 'goto'; hits: SearchHit[] };

export type KeyQuery = { prefix: 'SPEC' | 'REQ' | 'AC' | 'ADR' | 'TASK' | 'PLAN'; key: string };

const KEY_QUERY = /^(SPEC|REQ|AC|ADR|TASK|PLAN)-([1-9]\d*)(\.[1-9]\d*)?(\.[1-9]\d*)?$/i;
const PARTS: Record<KeyQuery['prefix'], number> = {
  SPEC: 1,
  ADR: 1,
  TASK: 1,
  PLAN: 1,
  REQ: 2,
  AC: 3,
};

/**
 * The query as an object key (UX P1.7/B5), case-insensitive and trimmed: `req-1.8` →
 * `REQ-1.8`. Null when it is not exactly one well-formed key.
 */
export function parseKeyQuery(q: string): KeyQuery | null {
  const m = KEY_QUERY.exec(q.trim());
  if (!m) return null;
  const prefix = m[1]!.toUpperCase() as KeyQuery['prefix'];
  const parts = 1 + (m[3] ? 1 : 0) + (m[4] ? 1 : 0);
  if (parts !== PARTS[prefix] || (m[4] && !m[3])) return null;
  return { prefix, key: `${prefix}-${m[2]}${m[3] ?? ''}${m[4] ?? ''}` };
}

/**
 * Groups hits by type in a fixed order (specs, requirements, criteria, decisions, plans,
 * tasks, controls); keeps rank order. When `query` is a key and a hit has that key, it is pulled into
 * a leading `goto` group.
 */
export function groupHits(hits: SearchHit[], query?: string): HitGroup[] {
  const k = query ? parseKeyQuery(query) : null;
  const exact = k ? hits.find((h) => h.key === k.key) : undefined;
  const rest = exact ? hits.filter((h) => h !== exact) : hits;
  const groups: HitGroup[] = SEARCH_TYPES.map((type) => ({
    type,
    hits: rest.filter((h) => h.type === type),
  })).filter((g) => g.hits.length > 0);
  return exact ? [{ type: 'goto', hits: [exact] }, ...groups] : groups;
}

/** Hits in display order (as rendered by `groupHits`), for keyboard navigation. */
export const flattenGroups = (groups: HitGroup[]): SearchHit[] => groups.flatMap((g) => g.hits);

/**
 * Route for a hit. The project comes from the hit, else from the current page; without either
 * the hit cannot be opened (null).
 */
export function hitPath(hit: SearchHit, currentProject?: string | null): string | null {
  // Controls of approved catalog revisions live at workspace level (phase 7).
  if (hit.type === 'control')
    return hit.catalog
      ? catalogPath(hit.catalog, { revision: hit.revision, control: hit.key })
      : null;
  const project = hit.project ?? currentProject;
  if (!project) return null;
  switch (hit.type) {
    case 'spec':
      return hit.revision != null
        ? `${specPath(project, hit.key)}?revision=${hit.revision}`
        : specPath(project, hit.key);
    case 'decision':
      return decisionPath(project, hit.key);
    case 'requirement':
      return requirementPath(project, hit.key, hit.spec ?? specOfRequirement(hit.key));
    case 'task':
      return taskPath(project, hit.key);
    case 'plan':
      return planPath(project, hit.key);
    case 'criterion': {
      const spec = hit.spec ?? specOfKey(hit.key);
      return spec ? `${specPath(project, spec)}#${encodeURIComponent(hit.key)}` : null;
    }
    default:
      return null;
  }
}

export type SnippetPart = { text: string; mark: boolean };

/**
 * Splits a snippet into plain and highlighted parts. `ts_headline` marks matches with
 * `<b>…</b>` by default; `<mark>` is accepted too. Everything is rendered as text, so other
 * markup in the snippet is shown literally and never interpreted.
 */
export function snippetParts(snippet: string): SnippetPart[] {
  const parts: SnippetPart[] = [];
  const re = /<(b|mark)>([\s\S]*?)<\/\1>/g;
  let last = 0;
  for (const m of snippet.matchAll(re)) {
    if (m.index > last) parts.push({ text: snippet.slice(last, m.index), mark: false });
    if (m[2]) parts.push({ text: m[2], mark: true });
    last = m.index + m[0].length;
  }
  if (last < snippet.length) parts.push({ text: snippet.slice(last), mark: false });
  return parts;
}

/** Search only for meaningful input (at least two non-blank characters). */
export const isSearchable = (q: string) => q.trim().length >= 2;
