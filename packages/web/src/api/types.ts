import type { ControlTrace, DeviationApproval } from './compliance-types';

/**
 * View shapes as defined in docs/contracts/phase1.md. Kept as a local copy so the web bundle
 * does not depend on server-side packages.
 */
export type ProjectRole = 'admin' | 'maintainer' | 'contributor' | 'reader';
export type RevisionStatus = 'draft' | 'in_review' | 'approved' | 'superseded' | 'rejected';
export type Priority = 'must' | 'should' | 'could';
export type ChangeKind = 'added' | 'removed' | 'changed' | 'unchanged';

export const ROLES: ProjectRole[] = ['admin', 'maintainer', 'contributor', 'reader'];
export const PRIORITIES: Priority[] = ['must', 'should', 'could'];

export type Page<T> = { items: T[]; nextCursor: string | null };

export type Problem = {
  type?: string;
  title?: string;
  status?: number;
  detail?: string;
  code?: string;
  hint?: string;
  /** Machine-readable extra data, e.g. `APPROVAL_BLOCKED` gate reasons (phase 3). */
  details?: unknown;
};

export type UserMethod = 'local' | 'oidc' | 'dev';
export type Me = {
  id: string;
  displayName: string;
  email: string | null;
  isWorkspaceAdmin?: boolean;
  /** ADR-25: how the user signs in; local accounts with a password can change it. */
  method?: UserMethod;
  hasPassword?: boolean;
};
export type AuthConfig = {
  oidc: boolean;
  devLogin: boolean;
  /** ADR-25: e-mail + password sign-in enabled. */
  local?: boolean;
  /** Local sign-in without an admin yet: the setup link is in the server log. */
  setupRequired?: boolean;
  /** Phase 5 (optional, see UI notes): absolute URL of the MCP endpoint. */
  mcpUrl?: string | null;
  /** REQ-1.38: operator's privacy notice and imprint (PRIVACY_URL, IMPRINT_URL). */
  privacyUrl?: string;
  imprintUrl?: string;
};

/** User management (ADR-25, workspace admins). */
export type AdminUserView = {
  id: string;
  displayName: string;
  email: string | null;
  method: UserMethod;
  isWorkspaceAdmin: boolean;
  disabled: boolean;
  pending: boolean;
  /** REQ-1.38: personal data erased; name and e-mail are placeholders. */
  erased?: boolean;
  lockedUntil: string | null;
  lastLoginAt: string | null;
  createdAt: string;
  /** Has a second factor (REQ-1.33). */
  mfa: boolean;
};
/** Personal API key (ADR-25); the plaintext `key` only in the create response. */
export type ApiKeyView = {
  id: string;
  userId: string;
  name: string;
  prefix: string;
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  status: 'active' | 'expired' | 'revoked';
};
export type CreatedApiKey = ApiKeyView & { key: string };
/** An active session of the caller (REQ-1.37); never the cookie token. */
export type SessionView = {
  id: string;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  userAgent: string | null;
  current: boolean;
};
/** A one-time link (invitation, password reset); shown once. */
export type AccountLinkView = { url: string; expiresAt: string };
export type AccountLinkInfo = {
  kind: 'setup' | 'invite' | 'reset';
  email: string | null;
  displayName: string | null;
};

export type UserView = {
  id: string;
  displayName: string;
  email: string | null;
  isWorkspaceAdmin: boolean;
};

export type ProjectView = {
  key: string;
  name: string;
  description: string;
  requiredApprovals: number;
  authorMayApprove: boolean;
  /** REQ-1.28: `solo` = one approval, author may approve, open points can be overridden. */
  approvalMode: ApprovalMode;
  /** REQ-1.29: decisions from a chat with an agent; absent on older servers (= confirm). */
  chatDecisions?: ChatDecisionsMode;
  /** Phase 7 (ADR-23): who approves compliance deviations; absent on older servers. */
  deviationApproval?: DeviationApproval;
  /** Phase 7: days before a deviation deadline when the reminder event is emitted. */
  deviationReminderDays?: number;
  /** REQ-1.32: user ids requested when a review is requested without reviewers; absent on older servers. */
  defaultReviewers?: string[];
  version: number;
  createdAt: string;
  myRole: ProjectRole | null;
};

