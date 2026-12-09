import type {
  AuthConfig,
  DecisionFilter,
  DecisionInput,
  DecisionSummary,
  DecisionView,
  ExternalRefInput,
  ExternalRefView,
  RequirementTrace,
  SearchHit,
  SearchType,
  SpecTrace,
  Me,
  MemberView,
  Page,
  Problem,
  ProjectRole,
  ProjectView,
  RevisionSummary,
  SpecContentInput,
  SpecDiff,
  SpecSummary,
  SpecView,
  UserView,
} from './types';

/** Error carrying the RFC 9457 problem document returned by the server. */
export class ApiError extends Error {
  readonly status: number;
  readonly problem: Problem;
  constructor(status: number, problem: Problem) {
    super(problem.detail ?? problem.title ?? `HTTP ${status}`);
    this.name = 'ApiError';
    this.status = status;
    this.problem = problem;
  }
}

type RequestOptions = {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  /** Raw text body (e.g. Markdown import). */
  text?: { body: string; contentType: string };
  /** Object version; sent as `If-Match: "<version>"`. */
  ifMatch?: number;
};

export const etag = (version: number) => `"${version}"`;

export async function request<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const method = opts.method ?? 'GET';
  const headers: Record<string, string> = { Accept: 'application/json' };
  let body: string | undefined;
  if (method !== 'GET') headers['X-Requested-With'] = 'spechub';
  if (opts.text) {
    headers['Content-Type'] = opts.text.contentType;
    body = opts.text.body;
  } else if (method === 'POST' || method === 'PUT' || method === 'PATCH') {
    // Always send a JSON body for writes; Fastify rejects an empty JSON body.
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.body ?? {});
  }
  if (opts.ifMatch !== undefined) headers['If-Match'] = etag(opts.ifMatch);

  let res: Response;
  try {
    res = await fetch(path, { method, headers, body, credentials: 'same-origin' });
  } catch {
    throw new ApiError(0, { code: 'NETWORK', title: 'Network error' });
  }
  if (!res.ok) throw new ApiError(res.status, await readProblem(res));
  if (res.status === 204) return undefined as T;
  const type = res.headers.get('Content-Type') ?? '';
  if (type.includes('json')) return (await res.json()) as T;
  return (await res.text()) as T;
}

async function readProblem(res: Response): Promise<Problem> {
  try {
    const type = res.headers.get('Content-Type') ?? '';
    if (type.includes('json')) {
      const p = (await res.json()) as Problem;
      return { ...p, status: p.status ?? res.status };
    }
  } catch {
    // fall through
  }
  return { status: res.status, title: res.statusText };
}

const enc = encodeURIComponent;
const P = (key: string) => `/api/v1/projects/${enc(key)}`;
const S = (key: string, spec: string) => `${P(key)}/specs/${enc(spec)}`;
const D = (key: string, adr: string) => `${P(key)}/decisions/${enc(adr)}`;

export type RevisionRef = number | 'approved' | 'latest';

