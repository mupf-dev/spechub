import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
} from '@simplewebauthn/browser';
import { normalizeAgent } from '../lib/agents';
import { auditQuery } from '../lib/audit';
import type {
  CatalogAnchor,
  CatalogCommentThreadView,
  CatalogCommentView,
  CatalogDiff,
  CatalogEdit,
  CatalogExportFormat,
  CatalogImportInput,
  CatalogImportPreview,
  CatalogInput,
  CatalogKind,
  CatalogRevisionSummary,
  CatalogRevisionView,
  CatalogSummary,
  CatalogTemplateView,
  CatalogUpdate,
  CatalogUpdateCheck,
  CatalogUpdateSource,
  CatalogUpdateSourceInput,
  CatalogView,
  ControlView,
  WhoAmI,
  WorkspaceRoleView,
  WorkspaceSettingsInput,
  WorkspaceSettingsView,
} from './catalog-types';
import type {
  AccountLinkInfo,
  AccountLinkView,
  AdminUserView,
  ApiKeyView,
  SessionView,
  CreatedApiKey,
  MfaStatus,
  PasskeyView,
  ReauthView,
  RecoveryCodes,
  SecondFactorStep,
  TotpEnrolment,
  AgentInput,
  AgentScope,
  AgentTokenView,
  Anchor,
  AuditEntryView,
  AuditFilter,
  AuditVerifyResult,
  AuthConfig,
  BatchConfirmResult,
  ChatDecisionAction,
  ChatDecisionStatus,
  ChatDecisionView,
  MandateView,
  CommentThreadView,
  CommentView,
  InboxCount,
  InboxView,
  QuestionFilter,
  QuestionView,
  ReviewView,
  DecisionFilter,
  DecisionInput,
  DecisionSummary,
  DecisionView,
  ExternalRefInput,
  ExternalRefView,
  RequirementTrace,
  DecisionTrace,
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
  CoverageView,
  EvidenceType,
  PlanSummary,
  PlanView,
  TaskFilter,
  TaskInput,
  TaskSummary,
  TaskTraceView,
  TaskUpdate,
  TaskView,
  WorkingAgreementVersionView,
  WorkingAgreementView,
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
  /** Accept header; defaults to JSON. */
  accept?: string;
};

export const etag = (version: number) => `"${version}"`;

export async function request<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const method = opts.method ?? 'GET';
  const headers: Record<string, string> = { Accept: opts.accept ?? 'application/json' };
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
const PL = (key: string, plan: string) => `${P(key)}/plans/${enc(plan)}`;
const TK = (key: string, task: string) => `${P(key)}/tasks/${enc(task)}`;
const WA = (key: string | null) =>
  key === null ? '/api/v1/workspace/working-agreement' : `${P(key)}/working-agreement`;
const AG = (id: string) => `/api/v1/agents/${enc(id)}`;
const CAT = (catalog: string) => `/api/v1/catalogs/${enc(catalog)}`;
const CREV = (catalog: string, n: number | 'approved' | 'latest') =>
  `${CAT(catalog)}/revisions/${n}`;

/** Target of questions and external references: a spec or (phase 4) a task. */
export type RefTarget = { spec: string } | { task: string };
const refBase = (key: string, target: RefTarget) =>
  'task' in target ? TK(key, target.task) : S(key, target.spec);

export type RevisionRef = number | 'approved' | 'latest';