/** Working agreement „Arbeitsweise“ (REQ-1.32): project text or workspace default. */
export type WorkingAgreementSource = 'project' | 'workspace' | 'none';
export type WorkingAgreementView = {
  project: string | null;
  source: WorkingAgreementSource;
  text: string;
  effectiveVersion: number;
  updatedAt: string | null;
  updatedBy: string | null;
  note: string;
  /** Version of the edited record (If-Match); 0 = never saved. */
  version: number;
  ownText: string;
  canEdit: boolean;
};
export type WorkingAgreementVersionView = {
  version: number;
  text: string;
  note: string;
  author: string;
  authorKind: 'human' | 'system';
  createdAt: string;
};

export type ApprovalMode = 'team' | 'solo';

/** Decisions taken in a chat with an agent (REQ-1.29, ADR-21). */
export type ChatDecisionsMode = 'off' | 'confirm' | 'delegation';
export type ChatDecisionAction =
  'approve_revision' | 'accept_decision' | 'reject_decision' | 'resolve_thread' | 'answer_question';
/** Workspace-level chat decision actions (catalogs, REQ-2.15); recorded without a project. */
export type CatalogChatDecisionAction = 'catalog.approve';
/** Project-level compliance action (ADR-23): target `{ catalog, control }`. */
export type ComplianceChatDecisionAction = 'deviation.approve';
export type AnyChatDecisionAction =
  ChatDecisionAction | CatalogChatDecisionAction | ComplianceChatDecisionAction;
export type ChatDecisionStatus = 'pending' | 'confirmed' | 'discarded' | 'applied';

/** Chat origin of an approval, a decision or an audit entry ("im Chat entschieden"). */
export type ChatOrigin = {
  chatDecisionId: string;
  mode: 'confirm' | 'delegation';
  agentId: string;
  agentLabel: string;
  tokenId: string;
  quote: string;
  recordedAt: string;
};

export type ChatDecisionView = {
  id: string;
  /** Null for workspace-level decisions (catalogs). */
  project: string | null;
  human: { userId: string; displayName: string };
  agent: { id: string; name: string };
  tokenId: string;
  mode: 'confirm' | 'delegation';
  action: AnyChatDecisionAction;
  target: {
    spec: string | null;
    revision: number | null;
    decision: string | null;
    thread: string | null;
    question: string | null;
    /** catalog.approve: catalog key; `revision` is the catalog revision. */
    catalog?: string | null;
    /** deviation.approve: control ID in `catalog`. */
    control?: string | null;
  };
  targetLabel: string;
  payload: { overrideReason?: string; supersedes?: string; reason?: string; answer?: string };
  quote: string;
  status: ChatDecisionStatus;
  createdAt: string;
  decidedAt: string | null;
};

export type BatchConfirmResult = {
  items: {
    id: string;
    ok: boolean;
    status: ChatDecisionStatus | null;
    error: { code: string; message: string; hint: string | null } | null;
  }[];
};

export type MandateView = {
  id: string;
  /** Null for workspace-level mandates (catalog approvals). */
  project: string | null;
  human: { userId: string; displayName: string };
  agent: { id: string; name: string };
  actions: AnyChatDecisionAction[];
  createdAt: string;
  expiresAt: string;
  revokedAt: string | null;
  status: 'active' | 'expired' | 'revoked';
};

export type OpenPoints = {
  openComments: { id: string; anchor: Anchor }[];
  blockingQuestions: { id: string }[];
};

