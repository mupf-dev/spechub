import type { AuditFilter } from '../api/types';

const enc = encodeURIComponent;

/** Query string for audit list/export: filter plus paging/format; empty values are omitted. */
export function auditQuery(
  filter: AuditFilter,
  extra: { cursor?: string | null; limit?: number; format?: 'csv' | 'json' } = {},
): string {
  const params: [string, string | number | null | undefined][] = [
    ['actorKind', filter.actorKind],
    ['actorId', filter.actorId?.trim()],
    ['action', filter.action?.trim()],
    ['objectType', filter.objectType?.trim()],
    ['objectId', filter.objectId?.trim()],
    ['from', filter.from],
    ['to', filter.to],
    ['format', extra.format],
    ['limit', extra.limit],
    ['cursor', extra.cursor],
  ];
  const parts = params
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${enc(k)}=${enc(String(v))}`);
  return parts.length ? `?${parts.join('&')}` : '';
}

/** `datetime-local` input value (local time) to ISO; `undefined` when empty or invalid. */
export function localToIso(v: string | undefined): string | undefined {
  if (!v) return undefined;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

export type JsonChange = {
  path: string;
  op: 'added' | 'removed' | 'changed';
  before?: unknown;
  after?: unknown;
};

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function flatten(v: unknown, path: string, out: Map<string, unknown>): void {
  if (isObj(v) && Object.keys(v).length > 0) {
    for (const [k, x] of Object.entries(v)) flatten(x, path ? `${path}.${k}` : k, out);
  } else if (Array.isArray(v) && v.length > 0) {
    v.forEach((x, i) => flatten(x, `${path}[${i}]`, out));
  } else {
    out.set(path, v);
  }
}

/**
 * Leaf-level differences between two JSON values (audit before/after). Paths use `a.b[0].c`;
 * the root itself is the empty path. `undefined`/`null` on one side counts as absent.
 */
export function jsonDiff(before: unknown, after: unknown): JsonChange[] {
  const a = new Map<string, unknown>();
  const b = new Map<string, unknown>();
  if (before !== undefined && before !== null) flatten(before, '', a);
  if (after !== undefined && after !== null) flatten(after, '', b);
  const paths = [...new Set([...a.keys(), ...b.keys()])].sort();
  const out: JsonChange[] = [];
  for (const p of paths) {
    const inA = a.has(p);
    const inB = b.has(p);
    if (inA && !inB) out.push({ path: p, op: 'removed', before: a.get(p) });
    else if (!inA && inB) out.push({ path: p, op: 'added', after: b.get(p) });
    else if (JSON.stringify(a.get(p)) !== JSON.stringify(b.get(p)))
      out.push({ path: p, op: 'changed', before: a.get(p), after: b.get(p) });
  }
  return out;
}

/** Compact one-line rendering of a leaf value. */
export const showValue = (v: unknown) =>
  v === undefined ? '' : typeof v === 'string' ? v : JSON.stringify(v);

/* Audit object ids follow the core convention `<PROJECT>/<SPEC-n>[/<rev>]`, `<PROJECT>/<ADR-n>`. */

export const specObjectId = (project: string, spec: string) => `${project}/${spec}`;
export const revisionObjectId = (project: string, spec: string, n: number) =>
  `${project}/${spec}/${n}`;
export const decisionObjectId = (project: string, adr: string) => `${project}/${adr}`;

/** Full audit object id from the project key and a short id (without project prefix). */
export const fullObjectId = (project: string, id: string) =>
  id.startsWith(`${project}/`) ? id : `${project}/${id}`;

/** UI path of the history page; the route carries the object id without the project prefix. */
export function historyPath(project: string, objectType: string, objectId: string): string {
  const prefix = `${project}/`;
  const short = objectId.startsWith(prefix) ? objectId.slice(prefix.length) : objectId;
  return `/projects/${enc(project)}/history/${enc(objectType)}/${short
    .split('/')
    .map(enc)
    .join('/')}`;
}

/** Object types with a history view in the UI. */
export const HISTORY_TYPES: readonly string[] = [
  'spec',
  'spec_revision',
  'decision',
  'plan',
  'task',
];

/** UI path of the audited object itself, if the UI has a page for it. */
export function objectPath(project: string, objectType: string, objectId: string): string | null {
  const [a, b] = fullObjectId(project, objectId).split('/').slice(1);
  const p = `/projects/${enc(project)}`;
  switch (objectType) {
    case 'project':
      return p;
    case 'spec':
      return a ? `${p}/specs/${enc(a)}` : null;
    case 'spec_revision':
      if (!a) return null;
      return b && /^\d+$/.test(b) ? `${p}/specs/${enc(a)}?revision=${b}` : `${p}/specs/${enc(a)}`;
    case 'decision':
      return a ? `${p}/decisions/${enc(a)}` : null;
    case 'plan':
      return a ? `${p}/plans/${enc(a)}` : null;
    case 'task':
      return a ? `${p}/tasks/${enc(a)}` : null;
    default:
      return null;
  }
}

/** Revision number named by a question follow-up key (`4`, `r4`, `SPEC-1/4`, `SPEC-1@r4`). */
export function followUpRevision(key: string): number | null {
  const m = /(?:^|[^\d.-])r?(\d+)$/.exec(key);
  return m ? Number(m[1]) : null;
}