export const api = {
  me: () => request<Me>('/auth/me'),
  authConfig: () => request<AuthConfig>('/auth/config'),
  devLogin: (email: string, displayName: string) =>
    request<unknown>('/auth/dev-login', { method: 'POST', body: { email, displayName } }),
  logout: () => request<unknown>('/auth/logout', { method: 'POST' }),

  users: () => request<Page<UserView>>('/api/v1/users'),

  projects: () => request<Page<ProjectView>>('/api/v1/projects'),
  createProject: (input: { key: string; name: string; description: string }) =>
    request<ProjectView>('/api/v1/projects', { method: 'POST', body: input }),
  project: (key: string) => request<ProjectView>(P(key)),
  updateProject: (
    key: string,
    input: Partial<
      Pick<ProjectView, 'name' | 'description' | 'requiredApprovals' | 'authorMayApprove'>
    >,
    version: number,
  ) => request<ProjectView>(P(key), { method: 'PATCH', body: input, ifMatch: version }),
  members: (key: string) => request<Page<MemberView>>(`${P(key)}/members`),
  setMember: (key: string, userId: string, role: ProjectRole) =>
    request<unknown>(`${P(key)}/members/${enc(userId)}`, { method: 'PUT', body: { role } }),
  removeMember: (key: string, userId: string) =>
    request<unknown>(`${P(key)}/members/${enc(userId)}`, { method: 'DELETE' }),

  specs: (key: string, includeArchived: boolean) =>
    request<Page<SpecSummary>>(`${P(key)}/specs${includeArchived ? '?includeArchived=true' : ''}`),
  createSpec: (key: string, input: { title: string; owner?: string; tags: string[] }) =>
    request<SpecView>(`${P(key)}/specs`, { method: 'POST', body: input }),
  importSpec: (key: string, markdown: string) =>
    request<SpecView>(`${P(key)}/specs/import`, {
      method: 'POST',
      text: { body: markdown, contentType: 'text/markdown; charset=utf-8' },
    }),
  spec: (key: string, spec: string, revision?: RevisionRef) =>
    request<SpecView>(`${S(key, spec)}${revision !== undefined ? `?revision=${revision}` : ''}`),
  revision: (key: string, spec: string, n: number) =>
    request<SpecView>(`${S(key, spec)}/revisions/${n}`),
  revisions: (key: string, spec: string) =>
    request<Page<RevisionSummary>>(`${S(key, spec)}/revisions`),
  createDraft: (key: string, spec: string) =>
    request<SpecView>(`${S(key, spec)}/revisions`, { method: 'POST', body: {} }),
  updateDraft: (key: string, spec: string, n: number, content: SpecContentInput, version: number) =>
    request<SpecView>(`${S(key, spec)}/revisions/${n}`, {
      method: 'PUT',
      body: content,
      ifMatch: version,
    }),
  transition: (
    key: string,
    spec: string,
    n: number,
    action: 'submit' | 'withdraw' | 'approve' | 'reject',
    version: number,
  ) =>
    request<SpecView>(`${S(key, spec)}/revisions/${n}/${action}`, {
      method: 'POST',
      ifMatch: version,
    }),
  archive: (key: string, spec: string, version: number) =>
    request<SpecView>(`${S(key, spec)}/archive`, { method: 'POST', ifMatch: version }),
  diff: (key: string, spec: string, from: number, to: number) =>
    request<SpecDiff>(`${S(key, spec)}/diff?from=${from}&to=${to}`),
  exportUrl: (key: string, spec: string, revision: RevisionRef) =>
    `${S(key, spec)}/export?revision=${revision}`,

  // Phase 2: decisions, trace, search, external references.
  decisions: (key: string, filter: DecisionFilter = {}) =>
    request<Page<DecisionSummary>>(`${P(key)}/decisions${queryString(filter)}`),
  proposeDecision: (key: string, input: DecisionInput) =>
    request<DecisionView>(`${P(key)}/decisions`, { method: 'POST', body: input }),
  importDecision: (key: string, markdown: string) =>
    request<DecisionView>(`${P(key)}/decisions/import`, {
      method: 'POST',
      text: { body: markdown, contentType: 'text/markdown; charset=utf-8' },
    }),
  decision: (key: string, adr: string) => request<DecisionView>(D(key, adr)),
  updateDecision: (key: string, adr: string, input: DecisionInput, version: number) =>
    request<DecisionView>(D(key, adr), { method: 'PUT', body: input, ifMatch: version }),
  acceptDecision: (key: string, adr: string, version: number, supersedes?: string) =>
    request<DecisionView>(`${D(key, adr)}/accept`, {
      method: 'POST',
      body: supersedes ? { supersedes } : {},
      ifMatch: version,
    }),
  rejectDecision: (key: string, adr: string, version: number, reason?: string) =>
    request<DecisionView>(`${D(key, adr)}/reject`, {
      method: 'POST',
      body: reason ? { reason } : {},
      ifMatch: version,
    }),
  setDecisionLinks: (
    key: string,
    adr: string,
    links: { specs: string[]; requirements: string[] },
    version: number,
  ) =>
    request<DecisionView>(`${D(key, adr)}/links`, { method: 'PUT', body: links, ifMatch: version }),
  decisionExportUrl: (key: string, adr: string) => `${D(key, adr)}/export`,

  requirementTrace: (key: string, req: string) =>
    request<RequirementTrace>(`${P(key)}/requirements/${enc(req)}/trace`),
  specTrace: (key: string, spec: string) => request<SpecTrace>(`${S(key, spec)}/trace`),

  search: async (q: string, opts: { project?: string; types?: SearchType[] } = {}) => {
    const res = await request<Page<SearchHit> | SearchHit[]>(
      `/api/v1/search${queryString({ q, project: opts.project, types: opts.types?.join(',') })}`,
    );
    // The contract names the service result (array); REST lists use `{ items }`. Accept both.
    return Array.isArray(res) ? res : res.items;
  },

  externalRefs: (key: string, spec: string) =>
    request<Page<ExternalRefView>>(`${S(key, spec)}/external-refs`),
  addExternalRef: (key: string, spec: string, input: ExternalRefInput) =>
    request<ExternalRefView>(`${S(key, spec)}/external-refs`, { method: 'POST', body: input }),
  removeExternalRef: (key: string, id: string) =>
    request<unknown>(`${P(key)}/external-refs/${enc(id)}`, { method: 'DELETE' }),
};

/** `?a=1&b=2` from defined, non-empty values; empty string when nothing is set. */
export function queryString(params: Record<string, string | number | undefined | null>): string {
  const parts = Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${enc(k)}=${enc(String(v))}`);
  return parts.length ? `?${parts.join('&')}` : '';
}
