/** Pure helpers of the app shell (sidebar navigation). */

export type NavArea = 'specs' | 'decisions' | 'plans' | 'audit' | 'settings';

function decodeSafe(s: string): string | null {
  try {
    return decodeURIComponent(s);
  } catch {
    return null;
  }
}

/** Project key of a `/projects/:key/…` path, else null. */
export function projectOfPath(pathname: string): string | null {
  const m = /^\/projects\/([^/]+)/.exec(pathname);
  return m?.[1] ? decodeSafe(m[1]) : null;
}

/**
 * Which sidebar entry is active for a location: the area, whether the location is the
 * entry's own page (`aria-current="page"`), and the spec shown (for the spec sub-list).
 */
export function projectNav(
  pathname: string,
  search: string,
  project: string | null,
): { area: NavArea | null; exact: boolean; spec: string | null } {
  const none = { area: null, exact: false, spec: null };
  if (!project || projectOfPath(pathname) !== project) return none;
  const rest = pathname.replace(/^\/projects\/[^/]+/, '');
  const tab = new URLSearchParams(search).get('tab');
  if (rest === '' || rest === '/') {
    if (!tab || tab === 'specs') return { area: 'specs', exact: true, spec: null };
    if (tab === 'decisions' || tab === 'plans') return { area: tab, exact: true, spec: null };
    if (['settings', 'members', 'agents', 'webhooks'].includes(tab))
      return { area: 'settings', exact: tab === 'settings', spec: null };
    return none;
  }
  const seg = /^\/([^/]+)(?:\/([^/]+))?/.exec(rest);
  const kind = seg?.[1];
  if (kind === 'specs') {
    return { area: 'specs', exact: false, spec: seg?.[2] ? decodeSafe(seg[2]) : null };
  }
  if (kind === 'decisions') return { area: 'decisions', exact: false, spec: null };
  if (kind === 'plans' || kind === 'tasks') return { area: 'plans', exact: false, spec: null };
  if (kind === 'audit') return { area: 'audit', exact: true, spec: null };
  return none;
}

/** Up to two initials of a name („Lea Lead“ → „LL“, „spechub“ → „SP“). */
export function initials(name: string): string {
  const words = name
    .trim()
    .split(/[\s._@-]+/)
    .filter(Boolean);
  if (words.length === 0) return '?';
  if (words.length === 1) return words[0]!.slice(0, 2).toUpperCase();
  return (words[0]![0]! + words[1]![0]!).toUpperCase();
}