/** One recorded approval, with a solo-mode override if any (REQ-1.28, ADR-20). */
export type ApprovalView = {
  userId: string;
  displayName: string;
  approvedAt: string;
  override: boolean;
  overrideReason: string | null;
  openPoints: OpenPoints | null;
  /** REQ-1.29: set when decided in a chat with an agent. */
  viaChat?: ChatOrigin | null;
};

export type MemberView = {
  userId: string;
  displayName: string;
  email: string | null;
  role: ProjectRole;
};

export type Criterion = { key: string; number: number; text: string };
export type Requirement = {
  key: string;
  number: number;
  priority: Priority;
  text: string;
  criteria: Criterion[];
};

export type SpecContent = {
  context: string;
  goals: string;
  nonGoals: string;
  constraints: string;
  openQuestions: string;
  requirements: Requirement[];
};

export type SpecContentInput = {
  context: string;
  goals: string;
  nonGoals: string;
  constraints: string;
  openQuestions: string;
  requirements: {
    number?: number;
    priority: Priority;
    text: string;
    criteria: { number?: number; text: string }[];
  }[];
};

export type RevisionView = {
  number: number;
  status: RevisionStatus;
  basedOn: number | null;
  baseOutdated: boolean;
  approved: boolean;
  author: string;
  authorKind: string;
  createdAt: string;
  submittedAt: string | null;
  approvedAt: string | null;
  approvedBy: string[];
  version: number;
};

export type RevisionDetailView = RevisionView & {
  approvals: ApprovalView[];
  approvedWithOverride: boolean;
};

export type SpecView = {
  key: string;
  number: number;
  title: string;
  owner: string;
  tags: string[];
  archived: boolean;
  version: number;
  revision: RevisionDetailView;
  content: SpecContent;
  latestApprovedRevision: number | null;
};

export type SpecSummary = {
  key: string;
  number: number;
  title: string;
  owner: string;
  tags: string[];
  archived: boolean;
  latestApprovedRevision: number | null;
  latestRevision: number;
  latestStatus: RevisionStatus;
  openDrafts: number;
};

export type RevisionSummary = {
  number: number;
  status: RevisionStatus;
  basedOn: number | null;
  author: string;
  createdAt: string;
  approvedAt: string | null;
  version: number;
};

export type SectionDiff = { section: string; change: ChangeKind; before: string; after: string };
export type CriterionDiff = {
  key: string;
  change: ChangeKind;
  before: string | null;
  after: string | null;
};
export type RequirementDiff = {
  key: string;
  change: ChangeKind;
  before: { priority: Priority; text: string } | null;
  after: { priority: Priority; text: string } | null;
  criteria: CriterionDiff[];
};
export type SpecDiff = { sections: SectionDiff[]; requirements: RequirementDiff[] };

/** Text sections in display order; requirements (with nested criteria) follow `nonGoals`. */
export const TEXT_SECTIONS = [
  'context',
  'goals',
  'nonGoals',
  'constraints',
  'openQuestions',
] as const;
export type TextSection = (typeof TEXT_SECTIONS)[number];

/* Phase 2 (docs/contracts/phase2.md): decisions, trace, search, external references. */

export type DecisionStatus = 'proposed' | 'accepted' | 'rejected' | 'superseded';
export type DecisionScope = 'project' | 'spec';
export const DECISION_STATUSES: DecisionStatus[] = [
  'proposed',
  'accepted',
  'rejected',
  'superseded',
];
export const DECISION_SCOPES: DecisionScope[] = ['project', 'spec'];

export type DecisionOption = { name: string; description: string; pros: string[]; cons: string[] };
export type DecisionOrigin = {
  kind: 'human' | 'agent' | 'system';
  actor: string;
  task: string | null;
};

export type DecisionInput = {
  title: string;
  scope: DecisionScope;
  context: string;
  options: DecisionOption[];
  decision: string;
  consequences: string;
  specs: string[];
  requirements: string[];
  originTask?: string | null;
};

