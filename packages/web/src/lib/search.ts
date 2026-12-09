import { SEARCH_TYPES, type SearchHit, type SearchType } from '../api/types';
import { decisionPath, requirementPath, specOfRequirement, specPath } from './decision';
import { taskPath } from './tasks';

export type HitGroup = { type: SearchType; hits: SearchHit[] };

/** Groups hits by type in a fixed order (specs, requirements, decisions, tasks); keeps rank order. */
export function groupHits(hits: SearchHit[]): HitGroup[] {
  return SEARCH_TYPES.map((type) => ({ type, hits: hits.filter((h) => h.type === type) })).filter(
    (g) => g.hits.length > 0,
  );
}

/** Hits in display order (as rendered by `groupHits`), for keyboard navigation. */
export const flattenGroups = (groups: HitGroup[]): SearchHit[] => groups.flatMap((g) => g.hits);

/**
 * Route for a hit. The project comes from the hit, else from the current page; without either
 * the hit cannot be opened (null).
 */
export function hitPath(hit: SearchHit, currentProject?: string | null): string | null {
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