export const api = {
  me: () => request<Me>('/auth/me'),
  authConfig: () => request<AuthConfig>('/auth/config'),
  devLogin: (email: string, displayName: string) =>
    request<unknown>('/auth/dev-login', { method: 'POST', body: { email, displayName } }),
  logout: () => request<unknown>('/auth/logout', { method: 'POST' }),

  // Local accounts and user management (ADR-25)
  /** 200 = signed in; 202 = the second factor follows (REQ-1.33). */
  localLogin: (email: string, password: string) =>
    request<Me | SecondFactorStep>('/auth/local/login', {
      method: 'POST',
      body: { email, password },
    }),
  setupAdmin: (input: { token: string; email: string; displayName: string; password: string }) =>
    request<Me | SecondFactorStep>('/auth/setup', { method: 'POST', body: input }),
  linkInfo: (token: string) =>
    request<AccountLinkInfo>('/auth/link-info', { method: 'POST', body: { token } }),
  setPassword: (token: string, password: string) =>
    request<Me | SecondFactorStep>('/auth/password/set', {
      method: 'POST',
      body: { token, password },
    }),
  changePassword: (currentPassword: string, newPassword: string) =>
    request<{ endedSessions: number }>('/api/v1/me/password', {
      method: 'POST',
      body: { currentPassword, newPassword },
    }),
  endOtherSessions: () =>
    request<{ endedSessions: number }>('/api/v1/me/sessions/end-others', { method: 'POST' }),
  // Session management (REQ-1.37)
  mySessions: () => request<Page<SessionView>>('/api/v1/me/sessions').then((p) => p.items),
  endSession: (id: string) =>
    request<{ endedSessions: number }>(`/api/v1/me/sessions/${enc(id)}/end`, { method: 'POST' }),
  endUserSessions: (userId: string) =>
    request<{ endedSessions: number }>(`/api/v1/admin/users/${enc(userId)}/sessions/end`, {
      method: 'POST',
    }),
  endAllSessions: () =>
    request<{ endedSessions: number }>('/api/v1/admin/sessions/end-all', { method: 'POST' }),
  adminUsers: () => request<Page<AdminUserView>>('/api/v1/admin/users').then((p) => p.items),
  inviteUser: (email: string, displayName: string) =>
    request<{ user: AdminUserView; link: AccountLinkView }>('/api/v1/admin/users', {
      method: 'POST',
      body: { email, displayName },
    }),
  updateUser: (
    id: string,
    input: {
      disabled?: boolean;
      isWorkspaceAdmin?: boolean;
      email?: string;
    },
  ) => request<AdminUserView>(`/api/v1/admin/users/${enc(id)}`, { method: 'PATCH', body: input }),
  /** REQ-1.38: irreversible; `confirm` is the user's exact display name. */
  eraseUser: (id: string, confirm: string) =>
    request<AdminUserView>(`/api/v1/admin/users/${enc(id)}/erase`, {
      method: 'POST',
      body: { confirm },
    }),
  /** REQ-1.38: correct the own display name. */
  updateMe: (displayName: string) =>
    request<Me>('/api/v1/me', { method: 'PATCH', body: { displayName } }),
  apiKeys: () => request<Page<ApiKeyView>>('/api/v1/me/api-keys').then((p) => p.items),
  createApiKey: (name: string, expiresInDays: number) =>
    request<CreatedApiKey>('/api/v1/me/api-keys', {
      method: 'POST',
      body: { name, expiresInDays },
    }),
  revokeApiKey: (id: string) =>
    request<ApiKeyView>(`/api/v1/me/api-keys/${enc(id)}/revoke`, { method: 'POST' }),
  userApiKeys: (userId: string) =>
    request<Page<ApiKeyView>>(`/api/v1/admin/users/${enc(userId)}/api-keys`).then((p) => p.items),
  revokeUserApiKey: (userId: string, id: string) =>
    request<ApiKeyView>(`/api/v1/admin/users/${enc(userId)}/api-keys/${enc(id)}/revoke`, {
      method: 'POST',
    }),
  passwordLink: (id: string) =>
    request<AccountLinkView>(`/api/v1/admin/users/${enc(id)}/password-link`, { method: 'POST' }),

  // Second factor (REQ-1.33): second sign-in step, forced enrolment, re-authentication
  mfaPending: () => request<SecondFactorStep>('/auth/mfa'),
  mfaTotp: (code: string) => request<Me>('/auth/mfa/totp', { method: 'POST', body: { code } }),
  mfaRecovery: (code: string) =>
    request<Me>('/auth/mfa/recovery', { method: 'POST', body: { code } }),
  mfaPasskeyOptions: () =>
    request<PublicKeyCredentialRequestOptionsJSON>('/auth/mfa/passkey/options', {
      method: 'POST',
    }),
  mfaPasskey: (response: AuthenticationResponseJSON) =>
    request<Me>('/auth/mfa/passkey', { method: 'POST', body: { response } }),
  enrolTotp: () => request<TotpEnrolment>('/auth/mfa/enrol/totp', { method: 'POST' }),
  enrolTotpConfirm: (code: string) =>
    request<RecoveryCodes & { user: Me }>('/auth/mfa/enrol/totp/confirm', {
      method: 'POST',
      body: { code },
    }),
  enrolPasskeyOptions: () =>
    request<PublicKeyCredentialCreationOptionsJSON>('/auth/mfa/enrol/passkey/options', {
      method: 'POST',
    }),
  enrolPasskey: (name: string, response: RegistrationResponseJSON) =>
    request<RecoveryCodes & { user: Me }>('/auth/mfa/enrol/passkey', {
      method: 'POST',
      body: { name, response },
    }),
  reauth: (input: { password?: string; code?: string }) =>
    request<ReauthView>('/auth/reauth', { method: 'POST', body: input }),
  reauthPasskeyOptions: () =>
    request<PublicKeyCredentialRequestOptionsJSON>('/auth/reauth/passkey/options', {
      method: 'POST',
    }),
  reauthPasskey: (response: AuthenticationResponseJSON) =>
    request<ReauthView>('/auth/reauth/passkey', { method: 'POST', body: { response } }),
  mfaStatus: () => request<MfaStatus>('/api/v1/me/mfa'),
  startTotp: () => request<TotpEnrolment>('/api/v1/me/mfa/totp', { method: 'POST' }),
  confirmTotp: (code: string) =>
    request<RecoveryCodes>('/api/v1/me/mfa/totp/confirm', { method: 'POST', body: { code } }),
  removeTotp: () => request<void>('/api/v1/me/mfa/totp', { method: 'DELETE' }),
  passkeyOptions: () =>
    request<PublicKeyCredentialCreationOptionsJSON>('/api/v1/me/mfa/passkeys/options', {
      method: 'POST',
    }),
  addPasskey: (name: string, response: RegistrationResponseJSON) =>
    request<RecoveryCodes & { passkey: PasskeyView }>('/api/v1/me/mfa/passkeys', {
      method: 'POST',
      body: { name, response },
    }),
  removePasskey: (id: string) =>
    request<void>(`/api/v1/me/mfa/passkeys/${enc(id)}`, { method: 'DELETE' }),
  newRecoveryCodes: () =>
    request<{ recoveryCodes: string[] }>('/api/v1/me/mfa/recovery-codes', { method: 'POST' }),
  resetUserMfa: (id: string) =>
    request<void>(`/api/v1/admin/users/${enc(id)}/mfa/reset`, { method: 'POST' }),

  users: () => request<Page<UserView>>('/api/v1/users'),

  projects: () => request<Page<ProjectView>>('/api/v1/projects'),
  createProject: (input: { key: string; name: string; description: string }) =>
    request<ProjectView>('/api/v1/projects', { method: 'POST', body: input }),
  project: (key: string) => request<ProjectView>(P(key)),
  updateProject: (
    key: string,
    input: Partial<
      Pick<
        ProjectView,
        | 'name'
        | 'description'
        | 'requiredApprovals'
        | 'authorMayApprove'
        | 'approvalMode'
        | 'chatDecisions'
        | 'deviationApproval'
        | 'deviationReminderDays'
        | 'defaultReviewers'
      >
    >,
    version: number,
  ) => request<ProjectView>(P(key), { method: 'PATCH', body: input, ifMatch: version }),

  // Working agreement (REQ-1.32): key null = workspace default
  workingAgreement: (key: string | null) => request<WorkingAgreementView>(WA(key)),
  saveWorkingAgreement: (
    key: string | null,
    input: { text: string; note: string },
    version: number,
  ) => request<WorkingAgreementView>(WA(key), { method: 'PUT', body: input, ifMatch: version }),
  workingAgreementHistory: (key: string | null) =>
    request<Page<WorkingAgreementVersionView>>(`${WA(key)}/history`).then((p) => p.items),
  members: (key: string) => request<Page<MemberView>>(`${P(key)}/members`),

  // Chat decisions and mandates (REQ-1.29, ADR-21)
  chatDecisions: (q: { status?: ChatDecisionStatus; project?: string; all?: boolean } = {}) => {
    const p = new URLSearchParams();
    if (q.status) p.set('status', q.status);
    if (q.project) p.set('project', q.project);
    if (q.all) p.set('all', 'true');
    const qs = p.toString();
    return request<Page<ChatDecisionView>>(`/api/v1/chat-decisions${qs ? `?${qs}` : ''}`);
  },
  confirmChatDecision: (id: string) =>
    request<ChatDecisionView>(`/api/v1/chat-decisions/${enc(id)}/confirm`, {
      method: 'POST',
      body: {},
    }),
  discardChatDecision: (id: string) =>
    request<ChatDecisionView>(`/api/v1/chat-decisions/${enc(id)}/discard`, {
      method: 'POST',
      body: {},
    }),
  confirmChatDecisions: (ids: string[]) =>
    request<BatchConfirmResult>('/api/v1/chat-decisions/batch-confirm', {
      method: 'POST',
      body: { ids },
    }),
  mandates: (q: { project?: string; all?: boolean } = {}) => {
    const p = new URLSearchParams();
    if (q.project) p.set('project', q.project);
    if (q.all) p.set('all', 'true');
    const qs = p.toString();
    return request<Page<MandateView>>(`/api/v1/mandates${qs ? `?${qs}` : ''}`);
  },
  grantMandate: (
    key: string,
    input: { agentId: string; actions: ChatDecisionAction[]; expiresInDays: number },
  ) => request<MandateView>(`${P(key)}/mandates`, { method: 'POST', body: input }),
  /** Project mandates via the project route; workspace-level (catalog) mandates without. */
  revokeMandate: (key: string | null, id: string) =>
    request<unknown>(key ? `${P(key)}/mandates/${enc(id)}` : `/api/v1/mandates/${enc(id)}`, {
      method: 'DELETE',
    }),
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
  /** Approve; `overrideReason` only in solo mode to override open points (REQ-1.28). */
  approve: (key: string, spec: string, n: number, version: number, overrideReason?: string) =>
    request<SpecView>(`${S(key, spec)}/revisions/${n}/approve`, {
      method: 'POST',
      ifMatch: version,
      body: overrideReason === undefined ? {} : { override: { reason: overrideReason } },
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

  requirementTrace: (key: string, req: string, revision?: number) =>
    request<RequirementTrace>(
      `${P(key)}/requirements/${enc(req)}/trace${revision !== undefined ? `?revision=${revision}` : ''}`,
    ),
  decisionTrace: (key: string, adr: string) => request<DecisionTrace>(`${D(key, adr)}/trace`),
  specTrace: (key: string, spec: string) => request<SpecTrace>(`${S(key, spec)}/trace`),

  search: async (q: string, opts: { project?: string; types?: SearchType[] } = {}) => {
    const res = await request<Page<SearchHit> | SearchHit[]>(
      `/api/v1/search${queryString({ q, project: opts.project, types: opts.types?.join(',') })}`,
    );
    // The contract names the service result (array); REST lists use `{ items }`. Accept both.
    return Array.isArray(res) ? res : res.items;
  },

  externalRefs: async (key: string, target: RefTarget) =>
    items(
      await request<Page<ExternalRefView> | ExternalRefView[]>(
        `${refBase(key, target)}/external-refs`,
      ),
    ),
  addExternalRef: (key: string, target: RefTarget, input: ExternalRefInput) =>
    request<ExternalRefView>(`${refBase(key, target)}/external-refs`, {
      method: 'POST',
      body: input,
    }),
  removeExternalRef: (key: string, id: string) =>
    request<unknown>(`${P(key)}/external-refs/${enc(id)}`, { method: 'DELETE' }),

  // Phase 3: reviews, comments, questions, audit.
  review: async (key: string, spec: string, n: number) => {
    try {
      // `null` or 404 both mean "no review requested yet".
      return (await request<ReviewView | null>(`${S(key, spec)}/revisions/${n}/review`)) ?? null;
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return null;
      throw e;
    }
  },
  requestReview: (key: string, spec: string, n: number, reviewers: string[]) =>
    request<ReviewView>(`${S(key, spec)}/revisions/${n}/review`, {
      method: 'POST',
      body: { reviewers },
    }),
  inbox: () => request<InboxView>('/api/v1/me/inbox'),
  inboxCount: () => request<InboxCount>('/api/v1/me/inbox/count'),

  comments: async (key: string, spec: string, n: number, includeResolved: boolean) =>
    items(
      await request<Page<CommentThreadView> | CommentThreadView[]>(
        `${S(key, spec)}/revisions/${n}/comments${includeResolved ? '?includeResolved=true' : ''}`,
      ),
    ),
  addComment: (
    key: string,
    spec: string,
    n: number,
    input: { anchor: Anchor; body: string; parentId?: string },
  ) =>
    request<CommentView>(`${S(key, spec)}/revisions/${n}/comments`, {
      method: 'POST',
      body: input,
    }),
  editComment: (key: string, id: string, body: string, version: number) =>
    request<CommentView>(`${P(key)}/comments/${enc(id)}`, {
      method: 'PATCH',
      body: { body },
      ifMatch: version,
    }),
  resolveThread: (key: string, threadId: string, resolved: boolean) =>
    request<CommentThreadView>(`${P(key)}/comment-threads/${enc(threadId)}/resolve`, {
      method: 'POST',
      body: { resolved },
    }),

  questions: async (key: string, filter: QuestionFilter = {}) =>
    items(
      await request<Page<QuestionView> | QuestionView[]>(
        `${P(key)}/questions${queryString({
          spec: filter.spec,
          task: filter.task,
          status: filter.status,
          blocking: filter.blocking === undefined ? undefined : String(filter.blocking),
        })}`,
      ),
    ),
  askQuestion: (
    key: string,
    input: (
      | { spec: string; anchor?: Anchor | null; task?: undefined }
      | { task: string; spec?: undefined; anchor?: undefined }
    ) & { text: string; blocking: boolean },
  ) =>
    request<QuestionView>(`${P(key)}/questions`, {
      method: 'POST',
      body:
        input.task !== undefined
          ? { task: input.task, text: input.text, blocking: input.blocking }
          : input.anchor
            ? { spec: input.spec, anchor: input.anchor, text: input.text, blocking: input.blocking }
            : { spec: input.spec, text: input.text, blocking: input.blocking },
    }),
  answerQuestion: (key: string, id: string, answer: string, version: number) =>
    request<QuestionView>(`${P(key)}/questions/${enc(id)}/answer`, {
      method: 'POST',
      body: { answer },
      ifMatch: version,
    }),
  reopenQuestion: (key: string, id: string, version: number) =>
    request<QuestionView>(`${P(key)}/questions/${enc(id)}/reopen`, {
      method: 'POST',
      ifMatch: version,
    }),
  decisionFromQuestion: (key: string, id: string) =>
    request<DecisionView>(`${P(key)}/questions/${enc(id)}/decision`, { method: 'POST' }),
  draftFromQuestion: (key: string, id: string) =>
    request<SpecView>(`${P(key)}/questions/${enc(id)}/draft`, { method: 'POST' }),

  audit: (key: string, filter: AuditFilter, cursor?: string | null, limit = 50) =>
    request<Page<AuditEntryView>>(`${P(key)}/audit${auditQuery(filter, { cursor, limit })}`),
  auditExportUrl: (key: string, filter: AuditFilter, format: 'csv' | 'json') =>
    `${P(key)}/audit/export${auditQuery(filter, { format })}`,
  history: async (key: string, objectType: string, objectId: string) =>
    items(
      await request<Page<AuditEntryView> | AuditEntryView[]>(
        `${P(key)}/history/${enc(objectType)}/${enc(objectId)}`,
      ),
    ),
  verifyAudit: () => request<AuditVerifyResult>('/api/v1/audit/verify'),

  // Phase 4: plans, tasks, coverage.
  plans: async (key: string, filter: { spec?: string; stale?: boolean } = {}) =>
    items(
      await request<Page<PlanSummary> | PlanSummary[]>(
        `${P(key)}/plans${queryString({
          spec: filter.spec,
          stale: filter.stale === undefined ? undefined : String(filter.stale),
        })}`,
      ),
    ),
  createPlan: (
    key: string,
    input: { spec: string; revision?: number; title: string; approach?: string },
  ) => request<PlanView>(`${P(key)}/plans`, { method: 'POST', body: input }),
  plan: (key: string, plan: string) => request<PlanView>(PL(key, plan)),
  updatePlan: (
    key: string,
    plan: string,
    input: { title?: string; approach?: string },
    version: number,
  ) => request<PlanView>(PL(key, plan), { method: 'PATCH', body: input, ifMatch: version }),
  rebasePlan: (key: string, plan: string, version: number, force = false) =>
    request<PlanView>(`${PL(key, plan)}/rebase`, {
      method: 'POST',
      body: force ? { force: true } : {},
      ifMatch: version,
    }),
  createTask: (key: string, plan: string, input: TaskInput) =>
    request<TaskView>(`${PL(key, plan)}/tasks`, { method: 'POST', body: input }),
  tasks: async (key: string, filter: TaskFilter = {}) =>
    items(
      await request<Page<TaskSummary> | TaskSummary[]>(
        `${P(key)}/tasks${queryString({
          plan: filter.plan,
          spec: filter.spec,
          status: filter.status?.join(','),
          assignee: filter.assignee,
          stale: filter.stale === undefined ? undefined : String(filter.stale),
          requirement: filter.requirement,
        })}`,
      ),
    ),
  task: (key: string, task: string) => request<TaskView>(TK(key, task)),
  updateTask: (key: string, task: string, input: TaskUpdate, version: number) =>
    request<TaskView>(TK(key, task), { method: 'PATCH', body: input, ifMatch: version }),
  deleteTask: (key: string, task: string, version: number) =>
    request<unknown>(TK(key, task), { method: 'DELETE', ifMatch: version }),
  claimTask: (key: string, task: string, version?: number) =>
    request<TaskView>(`${TK(key, task)}/claim`, { method: 'POST', ifMatch: version }),
  addEvidence: (
    key: string,
    task: string,
    input: { type: EvidenceType; url: string; label?: string },
  ) => request<TaskView>(`${TK(key, task)}/evidence`, { method: 'POST', body: input }),
  removeEvidence: (key: string, task: string, id: string) =>
    request<TaskView | undefined>(`${TK(key, task)}/evidence/${enc(id)}`, { method: 'DELETE' }),
  rebaseTask: (key: string, task: string, version: number) =>
    request<TaskView>(`${TK(key, task)}/rebase`, { method: 'POST', ifMatch: version }),
  taskTrace: (key: string, task: string) => request<TaskTraceView>(`${TK(key, task)}/trace`),
  coverage: (key: string, spec: string, revision?: number) =>
    request<CoverageView>(
      `${S(key, spec)}/coverage${revision !== undefined ? `?revision=${revision}` : ''}`,
    ),

  // Phase 5: agents, scopes, tokens, context bundle.
  agents: async () =>
    items(await request<Page<unknown> | unknown[]>('/api/v1/agents')).map(normalizeAgent),
  agent: async (id: string) => normalizeAgent(await request<unknown>(AG(id))),
  createAgent: async (input: AgentInput) =>
    normalizeAgent(await request<unknown>('/api/v1/agents', { method: 'POST', body: input })),
  updateAgent: async (id: string, input: { name?: string; description?: string }) =>
    normalizeAgent(await request<unknown>(AG(id), { method: 'PATCH', body: input })),
  /** Disables the agent (soft delete; its tokens stop working immediately). */
  disableAgent: (id: string) => request<unknown>(AG(id), { method: 'DELETE' }),
  setAgentScope: (key: string, id: string, scope: AgentScope) =>
    request<unknown>(`${P(key)}/agents/${enc(id)}/scope`, { method: 'PUT', body: { scope } }),
  removeAgentScope: (key: string, id: string) =>
    request<unknown>(`${P(key)}/agents/${enc(id)}/scope`, { method: 'DELETE' }),
  agentTokens: async (id: string) =>
    items(await request<Page<AgentTokenView> | AgentTokenView[]>(`${AG(id)}/tokens`)),
  /** Answers the token view plus the plaintext token, exactly once (see `plaintextToken`). */
  createAgentToken: (id: string, input: { name: string; expiresAt: string }) =>
    request<unknown>(`${AG(id)}/tokens`, { method: 'POST', body: input }),
  revokeAgentToken: (id: string, tokenId: string) =>
    request<unknown>(`${AG(id)}/tokens/${enc(tokenId)}/revoke`, { method: 'POST' }),
  /** Context bundle as Markdown (REQ-1.21); a JSON answer `{ markdown }` is accepted too. */
  context: (key: string, target: { task: string } | { spec: string; revision?: number }) =>
    request<unknown>(
      'task' in target
        ? `${TK(key, target.task)}/context`
        : `${S(key, target.spec)}/context${queryString({ revision: target.revision })}`,
      { accept: 'text/markdown, application/json;q=0.5' },
    ),

  // Phase 7: workspace roles and settings, compliance catalogs (docs/contracts/phase7.md).
  /** `GET /api/v1/me`: the caller with workspace roles (humans) or catalog scopes (agents). */
  whoami: () => request<WhoAmI>('/api/v1/me'),
  workspaceSettings: () => request<WorkspaceSettingsView>('/api/v1/workspace/settings'),
  updateWorkspaceSettings: (input: WorkspaceSettingsInput, version: number) =>
    request<WorkspaceSettingsView>('/api/v1/workspace/settings', {
      method: 'PATCH',
      body: input,
      ifMatch: version,
    }),
  workspaceRoles: async () =>
    items(await request<Page<WorkspaceRoleView> | WorkspaceRoleView[]>('/api/v1/workspace/roles')),
  setComplianceManager: (userId: string, granted: boolean) =>
    request<{ userId: string; granted: boolean }>(
      `/api/v1/workspace/roles/${enc(userId)}/compliance_manager`,
      granted ? { method: 'PUT', body: {} } : { method: 'DELETE' },
    ),

  catalogs: async (kind?: CatalogKind) =>
    items(
      await request<Page<CatalogSummary> | CatalogSummary[]>(
        `/api/v1/catalogs${queryString({ kind })}`,
      ),
    ),
  createCatalog: (input: CatalogInput) =>
    request<CatalogView>('/api/v1/catalogs', { method: 'POST', body: input }),
  catalog: (catalog: string) => request<CatalogView>(CAT(catalog)),
  catalogTemplates: async () =>
    items(
      await request<Page<CatalogTemplateView> | CatalogTemplateView[]>(
        '/api/v1/catalogs/templates',
      ),
    ),
  /** Creates the catalog with a draft revision 1 (`CONFLICT` if the key exists). */
  installCatalogTemplate: (template: string, catalog?: string) =>
    request<CatalogRevisionView>(`/api/v1/catalogs/templates/${enc(template)}/install`, {
      method: 'POST',
      body: catalog ? { catalog } : {},
    }),
  /** OSCAL JSON as text: the server parses it, the browser does not build a second copy. */
  previewCatalogImport: (oscal: string, catalog?: string) =>
    request<CatalogImportPreview>('/api/v1/catalogs/import/preview', {
      method: 'POST',
      body: catalog ? { catalog, oscal } : { oscal },
    }),
  importCatalog: (input: CatalogImportInput) =>
    request<CatalogRevisionView>('/api/v1/catalogs/import', { method: 'POST', body: input }),
  setCatalogUpdateSource: (catalog: string, input: CatalogUpdateSourceInput) =>
    request<CatalogUpdateSource>(`${CAT(catalog)}/update-source`, { method: 'PUT', body: input }),
  removeCatalogUpdateSource: (catalog: string) =>
    request<void>(`${CAT(catalog)}/update-source`, { method: 'DELETE' }),
  checkCatalogUpdate: (catalog: string) =>
    request<CatalogUpdateCheck>(`${CAT(catalog)}/update-source/check`, { method: 'POST' }),
  catalogExportUrl: (
    catalog: string,
    n: number | 'approved' | 'latest',
    format: CatalogExportFormat,
    asTemplate = false,
  ) =>
    `${CREV(catalog, n)}/export${queryString({ format, asTemplate: asTemplate ? 'true' : undefined })}`,
  /** Fetches an export as a file; errors (e.g. `CONFLICT` for licensed text) as `ApiError`. */
  downloadCatalogExport: async (
    catalog: string,
    n: number | 'approved' | 'latest',
    format: CatalogExportFormat,
    asTemplate = false,
  ): Promise<{ blob: Blob; filename: string | null }> => {
    let res: Response;
    try {
      res = await fetch(api.catalogExportUrl(catalog, n, format, asTemplate), {
        credentials: 'same-origin',
        headers: { Accept: format === 'markdown' ? 'text/markdown' : 'application/json' },
      });
    } catch {
      throw new ApiError(0, { code: 'NETWORK', title: 'Network error' });
    }
    if (!res.ok) throw new ApiError(res.status, await readProblem(res));
    return {
      blob: await res.blob(),
      filename: filenameFromDisposition(res.headers.get('Content-Disposition')),
    };
  },
  updateCatalog: (catalog: string, input: CatalogUpdate, version: number) =>
    request<CatalogView>(CAT(catalog), { method: 'PATCH', body: input, ifMatch: version }),
  catalogHistory: async (catalog: string) =>
    items(await request<Page<AuditEntryView> | AuditEntryView[]>(`${CAT(catalog)}/history`)),
  catalogRevisions: async (catalog: string) =>
    items(
      await request<Page<CatalogRevisionSummary> | CatalogRevisionSummary[]>(
        `${CAT(catalog)}/revisions`,
      ),
    ),
  catalogRevision: (catalog: string, n: number | 'approved' | 'latest') =>
    request<CatalogRevisionView>(CREV(catalog, n)),
  /** New draft based on the latest approved revision (a copy, optionally with edits). */
  createCatalogDraft: (catalog: string, input: { edits?: CatalogEdit[]; note?: string } = {}) =>
    request<CatalogRevisionView>(`${CAT(catalog)}/revisions`, { method: 'POST', body: input }),
  editCatalogDraft: (catalog: string, n: number, edits: CatalogEdit[], version: number) =>
    request<CatalogRevisionView>(CREV(catalog, n), {
      method: 'PATCH',
      body: { edits },
      ifMatch: version,
    }),
  catalogTransition: (
    catalog: string,
    n: number,
    action: 'submit' | 'withdraw' | 'reject',
    version: number,
  ) =>
    request<CatalogRevisionView>(`${CREV(catalog, n)}/${action}`, {
      method: 'POST',
      ifMatch: version,
    }),
  /** Approve; `overrideReason` only in catalog solo mode to override open comments. */
  approveCatalogRevision: (catalog: string, n: number, version: number, overrideReason?: string) =>
    request<CatalogRevisionView>(`${CREV(catalog, n)}/approve`, {
      method: 'POST',
      ifMatch: version,
      body: overrideReason === undefined ? {} : { override: { reason: overrideReason } },
    }),
  catalogDiff: (catalog: string, from: number, to: number) =>
    request<CatalogDiff>(`${CAT(catalog)}/diff?from=${from}&to=${to}`),
  control: (catalog: string, control: string, revision?: number | 'approved' | 'latest') =>
    request<ControlView>(`${CAT(catalog)}/controls/${enc(control)}${queryString({ revision })}`),
  catalogComments: async (catalog: string, n: number, includeResolved: boolean) =>
    items(
      await request<Page<CatalogCommentThreadView> | CatalogCommentThreadView[]>(
        `${CREV(catalog, n)}/comments${includeResolved ? '?includeResolved=true' : ''}`,
      ),
    ),
  addCatalogComment: (
    catalog: string,
    n: number,
    input: { anchor?: CatalogAnchor; body: string; parentId?: string },
  ) => request<CatalogCommentView>(`${CREV(catalog, n)}/comments`, { method: 'POST', body: input }),
  editCatalogComment: (catalog: string, id: string, body: string, version: number) =>
    request<CatalogCommentView>(`${CAT(catalog)}/comments/${enc(id)}`, {
      method: 'PATCH',
      body: { body },
      ifMatch: version,
    }),
  resolveCatalogThread: (catalog: string, threadId: string, resolved: boolean) =>
    request<CatalogCommentThreadView>(`${CAT(catalog)}/comment-threads/${enc(threadId)}/resolve`, {
      method: 'POST',
      body: { resolved },
    }),
  setAgentCatalogScope: (agentId: string, catalog: string | null, scope: AgentScope) =>
    request<unknown>(`${AG(agentId)}/catalog-scope`, {
      method: 'PUT',
      body: catalog ? { catalog, scope } : { scope },
    }),
  removeAgentCatalogScope: (agentId: string, catalog: string | null) =>
    request<unknown>(`${AG(agentId)}/catalog-scope${queryString({ catalog })}`, {
      method: 'DELETE',
    }),
};

/** `attachment; filename="X"` → `X` (quoted or bare); null when absent. */
export function filenameFromDisposition(header: string | null): string | null {
  const m = header ? /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(header) : null;
  return m?.[1] ? decodeURIComponent(m[1].trim()) : null;
}

/** List endpoints may answer `{ items, nextCursor }` or a bare array; accept both. */
function items<T>(res: Page<T> | T[]): T[] {
  return Array.isArray(res) ? res : res.items;
}

/** `?a=1&b=2` from defined, non-empty values; empty string when nothing is set. */
export function queryString(params: Record<string, string | number | undefined | null>): string {
  const parts = Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${enc(k)}=${enc(String(v))}`);
  return parts.length ? `?${parts.join('&')}` : '';
}