export type DecisionView = DecisionInput & {
  key: string;
  number: number;
  status: DecisionStatus;
  decider: string | null;
  decidedAt: string | null;
  date: string;
  origin: DecisionOrigin;
  supersedes: string | null;
  supersededBy: string | null;
  version: number;
  createdAt: string;
  rejectionReason: string | null;
  /** REQ-1.29: set when accepted/rejected in a chat with an agent. */
  decidedViaChat?: ChatOrigin | null;
};

export type DecisionSummary = {
  key: string;
  number: number;
  title: string;
  status: DecisionStatus;
  scope: DecisionScope;
  date: string;
  specs: string[];
  requirements: string[];
  origin: DecisionOrigin;
  /** Plain-text excerpt of the decision text (UX B1); optional for older servers. */
  excerpt?: string;
};

export type DecisionFilter = {
  status?: DecisionStatus;
  spec?: string;
  requirement?: string;
  scope?: DecisionScope;
};

/**
 * Where a requirement stands (UX B2/B3): in the latest approved revision, only in earlier
 * approved ones, or only in never-approved revisions.
 */
export type RequirementState = 'current' | 'removed' | 'draft_only';

export type RequirementTrace = {
  key: string;
  spec: string;
  priority: Priority;
  text: string;
  revision: number;
  /** UX B3; optional for older servers. */
  latestApprovedRevision?: number | null;
  state?: RequirementState;
  criteria: { key: string; text: string }[];
  decisions: DecisionSummary[];
  /** Phase 4; optional so a phase-3 server still renders. */
  tasks?: RequirementTraceTask[];
  /** Phase 7 (AC-2.4.2): controls mapped to the requirement; optional for older servers. */
  controls?: ControlTrace[];
};

export type TraceEvidence = { type: EvidenceType; url: string; label: string | null };

/** `evidence` is read as count, boolean or list (not fixed by the contract, see UI notes). */
export type RequirementTraceTask = {
  key: string;
  status: TaskStatus;
  stale: boolean;
  evidence: number | boolean | unknown[];
  title?: string;
  /** UX B4. */
  plan?: string;
  evidenceItems?: TraceEvidence[];
};

/** What a decision affects (UX B2, `GET …/decisions/:adr/trace`). */
export type DecisionTrace = {
  decision: DecisionSummary;
  specs: { key: string; title: string; latestApprovedRevision: number | null }[];
  requirements: {
    key: string;
    spec: string;
    priority: Priority;
    text: string;
    revision: number;
    state: RequirementState;
  }[];
  tasks: RequirementTraceTask[];
};

export type SpecTrace = {
  spec: string;
  decisions: DecisionSummary[];
  requirements: { key: string; decisions: string[] }[];
};

/** `criterion` and `plan` hits only come from exact key matches (UX B5). */
export type SearchType =
  'spec' | 'decision' | 'requirement' | 'task' | 'criterion' | 'plan' | 'control';
export const SEARCH_TYPES: SearchType[] = [
  'spec',
  'requirement',
  'criterion',
  'decision',
  'plan',
  'task',
  'control',
];
export type SearchHit = {
  type: SearchType;
  key: string;
  title: string;
  snippet: string;
  revision?: number | null;
  /** Optional, see "UI notes" in docs/contracts/phase2.md; null for catalog controls (phase 7). */
  project?: string | null;
  /** Optional for requirement hits; derived from the REQ key when absent. */
  spec?: string;
  /** Catalog key of a control hit (phase 7). */
  catalog?: string;
};

export type ExternalRefView = {
  id: string;
  system: string;
  type: string;
  url: string;
  externalId: string | null;
  createdAt: string;
};
export type ExternalRefInput = { system: string; type: string; url: string; externalId?: string };

/* Phase 3 (docs/contracts/phase3.md): reviews, comments, questions, audit. */

export type AnchorKind = 'section' | 'requirement' | 'criterion';
export type Anchor = { kind: AnchorKind; key: string };

export type ReviewerView = {
  userId: string;
  displayName: string;
  approvedAt: string | null;
  override?: boolean;
  overrideReason?: string | null;
};
export type ReviewView = {
  revision: number;
  reviewers: ReviewerView[];
  requiredApprovals: number;
  approvals: number;
  approvalDetails?: ApprovalView[];
  approvedWithOverride?: boolean;
  approvalMode?: ApprovalMode;
  open: boolean;
  requestedBy: string;
  requestedAt: string;
};

/** Shape not fixed by the contract; see "UI notes" in docs/contracts/phase3.md. */
/** Kinds of the personal inbox „Zu erledigen“ (REQ-1.31), in display order. */
export const INBOX_KINDS = [
  'spec_review',
  'decision',
  'task_review',
  'chat_decision',
  'question',
  'catalog_review',
  'mapping_proposal',
  'deviation',
  'comment_thread',
] as const;
export type InboxKind = (typeof INBOX_KINDS)[number];

export type InboxReason =
  | 'review_requested'
  | 'approval_needed'
  | 'decision_proposed'
  | 'task_in_review'
  | 'chat_decision_pending'
  | 'question_blocking'
  | 'question_open'
  | 'catalog_approval_needed'
  | 'mapping_proposed'
  | 'deviation_approval_needed'
  | 'deviation_overdue'
  | 'deviation_due'
  | 'threads_open';

export type InboxTarget = {
  project: string | null;
  spec: string | null;
  revision: number | null;
  decision: string | null;
  task: string | null;
  question: string | null;
  catalog: string | null;
  control: string | null;
  chatDecision: string | null;
};

export type InboxItem = {
  id: string;
  kind: InboxKind;
  reason: InboxReason;
  why: string;
  project: string | null;
  catalog: string | null;
  key: string;
  title: string;
  since: string;
  facts: {
    by: string | null;
    approvals: number | null;
    requiredApprovals: number | null;
    deadline: string | null;
    count: number | null;
  };
  target: InboxTarget;
};

export type InboxCount = {
  total: number;
  counts: Record<InboxKind, number>;
  byProject: Record<string, number>;
};

export type InboxView = InboxCount & { items: InboxItem[]; truncated: InboxKind[] };

export type ActorKind = 'human' | 'agent' | 'system';

export type CommentView = {
  id: string;
  threadId: string;
  parentId: string | null;
  anchor: Anchor;
  body: string;
  author: string;
  /** Optional, see "UI notes": lets the UI recognise own comments without name matching. */
  authorId?: string;
  authorKind: ActorKind | string;
  createdAt: string;
  editedAt: string | null;
  version: number;
};

export type CommentThreadView = {
  id: string;
  anchor: Anchor;
  resolved: boolean;
  resolvedBy: string | null;
  resolvedAt: string | null;
  comments: CommentView[];
};

export type QuestionStatus = 'open' | 'answered';
export type FollowUp = { type: 'decision' | 'revision'; key: string };
export type QuestionView = {
  id: string;
  spec: string | null;
  task: string | null;
  anchor: Anchor | null;
  text: string;
  blocking: boolean;
  status: QuestionStatus;
  askedBy: string;
  askedByKind: ActorKind | string;
  askedAt: string;
  answer: string | null;
  answeredBy: string | null;
  answeredAt: string | null;
  followUps: FollowUp[];
  version: number;
};

export type QuestionFilter = {
  spec?: string;
  task?: string;
  status?: QuestionStatus;
  blocking?: boolean;
};

export type AuditActor = {
  kind: ActorKind | string;
  id: string | null;
  label: string;
  tokenId: string | null;
  /** REQ-1.38: the label is a placeholder (person erased or key unreadable). */
  erased?: 'erased' | 'unreadable';
};
export type AuditEntryView = {
  id: string;
  at: string;
  projectKey: string | null;
  actor: AuditActor;
  action: string;
  objectType: string;
  objectId: string;
  before: unknown;
  after: unknown;
  requestId: string | null;
};

export type AuditFilter = {
  actorKind?: 'human' | 'agent' | '';
  actorId?: string;
  action?: string;
  objectType?: string;
  objectId?: string;
  /** ISO timestamps. */
  from?: string;
  to?: string;
};

export type AuditVerifyResult = { ok: boolean; checked: number; firstBrokenId: string | null };

/* Phase 4 (docs/contracts/phase4.md): plans, tasks, stale marking, coverage. */

export type TaskStatus = 'todo' | 'in_progress' | 'blocked' | 'in_review' | 'done';
export const TASK_STATUSES: TaskStatus[] = ['todo', 'in_progress', 'blocked', 'in_review', 'done'];

export type EvidenceType = 'pr' | 'commit' | 'test_run' | 'other';
export const EVIDENCE_TYPES: EvidenceType[] = ['pr', 'commit', 'test_run', 'other'];

export type Assignee = { kind: 'human' | 'agent'; id: string; label: string };
export type AssigneeInput = { kind: 'human'; userId: string } | { kind: 'agent'; agentId: string };

export type Evidence = {
  id: string;
  type: EvidenceType;
  url: string;
  label?: string | null;
  addedBy: string;
  addedAt: string;
};

/**
 * Stored diff of a linked key at stale marking. `before`/`after` are read as text, as
 * `{ text, priority? }` or null (shape not fixed by the contract, see UI notes).
 */
export type StaleChange = {
  key: string;
  change: ChangeKind | string;
  before: unknown;
  after: unknown;
};

export type TaskInput = {
  title: string;
  description?: string;
  requirements?: string[];
  criteria?: string[];
  dependsOn?: string[];
};

export type TaskUpdate = Partial<TaskInput> & {
  status?: TaskStatus;
  notes?: string;
  assignee?: AssigneeInput | null;
  force?: boolean;
};

export type TaskSummary = {
  key: string;
  plan: string;
  title: string;
  status: TaskStatus;
  assignee: Assignee | null;
  stale: boolean;
  requirements: string[];
  criteria: string[];
  evidenceCount: number;
};

export type TaskView = {
  key: string;
  plan: string;
  spec: string;
  revision: number;
  title: string;
  description: string;
  requirements: string[];
  criteria: string[];
  dependsOn: string[];
  dependents: string[];
  status: TaskStatus;
  assignee: Assignee | null;
  notes: string;
  evidence: Evidence[];
  stale: boolean;
  staleSince: string | null;
  staleChanges: StaleChange[] | null;
  version: number;
  createdAt: string;
  updatedAt: string;
};

export type PlanView = {
  key: string;
  spec: string;
  revision: number;
  latestApprovedRevision: number | null;
  title: string;
  approach: string;
  stale: boolean;
  staleSince: string | null;
  version: number;
  createdAt: string;
  tasks: TaskSummary[];
};

/**
 * Not defined by the contract (see UI notes). Task counts are read from `taskCounts`, else
 * from `tasks`, else `taskCount`.
 */
export type PlanSummary = {
  key: string;
  spec: string;
  revision: number;
  title: string;
  stale: boolean;
  staleSince?: string | null;
  createdAt?: string;
  latestApprovedRevision?: number | null;
  taskCount?: number;
  taskCounts?: Partial<Record<TaskStatus, number>>;
  tasks?: Pick<TaskSummary, 'status'>[];
};

export type TaskFilter = {
  plan?: string;
  spec?: string;
  status?: TaskStatus[];
  assignee?: 'me' | string;
  stale?: boolean;
  requirement?: string;
};

export type CoverageStatus = 'uncovered' | 'covered' | 'done' | 'evidenced';
export const COVERAGE_STATUSES: CoverageStatus[] = ['uncovered', 'covered', 'done', 'evidenced'];
export type CoverageCounts = { total: number } & Record<CoverageStatus, number>;
export type CoverageCriterion = { key: string; status: CoverageStatus; tasks: string[] };
export type CoverageRequirement = {
  key: string;
  priority: Priority;
  status: CoverageStatus;
  tasks: string[];
  criteria: CoverageCriterion[];
};
export type CoverageView = {
  spec: string;
  revision: number;
  summary: { requirements: CoverageCounts; criteria: CoverageCounts };
  requirements: CoverageRequirement[];
};

/**
 * Shape of `getTaskTrace` is only sketched by the contract ("task + requirement/criterion
 * texts + decisions"); the UI reads this one and tolerates missing parts (see UI notes).
 */
export type TaskTraceView = {
  task?: TaskView;
  /** Revision the texts come from (latest approved). */
  revision?: number;
  requirements?: {
    key: string;
    priority?: Priority;
    text: string;
    criteria?: { key: string; text: string }[];
    revision?: number;
    removed?: boolean;
  }[];
  criteria?: {
    key: string;
    text: string;
    requirement?: string;
    revision?: number;
    removed?: boolean;
  }[];
  decisions?: DecisionSummary[];
};

/* Phase 5 (docs/contracts/phase5.md): agents, scopes, tokens, context bundle. */

export type AgentScope = 'read' | 'propose';
export const AGENT_SCOPES: AgentScope[] = ['read', 'propose'];

/** Scope of an agent in one project. */
export type AgentProjectScope = { project: string; scope: AgentScope };

/**
 * Agent as listed by `GET /api/v1/agents`. The contract names the table columns only; the
 * project scopes are read from `scopes` or `projects` (see UI notes, normalised by
 * `normalizeAgent`).
 */
export type AgentView = {
  id: string;
  name: string;
  description: string;
  createdBy?: string | null;
  createdAt?: string;
  disabledAt: string | null;
  scopes: AgentProjectScope[];
  /** Catalog scopes (REQ-2.16); `catalog` null = all catalogs. */
  catalogScopes: AgentCatalogScope[];
};

export type AgentCatalogScope = { catalog: string | null; scope: AgentScope };

export type AgentInput = {
  name: string;
  description: string;
  /** Only for project admins: the project in which the new agent gets its first scope. */
  project?: string;
  scope?: AgentScope;
};

export type AgentTokenView = {
  id: string;
  prefix: string;
  name: string;
  createdBy?: string | null;
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
};

/** Context bundle (REQ-1.21) as JSON (`?format=json`). */
export type ContextBundle = {
  markdown: string;
  meta?: {
    spec: string;
    revision: number;
    approvedAt: string | null;
    stale: boolean;
    generatedAt: string;
  };
};

// Second factor (REQ-1.33, docs/contracts/accounts.md)
export type MfaRequired = 'off' | 'admins' | 'all';
export type SecondFactorMethod = 'totp' | 'passkey' | 'recovery';
/** 202 answer of a password sign-in: the second step follows (no session yet). */
export type SecondFactorStep = {
  next: 'verify' | 'enrol';
  methods: SecondFactorMethod[];
  expiresAt: string;
};
export type TotpEnrolment = { secret: string; uri: string };
export type PasskeyView = {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
  deviceType: 'singleDevice' | 'multiDevice';
  backedUp: boolean;
};
export type MfaStatus = {
  required: boolean;
  workspaceSetting: MfaRequired;
  available: boolean;
  totp: { enabled: boolean; confirmedAt: string | null };
  passkeys: PasskeyView[];
  recoveryCodes: { remaining: number; createdAt: string | null };
  authenticatedAt: string | null;
  reauthUntil: string | null;
};
export type ReauthView = { authenticatedAt: string; reauthUntil: string };
/** Recovery codes are returned once when the first factor is set up (else null). */
export type RecoveryCodes = { recoveryCodes: string[] | null };
